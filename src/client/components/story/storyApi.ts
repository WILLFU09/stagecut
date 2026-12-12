import {
  normalizeActiveSlotLease,
  normalizeGeminiCoachSession,
  normalizeStoryBlueprint,
  normalizeStoryboard,
  type BgmCandidate,
  type CoachTargetRole,
  type ConnectorServiceStatus,
  type EpisodeBgmSettings,
  type ExternalConnectorId,
  type ExternalConnectorJob,
  type GeminiBridgeStatus,
  type GeminiCoachSession,
  type GoogleDriveSyncResult,
  type GoogleDriveSyncStatus,
  type SeriesBible,
  type StageLayout,
  type StoryBeatItem,
  type StoryBlueprint,
  type StoryIdeationMode,
  type StoryIdeationResult,
  type Storyboard,
  type StoryPhaseId,
} from '../../../shared/types';

function isObjectRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

export function normalizeBridgeStatus(raw: unknown): GeminiBridgeStatus {
  const rec = isObjectRecord(raw) ? raw : {};
  const colabStateRaw = typeof rec.colabRuntimeState === 'string' ? rec.colabRuntimeState : undefined;
  const colabRuntimeState: GeminiBridgeStatus['colabRuntimeState'] =
    colabStateRaw === 'running' || colabStateRaw === 'completed' || colabStateRaw === 'error'
      ? colabStateRaw
      : colabStateRaw === 'idle'
        ? 'idle'
        : undefined;

  return {
    connected: rec.connected === true,
    extensionVersion:
      typeof rec.extensionVersion === 'string' && rec.extensionVersion.trim()
        ? rec.extensionVersion.trim()
        : undefined,
    geminiTabOpen: rec.geminiTabOpen === true,
    geminiLoggedIn: rec.geminiLoggedIn === true,
    geminiThinking: rec.geminiThinking === true,
    activeConversationUrl:
      typeof rec.activeConversationUrl === 'string' && rec.activeConversationUrl.trim()
        ? rec.activeConversationUrl.trim()
        : undefined,
    flowTabOpen: rec.flowTabOpen === true,
    flowReady: rec.flowReady === true,
    flowActiveUrl:
      typeof rec.flowActiveUrl === 'string' && rec.flowActiveUrl.trim()
        ? rec.flowActiveUrl.trim()
        : undefined,
    flowMusicTabOpen: rec.flowMusicTabOpen === true,
    flowMusicReady: rec.flowMusicReady === true,
    flowMusicActiveUrl:
      typeof rec.flowMusicActiveUrl === 'string' && rec.flowMusicActiveUrl.trim()
        ? rec.flowMusicActiveUrl.trim()
        : undefined,
    colabTabOpen: rec.colabTabOpen === true,
    colabReady: rec.colabReady === true,
    colabActiveUrl:
      typeof rec.colabActiveUrl === 'string' && rec.colabActiveUrl.trim()
        ? rec.colabActiveUrl.trim()
        : undefined,
    colabRuntimeState,
    notebookLmTabOpen: rec.notebookLmTabOpen === true,
    notebookLmReady: rec.notebookLmReady === true,
    connectors: isObjectRecord(rec.connectors)
      ? (rec.connectors as unknown as Record<ExternalConnectorId, ConnectorServiceStatus>)
      : undefined,
    activeJobs: Array.isArray(rec.activeJobs)
      ? (rec.activeJobs as ExternalConnectorJob[])
      : undefined,
    activeSlotLease: normalizeActiveSlotLease(rec.activeSlotLease),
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

export async function ideateStoryWithGeminiApi(payload: {
  seedIdea?: string;
  mode: StoryIdeationMode;
  aspectRatio?: '9:16' | '16:9' | '2.39:1';
  shotCount?: number;
  filmStockPrompt?: string;
  conversationUrl?: string;
  newChat?: boolean;
  excludeTitles?: string[];
  lang?: 'zh' | 'en';
  preferGeminiWeb?: boolean;
}): Promise<StoryIdeationResult> {
  return requestJson<StoryIdeationResult>('/api/story/ideate', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function initCoachSessionApi(
  projectId: string,
  payload: {
    episodeId?: string;
    rawPremise: string;
    genre?: string;
    filmStockPrompt?: string;
    shotCount?: number;
    hook?: string;
    twist?: string;
    preferGeminiWeb?: boolean;
    conversationUrl?: string;
    newChat?: boolean;
    async?: boolean;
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

export async function adoptCoachPageReplyApi(
  projectId: string,
  payload: {
    episodeId?: string;
    conversationUrl?: string;
    rawMarkdown?: string;
    shotCount?: number;
    genre?: string;
    filmStockPrompt?: string;
    hook?: string;
    twist?: string;
  } = {},
): Promise<GeminiCoachSession> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/coach/adopt-page-reply`,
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
    async?: boolean;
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
    skipGemini?: boolean;
    asyncGemini?: boolean;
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

export async function refreshCoachStepsApi(
  projectId: string,
  episodeId = 'ep01',
): Promise<GeminiCoachSession> {
  const raw = await requestJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/coach/refresh`,
    {
      method: 'POST',
      body: JSON.stringify({ episodeId }),
    },
  );
  return normalizeGeminiCoachSession(raw, projectId, episodeId);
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

export async function openLocalProjectFolderApi(
  projectId: string,
  subDir?: string,
): Promise<{ ok: boolean; targetDir: string; suppressed?: boolean }> {
  return requestJson<{ ok: boolean; targetDir: string; suppressed?: boolean }>(
    `/api/projects/${encodeURIComponent(projectId)}/open-local-folder`,
    {
      method: 'POST',
      body: JSON.stringify({ subDir }),
    },
  );
}

// ============================================================================
// Universal Four-Connector & Candidate Picker APIs + Antigravity Host Bridge
// ============================================================================

export async function openConnectorTabApi(
  connector: ExternalConnectorId,
  targetUrl?: string,
): Promise<{ ok: boolean; connector: ExternalConnectorId; tabUrl: string; openedViaBridge: boolean }> {
  return requestJson('/api/connectors/open', {
    method: 'POST',
    body: JSON.stringify({ connector, targetUrl }),
  });
}

export async function dispatchFlowImageApi(
  projectId: string,
  payload: {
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
  },
): Promise<{
  job: ExternalConnectorJob;
  savedPaths?: string[];
  activePath?: string;
  openedOnly?: boolean;
  message?: string;
}> {
  return requestDriveJson(`/api/projects/${encodeURIComponent(projectId)}/connectors/flow-image`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function dispatchFlowVideoApi(
  projectId: string,
  payload: {
    episodeId?: string;
    shotId: string;
    prompt?: string;
    async?: boolean;
  },
): Promise<{
  job: ExternalConnectorJob;
  savedPaths?: string[];
  openedOnly?: boolean;
  message: string;
}> {
  return requestDriveJson(`/api/projects/${encodeURIComponent(projectId)}/connectors/flow-video`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function dispatchFlowMusicApi(
  projectId: string,
  payload: {
    episodeId?: string;
    prompt: string;
    lyrics?: string;
    durationSec?: number;
    async?: boolean;
  },
): Promise<{
  job: ExternalConnectorJob;
  savedCandidates?: BgmCandidate[];
  openedOnly?: boolean;
  message: string;
}> {
  return requestDriveJson(`/api/projects/${encodeURIComponent(projectId)}/connectors/flow-music`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function pullConnectorPageApi(
  projectId: string,
  payload: {
    episodeId?: string;
    connector: ExternalConnectorId;
    targetRole?: CoachTargetRole;
    targetEntityId?: string;
    variantId?: string;
    shotId?: string;
    stepNumber?: number;
    actionId?: string;
  },
): Promise<{
  connector: ExternalConnectorId;
  pulledImagesCount: number;
  pulledVideosCount: number;
  pulledTracksCount: number;
  pulledMarkdownLength: number;
  savedPaths: string[];
  message: string;
}> {
  return requestDriveJson(`/api/projects/${encodeURIComponent(projectId)}/connectors/pull`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function selectAssetCandidateApi(
  projectId: string,
  payload: {
    episodeId?: string;
    role: CoachTargetRole | 'shot_video' | 'episode_bgm';
    targetEntityId?: string;
    variantId?: string;
    shotId?: string;
    stepNumber?: number;
    actionId?: string;
    candidatePath?: string;
    candidateId?: string;
  },
): Promise<{
  ok: boolean;
  selectedPath?: string;
  bible: SeriesBible;
  storyboard: Storyboard;
  coachSession: GeminiCoachSession | null;
}> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestDriveJson<{
    ok: boolean;
    selectedPath?: string;
    bible: SeriesBible;
    storyboard: unknown;
    coachSession: unknown;
  }>(`/api/projects/${encodeURIComponent(projectId)}/candidates/select`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return {
    ok: raw.ok,
    selectedPath: raw.selectedPath,
    bible: raw.bible,
    storyboard: normalizeStoryboard(raw.storyboard, epId),
    coachSession: raw.coachSession
      ? normalizeGeminiCoachSession(raw.coachSession, projectId, epId)
      : null,
  };
}

export async function deleteAssetCandidateApi(
  projectId: string,
  payload: {
    episodeId?: string;
    role: CoachTargetRole | 'shot_video' | 'episode_bgm';
    targetEntityId?: string;
    variantId?: string;
    shotId?: string;
    stepNumber?: number;
    actionId?: string;
    candidateId?: string;
    candidatePath?: string;
  },
): Promise<{
  ok: boolean;
  deletedPath?: string;
  activePath?: string;
  bible: SeriesBible;
  storyboard: Storyboard;
  coachSession: GeminiCoachSession | null;
}> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestDriveJson<{
    ok: boolean;
    deletedPath?: string;
    activePath?: string;
    bible: SeriesBible;
    storyboard: unknown;
    coachSession: unknown;
  }>(`/api/projects/${encodeURIComponent(projectId)}/candidates/delete`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return {
    ok: raw.ok,
    deletedPath: raw.deletedPath,
    activePath: raw.activePath,
    bible: raw.bible,
    storyboard: normalizeStoryboard(raw.storyboard, epId),
    coachSession: raw.coachSession
      ? normalizeGeminiCoachSession(raw.coachSession, projectId, epId)
      : null,
  };
}

export async function resetCoachActionApi(
  projectId: string,
  payload: { episodeId?: string; actionId?: string },
): Promise<GeminiCoachSession | null> {
  const epId = payload.episodeId ?? 'ep01';
  const raw = await requestDriveJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/coach/reset-action`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
  if (!raw) return null;
  return normalizeGeminiCoachSession(raw, projectId, epId);
}

export async function updateEpisodeBgmSettingsApi(
  projectId: string,
  episodeId: string,
  payload: Partial<EpisodeBgmSettings>,
): Promise<Storyboard> {
  const raw = await requestDriveJson<unknown>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/bgm-settings`,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
  );
  return normalizeStoryboard(raw, episodeId);
}

import {
  detectHostEnv,
  getAgentHostName,
  hasAgentChatHost,
  isEmbeddedInCindy,
  type StageCutHostEnv,
} from '../../runtimeEnv';

export { detectHostEnv, getAgentHostName, hasAgentChatHost, isEmbeddedInCindy, type StageCutHostEnv };

export function isEmbeddedInAntigravity(): boolean {
  return detectHostEnv() === 'antigravity';
}

export interface AgentHostDispatchResult {
  ok: boolean;
  via?: 'active_chat' | 'background_conversation';
  conversationId?: string;
  title?: string;
  reason?: 'not_embedded' | 'no_conversation' | 'host_rejected' | 'timeout';
  error?: string;
}

export interface AgentHostDispatchOptions {
  openNewConversation?: boolean;
  title?: string;
}

async function dispatchViaLocalAntigravityApi(
  text: string,
  title?: string,
): Promise<AgentHostDispatchResult> {
  try {
    const res = await fetch('/api/antigravity/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: text, title }),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok && data.ok === true && typeof data.conversationId === 'string') {
      return {
        ok: true,
        via: 'background_conversation',
        conversationId: data.conversationId,
        title: typeof data.title === 'string' ? data.title : title,
      };
    }
    return {
      ok: false,
      reason: 'no_conversation',
      error: typeof data.error === 'string' ? data.error : `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      reason: 'host_rejected',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function dispatchInstructionToAgentHost(
  text: string,
  options?: boolean | AgentHostDispatchOptions,
): Promise<AgentHostDispatchResult> {
  const openNewConversation =
    typeof options === 'boolean' ? options : Boolean(options?.openNewConversation);
  const title = typeof options === 'object' ? options?.title : undefined;

  if (typeof window === 'undefined' || window.parent === window) {
    return { ok: false, reason: 'not_embedded' };
  }
  const env = detectHostEnv();
  if (env !== 'antigravity' && env !== 'cindy') {
    return { ok: false, reason: 'not_embedded' };
  }
  if (env === 'cindy') {
    try {
      window.parent.postMessage(
        {
          type: 'stagecut:host_send_message',
          host: 'cindy',
          text,
          openNewConversation,
        },
        '*',
      );
      return { ok: true, via: 'active_chat' };
    } catch {
      return { ok: false, reason: 'host_rejected' };
    }
  }

  const requestId = `agy_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const parentResult = await new Promise<AgentHostDispatchResult>((resolve) => {
    let settled = false;
    const finish = (result: AgentHostDispatchResult): void => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve(result);
    };

    const onMessage = (event: MessageEvent): void => {
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;
      if (data.type !== 'stagecut:agy_send_result' || data.requestId !== requestId) return;
      if (data.ok === true) {
        finish({
          ok: true,
          via:
            data.via === 'background_conversation' ? 'background_conversation' : 'active_chat',
          conversationId:
            typeof data.conversationId === 'string' ? data.conversationId : undefined,
          title: typeof data.title === 'string' ? data.title : title,
        });
      } else {
        const reason =
          data.reason === 'no_conversation' || data.reason === 'host_rejected'
            ? data.reason
            : 'host_rejected';
        finish({
          ok: false,
          reason,
          error: typeof data.error === 'string' ? data.error : undefined,
        });
      }
    };

    const timer = window.setTimeout(() => {
      finish({ ok: false, reason: 'timeout' });
    }, 1500);

    window.addEventListener('message', onMessage);
    try {
      window.parent.postMessage(
        {
          type: 'stagecut:agy_send_message',
          requestId,
          host: 'antigravity',
          text,
          title,
          openNewConversation,
        },
        '*',
      );
    } catch {
      finish({ ok: false, reason: 'host_rejected' });
    }
  });

  if (parentResult.ok) {
    return parentResult;
  }

  // Fallback directly to StageCut server's official Antigravity ConversationService endpoint
  // so left-sidebar full-page views work immediately even before reloading the outer app.html shell!
  const apiResult = await dispatchViaLocalAntigravityApi(text, title);
  if (apiResult.ok) {
    return apiResult;
  }
  return parentResult;
}

export function sendInstructionToAgentHost(text: string, openNewConversation = false): boolean {
  if (typeof window === 'undefined' || window.parent === window) {
    return false;
  }
  const env = detectHostEnv();
  if (env !== 'antigravity' && env !== 'cindy') {
    return false;
  }
  try {
    if (env === 'cindy') {
      window.parent.postMessage(
        {
          type: 'stagecut:host_send_message',
          host: 'cindy',
          text,
          openNewConversation,
        },
        '*',
      );
    } else {
      window.parent.postMessage(
        {
          type: 'stagecut:agy_send_message',
          host: 'antigravity',
          text,
          openNewConversation,
        },
        '*',
      );
    }
    return true;
  } catch {
    return false;
  }
}

export const sendInstructionToAntigravityHost = sendInstructionToAgentHost;

export function attachContextToAgentHost(label: string, text: string): boolean {
  if (typeof window === 'undefined' || window.parent === window) {
    return false;
  }
  const env = detectHostEnv();
  if (env !== 'antigravity' && env !== 'cindy') {
    return false;
  }
  try {
    if (env === 'cindy') {
      window.parent.postMessage(
        {
          type: 'stagecut:host_update_context',
          host: 'cindy',
          label,
          text,
        },
        '*',
      );
    } else {
      window.parent.postMessage(
        {
          type: 'stagecut:agy_update_context',
          host: 'antigravity',
          label,
          text,
        },
        '*',
      );
    }
    return true;
  } catch {
    return false;
  }
}

export const attachContextToAntigravityHost = attachContextToAgentHost;
