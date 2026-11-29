import {
  normalizeGeminiCoachSession,
  normalizeStoryBlueprint,
  type GeminiBridgeStatus,
  type GeminiCoachSession,
  type GoogleDriveSyncResult,
  type GoogleDriveSyncStatus,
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

export function normalizeBridgeStatus(raw: unknown): GeminiBridgeStatus {
  const rec = isObjectRecord(raw) ? raw : {};
  return {
    connected: rec.connected === true,
    extensionVersion:
      typeof rec.extensionVersion === 'string' && rec.extensionVersion.trim()
        ? rec.extensionVersion.trim()
        : undefined,
    geminiTabOpen: rec.geminiTabOpen === true,
    geminiLoggedIn: rec.geminiLoggedIn === true,
    activeConversationUrl:
      typeof rec.activeConversationUrl === 'string' && rec.activeConversationUrl.trim()
        ? rec.activeConversationUrl.trim()
        : undefined,
    extensionDirPath:
      typeof rec.extensionDirPath === 'string' && rec.extensionDirPath.trim()
        ? rec.extensionDirPath
        : 'extensions/stagecut-gemini-bridge',
    busy: rec.busy === true,
    lastError:
      typeof rec.lastError === 'string' && rec.lastError.trim() ? rec.lastError.trim() : undefined,
    updatedAt:
      typeof rec.updatedAt === 'string' && rec.updatedAt.trim()
        ? rec.updatedAt
        : new Date().toISOString(),
  };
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

// ============================================================================
// Web Gemini Browser Bridge & Step-by-Step Coach APIs
// ============================================================================

export async function fetchBridgeStatusApi(): Promise<GeminiBridgeStatus> {
  const raw = await requestJson<unknown>('/api/gemini-bridge/status');
  return normalizeBridgeStatus(raw);
}

export async function openGeminiWebTabApi(
  conversationUrl?: string,
): Promise<{ ok: boolean; tabUrl?: string }> {
  return requestJson<{ ok: boolean; tabUrl?: string }>('/api/gemini-bridge/open-gemini', {
    method: 'POST',
    body: JSON.stringify(conversationUrl ? { conversationUrl } : {}),
  });
}

export async function openFlowWithPromptApi(payload: {
  projectId?: string;
  episodeId?: string;
  shotId?: string;
  prompt: string;
}): Promise<{ ok: boolean; openedViaBridge: boolean; message?: string }> {
  return requestJson<{ ok: boolean; openedViaBridge: boolean; message?: string }>(
    '/api/gemini-bridge/open-flow',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function fetchCoachSessionApi(
  projectId: string,
  episodeId = 'ep01',
): Promise<GeminiCoachSession | null> {
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/coach?episodeId=${encodeURIComponent(episodeId)}`,
  );
  if (raw === null || raw === undefined) {
    return null;
  }
  return normalizeGeminiCoachSession(raw, projectId, episodeId);
}

export async function initCoachSessionApi(
  projectId: string,
  payload: {
    episodeId?: string;
    rawPremise: string;
    genre?: string;
    filmStockPrompt?: string;
    shotCount?: number;
    preferGeminiWeb?: boolean;
  },
): Promise<GeminiCoachSession> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/coach/init`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return normalizeGeminiCoachSession(raw, projectId, epId);
}

export async function askCoachInStepApi(
  projectId: string,
  payload: {
    episodeId?: string;
    stepNumber?: number;
    question: string;
  },
): Promise<GeminiCoachSession> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/coach/ask`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return normalizeGeminiCoachSession(raw, projectId, epId);
}

export async function advanceCoachStepApi(
  projectId: string,
  payload: {
    episodeId?: string;
    currentStepNumber?: number;
    userNote?: string;
  },
): Promise<GeminiCoachSession> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/coach/next-step`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return normalizeGeminiCoachSession(raw, projectId, epId);
}

export async function selectCoachStepApi(
  projectId: string,
  payload: {
    episodeId?: string;
    stepNumber: number;
  },
): Promise<GeminiCoachSession> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/coach/select-step`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return normalizeGeminiCoachSession(raw, projectId, epId);
}

export async function executeCoachImageApi(
  projectId: string,
  payload: {
    episodeId?: string;
    stepNumber: number;
    actionId: string;
    promptOverride?: string;
    referencePaths?: string[];
  },
): Promise<{ session: GeminiCoachSession; savedRelativePath: string; mediaUrl?: string }> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestJson<{
    session: unknown;
    savedRelativePath: string;
    mediaUrl?: string;
  }>(`/api/projects/${encodeURIComponent(projectId)}/coach/execute-image`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return {
    session: normalizeGeminiCoachSession(raw.session, projectId, epId),
    savedRelativePath: raw.savedRelativePath,
    mediaUrl: raw.mediaUrl,
  };
}

export async function importManualStepReplyApi(
  projectId: string,
  payload: {
    episodeId?: string;
    stepNumber?: number;
    rawMarkdown: string;
  },
): Promise<GeminiCoachSession> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/coach/import-step-reply`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  return normalizeGeminiCoachSession(raw, projectId, epId);
}

// ============================================================================
// Google Drive One-Click Sync & Folder Explorer APIs
// ============================================================================

async function requestDriveJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    try {
      const parsed = JSON.parse(errText) as unknown;
      if (isObjectRecord(parsed) && typeof parsed.error === 'string' && parsed.error.trim()) {
        throw new Error(parsed.error.trim());
      }
    } catch (innerErr) {
      if (innerErr instanceof Error && innerErr.message && !innerErr.message.startsWith('Unexpected')) {
        throw innerErr;
      }
    }
    throw new Error(`HTTP ${res.status}: ${errText || res.statusText}`);
  }

  return (await res.json()) as T;
}

export async function fetchDriveSyncStatusApi(
  projectId: string,
): Promise<GoogleDriveSyncStatus> {
  return requestDriveJson<GoogleDriveSyncStatus>(
    `/api/projects/${encodeURIComponent(projectId)}/gdrive/status`,
  );
}

export async function syncProjectToDriveApi(
  projectId: string,
): Promise<GoogleDriveSyncResult> {
  return requestDriveJson<GoogleDriveSyncResult>(
    `/api/projects/${encodeURIComponent(projectId)}/gdrive/sync`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function openProjectDriveFolderApi(
  projectId: string,
): Promise<{ ok: boolean; targetDir: string; suppressed?: boolean }> {
  return requestDriveJson<{ ok: boolean; targetDir: string; suppressed?: boolean }>(
    `/api/projects/${encodeURIComponent(projectId)}/gdrive/open-folder`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}
