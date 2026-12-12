import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocket, type RawData, type WebSocketServer } from 'ws';
import type {
  CoachTargetRole,
  ConnectorServiceStatus,
  ExternalConnectorId,
  ExternalConnectorJob,
  ExternalConnectorJobKind,
  GeminiBridgeStatus,
  WsMessage,
} from '../../shared/types';
import type { ServerContext } from '../index';
import { getActiveSlotLease, subscribeActiveSlotLease } from './activeSlotService';
import { getExtensionDirPath } from './projectStore';

export interface GeminiAttachmentPayload {
  fileName: string;
  mimeType: string;
  dataBase64: string;
  localPath?: string;
}

export interface GeminiGeneratedImagePayload {
  mimeType: string;
  dataBase64: string;
  fileName?: string;
}

export interface GeneratedBinaryPayload {
  mimeType: string;
  dataBase64: string;
  fileName?: string;
  title?: string;
  durationSec?: number;
}

export interface SendPromptToGeminiWebOptions {
  projectId: string;
  episodeId: string;
  stepNumber: number;
  conversationUrl?: string;
  /** When true, strictly start/use a fresh Gemini chat tab rather than reusing an existing conversation thread. */
  newChat?: boolean;
  prompt: string;
  attachments?: GeminiAttachmentPayload[];
  expectImage?: boolean;
  timeoutMs?: number;
  onStreamDelta?: (delta: { markdown: string; conversationUrl?: string }) => void;
  onTurnComplete?: (result: GeminiWebTurnResult) => void | Promise<void>;
}

export interface GeminiWebTurnResult {
  markdown: string;
  conversationUrl?: string;
  imagesBase64: GeminiGeneratedImagePayload[];
}

export interface OpenFlowWithPromptOptions {
  projectId?: string;
  episodeId?: string;
  shotId?: string;
  prompt: string;
  aspectRatio?: string;
  attachments?: GeminiAttachmentPayload[];
  mode?: 'image' | 'video';
}

export interface FlowImageTurnResult {
  imagesBase64: GeminiGeneratedImagePayload[];
  openedOnly?: boolean;
  tabUrl?: string;
  message?: string;
}

export interface FlowVideoTurnResult {
  requestId: string;
  videosBase64: GeneratedBinaryPayload[];
  openedOnly?: boolean;
  tabUrl?: string;
  message?: string;
}

export interface FlowMusicTurnResult {
  tracksBase64: GeneratedBinaryPayload[];
  openedOnly?: boolean;
  tabUrl?: string;
  message?: string;
}

export interface PullPageAssetsResult {
  connector: ExternalConnectorId;
  markdown?: string;
  tabUrl?: string;
  imagesBase64: GeminiGeneratedImagePayload[];
  videosBase64: GeneratedBinaryPayload[];
  tracksBase64: GeneratedBinaryPayload[];
  colabState?: 'idle' | 'running' | 'completed' | 'error';
  message?: string;
}

export interface PassiveMediaCaptureEvent {
  connector: ExternalConnectorId;
  tabUrl?: string;
  /** v3: lease captured in the page at submit time (routes the capture to that slot). */
  leaseId?: string;
  imagesBase64: GeminiGeneratedImagePayload[];
  videosBase64: GeneratedBinaryPayload[];
  tracksBase64: GeneratedBinaryPayload[];
}

export interface NotebookLmAskResult {
  markdown: string;
  citations: string[];
  tabUrl?: string;
}

interface PendingPromptRpc {
  requestId: string;
  projectId: string;
  episodeId: string;
  stepNumber: number;
  timeoutMs: number;
  resolve: (value: GeminiWebTurnResult) => void;
  reject: (err: Error) => void;
  inactivityTimer: NodeJS.Timeout;
  hardTimer: NodeJS.Timeout;
  onStreamDelta?: (delta: { markdown: string; conversationUrl?: string }) => void;
  onTurnComplete?: (result: GeminiWebTurnResult) => void | Promise<void>;
}

interface PendingGenericRpc<T> {
  requestId: string;
  connector: ExternalConnectorId;
  timeoutMs: number;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  inactivityTimer: NodeJS.Timeout;
  hardTimer: NodeJS.Timeout;
  jobId?: string;
}

interface PendingSimpleRpc<T> {
  requestId: string;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export const CONNECTOR_DEFAULT_URLS: Record<ExternalConnectorId, string> = {
  flow: 'https://flow.google.com/',
  flow_music: 'https://www.flowmusic.app/?utm_source=flow',
  gemini: 'https://gemini.google.com/app',
  colab: 'https://colab.research.google.com/',
};

const CONNECTOR_LABELS_ZH: Record<ExternalConnectorId, string> = {
  flow: 'Google Flow 生图/视频',
  flow_music: 'Flow Music 配乐台',
  gemini: 'Gemini 副驾驶',
  colab: 'Google Colab 算力',
};

const attachedWss = new WeakSet<WebSocketServer>();
let activeContext: ServerContext | null = null;
let activeBridgeSocket: WebSocket | null = null;
let activeSocketHandshaked = false;
let pingIntervalTimer: NodeJS.Timeout | null = null;
let passiveMediaHandler: ((event: PassiveMediaCaptureEvent) => Promise<void> | void) | null = null;

const pendingPromptRpcs = new Map<string, PendingPromptRpc>();
const pendingFlowImageRpcs = new Map<string, PendingGenericRpc<FlowImageTurnResult>>();
const pendingFlowVideoRpcs = new Map<string, PendingGenericRpc<FlowVideoTurnResult>>();
const pendingFlowMusicRpcs = new Map<string, PendingGenericRpc<FlowMusicTurnResult>>();
const pendingPullRpcs = new Map<string, PendingGenericRpc<PullPageAssetsResult>>();
const pendingOpenGeminiRpcs = new Map<
  string,
  PendingSimpleRpc<{ ok: boolean; tabUrl?: string }>
>();
const pendingOpenConnectorRpcs = new Map<
  string,
  PendingSimpleRpc<{ ok: boolean; connector: ExternalConnectorId; tabUrl?: string; message?: string }>
>();
const pendingFlowRpcs = new Map<
  string,
  PendingSimpleRpc<{ ok: boolean; openedViaBridge: boolean; message?: string }>
>();
const pendingNotebookLmRpcs = new Map<string, PendingSimpleRpc<NotebookLmAskResult>>();

const connectorJobs = new Map<string, ExternalConnectorJob>();

let bridgeStatus: GeminiBridgeStatus = {
  connected: false,
  geminiTabOpen: false,
  geminiLoggedIn: false,
  geminiThinking: false,
  flowTabOpen: false,
  flowReady: false,
  flowMusicTabOpen: false,
  flowMusicReady: false,
  colabTabOpen: false,
  colabReady: false,
  colabRuntimeState: 'idle',
  extensionDirPath: getExtensionDirPath(),
  busy: false,
  updatedAt: new Date().toISOString(),
};

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function isConnectorId(val: unknown): val is ExternalConnectorId {
  return val === 'flow' || val === 'flow_music' || val === 'gemini' || val === 'colab';
}

function formatBridgeError(rawError: string): string {
  const trimmed = rawError.trim();
  if (!trimmed) {
    return '外联页面返回未知错误';
  }
  if (trimmed === 'GEMINI_NOT_LOGGED_IN' || trimmed.includes('GEMINI_NOT_LOGGED_IN')) {
    return 'GEMINI_NOT_LOGGED_IN: 请先在 Chrome/Edge 打开 gemini.google.com 并登录 Google 账号';
  }
  if (trimmed === 'FLOW_NOT_LOGGED_IN' || trimmed.includes('FLOW_NOT_LOGGED_IN')) {
    return '请先在浏览器打开 https://flow.google.com/ 登录 Google 账号后再试';
  }
  if (trimmed === 'FLOW_MUSIC_NOT_READY' || trimmed.includes('FLOW_MUSIC_NOT_READY')) {
    return '请先在浏览器打开 https://www.flowmusic.app/ 登录并进入创作台后再试';
  }
  return trimmed;
}

export function setPassiveMediaIngestHandler(
  handler: ((event: PassiveMediaCaptureEvent) => Promise<void> | void) | null,
): void {
  passiveMediaHandler = handler;
}

export function createConnectorJob(params: {
  connector: ExternalConnectorId;
  kind: ExternalConnectorJobKind;
  projectId: string;
  episodeId: string;
  stepNumber?: number;
  actionId?: string;
  targetRole?: CoachTargetRole;
  targetEntityId?: string;
  shotId?: string;
  title: string;
  progressText?: string;
}): ExternalConnectorJob {
  const nowIso = new Date().toISOString();
  const job: ExternalConnectorJob = {
    id: `cjob_${randomUUID().slice(0, 10)}`,
    connector: params.connector,
    kind: params.kind,
    status: 'running',
    projectId: params.projectId,
    episodeId: params.episodeId,
    stepNumber: params.stepNumber,
    actionId: params.actionId,
    targetRole: params.targetRole,
    targetEntityId: params.targetEntityId,
    shotId: params.shotId,
    title: params.title,
    progressText: params.progressText ?? '已下发至后台浏览器连接器…',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  connectorJobs.set(job.id, job);
  // Prune old completed/failed jobs above 32 entries
  if (connectorJobs.size > 32) {
    const sorted = Array.from(connectorJobs.values()).sort((a, b) =>
      a.updatedAt.localeCompare(b.updatedAt),
    );
    for (const old of sorted) {
      if (connectorJobs.size <= 24) break;
      if (old.status === 'completed' || old.status === 'failed') {
        connectorJobs.delete(old.id);
      }
    }
  }
  broadcastJobUpdate(job);
  broadcastBridgeStatus();
  return job;
}

export function updateConnectorJob(
  jobId: string,
  patch: Partial<Omit<ExternalConnectorJob, 'id' | 'createdAt'>>,
): ExternalConnectorJob | null {
  const existing = connectorJobs.get(jobId);
  if (!existing) return null;
  const updated: ExternalConnectorJob = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  connectorJobs.set(jobId, updated);
  broadcastJobUpdate(updated);
  broadcastBridgeStatus();
  return updated;
}

export function listConnectorJobs(projectId?: string): ExternalConnectorJob[] {
  const all = Array.from(connectorJobs.values()).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt),
  );
  if (!projectId) return all;
  return all.filter((j) => j.projectId === projectId);
}

