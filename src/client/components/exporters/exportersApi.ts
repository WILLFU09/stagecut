import type {
  AgentQueueTask,
  AspectRatio,
  EncoderOverride,
  ExportResult,
  ProjectMeta,
  SeriesBible,
  Storyboard,
} from '../../../shared/types';

export type WorkshopMode = 'idea2drama' | 'novel2drama';

export interface ScriptWorkshopPayload {
  mode: WorkshopMode;
  sourceText: string;
  episodeTitle?: string;
  episodeId?: string;
  createNewEpisode?: boolean;
  genre?: string;
  targetShotCount?: number;
  aspectRatio?: AspectRatio;
}

export interface ScriptWorkshopResponse {
  mode: WorkshopMode;
  projectId: string;
  episodeId: string;
  episodeTitle: string;
  scriptRelativePath: string;
  sceneCount: number;
  shotCount: number;
  addedCharacters: string[];
  addedLocations: string[];
  queuedTask: AgentQueueTask;
  agentCommandPrompt: string;
  project: ProjectMeta;
  bible: SeriesBible;
  storyboard: Storyboard;
}

async function requestExporterJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let detail = res.statusText;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (typeof errBody.error === 'string' && errBody.error.trim()) {
        detail = errBody.error;
      }
    } catch {
      detail = await res.text().catch(() => res.statusText);
    }
    throw new Error(detail || `HTTP ${res.status}`);
  }

  return (await res.json()) as T;
}

export function exportFcpxmlApi(projectId: string, episodeId: string): Promise<ExportResult> {
  return requestExporterJson<ExportResult>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/export/fcpxml`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export function exportJianyingApi(projectId: string, episodeId: string): Promise<ExportResult> {
  return requestExporterJson<ExportResult>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/export/jianying`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export function exportRoughCutApi(
  projectId: string,
  episodeId: string,
  encoderOverride?: EncoderOverride,
): Promise<ExportResult> {
  return requestExporterJson<ExportResult>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/export/roughcut`,
    {
      method: 'POST',
      body: JSON.stringify(encoderOverride ? { encoderOverride } : {}),
    },
  );
}

export async function fetchEpisodeExportsApi(
  projectId: string,
  episodeId: string,
): Promise<ExportResult[]> {
  const raw = await requestExporterJson<ExportResult[] | { exports?: ExportResult[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/exports`,
  );
  if (Array.isArray(raw)) {
    return raw;
  }
  return Array.isArray(raw.exports) ? raw.exports : [];
}

export function runScriptWorkshopApi(
  projectId: string,
  payload: ScriptWorkshopPayload,
): Promise<ScriptWorkshopResponse> {
  return requestExporterJson<ScriptWorkshopResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/script/workshop`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}
