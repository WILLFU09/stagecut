import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  resolveCharacterTarget,
  resolveLocationTarget,
  resolvePropTarget,
  resolveShotTarget,
} from '../../shared/entityMatcher';
import { STUDIO_DIRS } from '../../shared/presets';
import type {
  BgmCandidate,
  CoachTargetRole,
  EpisodeBgmSettings,
  ExternalConnectorId,
  ExternalConnectorJob,
  GeminiCoachSession,
  MediaCandidate,
  SeriesBible,
  Storyboard,
  VideoCandidate,
} from '../../shared/types';
import { probeMediaInfo } from './audioService';
import * as geminiBridgeHub from './geminiBridgeHub';
import type { GeminiGeneratedImagePayload, GeneratedBinaryPayload } from './geminiBridgeHub';
import { filterDuplicateOrReferenceImages } from './imageFingerprint';
import {
  alignPromptAspectRatio,
  collectAutoReferencePaths,
  ensureIndustrialDirectories,
  findMatchingShotForAction,
  getCoachSession,
  importManualStepReply,
  normalizeTargetArchivePath,
  readAttachmentsFromRelativePaths,
  saveCoachSession,
} from './geminiCoachService';
import * as projectStore from './projectStore';

function resolveInsideProjectDir(projectDir: string, relativePath: string): string {
  const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const baseResolved = path.resolve(projectDir);
  const absResolved = path.resolve(baseResolved, ...cleaned.split('/'));
  if (absResolved !== baseResolved && !absResolved.startsWith(`${baseResolved}${path.sep}`)) {
    throw new Error(`Security violation: path escapes project directory (${relativePath})`);
  }
  return absResolved;
}

function getExtForImageMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
  if (lower.includes('webp')) return '.webp';
  return '.png';
}

function getExtForVideoMime(mimeType: string, fallbackName?: string): string {
  if (fallbackName && /\.(mp4|webm|mov)$/i.test(fallbackName)) {
    return path.extname(fallbackName).toLowerCase();
  }
  const lower = mimeType.toLowerCase();
  if (lower.includes('webm')) return '.webm';
  if (lower.includes('quicktime') || lower.includes('mov')) return '.mov';
  return '.mp4';
}

function getExtForAudioMime(mimeType: string, fallbackName?: string): string {
  if (fallbackName && /\.(mp3|wav|ogg|m4a|flac)$/i.test(fallbackName)) {
    return path.extname(fallbackName).toLowerCase();
  }
  const lower = mimeType.toLowerCase();
  if (lower.includes('wav')) return '.wav';
  if (lower.includes('ogg')) return '.ogg';
  if (lower.includes('mp4') || lower.includes('m4a')) return '.m4a';
  return '.mp3';
}

function dedupeCandidateList(
  existing: MediaCandidate[] | undefined,
  incoming: MediaCandidate[],
): MediaCandidate[] {
  const base = existing ? [...existing] : [];
  const seenPaths = new Set(base.map((c) => c.path));
  for (const cand of incoming) {
    if (!seenPaths.has(cand.path)) {
      seenPaths.add(cand.path);
      base.push(cand);
    }
  }
  return base;
}

export interface SaveImageCandidatesParams {
  projectId: string;
  episodeId: string;
  role: CoachTargetRole;
  targetEntityId?: string;
  variantId?: string;
  shotId?: string;
  stepNumber?: number;
  actionId?: string;
  targetFileNameHint?: string;
  prompt?: string;
  source: MediaCandidate['source'];
  images: GeminiGeneratedImagePayload[];
  autoActivateFirst?: boolean;
  /** Relative paths of reference masters uploaded to an external generator; bounced copies are auto-filtered. */
  excludeReferencePaths?: string[];
  /** When true, return `savedPaths: []` gracefully instead of throwing if all incoming images were filtered out. */
  allowEmptyAfterFilter?: boolean;
}

export interface SaveImageCandidatesResult {
  savedPaths: string[];
  activePath: string;
  skippedDuplicateCount?: number;
  bible: SeriesBible;
  storyboard: Storyboard;
  coachSession: GeminiCoachSession | null;
}

function isRasterPath(rel?: string): rel is string {
  return Boolean(rel && /\.(png|jpe?g|webp)$/i.test(rel.trim()));
}

function collectProjectExistingRasterAbsPaths(params: {
  projectDir: string;
  bible: SeriesBible;
  storyboard: Storyboard;
  extraRelativePaths?: string[];
}): string[] {
  const { projectDir, bible, storyboard, extraRelativePaths } = params;
  const relSet = new Set<string>();
  const addRel = (raw?: string): void => {
    if (!isRasterPath(raw)) return;
    relSet.add(raw.replace(/\\/g, '/').replace(/^\/+/, '').trim());
  };

  for (const ch of bible.characters) {
    addRel(ch.masterImage);
    for (const c of ch.masterCandidates ?? []) addRel(c.path);
    for (const v of ch.variants) {
      addRel(v.gridImage2x2);
      for (const c of v.gridCandidates ?? []) addRel(c.path);
    }
  }
  for (const loc of bible.locations) {
    addRel(loc.conceptImage);
    for (const c of loc.conceptCandidates ?? []) addRel(c.path);
  }
  for (const prop of bible.props) {
    addRel(prop.referenceImage);
    for (const c of prop.refCandidates ?? []) addRel(c.path);
  }
  for (const shot of storyboard.shots) {
    for (const c of shot.keyframeACandidates) addRel(c.path);
    for (const c of shot.keyframeBCandidates) addRel(c.path);
  }
  for (const extra of extraRelativePaths ?? []) {
    addRel(extra);
  }

  const absPaths: string[] = [];
  for (const rel of relSet) {
    try {
      absPaths.push(resolveInsideProjectDir(projectDir, rel));
    } catch {
      // Ignore invalid paths outside project directory
    }
  }
  return absPaths;
}

function isRelPathStillReferenced(
  relPath: string,
  bible: SeriesBible,
  storyboard: Storyboard,
  coachSession: GeminiCoachSession | null,
): boolean {
  for (const ch of bible.characters) {
    if (ch.masterImage === relPath) return true;
    if ((ch.masterCandidates ?? []).some((c) => c.path === relPath)) return true;
    for (const v of ch.variants) {
      if (v.gridImage2x2 === relPath) return true;
      if ((v.gridCandidates ?? []).some((c) => c.path === relPath)) return true;
    }
  }
  for (const loc of bible.locations) {
    if (loc.conceptImage === relPath) return true;
    if ((loc.conceptCandidates ?? []).some((c) => c.path === relPath)) return true;
  }
  for (const prop of bible.props) {
    if (prop.referenceImage === relPath) return true;
    if ((prop.refCandidates ?? []).some((c) => c.path === relPath)) return true;
  }
  for (const shot of storyboard.shots) {
    if (shot.keyframeACandidates.some((c) => c.path === relPath)) return true;
    if (shot.keyframeBCandidates.some((c) => c.path === relPath)) return true;
    if (shot.videoCandidates.some((v) => v.path === relPath)) return true;
  }
  if ((storyboard.bgmCandidates ?? []).some((b) => b.path === relPath)) return true;
  if (coachSession) {
    for (const step of coachSession.steps) {
      for (const act of step.actions) {
        if (act.resultRelativePath === relPath) return true;
        if ((act.candidatePaths ?? []).includes(relPath)) return true;
      }
    }
  }
  return false;
}