function broadcastJobUpdate(job: ExternalConnectorJob): void {
  activeContext?.broadcastWs({
    type: 'connector:job_updated',
    projectId: job.projectId,
    episodeId: job.episodeId,
    shotId: job.shotId,
    message: job.progressText,
    payload: { job },
  });
}

function buildConnectorSummaryMap(connected: boolean): Record<ExternalConnectorId, ConnectorServiceStatus> {
  const jobs = Array.from(connectorJobs.values());
  const countActive = (c: ExternalConnectorId): number =>
    jobs.filter((j) => j.connector === c && (j.status === 'queued' || j.status === 'running' || j.status === 'thinking')).length;

  const flowCount = countActive('flow') + pendingFlowImageRpcs.size + pendingFlowVideoRpcs.size;
  const musicCount = countActive('flow_music') + pendingFlowMusicRpcs.size;
  const geminiCount = countActive('gemini') + pendingPromptRpcs.size;
  const colabCount =
    countActive('colab') + (bridgeStatus.colabRuntimeState === 'running' ? 1 : 0);

  return {
    flow: {
      id: 'flow',
      labelZh: CONNECTOR_LABELS_ZH.flow,
      url: bridgeStatus.flowActiveUrl || CONNECTOR_DEFAULT_URLS.flow,
      tabOpen: connected && Boolean(bridgeStatus.flowTabOpen),
      ready: connected && Boolean(bridgeStatus.flowReady || bridgeStatus.flowTabOpen),
      busy: flowCount > 0,
      activeTaskCount: flowCount,
      statusText: !connected
        ? '扩展未联机'
        : bridgeStatus.flowTabOpen
          ? flowCount > 0
            ? 'Flow 正在生成候选…'
            : '已就绪 (flow.google.com)'
          : '点击打开 flow.google.com',
    },
    flow_music: {
      id: 'flow_music',
      labelZh: CONNECTOR_LABELS_ZH.flow_music,
      url: bridgeStatus.flowMusicActiveUrl || CONNECTOR_DEFAULT_URLS.flow_music,
      tabOpen: connected && Boolean(bridgeStatus.flowMusicTabOpen),
      ready: connected && Boolean(bridgeStatus.flowMusicReady || bridgeStatus.flowMusicTabOpen),
      busy: musicCount > 0,
      activeTaskCount: musicCount,
      statusText: !connected
        ? '扩展未联机'
        : bridgeStatus.flowMusicTabOpen
          ? musicCount > 0
            ? '正在合成候选配乐…'
            : '已就绪 (flowmusic.app)'
          : '点击打开 flowmusic.app',
    },
    gemini: {
      id: 'gemini',
      labelZh: CONNECTOR_LABELS_ZH.gemini,
      url: bridgeStatus.activeConversationUrl || CONNECTOR_DEFAULT_URLS.gemini,
      tabOpen: connected && bridgeStatus.geminiTabOpen,
      ready: connected && bridgeStatus.geminiLoggedIn,
      busy: geminiCount > 0,
      activeTaskCount: geminiCount,
      statusText: !connected
        ? '扩展未联机'
        : bridgeStatus.geminiThinking
          ? 'Gemini 深度思考中…'
          : geminiCount > 0
            ? 'Gemini 正在输出…'
            : bridgeStatus.geminiLoggedIn
              ? '已联机就绪'
              : '点击打开并登录 Gemini',
    },
    colab: {
      id: 'colab',
      labelZh: CONNECTOR_LABELS_ZH.colab,
      url: bridgeStatus.colabActiveUrl || CONNECTOR_DEFAULT_URLS.colab,
      tabOpen: connected && Boolean(bridgeStatus.colabTabOpen),
      ready: connected && Boolean(bridgeStatus.colabReady || bridgeStatus.colabTabOpen),
      busy: colabCount > 0,
      activeTaskCount: colabCount,
      statusText: !connected
        ? '扩展未联机'
        : bridgeStatus.colabRuntimeState === 'running'
          ? 'Colab 算力运行中…'
          : bridgeStatus.colabTabOpen
            ? 'Colab 已打开'
            : '点击打开 Colab 精修',
    },
  };
}

export function isGeminiBridgeSocketRequest(request?: IncomingMessage): boolean {
  try {
    const urlObj = new URL(request?.url ?? '/ws', 'http://127.0.0.1:3210');
    const role = urlObj.searchParams.get('role');
    return role === 'gemini-bridge' || role === 'stagecut-connector';
  } catch {
    return false;
  }
}

export function getBridgeStatus(): GeminiBridgeStatus {
  const connected =
    bridgeStatus.connected &&
    activeBridgeSocket !== null &&
    activeBridgeSocket.readyState === WebSocket.OPEN;
  const connectors = buildConnectorSummaryMap(connected);
  const anyBusy =
    pendingPromptRpcs.size > 0 ||
    pendingFlowImageRpcs.size > 0 ||
    pendingFlowVideoRpcs.size > 0 ||
    pendingFlowMusicRpcs.size > 0;
  return {
    ...bridgeStatus,
    connected,
    busy: anyBusy,
    connectors,
    activeJobs: listConnectorJobs().slice(0, 12),
    activeSlotLease: getActiveSlotLease(),
    extensionDirPath: getExtensionDirPath(),
  };
}

let leaseSubscriptionInstalled = false;
function ensureLeaseSubscription(): void {
  if (leaseSubscriptionInstalled) return;
  leaseSubscriptionInstalled = true;
  subscribeActiveSlotLease((lease) => {
    sendRawToBridge({ type: 'server:active_slot', lease });
    broadcastBridgeStatus();
  });
}

export function isBridgeConnected(): boolean {
  return (
    bridgeStatus.connected &&
    activeBridgeSocket !== null &&
    activeBridgeSocket.readyState === WebSocket.OPEN
  );
}

export function broadcastServerWs(
  msg: Omit<WsMessage, 'timestamp'> & { timestamp?: string },
): void {
  activeContext?.broadcastWs(msg);
}

