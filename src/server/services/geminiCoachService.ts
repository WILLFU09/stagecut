import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ASPECT_SPECS, compute180DegreeRig, ROOM_PRESETS, STUDIO_DIRS } from '../../shared/presets';
import { resolveAutoReferenceItems } from '../../shared/referenceResolver';
import {
  isCoachActionKind,
  isCoachTargetRole,
  isRoomPresetId,
  normalizeGeminiCoachSession,
  normalizeStoryBlueprint,
  SCHEMA_VERSION,
  type AspectRatio,
  type CoachActionKind,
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
import * as geminiBridgeHub from './geminiBridgeHub';
import type { GeminiAttachmentPayload } from './geminiBridgeHub';
import * as googleDriveSyncService from './googleDriveSyncService';
import { buildColorMatchSnippet } from './colabColorMatch';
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

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonSafe(filePath: string): Promise<unknown> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function resolveInsideProjectDir(projectDir: string, relativePath: string): string {
  const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const baseResolved = path.resolve(projectDir);
  const absResolved = path.resolve(baseResolved, ...cleaned.split('/'));
  if (absResolved !== baseResolved && !absResolved.startsWith(`${baseResolved}${path.sep}`)) {
    throw new Error(`Security violation: path escapes project directory (${relativePath})`);
  }
  return absResolved;
}

function getCoachFilePath(projectId: string, episodeId: string): string {
  const safeEp = projectStore.sanitizeSlug(episodeId, 'ep01');
  return path.join(projectStore.getSystemDir(projectId), 'episodes', safeEp, 'gemini_coach.json');
}

function getLegacyCoachFilePath(projectId: string, episodeId: string): string {
  const safeEp = projectStore.sanitizeSlug(episodeId, 'ep01');
  return path.join(projectStore.getProjectDir(projectId), 'episodes', safeEp, 'gemini_coach.json');
}

function resolveMastersSubdirByRoleOrFile(fileName: string, role?: CoachTargetRole): string {
  if (role === 'character_master' || role === 'character_grid') {
    return STUDIO_DIRS.mastersCharacters;
  }
  if (role === 'location_master') {
    return STUDIO_DIRS.mastersLocations;
  }
  if (role === 'prop_master') {
    return STUDIO_DIRS.mastersProps;
  }
  if (/^ENV_/i.test(fileName)) return STUDIO_DIRS.mastersLocations;
  if (/^PROP_/i.test(fileName)) return STUDIO_DIRS.mastersProps;
  if (/^CHAR_/i.test(fileName)) return STUDIO_DIRS.mastersCharacters;
  return STUDIO_DIRS.mastersUploads;
}

/**
 * Normalizes legacy English or flat filenames into the canonical 01~07 Chinese directory layout.
 */
export function normalizeTargetArchivePath(rawTarget: string, role?: CoachTargetRole): string {
  const cleaned = rawTarget
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/^projects\/[^/]+\//i, '');

  const rawFile = path.posix.basename(cleaned) || 'asset.png';
  const safeFile = projectStore.sanitizeFileName(rawFile);

  if (cleaned.startsWith(`${STUDIO_DIRS.scripts}/`)) {
    return path.posix.join(STUDIO_DIRS.scripts, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.mastersCharacters}/`)) {
    return path.posix.join(STUDIO_DIRS.mastersCharacters, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.mastersLocations}/`)) {
    return path.posix.join(STUDIO_DIRS.mastersLocations, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.mastersProps}/`)) {
    return path.posix.join(STUDIO_DIRS.mastersProps, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.mastersUploads}/`)) {
    return path.posix.join(STUDIO_DIRS.mastersUploads, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.masters}/`)) {
    return path.posix.join(resolveMastersSubdirByRoleOrFile(safeFile, role), safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.blockouts}/`)) {
    return path.posix.join(STUDIO_DIRS.blockouts, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.keyframes}/`)) {
    return path.posix.join(STUDIO_DIRS.keyframes, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.videos}/`)) {
    return path.posix.join(STUDIO_DIRS.videos, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.audio}/`)) {
    return path.posix.join(STUDIO_DIRS.audio, safeFile);
  }
  if (cleaned.startsWith(`${STUDIO_DIRS.exports}/`)) {
    return path.posix.join(STUDIO_DIRS.exports, safeFile);
  }

  // Legacy path prefix redirection
  if (/^01_Ingredients_Masters\//i.test(cleaned)) {
    return path.posix.join(resolveMastersSubdirByRoleOrFile(safeFile, role), safeFile);
  }
  if (/^bible\/characters\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.mastersCharacters, safeFile);
  }
  if (/^bible\/locations\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.mastersLocations, safeFile);
  }
  if (/^bible\/props\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.mastersProps, safeFile);
  }
  if (/^(?:bible\/uploads|uploads)\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.mastersUploads, safeFile);
  }
  if (/^(?:05_Blockouts_3D|(?:episodes\/[^/]+\/)?blockouts)\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.blockouts, safeFile);
  }
  if (/^(?:02_Keyframes_Relit|(?:episodes\/[^/]+\/)?keyframes)\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.keyframes, safeFile);
  }
  if (/^(?:03_Flow_Raw_Clips|(?:episodes\/[^/]+\/)?(?:videos|flow_inbox))\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.videos, safeFile);
  }
  if (/^(?:04_Audio_Stems|(?:episodes\/[^/]+\/)?(?:audio|stems))\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.audio, safeFile);
  }
  if (/^(?:06_Exports_Final|(?:episodes\/[^/]+\/)?exports)\//i.test(cleaned)) {
    return path.posix.join(STUDIO_DIRS.exports, safeFile);
  }

  // Bare filename fallback routed by role or naming convention
  if (
    role === 'character_master' ||
    role === 'character_grid' ||
    role === 'location_master' ||
    role === 'prop_master'
  ) {
    return path.posix.join(resolveMastersSubdirByRoleOrFile(safeFile, role), safeFile);
  }
  if (role === 'shot_keyframe_a' || role === 'shot_keyframe_b') {
    return path.posix.join(STUDIO_DIRS.keyframes, safeFile);
  }

  if (/^(?:CHAR|ENV|PROP)_/i.test(safeFile)) {
    return path.posix.join(resolveMastersSubdirByRoleOrFile(safeFile, role), safeFile);
  }
  if (/^BLK_/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.blockouts, safeFile);
  }
  if (/^RAW_/i.test(safeFile) || /\.(?:mp4|mov|webm|mkv)$/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.videos, safeFile);
  }
  if (/\.(?:wav|mp3|ogg|flac|m4a|srt)$/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.audio, safeFile);
  }
  if (/^FINAL_/i.test(safeFile) || /\.fcpxml$/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.exports, safeFile);
  }
  if (/\.md$/i.test(safeFile)) {
    return path.posix.join(STUDIO_DIRS.scripts, safeFile);
  }
  return path.posix.join(STUDIO_DIRS.keyframes, safeFile);
}

function toAsciiCodeSlug(raw: string, fallback: string): string {
  const stripped = raw.replace(/^(?:char|loc|prop|cast)_+/i, '');
  const ascii = stripped
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  return ascii || fallback;
}

function isRasterImagePath(relPath?: string): boolean {
  if (!relPath) return false;
  return /\.(png|jpe?g|webp)$/i.test(relPath.trim());
}

function getMimeTypeForImage(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
}

function getExtForMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
  if (lower.includes('webp')) return '.webp';
  return '.png';
}

async function resolveExpectedColabDrivePath(
  projectId: string,
  projectDir = projectStore.getProjectDir(projectId),
): Promise<string | undefined> {
  const direct = projectStore.toColabDrivePath(projectDir);
  if (direct) {
    return direct;
  }
  return googleDriveSyncService.resolveProjectColabDrivePath(projectId);
}

export function buildIndustrialDirectorySpec(projectId: string): StorySopSpecRow[] {
  return [
    {
      folderOrKey: STUDIO_DIRS.scripts,
      purpose: '本地极速存放分场拍摄剧本、导演总讲义 Markdown 与规格锁；一键同步到 Google Drive G: 盘生成完全一致的 01 规范目录',
      namingExample: 'ep01_分场剧本.md 、 ep01_导演总讲义.md',
    },
    {
      folderOrKey: STUDIO_DIRS.masters,
      purpose: '本地极速存放演员角色 / 拍摄场地 / 关键道具 / 参考素材四子目录，随时一键同步到 Google Drive G: 盘锁死骨相与方位空景',
      namingExample: '演员角色/CHAR_LeadA_Master.png 、 拍摄场地/ENV_Set_Master.png',
    },
    {
      folderOrKey: STUDIO_DIRS.blockouts,
      purpose: '存放 StageCut 3D 导演台导出的 180° 防跳轴起止机位构图草图（本地即时写入，一键同步到 G: 盘同名 03 目录）',
      namingExample: 'ep01_shot_01_机位草图_A.png',
    },
    {
      folderOrKey: STUDIO_DIRS.keyframes,
      purpose: '存放锁定人物与场地方位的同构首尾关键帧（Frame A / Frame B），同步到 G: 盘后供 Colab 重打光并支持双向拉回',
      namingExample: 'KF_Shot01_A.png 、 KF_Shot03_B.png',
    },
    {
      folderOrKey: STUDIO_DIRS.videos,
      purpose: '存放从 Google Flow (Veo 3.1) 自动捕获或手动导入的原始动态镜头，同步 G: 盘时支持新素材双向增量拉回',
      namingExample: 'RAW_Shot01_Take1.mp4 、 RAW_Shot02_Take1.mp4',
    },
    {
      folderOrKey: STUDIO_DIRS.audio,
      purpose: '存放角色对白 TTS 干声、字幕与 Demucs / FFmpeg 分离的纯净环境底噪轨（同步到 G: 盘生成完全一致的 06 目录）',
      namingExample: 'ep01_shot_01_tts.mp3 、 ep01_shot_01_ambience.wav',
    },
    {
      folderOrKey: STUDIO_DIRS.exports,
      purpose: '存放达芬奇 FCPXML v1.9、剪映 5.9 草稿与 24fps 多轨合成样片（同步到 G: 盘生成完全一致的 07 目录）',
      namingExample: `${projectId}_ep01_roughcut.mp4`,
    },
  ];
}

export async function ensureIndustrialDirectories(projectId: string): Promise<StorySopSpecRow[]> {
  await projectStore.ensureProjectDirectoryTree(projectId);
  return buildIndustrialDirectorySpec(projectId);
}

function buildDirectorGuideMarkdown(session: GeminiCoachSession): string {
  const spec = ASPECT_SPECS[session.aspectRatio];
  const statusLabels: Record<CoachStepNode['status'], string> = {
    completed: '已完成',
    active: '当前进行中',
    locked: '待解锁',
  };

  const lines: string[] = [
    `# 《${session.projectId}》 · ${session.episodeId} 导演总讲义`,
    ``,
    `- **锁定画幅与像素**：\`${session.aspectRatio}\` (${spec.width} × ${spec.height}) @ \`${session.fps}fps\``,
    `- **胶片色彩母版**：\`${session.filmStockPrompt}\``,
    `- **题材调性**：${session.genre}`,
    `- **当前推进步数**：Step ${String(session.activeStepNumber).padStart(2, '0')} / ${session.steps.length}`,
  ];

  if (session.projectDiskPath) {
    lines.push(`- **本地极速工程目录**：\`${session.projectDiskPath}\``);
  }
  if (session.colabDrivePath) {
    lines.push(`- **Google Colab 挂载路径（同步至 G: 盘后即用）**：\`${session.colabDrivePath}\``);
  }
  if (session.conversationUrl) {
    lines.push(`- **网页 Gemini 连续对话**：${session.conversationUrl}`);
  }

  lines.push(``, `## 一、全片创意与导演总览`, ``, session.overviewMarkdown || session.rawPremise, ``);

  if (session.directorySpec.length > 0) {
    lines.push(
      `## 二、七大标准生产目录（01~07 + 99 系统档案）`,
      ``,
      `| 标准目录 | 用途说明 | 命名规范示例 |`,
      `| :--- | :--- | :--- |`,
      ...session.directorySpec.map(
        (row) => `| \`${row.folderOrKey}\` | ${row.purpose} | \`${row.namingExample}\` |`,
      ),
      ``,
    );
  }

  lines.push(`## 三、Step 01..${String(session.steps.length).padStart(2, '0')} 总导演分步讲义`, ``);

  for (const step of session.steps) {
    lines.push(
      `### Step ${String(step.stepNumber).padStart(2, '0')} · ${step.title}（${statusLabels[step.status]}）`,
      ``,
    );
    if (step.summary) {
      lines.push(`> ${step.summary}`, ``);
    }
    if (step.lessonMarkdown) {
      lines.push(step.lessonMarkdown, ``);
    }
    if (step.acceptanceCriteria.length > 0) {
      lines.push(`**验收清单**`);
      for (const crit of step.acceptanceCriteria) {
        lines.push(`- [ ] ${crit}`);
      }
      lines.push(``);
    }
    if (step.actions.length > 0) {
      lines.push(`**本步指令与目标归档路径**`);
      for (const act of step.actions) {
        const archivePath = act.resultRelativePath ?? act.targetFileName ?? '';
        lines.push(
          `- **${act.title}** (\`${act.kind}\`${archivePath ? ` → \`${archivePath}\`` : ''})`,
        );
        lines.push('```text', act.promptOrCode, '```');
      }
      lines.push(``);
    }
    if (step.turns.length > 0) {
      lines.push(`**现场问答记录**`);
      for (const turn of step.turns) {
        lines.push(`- **${turn.role === 'director' ? '导演提问' : '总导演导师'}**：${turn.content}`);
      }
      lines.push(``);
    }
  }

  return `${lines.join('\n')}\n`;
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
// Dual-Tolerance Markdown + JSON Roadmap / Action Parser
// ============================================================================

function parseJsonLenient(rawText: string): unknown {
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    try {
      const noTrailingCommas = trimmed.replace(/,\s*([}\]])/g, '$1');
      return JSON.parse(noTrailingCommas) as unknown;
    } catch {
      return null;
    }
  }
}

function inferActionKindFromText(lang: string, contextText: string): CoachActionKind {
  const combined = `${lang} ${contextText}`.toLowerCase();
  if (
    lang.toLowerCase() === 'python' ||
    /\bcolab\b|\bic-light\b|\bdiffusers\b|\btorch\b|\.py\b/.test(combined)
  ) {
    return 'colab_code';
  }
  if (
    /\braw_shot|\bgoogle\s*flow\b|\bveo\s*3\.1\b|\.mp4\b|运镜提示词|视频生成/.test(combined)
  ) {
    return 'flow_video';
  }
  if (
    /\b(char|env|prop|kf)_[a-z0-9_]+\.(png|jpg|webp)\b/i.test(contextText) ||
    /2[×x]2|四态|定妆|首帧|尾帧|关键帧|场景图|母版图|生图|frame\s*[ab]/i.test(combined)
  ) {
    return 'gemini_image';
  }
  return 'copy_prompt';
}

function inferTargetRoleFromContext(
  contextText: string,
  targetFileName?: string,
): CoachTargetRole {
  const text = `${targetFileName ?? ''} ${contextText}`.toLowerCase();
  if (/2[×x]2|turnaround|四态|四宫格/.test(text)) return 'character_grid';
  if (/^char_|character.*master|骨相母版|角色母版|定妆母版/.test(text)) {
    return 'character_master';
  }
  if (/^env_|location|场景母版|空间母版|方位图/.test(text)) return 'location_master';
  if (/^prop_|道具|信物/.test(text)) return 'prop_master';
  if (/_b\b|frame\s*b|尾帧|落幅/.test(text)) return 'shot_keyframe_b';
  if (/^kf_|frame\s*a|首帧|起幅|关键帧/.test(text)) return 'shot_keyframe_a';
  return 'general';
}

function inferTargetFileName(contextText: string): string | undefined {
  const match = contextText.match(
    /\b((?:CHAR|ENV|PROP|KF|BLK|RAW|FINAL)_[A-Za-z0-9_-]+\.(?:png|jpg|jpeg|webp|mp4))\b/i,
  );
  return match?.[1];
}

function extractActionsFromMarkdown(
  markdown: string,
  stepNumber: number,
): CoachStepActionCard[] {
  const cards: CoachStepActionCard[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g;
  let idx = 0;

  for (const match of markdown.matchAll(fenceRegex)) {
    const lang = (match[1] ?? '').trim();
    const body = (match[2] ?? '').trim();
    if (!body) continue;
    if (
      /^(stagecut-roadmap|stagecut-actions|stagecut-blueprint-patch|json|bash|sh|zsh|powershell|ps1|cmd|bat|console|shell)$/i.test(
        lang,
      )
    ) {
      continue;
    }
    if (/^(?:mkdir\s|\$p\s*=)/i.test(body)) {
      continue;
    }

    idx += 1;
    const matchIndex = match.index ?? 0;
    const preceding = markdown.slice(Math.max(0, matchIndex - 260), matchIndex);
    const headingLine =
      preceding
        .split('\n')
        .map((l) => l.replace(/^#+\s*|\*+/g, '').trim())
        .filter((l) => l.length > 2)
        .pop() ?? `执行提示词 #${idx}`;

    const kind = inferActionKindFromText(lang, `${preceding}\n${body}`);
    const rawTargetFileName = inferTargetFileName(`${preceding}\n${body}`);
    const targetRole =
      kind === 'gemini_image'
        ? inferTargetRoleFromContext(`${preceding}\n${body}`, rawTargetFileName)
        : undefined;
    const targetFileName = rawTargetFileName
      ? normalizeTargetArchivePath(rawTargetFileName, targetRole)
      : undefined;

    cards.push({
      id: `step${stepNumber}_md_act_${idx}`,
      kind,
      title: headingLine.slice(0, 64),
      targetFileName,
      targetRole,
      promptOrCode: body,
      status: 'idle',
    });
  }

  return cards;
}

