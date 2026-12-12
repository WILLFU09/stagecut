import type { BgmMuteWindow, SeriesBible, ShotItem, VideoCandidate } from '../../../shared/types';

export const MIN_SHOT_DURATION_SEC = 0.5;
export const MAX_SHOT_DURATION_SEC = 30.0;

export function clampShotDuration(rawSec: number): number {
  if (!Number.isFinite(rawSec)) return 4.0;
  const clamped = Math.max(MIN_SHOT_DURATION_SEC, Math.min(MAX_SHOT_DURATION_SEC, rawSec));
  return Math.round(clamped * 10) / 10;
}

/**
 * Updates a shot's timeline duration while preserving any non-zero `trimInSec`
 * edited in ShotRefinementCabin (`trimOutSec` tracks `trimInSec + nextDuration`,
 * clamped to physical video duration when known so exporters never exceed source bounds).
 */
export function applyShotDurationPreservingTrimIn(
  shot: ShotItem,
  nextDurationRaw: number,
  sourceVideoDurationSec?: number,
): ShotItem {
  const activeVideo =
    shot.videoCandidates.find((v) => v.id === shot.activeVideoId) ?? shot.videoCandidates[0];
  const physicalDur =
    typeof sourceVideoDurationSec === 'number' &&
    Number.isFinite(sourceVideoDurationSec) &&
    sourceVideoDurationSec > 0
      ? sourceVideoDurationSec
      : typeof activeVideo?.durationSec === 'number' &&
          Number.isFinite(activeVideo.durationSec) &&
          activeVideo.durationSec > 0
        ? activeVideo.durationSec
        : undefined;

  let nextDuration = clampShotDuration(nextDurationRaw);
  const hasTrimIn =
    typeof shot.trimInSec === 'number' && Number.isFinite(shot.trimInSec) && shot.trimInSec > 0;
  if (hasTrimIn) {
    const cleanIn = Math.round(shot.trimInSec! * 10) / 10;
    if (physicalDur !== undefined && physicalDur > cleanIn) {
      const maxPlayable = Math.floor((physicalDur - cleanIn) * 10 + 1e-9) / 10;
      const clampedMax = Math.max(MIN_SHOT_DURATION_SEC, Math.min(MAX_SHOT_DURATION_SEC, maxPlayable));
      if (nextDuration > clampedMax) {
        nextDuration = clampedMax;
      }
    }
    const rawTrimOut = Math.round((cleanIn + nextDuration) * 10) / 10;
    const clampedTrimOut =
      physicalDur !== undefined
        ? Math.min(Math.floor(physicalDur * 10 + 1e-9) / 10, rawTrimOut)
        : rawTrimOut;
    const effectiveDur =
      clampedTrimOut > cleanIn
        ? Math.round((clampedTrimOut - cleanIn) * 10) / 10
        : nextDuration;
    return {
      ...shot,
      durationSec: Math.max(MIN_SHOT_DURATION_SEC, effectiveDur),
      trimInSec: cleanIn,
      trimOutSec: clampedTrimOut > cleanIn ? clampedTrimOut : undefined,
    };
  }
  return {
    ...shot,
    durationSec: nextDuration,
    trimOutSec: undefined,
  };
}

/**
 * Reorders a shot one position earlier (`-1`) or later (`+1`) in timeline order,
 * aligns `sceneId` with the crossed neighbor when moving across scene boundaries so
 * StoryboardView scene sections keep strictly monotonic shot indices, and reindexes `1..N`.
 */
export function reorderShotInList(
  shots: readonly ShotItem[],
  shotId: string,
  direction: -1 | 1,
): ShotItem[] | null {
  const ordered = [...shots].sort((a, b) => a.index - b.index);
  const idx = ordered.findIndex((s) => s.id === shotId);
  if (idx < 0) return null;
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= ordered.length) return null;
  const targetNeighbor = ordered[targetIdx]!;
  const next = [...ordered];
  const [moved] = next.splice(idx, 1);
  if (!moved) return null;
  const adoptedMoved: ShotItem =
    moved.sceneId !== targetNeighbor.sceneId
      ? { ...moved, sceneId: targetNeighbor.sceneId }
      : moved;
  next.splice(targetIdx, 0, adoptedMoved);
  return next.map((sh, i) => ({
    ...sh,
    index: i + 1,
  }));
}