function broadcastBridgeStatus(): void {
  const snapshot = getBridgeStatus();
  const payload: Record<string, unknown> = { ...snapshot };
  activeContext?.broadcastWs({
    type: 'gemini:bridge_status',
    payload,
  });
}

function sendRawToBridge(payload: Record<string, unknown>): boolean {
  if (!activeBridgeSocket || activeBridgeSocket.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    activeBridgeSocket.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

type VideoReceipt = 'saving' | 'saved' | 'finished' | 'failed';
const videoReceipts = new Map<string, { status: VideoReceipt; time: number }>();

export function recordFlowVideoReceipt(requestId: string, status: VideoReceipt): void {
  const now = Date.now();
  for (const [id, receipt] of videoReceipts) {
    if (now - receipt.time > 15 * 60_000 || videoReceipts.size >= 512) videoReceipts.delete(id);
    else break;
  }
  videoReceipts.delete(requestId);
  videoReceipts.set(requestId, { status, time: now });
  if (status !== 'saving') sendRawToBridge({ type: 'server:flow_video_receipt', requestId, status });
}

function clearPromptRpcTimers(entry: { inactivityTimer: NodeJS.Timeout; hardTimer: NodeJS.Timeout }): void {
  clearTimeout(entry.inactivityTimer);
  clearTimeout(entry.hardTimer);
}

function rejectPendingRpcs(reason: string, keepVideoJobs = false): void {
  const err = new Error(reason);
  for (const [reqId, entry] of pendingPromptRpcs.entries()) {
    clearPromptRpcTimers(entry);
    pendingPromptRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingFlowImageRpcs.entries()) {
    clearPromptRpcTimers(entry);
    pendingFlowImageRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingFlowVideoRpcs.entries()) {
    if (keepVideoJobs) continue;
    clearPromptRpcTimers(entry);
    pendingFlowVideoRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingFlowMusicRpcs.entries()) {
    clearPromptRpcTimers(entry);
    pendingFlowMusicRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingPullRpcs.entries()) {
    clearPromptRpcTimers(entry);
    pendingPullRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingOpenGeminiRpcs.entries()) {
    clearTimeout(entry.timer);
    pendingOpenGeminiRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingOpenConnectorRpcs.entries()) {
    clearTimeout(entry.timer);
    pendingOpenConnectorRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingFlowRpcs.entries()) {
    clearTimeout(entry.timer);
    pendingFlowRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingNotebookLmRpcs.entries()) {
    clearTimeout(entry.timer);
    pendingNotebookLmRpcs.delete(reqId);
    entry.reject(err);
  }
}

function parseImagesArray(raw: unknown): GeminiGeneratedImagePayload[] {
  if (!Array.isArray(raw)) return [];
  const result: GeminiGeneratedImagePayload[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const mimeType = asOptionalString(item.mimeType) ?? 'image/png';
    const dataBase64 = asOptionalString(item.dataBase64);
    const fileName = asOptionalString(item.fileName);
    if (dataBase64) {
      result.push({ mimeType, dataBase64, fileName });
    }
  }
  return result;
}

function parseBinariesArray(raw: unknown, defaultMime: string): GeneratedBinaryPayload[] {
  if (!Array.isArray(raw)) return [];
  const result: GeneratedBinaryPayload[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const mimeType = asOptionalString(item.mimeType) ?? defaultMime;
    const dataBase64 = asOptionalString(item.dataBase64);
    if (!dataBase64) continue;
    result.push({
      mimeType,
      dataBase64,
      fileName: asOptionalString(item.fileName),
      title: asOptionalString(item.title),
      durationSec:
        typeof item.durationSec === 'number' && Number.isFinite(item.durationSec)
          ? item.durationSec
          : undefined,
    });
  }
  return result;
}

function scheduleInactivityTimer(entry: PendingPromptRpc): NodeJS.Timeout {
  const timer = setTimeout(() => {
    const active = pendingPromptRpcs.get(entry.requestId);
    if (!active) return;
    clearPromptRpcTimers(active);
    pendingPromptRpcs.delete(entry.requestId);
    bridgeStatus = {
      ...bridgeStatus,
      geminiThinking: false,
      busy: pendingPromptRpcs.size > 0,
      lastError: '网页 Gemini 静默等待超时，可点击「吸取当前页结果」直接拉取已生成内容。',
      updatedAt: new Date().toISOString(),
    };
    broadcastBridgeStatus();
    active.reject(new Error(bridgeStatus.lastError));
  }, entry.timeoutMs);
  timer.unref?.();
  return timer;
}

function scheduleGenericInactivityTimer<T>(
  map: Map<string, PendingGenericRpc<T>>,
  entry: PendingGenericRpc<T>,
  timeoutLabel: string,
): NodeJS.Timeout {
  const timer = setTimeout(() => {
    const active = map.get(entry.requestId);
    if (!active) return;
    clearPromptRpcTimers(active);
    map.delete(entry.requestId);
    if (active.jobId) {
      updateConnectorJob(active.jobId, {
        status: 'failed',
        progressText: timeoutLabel,
        errorMessage: timeoutLabel,
      });
    }
    broadcastBridgeStatus();
    active.reject(new Error(timeoutLabel));
  }, entry.timeoutMs);
  timer.unref?.();
  return timer;
}

function refreshRpcInactivityById(requestId: string, statusText?: string, isThinking?: boolean): void {
  const promptEntry = pendingPromptRpcs.get(requestId);
  if (promptEntry) {
    clearTimeout(promptEntry.inactivityTimer);
    promptEntry.inactivityTimer = scheduleInactivityTimer(promptEntry);
    bridgeStatus = {
      ...bridgeStatus,
      geminiThinking: Boolean(isThinking),
      updatedAt: new Date().toISOString(),
    };
    broadcastBridgeStatus();
  }

  const refreshMap = <T>(map: Map<string, PendingGenericRpc<T>>, label: string): void => {
    const item = map.get(requestId);
    if (!item) return;
    clearTimeout(item.inactivityTimer);
    item.inactivityTimer = scheduleGenericInactivityTimer(map, item, label);
    if (item.jobId && statusText) {
      updateConnectorJob(item.jobId, {
        status: isThinking ? 'thinking' : 'running',
        progressText: statusText,
      });
    }
  };

  refreshMap(pendingFlowImageRpcs, 'Flow 生图等待超时，可在候选栏点击「吸取 Flow 页面新图」直接拉回');
  refreshMap(pendingFlowVideoRpcs, 'Flow 视频渲染耗时较长，完成后将自动回传或可点击吸取');
  refreshMap(pendingFlowMusicRpcs, 'Flow Music 配乐合成等待超时，可点击「吸取页面音轨」直接拉回');
}

function applyIncomingBridgeStateFields(parsed: Record<string, unknown>, clearError = false): void {
  const colabStateRaw = asOptionalString(parsed.colabRuntimeState);
  const colabRuntimeState: GeminiBridgeStatus['colabRuntimeState'] =
    colabStateRaw === 'running' || colabStateRaw === 'completed' || colabStateRaw === 'error'
      ? colabStateRaw
      : colabStateRaw === 'idle'
        ? 'idle'
        : bridgeStatus.colabRuntimeState;

  bridgeStatus = {
    ...bridgeStatus,
    connected: true,
    extensionVersion:
      asOptionalString(parsed.version) ??
      asOptionalString(parsed.extensionVersion) ??
      bridgeStatus.extensionVersion,
    geminiTabOpen:
      typeof parsed.geminiTabOpen === 'boolean' ? parsed.geminiTabOpen : bridgeStatus.geminiTabOpen,
    geminiLoggedIn:
      typeof parsed.geminiLoggedIn === 'boolean'
        ? parsed.geminiLoggedIn
        : bridgeStatus.geminiLoggedIn,
    geminiThinking:
      typeof parsed.geminiThinking === 'boolean'
        ? parsed.geminiThinking
        : bridgeStatus.geminiThinking,
    activeConversationUrl:
      asOptionalString(parsed.activeConversationUrl) ?? bridgeStatus.activeConversationUrl,
    flowTabOpen:
      typeof parsed.flowTabOpen === 'boolean' ? parsed.flowTabOpen : bridgeStatus.flowTabOpen,
    flowReady: typeof parsed.flowReady === 'boolean' ? parsed.flowReady : bridgeStatus.flowReady,
    flowActiveUrl: asOptionalString(parsed.flowActiveUrl) ?? bridgeStatus.flowActiveUrl,
    flowMusicTabOpen:
      typeof parsed.flowMusicTabOpen === 'boolean'
        ? parsed.flowMusicTabOpen
        : bridgeStatus.flowMusicTabOpen,
    flowMusicReady:
      typeof parsed.flowMusicReady === 'boolean'
        ? parsed.flowMusicReady
        : bridgeStatus.flowMusicReady,
    flowMusicActiveUrl:
      asOptionalString(parsed.flowMusicActiveUrl) ?? bridgeStatus.flowMusicActiveUrl,
    colabTabOpen:
      typeof parsed.colabTabOpen === 'boolean' ? parsed.colabTabOpen : bridgeStatus.colabTabOpen,
    colabReady:
      typeof parsed.colabReady === 'boolean' ? parsed.colabReady : bridgeStatus.colabReady,
    colabActiveUrl: asOptionalString(parsed.colabActiveUrl) ?? bridgeStatus.colabActiveUrl,
    colabRuntimeState,
    notebookLmTabOpen:
      typeof parsed.notebookLmTabOpen === 'boolean'
        ? parsed.notebookLmTabOpen
        : bridgeStatus.notebookLmTabOpen,
    notebookLmReady:
      typeof parsed.notebookLmReady === 'boolean'
        ? parsed.notebookLmReady
        : bridgeStatus.notebookLmReady,
    lastError: clearError
      ? undefined
      : typeof parsed.error === 'string' && parsed.error.trim()
        ? formatBridgeError(parsed.error)
        : typeof parsed.lastError === 'string'
          ? parsed.lastError.trim() || undefined
          : bridgeStatus.lastError,
    updatedAt: new Date().toISOString(),
  };
}

function handleBridgeMessage(rawData: RawData): void {
  let text = '';
  if (typeof rawData === 'string') {
    text = rawData;
  } else if (Buffer.isBuffer(rawData)) {
    text = rawData.toString('utf8');
  } else if (Array.isArray(rawData)) {
    text = Buffer.concat(rawData).toString('utf8');
  } else {
    text = Buffer.from(rawData).toString('utf8');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;

  const msgType = asOptionalString(parsed.type);
  if (!msgType) return;

  if (msgType === 'bridge:hello') {
    activeSocketHandshaked = true;
    applyIncomingBridgeStateFields(parsed, true);
    broadcastBridgeStatus();
    // Re-arm the page-side catcher with the live slot after every (re)connect.
    sendRawToBridge({ type: 'server:active_slot', lease: getActiveSlotLease() });
    return;
  }

  if (msgType === 'bridge:notebooklm_done') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingNotebookLmRpcs.get(requestId) : undefined;
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingNotebookLmRpcs.delete(requestId);
    const errMsg = asOptionalString(parsed.error);
    if (parsed.ok === false) {
      pending.reject(new Error(errMsg ?? 'NotebookLM 没有返回回答'));
      return;
    }
    bridgeStatus = {
      ...bridgeStatus,
      notebookLmTabOpen: true,
      notebookLmReady: true,
      updatedAt: new Date().toISOString(),
    };
    broadcastBridgeStatus();
    pending.resolve({
      markdown: typeof parsed.markdown === 'string' ? parsed.markdown : '',
      citations: Array.isArray(parsed.citations)
        ? parsed.citations.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        : [],
      tabUrl: asOptionalString(parsed.tabUrl),
    });
    return;
  }

  if (msgType === 'bridge:state_update' || msgType === 'bridge:pong') {
    // Do not accept version/login state from a freshly opened socket before its own bridge:hello handshake.
    if (!activeSocketHandshaked) return;
    applyIncomingBridgeStateFields(parsed, false);
    broadcastBridgeStatus();
    return;
  }

  if (msgType === 'bridge:thinking_heartbeat' || msgType === 'bridge:job_progress') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const statusText = asOptionalString(parsed.statusText) ?? asOptionalString(parsed.message);
    const thinking = parsed.thinking === true || msgType === 'bridge:thinking_heartbeat';
    const conversationUrl = asOptionalString(parsed.conversationUrl);
    if (conversationUrl) {
      bridgeStatus = {
        ...bridgeStatus,
        activeConversationUrl: conversationUrl,
        updatedAt: new Date().toISOString(),
      };
      const pending = requestId ? pendingPromptRpcs.get(requestId) : undefined;
      pending?.onStreamDelta?.({ markdown: '', conversationUrl });
    }
    if (requestId) {
      refreshRpcInactivityById(requestId, statusText, thinking);
    }
    return;
  }

  if (msgType === 'bridge:stream_delta') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingPromptRpcs.get(requestId) : undefined;
    const projectId = asOptionalString(parsed.projectId) ?? pending?.projectId;
    const episodeId = asOptionalString(parsed.episodeId) ?? pending?.episodeId;
    const stepNumber =
      typeof parsed.stepNumber === 'number' && Number.isFinite(parsed.stepNumber)
        ? parsed.stepNumber
        : pending?.stepNumber ?? 1;
    const markdown =
      typeof parsed.markdownSoFar === 'string'
        ? parsed.markdownSoFar
        : typeof parsed.markdown === 'string'
          ? parsed.markdown
          : '';
    const conversationUrl = asOptionalString(parsed.conversationUrl);

    bridgeStatus = {
      ...bridgeStatus,
      geminiThinking: false,
      activeConversationUrl: conversationUrl ?? bridgeStatus.activeConversationUrl,
      updatedAt: new Date().toISOString(),
    };

    if (pending) {
      clearTimeout(pending.inactivityTimer);
      pending.inactivityTimer = scheduleInactivityTimer(pending);
      pending.onStreamDelta?.({ markdown, conversationUrl });
    }

    activeContext?.broadcastWs({
      type: 'gemini:stream_chunk',
      projectId,
      episodeId,
      payload: {
        requestId,
        stepNumber,
        markdown,
        conversationUrl,
      },
    });
    return;
  }

  if (msgType === 'bridge:turn_complete') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingPromptRpcs.get(requestId) : undefined;
    const markdown = typeof parsed.markdown === 'string' ? parsed.markdown : '';
    const conversationUrl = asOptionalString(parsed.conversationUrl);
    const imagesBase64 = parseImagesArray(parsed.imagesBase64);

    if (pending) {
      clearPromptRpcTimers(pending);
      pendingPromptRpcs.delete(requestId);
    }

    bridgeStatus = {
      ...bridgeStatus,
      geminiTabOpen: true,
      geminiLoggedIn: true,
      geminiThinking: false,
      activeConversationUrl: conversationUrl ?? bridgeStatus.activeConversationUrl,
      busy: pendingPromptRpcs.size > 0,
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    };
    broadcastBridgeStatus();

    const result: GeminiWebTurnResult = {
      markdown,
      conversationUrl,
      imagesBase64,
    };

    if (pending) {
      if (pending.onTurnComplete) {
        void Promise.resolve(pending.onTurnComplete(result))
          .then(() => pending.resolve(result))
          .catch((err: unknown) => {
            pending.reject(err instanceof Error ? err : new Error(String(err)));
          });
      } else {
        pending.resolve(result);
      }
    }
    return;
  }

  if (msgType === 'bridge:turn_error') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingPromptRpcs.get(requestId) : undefined;
    const rawError =
      asOptionalString(parsed.error) ?? asOptionalString(parsed.message) ?? '网页生成失败';
    const friendlyError = formatBridgeError(rawError);

    if (pending) {
      clearPromptRpcTimers(pending);
      pendingPromptRpcs.delete(requestId);
    }

    bridgeStatus = {
      ...bridgeStatus,
      geminiLoggedIn:
        rawError === 'GEMINI_NOT_LOGGED_IN' ? false : bridgeStatus.geminiLoggedIn,
      geminiThinking: false,
      busy: pendingPromptRpcs.size > 0,
      lastError: friendlyError,
      updatedAt: new Date().toISOString(),
    };
    broadcastBridgeStatus();

    if (pending) {
      pending.reject(new Error(friendlyError));
    }
    return;
  }

  if (msgType === 'bridge:flow_images_done') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingFlowImageRpcs.get(requestId) : undefined;
    if (pending) {
      clearPromptRpcTimers(pending);
      pendingFlowImageRpcs.delete(requestId);
      const errMsg = asOptionalString(parsed.error);
      if (parsed.ok === false && errMsg) {
        const formatted = formatBridgeError(errMsg);
        if (pending.jobId) {
          updateConnectorJob(pending.jobId, {
            status: 'failed',
            progressText: formatted,
            errorMessage: formatted,
          });
        }
        pending.reject(new Error(formatted));
      } else {
        const imagesBase64 = parseImagesArray(parsed.imagesBase64);
        bridgeStatus = {
          ...bridgeStatus,
          flowTabOpen: true,
          flowReady: true,
          flowActiveUrl: asOptionalString(parsed.tabUrl) ?? bridgeStatus.flowActiveUrl,
          updatedAt: new Date().toISOString(),
        };
        broadcastBridgeStatus();
        pending.resolve({
          imagesBase64,
          openedOnly: parsed.openedOnly === true,
          tabUrl: asOptionalString(parsed.tabUrl),
          message: asOptionalString(parsed.message),
        });
      }
    }
    return;
  }

  if (msgType === 'bridge:flow_video_done') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingFlowVideoRpcs.get(requestId) : undefined;
    if (!pending) {
      const status = videoReceipts.get(requestId)?.status ?? 'expired';
      sendRawToBridge({ type: 'server:flow_video_receipt', requestId, status });
      return;
    }
    clearPromptRpcTimers(pending);
    pendingFlowVideoRpcs.delete(requestId);
    const errMsg = asOptionalString(parsed.error);
    if (parsed.ok === false) {
      recordFlowVideoReceipt(requestId, 'failed');
      const formatted = formatBridgeError(errMsg || 'Flow 视频生成失败');
      if (pending.jobId) {
        updateConnectorJob(pending.jobId, {
          status: 'failed',
          progressText: formatted,
          errorMessage: formatted,
        });
      }
      pending.reject(new Error(formatted));
    } else {
      const videosBase64 = parseBinariesArray(parsed.videosBase64, 'video/mp4');
      if (!videosBase64.length && parsed.openedOnly !== true) {
        recordFlowVideoReceipt(requestId, 'failed');
        pending.reject(new Error('扩展没有回传视频数据，请从原镜头吸取页面素材。'));
        return;
      }
      bridgeStatus = {
        ...bridgeStatus,
        flowTabOpen: true,
        flowReady: true,
        flowActiveUrl: asOptionalString(parsed.tabUrl) ?? bridgeStatus.flowActiveUrl,
        updatedAt: new Date().toISOString(),
      };
      broadcastBridgeStatus();
      recordFlowVideoReceipt(requestId, videosBase64.length ? 'saving' : 'finished');
      pending.resolve({
        requestId,
        videosBase64,
        openedOnly: parsed.openedOnly === true,
        tabUrl: asOptionalString(parsed.tabUrl),
        message: asOptionalString(parsed.message),
      });
    }
    return;
  }

  if (msgType === 'bridge:flow_music_done') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingFlowMusicRpcs.get(requestId) : undefined;
    if (pending) {
      clearPromptRpcTimers(pending);
      pendingFlowMusicRpcs.delete(requestId);
      const errMsg = asOptionalString(parsed.error);
      if (parsed.ok === false && errMsg) {
        const formatted = formatBridgeError(errMsg);
        if (pending.jobId) {
          updateConnectorJob(pending.jobId, {
            status: 'failed',
            progressText: formatted,
            errorMessage: formatted,
          });
        }
        pending.reject(new Error(formatted));
      } else {
        const tracksBase64 = parseBinariesArray(parsed.tracksBase64, 'audio/mpeg');
        bridgeStatus = {
          ...bridgeStatus,
          flowMusicTabOpen: true,
          flowMusicReady: true,
          flowMusicActiveUrl: asOptionalString(parsed.tabUrl) ?? bridgeStatus.flowMusicActiveUrl,
          updatedAt: new Date().toISOString(),
        };
        broadcastBridgeStatus();
        pending.resolve({
          tracksBase64,
          openedOnly: parsed.openedOnly === true,
          tabUrl: asOptionalString(parsed.tabUrl),
          message: asOptionalString(parsed.message),
        });
      }
    }
    return;
  }

  if (msgType === 'bridge:pull_assets_done') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingPullRpcs.get(requestId) : undefined;
    if (pending) {
      clearPromptRpcTimers(pending);
      pendingPullRpcs.delete(requestId);
      const errMsg = asOptionalString(parsed.error);
      if (parsed.ok === false && errMsg) {
        pending.reject(new Error(formatBridgeError(errMsg)));
      } else {
        const connector: ExternalConnectorId = isConnectorId(parsed.connector)
          ? parsed.connector
          : pending.connector;
        const colabRaw = asOptionalString(parsed.colabState);
        const colabState =
          colabRaw === 'running' || colabRaw === 'completed' || colabRaw === 'error'
            ? colabRaw
            : colabRaw === 'idle'
              ? 'idle'
              : undefined;
        pending.resolve({
          connector,
          markdown: typeof parsed.markdown === 'string' ? parsed.markdown : undefined,
          tabUrl: asOptionalString(parsed.tabUrl),
          imagesBase64: parseImagesArray(parsed.imagesBase64),
          videosBase64: parseBinariesArray(parsed.videosBase64, 'video/mp4'),
          tracksBase64: parseBinariesArray(parsed.tracksBase64, 'audio/mpeg'),
          colabState,
          message: asOptionalString(parsed.message),
        });
      }
    }
    return;
  }

  if (msgType === 'bridge:passive_media_captured') {
    const connector: ExternalConnectorId = isConnectorId(parsed.connector)
      ? parsed.connector
      : 'flow';
    const imagesBase64 = parseImagesArray(parsed.imagesBase64);
    const videosBase64 = parseBinariesArray(parsed.videosBase64, 'video/mp4');
    const tracksBase64 = parseBinariesArray(parsed.tracksBase64, 'audio/mpeg');
    if (
      passiveMediaHandler &&
      (imagesBase64.length > 0 || videosBase64.length > 0 || tracksBase64.length > 0)
    ) {
      void Promise.resolve(
        passiveMediaHandler({
          connector,
          tabUrl: asOptionalString(parsed.tabUrl),
          leaseId: asOptionalString(parsed.leaseId),
          imagesBase64,
          videosBase64,
          tracksBase64,
        }),
      ).catch(() => undefined);
    }
    return;
  }

  if (msgType === 'bridge:open_gemini_done') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingOpenGeminiRpcs.get(requestId) : undefined;
    const tabUrl = asOptionalString(parsed.tabUrl);
    if (tabUrl) {
      bridgeStatus = {
        ...bridgeStatus,
        geminiTabOpen: true,
        activeConversationUrl: tabUrl,
        updatedAt: new Date().toISOString(),
      };
      broadcastBridgeStatus();
    }
    if (pending) {
      clearTimeout(pending.timer);
      pendingOpenGeminiRpcs.delete(requestId);
      pending.resolve({
        ok: parsed.ok !== false,
        tabUrl,
      });
    }
    return;
  }

  if (msgType === 'bridge:open_connector_done') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingOpenConnectorRpcs.get(requestId) : undefined;
    const connector: ExternalConnectorId = isConnectorId(parsed.connector)
      ? parsed.connector
      : 'flow';
    const tabUrl = asOptionalString(parsed.tabUrl) ?? CONNECTOR_DEFAULT_URLS[connector];
    applyIncomingBridgeStateFields(parsed);
    broadcastBridgeStatus();
    if (pending) {
      clearTimeout(pending.timer);
      pendingOpenConnectorRpcs.delete(requestId);
      pending.resolve({
        ok: parsed.ok !== false,
        connector,
        tabUrl,
        message: asOptionalString(parsed.message),
      });
    }
    return;
  }

  if (msgType === 'bridge:flow_done') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingFlowRpcs.get(requestId) : undefined;
    const ok = parsed.ok !== false;
    const injected = parsed.injected === true;
    const rawErr = asOptionalString(parsed.error);
    const message =
      asOptionalString(parsed.message) ??
      (rawErr
        ? `已打开 Google Flow (flow.google.com)，但自动填入未完成：${rawErr}`
        : injected
          ? '已切换至 Google Flow (flow.google.com) 并自动填入提示词。'
          : '已打开 Google Flow (flow.google.com)，可直接粘贴提示词生成。');

    if (pending) {
      clearTimeout(pending.timer);
      pendingFlowRpcs.delete(requestId);
      pending.resolve({
        ok,
        openedViaBridge: true,
        message,
      });
    }
  }
}

