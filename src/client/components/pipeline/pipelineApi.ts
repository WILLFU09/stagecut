import type {
  MediaCandidate,
  ShotAudioTracks,
  ShotItem,
  VoiceCloneEngine,
} from '../../../shared/types';

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : '{}',
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`HTTP ${res.status}: ${errText}`);
  }
  return (await res.json()) as T;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`HTTP ${res.status}: ${errText}`);
  }
  return (await res.json()) as T;
}

export interface IngestFocusTargetDto {
  projectId: string;
  episodeId: string;
  shotId: string;
  armedAt: number;
}

export interface IngestedMediaRecordDto {
  id: string;
  sourceFileName: string;
  sizeBytes: number;
  mtimeMs: number;
  projectId: string;
  episodeId: string;
  shotId: string;
  relativePath: string;
  durationSec: number;
  ingestedAt: string;
}

export interface IngestFocusStatusDto {
  ok: boolean;
  focus: IngestFocusTargetDto | null;
  projectId: string | null;
  episodeId: string | null;
  shotId: string | null;
  armedAt: number | null;
  autoIngestDownloads: boolean;
  downloadsWatchDir: string;
  recentIngests: IngestedMediaRecordDto[];
}

export function fetchIngestFocusApi(): Promise<IngestFocusStatusDto> {
  return getJson<IngestFocusStatusDto>('/api/ingest/focus');
}

export function setIngestFocusApi(payload: {
  projectId: string;
  episodeId?: string;
  shotId?: string;
}): Promise<IngestFocusStatusDto> {
  return postJson<IngestFocusStatusDto>('/api/ingest/focus', payload);
}

export async function clearIngestFocusApi(): Promise<IngestFocusStatusDto> {
  const res = await fetch('/api/ingest/focus', { method: 'DELETE' });
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`HTTP ${res.status}: ${errText}`);
  }
  return (await res.json()) as IngestFocusStatusDto;
}

export interface ScanDownloadsResponseDto {
  ok: boolean;
  ingestedCount: number;
  ingested: IngestedMediaRecordDto[];
  focus: IngestFocusTargetDto | null;
}

export function scanDownloadsNowApi(
  projectId: string,
  payload?: { episodeId?: string; shotId?: string; lookbackMs?: number },
): Promise<ScanDownloadsResponseDto> {
  return postJson<ScanDownloadsResponseDto>(
    `/api/projects/${encodeURIComponent(projectId)}/ingest/scan`,
    payload ?? {},
  );
}

export interface ShotTtsResponseDto {
  ok: boolean;
  projectId: string;
  episodeId: string;
  shotId: string;
  audioPath: string;
  srtPath: string;
  durationSec: number;
  engine: NonNullable<ShotAudioTracks['dialogueEngine']>;
  fallbackUsed: boolean;
  warnings: string[];
  audioTracks: ShotAudioTracks;
  shot: ShotItem;
}

export function synthesizeShotTtsApi(
  projectId: string,
  episodeId: string,
  shotId: string,
  payload?: { text?: string; voice?: string; rate?: string; preferVoiceClone?: boolean },
): Promise<ShotTtsResponseDto> {
  return postJson<ShotTtsResponseDto>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(
      episodeId,
    )}/shots/${encodeURIComponent(shotId)}/tts`,
    payload ?? {},
  );
}

export interface ShotStemSplitResponseDto {
  ok: boolean;
  projectId: string;
  episodeId: string;
  shotId: string;
  vocalsStemPath: string;
  ambienceStemPath: string;
  stemMode: 'demucs_htdemucs' | 'ffmpeg_fast';
  fallbackUsed: boolean;
  warnings: string[];
  audioTracks: ShotAudioTracks;
  shot: ShotItem;
}

export function splitShotStemsApi(
  projectId: string,
  episodeId: string,
  shotId: string,
  payload?: { mode?: 'auto' | 'demucs_htdemucs' | 'ffmpeg_fast'; inputRelativePath?: string },
): Promise<ShotStemSplitResponseDto> {
  return postJson<ShotStemSplitResponseDto>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(
      episodeId,
    )}/shots/${encodeURIComponent(shotId)}/stems`,
    payload ?? {},
  );
}

export interface LocalConnectionTestDto {
  ok: boolean;
  service: 'comfyui' | 'voice-clone';
  engine?: VoiceCloneEngine;
  url: string;
  latencyMs: number;
  message: string;
  details?: Record<string, unknown>;
}

export function testComfyUiApi(url?: string): Promise<LocalConnectionTestDto> {
  return postJson<LocalConnectionTestDto>('/api/local/comfyui/test', { url });
}

export interface ComfyKeyframeResponseDto {
  ok: boolean;
  projectId: string;
  episodeId: string;
  shotId: string;
  slot: 'A' | 'B';
  candidate: MediaCandidate;
  shot: ShotItem;
}

export function renderComfyKeyframeApi(payload: {
  projectId: string;
  episodeId: string;
  shotId: string;
  slot?: 'A' | 'B';
  prompt?: string;
  negativePrompt?: string;
  comfyuiUrl?: string;
  seed?: number;
  steps?: number;
}): Promise<ComfyKeyframeResponseDto> {
  return postJson<ComfyKeyframeResponseDto>('/api/local/comfyui/keyframe', payload);
}

export function testVoiceCloneApi(
  url?: string,
  engine?: VoiceCloneEngine,
): Promise<LocalConnectionTestDto> {
  return postJson<LocalConnectionTestDto>('/api/local/voice-clone/test', { url, engine });
}

export function synthesizeVoiceCloneApi(payload: {
  projectId: string;
  episodeId: string;
  shotId: string;
  text?: string;
  engine?: VoiceCloneEngine;
  voiceCloneUrl?: string;
  refAudioPath?: string;
  promptText?: string;
  fallbackToEdgeTts?: boolean;
}): Promise<ShotTtsResponseDto> {
  return postJson<ShotTtsResponseDto>('/api/local/voice-clone/synthesize', payload);
}