function parseRawActionList(rawList: unknown, stepNumber: number): CoachStepActionCard[] {
  if (!Array.isArray(rawList)) return [];
  const result: CoachStepActionCard[] = [];
  for (let idx = 0; idx < rawList.length; idx += 1) {
    const item = rawList[idx];
    if (!isRecord(item)) continue;
    const promptOrCode =
      asOptionalString(item.promptOrCode) ??
      asOptionalString(item.prompt) ??
      asOptionalString(item.code) ??
      '';
    if (!promptOrCode) continue;

    const rawKind = item.kind;
    const kind: CoachActionKind = isCoachActionKind(rawKind)
      ? rawKind
      : inferActionKindFromText('', `${asString(item.title)} ${asString(item.targetFileName)} ${promptOrCode}`);

    const rawTargetFileName = asOptionalString(item.targetFileName);
    const targetRole: CoachTargetRole | undefined = isCoachTargetRole(item.targetRole)
      ? item.targetRole
      : kind === 'gemini_image'
        ? inferTargetRoleFromContext(
            `${asString(item.title)} ${promptOrCode}`,
            rawTargetFileName,
          )
        : undefined;
    const targetFileName = rawTargetFileName
      ? normalizeTargetArchivePath(rawTargetFileName, targetRole)
      : undefined;

    result.push({
      id: asOptionalString(item.id) ?? `step${stepNumber}_act_${idx + 1}`,
      kind,
      title: asOptionalString(item.title) ?? `行动指令 ${idx + 1}`,
      targetFileName,
      targetRole,
      targetEntityId: asOptionalString(item.targetEntityId),
      promptOrCode,
      referencePaths: Array.isArray(item.referencePaths)
        ? item.referencePaths.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : undefined,
      status: 'idle',
    });
  }
  return result;
}