export function attachGeminiBridgeHub(ctx: ServerContext): void {
  activeContext = ctx;
  ensureLeaseSubscription();
  if (attachedWss.has(ctx.wss)) {
    return;
  }
  attachedWss.add(ctx.wss);

  ctx.wss.on('connection', (socket, request) => {
    if (!isGeminiBridgeSocketRequest(request)) {
      return;
    }

    const previousSocket = activeBridgeSocket;
    activeBridgeSocket = socket;
    activeSocketHandshaked = false;
    if (
      previousSocket &&
      previousSocket !== socket &&
      previousSocket.readyState === WebSocket.OPEN
    ) {
      try {
        previousSocket.close(1000, 'Replaced by newer StageCut connector socket');
      } catch {
        // ignore close failure on superseded socket
      }
    }

    // Reset connection-scoped extension version & login/tab claims until THIS socket sends bridge:hello.
    bridgeStatus = {
      ...bridgeStatus,
      connected: true,
      extensionVersion: undefined,
      geminiTabOpen: false,
      geminiLoggedIn: false,
      geminiThinking: false,
      activeConversationUrl: undefined,
      flowTabOpen: false,
      flowReady: false,
      flowActiveUrl: undefined,
      flowMusicTabOpen: false,
      flowMusicReady: false,
      flowMusicActiveUrl: undefined,
      colabTabOpen: false,
      colabReady: false,
      colabActiveUrl: undefined,
      colabRuntimeState: 'idle',
      notebookLmTabOpen: false,
      notebookLmReady: false,
      busy: pendingPromptRpcs.size > 0,
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    };
    broadcastBridgeStatus();

    socket.on('message', (data) => {
      if (socket !== activeBridgeSocket) return;
      handleBridgeMessage(data);
    });

    socket.on('close', () => {
      if (socket !== activeBridgeSocket) return;
      activeBridgeSocket = null;
      activeSocketHandshaked = false;
      bridgeStatus = {
        ...bridgeStatus,
        connected: false,
        geminiThinking: false,
        busy: false,
        updatedAt: new Date().toISOString(),
      };
      rejectPendingRpcs('浏览器外联扩展已断开连接，请确认 Chrome/Edge 扩展处于启用状态。', true);
      for (const video of pendingFlowVideoRpcs.values()) {
        if (video.jobId) updateConnectorJob(video.jobId, { progressText: '正在等待扩展重连，视频继续按原镜号接收。' });
      }
      broadcastBridgeStatus();
    });

    socket.on('error', (err) => {
      if (socket !== activeBridgeSocket) return;
      bridgeStatus = {
        ...bridgeStatus,
        lastError: err.message,
        updatedAt: new Date().toISOString(),
      };
      broadcastBridgeStatus();
    });
  });

  if (pingIntervalTimer) {
    clearInterval(pingIntervalTimer);
  }
  pingIntervalTimer = setInterval(() => {
    if (activeBridgeSocket && activeBridgeSocket.readyState === WebSocket.OPEN) {
      sendRawToBridge({ type: 'server:ping', timestamp: new Date().toISOString() });
    }
  }, 20_000);
  pingIntervalTimer.unref?.();

  ctx.registerCleanup?.(() => {
    shutdownGeminiBridgeHub();
  });

  ctx.httpServer.once('close', () => {
    shutdownGeminiBridgeHub();
  });
}

