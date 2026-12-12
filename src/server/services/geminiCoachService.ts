import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  resolveCharacterTarget,
  resolveLocationTarget,
  resolvePropTarget,
  resolveShotTarget,
} from '../../shared/entityMatcher';
import { ASPECT_SPECS, compute180DegreeRig, ROOM_PRESETS, STUDIO_DIRS } from '../../shared/presets';
import { resolveAutoReferenceItems } from '../../shared/referenceResolver';
import {
  normalizeGeminiCoachSession,
  normalizeStoryBlueprint,
  SCHEMA_VERSION,
  type AspectRatio,
  type CoachStepActionCard,
  type CoachStepNode,
  type CoachTargetRole,
  type GeminiCoachSession,
  type MediaCandidate,
  type ProjectMeta,
  type SeriesBible,
  type ShotItem,
  type StoryBeatItem,
  type StoryBlueprint,
  type Storyboard,
  type StoryCastDraft,
  type StoryLocationDraft,
  type StoryPropDraft,
  type StorySopSpecRow,
} from '../../shared/types';
import { buildColorMatchSnippet } from './colabColorMatch';
import * as geminiBridgeHub from './geminiBridgeHub';
import type { GeminiAttachmentPayload } from './geminiBridgeHub';
import * as projectStore from './projectStore';
import {
  advanceStoryPhase,
  DEFAULT_FILM_STOCK,
  generateStoryBlueprint,
  getStoryBlueprint,
  materializeBibleFromBlueprintWithMeta,
  probeOllamaStatus,
  saveStoryBlueprint,
} from './storyDirectorService';
import { applyBlueprintPatchFromReply } from './coach/coachBlueprintPatch';
import {
  buildTailoredStepsFromProductionAssets,
  reconcileActionsWithMaterializedAssets,
} from './coach/coachCurriculum';
import {
  buildDynamicStepsFromRoadmapJson,
  buildGeminiAskPrompt,
  buildGeminiInitMasterPrompt,
  buildGeminiNextStepPrompt,
  extractActionsFromMarkdown,
  parseJsonLenient,
  parseStepReplyMarkdown,
  parseStepsFromMarkdownHeadings,
  splitOverviewAndStepOne,
  stripTechnicalBlocks,
} from './coach/coachMarkdownParser';
import {
  asOptionalString,
  buildDirectorGuideMarkdown,
  buildIndustrialDirectorySpec,
  ensureIndustrialDirectories,
  getCoachFilePath,
  getExtForMime,
  getLegacyCoachFilePath,
  getMimeTypeForImage,
  isRasterImagePath,
  isRecord,
  normalizeTargetArchivePath,
  pathExists,
  readJsonSafe,
  resolveExpectedColabDrivePath,
  resolveInsideProjectDir,
} from './coach/coachUtils';

export {
  buildGeminiAskPrompt,
  buildIndustrialDirectorySpec,
  ensureIndustrialDirectories,
  normalizeTargetArchivePath,
};

export type CoachServiceErrorCode =
  | 'GEMINI_NOT_LOGGED_IN'
  | 'GEMINI_BRIDGE_BUSY'
  | 'GEMINI_TIMEOUT'
  | 'GEMINI_EMPTY_REPLY'
  | 'GEMINI_EXTENSION_OUTDATED'
  | 'GEMINI_SUBMIT_FAILED'
  | 'GEMINI_NO_RESPONSE_START';

export class CoachServiceError extends Error {
  readonly code: CoachServiceErrorCode;
  readonly httpStatus: number;

  constructor(code: CoachServiceErrorCode, httpStatus: number, message: string) {
    super(message);
    this.name = 'CoachServiceError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function classifyGeminiBridgeError(err: unknown): CoachServiceError | null {
  if (err instanceof CoachServiceError) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (/GEMINI_EXTENSION_OUTDATED/i.test(message)) {
    return new CoachServiceError('GEMINI_EXTENSION_OUTDATED', 409, message);
  }
  if (/GEMINI_NOT_LOGGED_IN|尚未登录|未登录/i.test(message)) {
    return new CoachServiceError(
      'GEMINI_NOT_LOGGED_IN',
      409,
      '浏览器扩展已联机，但网页 Gemini 尚未登录。请先在浏览器登录 gemini.google.com，或切换为「本机离线制作」。',
    );
  }
  if (/正在处理上一条指令|busy/i.test(message)) {
    return new CoachServiceError(
      'GEMINI_BRIDGE_BUSY',
      409,
      '网页 Gemini 正在处理上一条指令，请等待当前回复结束后重试。',
    );
  }
  if (/GEMINI_SUBMIT_HIDDEN_TAB|GEMINI_SUBMIT_FAILED/i.test(message)) {
    return new CoachServiceError(
      'GEMINI_SUBMIT_FAILED',
      502,
      '网页 Gemini 新标签页未能自动触发发送（可能被浏览器后台休眠或弹窗拦截），请切到 Chrome/Edge 查看 Gemini 页面后重试。',
    );
  }
  if (/GEMINI_NO_RESPONSE_START|GEMINI_STREAM_STALLED/i.test(message)) {
    return new CoachServiceError(
      'GEMINI_NO_RESPONSE_START',
      504,
      '指令已送入网页 Gemini 但长时间未收到后续输出，可点击「从 Gemini 页面吸取结果」拉回已生成内容或重试。',
    );
  }
  if (/超过上限|超时|timed out|timeout/i.test(message)) {
    return new CoachServiceError(
      'GEMINI_TIMEOUT',
      504,
      '网页 Gemini 响应超时，请稍后重试或直接点击「从 Gemini 页面吸取结果」拉回已生成内容。',
    );
  }
  return null;
}

const activeAsyncInitRunIds = new Map<string, string>();

function getAsyncInitKey(projectId: string, episodeId: string): string {
  return `${projectId}::${episodeId}`;
}

export interface InitCoachSessionOptions {
  episodeId?: string;
  rawPremise: string;
  genre?: string;
  filmStockPrompt?: string;
  shotCount?: number;
  hook?: string;
  twist?: string;
  preferGeminiWeb?: boolean;
  conversationUrl?: string;
  /** When true, strictly start a fresh Gemini chat instead of reusing an existing conversation tab. */
  newChat?: boolean;
  /** When true, return immediately with a persisted planning skeleton (202) and complete Gemini turn asynchronously. */
  async?: boolean;
  /** Optional injection hooks for deterministic unit & fault-injection tests */
  sendPromptFn?: (
    opts: geminiBridgeHub.SendPromptToGeminiWebOptions,
  ) => Promise<geminiBridgeHub.GeminiWebTurnResult>;
  isBridgeConnectedFn?: () => boolean;
  isGeminiLoggedInFn?: () => boolean;
  onBeforeCommitStageFn?: (
    stage: 'blueprint' | 'materialize' | 'session' | 'guide',
  ) => void | Promise<void>;
}

export interface AdoptCoachInitReplyOptions {
  episodeId?: string;
  conversationUrl?: string;
  rawMarkdown?: string;
  shotCount?: number;
  genre?: string;
  filmStockPrompt?: string;
  hook?: string;
  twist?: string;
  pullPageAssetsFn?: (params: {
    connector: 'gemini';
    targetUrl?: string;
  }) => Promise<geminiBridgeHub.PullPageAssetsResult>;
}

export interface AskCoachOptions {
  episodeId?: string;
  stepNumber?: number;
  question: string;
  async?: boolean;
}

export interface AdvanceCoachStepOptions {
  episodeId?: string;
  currentStepNumber?: number;
  userNote?: string;
  skipGemini?: boolean;
  asyncGemini?: boolean;
}

export interface SelectCoachStepOptions {
  episodeId?: string;
  stepNumber: number;
}

export interface ImportManualStepReplyOptions {
  episodeId?: string;
  stepNumber?: number;
  rawMarkdown: string;
}

export interface ExecuteCoachImageActionOptions {
  episodeId?: string;
  stepNumber: number;
  actionId: string;
  promptOverride?: string;
  referencePaths?: string[];
}


interface ProjectTextSnapshot {
  projectDir: string;
  files: Map<string, Buffer>;
}

async function collectProjectSnapshotFiles(
  dir: string,
  out: string[],
  allowMissingRoot = false,
): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (allowMissingRoot && code === 'ENOENT') {
      return;
    }
    throw err;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectProjectSnapshotFiles(full, out, false);
    } else if (entry.isFile() && /\.(json|md|svg)$/i.test(entry.name)) {
      out.push(full);
    }
  }
}

async function captureProjectTextSnapshot(projectId: string): Promise<ProjectTextSnapshot> {
  const projectDir = projectStore.getProjectDir(projectId);
  const paths: string[] = [];
  // Project directory MUST exist (verified by getProject before calling); never accept a transient ENOENT empty snapshot.
  await collectProjectSnapshotFiles(projectDir, paths, false);
  const files = new Map<string, Buffer>();
  for (const filePath of paths) {
    // Fail fast on ANY read error before the first write so an incomplete snapshot can never run a destructive rollback.
    files.set(filePath, await fs.readFile(filePath));
  }
  return { projectDir, files };
}

async function restoreProjectTextSnapshot(snapshot: ProjectTextSnapshot): Promise<void> {
  const currentPaths: string[] = [];
  await collectProjectSnapshotFiles(snapshot.projectDir, currentPaths, true);

  for (const currentPath of currentPaths) {
    if (!snapshot.files.has(currentPath)) {
      try {
        await fs.unlink(currentPath);
      } catch {
        // ignore cleanup error
      }
    }
  }

  for (const [filePath, buf] of snapshot.files.entries()) {
    await projectStore.ensureDirSafe(path.dirname(filePath));
    await fs.writeFile(filePath, buf);
  }
}

const coachSessionWriteQueues = new Map<string, Promise<unknown>>();

function withCoachWriteLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = coachSessionWriteQueues.get(key) ?? Promise.resolve();
  const next = previous.then(task);
  const tracked = next.then(
    () => undefined,
    () => undefined,
  );
  const cleanup = tracked.finally(() => {
    if (coachSessionWriteQueues.get(key) === cleanup) {
      coachSessionWriteQueues.delete(key);
    }
  });
  coachSessionWriteQueues.set(key, cleanup);
  return next;
}

