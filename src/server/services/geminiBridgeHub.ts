import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { WebSocket, type RawData, type WebSocketServer } from 'ws';
import type { GeminiBridgeStatus, WsMessage } from '../../shared/types';
import type { ServerContext } from '../index';
import { REPO_ROOT } from './projectStore';

export interface GeminiAttachmentPayload {
  fileName: string;
  mimeType: string;
  dataBase64: string;
}

export interface GeminiGeneratedImagePayload {
  mimeType: string;
  dataBase64: string;
}

export interface SendPromptToGeminiWebOptions {
  projectId: string;
  episodeId: string;
  stepNumber: number;
  conversationUrl?: string;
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

interface PendingSimpleRpc<T> {
  requestId: string;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const EXTENSION_DIR_PATH = path.join(REPO_ROOT, 'extensions', 'stagecut-gemini-bridge');

const attachedWss = new WeakSet<WebSocketServer>();
let activeContext: ServerContext | null = null;
let activeBridgeSocket: WebSocket | null = null;
let pingIntervalTimer: NodeJS.Timeout | null = null;

const pendingPromptRpcs = new Map<string, PendingPromptRpc>();
const pendingOpenGeminiRpcs = new Map<
  string,
  PendingSimpleRpc<{ ok: boolean; tabUrl?: string }>
>();
const pendingFlowRpcs = new Map<
  string,
  PendingSimpleRpc<{ ok: boolean; openedViaBridge: boolean; message?: string }>
>();

let bridgeStatus: GeminiBridgeStatus = {
  connected: false,
  geminiTabOpen: false,
  geminiLoggedIn: false,
  extensionDirPath: EXTENSION_DIR_PATH,
  busy: false,
  updatedAt: new Date().toISOString(),
};

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function formatBridgeError(rawError: string): string {
  const trimmed = rawError.trim();
  if (!trimmed) {
    return '网页 Gemini 返回未知错误';
  }
  if (trimmed === 'GEMINI_NOT_LOGGED_IN' || trimmed.includes('GEMINI_NOT_LOGGED_IN')) {
    return 'GEMINI_NOT_LOGGED_IN: 请先在 Chrome/Edge 打开 gemini.google.com 并登录您的 Google 账号后再试';
  }
  return trimmed;
}

export function isGeminiBridgeSocketRequest(request?: IncomingMessage): boolean {
  try {
    const urlObj = new URL(request?.url ?? '/ws', 'http://127.0.0.1:3210');
    return urlObj.searchParams.get('role') === 'gemini-bridge';
  } catch {
    return false;
  }
}

export function getBridgeStatus(): GeminiBridgeStatus {
  return {
    ...bridgeStatus,
    connected:
      bridgeStatus.connected &&
      activeBridgeSocket !== null &&
      activeBridgeSocket.readyState === WebSocket.OPEN,
    busy: pendingPromptRpcs.size > 0,
    extensionDirPath: EXTENSION_DIR_PATH,
  };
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

function clearPromptRpcTimers(entry: PendingPromptRpc): void {
  clearTimeout(entry.inactivityTimer);
  clearTimeout(entry.hardTimer);
}

function rejectAllPendingRpcs(reason: string): void {
  const err = new Error(reason);
  for (const [reqId, entry] of pendingPromptRpcs.entries()) {
    clearPromptRpcTimers(entry);
    pendingPromptRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingOpenGeminiRpcs.entries()) {
    clearTimeout(entry.timer);
    pendingOpenGeminiRpcs.delete(reqId);
    entry.reject(err);
  }
  for (const [reqId, entry] of pendingFlowRpcs.entries()) {
    clearTimeout(entry.timer);
    pendingFlowRpcs.delete(reqId);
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
    if (dataBase64) {
      result.push({ mimeType, dataBase64 });
    }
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
      busy: pendingPromptRpcs.size > 0,
      lastError: '网页 Gemini 响应超时，请确认浏览器标签页网络正常且已登录。',
      updatedAt: new Date().toISOString(),
    };
    broadcastBridgeStatus();
    active.reject(new Error(bridgeStatus.lastError));
  }, entry.timeoutMs);
  timer.unref?.();
  return timer;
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