export async function saveAndMountImageCandidates(
  params: SaveImageCandidatesParams,
): Promise<SaveImageCandidatesResult> {
  const project = await projectStore.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    params.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  await ensureIndustrialDirectories(project.id);

  const projectDir = projectStore.getProjectDir(project.id);
  const [bible, storyboard, coachSession] = await Promise.all([
    projectStore.getBible(project.id),
    projectStore.getStoryboard(project.id, episodeId),
    getCoachSession(project.id, episodeId),
  ]);

  const validImages = [...params.images].filter(
    (img) => img.dataBase64 && img.dataBase64.length > 32,
  );

  if (validImages.length === 0) {
    if (params.allowEmptyAfterFilter) {
      return {
        savedPaths: [],
        activePath: '',
        skippedDuplicateCount: 0,
        bible,
        storyboard,
        coachSession,
      };
    }
    throw new Error('未捕获到有效的高清候选图像');
  }

  // External browser connectors (Flow / Gemini / Colab) share a single project media library that holds
  // uploaded reference masters and prior shots; filter visually identical bounced masters & duplicates BEFORE slicing!
  let filteredImages = validImages;
  let skippedDuplicateCount = 0;
  const shouldDedupeExternal =
    params.source === 'flow' || params.source === 'gemini' || params.source === 'colab';
  if (shouldDedupeExternal) {
    const excludeAbsPaths = collectProjectExistingRasterAbsPaths({
      projectDir,
      bible,
      storyboard,
      extraRelativePaths: params.excludeReferencePaths,
    });
    const dedupeRes = await filterDuplicateOrReferenceImages({
      incoming: validImages,
      excludeAbsPaths,
    });
    filteredImages = dedupeRes.kept;
    skippedDuplicateCount = dedupeRes.skippedReferenceCount + dedupeRes.skippedBatchDupCount;
  }

  // Cap at 6 clean candidates per turn (preserving Flow's newest-first order when from Flow; largest-first otherwise)
  const sortedImages =
    params.source === 'flow'
      ? filteredImages.slice(0, 6)
      : [...filteredImages]
          .sort((a, b) => b.dataBase64.length - a.dataBase64.length)
          .slice(0, 6);

  if (sortedImages.length === 0) {
    if (params.allowEmptyAfterFilter) {
      return {
        savedPaths: [],
        activePath: '',
        skippedDuplicateCount,
        bible,
        storyboard,
        coachSession,
      };
    }
    throw new Error(
      skippedDuplicateCount > 0
        ? '回传图片均与已有母版参考图或已归档镜头重复，已自动防污染拦截'
        : '未捕获到有效的高清候选图像',
    );
  }

  // Pre-resolve target entity BEFORE writing any image bytes to disk so an unknown explicit
  // targetEntityId/shotId never writes orphan PNGs or causes Coach/Bible split-brain.
  const preResolvedChar =
    params.role === 'character_master' || params.role === 'character_grid'
      ? resolveCharacterTarget(
          bible.characters,
          {
            targetEntityId: params.targetEntityId,
            actionId: params.actionId,
            targetFileName: params.targetFileNameHint,
            prompt: params.prompt,
            allowFallbackWhenUnspecified: !params.targetEntityId,
          },
          params.role === 'character_master'
            ? (list) => list.find((c) => !c.masterImage || c.masterImage.endsWith('.svg')) ?? list[0]
            : (list) =>
                list.find(
                  (c) => !c.variants[0]?.gridImage2x2 || c.variants[0].gridImage2x2.endsWith('.svg'),
                ) ?? list[0],
        )
      : undefined;
  const preResolvedVariant =
    params.role === 'character_grid' && preResolvedChar
      ? (params.variantId
          ? preResolvedChar.variants.find((v) => v.id === params.variantId)
          : undefined) ?? preResolvedChar.variants[0]
      : undefined;
  const preResolvedLoc =
    params.role === 'location_master'
      ? resolveLocationTarget(
          bible.locations,
          {
            targetEntityId: params.targetEntityId,
            actionId: params.actionId,
            targetFileName: params.targetFileNameHint,
            prompt: params.prompt,
            allowFallbackWhenUnspecified: !params.targetEntityId,
          },
          (list) => list.find((l) => !l.conceptImage || l.conceptImage.endsWith('.svg')) ?? list[0],
        )
      : undefined;
  const preResolvedProp =
    params.role === 'prop_master'
      ? resolvePropTarget(
          bible.props,
          {
            targetEntityId: params.targetEntityId,
            actionId: params.actionId,
            targetFileName: params.targetFileNameHint,
            prompt: params.prompt,
            allowFallbackWhenUnspecified: !params.targetEntityId,
          },
          (list) => list.find((p) => !p.referenceImage || p.referenceImage.endsWith('.svg')) ?? list[0],
        )
      : undefined;
  const preResolvedShot =
    params.role === 'shot_keyframe_a' || params.role === 'shot_keyframe_b'
      ? resolveShotTarget(storyboard.shots, {
          shotId: params.shotId,
          targetEntityId: params.targetEntityId,
          actionId: params.actionId,
          targetFileName: params.targetFileNameHint,
          allowFallbackWhenUnspecified: !params.shotId && !params.targetEntityId,
        })
      : undefined;

  const missingRequiredTarget =
    (params.role === 'character_master' && !preResolvedChar) ||
    (params.role === 'character_grid' && (!preResolvedChar || !preResolvedVariant)) ||
    (params.role === 'location_master' && !preResolvedLoc) ||
    (params.role === 'prop_master' && !preResolvedProp) ||
    ((params.role === 'shot_keyframe_a' || params.role === 'shot_keyframe_b') && !preResolvedShot);

  if (missingRequiredTarget) {
    throw new Error(
      `未找到目标归档实体（role=${params.role}, targetEntityId=${params.targetEntityId ?? params.shotId ?? '未指定'}），已取消落盘以防止产生孤儿文件与错误归档。`,
    );
  }

  const batchTag = Date.now().toString(36);
  const savedPaths: string[] = [];
  const createdCandidates: MediaCandidate[] = [];
  const nowIso = new Date().toISOString();

  for (let idx = 0; idx < sortedImages.length; idx += 1) {
    const img = sortedImages[idx]!;
    const ext = getExtForImageMime(img.mimeType);
    const baseHint =
      params.targetFileNameHint ||
      `${params.role}_${params.targetEntityId || params.shotId || 'asset'}${ext}`;
    const normalizedTarget = normalizeTargetArchivePath(baseHint, params.role);
    const targetDirPosix = path.posix.dirname(normalizedTarget);
    const stem = path.posix
      .basename(normalizedTarget)
      .replace(/\.[a-zA-Z0-9]+$/, '');
    const safeStem = projectStore.sanitizeFileName(stem) || `cand_${batchTag}`;
    const suffix = sortedImages.length > 1 ? `_${batchTag}_c${idx + 1}` : `_${batchTag}`;
    const relPath = path.posix.join(targetDirPosix, `${safeStem}${suffix}${ext}`);
    const absPath = resolveInsideProjectDir(projectDir, relPath);

    const rawBase64 = img.dataBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
    await projectStore.ensureDirSafe(path.dirname(absPath));
    await fs.writeFile(absPath, Buffer.from(rawBase64, 'base64'));

    savedPaths.push(relPath);
    createdCandidates.push({
      id: `cand_${params.source}_${batchTag}_${idx + 1}`,
      path: relPath,
      source: params.source,
      prompt: params.prompt,
      createdAt: nowIso,
      notes: `${params.source.toUpperCase()} 候选 #${idx + 1}`,
    });
  }

  const primaryPath = savedPaths[0]!;
  let bibleChanged = false;
  let storyboardChanged = false;
  let activePath = primaryPath;

  const autoActivate = params.autoActivateFirst !== false;

  if (params.role === 'character_master' && preResolvedChar) {
    preResolvedChar.masterCandidates = dedupeCandidateList(
      preResolvedChar.masterCandidates,
      createdCandidates,
    );
    if (autoActivate || !preResolvedChar.masterImage || preResolvedChar.masterImage.endsWith('.svg')) {
      preResolvedChar.masterImage = primaryPath;
    }
    activePath = preResolvedChar.masterImage ?? primaryPath;
    bibleChanged = true;
  } else if (params.role === 'character_grid' && preResolvedChar && preResolvedVariant) {
    preResolvedVariant.gridCandidates = dedupeCandidateList(
      preResolvedVariant.gridCandidates,
      createdCandidates,
    );
    if (
      autoActivate ||
      !preResolvedVariant.gridImage2x2 ||
      preResolvedVariant.gridImage2x2.endsWith('.svg')
    ) {
      preResolvedVariant.gridImage2x2 = primaryPath;
    }
    preResolvedVariant.status = 'ready';
    activePath = preResolvedVariant.gridImage2x2 ?? primaryPath;
    bibleChanged = true;
  } else if (params.role === 'location_master' && preResolvedLoc) {
    preResolvedLoc.conceptCandidates = dedupeCandidateList(
      preResolvedLoc.conceptCandidates,
      createdCandidates,
    );
    if (autoActivate || !preResolvedLoc.conceptImage || preResolvedLoc.conceptImage.endsWith('.svg')) {
      preResolvedLoc.conceptImage = primaryPath;
    }
    preResolvedLoc.status = 'ready';
    activePath = preResolvedLoc.conceptImage ?? primaryPath;
    bibleChanged = true;
  } else if (params.role === 'prop_master' && preResolvedProp) {
    preResolvedProp.refCandidates = dedupeCandidateList(
      preResolvedProp.refCandidates,
      createdCandidates,
    );
    if (autoActivate || !preResolvedProp.referenceImage || preResolvedProp.referenceImage.endsWith('.svg')) {
      preResolvedProp.referenceImage = primaryPath;
    }
    preResolvedProp.status = 'ready';
    activePath = preResolvedProp.referenceImage ?? primaryPath;
    bibleChanged = true;
  } else if ((params.role === 'shot_keyframe_a' || params.role === 'shot_keyframe_b') && preResolvedShot) {
    if (params.role === 'shot_keyframe_a') {
      preResolvedShot.keyframeACandidates = dedupeCandidateList(
        preResolvedShot.keyframeACandidates,
        createdCandidates,
      );
      if (autoActivate || !preResolvedShot.activeKeyframeAId) {
        preResolvedShot.activeKeyframeAId = createdCandidates[0]!.id;
      }
      const activeCand = preResolvedShot.keyframeACandidates.find(
        (c) => c.id === preResolvedShot.activeKeyframeAId,
      );
      activePath = activeCand?.path ?? primaryPath;
    } else {
      preResolvedShot.keyframeBCandidates = dedupeCandidateList(
        preResolvedShot.keyframeBCandidates,
        createdCandidates,
      );
      if (autoActivate || !preResolvedShot.activeKeyframeBId) {
        preResolvedShot.activeKeyframeBId = createdCandidates[0]!.id;
      }
      preResolvedShot.interpolationMode = 'start_end';
      const activeCand = preResolvedShot.keyframeBCandidates.find(
        (c) => c.id === preResolvedShot.activeKeyframeBId,
      );
      activePath = activeCand?.path ?? primaryPath;
    }
    if (
      !preResolvedShot.status ||
      preResolvedShot.status === 'planned' ||
      preResolvedShot.status === 'blockout_ready'
    ) {
      preResolvedShot.status = 'keyframe_ready';
    }
    storyboardChanged = true;
  }

  if (bibleChanged) {
    await projectStore.saveBible(project.id, bible);
    geminiBridgeHub.broadcastServerWs({
      type: 'bible:updated',
      projectId: project.id,
    });
  }
  if (storyboardChanged) {
    await projectStore.saveStoryboard(project.id, episodeId, storyboard);
    geminiBridgeHub.broadcastServerWs({
      type: 'storyboard:updated',
      projectId: project.id,
      episodeId,
    });
  }

  let updatedCoach: GeminiCoachSession | null = coachSession;
  if (coachSession) {
    let coachTouched = false;
    const resolvedEntityId = params.targetEntityId ?? params.shotId;
    for (const step of coachSession.steps) {
      if (params.stepNumber && step.stepNumber !== params.stepNumber) continue;
      for (const act of step.actions) {
        const matchesById = Boolean(params.actionId && act.id === params.actionId);
        // CRITICAL: Never match when both actionId and resolvedEntityId are absent (prevents broadcasting across all shots!)
        const matchesByEntity = Boolean(
          !params.actionId &&
            resolvedEntityId &&
            act.targetRole === params.role &&
            act.targetEntityId === resolvedEntityId,
        );
        if (matchesById || matchesByEntity) {
          const prevCands = act.candidatePaths ?? (act.resultRelativePath ? [act.resultRelativePath] : []);
          const mergedPaths = Array.from(new Set([...savedPaths, ...prevCands]));
          act.candidatePaths = mergedPaths;
          if (autoActivate || !act.resultRelativePath) {
            act.resultRelativePath = activePath;
          }
          act.status = 'done';
          coachTouched = true;
        }
      }
    }
    if (coachTouched) {
      updatedCoach = await saveCoachSession(coachSession);
      geminiBridgeHub.broadcastServerWs({
        type: 'coach:updated',
        projectId: project.id,
        episodeId,
      });
    }
  }

  geminiBridgeHub.broadcastServerWs({
    type: 'media:ingested',
    projectId: project.id,
    episodeId,
    relativePath: activePath,
    message: `已回传 ${savedPaths.length} 张候选图至选片灯箱`,
    payload: {
      savedPaths,
      activePath,
      role: params.role,
    },
  });

  return {
    savedPaths,
    activePath,
    skippedDuplicateCount,
    bible,
    storyboard,
    coachSession: updatedCoach,
  };
}

