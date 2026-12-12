/**
 * StageCut v3 — "Previous Shot Video Last Frame -> Next Shot Frame A" relay.
 *
 * Extracts the exact outgoing frame from the preceding shot's active video (matching the
 * V1 timeline's cut point via `getEffectiveShotFrames`, or the video's physical end), writes
 * an even-pixel ASPECT_SPECS PNG into `04_同构首尾关键帧/`, and appends it directly into the
 * target shot's `keyframeACandidates` via atomic `updateStoryboard` — explicitly bypassing
 * cross-project perceptual dedupe (`filterDuplicateOrReferenceImages`) so a relayed tail
 * frame that closely resembles the previous shot's Keyframe B is never falsely rejected.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ASPECT_SPECS, STUDIO_DIRS } from '../../shared/presets';
import type { MediaCandidate, ShotItem, Storyboard } from '../../shared/types';
import { EXPORT_FPS, getEffectiveShotFrames } from '../exporters/exportHelpers';
import { probeMediaInfo } from './audioService';
import * as geminiBridgeHub from './geminiBridgeHub';
import * as projectStore from './projectStore';

export type FrameRelayMode = 'cut_point' | 'physical_end';

export interface ExtractFrameInput {
  videoAbsPath: string;
  outDirAbs: string;
  outFileName: string;
  extractAtSec: number;
  mode: FrameRelayMode;
  width: number;
  height: number;
}

export interface RelayPreviousShotLastFrameParams {
  projectId: string;
  episodeId?: string;
  shotId: string;
  mode?: FrameRelayMode;
  sourceShotId?: string;
  /** Optional injection hook for deterministic unit tests without spawning FFmpeg. */
  extractFrameFn?: (input: ExtractFrameInput) => Promise<void>;
  /** Optional probe override for deterministic unit tests. */
  probeDurationFn?: (absPath: string) => Promise<number>;
}

export interface RelayPreviousShotLastFrameResult {
  ok: true;
  sourceShotId: string;
  extractAtSec: number;
  mode: FrameRelayMode;
  candidate: MediaCandidate;
  storyboard: Storyboard;
}

/**
 * Pure timestamp calculation aligned with `exportHelpers.ts:getEffectiveShotFrames`:
 * - `cut_point` (default): `effectiveEnd = min(probedDur, trimIn + effectiveDuration)`
 * - `physical_end`: `probedDur` (falling back to `effectiveEnd` if probe returned 0)
 * Anchors 1 frame (1/24s) inside the end boundary and clamps to `>= 0`.
 */
export function computeRelayExtractTimestampSec(
  shot: ShotItem,
  probedDurationSec: number,
  mode: FrameRelayMode = 'cut_point',
): number {
  const timing = getEffectiveShotFrames(shot);
  const timelineEnd = timing.trimInSec + timing.durationSec;
  const hasProbed = Number.isFinite(probedDurationSec) && probedDurationSec > 0;
  const effectiveEnd = hasProbed ? Math.min(probedDurationSec, timelineEnd) : timelineEnd;
  const targetEnd = mode === 'physical_end' && hasProbed ? probedDurationSec : effectiveEnd;
  const frameEpsilon = 1 / EXPORT_FPS;
  return Math.max(0, Number((targetEnd - frameEpsilon).toFixed(3)));
}

function runFfmpegExtractInCwd(
  args: readonly string[],
  cwd: string,
  timeoutMs = 20_000,
): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((resolve) => {
    let settled = false;
    let stderr = '';
    const child = spawn('ffmpeg', [...args], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        resolve({ ok: false, stderr: `${stderr}\nFFmpeg frame extract timed out` });
      }
    }, timeoutMs);
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, stderr: err.message });
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: code === 0, stderr: stderr.trim() });
      }
    });
  });
}

