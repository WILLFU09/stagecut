import type { SeriesBible, ShotItem, VideoCandidate } from '../../../shared/types';

export const MIN_SHOT_DURATION_SEC = 0.5;
export const MAX_SHOT_DURATION_SEC = 30.0;

export function clampShotDuration(rawSec: number): number {
  if (!Number.isFinite(rawSec)) return 4.0;
  const clamped = Math.max(MIN_SHOT_DURATION_SEC, Math.min(MAX_SHOT_DURATION_SEC, rawSec));
  return Math.round(clamped * 10) / 10;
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