export interface SelectAssetCandidateOptions {
  episodeId?: string;
  role: CoachTargetRole | 'shot_video' | 'episode_bgm';
  targetEntityId?: string;
  variantId?: string;
  shotId?: string;
  stepNumber?: number;
  actionId?: string;
  candidatePath?: string;
  candidateId?: string;
}

export async function selectAssetCandidate(
  projectId: string,
  opts: SelectAssetCandidateOptions,
): Promise<{
  ok: boolean;
  selectedPath?: string;
  bible: SeriesBible;
  storyboard: Storyboard;
  coachSession: GeminiCoachSession | null;
}> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const [bible, storyboard, coachSession] = await Promise.all([
    projectStore.getBible(project.id),
    projectStore.getStoryboard(project.id, episodeId),
    getCoachSession(project.id, episodeId),
  ]);

  let selectedPath = opts.candidatePath?.replace(/\\/g, '/');
  let bibleChanged = false;
  let storyboardChanged = false;

  if (opts.role === 'character_master') {
    const ch = resolveCharacterTarget(bible.characters, {
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: selectedPath,
      allowFallbackWhenUnspecified: !opts.targetEntityId,
    });
    if (ch) {
      const found = ch.masterCandidates?.find(
        (c) => c.id === opts.candidateId || c.path === selectedPath,
      );
      selectedPath = found?.path ?? selectedPath;
      if (selectedPath) {
        ch.masterImage = selectedPath;
        bibleChanged = true;
      }
    }
  } else if (opts.role === 'character_grid') {
    const ch = resolveCharacterTarget(bible.characters, {
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: selectedPath,
      allowFallbackWhenUnspecified: !opts.targetEntityId,
    });
    const v =
      (opts.variantId ? ch?.variants.find((item) => item.id === opts.variantId) : undefined) ??
      ch?.variants[0];
    if (v) {
      const found = v.gridCandidates?.find(
        (c) => c.id === opts.candidateId || c.path === selectedPath,
      );
      selectedPath = found?.path ?? selectedPath;
      if (selectedPath) {
        v.gridImage2x2 = selectedPath;
        v.status = 'ready';
        bibleChanged = true;
      }
    }
  } else if (opts.role === 'location_master') {
    const loc = resolveLocationTarget(bible.locations, {
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: selectedPath,
      allowFallbackWhenUnspecified: !opts.targetEntityId,
    });
    if (loc) {
      const found = loc.conceptCandidates?.find(
        (c) => c.id === opts.candidateId || c.path === selectedPath,
      );
      selectedPath = found?.path ?? selectedPath;
      if (selectedPath) {
        loc.conceptImage = selectedPath;
        loc.status = 'ready';
        bibleChanged = true;
      }
    }
  } else if (opts.role === 'prop_master') {
    const prop = resolvePropTarget(bible.props, {
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: selectedPath,
      allowFallbackWhenUnspecified: !opts.targetEntityId,
    });
    if (prop) {
      const found = prop.refCandidates?.find(
        (c) => c.id === opts.candidateId || c.path === selectedPath,
      );
      selectedPath = found?.path ?? selectedPath;
      if (selectedPath) {
        prop.referenceImage = selectedPath;
        prop.status = 'ready';
        bibleChanged = true;
      }
    }
  } else if (opts.role === 'shot_keyframe_a' || opts.role === 'shot_keyframe_b') {
    const shot = resolveShotTarget(storyboard.shots, {
      shotId: opts.shotId,
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: selectedPath,
      allowFallbackWhenUnspecified: !opts.shotId && !opts.targetEntityId,
    });
    if (shot) {
      const list =
        opts.role === 'shot_keyframe_a' ? shot.keyframeACandidates : shot.keyframeBCandidates;
      let matched = list.find((c) => c.id === opts.candidateId || c.path === selectedPath);
      if (!matched && selectedPath) {
        matched = {
          id: `cand_pick_${Date.now().toString(36)}`,
          path: selectedPath,
          source: 'flow',
          createdAt: new Date().toISOString(),
        };
        list.push(matched);
      }
      if (matched) {
        selectedPath = matched.path;
        if (opts.role === 'shot_keyframe_a') {
          shot.activeKeyframeAId = matched.id;
        } else {
          shot.activeKeyframeBId = matched.id;
          shot.interpolationMode = 'start_end';
        }
        if (!shot.status || shot.status === 'planned' || shot.status === 'blockout_ready') {
          shot.status = 'keyframe_ready';
        }
        storyboardChanged = true;
      }
    }
  } else if (opts.role === 'shot_video') {
    const shot = resolveShotTarget(storyboard.shots, {
      shotId: opts.shotId,
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: selectedPath,
      allowFallbackWhenUnspecified: !opts.shotId && !opts.targetEntityId,
    });
    if (shot) {
      const matched = shot.videoCandidates.find(
        (v) => v.id === opts.candidateId || v.path === selectedPath,
      );
      if (matched) {
        shot.activeVideoId = matched.id;
        selectedPath = matched.path;
        if (shot.status !== 'approved') {
          shot.status = 'video_ready';
        }
        storyboardChanged = true;
      }
    }
  } else if (opts.role === 'episode_bgm') {
    const bgmList = storyboard.bgmCandidates ?? [];
    const matched = bgmList.find((b) => b.id === opts.candidateId || b.path === selectedPath);
    if (matched) {
      storyboard.bgmSettings = {
        volumeDb: storyboard.bgmSettings?.volumeDb ?? -8,
        duckUnderDialogue: storyboard.bgmSettings?.duckUnderDialogue ?? true,
        muteWindows: storyboard.bgmSettings?.muteWindows,
        activeBgmId: matched.id,
      };
      selectedPath = matched.path;
      storyboardChanged = true;
    }
  }

  if (bibleChanged) {
    await projectStore.saveBible(project.id, bible);
    geminiBridgeHub.broadcastServerWs({
      type: 'bible:updated',
      projectId: project.id,
    });
  }
  if (storyboardChanged) {
    await projectStore.saveStoryboard(project.id, episodeId, storyboard);
    geminiBridgeHub.broadcastServerWs({
      type: 'storyboard:updated',
      projectId: project.id,
      episodeId,
    });
    if (opts.role === 'episode_bgm') {
      geminiBridgeHub.broadcastServerWs({
        type: 'bgm:updated',
        projectId: project.id,
        episodeId,
      });
    }
  }

  if (!bibleChanged && !storyboardChanged) {
    return {
      ok: false,
      selectedPath: undefined,
      bible,
      storyboard,
      coachSession,
    };
  }

  let updatedCoach: GeminiCoachSession | null = coachSession;
  if (coachSession && selectedPath) {
    let touched = false;
    const resolvedEntityId = opts.targetEntityId ?? opts.shotId;
    for (const step of coachSession.steps) {
      if (opts.stepNumber && step.stepNumber !== opts.stepNumber) continue;
      for (const act of step.actions) {
        if (
          (opts.actionId && act.id === opts.actionId) ||
          (!opts.actionId &&
            resolvedEntityId &&
            act.targetRole === opts.role &&
            act.targetEntityId === resolvedEntityId)
        ) {
          act.resultRelativePath = selectedPath;
          act.status = 'done';
          touched = true;
        }
      }
    }
    if (touched) {
      updatedCoach = await saveCoachSession(coachSession);
      geminiBridgeHub.broadcastServerWs({
        type: 'coach:updated',
        projectId: project.id,
        episodeId,
      });
    }
  }

  return {
    ok: true,
    selectedPath,
    bible,
    storyboard,
    coachSession: updatedCoach,
  };
}

