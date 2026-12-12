export interface AntigravityDispatchAvailability {
  available: boolean;
  hasProjectId: boolean;
  /** Where the live session credentials came from (never the credentials themselves). */
  source: 'register_host' | 'env' | 'none';
}

export interface AntigravityDispatchRequest {
  prompt: string;
  title?: string;
  model?: string;
  tags?: string[];
  projectId?: string;
}

export interface AntigravityDispatchResult {
  ok: true;
  conversationId: string;
  title: string;
  runState: string;
  via: 'conversation_service';
}

export interface AntigravityConversationStatus {
  conversationId: string;
  title: string;
  summary: string;
  runState: string;
  updateTime?: string;
}

export class AntigravityDispatchError extends Error {
  readonly httpStatus: number;
  readonly code: string;

  constructor(code: string, httpStatus: number, message: string) {
    super(message);
    this.name = 'AntigravityDispatchError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

interface ConnectConversationRecord {
  id?: string;
  metadata?: {
    projectId?: string;
  };
  annotations?: {
    title?: string;
  };
  state?: {
    summary?: string;
    runState?: string;
    updateTime?: string;
  };
}

interface RegisteredAntigravityHost {
  lsAddress: string;
  csrfToken: string;
  projectId: string;
  registeredAt: string;
}

// In-memory only: the CSRF token is never written to disk, logged, or returned in a response.
let registeredHost: RegisteredAntigravityHost | null = null;

const LS_ADDRESS_RE = /^(?:127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})$/i;
const CSRF_TOKEN_RE = /^[\x21-\x7e]{8,512}$/;
const PROJECT_ID_RE = /^[\w.:-]{1,200}$/;

/** Accepts only a loopback `host:port` so a registration can never redirect calls off-box. */
export function isValidLsAddress(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = value.trim().match(LS_ADDRESS_RE);
  if (!match) return false;
  const port = Number(match[1]);
  return port > 0 && port <= 65535;
}

export interface RegisterHostRequestInput {
  remoteAddress: string | undefined;
  origin: string | undefined;
  body: unknown;
}

export interface RegisterHostResponse {
  status: number;
  body: { ok: boolean; error?: string; code?: string; hasProjectId?: boolean; registeredAt?: string };
}

function isLoopbackSocketAddress(addr: string | undefined): boolean {
  const value = (addr ?? '').trim().toLowerCase();
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

/**
 * `POST /api/antigravity/register-host`: lets the StageCut MCP server (a local Node process)
 * hand over the live Antigravity session so standalone Chrome/Edge windows can dispatch too.
 * Only loopback sockets without a browser `Origin` header are accepted.
 */
export function evaluateRegisterHostRequest(input: RegisterHostRequestInput): RegisterHostResponse {
  if (!isLoopbackSocketAddress(input.remoteAddress)) {
    return { status: 403, body: { ok: false, code: 'NOT_LOOPBACK', error: '仅接受本机进程注册。' } };
  }
  if (input.origin !== undefined) {
    return { status: 403, body: { ok: false, code: 'BROWSER_ORIGIN', error: '浏览器页面不能注册 Antigravity 会话。' } };
  }
  const body =
    typeof input.body === 'object' && input.body !== null && !Array.isArray(input.body)
      ? (input.body as Record<string, unknown>)
      : {};
  const lsAddress = typeof body.lsAddress === 'string' ? body.lsAddress.trim() : '';
  const csrfToken = typeof body.csrfToken === 'string' ? body.csrfToken.trim() : '';
  const projectIdRaw = typeof body.projectId === 'string' ? body.projectId.trim() : '';
  if (!isValidLsAddress(lsAddress) || !CSRF_TOKEN_RE.test(csrfToken)) {
    return { status: 400, body: { ok: false, code: 'INVALID_HOST', error: '会话地址或校验串格式不正确。' } };
  }
  const projectId = PROJECT_ID_RE.test(projectIdRaw) ? projectIdRaw : '';
  const registeredAt = new Date().toISOString();
  registeredHost = { lsAddress, csrfToken, projectId, registeredAt };
  return { status: 200, body: { ok: true, hasProjectId: Boolean(projectId), registeredAt } };
}

/** Test/cleanup hook: forget any registered session. */
export function clearRegisteredAntigravityHost(): void {
  registeredHost = null;
}

function getAntigravityRuntimeConfig(): {
  lsAddress: string;
  csrfToken: string;
  projectId: string;
  source: AntigravityDispatchAvailability['source'];
} {
  // A fresh registration beats env captured when this process was spawned (the LS may have restarted).
  if (registeredHost) {
    return {
      lsAddress: registeredHost.lsAddress,
      csrfToken: registeredHost.csrfToken,
      projectId:
        registeredHost.projectId ||
        (process.env.ANTIGRAVITY_PROJECT_ID ?? process.env.STAGECUT_AGY_PROJECT_ID ?? '').trim(),
      source: 'register_host',
    };
  }
  const lsAddress = (process.env.ANTIGRAVITY_LS_ADDRESS ?? '').trim();
  const csrfToken = (process.env.ANTIGRAVITY_CSRF_TOKEN ?? '').trim();
  return {
    lsAddress,
    csrfToken,
    projectId: (
      process.env.ANTIGRAVITY_PROJECT_ID ??
      process.env.STAGECUT_AGY_PROJECT_ID ??
      ''
    ).trim(),
    source: lsAddress && csrfToken ? 'env' : 'none',
  };
}

export function getAntigravityDispatchAvailability(): AntigravityDispatchAvailability {
  const cfg = getAntigravityRuntimeConfig();
  return {
    available: Boolean(cfg.lsAddress && cfg.csrfToken),
    hasProjectId: Boolean(cfg.projectId),
    source: cfg.source,
  };
}

async function postConversationService<T>(
  method: 'CreateConversation' | 'GetConversation' | 'ListConversations',
  body: Record<string, unknown>,
  timeoutMs = 10_000,
): Promise<T> {
  const { lsAddress, csrfToken } = getAntigravityRuntimeConfig();
  if (!lsAddress || !csrfToken) {
    throw new AntigravityDispatchError(
      'ANTIGRAVITY_HOST_UNAVAILABLE',
      503,
      '当前 StageCut 引擎尚未连上 Antigravity 会话：请在 Antigravity 中打开一次 StageCut 导演台，或从 Antigravity 启动本地引擎。',
    );
  }

  const endpoint = `http://${lsAddress}/product.v1.ConversationService/${method}`;
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrfToken,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new AntigravityDispatchError(
      'ANTIGRAVITY_RPC_FAILED',
      502,
      `无法连接本地 Antigravity 会话服务：${detail}`,
    );
  }

  const text = await res.text().catch(() => '');
  if (!res.ok) {
    throw new AntigravityDispatchError(
      'ANTIGRAVITY_RPC_REJECTED',
      res.status >= 400 && res.status < 600 ? res.status : 502,
      `Antigravity 会话服务返回 HTTP ${res.status}${text ? `: ${text.slice(0, 180)}` : ''}`,
    );
  }

  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new AntigravityDispatchError(
      'ANTIGRAVITY_RPC_INVALID_JSON',
      502,
      'Antigravity 会话服务返回了无法解析的响应格式',
    );
  }
}