export async function saveCoachSession(
  session: GeminiCoachSession,
  hooks?: {
    onBeforeSessionWrite?: () => void | Promise<void>;
    onBeforeGuideWrite?: () => void | Promise<void>;
  },
): Promise<GeminiCoachSession> {
  const lockKey = getAsyncInitKey(
    session.projectId,
    projectStore.sanitizeSlug(session.episodeId || 'ep01', 'ep01'),
  );
  return await withCoachWriteLock(lockKey, async () => {
    const projectDir = projectStore.getProjectDir(session.projectId);
    const colabDrivePath = await resolveExpectedColabDrivePath(session.projectId, projectDir);
    const normalized = normalizeGeminiCoachSession(
      {
        ...session,
        schemaVersion: SCHEMA_VERSION,
        projectDiskPath: projectDir,
        colabDrivePath,
        updatedAt: new Date().toISOString(),
      },
      session.projectId,
      session.episodeId,
    );

    const guideMdPath = path.join(
      projectDir,
      STUDIO_DIRS.scripts,
      `${normalized.episodeId}_导演总讲义.md`,
    );
    let previousGuideBytes: Buffer | null = null;
    try {
      previousGuideBytes = await fs.readFile(guideMdPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
        throw err;
      }
    }

    // Write guide atomically FIRST so a guide write/rename failure never leaves gemini_coach.json ahead of the guide.
    await hooks?.onBeforeGuideWrite?.();
    await projectStore.ensureDirSafe(path.dirname(guideMdPath));
    const tmpGuidePath = `${guideMdPath}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      await fs.writeFile(tmpGuidePath, buildDirectorGuideMarkdown(normalized), 'utf8');
      await fs.rename(tmpGuidePath, guideMdPath);
    } catch (err) {
      await fs.unlink(tmpGuidePath).catch(() => undefined);
      throw err;
    }

    try {
      await hooks?.onBeforeSessionWrite?.();
      await projectStore.writeJsonAtomic(
        getCoachFilePath(normalized.projectId, normalized.episodeId),
        normalized,
      );
    } catch (err) {
      if (previousGuideBytes !== null) {
        await fs.writeFile(guideMdPath, previousGuideBytes).catch(() => undefined);
      } else {
        await fs.unlink(guideMdPath).catch(() => undefined);
      }
      throw err;
    }

    return normalized;
  });
}

export async function getCoachSession(
  projectId: string,
  episodeId = 'ep01',
): Promise<GeminiCoachSession | null> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const safeEp = projectStore.sanitizeSlug(
    episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const systemPath = getCoachFilePath(project.id, safeEp);
  const legacyPath = getLegacyCoachFilePath(project.id, safeEp);
  const resolvedPath = (await pathExists(systemPath))
    ? systemPath
    : (await pathExists(legacyPath))
      ? legacyPath
      : null;

  if (!resolvedPath) {
    return null;
  }
  const raw = await readJsonSafe(resolvedPath);
  if (!raw) {
    return null;
  }
  const projectDir = projectStore.getProjectDir(project.id);
  const normalized = normalizeGeminiCoachSession(raw, project.id, safeEp);
  const initKey = getAsyncInitKey(project.id, safeEp);
  if (
    normalized.initStatus === 'planning' &&
    !activeAsyncInitRunIds.has(initKey) &&
    !geminiBridgeHub.getBridgeStatus().busy
  ) {
    normalized.initStatus = 'failed';
    normalized.initError =
      normalized.initError ||
      '上次后台规划因服务重启或连接中断而暂停，请点击「从 Gemini 页面吸取结果」或重新发起规划。';
    normalized.streamingStepNumber = undefined;
  }
  const colabDrivePath = await resolveExpectedColabDrivePath(project.id, projectDir);
  for (const step of normalized.steps) {
    for (const action of step.actions) {
      const bundledScript = action.promptOrCode.startsWith('# Optional Google Colab IC-Light / Color Match Batch Script (StageCut ') ||
        action.promptOrCode.startsWith('# StageCut color-match notebook v1\n');
      if (action.id === 'step9_colab_script' && action.kind === 'colab_code' && bundledScript) {
        action.promptOrCode = buildColorMatchSnippet(project.id, safeEp, colabDrivePath);
      }
    }
  }
  return {
    ...normalized,
    projectDiskPath: projectDir,
    colabDrivePath,
  };
}

// ============================================================================
// Core Session Lifecycle Methods
// ============================================================================

async function commitGeminiInitReply(params: {
  project: ProjectMeta;
  episodeId: string;
  rawPremise: string;
  explicitGenre: string;
  explicitFilmStock: string;
  explicitHook: string;
  explicitTwist: string;
  filmStockPrompt: string;
  effectiveGenre: string;
  shotCount?: number;
  baseBlueprint: StoryBlueprint;
  directorySpec: StorySopSpecRow[];
  rawMarkdown: string;
  conversationUrl?: string;
  allowRoadmapOnly?: boolean;
  onBeforeCommitStageFn?: InitCoachSessionOptions['onBeforeCommitStageFn'];
}): Promise<GeminiCoachSession> {
  const {
    project,
    episodeId,
    rawPremise,
    explicitGenre,
    explicitFilmStock,
    explicitHook,
    explicitTwist,
    filmStockPrompt,
    effectiveGenre,
    shotCount,
    baseBlueprint,
    directorySpec,
    conversationUrl,
    allowRoadmapOnly = false,
    onBeforeCommitStageFn,
  } = params;

  const rawMarkdown = (params.rawMarkdown || '').trim();
  const cleanMarkdown = stripTechnicalBlocks(rawMarkdown).trim();
  const roadmapFence =
    rawMarkdown.match(/```stagecut-roadmap\s*([\s\S]*?)```/i) ??
    rawMarkdown.match(/```json\s*(\{[\s\S]*?"(?:steps|castDrafts|beats)"[\s\S]*?\})\s*```/i);

  let roadmapObj: Record<string, unknown> | null = null;
  if (roadmapFence?.[1]) {
    const parsed = parseJsonLenient(roadmapFence[1]);
    if (isRecord(parsed)) {
      roadmapObj = parsed;
    }
  }

  if (!rawMarkdown || (!cleanMarkdown && (!allowRoadmapOnly || !roadmapObj))) {
    throw new CoachServiceError(
      'GEMINI_EMPTY_REPLY',
      502,
      '网页 Gemini 返回了空白或仅含技术代码块的回复，已保持原有剧本与导演讲义不动，请重试。',
    );
  }

  const effectiveCleanMarkdown =
    cleanMarkdown ||
    [
      `## 《${project.title}》 · Step 1 全片规格与导演阐述`,
      ``,
      asOptionalString(roadmapObj?.logline) ? `**故事核**：${asOptionalString(roadmapObj?.logline)}` : '',
      asOptionalString(roadmapObj?.directorNotes) ? `\n${asOptionalString(roadmapObj?.directorNotes)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

  const { overviewMarkdown, step1Markdown } = splitOverviewAndStepOne(effectiveCleanMarkdown);

  // Merge Gemini roadmap dramaturgy & drafts into StoryBlueprint & materialize Bible/Stage/Storyboard
  const mergedCastDrafts: StoryCastDraft[] =
    roadmapObj && Array.isArray(roadmapObj.castDrafts) && roadmapObj.castDrafts.length > 0
      ? normalizeStoryBlueprint({ castDrafts: roadmapObj.castDrafts }, project.id, episodeId).castDrafts
      : baseBlueprint.castDrafts;

  const mergedLocationDrafts: StoryLocationDraft[] =
    roadmapObj && Array.isArray(roadmapObj.locationDrafts) && roadmapObj.locationDrafts.length > 0
      ? normalizeStoryBlueprint({ locationDrafts: roadmapObj.locationDrafts }, project.id, episodeId)
          .locationDrafts
      : baseBlueprint.locationDrafts;

  const mergedPropDrafts: StoryPropDraft[] =
    roadmapObj && Array.isArray(roadmapObj.propDrafts) && roadmapObj.propDrafts.length > 0
      ? normalizeStoryBlueprint({ propDrafts: roadmapObj.propDrafts }, project.id, episodeId).propDrafts
      : baseBlueprint.propDrafts;

  const rawRoadmapBeats: StoryBeatItem[] =
    roadmapObj && Array.isArray(roadmapObj.beats) && roadmapObj.beats.length > 0
      ? normalizeStoryBlueprint(
          {
            castDrafts: mergedCastDrafts,
            locationDrafts: mergedLocationDrafts,
            beats: roadmapObj.beats,
          },
          project.id,
          episodeId,
        ).beats
      : baseBlueprint.beats;

  // Preserve explicit shotCount requested by the director/selected pitch when Gemini returns fewer/more beats.
  let mergedBeats: StoryBeatItem[] = rawRoadmapBeats;
  if (typeof shotCount === 'number' && Number.isFinite(shotCount)) {
    const clampedShots = Math.max(3, Math.min(16, Math.round(shotCount)));
    if (rawRoadmapBeats.length > clampedShots) {
      mergedBeats = rawRoadmapBeats.slice(0, clampedShots).map((b, i) => ({ ...b, index: i + 1 }));
    } else if (rawRoadmapBeats.length < clampedShots) {
      const extraBase = baseBlueprint.beats.slice(rawRoadmapBeats.length, clampedShots);
      mergedBeats = [...rawRoadmapBeats, ...extraBase].map((b, i) => ({
        ...b,
        id: b.id || `beat_${String(i + 1).padStart(2, '0')}`,
        index: i + 1,
      }));
    }
  }

  const resolvedGenre = explicitGenre || asOptionalString(roadmapObj?.genre) || effectiveGenre;
  const resolvedFilmStockPrompt =
    explicitFilmStock || asOptionalString(roadmapObj?.filmStockPrompt) || filmStockPrompt;

  const mergedBlueprint = normalizeStoryBlueprint(
    {
      ...baseBlueprint,
      genre: resolvedGenre,
      logline: asOptionalString(roadmapObj?.logline) ?? baseBlueprint.logline,
      openingHook3s:
        explicitHook || asOptionalString(roadmapObj?.openingHook3s) || baseBlueprint.openingHook3s,
      coreConflict: asOptionalString(roadmapObj?.coreConflict) ?? baseBlueprint.coreConflict,
      midpointReversal:
        asOptionalString(roadmapObj?.midpointReversal) ??
        (explicitTwist || baseBlueprint.midpointReversal),
      endingCliffhanger:
        explicitTwist ||
        asOptionalString(roadmapObj?.endingCliffhanger) ||
        baseBlueprint.endingCliffhanger,
      directorNotes: asOptionalString(roadmapObj?.directorNotes) ?? baseBlueprint.directorNotes,
      filmStockPrompt: resolvedFilmStockPrompt,
      generatedBy: 'agent_co_director',
      castDrafts: mergedCastDrafts,
      locationDrafts: mergedLocationDrafts,
      propDrafts: mergedPropDrafts,
      beats: mergedBeats,
    },
    project.id,
    episodeId,
  );

  // Commit ALL project artifacts inside a snapshot rollback transaction so any late I/O failure restores 100% of old files.
  const snapshot = await captureProjectTextSnapshot(project.id);
  let materialized: Awaited<ReturnType<typeof advanceStoryPhase>>;
  let session: GeminiCoachSession;
  let firstStepNumber = 1;
  try {
    await ensureIndustrialDirectories(project.id);
    await onBeforeCommitStageFn?.('blueprint');
    await saveStoryBlueprint(project.id, mergedBlueprint, episodeId);

    await onBeforeCommitStageFn?.('materialize');
    materialized = await advanceStoryPhase(project.id, {
      episodeId,
      approvePhase: 'beats_blocking',
      blueprint: mergedBlueprint,
    });

    const expectedColabDrivePath = await resolveExpectedColabDrivePath(project.id);
    const scaffoldSteps = buildTailoredStepsFromProductionAssets({
      projectId: project.id,
      episodeId,
      aspectRatio: project.aspectRatio,
      fps: project.fps || 24,
      filmStockPrompt: resolvedFilmStockPrompt,
      blueprint: materialized.blueprint,
      bible: materialized.bible,
      storyboard: materialized.storyboard,
      directorySpec,
      colabDrivePath: expectedColabDrivePath,
    });

    // Build dynamic steps from Gemini roadmap JSON or Markdown headings, falling back/supplementing with scaffoldSteps
    let dynamicSteps: CoachStepNode[] = [];
    if (roadmapObj && Array.isArray(roadmapObj.steps) && roadmapObj.steps.length > 0) {
      dynamicSteps = buildDynamicStepsFromRoadmapJson(
        roadmapObj.steps,
        scaffoldSteps,
        step1Markdown,
      );
    } else {
      const mdParsedSteps = parseStepsFromMarkdownHeadings(effectiveCleanMarkdown);
      if (mdParsedSteps.length >= 4) {
        dynamicSteps = mdParsedSteps.slice(0, 15);
      } else {
        dynamicSteps = scaffoldSteps;
      }
    }

    if (dynamicSteps.length === 0) {
      dynamicSteps = scaffoldSteps;
    }

    // Ensure Step 1 holds Gemini's actual Step 1 lecture & turn history
    const firstStep = dynamicSteps[0]!;
    firstStepNumber = firstStep.stepNumber;
    firstStep.status = 'active';
    firstStep.lessonMarkdown = step1Markdown;
    if (firstStep.actions.length === 0) {
      const mdActions = extractActionsFromMarkdown(step1Markdown, firstStep.stepNumber);
      firstStep.actions = mdActions.length > 0 ? mdActions : scaffoldSteps[0]?.actions ?? [];
    }
    firstStep.turns = [
      {
        id: `turn_${randomUUID().slice(0, 8)}`,
        role: 'gemini',
        content: step1Markdown,
        createdAt: new Date().toISOString(),
      },
    ];
    for (let i = 1; i < dynamicSteps.length; i += 1) {
      dynamicSteps[i]!.status = 'locked';
    }

    const reconciledSteps = reconcileActionsWithMaterializedAssets(
      dynamicSteps,
      materialized.bible,
      materialized.storyboard,
    );

    session = await saveCoachSession(
      {
        schemaVersion: SCHEMA_VERSION,
        projectId: project.id,
        episodeId,
        conversationUrl: conversationUrl || undefined,
        sourceMode: 'gemini_web',
        aspectRatio: project.aspectRatio,
        fps: project.fps || 24,
        filmStockPrompt: resolvedFilmStockPrompt,
        rawPremise,
        genre: materialized.blueprint.genre || resolvedGenre,
        overviewMarkdown: overviewMarkdown || effectiveCleanMarkdown,
        directorySpec,
        activeStepNumber: firstStep.stepNumber,
        steps: reconciledSteps,
        initStatus: 'ready',
        initError: undefined,
        streamingStepNumber: undefined,
        streamingMarkdown: undefined,
        updatedAt: new Date().toISOString(),
      },
      {
        onBeforeSessionWrite: () => onBeforeCommitStageFn?.('session'),
        onBeforeGuideWrite: () => onBeforeCommitStageFn?.('guide'),
      },
    );
  } catch (commitErr) {
    await restoreProjectTextSnapshot(snapshot);
    throw commitErr;
  }

  geminiBridgeHub.broadcastServerWs({
    type: 'blueprint:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'bible:updated',
    projectId: project.id,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'storyboard:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'stage_layout:updated',
    projectId: project.id,
    episodeId,
    sceneId: materialized.stageLayout.sceneId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'gemini:turn_done',
    projectId: project.id,
    episodeId,
    payload: {
      stepNumber: firstStepNumber,
      conversationUrl: session.conversationUrl,
    },
  });

  return session;
}

export async function initCoachSession(
  projectId: string,
  opts: InitCoachSessionOptions,
): Promise<GeminiCoachSession> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const rawPremise = opts.rawPremise.trim();
  if (!rawPremise) {
    throw new Error('Story premise is required / 请输入故事创意或剧情梗概');
  }

  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const initKey = getAsyncInitKey(project.id, episodeId);
  const explicitFilmStock = opts.filmStockPrompt?.trim() || '';
  const filmStockPrompt = explicitFilmStock || project.stylePrompt || DEFAULT_FILM_STOCK;
  const explicitGenre = opts.genre?.trim() || '';
  const explicitHook = opts.hook?.trim() || '';
  const explicitTwist = opts.twist?.trim() || '';
  const shotCount = Math.max(3, Math.min(16, Math.round(opts.shotCount ?? 5)));

  const directorySpec = buildIndustrialDirectorySpec(project.id);
  const checkConnected = opts.isBridgeConnectedFn ?? geminiBridgeHub.isBridgeConnected;
  const sendPrompt = opts.sendPromptFn ?? geminiBridgeHub.sendPromptToGeminiWeb;
  const bridgeConnected = checkConnected();
  const geminiLoggedIn = opts.isGeminiLoggedInFn
    ? bridgeConnected && opts.isGeminiLoggedInFn()
    : opts.isBridgeConnectedFn
      ? bridgeConnected
      : bridgeConnected && Boolean(geminiBridgeHub.getBridgeStatus().geminiLoggedIn);
  const wantsGeminiWeb = opts.preferGeminiWeb !== false;

  if (wantsGeminiWeb && bridgeConnected && !geminiLoggedIn) {
    throw new CoachServiceError(
      'GEMINI_NOT_LOGGED_IN',
      409,
      '浏览器扩展已联机，但网页 Gemini 尚未登录。请先在浏览器完成登录，或切换为「本机离线制作」。',
    );
  }

  const useGeminiWeb = wantsGeminiWeb && bridgeConnected && geminiLoggedIn;

  if (useGeminiWeb) {
    const effectiveConversationUrl = opts.newChat ? undefined : opts.conversationUrl;
    const shouldStartNewChat = Boolean(opts.newChat) || !effectiveConversationUrl;

    // Synchronous pre-flight checks when driving the live browser bridge so 409 errors surface immediately before entering async mode.
    if (!opts.sendPromptFn) {
      const liveBridgeStatus = geminiBridgeHub.getBridgeStatus();
      if (shouldStartNewChat && !geminiBridgeHub.supportsIsolatedNewChat(liveBridgeStatus.extensionVersion)) {
        throw new CoachServiceError(
          'GEMINI_EXTENSION_OUTDATED',
          409,
          `GEMINI_EXTENSION_OUTDATED: 当前浏览器扩展版本（${liveBridgeStatus.extensionVersion || '未知'}）不支持新对话强隔离，请重新加载扩展（>= 2.3.8）。`,
        );
      }
      if (liveBridgeStatus.busy) {
        throw new CoachServiceError(
          'GEMINI_BRIDGE_BUSY',
          409,
          '网页 Gemini 正在处理上一条指令，请等待当前回复结束后重试。',
        );
      }
    }

    // Build deterministic structural base strictly IN MEMORY so failed Gemini turns never overwrite disk.
    const baseBlueprint = await generateStoryBlueprint(project.id, {
      episodeId,
      rawPremise,
      genre: explicitGenre || undefined,
      filmStockPrompt,
      shotCount,
      preferOllama: false,
      persist: false,
    });
    const effectiveGenre = explicitGenre || baseBlueprint.genre;

    const masterPrompt = buildGeminiInitMasterPrompt({
      projectTitle: project.title,
      projectId: project.id,
      episodeId,
      rawPremise,
      hook: explicitHook || undefined,
      twist: explicitTwist || undefined,
      genre: effectiveGenre,
      hasExplicitGenre: Boolean(explicitGenre),
      aspectRatio: project.aspectRatio,
      fps: project.fps || 24,
      filmStockPrompt,
      hasExplicitFilmStock: Boolean(explicitFilmStock),
      shotCount,
      directorySpec,
    });

    const runId = randomUUID();
    activeAsyncInitRunIds.set(initKey, runId);

    // Decoupled async mode: persist lightweight planning skeleton (or keep existing committed work untouched on disk),
    // return 202 immediately (<50ms), and commit full Blueprint/Bible/Storyboard/Steps when Gemini completes!
    if (opts.async === true) {
      const existingSession = await getCoachSession(project.id, episodeId).catch(() => null);
      const hasCommittedSession = Boolean(
        existingSession &&
          existingSession.initStatus !== 'planning' &&
          existingSession.initStatus !== 'failed',
      );

      let initialReturnSession: GeminiCoachSession;
      if (hasCommittedSession && existingSession) {
        initialReturnSession = {
          ...existingSession,
          streamingStepNumber: 1,
          streamingMarkdown: '',
        };
      } else {
        await ensureIndustrialDirectories(project.id);
        initialReturnSession = await saveCoachSession({
          schemaVersion: SCHEMA_VERSION,
          projectId: project.id,
          episodeId,
          conversationUrl: effectiveConversationUrl || undefined,
          sourceMode: 'gemini_web',
          aspectRatio: project.aspectRatio,
          fps: project.fps || 24,
          filmStockPrompt,
          rawPremise,
          genre: effectiveGenre,
          overviewMarkdown: '',
          directorySpec,
          activeStepNumber: 1,
          steps: [
            {
              stepNumber: 1,
              title: '正在与网页 Gemini 实时规划全片导演方案…',
              summary: rawPremise,
              status: 'active',
              stageGroup: '一、筹备与规格锁死',
              lessonMarkdown: '',
              acceptanceCriteria: [],
              actions: [],
              turns: [],
            },
          ],
          initStatus: 'planning',
          initError: undefined,
          streamingStepNumber: 1,
          streamingMarkdown: '',
          updatedAt: new Date().toISOString(),
        });
        geminiBridgeHub.broadcastServerWs({
          type: 'coach:updated',
          projectId: project.id,
          episodeId,
        });
      }

      const job = geminiBridgeHub.createConnectorJob({
        connector: 'gemini',
        kind: 'gemini_prompt',
        projectId: project.id,
        episodeId,
        stepNumber: 1,
        title: `规划《${project.title}》导演方案与首步讲义`,
        progressText: '正在唤醒网页 Gemini 新对话并实时接收方案…',
      });

      void (async () => {
        let liveConversationUrl = effectiveConversationUrl;
        let persistedLiveUrl = false;
        let liveUrlPersistPromise: Promise<void> | null = null;
        try {
          const webResult = await sendPrompt({
            projectId: project.id,
            episodeId,
            stepNumber: 1,
            conversationUrl: effectiveConversationUrl,
            newChat: shouldStartNewChat,
            prompt: masterPrompt,
            expectImage: false,
            timeoutMs: 120_000,
            onStreamDelta: (delta) => {
              if (delta.conversationUrl && delta.conversationUrl !== liveConversationUrl) {
                liveConversationUrl = delta.conversationUrl;
                if (!hasCommittedSession && !persistedLiveUrl && activeAsyncInitRunIds.get(initKey) === runId) {
                  persistedLiveUrl = true;
                  const capturedUrl = liveConversationUrl;
                  liveUrlPersistPromise = (async () => {
                    try {
                      const cur = await getCoachSession(project.id, episodeId);
                      if (
                        !cur ||
                        cur.initStatus !== 'planning' ||
                        activeAsyncInitRunIds.get(initKey) !== runId
                      ) {
                        return;
                      }
                      await saveCoachSession({
                        ...cur,
                        conversationUrl: capturedUrl,
                        updatedAt: new Date().toISOString(),
                      });
                    } catch {
                      // Best-effort URL checkpoint
                    }
                  })();
                }
              }
            },
          });

          if (liveUrlPersistPromise) {
            await liveUrlPersistPromise;
          }

          if (activeAsyncInitRunIds.get(initKey) !== runId) {
            geminiBridgeHub.updateConnectorJob(job.id, {
              status: 'completed',
              progressText: '已由更新的方案接管',
            });
            return;
          }

          await commitGeminiInitReply({
            project,
            episodeId,
            rawPremise,
            explicitGenre,
            explicitFilmStock,
            explicitHook,
            explicitTwist,
            filmStockPrompt,
            effectiveGenre,
            shotCount: opts.shotCount,
            baseBlueprint,
            directorySpec,
            rawMarkdown: webResult.markdown || '',
            conversationUrl: webResult.conversationUrl || liveConversationUrl || effectiveConversationUrl,
            onBeforeCommitStageFn: opts.onBeforeCommitStageFn,
          });

          geminiBridgeHub.updateConnectorJob(job.id, {
            status: 'completed',
            progressText: '全片导演方案与分镜底座已就绪',
          });
        } catch (err) {
          if (liveUrlPersistPromise) {
            await liveUrlPersistPromise;
          }
          if (activeAsyncInitRunIds.get(initKey) !== runId) {
            geminiBridgeHub.updateConnectorJob(job.id, {
              status: 'completed',
              progressText: '已由更新的方案接管',
            });
            return;
          }
          const classified = classifyGeminiBridgeError(err);
          const message = (classified ?? (err instanceof Error ? err : new Error(String(err)))).message;
          geminiBridgeHub.updateConnectorJob(job.id, {
            status: 'failed',
            progressText: message,
            errorMessage: message,
          });
          if (!hasCommittedSession) {
            try {
              const latestPlanning = (await getCoachSession(project.id, episodeId)) ?? initialReturnSession;
              if (latestPlanning.initStatus !== 'ready' && activeAsyncInitRunIds.get(initKey) === runId) {
                await saveCoachSession({
                  ...latestPlanning,
                  conversationUrl: liveConversationUrl || latestPlanning.conversationUrl,
                  initStatus: 'failed',
                  initError: message,
                  streamingStepNumber: undefined,
                  streamingMarkdown: undefined,
                  updatedAt: new Date().toISOString(),
                });
              }
            } catch {
              // Best-effort status persistence
            }
          }
          geminiBridgeHub.broadcastServerWs({
            type: 'gemini:turn_error',
            projectId: project.id,
            episodeId,
            message,
            payload: {
              stepNumber: 1,
              error: message,
              conversationUrl: liveConversationUrl,
              ...(classified ? { code: classified.code } : {}),
            },
          });
          geminiBridgeHub.broadcastServerWs({
            type: 'coach:updated',
            projectId: project.id,
            episodeId,
          });
        } finally {
          if (activeAsyncInitRunIds.get(initKey) === runId) {
            activeAsyncInitRunIds.delete(initKey);
          }
        }
      })();

      return initialReturnSession;
    }

    // Synchronous path (preserved for unit tests, smoke tests, and explicit sync callers)
    let webResult: geminiBridgeHub.GeminiWebTurnResult;
    try {
      webResult = await sendPrompt({
        projectId: project.id,
        episodeId,
        stepNumber: 1,
        conversationUrl: effectiveConversationUrl,
        newChat: shouldStartNewChat,
        prompt: masterPrompt,
        expectImage: false,
        timeoutMs: 140_000,
      });
    } catch (err) {
      if (activeAsyncInitRunIds.get(initKey) === runId) {
        activeAsyncInitRunIds.delete(initKey);
      }
      const classified = classifyGeminiBridgeError(err);
      const message = (classified ?? (err instanceof Error ? err : new Error(String(err)))).message;
      geminiBridgeHub.broadcastServerWs({
        type: 'gemini:turn_error',
        projectId: project.id,
        episodeId,
        message,
        payload: {
          stepNumber: 1,
          error: message,
          ...(classified ? { code: classified.code } : {}),
        },
      });
      throw classified ?? err;
    }

    try {
      return await commitGeminiInitReply({
        project,
        episodeId,
        rawPremise,
        explicitGenre,
        explicitFilmStock,
        explicitHook,
        explicitTwist,
        filmStockPrompt,
        effectiveGenre,
        shotCount: opts.shotCount,
        baseBlueprint,
        directorySpec,
        rawMarkdown: webResult.markdown || '',
        conversationUrl: webResult.conversationUrl || effectiveConversationUrl,
        onBeforeCommitStageFn: opts.onBeforeCommitStageFn,
      });
    } finally {
      if (activeAsyncInitRunIds.get(initKey) === runId) {
        activeAsyncInitRunIds.delete(initKey);
      }
    }
  }

  // Supersede any previous background Gemini init before falling back to local/offline build
  activeAsyncInitRunIds.set(initKey, randomUUID());

  // Fallback path: local Ollama (if available) or deterministic industrial guide
  const draftBlueprint = await generateStoryBlueprint(project.id, {
    episodeId,
    rawPremise,
    genre: explicitGenre || undefined,
    filmStockPrompt,
    shotCount,
    preferOllama: true,
    persist: false,
  });
  const blueprint = normalizeStoryBlueprint(
    {
      ...draftBlueprint,
      openingHook3s: explicitHook || draftBlueprint.openingHook3s,
      midpointReversal: explicitTwist || draftBlueprint.midpointReversal,
      endingCliffhanger: explicitTwist || draftBlueprint.endingCliffhanger,
    },
    project.id,
    episodeId,
  );

  const offlineSnapshot = await captureProjectTextSnapshot(project.id);
  let materialized: Awaited<ReturnType<typeof advanceStoryPhase>>;
  let session: GeminiCoachSession;
  try {
    await ensureIndustrialDirectories(project.id);
    await opts.onBeforeCommitStageFn?.('blueprint');
    await saveStoryBlueprint(project.id, blueprint, episodeId);

    await opts.onBeforeCommitStageFn?.('materialize');
    materialized = await advanceStoryPhase(project.id, {
      episodeId,
      approvePhase: 'beats_blocking',
      blueprint,
    });

    const expectedColabDrivePath = await resolveExpectedColabDrivePath(project.id);
    const scaffoldSteps = buildTailoredStepsFromProductionAssets({
      projectId: project.id,
      episodeId,
      aspectRatio: project.aspectRatio,
      fps: project.fps || 24,
      filmStockPrompt,
      blueprint: materialized.blueprint,
      bible: materialized.bible,
      storyboard: materialized.storyboard,
      directorySpec,
      colabDrivePath: expectedColabDrivePath,
    });

    const spec = ASPECT_SPECS[project.aspectRatio];
    const sourceMode: GeminiCoachSession['sourceMode'] =
      blueprint.generatedBy === 'local_ollama' ? 'local_ollama' : 'offline_guide';

    const overviewMarkdown = [
      `## 《${project.title}》 · StageCut 工业总导演制片总览（${sourceMode === 'local_ollama' ? '本地 Ollama 辅助规划' : '离线工业导师模板'}）`,
      ``,
      `> **全片规格锁死**：画幅 \`${project.aspectRatio}\` (${spec.width}×${spec.height}) · 帧率 \`${project.fps || 24}fps\` · 胶片色彩母版 \`${filmStockPrompt}\``,
      ``,
      `- **故事核 (Logline)**：${materialized.blueprint.logline}`,
      `- **黄金 3 秒钩子**：${materialized.blueprint.openingHook3s}`,
      `- **核心人物**：${materialized.bible.characters.map((c) => `${c.name}（${c.role ?? '主演'}）`).join('、')}`,
      `- **主拍摄空间**：${materialized.bible.locations.map((l) => l.name).join('、')}`,
      ``,
      `当前已为您铺开 **Step 1..${scaffoldSteps.length}** 完整工业导学路线并同步写入「设定集」「3D 导演台」与「分镜台」。安装并连接 Chrome/Edge \`stagecut-gemini-bridge\` 扩展后，即可在任意步骤直接与网页 Gemini 实时对话并一键生图归档。`,
    ].join('\n');

    if (scaffoldSteps[0]) {
      scaffoldSteps[0].turns = [
        {
          id: `turn_${randomUUID().slice(0, 8)}`,
          role: 'gemini',
          content: scaffoldSteps[0].lessonMarkdown,
          createdAt: new Date().toISOString(),
        },
      ];
    }

    session = await saveCoachSession(
      {
        schemaVersion: SCHEMA_VERSION,
        projectId: project.id,
        episodeId,
        sourceMode,
        aspectRatio: project.aspectRatio,
        fps: project.fps || 24,
        filmStockPrompt,
        rawPremise,
        genre: materialized.blueprint.genre || explicitGenre || '原创短片',
        overviewMarkdown,
        directorySpec,
        activeStepNumber: 1,
        steps: scaffoldSteps,
        initStatus: 'ready',
        initError: undefined,
        streamingStepNumber: undefined,
        streamingMarkdown: undefined,
        updatedAt: new Date().toISOString(),
      },
      {
        onBeforeSessionWrite: () => opts.onBeforeCommitStageFn?.('session'),
        onBeforeGuideWrite: () => opts.onBeforeCommitStageFn?.('guide'),
      },
    );
  } catch (commitErr) {
    await restoreProjectTextSnapshot(offlineSnapshot);
    throw commitErr;
  }

  geminiBridgeHub.broadcastServerWs({
    type: 'blueprint:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'bible:updated',
    projectId: project.id,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'storyboard:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'stage_layout:updated',
    projectId: project.id,
    episodeId,
    sceneId: materialized.stageLayout.sceneId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'gemini:turn_done',
    projectId: project.id,
    episodeId,
    payload: { stepNumber: 1 },
  });

  return session;
}

