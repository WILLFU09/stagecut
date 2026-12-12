import {
  normalizeActiveSlotLease,
  normalizeColabQueue,
  normalizeStoryboard,
  normalizeWorkspaceLinks,
  type ActiveSlotLease,
  type CoachTargetRole,
  type ColabGpuOperator,
  type ColabQueueFile,
  type DriveRemoteProjectSummary,
  type DriveSyncMode,
  type MediaCandidate,
  type Storyboard,
  type WorkspaceLinksFile,
} from '../../../shared/types';
import { formatV3ApiError, type ActiveSlotLeaseDraft } from './v3Helpers';

export class V3ApiError extends Error {
  public readonly status?: number;
  public readonly unavailable: boolean;

  public constructor(message: string, status?: number) {
    super(message);
    this.name = 'V3ApiError';
    this.status = status;
    this.unavailable = status === 404 || status === 501;
  }
}

function extractMessageFromBody(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    for (const key of ['error', 'message', 'detail']) {
      if (typeof parsed[key] === 'string' && parsed[key].trim()) {
        return parsed[key].trim();
      }
    }
  } catch {
    // Plain text / HTML error body
  }
  return trimmed;
}

async function requestV3Json<T>(
  url: string,
  init: RequestInit | undefined,
  featureZh: string,
  featureEn: string,
  isZh = true,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new V3ApiError(formatV3ApiError(undefined, msg, featureZh, featureEn, isZh));
  }

  if (!res.ok) {
    const rawText = await res.text().catch(() => res.statusText);
    const extracted = extractMessageFromBody(rawText);
    throw new V3ApiError(
      formatV3ApiError(res.status, extracted, featureZh, featureEn, isZh),
      res.status,
    );
  }

  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// 1. ActiveSlotLease & Flow Catch Pool (Flow Track)
// ---------------------------------------------------------------------------

export interface CatchPoolItem {
  id: string;
  kind: 'image' | 'video' | 'audio';
  previewUrl: string;
  fileName: string;
  capturedAt: string;
  source: 'flow' | 'downloads' | 'flow_music';
  sizeBytes?: number;
}

export async function putActiveSlotLeaseApi(
  draft: ActiveSlotLeaseDraft,
  isZh = true,
): Promise<{ ok: boolean; lease: ActiveSlotLease | null }> {
  const data = await requestV3Json<{ ok?: boolean; lease?: unknown }>(
    '/api/connectors/active-slot',
    {
      method: 'PUT',
      body: JSON.stringify(draft),
    },
    '锁定接片槽位',
    'Active slot lease',
    isZh,
  );
  return {
    ok: data.ok !== false,
    lease: normalizeActiveSlotLease(data.lease),
  };
}

export async function clearActiveSlotLeaseApi(isZh = true): Promise<{ ok: boolean }> {
  return requestV3Json<{ ok: boolean }>(
    '/api/connectors/active-slot',
    { method: 'DELETE' },
    '释放接片槽位',
    'Clear slot lease',
    isZh,
  );
}

export async function fetchCatchPoolApi(
  projectId?: string,
  isZh = true,
): Promise<{ ok: boolean; items: CatchPoolItem[]; unavailable?: boolean }> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : '';
  try {
    const data = await requestV3Json<{ ok?: boolean; items?: unknown }>(
      `/api/connectors/catch-pool${qs}`,
      undefined,
      'Flow 捕手池',
      'Flow catch pool',
      isZh,
    );
    const items: CatchPoolItem[] = Array.isArray(data.items)
      ? data.items
          .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
          .map((entry): CatchPoolItem => {
            const kind: CatchPoolItem['kind'] =
              entry.kind === 'video' || entry.kind === 'audio' ? entry.kind : 'image';
            const source: CatchPoolItem['source'] =
              entry.source === 'downloads' || entry.source === 'flow_music'
                ? entry.source
                : 'flow';
            return {
              id: typeof entry.id === 'string' ? entry.id : '',
              kind,
              previewUrl: typeof entry.previewUrl === 'string' ? entry.previewUrl : '',
              fileName: typeof entry.fileName === 'string' ? entry.fileName : '未命名素材',
              capturedAt:
                typeof entry.capturedAt === 'string' ? entry.capturedAt : new Date().toISOString(),
              source,
              sizeBytes: typeof entry.sizeBytes === 'number' ? entry.sizeBytes : undefined,
            };
          })
          .filter((item) => Boolean(item.id))
      : [];
    return { ok: data.ok !== false, items };
  } catch (err) {
    if (err instanceof V3ApiError && err.unavailable) {
      return { ok: false, items: [], unavailable: true };
    }
    throw err;
  }
}

