import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { STUDIO_DIRS } from '../../shared/presets';
import {
  ASPECT_SPECS,
  type AspectSpec,
  type ExportResult,
  type ProjectMeta,
  type SeriesBible,
  type ShotItem,
  type Storyboard,
} from '../../shared/types';
import {
  getEpisodeExportHistoryPath,
  getEpisodeSlatesDir,
  getProjectDir,
  sanitizeSlug,
} from '../services/projectStore';

export const EXPORT_FPS = 24 as const;
export const FCPXML_FRAME_NUM = 100 as const;
export const FCPXML_TIMEBASE_DEN = 2400 as const;

export interface ResolvedShotTimelineItem {
  shot: ShotItem;
  shotIndex: number;
  startFrames: number;
  durationFrames: number;
  trimInFrames: number;
  startSec: number;
  durationSec: number;
  trimInSec: number;
  visualKind: 'video' | 'image';
  visualAbsPath: string;
  visualHasEmbeddedAudio: boolean;
  /** Physical media duration in seconds when `visualKind === 'video'` (from ffprobe or candidate metadata). */
  visualSourceDurationSec?: number;
  dialogueAbsPath?: string;
  /** Resolved dialogue speech duration in seconds (from `shot.audioTracks.dialogueDurationSec` or ffprobe). */
  dialogueDurationSec?: number;
  ambienceAbsPath?: string;
  dialogueText: string;
  speakerName?: string;
}

const execFileAsync = promisify(execFile);

export async function probeMediaDurationSec(absPath: string): Promise<number | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        absPath,
      ],
      { windowsHide: true, timeout: 5000 },
    );
    const parsed = Number.parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export interface ResolvedEpisodeBgm {
  absPath: string;
  title: string;
  volumeDb: number;
  linearGain: number;
  duckUnderDialogue: boolean;
  muteWindows: Array<{ startSec: number; endSec: number; label?: string }>;
}

export function computeUnmutedBgmIntervals(
  totalDurationSec: number,
  muteWindows: ReadonlyArray<{ startSec: number; endSec: number }>,
): Array<{ startSec: number; durationSec: number }> {
  if (totalDurationSec <= 0.05) return [];
  const sorted = muteWindows
    .map((w) => ({
      startSec: Math.max(0, Math.min(totalDurationSec, w.startSec)),
      endSec: Math.max(0, Math.min(totalDurationSec, w.endSec)),
    }))
    .filter((w) => w.endSec - w.startSec >= 0.05)
    .sort((a, b) => a.startSec - b.startSec);

  if (sorted.length === 0) {
    return [{ startSec: 0, durationSec: totalDurationSec }];
  }

  const merged: Array<{ startSec: number; endSec: number }> = [];
  for (const w of sorted) {
    const prev = merged[merged.length - 1];
    if (prev && w.startSec <= prev.endSec + 0.02) {
      prev.endSec = Math.max(prev.endSec, w.endSec);
    } else {
      merged.push({ ...w });
    }
  }

  const playable: Array<{ startSec: number; durationSec: number }> = [];
  let cursor = 0;
  for (const mw of merged) {
    if (mw.startSec - cursor >= 0.08) {
      playable.push({
        startSec: Number(cursor.toFixed(3)),
        durationSec: Number((mw.startSec - cursor).toFixed(3)),
      });
    }
    cursor = Math.max(cursor, mw.endSec);
  }
  if (totalDurationSec - cursor >= 0.08) {
    playable.push({
      startSec: Number(cursor.toFixed(3)),
      durationSec: Number((totalDurationSec - cursor).toFixed(3)),
    });
  }
  return playable;
}