/**
 * Adopts an already-generated Gemini Web reply (either pulled directly from the matching/active
 * Gemini browser tab or manually pasted by the director) and commits the full StoryBlueprint,
 * SeriesBible, Storyboard, StageLayout, and ready GeminiCoachSession atomically.
 */
export async function adoptCoachInitReply(
  projectId: string,
  opts: AdoptCoachInitReplyOptions = {},
): Promise<GeminiCoachSession> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const existingSession = await getCoachSession(project.id, episodeId).catch(() => null);
  const existingBlueprint = await getStoryBlueprint(project.id, episodeId).catch(() => null);

  let rawMarkdown = (opts.rawMarkdown ?? '').trim();
  let resolvedConversationUrl = opts.conversationUrl?.trim() || existingSession?.conversationUrl;

  if (!rawMarkdown) {
    const pullFn = opts.pullPageAssetsFn ?? geminiBridgeHub.pullConnectorPageAssets;
    const pulled = await pullFn({
      connector: 'gemini',
      targetUrl: resolvedConversationUrl,
    });
    rawMarkdown = (pulled.markdown ?? '').trim();
    if (pulled.tabUrl?.startsWith('https://gemini.google.com/')) {
      resolvedConversationUrl = pulled.tabUrl;
    }
  }

  if (!rawMarkdown) {
    throw new CoachServiceError(
      'GEMINI_EMPTY_REPLY',
      502,
      '当前网页 Gemini 标签页尚未检测到已生成的导演方案文本，请确认 Gemini 已开始输出内容后再点击吸取。',
    );
  }

  const rawPremise =
    existingSession?.rawPremise?.trim() ||
    existingBlueprint?.rawPremise?.trim() ||
    project.synopsis?.trim() ||
    project.title;
  const explicitFilmStock = opts.filmStockPrompt?.trim() || '';
  const filmStockPrompt =
    explicitFilmStock || existingSession?.filmStockPrompt || project.stylePrompt || DEFAULT_FILM_STOCK;
  const explicitGenre = opts.genre?.trim() || '';
  const shotCount =
    typeof opts.shotCount === 'number' && Number.isFinite(opts.shotCount)
      ? Math.max(3, Math.min(16, Math.round(opts.shotCount)))
      : undefined;

  const baseBlueprint = await generateStoryBlueprint(project.id, {
    episodeId,
    rawPremise,
    genre: explicitGenre || existingSession?.genre || undefined,
    filmStockPrompt,
    shotCount: shotCount ?? 5,
    preferOllama: false,
    persist: false,
  });
  const effectiveGenre = explicitGenre || existingSession?.genre || baseBlueprint.genre;
  const directorySpec = buildIndustrialDirectorySpec(project.id);

  // Supersede any in-flight background init run so late errors/timeouts never overwrite this adopted session.
  activeAsyncInitRunIds.set(getAsyncInitKey(project.id, episodeId), randomUUID());

  return await commitGeminiInitReply({
    project,
    episodeId,
    rawPremise,
    explicitGenre,
    explicitFilmStock,
    explicitHook: opts.hook?.trim() || '',
    explicitTwist: opts.twist?.trim() || '',
    filmStockPrompt,
    effectiveGenre,
    shotCount,
    baseBlueprint,
    directorySpec,
    rawMarkdown,
    conversationUrl: resolvedConversationUrl,
    allowRoadmapOnly: true,
  });
}