export async function assignCatchPoolItemApi(
  itemId: string,
  target: ActiveSlotLeaseDraft,
  isZh = true,
): Promise<{ ok: boolean; message?: string; savedPaths?: string[] }> {
  return requestV3Json<{ ok: boolean; message?: string; savedPaths?: string[] }>(
    `/api/connectors/catch-pool/${encodeURIComponent(itemId)}/assign`,
    {
      method: 'POST',
      body: JSON.stringify(target),
    },
    '分配捕手池素材',
    'Assign caught asset',
    isZh,
  );
}

export async function deleteCatchPoolItemApi(
  itemId: string,
  isZh = true,
): Promise<{ ok: boolean }> {
  return requestV3Json<{ ok: boolean }>(
    `/api/connectors/catch-pool/${encodeURIComponent(itemId)}`,
    { method: 'DELETE' },
    '移除捕手池素材',
    'Remove caught asset',
    isZh,
  );
}

// ---------------------------------------------------------------------------
// 2. Frame Relay (Prev Shot Last Frame -> Current Shot Frame A)
// ---------------------------------------------------------------------------

export async function relayPrevLastFrameApi(
  projectId: string,
  episodeId: string,
  shotId: string,
  mode: 'cut_point' | 'physical_end' = 'cut_point',
  isZh = true,
): Promise<{ ok: boolean; candidate: MediaCandidate; storyboard: Storyboard }> {
  const data = await requestV3Json<{
    ok: boolean;
    candidate: MediaCandidate;
    storyboard: unknown;
  }>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/shots/${encodeURIComponent(shotId)}/relay-prev-last-frame`,
    {
      method: 'POST',
      body: JSON.stringify({ mode }),
    },
    '截上一镜尾帧接本镜首帧',
    'Relay previous last frame',
    isZh,
  );
  return {
    ok: data.ok !== false,
    candidate: data.candidate,
    storyboard: normalizeStoryboard(data.storyboard, episodeId),
  };
}

// ---------------------------------------------------------------------------
// 3. AI Dailies Review & Director Pass/Retake Decisions (Cloud Track)
// ---------------------------------------------------------------------------

export interface DailiesReviewResponse {
  ok: boolean;
  via: 'antigravity' | 'heuristic';
  conversationId?: string;
  reviewed: number;
  message?: string;
}

export async function triggerDailiesReviewApi(
  projectId: string,
  payload: {
    episodeId: string;
    targetRole: CoachTargetRole;
    targetEntityId?: string;
    shotId?: string;
  },
  isZh = true,
): Promise<DailiesReviewResponse> {
  return requestV3Json<DailiesReviewResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/dailies/review`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    'AI 审片场记',
    'AI dailies review',
    isZh,
  );
}

