export interface AntigravityDispatchAvailability {
  available: boolean;
  hasProjectId: boolean;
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

function getAntigravityRuntimeConfig(): {
  lsAddress: string;
  csrfToken: string;
  projectId: string;
} {
  return {
    lsAddress: (process.env.ANTIGRAVITY_LS_ADDRESS ?? '').trim(),
    csrfToken: (process.env.ANTIGRAVITY_CSRF_TOKEN ?? '').trim(),
    projectId: (
      process.env.ANTIGRAVITY_PROJECT_ID ??
      process.env.STAGECUT_AGY_PROJECT_ID ??
      ''
    ).trim(),
  };
}

export function getAntigravityDispatchAvailability(): AntigravityDispatchAvailability {
  const cfg = getAntigravityRuntimeConfig();
  return {
    available: Boolean(cfg.lsAddress && cfg.csrfToken),
    hasProjectId: Boolean(cfg.projectId),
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
      '当前 StageCut 引擎未检测到 Antigravity 会话环境变量（ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN）。',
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