async function tryOllamaCoachReply(prompt: string): Promise<string | null> {
  const ollama = await probeOllamaStatus();
  if (!ollama.available || !ollama.preferredModel) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14_000);
  try {
    const res = await fetch(`${ollama.url}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: ollama.preferredModel,
        prompt,
        stream: false,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (isRecord(data) && typeof data.response === 'string' && data.response.trim()) {
      return data.response.trim();
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function applyCoachStepReply(params: {
  projectId: string;
  projectTitle: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  fps: number;
  session: GeminiCoachSession;
  stepNumber: number;
  rawMarkdown: string;
  replaceTargetLessonOnManual?: boolean;
  conversationUrl?: string;
  sourceMode?: GeminiCoachSession['sourceMode'];
}): Promise<GeminiCoachSession> {
  const {
    projectId,
    projectTitle,
    episodeId,
    aspectRatio,
    fps,
    session,
    stepNumber,
    rawMarkdown,
    replaceTargetLessonOnManual = false,
    conversationUrl,
    sourceMode,
  } = params;

  const { cleanMarkdown, parsedActions } = parseStepReplyMarkdown(rawMarkdown, stepNumber);
  const patchResult = await applyBlueprintPatchFromReply({
    projectId,
    projectTitle,
    episodeId,
    aspectRatio,
    fps,
    session,
    rawMarkdown,
    allowRoadmapFence: replaceTargetLessonOnManual,
  });

  if (patchResult) {
    const invalidatedCharSet = new Set(patchResult.invalidatedCharacterIds);
    const invalidatedVarSet = new Set(patchResult.invalidatedVariantKeys);
    const prevByNum = new Map(session.steps.map((s) => [s.stepNumber, s]));
    if (patchResult.outlineOnly) {
      const rebuiltStep2 = patchResult.rebuiltSteps.find((s) => s.stepNumber === 2);
      if (rebuiltStep2) {
        session.steps = session.steps.map((prevStep) => {
          if (prevStep.stepNumber !== 2) return prevStep;
          const rebuiltMap = new Map(rebuiltStep2.actions.map((a) => [a.id, a]));
          const updatedActions = prevStep.actions.map((oldAct) => {
            const fresh = rebuiltMap.get(oldAct.id);
            return fresh ? { ...oldAct, promptOrCode: fresh.promptOrCode, title: fresh.title } : oldAct;
          });
          return {
            ...prevStep,
            summary: rebuiltStep2.summary,
            lessonMarkdown: rebuiltStep2.lessonMarkdown,
            actions: updatedActions,
          };
        });
      }
    } else {
      session.steps = patchResult.rebuiltSteps.map((rebuilt) => {
        const prev = prevByNum.get(rebuilt.stepNumber);
        const prevActMap = new Map((prev?.actions ?? []).map((a) => [a.id, a]));
        const rebuiltIds = new Set(rebuilt.actions.map((a) => a.id));
        const mergedActions = rebuilt.actions.map((act) => {
          const oldAct = prevActMap.get(act.id);
          if (!oldAct) return act;
          const charId = act.targetEntityId ?? '';
          const isInvalidatedMaster =
            act.targetRole === 'character_master' && invalidatedCharSet.has(charId);
          const isInvalidatedGrid =
            act.targetRole === 'character_grid' &&
            (invalidatedCharSet.has(charId) ||
              Array.from(invalidatedVarSet).some((k) => k.startsWith(`${charId}::`)));
          if (isInvalidatedMaster || isInvalidatedGrid) {
            const archived = new Set<string>(oldAct.candidatePaths ?? []);
            if (oldAct.resultRelativePath && isRasterImagePath(oldAct.resultRelativePath)) {
              archived.add(oldAct.resultRelativePath);
            }
            return {
              ...act,
              resultRelativePath: undefined,
              candidatePaths: archived.size > 0 ? Array.from(archived) : undefined,
              status: 'idle' as const,
            };
          }
          return {
            ...act,
            resultRelativePath: act.resultRelativePath ?? oldAct.resultRelativePath,
            candidatePaths: oldAct.candidatePaths ?? act.candidatePaths,
            status:
              act.resultRelativePath || oldAct.resultRelativePath
                ? ('done' as const)
                : act.status,
          };
        });
        const customActions = (prev?.actions ?? []).filter((a) => !rebuiltIds.has(a.id));
        return {
          ...rebuilt,
          status: prev?.status ?? (rebuilt.stepNumber === stepNumber ? 'active' : 'locked'),
          turns: prev?.turns ? [...prev.turns] : [],
          actions: [...mergedActions, ...customActions],
        };
      });
    }
    session.overviewMarkdown = patchResult.overviewMarkdown;
    session.filmStockPrompt = patchResult.filmStockPrompt;
    session.genre = patchResult.genre;
  }

  const targetIdx = session.steps.findIndex((s) => s.stepNumber === stepNumber);
  if (targetIdx >= 0) {
    const targetStep = session.steps[targetIdx]!;
    if (targetStep.status === 'locked') {
      targetStep.status = 'active';
    }
    targetStep.turns.push({
      id: `turn_${randomUUID().slice(0, 8)}`,
      role: 'gemini',
      content: cleanMarkdown || '网页 Gemini 已完成本轮回复。',
      createdAt: new Date().toISOString(),
    });

    if (!patchResult) {
      if (replaceTargetLessonOnManual) {
        targetStep.lessonMarkdown = cleanMarkdown || targetStep.lessonMarkdown;
      } else if (/^(?:#{1,4}\s*)?(?:Step|第)/i.test(cleanMarkdown)) {
        targetStep.lessonMarkdown = cleanMarkdown;
      } else if (cleanMarkdown.length > 40) {
        targetStep.lessonMarkdown = `${targetStep.lessonMarkdown}\n\n---\n### 导演追问修订与补充\n${cleanMarkdown}`;
      }
    }

    if (parsedActions.length > 0) {
      const [bible, storyboard] = await Promise.all([
        projectStore.getBible(projectId),
        projectStore.getStoryboard(projectId, episodeId),
      ]);
      const completedById = new Map(
        targetStep.actions
          .filter((a) => a.status === 'done' && a.resultRelativePath)
          .map((a) => [a.id, a.resultRelativePath]),
      );
      const mergedActions = parsedActions.map((act) => {
        const donePath = completedById.get(act.id);
        return donePath
          ? { ...act, status: 'done' as const, resultRelativePath: donePath }
          : act;
      });
      const keptPrevious = targetStep.actions.filter(
        (prev) => !mergedActions.some((na) => na.id === prev.id || na.title === prev.title),
      );
      targetStep.actions = reconcileActionsWithMaterializedAssets(
        [{ ...targetStep, actions: [...keptPrevious, ...mergedActions] }],
        bible,
        storyboard,
      )[0]!.actions;
    }

    session.steps[targetIdx] = targetStep;
  }

  if (conversationUrl) {
    session.conversationUrl = conversationUrl;
  }
  if (sourceMode) {
    session.sourceMode = sourceMode;
  }
  session.streamingStepNumber = undefined;
  session.streamingMarkdown = undefined;
  return session;
}