export async function deleteAssetCandidate(
  projectId: string,
  opts: SelectAssetCandidateOptions,
): Promise<{
  ok: boolean;
  deletedPath?: string;
  activePath?: string;
  bible: SeriesBible;
  storyboard: Storyboard;
  coachSession: GeminiCoachSession | null;
}> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    opts.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const projectDir = projectStore.getProjectDir(project.id);
  const [bible, storyboard, coachSession] = await Promise.all([
    projectStore.getBible(project.id),
    projectStore.getStoryboard(project.id, episodeId),
    getCoachSession(project.id, episodeId),
  ]);

  const targetPath = opts.candidatePath?.replace(/\\/g, '/');
  let deletedPath: string | undefined;
  let nextActivePath: string | undefined;
  let bibleChanged = false;
  let storyboardChanged = false;

  const matchesCand = (c: { id?: string; path: string }): boolean =>
    Boolean((opts.candidateId && c.id === opts.candidateId) || (targetPath && c.path === targetPath));

  if (opts.role === 'character_master') {
    const ch = resolveCharacterTarget(bible.characters, {
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: targetPath,
      allowFallbackWhenUnspecified: !opts.targetEntityId,
    });
    if (ch) {
      const hit = (ch.masterCandidates ?? []).find(matchesCand);
      const ownedPath = hit?.path ?? (targetPath && ch.masterImage === targetPath ? targetPath : undefined);
      if (ownedPath) {
        deletedPath = ownedPath;
        ch.masterCandidates = (ch.masterCandidates ?? []).filter((c) => !matchesCand(c));
        if (ch.masterImage === deletedPath) {
          ch.masterImage = ch.masterCandidates[0]?.path;
        }
        nextActivePath = ch.masterImage;
        bibleChanged = true;
      }
    }
  } else if (opts.role === 'character_grid') {
    const ch = resolveCharacterTarget(bible.characters, {
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: targetPath,
      allowFallbackWhenUnspecified: !opts.targetEntityId,
    });
    const v =
      (opts.variantId ? ch?.variants.find((item) => item.id === opts.variantId) : undefined) ??
      ch?.variants[0];
    if (v) {
      const hit = (v.gridCandidates ?? []).find(matchesCand);
      const ownedPath = hit?.path ?? (targetPath && v.gridImage2x2 === targetPath ? targetPath : undefined);
      if (ownedPath) {
        deletedPath = ownedPath;
        v.gridCandidates = (v.gridCandidates ?? []).filter((c) => !matchesCand(c));
        if (v.gridImage2x2 === deletedPath) {
          v.gridImage2x2 = v.gridCandidates[0]?.path;
          if (!v.gridImage2x2) v.status = 'draft';
        }
        nextActivePath = v.gridImage2x2;
        bibleChanged = true;
      }
    }
  } else if (opts.role === 'location_master') {
    const loc = resolveLocationTarget(bible.locations, {
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: targetPath,
      allowFallbackWhenUnspecified: !opts.targetEntityId,
    });
    if (loc) {
      const hit = (loc.conceptCandidates ?? []).find(matchesCand);
      const ownedPath = hit?.path ?? (targetPath && loc.conceptImage === targetPath ? targetPath : undefined);
      if (ownedPath) {
        deletedPath = ownedPath;
        loc.conceptCandidates = (loc.conceptCandidates ?? []).filter((c) => !matchesCand(c));
        if (loc.conceptImage === deletedPath) {
          loc.conceptImage = loc.conceptCandidates[0]?.path;
          if (!loc.conceptImage) loc.status = 'draft';
        }
        nextActivePath = loc.conceptImage;
        bibleChanged = true;
      }
    }
  } else if (opts.role === 'prop_master') {
    const prop = resolvePropTarget(bible.props, {
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: targetPath,
      allowFallbackWhenUnspecified: !opts.targetEntityId,
    });
    if (prop) {
      const hit = (prop.refCandidates ?? []).find(matchesCand);
      const ownedPath = hit?.path ?? (targetPath && prop.referenceImage === targetPath ? targetPath : undefined);
      if (ownedPath) {
        deletedPath = ownedPath;
        prop.refCandidates = (prop.refCandidates ?? []).filter((c) => !matchesCand(c));
        if (prop.referenceImage === deletedPath) {
          prop.referenceImage = prop.refCandidates[0]?.path;
          if (!prop.referenceImage) prop.status = 'draft';
        }
        nextActivePath = prop.referenceImage;
        bibleChanged = true;
      }
    }
  } else if (opts.role === 'shot_keyframe_a' || opts.role === 'shot_keyframe_b') {
    const shot = resolveShotTarget(storyboard.shots, {
      shotId: opts.shotId,
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: targetPath,
      allowFallbackWhenUnspecified: !opts.shotId && !opts.targetEntityId,
    });
    if (shot) {
      if (opts.role === 'shot_keyframe_a') {
        const hit = shot.keyframeACandidates.find(matchesCand);
        if (hit) {
          deletedPath = hit.path;
          shot.keyframeACandidates = shot.keyframeACandidates.filter((c) => !matchesCand(c));
          if (shot.activeKeyframeAId === hit.id) {
            shot.activeKeyframeAId = shot.keyframeACandidates[0]?.id;
          }
          nextActivePath = shot.keyframeACandidates.find((c) => c.id === shot.activeKeyframeAId)?.path;
          storyboardChanged = true;
        }
      } else {
        const hit = shot.keyframeBCandidates.find(matchesCand);
        if (hit) {
          deletedPath = hit.path;
          shot.keyframeBCandidates = shot.keyframeBCandidates.filter((c) => !matchesCand(c));
          if (shot.activeKeyframeBId === hit.id) {
            shot.activeKeyframeBId = shot.keyframeBCandidates[0]?.id;
          }
          nextActivePath = shot.keyframeBCandidates.find((c) => c.id === shot.activeKeyframeBId)?.path;
          storyboardChanged = true;
        }
      }
    }
  } else if (opts.role === 'shot_video') {
    const shot = resolveShotTarget(storyboard.shots, {
      shotId: opts.shotId,
      targetEntityId: opts.targetEntityId,
      actionId: opts.actionId,
      targetFileName: targetPath,
      allowFallbackWhenUnspecified: !opts.shotId && !opts.targetEntityId,
    });
    if (shot) {
      const hit = shot.videoCandidates.find(matchesCand);
      if (hit) {
        deletedPath = hit.path;
        shot.videoCandidates = shot.videoCandidates.filter((v) => !matchesCand(v));
        if (shot.activeVideoId === hit.id) {
          shot.activeVideoId = shot.videoCandidates[0]?.id;
        }
        nextActivePath = shot.videoCandidates.find((v) => v.id === shot.activeVideoId)?.path;
        storyboardChanged = true;
      }
    }
  } else if (opts.role === 'episode_bgm') {
    const list = storyboard.bgmCandidates ?? [];
    const hit = list.find(matchesCand);
    if (hit) {
      deletedPath = hit.path;
      storyboard.bgmCandidates = list.filter((b) => !matchesCand(b));
      if (storyboard.bgmSettings?.activeBgmId === hit.id) {
        storyboard.bgmSettings = {
          ...storyboard.bgmSettings,
          activeBgmId: storyboard.bgmCandidates[0]?.id,
        };
      }
      nextActivePath = storyboard.bgmCandidates.find(
        (b) => b.id === storyboard.bgmSettings?.activeBgmId,
      )?.path;
      storyboardChanged = true;
    }
  }

  // Never touch Coach state or delete any file on disk if no owned candidate matched!
  if (!bibleChanged && !storyboardChanged) {
    return {
      ok: false,
      deletedPath: undefined,
      activePath: undefined,
      bible,
      storyboard,
      coachSession,
    };
  }

  if (bibleChanged) {
    await projectStore.saveBible(project.id, bible);
    geminiBridgeHub.broadcastServerWs({
      type: 'bible:updated',
      projectId: project.id,
    });
  }
  if (storyboardChanged) {
    await projectStore.saveStoryboard(project.id, episodeId, storyboard);
    geminiBridgeHub.broadcastServerWs({
      type: 'storyboard:updated',
      projectId: project.id,
      episodeId,
    });
    if (opts.role === 'episode_bgm') {
      geminiBridgeHub.broadcastServerWs({
        type: 'bgm:updated',
        projectId: project.id,
        episodeId,
      });
    }
  }

  let updatedCoach: GeminiCoachSession | null = coachSession;
  if (coachSession && deletedPath) {
    let touched = false;
    for (const step of coachSession.steps) {
      for (const act of step.actions) {
        const isMatch =
          (opts.actionId && act.id === opts.actionId) ||
          (act.candidatePaths ?? []).includes(deletedPath) ||
          act.resultRelativePath === deletedPath;
        if (isMatch) {
          act.candidatePaths = (act.candidatePaths ?? []).filter((p) => p !== deletedPath);
          if (act.resultRelativePath === deletedPath) {
            act.resultRelativePath = nextActivePath ?? act.candidatePaths[0];
            if (!act.resultRelativePath) {
              act.status = 'idle';
            }
          }
          touched = true;
        }
      }
    }
    if (touched) {
      updatedCoach = await saveCoachSession(coachSession);
      geminiBridgeHub.broadcastServerWs({
        type: 'coach:updated',
        projectId: project.id,
        episodeId,
      });
    }
  }

  // Safely remove file only when no other shot, Bible asset, or coach action still references it
  if (
    deletedPath &&
    !deletedPath.toLowerCase().endsWith('.svg') &&
    !isRelPathStillReferenced(deletedPath, bible, storyboard, updatedCoach)
  ) {
    try {
      const absTarget = resolveInsideProjectDir(projectDir, deletedPath);
      await fs.rm(absTarget, { force: true });
    } catch {
      // Ignore file removal error if already missing
    }
  }

  return {
    ok: true,
    deletedPath,
    activePath: nextActivePath,
    bible,
    storyboard,
    coachSession: updatedCoach,
  };
}

