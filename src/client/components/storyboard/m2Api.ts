import type { ShotAudioTracks, ShotItem, Storyboard } from '../../../shared/types';

export interface IngestFocusTarget {
  projectId: string;
  episodeId: string;
  shotId: string;
  armedAt?: number | string;
}

interface FocusApiEnvelope {
  focus?: IngestFocusTarget | null;
  projectId?: string;
  episodeId?: string;
  shotId?: string;
  armedAt?: number | string;
}

function extractFocusTarget(raw: unknown): IngestFocusTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const env = raw as FocusApiEnvelope;
  if (env.focus && typeof env.focus === 'object' && typeof env.focus.shotId === 'string') {
    return {
      projectId: String(env.focus.projectId ?? ''),
      episodeId: String(env.focus.episodeId ?? ''),
      shotId: env.focus.shotId,
      armedAt: env.focus.armedAt,
    };
  }
  if (typeof env.shotId === 'string' && env.shotId.length > 0) {
    return {
      projectId: String(env.projectId ?? ''),
      episodeId: String(env.episodeId ?? ''),
      shotId: env.shotId,
      armedAt: env.armedAt,
    };
  }
  return null;
}

export async function fetchIngestFocusApi(): Promise<IngestFocusTarget | null> {
  try {
    const res = await fetch('/api/ingest/focus');
    if (!res.ok) return null;
    const data: unknown = await res.json();
    return extractFocusTarget(data);
  } catch {
    return null;
  }
}

export async function armIngestFocusApi(payload: {
  projectId: string;
  episodeId: string;
  shotId: string;
}): Promise<{ ok: boolean; focus: IngestFocusTarget | null }> {
  try {
    const res = await fetch('/api/ingest/focus', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      return { ok: false, focus: null };
    }
    const data: unknown = await res.json();
    return {
      ok: true,
      focus: extractFocusTarget(data) ?? {
        projectId: payload.projectId,
        episodeId: payload.episodeId,
        shotId: payload.shotId,
      },
    };
  } catch {
    return { ok: false, focus: null };
  }
}

export async function clearIngestFocusApi(): Promise<boolean> {
  try {
    const res = await fetch('/api/ingest/focus', { method: 'DELETE' });
    return res.ok;
  } catch {
    return false;
  }
}

export interface ShotAudioActionResponse {
  ok?: boolean;
  audioTracks?: ShotAudioTracks;
  shot?: ShotItem;
  storyboard?: Storyboard;
  warning?: string;
  message?: string;
}

export async function synthesizeShotTtsApi(
  projectId: string,
  episodeId: string,
  shotId: string,
  options: {
    text?: string;
    voice?: string;
    rate?: string;
  } = {},
): Promise<ShotAudioActionResponse> {
  const url = `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(
    episodeId,
  )}/shots/${encodeURIComponent(shotId)}/tts`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`TTS HTTP ${res.status}: ${text}`);
  }
  return (await res.json()) as ShotAudioActionResponse;
}

export type StemSplitRequestMode = 'auto' | 'demucs_htdemucs' | 'ffmpeg_fast';

export async function splitShotStemsApi(
  projectId: string,
  episodeId: string,
  shotId: string,
  mode: StemSplitRequestMode = 'auto',
): Promise<ShotAudioActionResponse> {
  const url = `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(
    episodeId,
  )}/shots/${encodeURIComponent(shotId)}/stems`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`Stems HTTP ${res.status}: ${text}`);
  }
  return (await res.json()) as ShotAudioActionResponse;
}