export function shutdownGeminiBridgeHub(): void {
  if (pingIntervalTimer) {
    clearInterval(pingIntervalTimer);
    pingIntervalTimer = null;
  }
  rejectPendingRpcs('StageCut server shutting down');
  videoReceipts.clear();
  if (activeBridgeSocket) {
    try {
      activeBridgeSocket.terminate();
    } catch {
      // Ignore socket close error during shutdown
    }
    activeBridgeSocket = null;
  }
  activeSocketHandshaked = false;
  activeContext = null;
  bridgeStatus = {
    ...bridgeStatus,
    connected: false,
    busy: false,
    updatedAt: new Date().toISOString(),
  };
}

export const MIN_ISOLATED_NEW_CHAT_EXT_VERSION = '2.3.8';

export function supportsIsolatedNewChat(version?: string): boolean {
  if (!version) return false;
  const match = version.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major !== 2) return major > 2;
  if (minor !== 3) return minor > 3;
  return patch >= 8;
}

export async function sendPromptToGeminiWeb(
  opts: SendPromptToGeminiWebOptions,
): Promise<GeminiWebTurnResult> {
  if (!isBridgeConnected()) {
    throw new Error(
      '浏览器外联扩展尚未联机。请加载 extensions/stagecut-gemini-bridge 并确保状态绿灯。',
    );
  }

  if (opts.newChat && !supportsIsolatedNewChat(bridgeStatus.extensionVersion)) {
    throw new Error(
      `GEMINI_EXTENSION_OUTDATED: 当前浏览器扩展版本（${bridgeStatus.extensionVersion || '未知'}）不支持新对话强隔离，请重新加载 extensions/stagecut-gemini-bridge（>= ${MIN_ISOLATED_NEW_CHAT_EXT_VERSION}）以防串入其他项目会话。`,
    );
  }

  if (pendingPromptRpcs.size > 0) {
    throw new Error('网页 Gemini 正在处理上一条指令，您可以先在工作台编辑其他卡片或直接吸取页面现成内容。');
  }

  const requestId = randomUUID();
  // Generous inactivity window (continuously refreshed by Thinking heartbeats & live stream chunks)
  // plus a 15-minute hard ceiling so deep-thinking Ultra/Carbon models are never cut off mid-stream.
  const timeoutMs = Math.max(20_000, opts.timeoutMs ?? (opts.expectImage ? 180_000 : 120_000));
  const hardTimeoutMs = Math.max(timeoutMs * 6, 900_000);

  return new Promise<GeminiWebTurnResult>((resolve, reject) => {
    const hardTimer = setTimeout(() => {
      const entry = pendingPromptRpcs.get(requestId);
      if (!entry) return;
      clearPromptRpcTimers(entry);
      pendingPromptRpcs.delete(requestId);
      bridgeStatus = {
        ...bridgeStatus,
        geminiThinking: false,
        busy: pendingPromptRpcs.size > 0,
        lastError: '网页 Gemini 思考时间超过上限，可点击「吸取当前页结果」拉回已生成内容。',
        updatedAt: new Date().toISOString(),
      };
      broadcastBridgeStatus();
      entry.reject(new Error(bridgeStatus.lastError));
    }, hardTimeoutMs);
    hardTimer.unref?.();

    const entry: PendingPromptRpc = {
      requestId,
      projectId: opts.projectId,
      episodeId: opts.episodeId,
      stepNumber: opts.stepNumber,
      timeoutMs,
      resolve,
      reject,
      inactivityTimer: setTimeout(() => undefined, timeoutMs),
      hardTimer,
      onStreamDelta: opts.onStreamDelta,
      onTurnComplete: opts.onTurnComplete,
    };
    clearTimeout(entry.inactivityTimer);
    entry.inactivityTimer = scheduleInactivityTimer(entry);

    pendingPromptRpcs.set(requestId, entry);
    bridgeStatus = {
      ...bridgeStatus,
      busy: true,
      lastError: undefined,
      updatedAt: new Date().toISOString(),
    };
    broadcastBridgeStatus();

    const sent = sendRawToBridge({
      type: 'server:send_prompt',
      requestId,
      projectId: opts.projectId,
      episodeId: opts.episodeId,
      stepNumber: opts.stepNumber,
      conversationUrl: opts.newChat ? undefined : opts.conversationUrl,
      newChat: Boolean(opts.newChat),
      prompt: opts.prompt,
      attachments: opts.attachments ?? [],
      expectImage: Boolean(opts.expectImage),
    });

    if (!sent) {
      clearPromptRpcTimers(entry);
      pendingPromptRpcs.delete(requestId);
      bridgeStatus = {
        ...bridgeStatus,
        connected: false,
        busy: pendingPromptRpcs.size > 0,
        lastError: '向扩展发送指令失败，WebSocket 连接已中断。',
        updatedAt: new Date().toISOString(),
      };
      broadcastBridgeStatus();
      reject(new Error(bridgeStatus.lastError));
    }
  });
}