interface PendingManualFlowTarget {
  projectId: string;
  episodeId: string;
  stepNumber?: number;
  actionId?: string;
  targetRole: CoachTargetRole;
  targetEntityId?: string;
  variantId?: string;
  shotId?: string;
  targetFileNameHint?: string;
  prompt: string;
  excludeReferencePaths: string[];
  createdAt: number;
}

let lastPendingManualFlowTarget: PendingManualFlowTarget | null = null;
let flowSerialChain: Promise<void> = Promise.resolve();

function enqueueFlowSerial<T>(work: () => Promise<T>): Promise<T> {
  const next = flowSerialChain.then(work, work);
  flowSerialChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function releaseCoachActionRunningState(
  projectId: string,
  episodeId: string,
  actionId?: string,
): Promise<GeminiCoachSession | null> {
  if (!actionId) return null;
  const latest = await getCoachSession(projectId, episodeId);
  if (!latest) return null;
  let touched = false;
  for (const s of latest.steps) {
    for (const a of s.actions) {
      if (a.id === actionId && a.status === 'running') {
        a.status = a.resultRelativePath ? 'done' : 'idle';
        touched = true;
      }
    }
  }
  if (!touched) return latest;
  const saved = await saveCoachSession(latest);
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId,
    episodeId,
  });
  return saved;
}