export async function askCoachInCurrentStep(
  projectId: string,
  opts: AskCoachOptions,
): Promise<GeminiCoachSession> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const question = opts.question.trim();
  if (!question) {
    throw new Error('Question is required / 请输入追问或修改意见');
  }

  const session = await getCoachSession(project.id, episodeId);
  if (!session) {
    throw new Error('Coach session not initialized / 请先创建或启动总导演导学任务');
  }

  const targetStepNumber = opts.stepNumber ?? session.activeStepNumber;
  const stepIdx = session.steps.findIndex((s) => s.stepNumber === targetStepNumber);
  if (stepIdx < 0) {
    throw new Error(`Step ${targetStepNumber} not found in coach session`);
  }

  const step = session.steps[stepIdx]!;
  if (step.status === 'locked') {
    step.status = 'active';
  }
  session.activeStepNumber = step.stepNumber;
  step.turns.push({
    id: `turn_${randomUUID().slice(0, 8)}`,
    role: 'director',
    content: question,
    createdAt: new Date().toISOString(),
  });

  const [currentBlueprint, currentBible] = await Promise.all([
    getStoryBlueprint(project.id, episodeId).catch(() => null),
    projectStore.getBible(project.id).catch(() => null),
  ]);

  const bridgeConnectedForAsk = geminiBridgeHub.isBridgeConnected();
  if (bridgeConnectedForAsk && !geminiBridgeHub.getBridgeStatus().geminiLoggedIn) {
    throw new CoachServiceError(
      'GEMINI_NOT_LOGGED_IN',
      409,
      '浏览器扩展已联机，但网页 Gemini 尚未登录。请先在浏览器登录 gemini.google.com 后再追问。',
    );
  }

  if (bridgeConnectedForAsk) {
    session.streamingStepNumber = step.stepNumber;
    session.streamingMarkdown = '';
    const savedBeforeStream = await saveCoachSession(session);
    geminiBridgeHub.broadcastServerWs({
      type: 'coach:updated',
      projectId: project.id,
      episodeId,
    });

    const prompt = buildGeminiAskPrompt({
      session: savedBeforeStream,
      step,
      question,
      blueprint: currentBlueprint,
      bible: currentBible,
    });

    const runGeminiTurn = async (): Promise<GeminiCoachSession> => {
      const job = geminiBridgeHub.createConnectorJob({
        connector: 'gemini',
        kind: 'gemini_prompt',
        projectId: project.id,
        episodeId,
        stepNumber: step.stepNumber,
        title: `Step ${step.stepNumber} 追问：${question.slice(0, 28)}`,
        progressText: '正在等待 Gemini 推演回复…',
      });
      let webResult: geminiBridgeHub.GeminiWebTurnResult;
      try {
        webResult = await geminiBridgeHub.sendPromptToGeminiWeb({
          projectId: project.id,
          episodeId,
          stepNumber: step.stepNumber,
          conversationUrl: savedBeforeStream.conversationUrl,
          prompt,
          expectImage: false,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        geminiBridgeHub.updateConnectorJob(job.id, {
          status: 'failed',
          progressText: message,
          errorMessage: message,
        });
        const latest = (await getCoachSession(project.id, episodeId)) ?? savedBeforeStream;
        latest.streamingStepNumber = undefined;
        latest.streamingMarkdown = undefined;
        await saveCoachSession(latest);
        geminiBridgeHub.broadcastServerWs({
          type: 'gemini:turn_error',
          projectId: project.id,
          episodeId,
          message,
          payload: { stepNumber: step.stepNumber, error: message },
        });
        geminiBridgeHub.broadcastServerWs({
          type: 'coach:updated',
          projectId: project.id,
          episodeId,
        });
        throw classifyGeminiBridgeError(err) ?? err;
      }

      const latest = (await getCoachSession(project.id, episodeId)) ?? savedBeforeStream;
      await applyCoachStepReply({
        projectId: project.id,
        projectTitle: project.title,
        episodeId,
        aspectRatio: project.aspectRatio,
        fps: project.fps || 24,
        session: latest,
        stepNumber: step.stepNumber,
        rawMarkdown: webResult.markdown || '网页 Gemini 已完成本轮回复。',
        conversationUrl: webResult.conversationUrl,
        sourceMode: 'gemini_web',
      });

      const updated = await saveCoachSession(latest);
      geminiBridgeHub.updateConnectorJob(job.id, {
        status: 'completed',
        progressText: `Step ${step.stepNumber} 回复已同步`,
      });
      geminiBridgeHub.broadcastServerWs({
        type: 'coach:updated',
        projectId: project.id,
        episodeId,
      });
      geminiBridgeHub.broadcastServerWs({
        type: 'gemini:turn_done',
        projectId: project.id,
        episodeId,
        payload: {
          stepNumber: step.stepNumber,
          conversationUrl: updated.conversationUrl,
        },
      });
      return updated;
    };

    if (opts.async === true) {
      void runGeminiTurn().catch(() => undefined);
      return savedBeforeStream;
    }

    return await runGeminiTurn();
  }

  // Offline / Local Ollama Fallback
  const ollamaPrompt = buildGeminiAskPrompt({
    session,
    step,
    question,
    blueprint: currentBlueprint,
    bible: currentBible,
  });
  const ollamaAnswer = await tryOllamaCoachReply(ollamaPrompt);
  const offlineReply =
    ollamaAnswer ??
    [
      `已记录您对 **Step ${step.stepNumber}（${step.title}）** 的修改意见：「${question}」。`,
      ``,
      `当前浏览器扩展尚未连线网页 Gemini（${geminiBridgeHub.getBridgeStatus().extensionDirPath}），您可参考本步现有标准行动卡继续执行，或加载 Chrome/Edge 桥接扩展后再次发送以获得网页 Gemini 的实时深度推演与一键生图。`,
    ].join('\n');

  if (ollamaAnswer) {
    await applyCoachStepReply({
      projectId: project.id,
      projectTitle: project.title,
      episodeId,
      aspectRatio: project.aspectRatio,
      fps: project.fps || 24,
      session,
      stepNumber: step.stepNumber,
      rawMarkdown: ollamaAnswer,
    });
  } else {
    step.turns.push({
      id: `turn_${randomUUID().slice(0, 8)}`,
      role: 'gemini',
      content: offlineReply,
      createdAt: new Date().toISOString(),
    });
    session.streamingStepNumber = undefined;
    session.streamingMarkdown = undefined;
    session.steps[stepIdx] = step;
  }

  const updated = await saveCoachSession(session);
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'gemini:turn_done',
    projectId: project.id,
    episodeId,
    payload: { stepNumber: step.stepNumber },
  });
  return updated;
}