async function fileNonEmpty(absPath: string): Promise<boolean> {
  try {
    const st = await fs.stat(absPath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

/**
 * Windows-safe 2-attempt FFmpeg extractor:
 * Always spawns with `{ cwd: outDirAbs }` and pure ASCII relative output filename so CJK
 * project paths and Windows drive colons never break FFmpeg filters.
 * Falls back to `-sseof -0.5 ... -update 1` when VFR / PTS overhang yields an empty frame.
 */
export async function extractFrameWithFfmpeg(input: ExtractFrameInput): Promise<void> {
  await projectStore.ensureDirSafe(input.outDirAbs);
  const outAbs = path.join(input.outDirAbs, input.outFileName);
  const relIn = path.relative(input.outDirAbs, input.videoAbsPath);
  const videoArg = relIn && !path.isAbsolute(relIn) ? relIn.replace(/\\/g, '/') : input.videoAbsPath;
  const vf = [
    `scale=${input.width}:${input.height}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
    `pad=${input.width}:${input.height}:(ow-iw)/2:(oh-ih)/2:color=0x080c14`,
    'setsar=1',
  ].join(',');

  const primaryArgs =
    input.mode === 'physical_end'
      ? [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-sseof',
          '-0.05',
          '-i',
          videoArg,
          '-vf',
          vf,
          '-frames:v',
          '1',
          input.outFileName,
        ]
      : [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          input.extractAtSec.toFixed(3),
          '-i',
          videoArg,
          '-vf',
          vf,
          '-frames:v',
          '1',
          input.outFileName,
        ];

  const first = await runFfmpegExtractInCwd(primaryArgs, input.outDirAbs);
  if (first.ok && (await fileNonEmpty(outAbs))) {
    return;
  }

  // Fallback for VFR / PTS overhang containers: decode last 0.5s and overwrite to the true final frame
  const fallbackArgs = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-sseof',
    '-0.5',
    '-i',
    videoArg,
    '-vf',
    vf,
    '-update',
    '1',
    input.outFileName,
  ];
  const second = await runFfmpegExtractInCwd(fallbackArgs, input.outDirAbs);
  if (second.ok && (await fileNonEmpty(outAbs))) {
    return;
  }

  throw new Error(
    `FFmpeg 提取上镜尾帧失败: ${second.stderr || first.stderr || '未生成有效 PNG 帧'}`,
  );
}

function resolveProjectMediaAbs(projectDir: string, relPosix: string): string {
  const cleaned = relPosix.replace(/\\/g, '/').replace(/^\/+/, '');
  const baseResolved = path.resolve(projectDir);
  const absResolved = path.resolve(baseResolved, ...cleaned.split('/'));
  if (absResolved !== baseResolved && !absResolved.startsWith(`${baseResolved}${path.sep}`)) {
    throw new Error(`Security violation: media path escapes project directory (${relPosix})`);
  }
  return absResolved;
}

export async function relayPreviousShotLastFrame(
  params: RelayPreviousShotLastFrameParams,
): Promise<RelayPreviousShotLastFrameResult> {
  const project = await projectStore.getProject(params.projectId);
  if (!project) {
    throw new Error(`Project not found: ${params.projectId}`);
  }
  const episodeId = projectStore.sanitizeSlug(
    params.episodeId || project.defaultEpisodeId || 'ep01',
    'ep01',
  );
  const mode: FrameRelayMode = params.mode === 'physical_end' ? 'physical_end' : 'cut_point';
  const storyboard = await projectStore.getStoryboard(project.id, episodeId);
  const orderedShots = [...storyboard.shots].sort((a, b) => a.index - b.index);
  const targetIdx = orderedShots.findIndex((s) => s.id === params.shotId);
  if (targetIdx < 0) {
    throw new Error(`Shot not found: ${params.shotId}`);
  }

  const prevShot = params.sourceShotId
    ? orderedShots.find((s) => s.id === params.sourceShotId)
    : targetIdx > 0
      ? orderedShots[targetIdx - 1]
      : undefined;
  if (!prevShot) {
    throw new Error('当前已是首镜或未找到上一镜，无法提取上一镜视频尾帧。');
  }

  const activeVideo =
    prevShot.videoCandidates.find((v) => v.id === prevShot.activeVideoId) ??
    prevShot.videoCandidates[0];
  if (!activeVideo?.path) {
    throw new Error(`上一镜（#${prevShot.index}）尚未生成可用视频，请先完成上一镜渲染。`);
  }

  const projectDir = projectStore.getProjectDir(project.id);
  const videoAbsPath = resolveProjectMediaAbs(projectDir, activeVideo.path);
  if (!(await fileNonEmpty(videoAbsPath))) {
    throw new Error(`上一镜视频文件不存在或为空：${activeVideo.path}`);
  }

  const probedDuration = params.probeDurationFn
    ? await params.probeDurationFn(videoAbsPath)
    : (await probeMediaInfo(videoAbsPath)).durationSec || activeVideo.durationSec || prevShot.durationSec;

  const extractAtSec = computeRelayExtractTimestampSec(prevShot, probedDuration, mode);
  const spec = ASPECT_SPECS[project.aspectRatio] ?? ASPECT_SPECS['16:9'];
  const keyframesDirAbs = path.join(projectDir, STUDIO_DIRS.keyframes);
  const tag = Date.now().toString(36);
  const safeEp = projectStore.sanitizeSlug(episodeId, 'ep01');
  const safeTarget = projectStore.sanitizeSlug(params.shotId, 'shot');
  const safePrev = projectStore.sanitizeSlug(prevShot.id, 'prev');
  const outFileName = `RELAY_${safeEp}_${safeTarget}_from_${safePrev}_${tag}.png`;
  const relPosix = path.posix.join(STUDIO_DIRS.keyframes, outFileName);

  const extractor = params.extractFrameFn ?? extractFrameWithFfmpeg;
  await extractor({
    videoAbsPath,
    outDirAbs: keyframesDirAbs,
    outFileName,
    extractAtSec,
    mode,
    width: spec.width,
    height: spec.height,
  });

  const candidate: MediaCandidate = {
    id: `cand_relay_${tag}`,
    path: relPosix,
    source: 'flow',
    createdAt: new Date().toISOString(),
    width: spec.width,
    height: spec.height,
    notes: `承接上镜 #${String(prevShot.index).padStart(2, '0')} 视频尾帧 (${extractAtSec.toFixed(2)}s)`,
  };

  // Direct atomic write to storyboard — explicitly bypasses cross-project perceptual dedupe!
  const updated = await projectStore.updateStoryboard(project.id, episodeId, (latest) => {
    const shot = latest.shots.find((s) => s.id === params.shotId);
    if (!shot) return false;
    shot.keyframeACandidates.push(candidate);
    shot.activeKeyframeAId = candidate.id;
    if (!shot.status || shot.status === 'planned' || shot.status === 'blockout_ready') {
      shot.status = 'keyframe_ready';
    }
    return true;
  });

  if (!updated) {
    await fs.rm(path.join(keyframesDirAbs, outFileName), { force: true }).catch(() => undefined);
    throw new Error(`Target shot ${params.shotId} no longer exists in storyboard.`);
  }

  const latestStoryboard = await projectStore.getStoryboard(project.id, episodeId);
  geminiBridgeHub.broadcastServerWs({
    type: 'storyboard:updated',
    projectId: project.id,
    episodeId,
    shotId: params.shotId,
  });
  geminiBridgeHub.broadcastServerWs({
    type: 'media:ingested',
    projectId: project.id,
    episodeId,
    shotId: params.shotId,
    relativePath: relPosix,
    message: `已提取镜 #${prevShot.index} 视频尾帧作为镜 #${orderedShots[targetIdx]!.index} 首帧 A`,
  });

  return {
    ok: true,
    sourceShotId: prevShot.id,
    extractAtSec,
    mode,
    candidate,
    storyboard: latestStoryboard,
  };
}
