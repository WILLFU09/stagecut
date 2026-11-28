import {
  normalizeStoryBlueprint,
  type SeriesBible,
  type StageLayout,
  type StoryBeatItem,
  type StoryBlueprint,
  type Storyboard,
  type StoryPhaseId,
} from '../../../shared/types';

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`HTTP ${res.status}: ${errText}`);
  }

  return (await res.json()) as T;
}

function unwrapBlueprintPayload(
  raw: unknown,
  projectId: string,
  episodeId: string,
): StoryBlueprint {
  if (isObjectRecord(raw) && isObjectRecord(raw.blueprint)) {
    return normalizeStoryBlueprint(raw.blueprint, projectId, episodeId);
  }
  return normalizeStoryBlueprint(raw, projectId, episodeId);
}

export interface GenerateStoryBlueprintPayload {
  episodeId?: string;
  rawPremise: string;
  genre?: string;
  tone?: string;
  filmStockPrompt?: string;
  targetDurationSec?: number;
  shotCount?: number;
  preferOllama?: boolean;
  dispatchToAgentQueue?: boolean;
}

export interface AdvanceStoryPhasePayload {
  episodeId?: string;
  approvePhase: StoryPhaseId;
  blueprint?: StoryBlueprint;
}

export interface AdvanceStoryPhaseResponse {
  blueprint: StoryBlueprint;
  bible: SeriesBible;
  storyboard: Storyboard;
  stageLayout: StageLayout;
}

export interface SyncStoryBeatPayload {
  episodeId?: string;
  beatId: string;
  beatPatch?: Partial<StoryBeatItem>;
}

export interface SyncStoryBeatResponse {
  blueprint: StoryBlueprint;
  storyboard: Storyboard;
}

export interface ImportGeminiMarkdownPayload {
  episodeId?: string;
  rawText?: string;
  markdown?: string;
  rawMarkdownOrJson?: string;
  rawPremise?: string;
  genre?: string;
  filmStockPrompt?: string;
}

export interface OllamaStatusResponse {
  available: boolean;
  models: string[];
  url: string;
}

export async function fetchStoryBlueprintApi(
  projectId: string,
  episodeId = 'ep01',
): Promise<StoryBlueprint> {
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/story-blueprint?episodeId=${encodeURIComponent(episodeId)}`,
  );
  return unwrapBlueprintPayload(raw, projectId, episodeId);
}

export async function saveStoryBlueprintApi(
  projectId: string,
  blueprint: StoryBlueprint,
): Promise<StoryBlueprint> {
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/story-blueprint`,
    {
      method: 'PUT',
      body: JSON.stringify(blueprint),
    },
  );
  return unwrapBlueprintPayload(raw, projectId, blueprint.episodeId);
}

export async function generateStoryBlueprintApi(
  projectId: string,
  payload: GenerateStoryBlueprintPayload,
): Promise<StoryBlueprint> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/story-blueprint/generate`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return unwrapBlueprintPayload(raw, projectId, epId);
}

export async function advanceStoryPhaseApi(
  projectId: string,
  payload: AdvanceStoryPhasePayload,
): Promise<AdvanceStoryPhaseResponse> {
  const epId = payload.episodeId ?? payload.blueprint?.episodeId ?? 'ep01';
  const res = await requestJson<AdvanceStoryPhaseResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/story-blueprint/advance`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return {
    ...res,
    blueprint: normalizeStoryBlueprint(res.blueprint, projectId, epId),
  };
}

export async function syncStoryBeatApi(
  projectId: string,
  payload: SyncStoryBeatPayload,
): Promise<SyncStoryBeatResponse> {
  const epId = payload.episodeId ?? 'ep01';
  const res = await requestJson<SyncStoryBeatResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/story-blueprint/sync-beat`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return {
    ...res,
    blueprint: normalizeStoryBlueprint(res.blueprint, projectId, epId),
  };
}

export async function importGeminiBlueprintApi(
  projectId: string,
  payload: ImportGeminiMarkdownPayload,
): Promise<StoryBlueprint> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/story-blueprint/import-markdown`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return unwrapBlueprintPayload(raw, projectId, epId);
}

export async function fetchOllamaStatusApi(): Promise<OllamaStatusResponse> {
  return requestJson<OllamaStatusResponse>('/api/local/ollama/status');
}