export async function advanceToNextCoachStep(
  projectId: string,
  opts: AdvanceCoachStepOptions,
): Promise<GeminiCoachSession> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );

  const session = await getCoachSession(project.id, episodeId);
  if (!session) {
    throw new Error('Coach session not initialized / 请先创建或启动总导演导学任务');
  }

  const currentStepNumber = opts.currentStepNumber ?? session.activeStepNumber;
  const currentIdx = session.steps.findIndex((s) => s.stepNumber === currentStepNumber);
  if (currentIdx < 0) {
    throw new Error(`Step ${currentStepNumber} not found in coach session`);
  }

  const currentStep = session.steps[currentIdx]!;
  currentStep.status = 'completed';

  const nextIdx = session.steps.findIndex((s) => s.stepNumber > currentStepNumber);
  if (nextIdx < 0) {
    session.streamingStepNumber = undefined;
    session.streamingMarkdown = undefined;
    const finished = await saveCoachSession(session);
    geminiBridgeHub.broadcastServerWs({
      type: 'coach:updated',
      projectId: project.id,
      episodeId,
    });
    return finished;
  }

  const nextStep = session.steps[nextIdx]!;
  nextStep.status = 'active';
  session.activeStepNumber = nextStep.stepNumber;

  const bridgeConnectedForNext = geminiBridgeHub.isBridgeConnected();
  if (!opts.skipGemini && bridgeConnectedForNext && !geminiBridgeHub.getBridgeStatus().geminiLoggedIn) {
    throw new CoachServiceError(
      'GEMINI_NOT_LOGGED_IN',
      409,
      '浏览器扩展已联机，但网页 Gemini 尚未登录。请先登录 gemini.google.com，或点击「跳过 Gemini 直接解锁下一步」。',
    );
  }

  if (!opts.skipGemini && bridgeConnectedForNext) {
    session.streamingStepNumber = nextStep.stepNumber;
    session.streamingMarkdown = '';
    const unlockedSnapshot = await saveCoachSession(session);
    geminiBridgeHub.broadcastServerWs({
      type: 'coach:updated',
      projectId: project.id,
      episodeId,
    });

    const prompt = buildGeminiNextStepPrompt({
      session: unlockedSnapshot,
      completedStep: currentStep,
      nextStep,
      userNote: opts.userNote,
    });

    const runNextStepGemini = async (): Promise<GeminiCoachSession> => {
      let webResult: geminiBridgeHub.GeminiWebTurnResult;
      try {
        webResult = await geminiBridgeHub.sendPromptToGeminiWeb({
          projectId: project.id,
          episodeId,
          stepNumber: nextStep.stepNumber,
          conversationUrl: unlockedSnapshot.conversationUrl,
          prompt,
          expectImage: false,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const latest = (await getCoachSession(project.id, episodeId)) ?? unlockedSnapshot;
        latest.streamingStepNumber = undefined;
        latest.streamingMarkdown = undefined;
        await saveCoachSession(latest);
        geminiBridgeHub.broadcastServerWs({
          type: 'gemini:turn_error',
          projectId: project.id,
          episodeId,
          message,
          payload: { stepNumber: nextStep.stepNumber, error: message },
        });
        geminiBridgeHub.broadcastServerWs({
          type: 'coach:updated',
          projectId: project.id,
          episodeId,
        });
        throw classifyGeminiBridgeError(err) ?? err;
      }

      const latest = (await getCoachSession(project.id, episodeId)) ?? unlockedSnapshot;
      const targetIdx = latest.steps.findIndex((s) => s.stepNumber === nextStep.stepNumber);
      const targetNext = targetIdx >= 0 ? latest.steps[targetIdx]! : nextStep;

      const { cleanMarkdown, parsedActions } = parseStepReplyMarkdown(
        webResult.markdown || targetNext.lessonMarkdown,
        targetNext.stepNumber,
      );

      targetNext.lessonMarkdown = cleanMarkdown || targetNext.lessonMarkdown;
      targetNext.turns.push({
        id: `turn_${randomUUID().slice(0, 8)}`,
        role: 'gemini',
        content: cleanMarkdown || targetNext.lessonMarkdown,
        createdAt: new Date().toISOString(),
      });

      if (parsedActions.length > 0) {
        const [bible, storyboard] = await Promise.all([
          projectStore.getBible(project.id),
          projectStore.getStoryboard(project.id, episodeId),
        ]);
        const reconciled = reconcileActionsWithMaterializedAssets(
          [{ ...targetNext, actions: parsedActions }],
          bible,
          storyboard,
        );
        targetNext.actions = reconciled[0]!.actions;
      }

      latest.conversationUrl = webResult.conversationUrl ?? latest.conversationUrl;
      latest.sourceMode = 'gemini_web';
      latest.streamingStepNumber = undefined;
      latest.streamingMarkdown = undefined;
      if (targetIdx >= 0) {
        latest.steps[targetIdx] = targetNext;
      }

      const updated = await saveCoachSession(latest);
      geminiBridgeHub.broadcastServerWs({
        type: 'coach:updated',
        projectId: project.id,
        episodeId,
      });
      geminiBridgeHub.broadcastServerWs({
        type: 'gemini:turn_done',
        projectId: project.id,
        episodeId,
        payload: {
          stepNumber: targetNext.stepNumber,
          conversationUrl: updated.conversationUrl,
        },
      });
      return updated;
    };

    if (opts.asyncGemini === true) {
      void runNextStepGemini().catch(() => undefined);
      return unlockedSnapshot;
    }

    return await runNextStepGemini();
  }

  // Offline / Local guide mode: nextStep already contains rich tailored lessonMarkdown & actions
  if (nextStep.turns.length === 0 && nextStep.lessonMarkdown) {
    nextStep.turns.push({
      id: `turn_${randomUUID().slice(0, 8)}`,
      role: 'gemini',
      content: nextStep.lessonMarkdown,
      createdAt: new Date().toISOString(),
    });
  }
  session.streamingStepNumber = undefined;
  session.streamingMarkdown = undefined;
  session.steps[nextIdx] = nextStep;

  const updated = await saveCoachSession(session);
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'gemini:turn_done',
    projectId: project.id,
    episodeId,
    payload: { stepNumber: nextStep.stepNumber },
  });
  return updated;
}

export async function selectCoachStep(
  projectId: string,
  opts: SelectCoachStepOptions,
): Promise<GeminiCoachSession> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );

  const session = await getCoachSession(project.id, episodeId);
  if (!session) {
    throw new Error('Coach session not initialized / 请先创建或启动总导演导学任务');
  }

  const target = session.steps.find((s) => s.stepNumber === opts.stepNumber);
  if (!target) {
    throw new Error(`Step ${opts.stepNumber} not found`);
  }
  // Free non-blocking station jump: never trap the director behind locked steps
  if (target.status === 'locked') {
    target.status = 'active';
  }

  session.activeStepNumber = target.stepNumber;
  const saved = await saveCoachSession(session);
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId,
  });
  return saved;
}

export async function importManualStepReply(
  projectId: string,
  opts: ImportManualStepReplyOptions,
): Promise<GeminiCoachSession> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const rawMarkdown = opts.rawMarkdown.trim();
  if (!rawMarkdown) {
    throw new Error('Pasted Gemini reply is empty / 请粘贴 Gemini 单步回复内容');
  }

  const session = await getCoachSession(project.id, episodeId);
  if (!session) {
    throw new Error('Coach session not initialized / 请先初始化总导演会话');
  }

  const targetStepNumber = opts.stepNumber ?? session.activeStepNumber;
  const stepIdx = session.steps.findIndex((s) => s.stepNumber === targetStepNumber);
  if (stepIdx < 0) {
    throw new Error(`Step ${targetStepNumber} not found`);
  }

  session.activeStepNumber = session.steps[stepIdx]!.stepNumber;
  await applyCoachStepReply({
    projectId: project.id,
    projectTitle: project.title,
    episodeId,
    aspectRatio: project.aspectRatio,
    fps: project.fps || 24,
    session,
    stepNumber: targetStepNumber,
    rawMarkdown,
    replaceTargetLessonOnManual: true,
  });

  const saved = await saveCoachSession(session);
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'gemini:turn_done',
    projectId: project.id,
    episodeId,
    payload: { stepNumber: targetStepNumber },
  });
  return saved;
}

// ============================================================================
// Reference Auto-Gathering & Automatic Image Generation + Bible/Storyboard Backfill
// ============================================================================

export async function collectAutoReferencePaths(params: {
  projectDir: string;
  bible: SeriesBible;
  storyboard: Storyboard;
  action: CoachStepActionCard;
}): Promise<string[]> {
  const { projectDir, bible, storyboard, action } = params;
  const resolved = resolveAutoReferenceItems({
    action,
    bible,
    storyboard,
    maxCount: 6,
  });
  const refs = new Set<string>(resolved.map((item) => item.path));

  const role = action.targetRole ?? 'general';
  if ((role === 'shot_keyframe_a' || role === 'shot_keyframe_b') && refs.size < 6) {
    // Include only user-uploaded extra reference images (never sweep invalidated/archived master faces from character/location dirs)
    const archivedHistoricalPaths = new Set<string>();
    for (const ch of bible.characters) {
      for (const c of ch.masterCandidates ?? []) {
        if (c.path && c.path !== ch.masterImage) archivedHistoricalPaths.add(c.path);
      }
      for (const v of ch.variants) {
        for (const c of v.gridCandidates ?? []) {
          if (c.path && c.path !== v.gridImage2x2) archivedHistoricalPaths.add(c.path);
        }
      }
    }
    const masterRelDirs = [STUDIO_DIRS.mastersUploads, '01_Ingredients_Masters'];
    for (const relDir of masterRelDirs) {
      const absDir = path.join(projectDir, ...relDir.split('/'));
      try {
        const files = await fs.readdir(absDir, { withFileTypes: true });
        for (const f of files) {
          if (refs.size >= 6) break;
          if (f.isFile() && isRasterImagePath(f.name)) {
            const relPosix = path.posix.join(relDir, f.name);
            if (!archivedHistoricalPaths.has(relPosix)) {
              refs.add(relPosix);
            }
          }
        }
      } catch {
        // ignore if directory missing
      }
    }
  }

  return Array.from(refs).slice(0, 6);
}

export function findMatchingShotForAction(
  storyboard: Storyboard,
  action: CoachStepActionCard,
): ShotItem | undefined {
  return resolveShotTarget(storyboard.shots, {
    targetEntityId: action.targetEntityId,
    actionId: action.id,
    targetFileName: action.targetFileName,
    title: action.title,
    allowFallbackWhenUnspecified: !action.targetEntityId,
  });
}

export async function readAttachmentsFromRelativePaths(
  projectDir: string,
  relPaths: readonly string[],
): Promise<GeminiAttachmentPayload[]> {
  const attachments: GeminiAttachmentPayload[] = [];
  for (const rel of relPaths.slice(0, 6)) {
    if (!isRasterImagePath(rel)) continue;
    try {
      const absPath = resolveInsideProjectDir(projectDir, rel);
      const buf = await fs.readFile(absPath);
      if (buf.length === 0) continue;
      attachments.push({
        fileName: path.basename(absPath),
        mimeType: getMimeTypeForImage(absPath),
        dataBase64: buf.toString('base64'),
        localPath: absPath,
      });
    } catch {
      // skip missing reference files
    }
  }
  return attachments;
}