export async function openConnectorTab(
  connector: ExternalConnectorId,
  targetUrl?: string,
): Promise<{ ok: boolean; connector: ExternalConnectorId; tabUrl: string; openedViaBridge: boolean }> {
  const resolvedUrl = targetUrl?.trim() || CONNECTOR_DEFAULT_URLS[connector];
  if (connector === 'gemini') {
    const gemRes = await openGeminiWebTab(resolvedUrl);
    return {
      ok: gemRes.ok,
      connector: 'gemini',
      tabUrl: gemRes.tabUrl ?? resolvedUrl,
      openedViaBridge: gemRes.ok,
    };
  }

  if (!isBridgeConnected()) {
    return {
      ok: true,
      connector,
      tabUrl: resolvedUrl,
      openedViaBridge: false,
    };
  }

  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingOpenConnectorRpcs.delete(requestId);
      resolve({
        ok: true,
        connector,
        tabUrl: resolvedUrl,
        openedViaBridge: false,
      });
    }, 10_000);
    timer.unref?.();

    pendingOpenConnectorRpcs.set(requestId, {
      requestId,
      resolve: (res) =>
        resolve({
          ok: res.ok,
          connector: res.connector,
          tabUrl: res.tabUrl ?? resolvedUrl,
          openedViaBridge: res.ok,
        }),
      reject,
      timer,
    });

    const sent = sendRawToBridge({
      type: 'server:open_connector',
      requestId,
      connector,
      targetUrl: resolvedUrl,
    });
    if (!sent) {
      clearTimeout(timer);
      pendingOpenConnectorRpcs.delete(requestId);
      resolve({
        ok: true,
        connector,
        tabUrl: resolvedUrl,
        openedViaBridge: false,
      });
    }
  });
}