function stripTechnicalBlocks(markdown: string): string {
  return markdown
    .replace(/```stagecut-roadmap[\s\S]*?```/gi, '')
    .replace(/```stagecut-actions[\s\S]*?```/gi, '')
    .replace(/```stagecut-blueprint-patch[\s\S]*?```/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function splitOverviewAndStepOne(cleanMarkdown: string): {
  overviewMarkdown: string;
  step1Markdown: string;
} {
  const stepOneMatch = cleanMarkdown.match(
    /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Step\s*1\b|第\s*1\s*步|第一步)/i,
  );
  if (!stepOneMatch || stepOneMatch.index === undefined) {
    return {
      overviewMarkdown: cleanMarkdown,
      step1Markdown: cleanMarkdown,
    };
  }

  const splitIdx = stepOneMatch.index;
  const overviewPart = cleanMarkdown.slice(0, splitIdx).trim();
  const restPart = cleanMarkdown.slice(splitIdx).trim();
  return {
    overviewMarkdown: overviewPart || cleanMarkdown.slice(0, 600),
    step1Markdown: restPart || cleanMarkdown,
  };
}

function parseStepsFromMarkdownHeadings(markdown: string): CoachStepNode[] {
  const nodes: CoachStepNode[] = [];
  const stepRegex =
    /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Step\s*(\d+)|第\s*(\d+)\s*步)\s*[：:.\-—]?\s*([^\n*]+)(?:\*\*)?\n([\s\S]*?)(?=(?:\n\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Step\s*\d+|第\s*\d+\s*步)\b)|$)/gi;

  for (const match of markdown.matchAll(stepRegex)) {
    const num = Number.parseInt(match[1] || match[2] || '0', 10) || nodes.length + 1;
    const rawTitle = (match[3] ?? '').replace(/\*+/g, '').trim();
    const cleanTitle =
      rawTitle.replace(/^(?:Step\s*\d+|第\s*\d+\s*步)\s*[：:.\-—]?\s*/i, '').trim() ||
      `执行步骤 ${num}`;
    const body = (match[4] ?? '').trim();
    const firstSentence =
      body
        .split('\n')
        .map((l) => l.replace(/[#*`>-]/g, '').trim())
        .find((l) => l.length >= 10) ?? cleanTitle;

    const actions = extractActionsFromMarkdown(body, num);

    nodes.push({
      stepNumber: num,
      title: cleanTitle,
      summary: firstSentence.slice(0, 120),
      status: num === 1 ? 'active' : 'locked',
      stageGroup:
        num <= 3
          ? '一、筹备与规格锁死'
          : num <= 6
            ? '二、角色与方位母版库'
            : num <= 9
              ? '三、3D 舞台与分镜关键帧'
              : '四、Flow 实拍与音画交付',
      lessonMarkdown: body,
      acceptanceCriteria: [
        `核对 Step ${num} 输出产物命名与规范目录一致`,
        '确认画幅与胶片色彩质感与全片锁死标准统一',
      ],
      actions,
      turns: [],
    });
  }

  return nodes;
}

function parseStepReplyMarkdown(
  rawMarkdown: string,
  stepNumber: number,
): { cleanMarkdown: string; parsedActions: CoachStepActionCard[] } {
  let parsedActions: CoachStepActionCard[] = [];

  const actionFence = rawMarkdown.match(/```stagecut-actions\s*([\s\S]*?)```/i);
  if (actionFence?.[1]) {
    const parsed = parseJsonLenient(actionFence[1]);
    if (Array.isArray(parsed)) {
      parsedActions = parseRawActionList(parsed, stepNumber);
    } else if (isRecord(parsed) && Array.isArray(parsed.actions)) {
      parsedActions = parseRawActionList(parsed.actions, stepNumber);
    }
  }

  const cleanMarkdown = stripTechnicalBlocks(rawMarkdown);
  if (parsedActions.length === 0) {
    parsedActions = extractActionsFromMarkdown(cleanMarkdown, stepNumber);
  }

  return {
    cleanMarkdown,
    parsedActions,
  };
}

// ============================================================================
// Tailored 12-Step Industrial Curriculum & Action Card Scaffold
// ============================================================================

function buildTailoredStepsFromProductionAssets(params: {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  fps: number;
  filmStockPrompt: string;
  blueprint: StoryBlueprint;
  bible: SeriesBible;
  storyboard: Storyboard;
  directorySpec: StorySopSpecRow[];
  colabDrivePath?: string;
}): CoachStepNode[] {
  const {
    projectId,
    episodeId,
    aspectRatio,
    fps,
    filmStockPrompt,
    blueprint,
    bible,
    storyboard,
    directorySpec,
    colabDrivePath,
  } = params;
  const spec = ASPECT_SPECS[aspectRatio];
  const charA = bible.characters[0];
  const charB = bible.characters[1];
  const locMain = bible.locations[0];
  const propMain = bible.props[0];

  const charMasterActions: CoachStepActionCard[] = bible.characters.map((ch, idx) => {
    const slug = toAsciiCodeSlug(ch.id, `Char${idx + 1}`);
    return {
      id: `act_char_master_${ch.id}`,
      kind: 'gemini_image',
      title: `生成「${ch.name}」骨相定妆母版图`,
      targetFileName: `${STUDIO_DIRS.mastersCharacters}/CHAR_${slug}_Master.png`,
      targetRole: 'character_master',
      targetEntityId: ch.id,
      promptOrCode: [
        `Ultra-detailed cinema character master portrait of ${ch.name} (${ch.boneStructurePrompt}),`,
        `neutral dark slate studio background, sharp key light highlighting facial bone structure and natural skin pores,`,
        `wearing ${ch.variants[0]?.wardrobePrompt ?? 'signature contemporary outfit'},`,
        `shot on 85mm prime lens, ${filmStockPrompt}, photorealistic film still, zero text or watermarks.`,
      ].join(' '),
      status: isRasterImagePath(ch.masterImage) ? 'done' : 'idle',
      resultRelativePath: isRasterImagePath(ch.masterImage) ? ch.masterImage : undefined,
    };
  });

  const charGridActions: CoachStepActionCard[] = bible.characters.map((ch, idx) => {
    const slug = toAsciiCodeSlug(ch.id, `Char${idx + 1}`);
    const v0 = ch.variants[0];
    return {
      id: `act_char_grid_${ch.id}`,
      kind: 'gemini_image',
      title: `生成「${ch.name}」2×2 四态同构定妆表`,
      targetFileName: `${STUDIO_DIRS.mastersCharacters}/CHAR_${slug}_2x2.png`,
      targetRole: 'character_grid',
      targetEntityId: ch.id,
      referencePaths: isRasterImagePath(ch.masterImage) ? [ch.masterImage!] : undefined,
      promptOrCode: [
        `Strict 2x2 orthogonal character turnaround reference sheet of ${ch.name} (${ch.boneStructurePrompt}),`,
        `preserving exact identical face, hairline, and proportions across all 4 quadrants on neutral dark studio backdrop:`,
        `Top-Left: Front 0-degree full-body view; Top-Right: 45-degree 3/4 medium view;`,
        `Bottom-Left: 90-degree side profile; Bottom-Right: 180-degree back structure view.`,
        `Wardrobe: ${v0?.wardrobePrompt ?? 'tailored cinema wardrobe'}. ${filmStockPrompt}, crisp detail, no text labels.`,
      ].join(' '),
      status: isRasterImagePath(v0?.gridImage2x2) ? 'done' : 'idle',
      resultRelativePath: isRasterImagePath(v0?.gridImage2x2) ? v0?.gridImage2x2 : undefined,
    };
  });

  const locationActions: CoachStepActionCard[] = bible.locations.map((loc, idx) => {
    const slug = toAsciiCodeSlug(loc.roomPreset || loc.id, `Set${idx + 1}`);
    const presetSpec = ROOM_PRESETS[loc.roomPreset];
    return {
      id: `act_loc_master_${loc.id}`,
      kind: 'gemini_image',
      title: `生成「${loc.name}」方位锁定场景母版`,
      targetFileName: `${STUDIO_DIRS.mastersLocations}/ENV_${slug}_Master.png`,
      targetRole: 'location_master',
      targetEntityId: loc.id,
      promptOrCode: [
        `Empty architectural cinema master set establishing shot of ${loc.name} (${presetSpec.nameEn}),`,
        `compass-locked spatial geometry: ${presetSpec.compassSummaryEn},`,
        `lighting design: ${presetSpec.lightingDefaultEn} (${loc.lightingMood}),`,
        `aspect ratio ${aspectRatio}, shot on 24mm anamorphic wide lens, ${filmStockPrompt}, no characters in frame, zero text.`,
      ].join(' '),
      status: isRasterImagePath(loc.conceptImage) ? 'done' : 'idle',
      resultRelativePath: isRasterImagePath(loc.conceptImage) ? loc.conceptImage : undefined,
    };
  });

  const propActions: CoachStepActionCard[] =
    bible.props.length > 0
      ? bible.props.map((pr, idx) => {
          const slug = toAsciiCodeSlug(pr.id, `Prop${idx + 1}`);
          return {
            id: `act_prop_master_${pr.id}`,
            kind: 'gemini_image',
            title: `生成「${pr.name}」关键道具微距母版`,
            targetFileName: `${STUDIO_DIRS.mastersProps}/PROP_${slug}_Ref.png`,
            targetRole: 'prop_master',
            targetEntityId: pr.id,
            promptOrCode: [
              `Isolated hero cinema prop macro studio reference of ${pr.name} (${pr.anchorPrompt}),`,
              `resting on dark matte charcoal velvet surface, crisp rim lighting showing tactile surface scratches and material grain,`,
              `85mm macro prime lens, ${filmStockPrompt}, zero text or scale rulers.`,
            ].join(' '),
            status: isRasterImagePath(pr.referenceImage) ? 'done' : 'idle',
            resultRelativePath: isRasterImagePath(pr.referenceImage) ? pr.referenceImage : undefined,
          };
        })
      : [
          {
            id: 'act_prop_note_empty',
            kind: 'copy_prompt',
            title: '本集关键视觉线索确认',
            targetRole: 'general',
            promptOrCode: `本集聚焦人物心理交锋，如剧情涉及特定证物/信物，可在「设定集」随时追加道具并锁定微距材质。`,
            status: 'idle',
          },
        ];

  const keyframeActions: CoachStepActionCard[] = [];
  const flowActions: CoachStepActionCard[] = [];

  for (const shot of storyboard.shots) {
    const shotCode = `Shot${String(shot.index).padStart(2, '0')}`;
    const kfAReady = shot.keyframeACandidates.find((c) => isRasterImagePath(c.path));
    keyframeActions.push({
      id: `act_kf_a_${shot.id}`,
      kind: 'gemini_image',
      title: `生成 ${shotCode} 起幅首帧 (Frame A · ${shot.shotSize})`,
      targetFileName: `${STUDIO_DIRS.keyframes}/KF_${shotCode}_A.png`,
      targetRole: 'shot_keyframe_a',
      targetEntityId: shot.id,
      promptOrCode: [
        `Cinematic film frame A for ${shotCode} (${shot.title ?? shot.id}),`,
        `strictly preserving exact facial identity and wardrobe from attached character reference sheets and exact spatial layout from attached environment master and 3D blockout:`,
        shot.veoPrompt,
        `Aspect ratio ${aspectRatio}, ${filmStockPrompt}, single pristine movie frame, zero subtitles.`,
      ].join(' '),
      status: kfAReady ? 'done' : 'idle',
      resultRelativePath: kfAReady?.path,
    });

    if (shot.interpolationMode === 'start_end') {
      const kfBReady = shot.keyframeBCandidates.find((c) => isRasterImagePath(c.path));
      keyframeActions.push({
        id: `act_kf_b_${shot.id}`,
        kind: 'gemini_image',
        title: `生成 ${shotCode} 落幅尾帧 (Frame B · ${shot.shotSize})`,
        targetFileName: `${STUDIO_DIRS.keyframes}/KF_${shotCode}_B.png`,
        targetRole: 'shot_keyframe_b',
        targetEntityId: shot.id,
        promptOrCode: [
          `Cinematic film end frame B for ${shotCode}, continuous physical culmination following Frame A (${shot.motionDescription}):`,
          `identical lighting temperature, identical actor wardrobe and location geometry with zero 180-degree axis flip,`,
          `${shot.veoPrompt}. Aspect ratio ${aspectRatio}, ${filmStockPrompt}, zero subtitles.`,
        ].join(' '),
        status: kfBReady ? 'done' : 'idle',
        resultRelativePath: kfBReady?.path,
      });
    }

    flowActions.push({
      id: `act_flow_${shot.id}`,
      kind: 'flow_video',
      title: `发送 ${shotCode} 运镜词至 Google Flow (Veo 3.1)`,
      targetFileName: `${STUDIO_DIRS.videos}/RAW_${shotCode}_Take1.mp4`,
      targetRole: 'general',
      targetEntityId: shot.id,
      promptOrCode: shot.veoPrompt,
      status: 'idle',
    });
  }

  const projectDir = projectStore.getProjectDir(projectId);
  const colabDriveDir = colabDrivePath ?? projectStore.toColabDrivePath(projectDir);
  const colabRelightSnippet = buildColorMatchSnippet(projectId, episodeId, colabDriveDir);

  const dirSpecTable = [
    '| 标准目录路径 | 用途说明 | 推荐命名规范 |',
    '| :--- | :--- | :--- |',
    ...directorySpec.map((r) => `| \`${r.folderOrKey}\` | ${r.purpose} | \`${r.namingExample}\` |`),
  ].join('\n');

  return [
    {
      stepNumber: 1,
      title: '建立本地极速工程目录与全片技术规格锁',
      summary: `锁死 ${aspectRatio} (${spec.width}×${spec.height}) · ${fps}fps · ${filmStockPrompt}`,
      status: 'active',
      stageGroup: '一、筹备与规格锁死',
      lessonMarkdown: [
        `### Step 1：建立本地极速工程目录与全片规格锁`,
        `已为项目 **${projectId}** 在本地工作区自动创建 7 大全中文生产目录与 \`${STUDIO_DIRS.system}/\` 系统档案库，全部媒体资产按 01~07 编号本地极速归档；随时可在界面点击「同步到 G 盘」，于 Google Drive 生成完全一致的 \`01~07\` 中文规范文件夹。`,
        ``,
        `- **画幅与像素锁**：\`${aspectRatio}\` → \`${spec.width} × ${spec.height}\`（4 像素整除对齐，确保硬件编码零色彩偏移）`,
        `- **帧率与时间基**：\`${fps}fps\` 电影标准帧率`,
        `- **全片胶片母版**：\`${filmStockPrompt}\``,
        ``,
        dirSpecTable,
      ].join('\n'),
      acceptanceCriteria: [
        '确认 01~07 中文标准文件夹与 99_系统工程档案 已自动创建完毕',
        `确认画幅 ${aspectRatio} 与胶片质感「${filmStockPrompt.slice(0, 32)}」无误`,
      ],
      actions: [
        {
          id: 'step1_spec_copy',
          kind: 'copy_prompt',
          title: '复制全片摄影规格锚点词（随手粘贴校验）',
          targetRole: 'general',
          promptOrCode: `Aspect Ratio: ${aspectRatio} (${spec.width}x${spec.height}), ${fps}fps, Color Anchor: ${filmStockPrompt}`,
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 2,
      title: '拍板全片故事核与黄金 3 秒戏剧脊椎',
      summary: blueprint.logline || blueprint.rawPremise.slice(0, 90),
      status: 'locked',
      stageGroup: '一、筹备与规格锁死',
      lessonMarkdown: [
        `### Step 2：戏剧脊椎与情绪节拍拍板`,
        `- **一句话故事核 (Logline)**：${blueprint.logline}`,
        `- **黄金前 3 秒钩子**：${blueprint.openingHook3s}`,
        `- **中段核心冲突与反转**：${blueprint.coreConflict} ➔ ${blueprint.midpointReversal}`,
        `- **集尾悬念卡点**：${blueprint.endingCliffhanger}`,
      ].join('\n'),
      acceptanceCriteria: [
        '开场前 3 秒具有强视觉反差或情绪悬念',
        '中段物理反转可被摄影机直观拍到（非纯心理旁白）',
      ],
      actions: [
        {
          id: 'step2_logline_copy',
          kind: 'copy_prompt',
          title: '复制本集故事核与导演阐述',
          targetRole: 'general',
          promptOrCode: `${blueprint.logline}\n反转：${blueprint.midpointReversal}\n悬念：${blueprint.endingCliffhanger}`,
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 3,
      title: '生成主演面部骨相母版图（防切镜换脸第一步）',
      summary: `为 ${bible.characters.map((c) => c.name).join('、')} 锁定中性光骨相母版`,
      status: 'locked',
      stageGroup: '二、角色与方位母版库',
      lessonMarkdown: [
        `### Step 3：锁定角色骨相母版（Character Master Portraits）`,
        `切镜换脸的根源在于没有统一的“人脸上帝档案”。请点击下方行动卡，让网页 Gemini 在中性影棚光下生成每位主演的正面骨相母版，结果将自动保存至 \`${STUDIO_DIRS.mastersCharacters}/\` 并回填至「设定集」。`,
      ].join('\n'),
      acceptanceCriteria: [
        `每位主演（${charA?.name ?? '主角A'}${charB ? `、${charB.name}` : ''}）均已生成清晰骨相母版 PNG`,
        '五官特征、发型轮廓与肤质符合剧集时代设定',
      ],
      actions: charMasterActions,
      turns: [],
    },
    {
      stepNumber: 4,
      title: '生成 2×2 四态同构角色定妆表（正面/斜侧/正侧/背面）',
      summary: '基于骨相母版一键派生正侧背四视角同构资产',
      status: 'locked',
      stageGroup: '二、角色与方位母版库',
      lessonMarkdown: [
        `### Step 4：生成 2×2 四态同构定妆表`,
        `服务端会自动把 Step 3 生成的角色母版图作为参考附件粘贴喂给网页 Gemini，强制生成「左上正面 0° / 右上 45° / 左下 90° 正侧 / 右下 180° 背面」四格同构参考表。`,
      ].join('\n'),
      acceptanceCriteria: [
        '四格内服装领口、配饰、发型高度一致',
        '已自动回填至「设定集」角色变体 `gridImage2x2`',
      ],
      actions: charGridActions,
      turns: [],
    },
    {
      stepNumber: 5,
      title: '生成东南西北方位锁定的空景场景母版',
      summary: `锁定「${locMain?.name ?? '主场景'}」空间坐标与光源色温`,
      status: 'locked',
      stageGroup: '二、角色与方位母版库',
      lessonMarkdown: [
        `### Step 5：空间方位与空景环境母版（Location Master）`,
        `先生成一张**无人空镜建筑空间图**，锁定门窗、桌椅和光源的绝对方位（${locMain?.compassNotes ?? '北侧主景，南侧摄影区'}），避免后续正反打切镜时背景窗户左右瞬移。`,
      ].join('\n'),
      acceptanceCriteria: [
        '空景图中无多余路人穿帮',
        '光源方向与冷暖色温已作为全片空间基准锁定',
      ],
      actions: locationActions,
      turns: [],
    },
    {
      stepNumber: 6,
      title: '生成关键叙事道具微距参考母版',
      summary: propMain ? `锁定「${propMain.name}」材质纹理与尺度` : '确认场景关键细节物料',
      status: 'locked',
      stageGroup: '二、角色与方位母版库',
      lessonMarkdown: [
        `### Step 6：关键道具微距母版（Prop Macro Anchor）`,
        `当 85mm 特写镜头切向关键信物、文件或杯盏时，预先锁定道具材质与破损细节，能彻底消除 AI 随机涂改纹理的问题。`,
      ].join('\n'),
      acceptanceCriteria: [
        '核心道具外观材质已清晰独立定稿并回填设定集',
      ],
      actions: propActions,
      turns: [],
    },
    {
      stepNumber: 7,
      title: '核对 3D 导演台站位与 180° 防跳轴三机位草图',
      summary: `已自动部署 ${storyboard.shots.length} 拍防跳轴机位，可导出至 ${STUDIO_DIRS.blockouts}`,
      status: 'locked',
      stageGroup: '三、3D 舞台与分镜关键帧',
      lessonMarkdown: [
        `### Step 7：3D 舞台站位调度与 180° 轴线锁定`,
        `系统已同步在 **3D 导演台** 与 **分镜台** 铺开 \`${storyboard.shots.length}\` 拍调度。所有机位严格锁定在两人连线的同一安全半区（Master / OTS-A / OTS-B）。`,
        ``,
        `> **提示**：如希望网页 Gemini 严格按照 3D 透视构图绘制首尾帧，请先去「3D 导演台」点击导出 Frame A / Frame B 草图（自动保存至 \`${STUDIO_DIRS.blockouts}/\`），在下一步生图卡片中勾选带上该草图！`,
      ].join('\n'),
      acceptanceCriteria: [
        '3D 导演台中双人视线方向（Eyeline）不撞车',
        '需要高精度构图的镜头已导出 3D 构图草图',
      ],
      actions: [
        {
          id: 'step7_blocking_summary',
          kind: 'copy_prompt',
          title: '复制本集机位调度与焦段总表',
          targetRole: 'general',
          promptOrCode: storyboard.shots
            .map((s) => `Shot ${s.index} [${s.shotSize} ${s.focalLengthMm}mm ${s.cameraPreset}]: ${s.actionSummary}`)
            .join('\n'),
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 8,
      title: '参考母版与 3D 草图生成同构首尾关键帧 (Frame A / B)',
      summary: `自动挂载角色 2×2、场景母版与可选 3D 草图喂给 Gemini 生图`,
      status: 'locked',
      stageGroup: '三、3D 舞台与分镜关键帧',
      lessonMarkdown: [
        `### Step 8：多图参考生成同构首尾关键帧`,
        `点击下方任意镜头的生图卡片，StageCut 会自动打包 \`${STUDIO_DIRS.masters}/\` 里的角色 2×2 表、场地空景图（以及您勾选的 \`${STUDIO_DIRS.blockouts}/*.png\` 3D 构图草图）一同粘贴进网页 Gemini 生成高清首尾帧，自动归档至 \`${STUDIO_DIRS.keyframes}/\` 并回填分镜台！`,
      ].join('\n'),
      acceptanceCriteria: [
        '核心拍次均已生成面部、衣着、环境光影高度统一的首尾关键帧',
        '分镜台对应镜头状态已更新为 keyframe_ready',
      ],
      actions: keyframeActions,
      turns: [],
    },
    {
      stepNumber: 9,
      title: '可选：用 Colab 统一相邻镜头的色调',
      summary: '针对反差不一致的帧提供轻量级色彩/阴影统一脚本',
      status: 'locked',
      stageGroup: '三、3D 舞台与分镜关键帧',
      lessonMarkdown: [
        `### Step 9：可选光影统一与影调微调`,
        '选用要校色的关键帧并同步到 G 盘。在「更多工具」下载 Colab 校色笔记本，用 Colab 打开并运行。也可以直接复制下方脚本到 Colab。处理完成后再同步一次，校色图会登记为各自镜头的候选版本。',
      ].join('\n'),
      acceptanceCriteria: [
        '相邻镜头人物肤色明暗与背景色温视觉连贯',
      ],
      actions: [
        {
          id: 'step9_colab_script',
          kind: 'colab_code',
          title: '按参考镜头校色并回填候选图',
          targetRole: 'general',
          promptOrCode: colabRelightSnippet,
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 10,
      title: '一键发送五层 Veo 3.1 运镜词至 Google Flow 实拍',
      summary: '在 Google Flow 投入首尾帧 + 5 层结构化运镜词，下载自动入库',
      status: 'locked',
      stageGroup: '四、Flow 实拍与音画交付',
      lessonMarkdown: [
        `### Step 10：Google Flow (Veo 3.1) 动态表演与运镜实拍`,
        `点击下方卡片即可直接唤醒浏览器打开 \`https://flow.google.com/\` 并自动挂载首尾关键帧与 5 层结构化英文运镜 Prompt。视频渲染完成或点击下载后，将自动回传挂载到对应镜头候选槽！`,
      ].join('\n'),
      acceptanceCriteria: [
        '所有镜头均在 Google Flow 完成 Veo 3.1 动态生成',
        'MP4 素材已自动归档至对应镜头的 videoCandidates',
      ],
      actions: flowActions,
      turns: [],
    },
    {
      stepNumber: 11,
      title: '逐拍合成对白 TTS 与 Demucs/FFmpeg 环境声干声分离',
      summary: '在底部四轨时间线对齐 A1 对白与 A2 纯净环境音',
      status: 'locked',
      stageGroup: '四、Flow 实拍与音画交付',
      lessonMarkdown: [
        `### Step 11：角色配音与双轨音频分离`,
        `前往「分镜台 / 时间线」为有台词的拍次一键生成 \`edge-tts\`（或本地语音克隆）对白，并对 Flow 导出的视频执行干声分离，避免原声杂音掩盖人声对白。`,
      ].join('\n'),
      acceptanceCriteria: [
        '所有对白镜头已完成 TTS 对白与环境声底噪分离',
        'A1 人声与 A2 环境音比例平衡无破音',
      ],
      actions: [
        {
          id: 'step11_dialogue_sheet',
          kind: 'copy_prompt',
          title: '复制全集对白与拟音 (Foley) 清单',
          targetRole: 'general',
          promptOrCode: storyboard.shots
            .map((s) => `Shot ${s.index}: ${s.dialogue ? `“${s.dialogue}”` : '(纯动作反应拍)'} | 拟音: ${s.motionDescription}`)
            .join('\n'),
          status: 'idle',
        },
      ],
      turns: [],
    },
    {
      stepNumber: 12,
      title: '导出达芬奇 FCPXML / 剪映 5.9 草稿或 24fps 多轨样片',
      summary: `完成粗剪交付至 ${STUDIO_DIRS.exports}`,
      status: 'locked',
      stageGroup: '四、Flow 实拍与音画交付',
      lessonMarkdown: [
        `### Step 12：全流程成片合成与 NLE 工业交接`,
        `在右上角或底部时间线导出面板中，一键生成 **${aspectRatio} ${fps}fps 粗剪样片 MP4**、**剪映 5.9 纯文本草稿** 或 **DaVinci Resolve FCPXML v1.9**（附 UTF-8 字幕文件），完成全片交付闭环！`,
      ].join('\n'),
      acceptanceCriteria: [
        '已完成至少一种成片或 NLE 工程导出（MP4 / 剪映 / FCPXML）',
        '画面、字幕、音轨全程音画同步且无黑场/奇数分辨率报错',
      ],
      actions: [
        {
          id: 'step12_export_checklist',
          kind: 'copy_prompt',
          title: '复制最终母版交付参数校验表',
          targetRole: 'general',
          promptOrCode: `Project: ${projectId} (${episodeId}) | Resolution: ${spec.width}x${spec.height} (${aspectRatio}) | Frame Rate: ${fps}fps | Stock: ${filmStockPrompt}`,
          status: 'idle',
        },
      ],
      turns: [],
    },
  ];
}

// ============================================================================
// Entity Reconciliation Between Coach Action Cards & Bible / Storyboard
// ============================================================================

function reconcileActionsWithMaterializedAssets(
  steps: CoachStepNode[],
  bible: SeriesBible,
  storyboard: Storyboard,
): CoachStepNode[] {
  return steps.map((step) => {
    const updatedActions = step.actions.map((action, aIdx) => {
      if (action.kind !== 'gemini_image') {
        return action;
      }

      let targetEntityId = action.targetEntityId;
      const role = action.targetRole ?? inferTargetRoleFromContext(
        `${action.title} ${action.promptOrCode}`,
        action.targetFileName,
      );

      if (role === 'character_master' || role === 'character_grid') {
        const matched = bible.characters.find((c) => {
          const shortName = (c.name.split(/[（(]/)[0] ?? c.name).trim();
          const slug = toAsciiCodeSlug(c.id, '');
          return (
            Boolean(targetEntityId && c.id === targetEntityId) ||
            Boolean(shortName && action.title.includes(shortName)) ||
            Boolean(
              slug &&
                action.targetFileName &&
                action.targetFileName.toLowerCase().includes(slug.toLowerCase()),
            )
          );
        });
        if (matched) {
          targetEntityId = matched.id;
        } else if (bible.characters.length > 0 && !targetEntityId) {
          targetEntityId = bible.characters[aIdx % bible.characters.length]!.id;
        }
      } else if (role === 'location_master') {
        const matched = bible.locations.find(
          (l) =>
            (targetEntityId && l.id === targetEntityId) ||
            action.title.includes(l.name),
        );
        targetEntityId = matched?.id ?? targetEntityId ?? bible.locations[0]?.id;
      } else if (role === 'prop_master') {
        const matched = bible.props.find(
          (p) =>
            (targetEntityId && p.id === targetEntityId) ||
            action.title.includes(p.name),
        );
        targetEntityId = matched?.id ?? targetEntityId ?? bible.props[0]?.id;
      } else if (role === 'shot_keyframe_a' || role === 'shot_keyframe_b') {
        const shotNumMatch = `${targetEntityId ?? ''} ${action.targetFileName ?? ''} ${action.title}`.match(
          /(?:shot|kf)[_\s-]*0?(\d+)/i,
        );
        const shotIndex = shotNumMatch?.[1] ? Number.parseInt(shotNumMatch[1], 10) : undefined;
        const matched =
          storyboard.shots.find((s) => targetEntityId && s.id === targetEntityId) ??
          (shotIndex ? storyboard.shots.find((s) => s.index === shotIndex) : undefined) ??
          storyboard.shots[aIdx % Math.max(1, storyboard.shots.length)];
        if (matched) {
          targetEntityId = matched.id;
        }
      }

      return {
        ...action,
        targetRole: role,
        targetEntityId,
      };
    });

    return {
      ...step,
      actions: updatedActions,
    };
  });
}

// ============================================================================
// Web Gemini Master Producer Prompt Builders
// ============================================================================

function buildGeminiInitMasterPrompt(params: {
  projectTitle: string;
  projectId: string;
  episodeId: string;
  rawPremise: string;
  hook?: string;
  twist?: string;
  genre: string;
  hasExplicitGenre?: boolean;
  aspectRatio: AspectRatio;
  fps: number;
  filmStockPrompt: string;
  hasExplicitFilmStock?: boolean;
  shotCount: number;
  directorySpec: StorySopSpecRow[];
}): string {
  const spec = ASPECT_SPECS[params.aspectRatio];
  const dirList = params.directorySpec
    .map((d) => `- \`${d.folderOrKey}\`：${d.purpose}（示例：\`${d.namingExample}\`）`)
    .join('\n');
  const genreLine = params.hasExplicitGenre
    ? `- 题材定位：${params.genre}`
    : `- 题材定位：未预设，请根据上面剧情内容自动精准判断最贴合的题材与戏剧基调（暂定参考：${params.genre}）`;
  const styleLine = params.hasExplicitFilmStock
    ? `- 色彩与视觉质感母版：\`${params.filmStockPrompt}\``
    : `- 色彩与视觉质感母版：未指定，请根据剧情氛围自选最匹配的摄影色彩质感与打光风格，并写入 \`filmStockPrompt\``;
  const pitchAnchors = [
    params.hook?.trim() ? `- 锁定黄金 3 秒开场钩子：${params.hook.trim()}` : '',
    params.twist?.trim() ? `- 锁定高潮反转/情绪爆点：${params.twist.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return [
    `你是好莱坞工业级 AI 电影制片总监兼「StageCut」实时总导演导师。我现在启动新片制作，请作为我的 1 对 1 工业制片总导演全程带我按步骤实操，绝不跳步、绝不废话。`,
    ``,
    `【本片原始剧情与创意】`,
    params.rawPremise,
    ...(pitchAnchors ? [pitchAnchors] : []),
    ``,
    `【全片强制锁定技术规格】`,
    `- 片名 / 工程：${params.projectTitle} (\`${params.projectId}\` / \`${params.episodeId}\`)`,
    genreLine,
    `- 锁定画幅与像素：\`${params.aspectRatio}\` (${spec.width} × ${spec.height})，帧率 \`${params.fps}fps\``,
    styleLine,
    `- 预期核心分镜拍数：约 ${params.shotCount} 拍（可根据戏剧张力微调）`,
    ``,
    `【StageCut 标准 7 大全中文生产目录】`,
    dirList,
    ``,
    `【本轮回复严格纪律（首轮轻量化，极速首屏）】`,
    `1. 用精炼有力的制片总监口吻，只输出 **全片规格锁死总表（简表）+ \`Step 1\` 核心教学与验收清单**，控制在 **500~900 字** 内，并在 Step 1 停住等我拍板。`,
    `2. **严禁在本轮展开 Step 2~12 的长篇讲义，严禁在 JSON 的 \`steps\` 中编写 \`actions\` 数组或任何生图/视频英文长提示词**（如 \`promptOrCode\`、\`KF_Shot*_A\`、\`CHAR_*\` 等——这些会由 StageCut 根据你的设定草案自动秒级装配，并在进入对应步骤时再按需找你精修）。`,
    `3. 在整篇回复最末尾，附上精简的 \`\`\`stagecut-roadmap\`\`\` JSON 代码块（严格按下面骨架输出，保持高信息密度、零冗余）：`,
    '```json',
    `{`,
    `  "genre": "由你为本片定调的题材定位",`,
    `  "filmStockPrompt": "Concise English color & cinematography texture lock (<= 20 words)",`,
    `  "logline": "一句话故事核",`,
    `  "openingHook3s": "黄金前3秒视觉钩子",`,
    `  "coreConflict": "核心冲突",`,
    `  "midpointReversal": "中段物理反转",`,
    `  "endingCliffhanger": "集尾悬念卡点",`,
    `  "directorNotes": "总导演视听定调（2~3句）",`,
    `  "castDrafts": [`,
    `    {`,
    `      "id": "char_lead_a",`,
    `      "name": "角色中文名",`,
    `      "role": "角色定位",`,
    `      "personalityAndArc": "性格与弧光（1句）",`,
    `      "boneStructurePrompt": "concise English face/age/hair anchor (<= 25 words)",`,
    `      "wardrobeVariants": [{ "id": "var_a_1", "name": "主造型", "wardrobePrompt": "concise English wardrobe (<= 20 words)" }],`,
    `      "heightCm": 175,`,
    `      "defaultVoice": "zh-CN-YunxiNeural"`,
    `    }`,
    `  ],`,
    `  "locationDrafts": [`,
    `    {`,
    `      "id": "loc_main",`,
    `      "name": "场景中文名",`,
    `      "roomPreset": "neon_cafe_booth | interrogation_room | executive_office | rainy_bedroom | alleyway_corner",`,
    `      "lightingMood": "光影情绪说明（1句）",`,
    `      "compassNotes": "东南西北方位布局（1句）",`,
    `      "dramaticFunction": "空间戏剧功能（1句）"`,
    `    }`,
    `  ],`,
    `  "propDrafts": [`,
    `    {`,
    `      "id": "prop_1",`,
    `      "name": "关键道具名",`,
    `      "category": "token | document | device | weapon | vehicle | other",`,
    `      "anchorPrompt": "concise English macro prop prompt (<= 20 words)",`,
    `      "storySignificance": "叙事意义（1句）"`,
    `    }`,
    `  ],`,
    `  "beats": [`,
    `    {`,
    `      "index": 1,`,
    `      "beatType": "opening_hook | escalation | turn | climax | cliffhanger",`,
    `      "sceneTitle": "场次标题",`,
    `      "locationDraftId": "loc_main",`,
    `      "characterDraftIds": ["char_lead_a"],`,
    `      "speakerName": "说话角色名",`,
    `      "narrativeText": "本拍视觉动作（1~2句）",`,
    `      "dialogue": "台词",`,
    `      "subtextAndEmotion": "潜台词",`,
    `      "shotSize": "WS | MS | MCU | CU | ECU",`,
    `      "focalLengthMm": 35,`,
    `      "cameraPreset": "master | ots_a | ots_b | closeup_a | closeup_b",`,
    `      "interpolationMode": "single | start_end",`,
    `      "durationSec": 4,`,
    `      "blockingSuggestion": "180度安全轴线调度（1句）",`,
    `      "soundAndFoley": "环境音效"`,
    `    }`,
    `  ],`,
    `  "steps": [`,
    `    {`,
    `      "stepNumber": 1,`,
    `      "stageGroup": "一、筹备与规格锁死",`,
    `      "title": "步骤标题",`,
    `      "summary": "一句话目标",`,
    `      "acceptanceCriteria": ["验收点1", "验收点2"]`,
    `    }`,
    `  ]`,
    `}`,
    '```',
    `请将 \`steps\` 控制在 **8~12 步**（按 1规格锁死 → 2故事核与节拍 → 3主角骨相母版 → 4四态定妆表 → 5场景母版 → 6道具母版 → 7 3D机位 → 8首尾关键帧 → 9可选Colab调色 → 10 Flow视频实拍 → 11配音配乐 → 12成片导出 排布），每个 step 只保留 \`stepNumber / stageGroup / title / summary / acceptanceCriteria\` 五个轻量字段，**绝对不要在 \`steps\` 里输出 \`actions\`**！现在请直接输出精简的 \`Step 1\` 教学与末尾的 \`\`\`stagecut-roadmap\`\`\`。`,
  ].join('\n');
}

function buildGeminiNextStepPrompt(params: {
  session: GeminiCoachSession;
  completedStep: CoachStepNode;
  nextStep: CoachStepNode;
  userNote?: string;
}): string {
  const { session, completedStep, nextStep, userNote } = params;
  const spec = ASPECT_SPECS[session.aspectRatio];
  const noteLine = userNote?.trim()
    ? `导演补充拍板意见：${userNote.trim()}`
    : `我已验收确认完成 Step ${completedStep.stepNumber}（${completedStep.title}）。`;

  return [
    noteLine,
    ``,
    `现在请作为 StageCut 总导演导师，**只详细讲解下一步：\`Step ${nextStep.stepNumber}：${nextStep.title}\`**（目标概要：${nextStep.summary}）。`,
    `全片锚定规格保持不变：画幅 \`${session.aspectRatio}\` (${spec.width}×${spec.height}) · \`${session.fps}fps\` · 胶片质感 \`${session.filmStockPrompt}\`。`,
    ``,
    `请在本轮回答中精准给出：`,
    `1. **防换脸 / 防跳轴 / 色彩一致性核心原理解析**（为什么这一步要这么做）。`,
    `2. **本步标准文件命名与本地归档目录**。`,
    `3. **可直接执行的工业级行动卡指令**（若本步需生成人物/场地/关键帧图像，请给出高精英文生图 Prompt；若为重打光步骤可给 Colab 脚本；若为动态镜头可给 Google Flow Veo 3.1 运镜词）。`,
    `4. **本步验收清单**，讲完即停在 Step ${nextStep.stepNumber} 等待我执行与汇报！`,
    ``,
    `并在末尾附一个 \`\`\`stagecut-actions\`\`\` JSON 数组，列出本步每一张可一键执行的行动卡（每项含 \`id\`, \`kind\` [\`gemini_image\`|\`flow_video\`|\`colab_code\`|\`copy_prompt\`], \`title\`, \`targetFileName\`, \`targetRole\` [\`character_master\`|\`character_grid\`|\`location_master\`|\`prop_master\`|\`shot_keyframe_a\`|\`shot_keyframe_b\`|\`general\`], \`targetEntityId\`, \`promptOrCode\`）。`,
  ].join('\n');
}

export function buildGeminiAskPrompt(params: {
  session: GeminiCoachSession;
  step: CoachStepNode;
  question: string;
  blueprint?: StoryBlueprint | null;
  bible?: SeriesBible | null;
}): string {
  const { session, step, question, blueprint, bible } = params;
  const spec = ASPECT_SPECS[session.aspectRatio];

  const charList =
    bible && bible.characters.length > 0
      ? bible.characters.map(
          (c) =>
            `[id: ${c.id}] ${c.name}（${c.role ?? '角色'}：${c.boneStructurePrompt.replace(/\s+/g, ' ').trim().slice(0, 80)}）`,
        )
      : (blueprint?.castDrafts ?? []).map(
          (c) =>
            `[id: ${c.id}] ${c.name}（${c.role}：${c.boneStructurePrompt.replace(/\s+/g, ' ').trim().slice(0, 80)}）`,
        );

  const locList =
    bible && bible.locations.length > 0
      ? bible.locations.map((l) => `[id: ${l.id}] ${l.name}`)
      : (blueprint?.locationDrafts ?? []).map((l) => `[id: ${l.id}] ${l.name}`);

  const premiseExcerpt = session.rawPremise.replace(/\s+/g, ' ').trim().slice(0, 420);

  return [
    `【导演最新修改指令 / 现场追问】`,
    question,
    ``,
    `【本片故事与当前设定基准】`,
    `- 原始故事创意：${premiseExcerpt || session.overviewMarkdown.slice(0, 240)}`,
    charList.length > 0 ? `- 当前角色名单：${charList.join('；')}` : '',
    locList.length > 0 ? `- 当前拍摄空间：${locList.join('、')}` : '',
    `- 当前所在制作工位：Step ${step.stepNumber}：${step.title}（画幅 \`${session.aspectRatio}\` ${spec.width}×${spec.height} · ${session.fps}fps · \`${session.filmStockPrompt}\`）`,
    ``,
    `【执行纪律（务必严格遵守）】`,
    `1. 请**第一优先直接执行或回答上面的导演最新修改指令**；严禁无视追问重跑通用 Step 1 建表流程，**严禁输出任何 \`mkdir\` / \`bash\` / \`PowerShell\` 终端建文件夹命令**（StageCut 已自动建好 \`01~07\` 标准中文目录）。`,
    `2. 若本次指令涉及**角色替换/国籍/人名/外貌服装、场景空间、核心道具或剧情/分镜拍次改动**，请在回复最末尾附上一个 \`\`\`stagecut-blueprint-patch\`\`\` JSON 代码块（仅包含需要更新的字段，修改已有角色/场景时请务必保留原有 \`id\`；仅改动部分角色时只提交该角色即可，系统将按 \`id\` 局部合并而不覆盖其他角色），StageCut 将自动同步更新设定集、分镜台与后续全部 Step 2..12 生图提示词！`,
    `3. 若仅新增或微调当前 Step ${step.stepNumber} 的动作卡 / 生图 Prompt / Flow 运镜词 / Colab 脚本，请在末尾附上 \`\`\`stagecut-actions\`\`\` JSON 数组；无结构改动则无需附 JSON。`,
  ]
    .filter((line) => line !== undefined)
    .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
    .join('\n');
}

function buildDynamicStepsFromRoadmapJson(
  rawSteps: unknown[],
  scaffoldSteps: CoachStepNode[],
  step1MarkdownOverride?: string,
): CoachStepNode[] {
  return rawSteps
    .filter((s): s is Record<string, unknown> => isRecord(s))
    .slice(0, 15)
    .map((s, idx) => {
      const stepNumber =
        typeof s.stepNumber === 'number' && Number.isFinite(s.stepNumber)
          ? Math.max(1, Math.round(s.stepNumber))
          : idx + 1;
      const parsedActions = parseRawActionList(s.actions, stepNumber);
      const criteria = Array.isArray(s.acceptanceCriteria)
        ? s.acceptanceCriteria.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
      const matchingScaffold = scaffoldSteps.find((sc) => sc.stepNumber === stepNumber);
      return {
        stepNumber,
        title: asOptionalString(s.title) ?? matchingScaffold?.title ?? `Step ${stepNumber}`,
        summary: asOptionalString(s.summary) ?? matchingScaffold?.summary ?? '',
        status: stepNumber === 1 ? 'active' : 'locked',
        stageGroup: asOptionalString(s.stageGroup) ?? matchingScaffold?.stageGroup,
        lessonMarkdown:
          stepNumber === 1 && step1MarkdownOverride
            ? step1MarkdownOverride
            : matchingScaffold?.lessonMarkdown ??
              `### Step ${stepNumber}：${asOptionalString(s.title) ?? ''}\n\n${asOptionalString(s.summary) ?? ''}`,
        acceptanceCriteria:
          criteria.length > 0 ? criteria : matchingScaffold?.acceptanceCriteria ?? [],
        actions: parsedActions.length > 0 ? parsedActions : matchingScaffold?.actions ?? [],
        turns: [],
      };
    });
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

function extractBlueprintPatchFromMarkdown(
  rawMarkdown: string,
  allowRoadmapFence = false,
): Record<string, unknown> | null {
  const patchMatch = rawMarkdown.match(/```stagecut-blueprint-patch\s*([\s\S]*?)```/i);
  if (patchMatch?.[1]) {
    const parsed = parseJsonLenient(patchMatch[1]);
    return isRecord(parsed) ? parsed : null;
  }
  if (allowRoadmapFence) {
    const roadmapMatch = rawMarkdown.match(/```stagecut-roadmap\s*([\s\S]*?)```/i);
    if (roadmapMatch?.[1]) {
      const parsed = parseJsonLenient(roadmapMatch[1]);
      return isRecord(parsed) ? parsed : null;
    }
  }
  return null;
}

function serializeBlueprintPatchContent(bp: StoryBlueprint): string {
  return JSON.stringify({
    genre: bp.genre,
    tone: bp.tone,
    filmStockPrompt: bp.filmStockPrompt ?? '',
    logline: bp.logline,
    openingHook3s: bp.openingHook3s,
    coreConflict: bp.coreConflict,
    midpointReversal: bp.midpointReversal,
    endingCliffhanger: bp.endingCliffhanger,
    directorNotes: bp.directorNotes,
    castDrafts: bp.castDrafts,
    locationDrafts: bp.locationDrafts,
    propDrafts: bp.propDrafts,
    beats: bp.beats.map((b) => ({
      ...b,
      linkedShotId: undefined,
      needsSync: undefined,
    })),
  });
}

function replaceRenamedEntities(text: string, replacements: ReadonlyArray<[string, string]>): string {
  let next = text;
  for (const [oldName, newName] of replacements) {
    if (!oldName || !newName || oldName === newName) continue;
    next = next.split(oldName).join(newName);
    const shortOld = oldName.replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim();
    const shortNew = newName.replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim();
    if (shortOld && shortNew && shortOld !== shortNew) {
      next = next.split(shortOld).join(shortNew);
    }
  }
  return next;
}

function cleanEntityShortName(name: string): string {
  return name.replace(/\s*[（(][^）)]*[）)]\s*/g, '').trim().toLowerCase();
}

function mergePartialCastDrafts(
  currentCast: readonly StoryCastDraft[],
  rawPatchList: readonly unknown[],
  projectId: string,
  episodeId: string,
): {
  merged: StoryCastDraft[];
  idRemap: Map<string, string>;
  replacements: Array<[string, string]>;
} {
  const merged: StoryCastDraft[] = currentCast.map((c) => ({
    ...c,
    wardrobeVariants: c.wardrobeVariants.map((v) => ({ ...v })),
  }));
  const idRemap = new Map<string, string>();
  const replacements: Array<[string, string]> = [];
  const usedExistingIds = new Set<string>();
  const patchRecords = rawPatchList.filter((item): item is Record<string, unknown> => isRecord(item));
  const canIndexReplaceFullCast =
    patchRecords.length === currentCast.length &&
    patchRecords.length > 0 &&
    patchRecords.every((p) => {
      const pid = asOptionalString(p.id);
      const pname = asOptionalString(p.name);
      return (
        (!pid || !currentCast.some((c) => c.id === pid)) &&
        (!pname ||
          !currentCast.some(
            (c) => c.name === pname || cleanEntityShortName(c.name) === cleanEntityShortName(pname),
          ))
      );
    });

  const toDeleteIds = new Set<string>();

  for (let patchIdx = 0; patchIdx < patchRecords.length; patchIdx += 1) {
    const raw = patchRecords[patchIdx]!;
    const rawId = asOptionalString(raw.id);
    const rawName = asOptionalString(raw.name);
    const isDelete = raw._delete === true || raw.removed === true || raw.delete === true;

    let matchIdx = -1;
    if (rawId) {
      matchIdx = merged.findIndex((c) => c.id === rawId);
    }
    if (matchIdx < 0 && rawName) {
      const short = cleanEntityShortName(rawName);
      matchIdx = merged.findIndex(
        (c) => !usedExistingIds.has(c.id) && (c.name === rawName || cleanEntityShortName(c.name) === short),
      );
    }
    if (matchIdx < 0 && canIndexReplaceFullCast && patchIdx < merged.length) {
      const candidate = merged[patchIdx];
      if (candidate && !usedExistingIds.has(candidate.id)) {
        matchIdx = patchIdx;
      }
    }

    if (matchIdx >= 0) {
      const existing = merged[matchIdx]!;
      usedExistingIds.add(existing.id);
      if (isDelete) {
        toDeleteIds.add(existing.id);
        continue;
      }

      const nextId = rawId ?? existing.id;
      const nextName = rawName ?? existing.name;
      if (nextId !== existing.id) {
        idRemap.set(existing.id, nextId);
      }
      if (nextName !== existing.name) {
        replacements.push([existing.name, nextName]);
      }

      let nextVariants = existing.wardrobeVariants;
      if (Array.isArray(raw.wardrobeVariants) && raw.wardrobeVariants.length > 0) {
        const mergedVars = existing.wardrobeVariants.map((v) => ({ ...v }));
        for (let vIdx = 0; vIdx < raw.wardrobeVariants.length; vIdx += 1) {
          const rv = raw.wardrobeVariants[vIdx];
          if (!isRecord(rv)) continue;
          const rvId = asOptionalString(rv.id);
          const rvName = asOptionalString(rv.name);
          const vMatchIdx = mergedVars.findIndex(
            (ev) => (rvId && ev.id === rvId) || (rvName && ev.name === rvName),
          );
          if (vMatchIdx >= 0) {
            const ev = mergedVars[vMatchIdx]!;
            mergedVars[vMatchIdx] = {
              id: rvId ?? ev.id,
              name: rvName ?? ev.name,
              wardrobePrompt: asOptionalString(rv.wardrobePrompt) ?? ev.wardrobePrompt,
            };
          } else if (rvName || asOptionalString(rv.wardrobePrompt)) {
            mergedVars.push({
              id: rvId ?? `var_${nextId}_${mergedVars.length + 1}`,
              name: rvName ?? `造型 ${mergedVars.length + 1}`,
              wardrobePrompt: asOptionalString(rv.wardrobePrompt) ?? 'signature cinematic outfit',
            });
          }
        }
        nextVariants = mergedVars;
      }

      merged[matchIdx] = {
        ...existing,
        id: nextId,
        name: nextName,
        role: asOptionalString(raw.role) ?? existing.role,
        personalityAndArc: asOptionalString(raw.personalityAndArc) ?? existing.personalityAndArc,
        boneStructurePrompt: asOptionalString(raw.boneStructurePrompt) ?? existing.boneStructurePrompt,
        mannequinColor: asOptionalString(raw.mannequinColor) ?? existing.mannequinColor,
        heightCm:
          typeof raw.heightCm === 'number' && Number.isFinite(raw.heightCm)
            ? raw.heightCm
            : existing.heightCm,
        defaultVoice: asOptionalString(raw.defaultVoice) ?? existing.defaultVoice,
        wardrobeVariants: nextVariants,
      };
    } else if (!isDelete) {
      const normalizedNew = normalizeStoryBlueprint(
        { castDrafts: [raw] },
        projectId,
        episodeId,
      ).castDrafts[0];
      if (normalizedNew) {
        merged.push(normalizedNew);
      }
    }
  }

  return {
    merged: toDeleteIds.size > 0 ? merged.filter((c) => !toDeleteIds.has(c.id)) : merged,
    idRemap,
    replacements,
  };
}

function mergePartialLocationDrafts(
  currentLocs: readonly StoryLocationDraft[],
  rawPatchList: readonly unknown[],
  projectId: string,
  episodeId: string,
): {
  merged: StoryLocationDraft[];
  idRemap: Map<string, string>;
  replacements: Array<[string, string]>;
} {
  const merged: StoryLocationDraft[] = currentLocs.map((l) => ({ ...l }));
  const idRemap = new Map<string, string>();
  const replacements: Array<[string, string]> = [];
  const usedExistingIds = new Set<string>();
  const patchRecords = rawPatchList.filter((item): item is Record<string, unknown> => isRecord(item));
  const canIndexReplaceFull =
    patchRecords.length === currentLocs.length &&
    patchRecords.length > 0 &&
    patchRecords.every((p) => {
      const pid = asOptionalString(p.id);
      const pname = asOptionalString(p.name);
      return (!pid || !currentLocs.some((l) => l.id === pid)) && (!pname || !currentLocs.some((l) => l.name === pname));
    });
  const toDeleteIds = new Set<string>();

  for (let patchIdx = 0; patchIdx < patchRecords.length; patchIdx += 1) {
    const raw = patchRecords[patchIdx]!;
    const rawId = asOptionalString(raw.id);
    const rawName = asOptionalString(raw.name);
    const isDelete = raw._delete === true || raw.removed === true || raw.delete === true;

    let matchIdx = -1;
    if (rawId) matchIdx = merged.findIndex((l) => l.id === rawId);
    if (matchIdx < 0 && rawName) {
      matchIdx = merged.findIndex((l) => !usedExistingIds.has(l.id) && l.name === rawName);
    }
    if (matchIdx < 0 && canIndexReplaceFull && patchIdx < merged.length) {
      const cand = merged[patchIdx];
      if (cand && !usedExistingIds.has(cand.id)) matchIdx = patchIdx;
    }

    if (matchIdx >= 0) {
      const existing = merged[matchIdx]!;
      usedExistingIds.add(existing.id);
      if (isDelete) {
        toDeleteIds.add(existing.id);
        continue;
      }
      const nextId = rawId ?? existing.id;
      const nextName = rawName ?? existing.name;
      if (nextId !== existing.id) idRemap.set(existing.id, nextId);
      if (nextName !== existing.name) replacements.push([existing.name, nextName]);
      merged[matchIdx] = {
        ...existing,
        id: nextId,
        name: nextName,
        roomPreset: isRoomPresetId(raw.roomPreset) ? raw.roomPreset : existing.roomPreset,
        lightingMood: asOptionalString(raw.lightingMood) ?? existing.lightingMood,
        compassNotes: asOptionalString(raw.compassNotes) ?? existing.compassNotes,
        dramaticFunction: asOptionalString(raw.dramaticFunction) ?? existing.dramaticFunction,
      };
    } else if (!isDelete) {
      const normalizedNew = normalizeStoryBlueprint(
        { locationDrafts: [raw] },
        projectId,
        episodeId,
      ).locationDrafts[0];
      if (normalizedNew) merged.push(normalizedNew);
    }
  }

  return {
    merged: toDeleteIds.size > 0 ? merged.filter((l) => !toDeleteIds.has(l.id)) : merged,
    idRemap,
    replacements,
  };
}

function mergePartialPropDrafts(
  currentProps: readonly StoryPropDraft[],
  rawPatchList: readonly unknown[],
  projectId: string,
  episodeId: string,
): StoryPropDraft[] {
  const merged: StoryPropDraft[] = currentProps.map((p) => ({ ...p }));
  const validCategories = new Set(['weapon', 'token', 'document', 'device', 'vehicle', 'other']);
  const toDeleteIds = new Set<string>();

  for (const item of rawPatchList) {
    if (!isRecord(item)) continue;
    const rawId = asOptionalString(item.id);
    const rawName = asOptionalString(item.name);
    const isDelete = item._delete === true || item.removed === true || item.delete === true;
    let matchIdx = -1;
    if (rawId) matchIdx = merged.findIndex((p) => p.id === rawId);
    if (matchIdx < 0 && rawName) matchIdx = merged.findIndex((p) => p.name === rawName);

    if (matchIdx >= 0) {
      const existing = merged[matchIdx]!;
      if (isDelete) {
        toDeleteIds.add(existing.id);
        continue;
      }
      const rawCat = asOptionalString(item.category);
      merged[matchIdx] = {
        ...existing,
        id: rawId ?? existing.id,
        name: rawName ?? existing.name,
        category:
          rawCat && validCategories.has(rawCat)
            ? (rawCat as StoryPropDraft['category'])
            : existing.category,
        anchorPrompt: asOptionalString(item.anchorPrompt) ?? existing.anchorPrompt,
        storySignificance: asOptionalString(item.storySignificance) ?? existing.storySignificance,
      };
    } else if (!isDelete) {
      const normalizedNew = normalizeStoryBlueprint(
        { propDrafts: [item] },
        projectId,
        episodeId,
      ).propDrafts[0];
      if (normalizedNew) merged.push(normalizedNew);
    }
  }

  return toDeleteIds.size > 0 ? merged.filter((p) => !toDeleteIds.has(p.id)) : merged;
}

async function applyBlueprintPatchFromReply(params: {
  projectId: string;
  projectTitle: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  fps: number;
  session: GeminiCoachSession;
  rawMarkdown: string;
  allowRoadmapFence?: boolean;
}): Promise<{
  rebuiltSteps: CoachStepNode[];
  overviewMarkdown: string;
  filmStockPrompt: string;
  genre: string;
  invalidatedCharacterIds: string[];
  invalidatedVariantKeys: string[];
  outlineOnly: boolean;
} | null> {
  const patchObj = extractBlueprintPatchFromMarkdown(
    params.rawMarkdown,
    Boolean(params.allowRoadmapFence),
  );
  if (!patchObj) return null;

  const hasCastPatch = Array.isArray(patchObj.castDrafts) && patchObj.castDrafts.length > 0;
  const hasLocPatch = Array.isArray(patchObj.locationDrafts) && patchObj.locationDrafts.length > 0;
  const hasPropPatch = Array.isArray(patchObj.propDrafts) && patchObj.propDrafts.length > 0;
  const hasBeatsPatch = Array.isArray(patchObj.beats) && patchObj.beats.length > 0;

  const hasPatchField =
    hasCastPatch ||
    hasLocPatch ||
    hasPropPatch ||
    hasBeatsPatch ||
    Boolean(asOptionalString(patchObj.logline)) ||
    Boolean(asOptionalString(patchObj.openingHook3s)) ||
    Boolean(asOptionalString(patchObj.coreConflict)) ||
    Boolean(asOptionalString(patchObj.midpointReversal)) ||
    Boolean(asOptionalString(patchObj.endingCliffhanger)) ||
    Boolean(asOptionalString(patchObj.directorNotes)) ||
    Boolean(asOptionalString(patchObj.filmStockPrompt)) ||
    Boolean(asOptionalString(patchObj.genre)) ||
    Boolean(asOptionalString(patchObj.tone));

  if (!hasPatchField) return null;

  const currentBlueprint = await getStoryBlueprint(params.projectId, params.episodeId);

  const castMerge = hasCastPatch
    ? mergePartialCastDrafts(
        currentBlueprint.castDrafts,
        patchObj.castDrafts as unknown[],
        params.projectId,
        params.episodeId,
      )
    : { merged: currentBlueprint.castDrafts, idRemap: new Map<string, string>(), replacements: [] };

  const locMerge = hasLocPatch
    ? mergePartialLocationDrafts(
        currentBlueprint.locationDrafts,
        patchObj.locationDrafts as unknown[],
        params.projectId,
        params.episodeId,
      )
    : { merged: currentBlueprint.locationDrafts, idRemap: new Map<string, string>(), replacements: [] };

  const mergedCastDrafts = castMerge.merged;
  const mergedLocationDrafts = locMerge.merged;
  const mergedPropDrafts = hasPropPatch
    ? mergePartialPropDrafts(
        currentBlueprint.propDrafts,
        patchObj.propDrafts as unknown[],
        params.projectId,
        params.episodeId,
      )
    : currentBlueprint.propDrafts;

  const replacements: Array<[string, string]> = [
    ...castMerge.replacements,
    ...locMerge.replacements,
  ].sort((a, b) => b[0].length - a[0].length);

  let mergedBeats: StoryBeatItem[];
  if (hasBeatsPatch) {
    mergedBeats = normalizeStoryBlueprint(
      {
        castDrafts: mergedCastDrafts,
        locationDrafts: mergedLocationDrafts,
        beats: patchObj.beats,
      },
      params.projectId,
      params.episodeId,
    ).beats;
  } else {
    mergedBeats = currentBlueprint.beats.map((b) => {
      const nextCharIds = b.characterDraftIds.map((cid) => castMerge.idRemap.get(cid) ?? cid);
      const nextLocId = locMerge.idRemap.get(b.locationDraftId) ?? b.locationDraftId;
      return {
        ...b,
        locationDraftId: nextLocId,
        characterDraftIds: nextCharIds,
        sceneTitle:
          replacements.length > 0
            ? replaceRenamedEntities(b.sceneTitle, replacements)
            : b.sceneTitle,
        speakerName:
          b.speakerName && replacements.length > 0
            ? replaceRenamedEntities(b.speakerName, replacements)
            : b.speakerName,
        narrativeText:
          replacements.length > 0
            ? replaceRenamedEntities(b.narrativeText, replacements)
            : b.narrativeText,
        blockingSuggestion:
          replacements.length > 0
            ? replaceRenamedEntities(b.blockingSuggestion, replacements)
            : b.blockingSuggestion,
      };
    });
  }

  const nextGenre = asOptionalString(patchObj.genre) ?? currentBlueprint.genre;
  const nextFilmStock =
    asOptionalString(patchObj.filmStockPrompt) ??
    currentBlueprint.filmStockPrompt ??
    params.session.filmStockPrompt;
  const hasFilmStockChange =
    Boolean(asOptionalString(patchObj.filmStockPrompt)) &&
    nextFilmStock !== (currentBlueprint.filmStockPrompt ?? params.session.filmStockPrompt);

  const maybeReplace = (fieldVal: unknown, currentVal: string): string => {
    const explicit = asOptionalString(fieldVal);
    if (explicit) return explicit;
    return replacements.length > 0
      ? replaceRenamedEntities(currentVal, replacements)
      : currentVal;
  };

  const mergedBlueprint = normalizeStoryBlueprint(
    {
      ...currentBlueprint,
      genre: nextGenre,
      tone: asOptionalString(patchObj.tone) ?? currentBlueprint.tone,
      filmStockPrompt: nextFilmStock,
      logline: maybeReplace(patchObj.logline, currentBlueprint.logline),
      openingHook3s: maybeReplace(patchObj.openingHook3s, currentBlueprint.openingHook3s),
      coreConflict: maybeReplace(patchObj.coreConflict, currentBlueprint.coreConflict),
      midpointReversal: maybeReplace(patchObj.midpointReversal, currentBlueprint.midpointReversal),
      endingCliffhanger: maybeReplace(patchObj.endingCliffhanger, currentBlueprint.endingCliffhanger),
      directorNotes: maybeReplace(patchObj.directorNotes, currentBlueprint.directorNotes),
      generatedBy: 'agent_co_director',
      castDrafts: mergedCastDrafts,
      locationDrafts: mergedLocationDrafts,
      propDrafts: mergedPropDrafts,
      beats: mergedBeats,
    },
    params.projectId,
    params.episodeId,
  );

  // Skip rebuilding coach steps when a repeated full roadmap introduces zero actual changes
  if (
    serializeBlueprintPatchContent(currentBlueprint) ===
    serializeBlueprintPatchContent(mergedBlueprint)
  ) {
    return null;
  }

  const savedBlueprint = await saveStoryBlueprint(params.projectId, mergedBlueprint, params.episodeId);
  const hasAssetChanges = hasCastPatch || hasLocPatch || hasPropPatch;
  const outlineOnly = !hasAssetChanges && !hasBeatsPatch && !hasFilmStockChange;

  let activeBlueprint = savedBlueprint;
  let activeBible: SeriesBible;
  let activeStoryboard: Storyboard;
  let invalidatedCharacterIds: string[] = [];
  let invalidatedVariantKeys: string[] = [];

  if (hasBeatsPatch) {
    const bibleMeta = await materializeBibleFromBlueprintWithMeta(params.projectId, savedBlueprint);
    invalidatedCharacterIds = bibleMeta.invalidatedCharacterIds;
    invalidatedVariantKeys = bibleMeta.invalidatedVariantKeys;
    const materialized = await advanceStoryPhase(params.projectId, {
      episodeId: params.episodeId,
      approvePhase: 'beats_blocking',
      blueprint: savedBlueprint,
    });
    activeBlueprint = materialized.blueprint;
    activeBible = materialized.bible;
    activeStoryboard = materialized.storyboard;
    geminiBridgeHub.broadcastServerWs({
      type: 'stage_layout:updated',
      projectId: params.projectId,
      episodeId: params.episodeId,
      sceneId: materialized.stageLayout.sceneId,
    });
  } else if (hasAssetChanges || hasFilmStockChange) {
    const bibleMeta = await materializeBibleFromBlueprintWithMeta(params.projectId, savedBlueprint);
    activeBible = bibleMeta.bible;
    invalidatedCharacterIds = bibleMeta.invalidatedCharacterIds;
    invalidatedVariantKeys = bibleMeta.invalidatedVariantKeys;

    // Update existing storyboard shots in-place without collapsing manual multi-scene layouts
    const sbChanged = await projectStore.updateStoryboard(
      params.projectId,
      params.episodeId,
      (board) => {
        let changed = false;
        for (const shot of board.shots) {
          if (castMerge.idRemap.size > 0) {
            const nextChars = shot.characterIds.map((cid) => castMerge.idRemap.get(cid) ?? cid);
            if (nextChars.join(',') !== shot.characterIds.join(',')) {
              shot.characterIds = nextChars;
              changed = true;
            }
          }
          if (shot.locationId && locMerge.idRemap.has(shot.locationId)) {
            shot.locationId = locMerge.idRemap.get(shot.locationId)!;
            changed = true;
          }
          if (replacements.length > 0) {
            const nextTitle = shot.title ? replaceRenamedEntities(shot.title, replacements) : shot.title;
            const nextSummary = replaceRenamedEntities(shot.actionSummary, replacements);
            const nextDialogue = replaceRenamedEntities(shot.dialogue, replacements);
            const nextVeo = replaceRenamedEntities(shot.veoPrompt, replacements);
            if (
              nextTitle !== shot.title ||
              nextSummary !== shot.actionSummary ||
              nextDialogue !== shot.dialogue ||
              nextVeo !== shot.veoPrompt
            ) {
              shot.title = nextTitle;
              shot.actionSummary = nextSummary;
              shot.dialogue = nextDialogue;
              shot.veoPrompt = nextVeo;
              changed = true;
            }
          }
        }
        return changed;
      },
    );
    activeStoryboard = await projectStore.getStoryboard(params.projectId, params.episodeId);

    // Update actor characterId/label in-place on existing stage layouts without moving actor positions
    if (castMerge.idRemap.size > 0 || replacements.length > 0) {
      const sceneIds = Array.from(
        new Set(activeStoryboard.scenes.length > 0 ? activeStoryboard.scenes.map((s) => s.id) : ['sc01']),
      );
      for (const scId of sceneIds) {
        const layout = await projectStore.getStageLayout(params.projectId, params.episodeId, scId);
        let layoutChanged = false;
        const nextActors = layout.actors.map((actor) => {
          const nextCid = castMerge.idRemap.get(actor.characterId) ?? actor.characterId;
          const nextLabel =
            replacements.length > 0 ? replaceRenamedEntities(actor.label, replacements) : actor.label;
          if (nextCid !== actor.characterId || nextLabel !== actor.label) {
            layoutChanged = true;
            return { ...actor, characterId: nextCid, label: nextLabel };
          }
          return actor;
        });
        if (layoutChanged) {
          await projectStore.saveStageLayout(params.projectId, params.episodeId, scId, {
            ...layout,
            actors: nextActors,
          });
          geminiBridgeHub.broadcastServerWs({
            type: 'stage_layout:updated',
            projectId: params.projectId,
            episodeId: params.episodeId,
            sceneId: scId,
          });
        }
      }
    }

    geminiBridgeHub.broadcastServerWs({
      type: 'bible:updated',
      projectId: params.projectId,
    });
    if (sbChanged) {
      geminiBridgeHub.broadcastServerWs({
        type: 'storyboard:updated',
        projectId: params.projectId,
        episodeId: params.episodeId,
      });
    }
  } else {
    // Outline/text-only update: NEVER overwrite bible, storyboard, or stage_layout!
    activeBible = await projectStore.getBible(params.projectId);
    activeStoryboard = await projectStore.getStoryboard(params.projectId, params.episodeId);
  }

  const directorySpec =
    params.session.directorySpec.length > 0
      ? params.session.directorySpec
      : await ensureIndustrialDirectories(params.projectId);
  const colabDrivePath = await resolveExpectedColabDrivePath(params.projectId);

  const scaffoldSteps = buildTailoredStepsFromProductionAssets({
    projectId: params.projectId,
    episodeId: params.episodeId,
    aspectRatio: params.aspectRatio,
    fps: params.fps,
    filmStockPrompt: nextFilmStock,
    blueprint: activeBlueprint,
    bible: activeBible,
    storyboard: activeStoryboard,
    directorySpec,
    colabDrivePath,
  });

  const rawSteps =
    Array.isArray(patchObj.steps) && patchObj.steps.length > 0
      ? buildDynamicStepsFromRoadmapJson(patchObj.steps, scaffoldSteps)
      : scaffoldSteps;

  const rebuiltSteps = reconcileActionsWithMaterializedAssets(
    rawSteps,
    activeBible,
    activeStoryboard,
  );

  const spec = ASPECT_SPECS[params.aspectRatio];
  const overviewMarkdown = [
    `## 《${params.projectTitle}》 · StageCut 全链路制片总览`,
    ``,
    `> **全片规格锁死**：画幅 \`${params.aspectRatio}\` (${spec.width}×${spec.height}) · 帧率 \`${params.fps}fps\` · 胶片与影调 \`${nextFilmStock}\``,
    ``,
    `- **一句话故事核 (Logline)**：${activeBlueprint.logline}`,
    `- **黄金前 3 秒钩子**：${activeBlueprint.openingHook3s}`,
    `- **核心人物**：${activeBible.characters.map((c) => `${c.name}（${c.role ?? '主演'}）`).join('、')}`,
    `- **主拍摄空间**：${activeBible.locations.map((l) => l.name).join('、')}`,
  ].join('\n');

  geminiBridgeHub.broadcastServerWs({
    type: 'blueprint:updated',
    projectId: params.projectId,
    episodeId: params.episodeId,
  });
  if (hasBeatsPatch) {
    geminiBridgeHub.broadcastServerWs({
      type: 'bible:updated',
      projectId: params.projectId,
    });
    geminiBridgeHub.broadcastServerWs({
      type: 'storyboard:updated',
      projectId: params.projectId,
      episodeId: params.episodeId,
    });
  }

  return {
    rebuiltSteps,
    overviewMarkdown,
    filmStockPrompt: nextFilmStock,
    genre: nextGenre,
    invalidatedCharacterIds,
    invalidatedVariantKeys,
    outlineOnly,
  };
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
  if (action.targetEntityId) {
    const byId = storyboard.shots.find((s) => s.id === action.targetEntityId);
    if (byId) return byId;
  }
  const numMatch = `${action.targetEntityId ?? ''} ${action.targetFileName ?? ''} ${action.title}`.match(
    /(?:shot|kf)[_\s-]*0?(\d+)/i,
  );
  if (numMatch?.[1]) {
    const idx = Number.parseInt(numMatch[1], 10);
    const byIndex = storyboard.shots.find((s) => s.index === idx);
    if (byIndex) return byIndex;
  }
  return storyboard.shots[0];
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
    let targetChar = bible.characters.find((c) => {
      const shortName = (c.name.split(/[（(]/)[0] ?? c.name).trim();
      return (
        Boolean(action.targetEntityId && c.id === action.targetEntityId) ||
        Boolean(shortName && action.title.includes(shortName))
      );
    });
    if (!targetChar && bible.characters.length > 0) {
      targetChar = bible.characters.find((c) => !isRasterImagePath(c.masterImage)) ?? bible.characters[0];
    }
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
  } else if (role === 'character_grid') {
    let targetChar = bible.characters.find((c) => {
      const shortName = (c.name.split(/[（(]/)[0] ?? c.name).trim();
      return (
        Boolean(action.targetEntityId && c.id === action.targetEntityId) ||
        Boolean(shortName && action.title.includes(shortName))
      );
    });
    if (!targetChar && bible.characters.length > 0) {
      targetChar =
        bible.characters.find((c) => !isRasterImagePath(c.variants[0]?.gridImage2x2)) ??
        bible.characters[0];
    }
    if (targetChar) {
      const targetVariant = targetChar.variants[0] ?? {
        id: `${targetChar.id}_default`,
        name: '日常主造型',
        wardrobePrompt: 'signature wardrobe',
        status: 'ready' as const,
      };
      targetVariant.gridImage2x2 = savedRelativePath;
      targetVariant.status = 'ready';
      if (targetChar.variants.length === 0) {
        targetChar.variants.push(targetVariant);
      }
      await projectStore.saveBible(project.id, bible);
      updatedBible = true;
    }
  } else if (role === 'location_master') {
    let targetLoc = bible.locations.find(
      (l) =>
        (action.targetEntityId && l.id === action.targetEntityId) ||
        action.title.includes(l.name),
    );
    if (!targetLoc && bible.locations.length > 0) {
      targetLoc = bible.locations[0];
    }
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
    let targetProp = bible.props.find(
      (p) =>
        (action.targetEntityId && p.id === action.targetEntityId) ||
        action.title.includes(p.name),
    );
    if (!targetProp && bible.props.length > 0) {
      targetProp = bible.props[0];
    }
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
  } else if (role === 'shot_keyframe_a' || role === 'shot_keyframe_b') {
    const matchedShot = findMatchingShotForAction(storyboard, action);
    if (matchedShot) {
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
        matchedShot.keyframeACandidates.push(candidate);
        matchedShot.activeKeyframeAId = candId;
      } else {
        matchedShot.keyframeBCandidates.push(candidate);
        matchedShot.activeKeyframeBId = candId;
        matchedShot.interpolationMode = 'start_end';
      }
      if (!matchedShot.status || matchedShot.status === 'planned' || matchedShot.status === 'blockout_ready') {
        matchedShot.status = 'keyframe_ready';
      }
      await projectStore.saveStoryboard(project.id, episodeId, storyboard);
      updatedStoryboard = true;
    }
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