export async function fileExistsNonEmpty(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

export async function resolveProjectRelativeFile(
  projectId: string,
  relOrAbs?: string,
): Promise<string | undefined> {
  if (!relOrAbs || !relOrAbs.trim()) return undefined;
  const trimmed = relOrAbs.trim();
  const projectDir = getProjectDir(projectId);
  const safeId = sanitizeSlug(projectId);

  let candidateAbs: string;
  const mediaPrefix = `/media/${safeId}/`;
  const encodedPrefix = `/media/${encodeURIComponent(safeId)}/`;
  if (trimmed.startsWith(mediaPrefix) || trimmed.startsWith(encodedPrefix) || trimmed.startsWith('/media/')) {
    const rawAfterMedia = trimmed.startsWith(mediaPrefix)
      ? trimmed.slice(mediaPrefix.length)
      : trimmed.startsWith(encodedPrefix)
        ? trimmed.slice(encodedPrefix.length)
        : (() => {
            const after = trimmed.slice('/media/'.length);
            const idx = after.indexOf('/');
            return idx >= 0 ? after.slice(idx + 1) : '';
          })();
    let decodedSub = rawAfterMedia;
    try {
      decodedSub = rawAfterMedia
        .split('/')
        .map((seg) => decodeURIComponent(seg))
        .join('/');
    } catch {
      // Keep raw subpath if percent decoding fails
    }
    candidateAbs = path.join(projectDir, ...decodedSub.split('/').filter(Boolean));
  } else if (path.isAbsolute(trimmed)) {
    candidateAbs = trimmed;
  } else {
    const cleanRel = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
    candidateAbs = path.join(projectDir, ...cleanRel.split('/'));
  }

  if (await fileExistsNonEmpty(candidateAbs)) {
    return candidateAbs;
  }
  return undefined;
}

function isRasterImageFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.bmp';
}

/**
 * Generates a deterministic clean RGBA PNG fallback slate with zero external dependencies
 * soplanned shots without rendered video/keyframes still export valid timeline media.
 */