  if (msgType === 'bridge:hello' || msgType === 'bridge:state_update' || msgType === 'bridge:pong') {
    bridgeStatus = {
      ...bridgeStatus,
      connected: true,
      extensionVersion:
        asOptionalString(parsed.version) ??
        asOptionalString(parsed.extensionVersion) ??
        bridgeStatus.extensionVersion,
      geminiTabOpen:
        typeof parsed.geminiTabOpen === 'boolean'
          ? parsed.geminiTabOpen
          : bridgeStatus.geminiTabOpen,
      geminiLoggedIn:
        typeof parsed.geminiLoggedIn === 'boolean'
          ? parsed.geminiLoggedIn
          : bridgeStatus.geminiLoggedIn,
      activeConversationUrl:
        asOptionalString(parsed.activeConversationUrl) ?? bridgeStatus.activeConversationUrl,
      busy: pendingPromptRpcs.size > 0,
      lastError:
        msgType === 'bridge:hello'
          ? undefined
          : typeof parsed.error === 'string' && parsed.error.trim()
            ? formatBridgeError(parsed.error)
            : typeof parsed.lastError === 'string'
              ? parsed.lastError.trim() || undefined
              : bridgeStatus.lastError,
      updatedAt: new Date().toISOString(),
    };
    broadcastBridgeStatus();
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

    if (conversationUrl) {
      bridgeStatus = {
        ...bridgeStatus,
        activeConversationUrl: conversationUrl,
        updatedAt: new Date().toISOString(),
      };
    }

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
      asOptionalString(parsed.error) ?? asOptionalString(parsed.message) ?? '网页 Gemini 生成失败';
    const friendlyError = formatBridgeError(rawError);

    if (pending) {
      clearPromptRpcTimers(pending);
      pendingPromptRpcs.delete(requestId);
    }

    bridgeStatus = {
      ...bridgeStatus,
      geminiLoggedIn:
        rawError === 'GEMINI_NOT_LOGGED_IN' ? false : bridgeStatus.geminiLoggedIn,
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

  if (msgType === 'bridge:flow_done') {
    const requestId = asOptionalString(parsed.requestId) ?? '';
    const pending = requestId ? pendingFlowRpcs.get(requestId) : undefined;
    const ok = parsed.ok !== false;
    const injected = parsed.injected === true;
    const rawErr = asOptionalString(parsed.error);
    const message =
      asOptionalString(parsed.message) ??
      (rawErr
        ? `已打开 Google Flow，但自动填入未完成：${rawErr}`
        : injected
          ? '已切换至 Google Flow 并自动填入运镜 Prompt。'
          : '已打开 Google Flow 页面，请直接在输入框按 Ctrl+V 粘贴运镜 Prompt。');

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
    if (previousSocket && previousSocket !== socket && previousSocket.readyState === WebSocket.OPEN) {
      try {
        previousSocket.close(1000, 'Replaced by newer Gemini bridge connection');
      } catch {
        // ignore close failure on superseded socket
      }
    }

    bridgeStatus = {
      ...bridgeStatus,
      connected: true,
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
      bridgeStatus = {
        ...bridgeStatus,
        connected: false,
        busy: false,
        updatedAt: new Date().toISOString(),
      };
      rejectAllPendingRpcs('Gemini 浏览器桥接扩展已断开连接，请检查扩展后台是否正常运行。');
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
  }, 25_000);
  pingIntervalTimer.unref?.();

  ctx.httpServer.once('close', () => {
    if (pingIntervalTimer) {
      clearInterval(pingIntervalTimer);
      pingIntervalTimer = null;
    }
    rejectAllPendingRpcs('StageCut server shutting down');
    if (activeBridgeSocket && activeBridgeSocket.readyState === WebSocket.OPEN) {
      try {
        activeBridgeSocket.close();
      } catch {
        // ignore close error on shutdown
      }
    }
    activeBridgeSocket = null;
    bridgeStatus = {
      ...bridgeStatus,
      connected: false,
      busy: false,
      updatedAt: new Date().toISOString(),
    };
  });
}

export async function sendPromptToGeminiWeb(
  opts: SendPromptToGeminiWebOptions,
): Promise<GeminiWebTurnResult> {
  if (!isBridgeConnected()) {
    throw new Error(
      'Chrome/Edge Gemini 桥接扩展尚未连接。请先加载 extensions/stagecut-gemini-bridge 并确保扩展状态为已连接。',
    );
  }

  if (pendingPromptRpcs.size > 0) {
    throw new Error('网页 Gemini 正在响应上一条总导演指令，请等待当前回合完成后再发送。');
  }

  const requestId = randomUUID();
  const timeoutMs = Math.max(15_000, opts.timeoutMs ?? (opts.expectImage ? 150_000 : 120_000));
  const hardTimeoutMs = Math.max(timeoutMs * 2, 240_000);

  return new Promise<GeminiWebTurnResult>((resolve, reject) => {
    const hardTimer = setTimeout(() => {
      const entry = pendingPromptRpcs.get(requestId);
      if (!entry) return;
      clearPromptRpcTimers(entry);
      pendingPromptRpcs.delete(requestId);
      bridgeStatus = {
        ...bridgeStatus,
        busy: pendingPromptRpcs.size > 0,
        lastError: '网页 Gemini 响应超过最大时长限制，请重试或检查页面标签状态。',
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
      conversationUrl: opts.conversationUrl,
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

export async function openGeminiWebTab(
  conversationUrl?: string,
): Promise<{ ok: boolean; tabUrl?: string }> {
  const targetUrl = conversationUrl?.trim() || 'https://gemini.google.com/app';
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
      message: '桥接扩展未连接，请在新窗口打开 Google Flow (labs.google/fx/tools/flow) 并粘贴运镜 Prompt。',
    };
  }

  const requestId = randomUUID();
  return new Promise<{ ok: boolean; openedViaBridge: boolean; message?: string }>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingFlowRpcs.delete(requestId);
      resolve({
        ok: true,
        openedViaBridge: false,
        message: 'Google Flow 标签页响应超时，可手动打开 Flow 并粘贴运镜 Prompt。',
      });
    }, 12_000);
    timer.unref?.();

    pendingFlowRpcs.set(requestId, { requestId, resolve, reject, timer });

    const sent = sendRawToBridge({
      type: 'server:open_flow',
      requestId,
      projectId: opts.projectId,
      episodeId: opts.episodeId,
      shotId: opts.shotId,
      prompt: opts.prompt,
    });

    if (!sent) {
      clearTimeout(timer);
      pendingFlowRpcs.delete(requestId);
      resolve({
        ok: true,
        openedViaBridge: false,
        message: '扩展连接中断，请手动打开 Google Flow 粘贴运镜 Prompt。',
      });
    }
  });
}
