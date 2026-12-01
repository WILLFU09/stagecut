import type {
  AgentQueueFile,
  AgentQueueTask,
  AspectRatio,
  HardwareProfile,
  LocalComputeSettings,
  ProjectMeta,
  SeriesBible,
  StageLayout,
  Storyboard,
  SystemOpenPathTarget,
  SystemOverviewResponse,
} from '../shared/types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`HTTP ${res.status}: ${errText}`);
  }

  return (await res.json()) as T;
}

export function toMediaUrl(projectId: string, relativePath?: string): string {
  if (!relativePath || !relativePath.trim()) return '';
  const trimmed = relativePath.trim();
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:')
  ) {
    return trimmed;
  }
  if (trimmed.startsWith('/media/')) {
    const needsEncoding = /[^\x21-\x7e]|\s/.test(trimmed);
    if (!needsEncoding) {
      return trimmed;
    }
    const rest = trimmed.slice('/media/'.length).replace(/\\/g, '/');
    const encodedRest = rest
      .split('/')
      .filter(Boolean)
      .map((seg) => {
        try {
          return encodeURIComponent(decodeURIComponent(seg));
        } catch {
          return encodeURIComponent(seg);
        }
      })
      .join('/');
    return `/media/${encodedRest}`;
  }
  const cleanRel = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  const encodedSegments = cleanRel
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment));
  return `/media/${encodeURIComponent(projectId)}/${encodedSegments.join('/')}`;
}

export function fetchHardware(refresh = false): Promise<HardwareProfile> {
  return requestJson<HardwareProfile>(`/api/hardware${refresh ? '?refresh=1' : ''}`);
}

export function fetchSystemOverview(): Promise<SystemOverviewResponse> {
  return requestJson<SystemOverviewResponse>('/api/system/overview');
}

export function openSystemPathApi(payload: {
  target?: SystemOpenPathTarget;
  projectId?: string;
  subDir?: string;
  path?: string;
}): Promise<{ ok: boolean; targetPath: string; suppressed?: boolean }> {
  return requestJson<{ ok: boolean; targetPath: string; suppressed?: boolean }>(
    '/api/system/open-path',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export function fetchSettings(): Promise<LocalComputeSettings> {
  return requestJson<LocalComputeSettings>('/api/settings');
}

export function updateSettings(
  patch: Partial<LocalComputeSettings>,
): Promise<LocalComputeSettings> {
  return requestJson<LocalComputeSettings>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export function fetchProjects(): Promise<ProjectMeta[]> {
  return requestJson<ProjectMeta[]>('/api/projects');
}

export interface CreateProjectPayload {
  title: string;
  synopsis?: string;
  aspectRatio: AspectRatio;
  fps?: number;
  stylePrompt?: string;
}

export function createProjectApi(payload: CreateProjectPayload): Promise<ProjectMeta> {
  return requestJson<ProjectMeta>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateProjectApi(
  projectId: string,
  patch: Partial<ProjectMeta>,
): Promise<ProjectMeta> {
  return requestJson<ProjectMeta>(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function deleteProjectApi(
  projectId: string,
  opts?: { onlyIfEmpty?: boolean },
): Promise<{ ok: boolean; deletedId: string }> {
  const qs = opts?.onlyIfEmpty ? '?onlyIfEmpty=true' : '';
  return requestJson<{ ok: boolean; deletedId: string }>(
    `/api/projects/${encodeURIComponent(projectId)}${qs}`,
    { method: 'DELETE' },
  );
}

export function fetchBible(projectId: string): Promise<SeriesBible> {
  return requestJson<SeriesBible>(`/api/projects/${encodeURIComponent(projectId)}/bible`);
}

export function saveBibleApi(projectId: string, bible: SeriesBible): Promise<SeriesBible> {
  return requestJson<SeriesBible>(`/api/projects/${encodeURIComponent(projectId)}/bible`, {
    method: 'PUT',
    body: JSON.stringify(bible),
  });
}

export function fetchStoryboard(projectId: string, episodeId: string): Promise<Storyboard> {
  return requestJson<Storyboard>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/storyboard`,
  );
}

export function saveStoryboardApi(
  projectId: string,
  episodeId: string,
  storyboard: Storyboard,
): Promise<Storyboard> {
  return requestJson<Storyboard>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/storyboard`,
    {
      method: 'PUT',
      body: JSON.stringify(storyboard),
    },
  );
}

export function fetchStageLayout(
  projectId: string,
  episodeId: string,
  sceneId: string,
): Promise<StageLayout> {
  return requestJson<StageLayout>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/scenes/${encodeURIComponent(sceneId)}/stage-layout`,
  );
}

export function saveStageLayoutApi(
  projectId: string,
  episodeId: string,
  sceneId: string,
  layout: StageLayout,
): Promise<StageLayout> {
  return requestJson<StageLayout>(
    `/api/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}/scenes/${encodeURIComponent(sceneId)}/stage-layout`,
    {
      method: 'PUT',
      body: JSON.stringify(layout),
    },
  );
}

export function fetchQueue(projectId: string): Promise<AgentQueueFile> {
  return requestJson<AgentQueueFile>(`/api/projects/${encodeURIComponent(projectId)}/queue`);
}

export function saveQueueApi(projectId: string, queue: AgentQueueFile): Promise<AgentQueueFile> {
  return requestJson<AgentQueueFile>(`/api/projects/${encodeURIComponent(projectId)}/queue`, {
    method: 'PUT',
    body: JSON.stringify(queue),
  });
}

export type EnqueueTaskDraft = Omit<
  AgentQueueTask,
  'id' | 'projectId' | 'status' | 'createdAt' | 'updatedAt'
>;

export function enqueueTasksApi(
  projectId: string,
  tasks: readonly EnqueueTaskDraft[],
): Promise<AgentQueueFile> {
  return requestJson<AgentQueueFile>(`/api/projects/${encodeURIComponent(projectId)}/queue`, {
    method: 'POST',
    body: JSON.stringify({ tasks }),
  });
}

export async function uploadAssetApi(
  projectId: string,
  file: File,
  category = 'bible',
  subDir = 'uploads',
): Promise<{ relativePath: string; mediaUrl: string }> {
  const form = new FormData();
  form.append('file', file);
  form.append('category', category);
  form.append('subDir', subDir);
  return requestJson<{ relativePath: string; mediaUrl: string }>(
    `/api/projects/${encodeURIComponent(projectId)}/upload`,
    {
      method: 'POST',
      body: form,
    },
  );
}

export function saveBlockoutApi(
  projectId: string,
  payload: {
    episodeId?: string;
    shotId: string;
    slot: 'A' | 'B';
    dataUrl: string;
    updateStoryboard?: boolean;
  },
): Promise<{ relativePath: string; mediaUrl: string }> {
  return requestJson<{ relativePath: string; mediaUrl: string }>(
    `/api/projects/${encodeURIComponent(projectId)}/blockout`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}