export function buildFallbackSlatePngBuffer(
  width: number,
  height: number,
  shotIndex: number,
): Buffer {
  const w = Math.max(64, Math.min(640, Math.floor(width / 3) - (Math.floor(width / 3) % 2)));
  const h = Math.max(64, Math.min(640, Math.floor(height / 3) - (Math.floor(height / 3) % 2)));
  const rowStride = w * 4 + 1;
  const raw = Buffer.alloc(rowStride * h);

  const hueShift = (shotIndex * 37) % 80;
  const bgR = 12 + Math.floor(hueShift * 0.15);
  const bgG = 18 + Math.floor(hueShift * 0.2);
  const bgB = 34 + Math.floor(hueShift * 0.35);

  for (let y = 0; y < h; y += 1) {
    const rowOffset = y * rowStride;
    raw[rowOffset] = 0;
    for (let x = 0; x < w; x += 1) {
      const px = rowOffset + 1 + x * 4;
      const border =
        ((x === Math.round(w * 0.08) || x === Math.round(w * 0.92)) &&
          y >= h * 0.08 &&
          y <= h * 0.92) ||
        ((y === Math.round(h * 0.08) || y === Math.round(h * 0.92)) &&
          x >= w * 0.08 &&
          x <= w * 0.92);
      const centerBar =
        y >= Math.round(h * 0.46) &&
        y <= Math.round(h * 0.54) &&
        x >= Math.round(w * 0.22) &&
        x <= Math.round(w * 0.78);

      if (border) {
        raw[px] = 56;
        raw[px + 1] = 189;
        raw[px + 2] = 248;
        raw[px + 3] = 255;
      } else if (centerBar) {
        raw[px] = 30;
        raw[px + 1] = 41;
        raw[px + 2] = 59;
        raw[px + 3] = 255;
      } else {
        raw[px] = bgR;
        raw[px + 1] = bgG;
        raw[px + 2] = bgB;
        raw[px + 3] = 255;
      }
    }
  }

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }

  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = (crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const makeChunk = (type: string, data: Buffer): Buffer => {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const compressed = zlib.deflateSync(raw);

  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function getEpisodeExportDir(projectId: string, _episodeId = 'ep01'): string {
  const safeId = sanitizeSlug(projectId);
  return path.join(getProjectDir(safeId), STUDIO_DIRS.exports);
}

export function getEffectiveShotFrames(shot: ShotItem): {
  durationFrames: number;
  trimInFrames: number;
  durationSec: number;
  trimInSec: number;
} {
  const rawDuration =
    typeof shot.durationSec === 'number' && Number.isFinite(shot.durationSec) && shot.durationSec > 0
      ? shot.durationSec
      : 4;
  const trimIn =
    typeof shot.trimInSec === 'number' && Number.isFinite(shot.trimInSec) && shot.trimInSec > 0
      ? shot.trimInSec
      : 0;
  const trimOut =
    typeof shot.trimOutSec === 'number' &&
    Number.isFinite(shot.trimOutSec) &&
    shot.trimOutSec > trimIn
      ? shot.trimOutSec
      : rawDuration;
  const effectiveSec = Math.max(0.5, trimOut - trimIn);
  const durationFrames = Math.max(12, Math.round(effectiveSec * EXPORT_FPS));
  const trimInFrames = Math.max(0, Math.round(trimIn * EXPORT_FPS));

  return {
    durationFrames,
    trimInFrames,
    durationSec: durationFrames / EXPORT_FPS,
    trimInSec: trimInFrames / EXPORT_FPS,
  };
}

export async function resolveEpisodeTimeline(params: {
  project: ProjectMeta;
  storyboard: Storyboard;
  bible: SeriesBible;
  exportDir: string;
  warnings: string[];
}): Promise<{
  aspectSpec: AspectSpec;
  items: ResolvedShotTimelineItem[];
  totalFrames: number;
  totalDurationSec: number;
  activeBgm?: ResolvedEpisodeBgm;
}> {
  const { project, storyboard, bible, exportDir, warnings } = params;
  const aspectSpec = ASPECT_SPECS[project.aspectRatio] ?? ASPECT_SPECS['16:9'];
  const slateDir = getEpisodeSlatesDir(project.id, storyboard.episodeId);
  await fs.mkdir(exportDir, { recursive: true });

  const orderedShots = [...storyboard.shots].sort((a, b) => a.index - b.index);
  const items: ResolvedShotTimelineItem[] = [];
  let cursorFrames = 0;

  for (let i = 0; i < orderedShots.length; i += 1) {
    const shot = orderedShots[i]!;
    const timing = getEffectiveShotFrames(shot);

    // 1. Resolve visual asset: active video -> active raster keyframe -> blockout PNG -> generated slate PNG
    let visualKind: 'video' | 'image' = 'image';
    let visualAbsPath: string | undefined;
    let visualHasEmbeddedAudio = false;
    let visualSourceDurationSec: number | undefined;

    const activeVideo =
      shot.videoCandidates.find((v) => v.id === shot.activeVideoId) ?? shot.videoCandidates[0];
    if (activeVideo) {
      const resolvedVid = await resolveProjectRelativeFile(project.id, activeVideo.path);
      if (resolvedVid) {
        visualKind = 'video';
        visualAbsPath = resolvedVid;
        visualHasEmbeddedAudio = activeVideo.hasEmbeddedAudio !== false;
        const probedDur = await probeMediaDurationSec(resolvedVid);
        visualSourceDurationSec =
          probedDur ??
          (typeof activeVideo.durationSec === 'number' &&
          Number.isFinite(activeVideo.durationSec) &&
          activeVideo.durationSec > 0
            ? activeVideo.durationSec
            : undefined);
      }
    }

    if (!visualAbsPath) {
      const activeKf =
        shot.keyframeACandidates.find((k) => k.id === shot.activeKeyframeAId) ??
        shot.keyframeACandidates[0];
      if (activeKf) {
        const resolvedKf = await resolveProjectRelativeFile(project.id, activeKf.path);
        if (resolvedKf && isRasterImageFile(resolvedKf)) {
          visualKind = 'image';
          visualAbsPath = resolvedKf;
        }
      }
    }

    if (!visualAbsPath && shot.blockoutAPath) {
      const resolvedBlockout = await resolveProjectRelativeFile(project.id, shot.blockoutAPath);
      if (resolvedBlockout && isRasterImageFile(resolvedBlockout)) {
        visualKind = 'image';
        visualAbsPath = resolvedBlockout;
      }
    }

    if (!visualAbsPath) {
      await fs.mkdir(slateDir, { recursive: true });
      const safeShotId = sanitizeSlug(shot.id, `shot_${i + 1}`);
      const slatePath = path.join(slateDir, `${safeShotId}_slate.png`);
      if (!(await fileExistsNonEmpty(slatePath))) {
        const png = buildFallbackSlatePngBuffer(aspectSpec.width, aspectSpec.height, i + 1);
        await fs.writeFile(slatePath, png);
      }
      visualKind = 'image';
      visualAbsPath = slatePath;
      warnings.push(
        `Shot #${shot.index} (${shot.id}) has no active video or raster keyframe; substituted slate PNG.`,
      );
    }

    // 2. Resolve dialogue audio (prefer dialogueTtsPath > vocalsStemPath) + actual spoken duration
    const dialogueAbsPath =
      (await resolveProjectRelativeFile(project.id, shot.audioTracks.dialogueTtsPath)) ??
      (await resolveProjectRelativeFile(project.id, shot.audioTracks.vocalsStemPath));
    const recordedDialogueDur =
      typeof shot.audioTracks.dialogueDurationSec === 'number' &&
      Number.isFinite(shot.audioTracks.dialogueDurationSec) &&
      shot.audioTracks.dialogueDurationSec > 0
        ? shot.audioTracks.dialogueDurationSec
        : undefined;
    const dialogueDurationSec =
      recordedDialogueDur ??
      (dialogueAbsPath ? await probeMediaDurationSec(dialogueAbsPath) : undefined);

    // 3. Resolve ambience / effects audio
    const ambienceAbsPath =
      (await resolveProjectRelativeFile(project.id, shot.audioTracks.ambienceStemPath)) ??
      (await resolveProjectRelativeFile(project.id, shot.audioTracks.sfxPath));

    const speaker = shot.speakerCharacterId
      ? bible.characters.find((c) => c.id === shot.speakerCharacterId)
      : undefined;

    const safeTrimInSec =
      visualKind === 'video'
        ? visualSourceDurationSec !== undefined && timing.trimInSec >= visualSourceDurationSec
          ? Math.max(0, Number((visualSourceDurationSec - 0.1).toFixed(3)))
          : timing.trimInSec
        : 0;
    const safeTrimInFrames =
      visualKind === 'video' ? Math.max(0, Math.round(safeTrimInSec * EXPORT_FPS)) : 0;

    items.push({
      shot,
      shotIndex: i + 1,
      startFrames: cursorFrames,
      durationFrames: timing.durationFrames,
      trimInFrames: safeTrimInFrames,
      startSec: cursorFrames / EXPORT_FPS,
      durationSec: timing.durationSec,
      trimInSec: safeTrimInSec,
      visualKind,
      visualAbsPath,
      visualHasEmbeddedAudio,
      visualSourceDurationSec,
      dialogueAbsPath,
      dialogueDurationSec,
      ambienceAbsPath,
      dialogueText: shot.dialogue.trim(),
      speakerName: speaker?.name,
    });

    cursorFrames += timing.durationFrames;
  }

  const totalDurationSec = Number((cursorFrames / EXPORT_FPS).toFixed(3));
  let activeBgm: ResolvedEpisodeBgm | undefined;
  const activeBgmId = storyboard.bgmSettings?.activeBgmId;
  if (activeBgmId && Array.isArray(storyboard.bgmCandidates)) {
    const candidate = storyboard.bgmCandidates.find((c) => c.id === activeBgmId);
    if (candidate?.path) {
      const resolvedBgmAbs = await resolveProjectRelativeFile(project.id, candidate.path);
      if (resolvedBgmAbs) {
        const volumeDb = storyboard.bgmSettings?.volumeDb ?? -10;
        const linearGain = Math.max(0, Math.min(1.5, Math.pow(10, volumeDb / 20)));
        activeBgm = {
          absPath: resolvedBgmAbs,
          title: candidate.title || path.basename(resolvedBgmAbs),
          volumeDb,
          linearGain,
          duckUnderDialogue: storyboard.bgmSettings?.duckUnderDialogue !== false,
          muteWindows: (storyboard.bgmSettings?.muteWindows ?? []).map((w) => ({
            startSec: w.startSec,
            endSec: w.endSec,
            label: w.label,
          })),
        };
      }
    }
  }

  return {
    aspectSpec,
    items,
    totalFrames: cursorFrames,
    totalDurationSec,
    activeBgm,
  };
}

export function formatSrtTimestamp(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const totalMs = Math.round(clamped * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const mins = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(
    secs,
  ).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function buildSrtFromTimeline(items: readonly ResolvedShotTimelineItem[]): {
  srtContent: string;
  cueCount: number;
} {
  const blocks: string[] = [];
  let cueIndex = 0;

  for (const item of items) {
    if (!item.dialogueText) continue;
    cueIndex += 1;
    const startTs = formatSrtTimestamp(item.startSec);
    const endTs = formatSrtTimestamp(item.startSec + item.durationSec);
    blocks.push(`${cueIndex}\n${startTs} --> ${endTs}\n${item.dialogueText}\n`);
  }

  return {
    srtContent: blocks.join('\n'),
    cueCount: cueIndex,
  };
}

export function formatFcpxmlRational(frames: number): string {
  if (frames <= 0) return '0s';
  return `${frames * FCPXML_FRAME_NUM}/${FCPXML_TIMEBASE_DEN}s`;
}

export function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const HISTORY_FILE_NAME = 'exports_history.json';

export async function recordExportHistory(
  projectId: string,
  episodeId: string,
  result: ExportResult,
): Promise<ExportResult[]> {
  const historyPath = getEpisodeExportHistoryPath(projectId, episodeId);
  await fs.mkdir(path.dirname(historyPath), { recursive: true });

  const legacyPaths = [
    path.join(
      getProjectDir(sanitizeSlug(projectId)),
      'episodes',
      sanitizeSlug(episodeId, 'ep01'),
      'exports',
      HISTORY_FILE_NAME,
    ),
    path.join(getEpisodeExportDir(projectId, episodeId), HISTORY_FILE_NAME),
  ];

  let existing: ExportResult[] = [];
  for (const candidatePath of [historyPath, ...legacyPaths]) {
    try {
      const raw = JSON.parse(await fs.readFile(candidatePath, 'utf8')) as unknown;
      if (Array.isArray(raw)) {
        existing = raw.filter(
          (entry): entry is ExportResult =>
            typeof entry === 'object' &&
            entry !== null &&
            typeof (entry as Record<string, unknown>).format === 'string' &&
            typeof (entry as Record<string, unknown>).outputPath === 'string',
        );
        if (existing.length > 0) break;
      }
    } catch {
      // Try next history path
    }
  }

  const next = [
    result,
    ...existing.filter(
      (prev) => !(prev.format === result.format && prev.outputPath === result.outputPath),
    ),
  ].slice(0, 20);

  await fs.writeFile(historyPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}

export async function listEpisodeExports(
  projectId: string,
  episodeId: string,
): Promise<ExportResult[]> {
  const candidatePaths = [
    getEpisodeExportHistoryPath(projectId, episodeId),
    path.join(
      getProjectDir(sanitizeSlug(projectId)),
      'episodes',
      sanitizeSlug(episodeId, 'ep01'),
      'exports',
      HISTORY_FILE_NAME,
    ),
    path.join(getEpisodeExportDir(projectId, episodeId), HISTORY_FILE_NAME),
  ];

  for (const historyPath of candidatePaths) {
    try {
      const raw = JSON.parse(await fs.readFile(historyPath, 'utf8')) as unknown;
      if (!Array.isArray(raw)) continue;
      const verified: ExportResult[] = [];
      for (const item of raw) {
        if (
          typeof item === 'object' &&
          item !== null &&
          typeof (item as Record<string, unknown>).outputPath === 'string'
        ) {
          const candidate = item as ExportResult;
          try {
            await fs.access(candidate.outputPath);
            verified.push(candidate);
          } catch {
            // Skip stale deleted export entry
          }
        }
      }
      return verified;
    } catch {
      // Try fallback history path
    }
  }
  return [];
}