export async function executeCoachImageAction(
  projectId: string,
  opts: ExecuteCoachImageActionOptions,
): Promise<{ session: GeminiCoachSession; savedRelativePath: string }> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );

  await ensureIndustrialDirectories(project.id);
  const session = await getCoachSession(project.id, episodeId);
  if (!session) {
    throw new Error('Coach session not initialized / 请先创建或启动总导演导学任务');
  }

  const stepIdx = session.steps.findIndex((s) => s.stepNumber === opts.stepNumber);
  if (stepIdx < 0) {
    throw new Error(`Step ${opts.stepNumber} not found`);
  }
  const step = session.steps[stepIdx]!;
  const actionIdx = step.actions.findIndex((a) => a.id === opts.actionId);
  if (actionIdx < 0) {
    throw new Error(`Action ${opts.actionId} not found in Step ${opts.stepNumber}`);
  }
  const action = step.actions[actionIdx]!;

  const prompt = (opts.promptOverride?.trim() || action.promptOrCode).trim();
  if (!prompt) {
    throw new Error('Image prompt is empty / 生图提示词不能为空');
  }

  action.status = 'running';
  step.actions[actionIdx] = action;
  session.steps[stepIdx] = step;
  await saveCoachSession(session);
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId,
  });

  const projectDir = projectStore.getProjectDir(project.id);
  const [bible, storyboard] = await Promise.all([
    projectStore.getBible(project.id),
    projectStore.getStoryboard(project.id, episodeId),
  ]);

  const resolvedRefs =
    Array.isArray(opts.referencePaths)
      ? opts.referencePaths.filter((p) => typeof p === 'string' && isRasterImagePath(p))
      : await collectAutoReferencePaths({
          projectDir,
          bible,
          storyboard,
          action,
        });

  const attachments = await readAttachmentsFromRelativePaths(projectDir, resolvedRefs);

  let webResult: geminiBridgeHub.GeminiWebTurnResult;
  try {
    webResult = await geminiBridgeHub.sendPromptToGeminiWeb({
      projectId: project.id,
      episodeId,
      stepNumber: step.stepNumber,
      conversationUrl: session.conversationUrl,
      prompt,
      attachments,
      expectImage: true,
      timeoutMs: 160_000,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    action.status = 'error';
    step.actions[actionIdx] = action;
    session.steps[stepIdx] = step;
    await saveCoachSession(session);
    geminiBridgeHub.broadcastServerWs({
      type: 'gemini:turn_error',
      projectId: project.id,
      episodeId,
      message,
      payload: { stepNumber: step.stepNumber, actionId: action.id, error: message },
    });
    geminiBridgeHub.broadcastServerWs({
      type: 'coach:updated',
      projectId: project.id,
      episodeId,
    });
    throw err;
  }

  if (!webResult.imagesBase64 || webResult.imagesBase64.length === 0) {
    const message = '网页 Gemini 本轮仅返回了文本而未生成高清图片，请微调生图提示词后重试。';
    action.status = 'error';
    step.actions[actionIdx] = action;
    session.steps[stepIdx] = step;
    await saveCoachSession(session);
    geminiBridgeHub.broadcastServerWs({
      type: 'gemini:turn_error',
      projectId: project.id,
      episodeId,
      message,
      payload: { stepNumber: step.stepNumber, actionId: action.id, error: message },
    });
    geminiBridgeHub.broadcastServerWs({
      type: 'coach:updated',
      projectId: project.id,
      episodeId,
    });
    throw new Error(message);
  }

  // Pick largest image payload (avoids small avatar/thumbnails if any slipped in)
  const primaryImage = [...webResult.imagesBase64].sort(
    (a, b) => b.dataBase64.length - a.dataBase64.length,
  )[0]!;
  const cleanBase64 = primaryImage.dataBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  const imageBuffer = Buffer.from(cleanBase64, 'base64');
  const ext = getExtForMime(primaryImage.mimeType);

  const role: CoachTargetRole = action.targetRole ?? 'general';
  const preTargetCharForGrid =
    role === 'character_grid'
      ? resolveCharacterTarget(
          bible.characters,
          {
            targetEntityId: action.targetEntityId,
            actionId: action.id,
            targetFileName: action.targetFileName,
            title: action.title,
            prompt,
            allowFallbackWhenUnspecified: !action.targetEntityId,
          },
          (list) => list.find((c) => !isRasterImagePath(c.variants[0]?.gridImage2x2)) ?? list[0],
        )
      : undefined;
  const preMatchedShot =
    role === 'shot_keyframe_a' || role === 'shot_keyframe_b'
      ? findMatchingShotForAction(storyboard, action)
      : undefined;

  if (role === 'character_grid' && !preTargetCharForGrid) {
    throw new Error(
      `未找到目标角色（targetEntityId=${action.targetEntityId ?? '未指定'}），已取消写入四视图以防产生孤儿文件。`,
    );
  }
  if ((role === 'shot_keyframe_a' || role === 'shot_keyframe_b') && !preMatchedShot) {
    throw new Error(
      `未找到目标镜头（targetEntityId=${action.targetEntityId ?? '未指定'}），已取消写入关键帧以防产生孤儿文件。`,
    );
  }

  const normalizedTarget = normalizeTargetArchivePath(
    action.targetFileName || `${action.id}${ext}`,
    role,
  );
  const targetDirPosix = path.posix.dirname(normalizedTarget);
  const rawBaseName = path.posix.basename(normalizedTarget);
  const stemWithoutExt = rawBaseName.replace(/\.[a-zA-Z0-9]+$/, '');
  const safeStem = projectStore.sanitizeFileName(stemWithoutExt || action.id) || `asset_${Date.now()}`;
  const fileName = `${safeStem}${ext}`;
  const savedRelativePath = path.posix.join(targetDirPosix, fileName);
  const absTargetPath = resolveInsideProjectDir(projectDir, savedRelativePath);

  await projectStore.ensureDirSafe(path.dirname(absTargetPath));
  await fs.writeFile(absTargetPath, imageBuffer);

  // Automatic backfill into Series Bible or Storyboard
  let updatedBible = false;
  let updatedStoryboard = false;

  if (role === 'character_master') {
    let targetChar = resolveCharacterTarget(
      bible.characters,
      {
        targetEntityId: action.targetEntityId,
        actionId: action.id,
        targetFileName: action.targetFileName,
        title: action.title,
        prompt,
        allowFallbackWhenUnspecified: !action.targetEntityId,
      },
      (list) => list.find((c) => !isRasterImagePath(c.masterImage)) ?? list[0],
    );
    if (!targetChar) {
      const newId = action.targetEntityId || `char_${Date.now().toString(36)}`;
      targetChar = {
        id: newId,
        name: action.title.replace(/生成|骨相|定妆|母版图|[「」]/g, '').trim() || '主角',
        boneStructurePrompt: prompt.slice(0, 180),
        mannequinColor: '#38bdf8',
        heightCm: 175,
        defaultVoice: 'zh-CN-YunxiNeural',
        masterImage: savedRelativePath,
        variants: [
          {
            id: `${newId}_default`,
            name: '日常主造型',
            wardrobePrompt: 'signature contemporary wardrobe',
            status: 'draft',
          },
        ],
      };
      bible.characters.push(targetChar);
    } else {
      targetChar.masterImage = savedRelativePath;
    }
    await projectStore.saveBible(project.id, bible);
    updatedBible = true;
  } else if (role === 'character_grid' && preTargetCharForGrid) {
    const targetVariant = preTargetCharForGrid.variants[0] ?? {
      id: `${preTargetCharForGrid.id}_default`,
      name: '日常主造型',
      wardrobePrompt: 'signature wardrobe',
      status: 'ready' as const,
    };
    targetVariant.gridImage2x2 = savedRelativePath;
    targetVariant.status = 'ready';
    if (preTargetCharForGrid.variants.length === 0) {
      preTargetCharForGrid.variants.push(targetVariant);
    }
    await projectStore.saveBible(project.id, bible);
    updatedBible = true;
  } else if (role === 'location_master') {
    let targetLoc = resolveLocationTarget(bible.locations, {
      targetEntityId: action.targetEntityId,
      actionId: action.id,
      targetFileName: action.targetFileName,
      title: action.title,
      prompt,
      allowFallbackWhenUnspecified: !action.targetEntityId,
    });
    if (!targetLoc) {
      const newLocId = action.targetEntityId || `loc_${Date.now().toString(36)}`;
      targetLoc = {
        id: newLocId,
        name: action.title.replace(/生成|场景|母版|方位锁定|[「」]/g, '').trim() || '主场景',
        roomPreset: 'neon_cafe_booth',
        compassNotes: ROOM_PRESETS.neon_cafe_booth.compassSummaryZh,
        lightingMood: ROOM_PRESETS.neon_cafe_booth.lightingDefaultZh,
        environmentPrompt: prompt.slice(0, 220),
        conceptImage: savedRelativePath,
        status: 'ready',
      };
      bible.locations.push(targetLoc);
    } else {
      targetLoc.conceptImage = savedRelativePath;
      targetLoc.status = 'ready';
    }
    await projectStore.saveBible(project.id, bible);
    updatedBible = true;
  } else if (role === 'prop_master') {
    let targetProp = resolvePropTarget(bible.props, {
      targetEntityId: action.targetEntityId,
      actionId: action.id,
      targetFileName: action.targetFileName,
      title: action.title,
      prompt,
      allowFallbackWhenUnspecified: !action.targetEntityId,
    });
    if (!targetProp) {
      const newPropId = action.targetEntityId || `prop_${Date.now().toString(36)}`;
      targetProp = {
        id: newPropId,
        name: action.title.replace(/生成|关键道具|微距母版|[「」]/g, '').trim() || '核心道具',
        category: 'token',
        anchorPrompt: prompt.slice(0, 180),
        referenceImage: savedRelativePath,
        status: 'ready',
      };
      bible.props.push(targetProp);
    } else {
      targetProp.referenceImage = savedRelativePath;
      targetProp.status = 'ready';
    }
    await projectStore.saveBible(project.id, bible);
    updatedBible = true;
  } else if ((role === 'shot_keyframe_a' || role === 'shot_keyframe_b') && preMatchedShot) {
    const candId = `kf_gemini_${Date.now()}_${randomUUID().slice(0, 4)}`;
    const candidate: MediaCandidate = {
      id: candId,
      path: savedRelativePath,
      source: 'agent',
      prompt,
      createdAt: new Date().toISOString(),
      notes: `Gemini Web Coach Step ${step.stepNumber}: ${action.title}`,
    };
    if (role === 'shot_keyframe_a') {
      preMatchedShot.keyframeACandidates.push(candidate);
      preMatchedShot.activeKeyframeAId = candId;
    } else {
      preMatchedShot.keyframeBCandidates.push(candidate);
      preMatchedShot.activeKeyframeBId = candId;
      preMatchedShot.interpolationMode = 'start_end';
    }
    if (
      !preMatchedShot.status ||
      preMatchedShot.status === 'planned' ||
      preMatchedShot.status === 'blockout_ready'
    ) {
      preMatchedShot.status = 'keyframe_ready';
    }
    await projectStore.saveStoryboard(project.id, episodeId, storyboard);
    updatedStoryboard = true;
  }

  action.status = 'done';
  action.resultRelativePath = savedRelativePath;
  action.referencePaths = resolvedRefs;
  step.actions[actionIdx] = action;
  step.turns.push({
    id: `turn_${randomUUID().slice(0, 8)}`,
    role: 'gemini',
    content:
      webResult.markdown?.trim() ||
      `已由网页 Gemini 生成高清图像并自动归档至 \`${savedRelativePath}\`。`,
    createdAt: new Date().toISOString(),
    images: [savedRelativePath],
  });

  session.conversationUrl = webResult.conversationUrl ?? session.conversationUrl;
  session.sourceMode = 'gemini_web';
  session.steps[stepIdx] = step;
  const savedSession = await saveCoachSession(session);

  geminiBridgeHub.broadcastServerWs({
    type: 'media:ingested',
    projectId: project.id,
    episodeId,
    relativePath: savedRelativePath,
  });
  if (updatedBible) {
    geminiBridgeHub.broadcastServerWs({
      type: 'bible:updated',
      projectId: project.id,
    });
  }
  if (updatedStoryboard) {
    geminiBridgeHub.broadcastServerWs({
      type: 'storyboard:updated',
      projectId: project.id,
      episodeId,
    });
  }
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'gemini:turn_done',
    projectId: project.id,
    episodeId,
    relativePath: savedRelativePath,
    payload: {
      stepNumber: step.stepNumber,
      actionId: action.id,
      savedRelativePath,
      conversationUrl: savedSession.conversationUrl,
    },
  });

  return {
    session: savedSession,
    savedRelativePath,
  };
}