export async function submitDailiesDecisionApi(
  projectId: string,
  episodeId: string,
  shotId: string,
  decision: 'pass' | 'retake',
  note?: string,
  isZh = true,
): Promise<{ ok: boolean; storyboard: Storyboard }> {
  const data = await requestV3Json<{ ok: boolean; storyboard: unknown }>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/shots/${encodeURIComponent(shotId)}/dailies-decision`,
    {
      method: 'POST',
      body: JSON.stringify({ decision, ...(note?.trim() ? { note: note.trim() } : {}) }),
    },
    decision === 'pass' ? '样片过审定稿' : '标记局部重拍',
    decision === 'pass' ? 'Approve dailies' : 'Request retake',
    isZh,
  );
  return {
    ok: data.ok !== false,
    storyboard: normalizeStoryboard(data.storyboard, episodeId),
  };
}

// ---------------------------------------------------------------------------
// 4. NotebookLM Lore Pack & Q&A (Flow Track)
// ---------------------------------------------------------------------------

export async function buildLorePackApi(
  projectId: string,
  isZh = true,
): Promise<{ ok: boolean; relativePath: string }> {
  return requestV3Json<{ ok: boolean; relativePath: string }>(
    `/api/projects/${encodeURIComponent(projectId)}/lore-pack/build`,
    { method: 'POST', body: JSON.stringify({}) },
    '编译 NotebookLM 考据包',
    'Build NotebookLM lore pack',
    isZh,
  );
}

export async function askNotebookLmApi(
  projectId: string,
  question: string,
  isZh = true,
): Promise<{ ok: boolean; dispatched: boolean; message: string }> {
  return requestV3Json<{ ok: boolean; dispatched: boolean; message: string }>(
    `/api/projects/${encodeURIComponent(projectId)}/notebooklm/ask`,
    {
      method: 'POST',
      body: JSON.stringify({ question }),
    },
    'NotebookLM 连戏考据',
    'NotebookLM query',
    isZh,
  );
}

// ---------------------------------------------------------------------------
// 5. Google Drive Cross-PC Remote Projects, Colab GPU Queue, Docs & Sheets (Cloud Track)
// ---------------------------------------------------------------------------

export async function fetchDriveRemoteProjectsApi(isZh = true): Promise<{
  ok: boolean;
  projects: DriveRemoteProjectSummary[];
  syncMode: DriveSyncMode;
}> {
  const data = await requestV3Json<{
    ok?: boolean;
    projects?: DriveRemoteProjectSummary[];
    syncMode?: DriveSyncMode;
  }>('/api/gdrive/remote-projects', undefined, '读取云端 G 盘剧集', 'List Drive projects', isZh);
  return {
    ok: data.ok !== false,
    projects: Array.isArray(data.projects) ? data.projects : [],
    syncMode: data.syncMode ?? 'offline',
  };
}

export async function cloneDriveRemoteProjectApi(
  remoteId: string,
  isZh = true,
): Promise<{ ok: boolean; projectId: string }> {
  return requestV3Json<{ ok: boolean; projectId: string }>(
    '/api/gdrive/clone',
    {
      method: 'POST',
      body: JSON.stringify({ remoteId }),
    },
    '从 G 盘克隆剧集',
    'Clone Drive project',
    isZh,
  );
}

export async function fetchColabQueueApi(
  projectId: string,
  isZh = true,
): Promise<{ ok: boolean; queue: ColabQueueFile }> {
  const data = await requestV3Json<{ ok?: boolean; queue?: unknown }>(
    `/api/projects/${encodeURIComponent(projectId)}/colab/queue`,
    undefined,
    '读取 Colab GPU 队列',
    'Fetch Colab GPU queue',
    isZh,
  );
  return {
    ok: data.ok !== false,
    queue: normalizeColabQueue(data.queue, projectId),
  };
}

export async function enqueueColabOperatorApi(
  projectId: string,
  payload: { operator: ColabGpuOperator; episodeId?: string; shotIds?: string[] },
  isZh = true,
): Promise<{ ok: boolean; queue: ColabQueueFile }> {
  const data = await requestV3Json<{ ok?: boolean; queue?: unknown }>(
    `/api/projects/${encodeURIComponent(projectId)}/colab/queue`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    '提交 Colab GPU 任务',
    'Queue Colab GPU job',
    isZh,
  );
  return {
    ok: data.ok !== false,
    queue: normalizeColabQueue(data.queue, projectId),
  };
}

export async function fetchWorkspaceLinksApi(
  projectId: string,
  isZh = true,
): Promise<{ ok: boolean; links: WorkspaceLinksFile }> {
  const data = await requestV3Json<{ ok?: boolean; links?: unknown }>(
    `/api/projects/${encodeURIComponent(projectId)}/workspace/links`,
    undefined,
    '读取 Google Workspace 绑定',
    'Fetch workspace links',
    isZh,
  );
  return {
    ok: data.ok !== false,
    links: normalizeWorkspaceLinks(data.links),
  };
}

export interface WorkspaceDispatchResponse {
  ok: boolean;
  dispatched: boolean;
  via: string;
  message: string;
}

export async function syncWorkspaceActionApi(
  projectId: string,
  action: 'gdocs-pull' | 'gdocs-push' | 'gsheets-sync',
  body?: Record<string, unknown>,
  isZh = true,
): Promise<WorkspaceDispatchResponse> {
  const labels: Record<typeof action, [string, string]> = {
    'gdocs-pull': ['从 Google Docs 拉取剧本', 'Pull script from Google Docs'],
    'gdocs-push': ['同步剧本至 Google Docs', 'Push script to Google Docs'],
    'gsheets-sync': ['同步 Google Sheets 统筹表', 'Sync Google Sheets schedule'],
  };
  const [zh, en] = labels[action];
  return requestV3Json<WorkspaceDispatchResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/workspace/${action}`,
    {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    },
    zh,
    en,
    isZh,
  );
}

export function getScheduleCsvUrl(projectId: string, episodeId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/schedule.csv`;
}