export async function openGeminiWebTab(
  conversationUrl?: string,
): Promise<{ ok: boolean; tabUrl?: string }> {
  const targetUrl = conversationUrl?.trim() || CONNECTOR_DEFAULT_URLS.gemini;
  if (!isBridgeConnected()) {
    return {
      ok: false,
      tabUrl: targetUrl,
    };
  }

  const requestId = randomUUID();
  return new Promise<{ ok: boolean; tabUrl?: string }>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingOpenGeminiRpcs.delete(requestId);
      resolve({ ok: false, tabUrl: targetUrl });
    }, 10_000);
    timer.unref?.();

    pendingOpenGeminiRpcs.set(requestId, { requestId, resolve, reject, timer });

    const sent = sendRawToBridge({
      type: 'server:open_gemini',
      requestId,
      conversationUrl: targetUrl,
    });
    if (!sent) {
      clearTimeout(timer);
      pendingOpenGeminiRpcs.delete(requestId);
      resolve({ ok: false, tabUrl: targetUrl });
    }
  });
}

export async function openFlowWithPrompt(
  opts: OpenFlowWithPromptOptions,
): Promise<{ ok: boolean; openedViaBridge: boolean; message?: string }> {
  if (!isBridgeConnected()) {
    return {
      ok: true,
      openedViaBridge: false,
      message: '桥接扩展未连接，请打开 https://flow.google.com/ 并粘贴提示词。',
    };
  }

  const requestId = randomUUID();
  return new Promise<{ ok: boolean; openedViaBridge: boolean; message?: string }>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingFlowRpcs.delete(requestId);
      resolve({
        ok: true,
        openedViaBridge: false,
        message: 'Google Flow 标签页正在加载，可在 https://flow.google.com/ 直接粘贴提示词。',
      });
    }, 12_000);
    timer.unref?.();

    pendingFlowRpcs.set(requestId, { requestId, resolve, reject, timer });

    const sent = sendRawToBridge({
      type: 'server:open_flow',
      requestId,
      targetUrl: CONNECTOR_DEFAULT_URLS.flow,
      projectId: opts.projectId,
      episodeId: opts.episodeId,
      shotId: opts.shotId,
      prompt: opts.prompt,
      aspectRatio: opts.aspectRatio,
      attachments: opts.attachments ?? [],
      mode: opts.mode ?? 'video',
    });

    if (!sent) {
      clearTimeout(timer);
      pendingFlowRpcs.delete(requestId);
      resolve({
        ok: true,
        openedViaBridge: false,
        message: '扩展连接中断，请打开 https://flow.google.com/ 粘贴提示词。',
      });
    }
  });
}

export async function sendFlowGenerateImages(params: {
  projectId: string;
  episodeId: string;
  prompt: string;
  aspectRatio: string;
  attachments?: GeminiAttachmentPayload[];
  candidateCount?: number;
  jobId?: string;
  timeoutMs?: number;
}): Promise<FlowImageTurnResult> {
  if (!isBridgeConnected()) {
    throw new Error(
      '浏览器外联扩展尚未联机。请确认 Chrome/Edge 已开启 StageCut 外联扩展并登录 https://flow.google.com/。',
    );
  }

  const requestId = randomUUID();
  const timeoutMs = Math.max(30_000, params.timeoutMs ?? 180_000);
  const hardTimeoutMs = Math.max(timeoutMs * 2, 360_000);

  return new Promise<FlowImageTurnResult>((resolve, reject) => {
    const hardTimer = setTimeout(() => {
      const active = pendingFlowImageRpcs.get(requestId);
      if (!active) return;
      clearPromptRpcTimers(active);
      pendingFlowImageRpcs.delete(requestId);
      reject(new Error('Flow 生图超过最大等待时长，可点击「吸取 Flow 页面新图」直接拉回已渲染图片。'));
    }, hardTimeoutMs);
    hardTimer.unref?.();

    const entry: PendingGenericRpc<FlowImageTurnResult> = {
      requestId,
      connector: 'flow',
      timeoutMs,
      resolve,
      reject,
      inactivityTimer: setTimeout(() => undefined, timeoutMs),
      hardTimer,
      jobId: params.jobId,
    };
    clearTimeout(entry.inactivityTimer);
    entry.inactivityTimer = scheduleGenericInactivityTimer(
      pendingFlowImageRpcs,
      entry,
      'Flow 生图等待超时，可点击「吸取 Flow 页面新图」直接拉回',
    );
    pendingFlowImageRpcs.set(requestId, entry);
    broadcastBridgeStatus();

    const sent = sendRawToBridge({
      type: 'server:flow_generate_images',
      requestId,
      targetUrl: CONNECTOR_DEFAULT_URLS.flow,
      projectId: params.projectId,
      episodeId: params.episodeId,
      prompt: params.prompt,
      aspectRatio: params.aspectRatio,
      attachments: params.attachments ?? [],
      candidateCount: Math.max(1, Math.min(4, params.candidateCount ?? 4)),
    });

    if (!sent) {
      clearPromptRpcTimers(entry);
      pendingFlowImageRpcs.delete(requestId);
      broadcastBridgeStatus();
      reject(new Error('向浏览器扩展发送 Flow 生图指令失败'));
    }
  });
}