export const MIN_MUTE_WINDOW_SEC = 0.2;

/**
 * Clamps a BGM silence-cut window inside `[0, totalSec]` in exact integer deciseconds (0.1s)
 * while guarding against NaN/Infinity and enforcing `endSec <= totalSec` and minimum width.
 */
export function clampMuteWindowBounds(
  windowItem: BgmMuteWindow,
  startSecRaw: number,
  endSecRaw: number,
  totalSec: number,
): BgmMuteWindow {
  const safeTotal =
    typeof totalSec === 'number' && Number.isFinite(totalSec) && totalSec > 0 ? totalSec : 10;
  // Floor to deciseconds so endSec NEVER rounds above totalSec (e.g. totalSec=10.05 -> max 10.0).
  const maxBoundTenths = Math.max(0, Math.floor(safeTotal * 10 + 1e-9));
  const minWidthTenths = Math.min(Math.round(MIN_MUTE_WINDOW_SEC * 10), maxBoundTenths);

  const fallbackStart =
    typeof windowItem.startSec === 'number' && Number.isFinite(windowItem.startSec)
      ? windowItem.startSec
      : 0;
  const safeStart =
    typeof startSecRaw === 'number' && Number.isFinite(startSecRaw) ? startSecRaw : fallbackStart;
  const fallbackEnd =
    typeof windowItem.endSec === 'number' && Number.isFinite(windowItem.endSec)
      ? windowItem.endSec
      : safeStart + MIN_MUTE_WINDOW_SEC;
  const safeEnd =
    typeof endSecRaw === 'number' && Number.isFinite(endSecRaw) ? endSecRaw : fallbackEnd;

  let startT = Math.round(safeStart * 10);
  let endT = Math.round(safeEnd * 10);

  startT = Math.max(0, Math.min(maxBoundTenths - minWidthTenths, startT));
  endT = Math.max(startT + minWidthTenths, Math.min(maxBoundTenths, endT));
  if (endT - startT < minWidthTenths) {
    startT = Math.max(0, endT - minWidthTenths);
  }

  return {
    ...windowItem,
    startSec: startT / 10,
    endSec: endT / 10,
  };
}

/**
 * Computes a moved BGM silence window during drag. If the episode timeline shrank below the
 * window's old width, gracefully shrinks the dragged width to at most half the timeline so
 * dragging never locks the window to `[0, totalSec]` (100% episode mute).
 */
export function computeMovedMuteWindow(
  windowItem: BgmMuteWindow,
  deltaSec: number,
  totalSec: number,
): BgmMuteWindow {
  const safeTotal =
    typeof totalSec === 'number' && Number.isFinite(totalSec) && totalSec > 0 ? totalSec : 10;
  const safeDelta = typeof deltaSec === 'number' && Number.isFinite(deltaSec) ? deltaSec : 0;
  const origStart = Number.isFinite(windowItem.startSec) ? windowItem.startSec : 0;
  const origEnd = Number.isFinite(windowItem.endSec)
    ? windowItem.endSec
    : origStart + MIN_MUTE_WINDOW_SEC;
  const origWidth = Math.max(MIN_MUTE_WINDOW_SEC, origEnd - origStart);

  const effectiveWidth =
    origWidth >= safeTotal
      ? Math.max(
          Math.min(MIN_MUTE_WINDOW_SEC, safeTotal),
          Math.floor(safeTotal * 5 + 1e-9) / 10,
        )
      : origWidth;
  const maxStart = Math.max(0, safeTotal - effectiveWidth);
  const anchoredStart = Math.min(maxStart, Math.max(0, origStart));
  const nextStart = Math.max(0, Math.min(maxStart, anchoredStart + safeDelta));
  return clampMuteWindowBounds(windowItem, nextStart, nextStart + effectiveWidth, safeTotal);
}

/**
 * Computes effective playback duration of a shot on the timeline:
 * If both trimInSec and trimOutSec are valid (`trimOutSec > trimInSec`), uses trimmed span;
 * otherwise uses `shot.durationSec` clamped to `[0.5s, 30.0s]`.
 */