export async function dispatchToAntigravityConversation(
  req: AntigravityDispatchRequest,
): Promise<AntigravityDispatchResult> {
  const promptText = req.prompt.trim();
  if (!promptText) {
    throw new AntigravityDispatchError('INVALID_PROMPT', 400, '指令内容不能为空');
  }

  const cfg = getAntigravityRuntimeConfig();
  const title = (req.title?.trim() || 'StageCut 导演任务').slice(0, 80);
  const targetProjectId = (req.projectId?.trim() || cfg.projectId || '').trim();
  const tags = Array.isArray(req.tags) && req.tags.length > 0 ? req.tags.slice(0, 6) : ['stagecut'];
  const requestedModel = (req.model?.trim() || 'pro').trim();

  const buildPayload = (model?: string): Record<string, unknown> => ({
    ...(targetProjectId ? { projectId: targetProjectId } : {}),
    title,
    ...(model ? { model } : {}),
    tags,
    prompt: [{ text: promptText }],
  });

  let raw: { conversation?: ConnectConversationRecord };
  try {
    raw = await postConversationService<{ conversation?: ConnectConversationRecord }>(
      'CreateConversation',
      buildPayload(requestedModel),
    );
  } catch (err) {
    // If the preferred model tier alias is unavailable, fall back cleanly to the host default model.
    if (
      requestedModel &&
      err instanceof AntigravityDispatchError &&
      err.code === 'ANTIGRAVITY_RPC_REJECTED'
    ) {
      raw = await postConversationService<{ conversation?: ConnectConversationRecord }>(
        'CreateConversation',
        buildPayload(undefined),
      );
    } else {
      throw err;
    }
  }

  const conv = raw.conversation;
  const conversationId = typeof conv?.id === 'string' ? conv.id.trim() : '';
  if (!conversationId) {
    throw new AntigravityDispatchError(
      'ANTIGRAVITY_EMPTY_CONVERSATION',
      502,
      'Antigravity 未返回新会话 ID，请重试或手动粘贴指令执行。',
    );
  }

  return {
    ok: true,
    conversationId,
    title: conv?.annotations?.title?.trim() || title,
    runState: conv?.state?.runState?.trim() || 'RUN_STATE_RUNNING',
    via: 'conversation_service',
  };
}

export async function getAntigravityConversationStatus(
  conversationId: string,
): Promise<AntigravityConversationStatus> {
  const cleanId = conversationId.trim();
  if (!cleanId) {
    throw new AntigravityDispatchError('INVALID_CONVERSATION_ID', 400, '缺少 conversationId');
  }

  const raw = await postConversationService<
    ConnectConversationRecord & { conversation?: ConnectConversationRecord }
  >('GetConversation', { conversationId: cleanId });
  const conv = raw.conversation ?? raw;

  return {
    conversationId: conv.id?.trim() || cleanId,
    title: conv.annotations?.title?.trim() || '',
    summary: conv.state?.summary?.trim() || '',
    runState: conv.state?.runState?.trim() || 'RUN_STATE_IDLE',
    updateTime: conv.state?.updateTime,
  };
}