export async function refreshCoachStepsFromWorkspace(
  projectId: string,
  episodeId = 'ep01',
): Promise<GeminiCoachSession> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const safeEp = projectStore.sanitizeSlug(
    episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const directorySpec = await ensureIndustrialDirectories(project.id);
  const [blueprint, bible, storyboard, existingSession, colabDrivePath] = await Promise.all([
    getStoryBlueprint(project.id, safeEp),
    projectStore.getBible(project.id),
    projectStore.getStoryboard(project.id, safeEp),
    getCoachSession(project.id, safeEp),
    resolveExpectedColabDrivePath(project.id),
  ]);

  const filmStockPrompt =
    blueprint.filmStockPrompt || existingSession?.filmStockPrompt || project.stylePrompt || DEFAULT_FILM_STOCK;

  const rebuiltSteps = buildTailoredStepsFromProductionAssets({
    projectId: project.id,
    episodeId: safeEp,
    aspectRatio: project.aspectRatio,
    fps: project.fps || 24,
    filmStockPrompt,
    blueprint,
    bible,
    storyboard,
    directorySpec,
    colabDrivePath,
  });

  // Merge preserved turns, status, custom action cards, and generated candidatePaths from previous session
  const prevByNum = new Map((existingSession?.steps ?? []).map((s) => [s.stepNumber, s]));
  const mergedSteps: CoachStepNode[] = rebuiltSteps.map((step) => {
    const prev = prevByNum.get(step.stepNumber);
    const prevActMap = new Map((prev?.actions ?? []).map((a) => [a.id, a]));
    const rebuiltIds = new Set(step.actions.map((a) => a.id));
    const mergedActions = step.actions.map((act) => {
      const oldAct = prevActMap.get(act.id);
      if (!oldAct) return act;
      return {
        ...act,
        resultRelativePath: act.resultRelativePath ?? oldAct.resultRelativePath,
        candidatePaths: oldAct.candidatePaths ?? act.candidatePaths,
        status: act.resultRelativePath || oldAct.resultRelativePath ? ('done' as const) : act.status,
      };
    });
    const customActions = (prev?.actions ?? []).filter((a) => !rebuiltIds.has(a.id));
    return {
      ...step,
      status: prev?.status ?? 'active',
      actions: [...mergedActions, ...customActions],
      turns: prev?.turns && prev.turns.length > 0 ? prev.turns : step.turns,
    };
  });

  const reconciled = reconcileActionsWithMaterializedAssets(mergedSteps, bible, storyboard);
  const spec = ASPECT_SPECS[project.aspectRatio];
  const overviewMarkdown = [
    `## 《${project.title}》 · StageCut 全链路制片总览`,
    ``,
    `> **全片规格锁死**：画幅 \`${project.aspectRatio}\` (${spec.width}×${spec.height}) · 帧率 \`${project.fps || 24}fps\` · 胶片与影调 \`${filmStockPrompt}\``,
    ``,
    `- **一句话故事核 (Logline)**：${blueprint.logline}`,
    `- **黄金前 3 秒钩子**：${blueprint.openingHook3s}`,
    ...(blueprint.lightingArcNotes ? [`- **物理光影闭环**：${blueprint.lightingArcNotes}`] : []),
    ...(blueprint.soundDesignNotes ? [`- **声画对位总纲**：${blueprint.soundDesignNotes}`] : []),
    `- **核心人物**：${bible.characters.map((c) => `${c.name}（${c.role ?? '主演'}）`).join('、')}`,
    `- **主拍摄空间**：${bible.locations.map((l) => l.name).join('、')}`,
  ].join('\n');

  const saved = await saveCoachSession({
    schemaVersion: SCHEMA_VERSION,
    projectId: project.id,
    episodeId: safeEp,
    conversationUrl: existingSession?.conversationUrl,
    sourceMode: existingSession?.sourceMode ?? 'offline_guide',
    aspectRatio: project.aspectRatio,
    fps: project.fps || 24,
    filmStockPrompt,
    rawPremise: blueprint.rawPremise || existingSession?.rawPremise || '',
    genre: blueprint.genre || existingSession?.genre || '电影感短片',
    overviewMarkdown,
    directorySpec,
    activeStepNumber: existingSession?.activeStepNumber ?? 1,
    steps: reconciled,
    updatedAt: new Date().toISOString(),
  });

  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId: safeEp,
  });

  return saved;
}

const ASPECT_RATIO_TOKEN_RE = /(?<![\d:])(?:9:16|16:9|2\.39:1)(?![\d:])/gi;

const projectAspectLocks = new Map<string, Promise<void>>();

function withProjectAspectLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const key = projectStore.sanitizeSlug(projectId);
  const prev = projectAspectLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  projectAspectLocks.set(key, tail);
  void tail.finally(() => {
    if (projectAspectLocks.get(key) === tail) {
      projectAspectLocks.delete(key);
    }
  });
  return next;
}

/**
 * Rewrites embedded aspect ratio and pixel-dimension declarations in prompts/Markdown
 * to match the project's active `aspectRatio`.
 */
export function alignPromptAspectRatio(prompt: string, aspectRatio: AspectRatio): string {
  if (!prompt) return prompt;
  const spec = ASPECT_SPECS[aspectRatio];
  return prompt
    .replace(
      /(\[Veo\s+3\.1\s*·\s*)(?<![\d:])(?:9:16|16:9|2\.39:1)(?![\d:])(?:\s*\(\s*\d+\s*([x×])\s*\d+\s*\))?/gi,
      (_m, prefix: string, sep?: string) =>
        `${prefix}${aspectRatio} (${spec.width}${sep ?? 'x'}${spec.height})`,
    )
    .replace(
      /\b(Aspect\s+Ratio)\s*(:)?\s*(?<![\d:])(?:9:16|16:9|2\.39:1)(?![\d:])(?:\s*\(\s*\d+\s*([x×])\s*\d+\s*\))?/gi,
      (_m, label: string, colon?: string, sep?: string) => {
        if (colon) {
          return `${label}: ${aspectRatio} (${spec.width}${sep ?? 'x'}${spec.height})`;
        }
        if (sep) {
          return `${label} ${aspectRatio} (${spec.width}${sep}${spec.height})`;
        }
        return `${label} ${aspectRatio}`;
      },
    )
    .replace(
      /(?<![\d:])(?:9:16|16:9|2\.39:1)(?![\d:])(?=\s*,?\s*24\s*fps\b)/gi,
      aspectRatio,
    )
    .replace(
      /(\[Optical Lens[^\]]*?,\s*)(?<![\d:])(?:9:16|16:9|2\.39:1)(?![\d:])/gi,
      `$1${aspectRatio}`,
    )
    .replace(
      /画幅\s*([`']?)(?<![\d:])(?:9:16|16:9|2\.39:1)(?![\d:])\1(?:\s*\(\s*\d+\s*[x×]\s*\d+\s*\))?/gi,
      (_m, quote: string) => `画幅 ${quote}${aspectRatio}${quote} (${spec.width}×${spec.height})`,
    );
}

function alignBlueprintCopyAspectRatio(text: string, aspectRatio: AspectRatio): string {
  if (!text) return text;
  const spec = ASPECT_SPECS[aspectRatio];
  return alignPromptAspectRatio(text, aspectRatio)
    .replace(
      /(?<![\d:])(?:1080×1920|1920×1080|1920×804|1080x1920|1920x1080|1920x804)(?!\d)/g,
      `${spec.width}×${spec.height}`,
    )
    .replace(
      new RegExp(`${ASPECT_RATIO_TOKEN_RE.source}(?=\\s*[\`）)]*(?:\\s*（[^）]*）)?\\s*(?:原生生成|（4\\s*像素|·))`, 'gi'),
      aspectRatio,
    );
}

/**
 * Cascades a project-level `aspectRatio` change across all existing episodes in-place:
 * 1. Recomputes preset 180°-safe camera rigs in existing `stage_layout.json` files (preserving custom cameras & fixtures)
 * 2. Updates `shot.veoPrompt` in `storyboard.json` without touching existing renders/takes
 * 3. Updates technical-lock text in existing `story_blueprint.json` files
 * 4. Updates existing `gemini_coach.json` prompts & overview in-place (preserving custom action cards & step statuses)
 */
export async function cascadeProjectAspectRatioChange(projectId: string): Promise<void> {
  return withProjectAspectLock(projectId, async () => {
    const project = await projectStore.getProject(projectId);
    if (!project) return;

    const epIds =
      project.episodes.length > 0
        ? project.episodes.map((ep) => ep.id)
        : [project.defaultEpisodeId || 'ep01'];

    for (const epId of epIds) {
      const safeEp = projectStore.sanitizeSlug(epId, 'ep01');

      // 1. Update Storyboard `veoPrompt` in-place via serialized write lock
      const storyboardChanged = await projectStore.updateStoryboard(project.id, safeEp, (board) => {
        let changed = false;
        for (const shot of board.shots) {
          const nextPrompt = alignPromptAspectRatio(shot.veoPrompt, project.aspectRatio);
          if (nextPrompt !== shot.veoPrompt) {
            shot.veoPrompt = nextPrompt;
            changed = true;
          }
        }
        return changed;
      });
      if (storyboardChanged) {
        geminiBridgeHub.broadcastServerWs({
          type: 'storyboard:updated',
          projectId: project.id,
          episodeId: safeEp,
        });
      }

      // 2. Recompute ONLY preset cameras on any existing `stage_layout.json` while preserving custom cameras & fixtures
      const storyboard = await projectStore.getStoryboard(project.id, safeEp);
      const sceneIds = Array.from(
        new Set(storyboard.scenes.length > 0 ? storyboard.scenes.map((sc) => sc.id) : ['sc01']),
      );
      const projDir = projectStore.getProjectDir(project.id);
      for (const rawSceneId of sceneIds) {
        const safeSc = projectStore.sanitizeSlug(rawSceneId, 'sc01');
        const hasLayout =
          (await pathExists(projectStore.getStageLayoutJsonPath(project.id, safeEp, safeSc))) ||
          (await pathExists(path.join(projDir, 'episodes', safeEp, 'scenes', safeSc, 'stage_layout.json'))) ||
          (await pathExists(path.join(projDir, 'scenes', safeSc, 'stage_layout.json')));
        if (!hasLayout) continue;

        const stageLayout = await projectStore.getStageLayout(project.id, safeEp, safeSc);
        if (stageLayout.actors.length === 0 && stageLayout.cameras.length === 0) continue;

        const actorA = stageLayout.actors[0] ?? {
          position: [-1, 0, 0] as [number, number, number],
          heightCm: 178,
        };
        const actorB = stageLayout.actors[1] ?? {
          position: [1, 0, 0] as [number, number, number],
          heightCm: 168,
        };
        const rig180 = compute180DegreeRig(actorA, actorB, stageLayout.safeSideSign || 1, {
          roomPreset: stageLayout.roomPreset,
          fixtures: stageLayout.fixtures,
          aspectRatio: project.aspectRatio,
        });
        const rigById = new Map(rig180.cameras.map((cam) => [cam.id, cam]));
        const nextCameras =
          stageLayout.cameras.length > 0
            ? stageLayout.cameras.map((cam) => rigById.get(cam.id) ?? cam)
            : rig180.cameras;

        await projectStore.saveStageLayout(project.id, safeEp, safeSc, {
          ...stageLayout,
          cameras: nextCameras,
        });
        geminiBridgeHub.broadcastServerWs({
          type: 'stage_layout:updated',
          projectId: project.id,
          episodeId: safeEp,
          sceneId: safeSc,
        });
      }

      // 3. Update existing `story_blueprint.json` without synthesizing missing ones
      const sysBpPath = path.join(projectStore.getSystemDir(project.id), 'episodes', safeEp, 'story_blueprint.json');
      const legacyBpPath = path.join(projDir, 'episodes', safeEp, 'story_blueprint.json');
      const legacyRootBpPath =
        safeEp === project.defaultEpisodeId ? path.join(projDir, 'story_blueprint.json') : '';
      const hasBlueprint =
        (await pathExists(sysBpPath)) ||
        (await pathExists(legacyBpPath)) ||
        (Boolean(legacyRootBpPath) && (await pathExists(legacyRootBpPath)));
      if (hasBlueprint) {
        const bp = await getStoryBlueprint(project.id, safeEp);
        const nextSop = bp.sopMarkdown
          ? alignBlueprintCopyAspectRatio(bp.sopMarkdown, project.aspectRatio)
          : undefined;
        const nextSteps = bp.masterSopSteps?.map((step) => ({
          ...step,
          whyExplanation: alignBlueprintCopyAspectRatio(step.whyExplanation ?? '', project.aspectRatio),
        }));
        await saveStoryBlueprint(
          project.id,
          {
            ...bp,
            sopMarkdown: nextSop,
            masterSopSteps: nextSteps,
          },
          safeEp,
        );
        geminiBridgeHub.broadcastServerWs({
          type: 'blueprint:updated',
          projectId: project.id,
          episodeId: safeEp,
        });
      }

      // 4. Update existing `gemini_coach.json` in-place (preserving custom actions & locked/completed step statuses)
      const existingCoach = await getCoachSession(project.id, safeEp);
      if (existingCoach) {
        const updatedSession: GeminiCoachSession = {
          ...existingCoach,
          aspectRatio: project.aspectRatio,
          overviewMarkdown: alignBlueprintCopyAspectRatio(
            existingCoach.overviewMarkdown,
            project.aspectRatio,
          ),
          steps: existingCoach.steps.map((step) => ({
            ...step,
            summary: alignBlueprintCopyAspectRatio(step.summary, project.aspectRatio),
            lessonMarkdown: alignBlueprintCopyAspectRatio(step.lessonMarkdown, project.aspectRatio),
            acceptanceCriteria: step.acceptanceCriteria.map((c) =>
              alignBlueprintCopyAspectRatio(c, project.aspectRatio),
            ),
            actions: step.actions.map((act) => ({
              ...act,
              promptOrCode: alignPromptAspectRatio(act.promptOrCode, project.aspectRatio),
            })),
          })),
          updatedAt: new Date().toISOString(),
        };
        await saveCoachSession(updatedSession);
        geminiBridgeHub.broadcastServerWs({
          type: 'coach:updated',
          projectId: project.id,
          episodeId: safeEp,
        });
      }
    }
  });
}