export async function healOrResetCoachActions(
  projectId: string,
  episodeIdRaw?: string,
  specificActionId?: string,
): Promise<GeminiCoachSession | null> {
  const project = await projectStore.getProject(projectId);
  if (!project) return null;
  const episodeId = projectStore.sanitizeSlug(
    episodeIdRaw || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const session = await getCoachSession(project.id, episodeId);
  if (!session) return null;

  const activeJobActionIds = new Set(
    geminiBridgeHub
      .listConnectorJobs(project.id)
      .filter((j) => j.status === 'queued' || j.status === 'running' || j.status === 'thinking')
      .map((j) => j.actionId)
      .filter((id): id is string => Boolean(id)),
  );

  let touched = false;
  for (const step of session.steps) {
    for (const act of step.actions) {
      if (specificActionId) {
        if (act.id === specificActionId) {
          act.status = act.resultRelativePath ? 'done' : 'idle';
          touched = true;
        }
      } else if (act.status === 'running' && !activeJobActionIds.has(act.id)) {
        act.status = act.resultRelativePath ? 'done' : 'idle';
        touched = true;
      }
    }
  }

  if (specificActionId) {
    for (const job of geminiBridgeHub.listConnectorJobs(project.id)) {
      if (
        job.actionId === specificActionId &&
        (job.status === 'queued' || job.status === 'running' || job.status === 'thinking')
      ) {
        geminiBridgeHub.updateConnectorJob(job.id, {
          status: 'failed',
          progressText: '已手动重置任务状态',
        });
      }
    }
  }

  if (!touched) return session;
  const saved = await saveCoachSession(session);
  geminiBridgeHub.broadcastServerWs({
    type: 'coach:updated',
    projectId: project.id,
    episodeId,
  });
  return saved;
}

export async function dispatchFlowImageGeneration(params: {
  projectId: string;
  episodeId?: string;
  stepNumber?: number;
  actionId?: string;
  targetRole: CoachTargetRole;
  targetEntityId?: string;
  variantId?: string;
  shotId?: string;
  targetFileNameHint?: string;
  title?: string;
  prompt: string;
  referencePaths?: string[];
  candidateCount?: number;
  async?: boolean;
}): Promise<{
  job: ExternalConnectorJob;
  savedPaths?: string[];
  activePath?: string;
  openedOnly?: boolean;
  message?: string;
}> {
  const project = await projectStore.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    params.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const rawPrompt = params.prompt.trim();
  if (!rawPrompt) {
    throw new Error('请输入生图提示词');
  }
  const prompt = alignPromptAspectRatio(rawPrompt, project.aspectRatio);

  const projectDir = projectStore.getProjectDir(project.id);
  const [bible, storyboard, coachSession] = await Promise.all([
    projectStore.getBible(project.id),
    projectStore.getStoryboard(project.id, episodeId),
    getCoachSession(project.id, episodeId),
  ]);

  let matchedAction = undefined;
  if (coachSession && params.actionId) {
    for (const s of coachSession.steps) {
      const a = s.actions.find((item) => item.id === params.actionId);
      if (a) {
        matchedAction = a;
        a.status = 'running';
      }
    }
    await saveCoachSession(coachSession);
    geminiBridgeHub.broadcastServerWs({
      type: 'coach:updated',
      projectId: project.id,
      episodeId,
    });
  }

  const resolvedRefs = Array.isArray(params.referencePaths)
    ? params.referencePaths.filter((p) => typeof p === 'string' && p.trim().length > 0)
    : await collectAutoReferencePaths({
        projectDir,
        bible,
        storyboard,
        action: matchedAction ?? {
          id: params.actionId ?? 'flow_img',
          kind: 'flow_image',
          title: params.title ?? 'Flow 生图',
          targetRole: params.targetRole,
          targetEntityId: params.targetEntityId ?? params.shotId,
          promptOrCode: prompt,
        },
      });

  const attachments = await readAttachmentsFromRelativePaths(projectDir, resolvedRefs);

  const job = geminiBridgeHub.createConnectorJob({
    connector: 'flow',
    kind: 'flow_image',
    projectId: project.id,
    episodeId,
    stepNumber: params.stepNumber,
    actionId: params.actionId,
    targetRole: params.targetRole,
    targetEntityId: params.targetEntityId,
    shotId: params.shotId,
    title: params.title || 'Google Flow 多候选生图',
    progressText: '正在浏览器唤醒 flow.google.com 并自动填入提示词…',
  });

  const executeWorker = async (): Promise<{
    savedPaths?: string[];
    activePath?: string;
    openedOnly?: boolean;
    message?: string;
  }> =>
    enqueueFlowSerial(async () => {
      try {
        const res = await geminiBridgeHub.sendFlowGenerateImages({
          projectId: project.id,
          episodeId,
          prompt,
          aspectRatio: project.aspectRatio,
          attachments,
          candidateCount: params.candidateCount ?? 4,
          jobId: job.id,
        });

        if (res.imagesBase64.length > 0) {
          const saved = await saveAndMountImageCandidates({
            projectId: project.id,
            episodeId,
            role: params.targetRole,
            targetEntityId: params.targetEntityId,
            variantId: params.variantId,
            shotId: params.shotId,
            stepNumber: params.stepNumber,
            actionId: params.actionId,
            targetFileNameHint: params.targetFileNameHint ?? matchedAction?.targetFileName,
            prompt,
            source: 'flow',
            images: res.imagesBase64,
            excludeReferencePaths: resolvedRefs,
            allowEmptyAfterFilter: true,
          });
          if (saved.savedPaths.length > 0) {
            if (lastPendingManualFlowTarget?.actionId === params.actionId) {
              lastPendingManualFlowTarget = null;
            }
            const filterNote =
              saved.skippedDuplicateCount && saved.skippedDuplicateCount > 0
                ? `（已自动过滤 ${saved.skippedDuplicateCount} 张参考母版/重复图）`
                : '';
            geminiBridgeHub.updateConnectorJob(job.id, {
              status: 'completed',
              candidatePaths: saved.savedPaths,
              progressText: `已从 Flow 回传 ${saved.savedPaths.length} 张候选图${filterNote}，请在选片栏点选定稿`,
            });
            return {
              savedPaths: saved.savedPaths,
              activePath: saved.activePath,
              message: `已从 Flow 回传 ${saved.savedPaths.length} 张候选图${filterNote}！`,
            };
          }

          await releaseCoachActionRunningState(project.id, episodeId, params.actionId);
          lastPendingManualFlowTarget = {
            projectId: project.id,
            episodeId,
            stepNumber: params.stepNumber,
            actionId: params.actionId,
            targetRole: params.targetRole,
            targetEntityId: params.targetEntityId,
            variantId: params.variantId,
            shotId: params.shotId,
            targetFileNameHint: params.targetFileNameHint ?? matchedAction?.targetFileName,
            prompt,
            excludeReferencePaths: resolvedRefs,
            createdAt: Date.now(),
          };
          const filteredMsg =
            'Flow 当前返回的均为已上传的参考母版或已归档旧图（已自动拦截防止污染选片灯箱）。请待 Flow 新图渲染完毕后点击「⚡ 吸取 Flow 新图」。';
          geminiBridgeHub.updateConnectorJob(job.id, {
            status: 'completed',
            progressText: filteredMsg,
          });
          return {
            openedOnly: true,
            message: filteredMsg,
          };
        }

        await releaseCoachActionRunningState(project.id, episodeId, params.actionId);
        lastPendingManualFlowTarget = {
          projectId: project.id,
          episodeId,
          stepNumber: params.stepNumber,
          actionId: params.actionId,
          targetRole: params.targetRole,
          targetEntityId: params.targetEntityId,
          variantId: params.variantId,
          shotId: params.shotId,
          targetFileNameHint: params.targetFileNameHint ?? matchedAction?.targetFileName,
          prompt,
          excludeReferencePaths: resolvedRefs,
          createdAt: Date.now(),
        };
        const fallbackMsg =
          res.message ||
          '已切至浏览器 flow.google.com 填入生图词；页面出图后可点「⚡ 吸取 Flow 新图」一键纯净拉回。';
        geminiBridgeHub.updateConnectorJob(job.id, {
          status: 'completed',
          progressText: fallbackMsg,
        });
        return {
          openedOnly: true,
          message: fallbackMsg,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        geminiBridgeHub.updateConnectorJob(job.id, {
          status: 'failed',
          progressText: msg,
          errorMessage: msg,
        });
        await releaseCoachActionRunningState(project.id, episodeId, params.actionId);
        throw err;
      }
    });

  if (params.async === true) {
    void executeWorker().catch(() => undefined);
    return {
      job,
      message: '已派发至后台 Google Flow (flow.google.com) 生成候选图，无需等待可继续操作工作台。',
    };
  }

  const outcome = await executeWorker();
  return {
    job: geminiBridgeHub.listConnectorJobs(project.id).find((j) => j.id === job.id) ?? job,
    ...outcome,
  };
}

export async function saveAndMountVideoCandidates(params: {
  projectId: string;
  episodeId: string;
  shotId: string;
  videos: GeneratedBinaryPayload[];
  source?: VideoCandidate['source'];
}): Promise<{ savedPaths: string[]; storyboard: Storyboard }> {
  const project = await projectStore.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    params.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  await ensureIndustrialDirectories(project.id);
  if (!project.episodes.some(episode => episode.id === episodeId)) throw new Error('Episode not found: ' + episodeId);
  const projectDir = projectStore.getProjectDir(project.id);
  const storyboard = await projectStore.getStoryboard(project.id, episodeId);
  const shot =
    storyboard.shots.find((s) => s.id === params.shotId);
  if (!shot) {
    throw new Error(`Shot ${params.shotId} not found`);
  }

  const batchTag = randomUUID();
  const candidates: VideoCandidate[] = [];
  const savedPaths: string[] = [];
  const nowIso = new Date().toISOString();

  for (let idx = 0; idx < params.videos.length; idx += 1) {
    const vid = params.videos[idx]!;
    const ext = getExtForVideoMime(vid.mimeType, vid.fileName);
    const safeFileName = `RAW_${projectStore.sanitizeSlug(shot.id, 'shot')}_${batchTag}_t${idx + 1}${ext}`;
    const relPath = path.posix.join(STUDIO_DIRS.videos, safeFileName);
    const absPath = resolveInsideProjectDir(projectDir, relPath);

    const rawBase64 = vid.dataBase64.replace(/^data:video\/[a-zA-Z0-9+.-]+;base64,/, '');
    await projectStore.ensureDirSafe(path.dirname(absPath));
    await fs.writeFile(absPath, Buffer.from(rawBase64, 'base64'));

    const mediaInfo = await probeMediaInfo(absPath);
    const candId = `vid_flow_${batchTag}_${idx + 1}`;
    const candidate: VideoCandidate = {
      id: candId,
      path: relPath,
      source: params.source ?? 'flow',
      durationSec: mediaInfo.durationSec || vid.durationSec || shot.durationSec || 4,
      createdAt: nowIso,
      width: mediaInfo.width,
      height: mediaInfo.height,
      hasEmbeddedAudio: mediaInfo.hasAudio,
      notes: `Flow Take #${idx + 1}`,
    };
    candidates.push(candidate);
    savedPaths.push(relPath);
  }

  const attached = await projectStore.updateStoryboard(project.id, episodeId, board => {
    if (projectStore.getProjectDir(project.id) !== projectDir) return false;
    const target = board.shots.find(item => item.id === params.shotId);
    if (!target || !candidates.length) return false;
    target.videoCandidates.push(...candidates);
    target.activeVideoId ??= candidates[0].id;
    if (target.status !== 'approved') target.status = 'video_ready';
    return true;
  });
  if (!attached) {
    throw new Error('原镜头已移除或剧集库已切换，回传视频保留在原剧集的素材目录。');
  }

  geminiBridgeHub.broadcastServerWs({
    type: 'storyboard:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'media:ingested',
    projectId: project.id,
    episodeId,
    shotId: shot.id,
    relativePath: savedPaths[0],
    message: `已回传 ${savedPaths.length} 条 Flow 动态视频至镜头 ${shot.id}`,
  });

  return { savedPaths, storyboard: await projectStore.getStoryboard(project.id, episodeId) };
}

export async function dispatchFlowVideoGeneration(params: {
  projectId: string;
  episodeId?: string;
  shotId: string;
  prompt?: string;
  async?: boolean;
}): Promise<{
  job: ExternalConnectorJob;
  savedPaths?: string[];
  openedOnly?: boolean;
  message: string;
}> {
  const project = await projectStore.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    params.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  if (!project.episodes.some(episode => episode.id === episodeId)) throw new Error('Episode not found: ' + episodeId);
  const projectDir = projectStore.getProjectDir(project.id);
  const storyboard = await projectStore.getStoryboard(project.id, episodeId);
  const shot = storyboard.shots.find((s) => s.id === params.shotId);
  if (!shot) {
    throw new Error(`Shot ${params.shotId} not found`);
  }

  const rawPrompt = (params.prompt?.trim() || shot.veoPrompt).trim();
  if (!rawPrompt) {
    throw new Error('当前镜头缺少 Veo 运镜提示词');
  }
  const prompt = alignPromptAspectRatio(rawPrompt, project.aspectRatio);

  // Collect selected Frame A & Frame B keyframes as attachments for Flow Frames-to-Video
  const frameRefs: string[] = [];
  const activeA =
    shot.keyframeACandidates.find((c) => c.id === shot.activeKeyframeAId) ??
    shot.keyframeACandidates[0];
  if (activeA?.path) frameRefs.push(activeA.path);
  if (shot.interpolationMode === 'start_end') {
    const activeB =
      shot.keyframeBCandidates.find((c) => c.id === shot.activeKeyframeBId) ??
      shot.keyframeBCandidates[0];
    if (activeB?.path) frameRefs.push(activeB.path);
  }
  const attachments = await readAttachmentsFromRelativePaths(projectDir, frameRefs);

  const job = geminiBridgeHub.createConnectorJob({
    connector: 'flow',
    kind: 'flow_video',
    projectId: project.id,
    episodeId,
    shotId: shot.id,
    title: `Flow 动态实拍 · 镜 #${String(shot.index).padStart(2, '0')}`,
    progressText: '正在送往 flow.google.com 挂载首尾帧并渲染视频…',
  });

  const dispatchRoot = projectStore.getProjectsRoot();
  const executeWorker = async (): Promise<{
    savedPaths?: string[];
    openedOnly?: boolean;
    message: string;
  }> => {
    let deliveryId: string | undefined;
    try {
      const res = await geminiBridgeHub.sendFlowGenerateVideo({
        projectId: project.id,
        episodeId,
        shotId: shot.id,
        prompt,
        aspectRatio: project.aspectRatio,
        attachments,
        jobId: job.id,
      });

      if (res.videosBase64.length > 0) {
        deliveryId = res.requestId;
        if (projectStore.getProjectsRoot() !== dispatchRoot) throw new Error('剧集库已切换，请从原库重新吸取 Flow 视频。');
        const saved = await saveAndMountVideoCandidates({
          projectId: project.id,
          episodeId,
          shotId: shot.id,
          videos: res.videosBase64,
          source: 'flow',
        });
        if (!saved.savedPaths.length) throw new Error('收到的文件无法保存为视频候选，请在 Flow 页面核对素材。');
        geminiBridgeHub.recordFlowVideoReceipt(deliveryId, 'saved');
        const msg = `已从 Flow 回传 ${saved.savedPaths.length} 条动态视频至镜头 #${shot.index}！`;
        geminiBridgeHub.updateConnectorJob(job.id, {
          status: 'completed',
          candidatePaths: saved.savedPaths,
          progressText: msg,
        });
        return { savedPaths: saved.savedPaths, message: msg };
      }

      const msg =
        res.message || '请在原镜头使用「吸取当前页视频」接收剩余素材。';
      geminiBridgeHub.updateConnectorJob(job.id, {
        status: 'completed',
        progressText: msg,
      });
      return { openedOnly: true, message: msg };
    } catch (err) {
      if (deliveryId) geminiBridgeHub.recordFlowVideoReceipt(deliveryId, 'failed');
      const msg = err instanceof Error ? err.message : String(err);
      geminiBridgeHub.updateConnectorJob(job.id, {
        status: 'failed',
        progressText: msg,
        errorMessage: msg,
      });
      throw err;
    }
  };

  if (params.async === true) {
    void executeWorker().catch(() => undefined);
    return {
      job,
      message: `已派发镜头 #${shot.index} 至后台 Google Flow 渲染，完成后自动入槽。`,
    };
  }

  const outcome = await executeWorker();
  return {
    job: geminiBridgeHub.listConnectorJobs(project.id).find((j) => j.id === job.id) ?? job,
    ...outcome,
  };
}

export async function saveAndMountBgmCandidates(params: {
  projectId: string;
  episodeId: string;
  tracks: GeneratedBinaryPayload[];
  prompt?: string;
  source?: BgmCandidate['source'];
}): Promise<{ savedCandidates: BgmCandidate[]; storyboard: Storyboard }> {
  const project = await projectStore.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    params.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  await ensureIndustrialDirectories(project.id);
  const projectDir = projectStore.getProjectDir(project.id);
  const storyboard = await projectStore.getStoryboard(project.id, episodeId);

  const batchTag = Date.now().toString(36);
  const savedCandidates: BgmCandidate[] = [];
  const nowIso = new Date().toISOString();

  for (let idx = 0; idx < params.tracks.length; idx += 1) {
    const trk = params.tracks[idx]!;
    const ext = getExtForAudioMime(trk.mimeType, trk.fileName);
    const safeFileName = `BGM_${episodeId}_${batchTag}_${idx + 1}${ext}`;
    const relPath = path.posix.join(STUDIO_DIRS.audio, safeFileName);
    const absPath = resolveInsideProjectDir(projectDir, relPath);

    const rawBase64 = trk.dataBase64.replace(/^data:audio\/[a-zA-Z0-9+.-]+;base64,/, '');
    await projectStore.ensureDirSafe(path.dirname(absPath));
    await fs.writeFile(absPath, Buffer.from(rawBase64, 'base64'));

    const mediaInfo = await probeMediaInfo(absPath);
    const cand: BgmCandidate = {
      id: `bgm_${batchTag}_${idx + 1}`,
      title: trk.title || `Flow Music 候选配乐 #${(storyboard.bgmCandidates?.length ?? 0) + idx + 1}`,
      path: relPath,
      source: params.source ?? 'flow_music',
      prompt: params.prompt,
      durationSec: mediaInfo.durationSec || trk.durationSec || 45,
      createdAt: nowIso,
    };
    savedCandidates.push(cand);
  }

  const existing = storyboard.bgmCandidates ?? [];
  storyboard.bgmCandidates = [...savedCandidates, ...existing];
  storyboard.bgmSettings = {
    volumeDb: storyboard.bgmSettings?.volumeDb ?? -8,
    duckUnderDialogue: storyboard.bgmSettings?.duckUnderDialogue ?? true,
    muteWindows: storyboard.bgmSettings?.muteWindows,
    activeBgmId: storyboard.bgmSettings?.activeBgmId ?? savedCandidates[0]?.id,
  };

  await projectStore.saveStoryboard(project.id, episodeId, storyboard);
  geminiBridgeHub.broadcastServerWs({
    type: 'bgm:updated',
    projectId: project.id,
    episodeId,
    message: `已回传 ${savedCandidates.length} 条候选配乐至试听选曲栏`,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'storyboard:updated',
    projectId: project.id,
    episodeId,
  });

  return { savedCandidates, storyboard };
}

export async function dispatchFlowMusicGeneration(params: {
  projectId: string;
  episodeId?: string;
  prompt: string;
  lyrics?: string;
  durationSec?: number;
  async?: boolean;
}): Promise<{
  job: ExternalConnectorJob;
  savedCandidates?: BgmCandidate[];
  openedOnly?: boolean;
  message: string;
}> {
  const project = await projectStore.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    params.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const prompt = params.prompt.trim();
  if (!prompt) {
    throw new Error('请输入配乐与声景情绪描述');
  }

  const job = geminiBridgeHub.createConnectorJob({
    connector: 'flow_music',
    kind: 'flow_music_generate',
    projectId: project.id,
    episodeId,
    targetRole: 'episode_bgm',
    title: 'Flow Music 候选配乐生成',
    progressText: '正在送往 www.flowmusic.app 合成配乐音轨…',
  });

  const executeWorker = async (): Promise<{
    savedCandidates?: BgmCandidate[];
    openedOnly?: boolean;
    message: string;
  }> => {
    try {
      const res = await geminiBridgeHub.sendFlowMusicGenerate({
        projectId: project.id,
        episodeId,
        prompt,
        lyrics: params.lyrics,
        durationSec: params.durationSec ?? 45,
        jobId: job.id,
      });

      if (res.tracksBase64.length > 0) {
        const saved = await saveAndMountBgmCandidates({
          projectId: project.id,
          episodeId,
          tracks: res.tracksBase64,
          prompt,
          source: 'flow_music',
        });
        const msg = `已从 Flow Music 回传 ${saved.savedCandidates.length} 条候选配乐，可直接试听入轨！`;
        geminiBridgeHub.updateConnectorJob(job.id, {
          status: 'completed',
          candidatePaths: saved.savedCandidates.map((c) => c.path),
          progressText: msg,
        });
        return { savedCandidates: saved.savedCandidates, message: msg };
      }

      const msg =
        res.message ||
        '已在 www.flowmusic.app 注入配乐需求；音轨生成后会自动回传或可点击「吸取页面音轨」拉回。';
      geminiBridgeHub.updateConnectorJob(job.id, {
        status: 'completed',
        progressText: msg,
      });
      return { openedOnly: true, message: msg };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      geminiBridgeHub.updateConnectorJob(job.id, {
        status: 'failed',
        progressText: msg,
        errorMessage: msg,
      });
      throw err;
    }
  };

  if (params.async === true) {
    void executeWorker().catch(() => undefined);
    return {
      job,
      message: '已派发配乐需求至后台 Flow Music (flowmusic.app)，合成完将自动回传试听栏。',
    };
  }

  const outcome = await executeWorker();
  return {
    job: geminiBridgeHub.listConnectorJobs(project.id).find((j) => j.id === job.id) ?? job,
    ...outcome,
  };
}

export async function updateEpisodeBgmSettings(
  projectId: string,
  episodeIdRaw: string | undefined,
  patch: Partial<EpisodeBgmSettings>,
): Promise<Storyboard> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    episodeIdRaw || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const storyboard = await projectStore.getStoryboard(project.id, episodeId);
  const prev = storyboard.bgmSettings ?? {
    activeBgmId: storyboard.bgmCandidates?.[0]?.id,
    volumeDb: -8,
    duckUnderDialogue: true,
  };
  storyboard.bgmSettings = {
    activeBgmId: patch.activeBgmId !== undefined ? patch.activeBgmId || undefined : prev.activeBgmId,
    volumeDb:
      typeof patch.volumeDb === 'number' && Number.isFinite(patch.volumeDb)
        ? Math.max(-36, Math.min(6, patch.volumeDb))
        : prev.volumeDb,
    duckUnderDialogue:
      typeof patch.duckUnderDialogue === 'boolean'
        ? patch.duckUnderDialogue
        : prev.duckUnderDialogue,
    muteWindows: patch.muteWindows !== undefined ? patch.muteWindows : prev.muteWindows,
  };

  await projectStore.saveStoryboard(project.id, episodeId, storyboard);
  geminiBridgeHub.broadcastServerWs({
    type: 'bgm:updated',
    projectId: project.id,
    episodeId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'storyboard:updated',
    projectId: project.id,
    episodeId,
  });
  return storyboard;
}

export async function pullFromConnectorPageAndIngest(params: {
  projectId: string;
  episodeId?: string;
  connector: ExternalConnectorId;
  targetRole?: CoachTargetRole;
  targetEntityId?: string;
  variantId?: string;
  shotId?: string;
  stepNumber?: number;
  actionId?: string;
}): Promise<{
  connector: ExternalConnectorId;
  pulledImagesCount: number;
  pulledVideosCount: number;
  pulledTracksCount: number;
  pulledMarkdownLength: number;
  savedPaths: string[];
  message: string;
}> {
  const project = await projectStore.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    params.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );

  const pulled = await geminiBridgeHub.pullConnectorPageAssets({
    connector: params.connector,
  });

  const savedPaths: string[] = [];
  let savedImagesCount = 0;
  let skippedImagesCount = 0;

  if (pulled.imagesBase64.length > 0) {
    const role: CoachTargetRole = params.targetRole ?? 'shot_keyframe_a';
    const sourceMap: Record<ExternalConnectorId, MediaCandidate['source']> = {
      flow: 'flow',
      gemini: 'gemini',
      colab: 'colab',
      flow_music: 'upload',
    };
    const res = await saveAndMountImageCandidates({
      projectId: project.id,
      episodeId,
      role,
      targetEntityId: params.targetEntityId,
      variantId: params.variantId,
      shotId: params.shotId,
      stepNumber: params.stepNumber,
      actionId: params.actionId,
      source: sourceMap[params.connector],
      images: pulled.imagesBase64,
      allowEmptyAfterFilter: true,
    });
    savedPaths.push(...res.savedPaths);
    savedImagesCount = res.savedPaths.length;
    skippedImagesCount = res.skippedDuplicateCount ?? 0;
  }

  if (pulled.videosBase64.length > 0) {
    const storyboard = await projectStore.getStoryboard(project.id, episodeId);
    const fallbackShotId = params.shotId || storyboard.shots[0]?.id || 'shot_01';
    const vidRes = await saveAndMountVideoCandidates({
      projectId: project.id,
      episodeId,
      shotId: fallbackShotId,
      videos: pulled.videosBase64,
      source: params.connector === 'colab' ? 'colab' : 'flow',
    });
    savedPaths.push(...vidRes.savedPaths);
  }

  if (pulled.tracksBase64.length > 0) {
    const bgmRes = await saveAndMountBgmCandidates({
      projectId: project.id,
      episodeId,
      tracks: pulled.tracksBase64,
      source: params.connector === 'colab' ? 'colab' : 'flow_music',
    });
    savedPaths.push(...bgmRes.savedCandidates.map((c) => c.path));
  }

  const mdText = pulled.markdown?.trim() ?? '';
  if (mdText.length > 0 && params.connector === 'gemini') {
    const coach = await getCoachSession(project.id, episodeId);
    if (coach) {
      await importManualStepReply(project.id, {
        episodeId,
        stepNumber: params.stepNumber ?? coach.activeStepNumber,
        rawMarkdown: mdText,
      });
    }
  }

  const parts: string[] = [];
  if (savedImagesCount > 0) parts.push(`${savedImagesCount} 张新图像`);
  if (pulled.videosBase64.length > 0) parts.push(`${pulled.videosBase64.length} 条视频`);
  if (pulled.tracksBase64.length > 0) parts.push(`${pulled.tracksBase64.length} 条配乐`);
  if (mdText.length > 0 && params.connector === 'gemini') parts.push('最新文本讲义');

  const skipHint =
    skippedImagesCount > 0 ? `（已自动过滤 ${skippedImagesCount} 张参考母版或已归档旧图）` : '';

  const message =
    parts.length > 0
      ? `已成功从页面吸取 ${parts.join('、')} 并归入当前工程${skipHint}！`
      : skippedImagesCount > 0
        ? `Flow 图库当前顶部 ${skippedImagesCount} 张图均已归档或为参考母版图，未发现新的未入库成图（已自动防污染跳过）。`
        : pulled.message || '当前页面暂未检测到新的生成图片、视频或音频，请确认页面渲染已完成。';

  return {
    connector: params.connector,
    pulledImagesCount: savedImagesCount,
    pulledVideosCount: pulled.videosBase64.length,
    pulledTracksCount: pulled.tracksBase64.length,
    pulledMarkdownLength: mdText.length,
    savedPaths,
    message,
  };
}