export async function sendFlowGenerateVideo(params: {
  projectId: string;
  episodeId: string;
  shotId: string;
  prompt: string;
  aspectRatio: string;
  attachments?: GeminiAttachmentPayload[];
  jobId?: string;
  timeoutMs?: number;
}): Promise<FlowVideoTurnResult> {
  if (!isBridgeConnected()) {
    throw new Error(
      '浏览器外联扩展尚未联机。请确认 Chrome/Edge 已开启 StageCut 外联扩展并登录 https://flow.google.com/。',
    );
  }

  const requestId = randomUUID();
  const timeoutMs = Math.max(45_000, params.timeoutMs ?? 240_000);
  const hardTimeoutMs = Math.max(timeoutMs * 2.5, 540_000);

  return new Promise<FlowVideoTurnResult>((resolve, reject) => {
    const hardTimer = setTimeout(() => {
      const active = pendingFlowVideoRpcs.get(requestId);
      if (!active) return;
      clearPromptRpcTimers(active);
      pendingFlowVideoRpcs.delete(requestId);
      reject(new Error('Flow 视频渲染超过等待上限，渲染完成后将自动监听入库或可点「吸取当前页视频」拉回。'));
    }, hardTimeoutMs);
    hardTimer.unref?.();

    const entry: PendingGenericRpc<FlowVideoTurnResult> = {
      requestId,
      connector: 'flow',
      timeoutMs,
      resolve,
      reject,
      inactivityTimer: setTimeout(() => undefined, timeoutMs),
      hardTimer,
      jobId: params.jobId,
    };
    clearTimeout(entry.inactivityTimer);
    entry.inactivityTimer = scheduleGenericInactivityTimer(
      pendingFlowVideoRpcs,
      entry,
      'Flow 视频渲染中，完成后可点击「吸取 Flow 页面视频」或通过下载自动入库',
    );
    pendingFlowVideoRpcs.set(requestId, entry);
    broadcastBridgeStatus();

    const sent = sendRawToBridge({
      type: 'server:flow_generate_video',
      requestId,
      targetUrl: CONNECTOR_DEFAULT_URLS.flow,
      projectId: params.projectId,
      episodeId: params.episodeId,
      shotId: params.shotId,
      prompt: params.prompt,
      aspectRatio: params.aspectRatio,
      attachments: params.attachments ?? [],
    });

    if (!sent) {
      clearPromptRpcTimers(entry);
      pendingFlowVideoRpcs.delete(requestId);
      broadcastBridgeStatus();
      reject(new Error('向浏览器扩展发送 Flow 视频指令失败'));
    }
  });
}

export async function sendFlowMusicGenerate(params: {
  projectId: string;
  episodeId: string;
  prompt: string;
  lyrics?: string;
  durationSec?: number;
  jobId?: string;
  timeoutMs?: number;
}): Promise<FlowMusicTurnResult> {
  if (!isBridgeConnected()) {
    throw new Error(
      '浏览器外联扩展尚未联机。请确认 Chrome/Edge 已开启扩展并登录 https://www.flowmusic.app/。',
    );
  }

  const requestId = randomUUID();
  const timeoutMs = Math.max(30_000, params.timeoutMs ?? 180_000);
  const hardTimeoutMs = Math.max(timeoutMs * 2, 360_000);

  return new Promise<FlowMusicTurnResult>((resolve, reject) => {
    const hardTimer = setTimeout(() => {
      const active = pendingFlowMusicRpcs.get(requestId);
      if (!active) return;
      clearPromptRpcTimers(active);
      pendingFlowMusicRpcs.delete(requestId);
      reject(new Error('Flow Music 合成等待超时，可点击「吸取 Flow Music 页面音轨」直接拉回。'));
    }, hardTimeoutMs);
    hardTimer.unref?.();

    const entry: PendingGenericRpc<FlowMusicTurnResult> = {
      requestId,
      connector: 'flow_music',
      timeoutMs,
      resolve,
      reject,
      inactivityTimer: setTimeout(() => undefined, timeoutMs),
      hardTimer,
      jobId: params.jobId,
    };
    clearTimeout(entry.inactivityTimer);
    entry.inactivityTimer = scheduleGenericInactivityTimer(
      pendingFlowMusicRpcs,
      entry,
      'Flow Music 正在合成，完成后可点击「吸取 Flow Music 页面音轨」拉回',
    );
    pendingFlowMusicRpcs.set(requestId, entry);
    broadcastBridgeStatus();

    const sent = sendRawToBridge({
      type: 'server:flow_music_generate',
      requestId,
      targetUrl: CONNECTOR_DEFAULT_URLS.flow_music,
      projectId: params.projectId,
      episodeId: params.episodeId,
      prompt: params.prompt,
      lyrics: params.lyrics,
      durationSec: params.durationSec ?? 45,
    });

    if (!sent) {
      clearPromptRpcTimers(entry);
      pendingFlowMusicRpcs.delete(requestId);
      broadcastBridgeStatus();
      reject(new Error('向浏览器扩展发送 Flow Music 指令失败'));
    }
  });
}

/**
 * v3: asks the director's bound NotebookLM notebook a lore/continuity question through the
 * browser extension (NotebookLM has no public API). Resolves with the cited answer text.
 */
export async function sendNotebookLmAsk(params: {
  notebookUrl: string;
  question: string;
  timeoutMs?: number;
}): Promise<NotebookLmAskResult> {
  if (!isBridgeConnected()) {
    throw new Error('浏览器外联扩展尚未联机，请先在 Chrome/Edge 启用 StageCut 扩展。');
  }
  const requestId = randomUUID();
  const timeoutMs = Math.max(20_000, params.timeoutMs ?? 240_000);
  return new Promise<NotebookLmAskResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingNotebookLmRpcs.delete(requestId);
      reject(new Error('NotebookLM 回答等待超时，可在 NotebookLM 页面查看并复制引用摘要。'));
    }, timeoutMs);
    timer.unref?.();
    pendingNotebookLmRpcs.set(requestId, { requestId, resolve, reject, timer });
    const sent = sendRawToBridge({
      type: 'server:notebooklm_ask',
      requestId,
      notebookUrl: params.notebookUrl,
      question: params.question,
    });
    if (!sent) {
      clearTimeout(timer);
      pendingNotebookLmRpcs.delete(requestId);
      reject(new Error('向浏览器扩展发送 NotebookLM 提问失败'));
    }
  });
}

export async function pullConnectorPageAssets(params: {
  connector: ExternalConnectorId;
  timeoutMs?: number;
}): Promise<PullPageAssetsResult> {
  if (!isBridgeConnected()) {
    throw new Error('浏览器外联扩展尚未联机，请先在 Chrome/Edge 启用 StageCut 扩展。');
  }

  const requestId = randomUUID();
  const timeoutMs = Math.max(8_000, params.timeoutMs ?? 25_000);

  return new Promise<PullPageAssetsResult>((resolve, reject) => {
    const hardTimer = setTimeout(() => {
      const active = pendingPullRpcs.get(requestId);
      if (!active) return;
      clearPromptRpcTimers(active);
      pendingPullRpcs.delete(requestId);
      reject(new Error(`读取 ${CONNECTOR_LABELS_ZH[params.connector]} 页面超时，请确认该标签页已打开。`));
    }, timeoutMs + 5_000);
    hardTimer.unref?.();

    const entry: PendingGenericRpc<PullPageAssetsResult> = {
      requestId,
      connector: params.connector,
      timeoutMs,
      resolve,
      reject,
      inactivityTimer: setTimeout(() => undefined, timeoutMs),
      hardTimer,
    };
    clearTimeout(entry.inactivityTimer);
    entry.inactivityTimer = scheduleGenericInactivityTimer(
      pendingPullRpcs,
      entry,
      `从 ${CONNECTOR_LABELS_ZH[params.connector]} 吸取内容超时`,
    );
    pendingPullRpcs.set(requestId, entry);

    const sent = sendRawToBridge({
      type: 'server:pull_page_assets',
      requestId,
      connector: params.connector,
      targetUrl: CONNECTOR_DEFAULT_URLS[params.connector],
    });

    if (!sent) {
      clearPromptRpcTimers(entry);
      pendingPullRpcs.delete(requestId);
      reject(new Error('向浏览器扩展发送页面吸取请求失败'));
    }
  });
}