export function getEffectiveShotDuration(shot: ShotItem): number {
  const trimIn = typeof shot.trimInSec === 'number' && shot.trimInSec >= 0 ? shot.trimInSec : 0;
  const trimOut =
    typeof shot.trimOutSec === 'number' && shot.trimOutSec > trimIn ? shot.trimOutSec : undefined;
  if (trimOut !== undefined) {
    return clampShotDuration(trimOut - trimIn);
  }
  return clampShotDuration(shot.durationSec);
}

export interface TimelineSlice {
  shot: ShotItem;
  orderIndex: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  trimInSec: number;
  activeVideo?: VideoCandidate;
  stillImagePath?: string;
  dialogueAudioPath?: string;
  ambienceAudioPath?: string;
  ambienceGainLinear: number;
  speakerName?: string;
  subtitleText: string;
}

function dbToLinearGain(db?: number): number {
  if (typeof db !== 'number' || !Number.isFinite(db)) return 0.85;
  const gain = Math.pow(10, db / 20);
  return Math.max(0, Math.min(1.5, gain));
}

export function computeTimelineSlices(
  shots: readonly ShotItem[],
  bible: SeriesBible,
): TimelineSlice[] {
  const ordered = [...shots].sort((a, b) => a.index - b.index);
  const slices: TimelineSlice[] = [];
  let cursor = 0;

  for (let i = 0; i < ordered.length; i += 1) {
    const shot = ordered[i];
    if (!shot) continue;
    const dur = getEffectiveShotDuration(shot);
    const startSec = Math.round(cursor * 1000) / 1000;
    const endSec = Math.round((cursor + dur) * 1000) / 1000;
    cursor = endSec;

    const activeVideo =
      shot.videoCandidates.find((v) => v.id === shot.activeVideoId) ?? shot.videoCandidates[0];
    const activeKfA =
      shot.keyframeACandidates.find((k) => k.id === shot.activeKeyframeAId) ??
      shot.keyframeACandidates[0];

    const stillImagePath = activeKfA?.path ?? shot.blockoutAPath;
    const dialogueAudioPath =
      shot.audioTracks.dialogueTtsPath ?? shot.audioTracks.vocalsStemPath;
    const ambienceAudioPath = shot.audioTracks.ambienceStemPath ?? shot.audioTracks.sfxPath;
    const speakerName = shot.speakerCharacterId
      ? bible.characters.find((c) => c.id === shot.speakerCharacterId)?.name
      : undefined;

    slices.push({
      shot,
      orderIndex: i,
      startSec,
      endSec,
      durationSec: dur,
      trimInSec: typeof shot.trimInSec === 'number' && shot.trimInSec > 0 ? shot.trimInSec : 0,
      activeVideo,
      stillImagePath,
      dialogueAudioPath,
      ambienceAudioPath,
      ambienceGainLinear: dbToLinearGain(shot.audioTracks.ambienceGainDb),
      speakerName,
      subtitleText: shot.dialogue.trim(),
    });
  }

  return slices;
}

export function getTotalTimelineDuration(slices: readonly TimelineSlice[]): number {
  const last = slices[slices.length - 1];
  return last ? last.endSec : 0;
}

export function findSliceAtTime(
  slices: readonly TimelineSlice[],
  playheadSec: number,
): TimelineSlice | null {
  if (slices.length === 0) return null;
  if (playheadSec <= 0) return slices[0] ?? null;

  let lo = 0;
  let hi = slices.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const slice = slices[mid];
    if (!slice) break;
    if (playheadSec < slice.startSec) {
      hi = mid - 1;
    } else if (playheadSec >= slice.endSec) {
      lo = mid + 1;
    } else {
      return slice;
    }
  }

  return slices[slices.length - 1] ?? null;
}

/**
 * Formats seconds into SMPTE non-drop timecode `HH:MM:SS:FF` (default 24fps).
 */
export function formatSmpteTimecode(seconds: number, fps = 24): string {
  const safeFps = Math.max(1, Math.round(fps));
  const clamped = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalFrames = Math.floor(clamped * safeFps + 1e-4);
  const ff = totalFrames % safeFps;
  const totalSeconds = Math.floor(totalFrames / safeFps);
  const ss = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const mm = totalMinutes % 60;
  const hh = Math.floor(totalMinutes / 60);

  return [hh, mm, ss, ff].map((n) => String(n).padStart(2, '0')).join(':');
}