export function attachPassiveConnectorAutoIngest(): void {
  geminiBridgeHub.setPassiveMediaIngestHandler(async (event) => {
    const recentJobs = geminiBridgeHub.listConnectorJobs();
    const recentMatchingJob = recentJobs.find((j) => j.connector === event.connector) ?? recentJobs[0];
    const projects = await projectStore.listProjects();
    const targetProject =
      (recentMatchingJob
        ? projects.find((p) => p.id === recentMatchingJob.projectId)
        : undefined) ?? projects[0];
    if (!targetProject) return;
    const episodeId = recentMatchingJob?.episodeId || targetProject.defaultEpisodeId || 'ep01';

    if (event.tracksBase64.length > 0) {
      await saveAndMountBgmCandidates({
        projectId: targetProject.id,
        episodeId,
        tracks: event.tracksBase64,
        source: event.connector === 'colab' ? 'colab' : 'flow_music',
      });
    }
    // Flow's shared gallery can contain other productions. Explicit video jobs
    // and manual pulls carry the original shot; an unsolicited gallery event does not.
    if (event.videosBase64.length > 0 && event.connector !== 'flow') {
      const sb = await projectStore.getStoryboard(targetProject.id, episodeId);
      const targetShot =
        (recentMatchingJob?.shotId
          ? sb.shots.find((s) => s.id === recentMatchingJob.shotId)
          : undefined) ??
        sb.shots.find((s) => !s.activeVideoId) ??
        sb.shots[0];
      if (targetShot) {
        await saveAndMountVideoCandidates({
          projectId: targetProject.id,
          episodeId,
          shotId: targetShot.id,
          videos: event.videosBase64,
          source: event.connector === 'colab' ? 'colab' : 'flow',
        });
      }
    }
    if (event.imagesBase64.length > 0) {
      // NEVER blindly dump unsolicited Google Flow gallery images into arbitrary future shots!
      // Only route passive Flow images when a recent manual-submit Flow image target (< 5 min) explicitly requested them.
      if (event.connector === 'flow') {
        const pending = lastPendingManualFlowTarget;
        if (!pending || Date.now() - pending.createdAt > 5 * 60_000) {
          return;
        }
        const saved = await saveAndMountImageCandidates({
          projectId: pending.projectId,
          episodeId: pending.episodeId,
          role: pending.targetRole,
          targetEntityId: pending.targetEntityId,
          variantId: pending.variantId,
          shotId: pending.shotId,
          stepNumber: pending.stepNumber,
          actionId: pending.actionId,
          targetFileNameHint: pending.targetFileNameHint,
          prompt: pending.prompt,
          source: 'flow',
          images: event.imagesBase64,
          autoActivateFirst: false,
          excludeReferencePaths: pending.excludeReferencePaths,
          allowEmptyAfterFilter: true,
        });
        if (saved.savedPaths.length > 0) {
          lastPendingManualFlowTarget = null;
        }
        return;
      }

      const sb = await projectStore.getStoryboard(targetProject.id, episodeId);
      const targetShot =
        sb.shots.find((s) => s.keyframeACandidates.length === 0) ?? sb.shots[0];
      if (targetShot) {
        await saveAndMountImageCandidates({
          projectId: targetProject.id,
          episodeId,
          role: 'shot_keyframe_a',
          targetEntityId: targetShot.id,
          shotId: targetShot.id,
          source: event.connector === 'colab' ? 'colab' : 'flow',
          images: event.imagesBase64,
          autoActivateFirst: false,
          allowEmptyAfterFilter: true,
        });
      }
    }
  });
}
