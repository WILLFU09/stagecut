import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compute180DegreeRig, ROOM_PRESETS } from '../../shared/presets';
import {
  normalizeBible,
  normalizeProject,
  normalizeQueue,
  normalizeSettings,
  normalizeStageLayout,
  normalizeStoryboard,
  SCHEMA_VERSION,
  type AgentQueueFile,
  type AgentQueueTask,
  type AspectRatio,
  type LocalComputeSettings,
  type ProjectMeta,
  type SeriesBible,
  type StageLayout,
  type Storyboard,
} from '../../shared/types';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(CURRENT_DIR, '../../..');
export const PROJECTS_ROOT = path.join(REPO_ROOT, 'projects');
export const CONFIG_ROOT = path.join(REPO_ROOT, 'config');
export const SETTINGS_FILE = path.join(CONFIG_ROOT, 'settings.json');

export function sanitizeSlug(raw: string, fallback = 'project'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

export function sanitizeFileName(raw: string): string {
  const base = path.basename(raw).replace(/[^a-zA-Z0-9._-]+/g, '_');
  return base || 'asset.bin';
}

export function getDefaultDownloadsDir(): string {
  return path.join(os.homedir(), 'Downloads');
}

export function getDefaultJianyingDraftRoot(): string {
  if (process.platform === 'win32') {
    const localAppData =
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(
      localAppData,
      'JianyingPro',
      'User Data',
      'Projects',
      'com.lveditor.draft',
    );
  }
  if (process.platform === 'darwin') {
    return path.join(
      os.homedir(),
      'Movies',
      'JianyingPro',
      'User Data',
      'Projects',
      'com.lveditor.draft',
    );
  }
  return path.join(os.homedir(), 'Documents', 'JianyingDrafts');
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readJsonSafe(filePath: string): Promise<unknown> {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await fs.writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fs.rename(tempPath, filePath);
}

export function getProjectDir(projectId: string): string {
  const safeId = sanitizeSlug(projectId);
  return path.join(PROJECTS_ROOT, safeId);
}

// ============================================================================
// Settings Store (`config/settings.json`)
// ============================================================================

export async function getSettings(): Promise<LocalComputeSettings> {
  const raw = await readJsonSafe(SETTINGS_FILE);
  return normalizeSettings(raw, getDefaultDownloadsDir(), getDefaultJianyingDraftRoot());
}

export async function saveSettings(
  patch: Partial<LocalComputeSettings>,
): Promise<LocalComputeSettings> {
  const current = await getSettings();
  const merged = normalizeSettings(
    { ...current, ...patch, schemaVersion: SCHEMA_VERSION },
    getDefaultDownloadsDir(),
    getDefaultJianyingDraftRoot(),
  );
  await writeJsonAtomic(SETTINGS_FILE, merged);
  return merged;
}

// ============================================================================
// Project Metadata CRUD (`projects/<id>/project.json`)
// ============================================================================

export async function ensureProjectsRoot(): Promise<void> {
  await fs.mkdir(PROJECTS_ROOT, { recursive: true });
}

export async function listProjects(): Promise<ProjectMeta[]> {
  await ensureProjectsRoot();
  const entries = await fs.readdir(PROJECTS_ROOT, { withFileTypes: true });
  const projects: ProjectMeta[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const projectFile = path.join(PROJECTS_ROOT, entry.name, 'project.json');
    if (!(await pathExists(projectFile))) continue;
    const raw = await readJsonSafe(projectFile);
    projects.push(normalizeProject(raw, entry.name));
  }

  projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return projects;
}

export async function getProject(projectId: string): Promise<ProjectMeta | null> {
  const dir = getProjectDir(projectId);
  const projectFile = path.join(dir, 'project.json');
  if (!(await pathExists(projectFile))) {
    return null;
  }
  const raw = await readJsonSafe(projectFile);
  return normalizeProject(raw, sanitizeSlug(projectId));
}

export interface CreateProjectInput {
  id?: string;
  title: string;
  synopsis?: string;
  aspectRatio?: AspectRatio;
  fps?: number;
  stylePrompt?: string;
}

export async function createProject(input: CreateProjectInput): Promise<ProjectMeta> {
  await ensureProjectsRoot();
  const baseSlug = sanitizeSlug(
    input.id || input.title,
    `drama-${Date.now().toString(36)}`,
  );
  let finalId = baseSlug;
  let suffix = 2;
  while (await pathExists(path.join(PROJECTS_ROOT, finalId, 'project.json'))) {
    finalId = `${baseSlug}-${suffix}`;
    suffix += 1;
  }

  const nowIso = new Date().toISOString();
  const project = normalizeProject(
    {
      schemaVersion: SCHEMA_VERSION,
      id: finalId,
      title: input.title.trim() || '新剧集项目',
      synopsis: input.synopsis?.trim() ?? '',
      aspectRatio: input.aspectRatio ?? '9:16',
      fps: input.fps ?? 24,
      stylePrompt: input.stylePrompt,
      defaultEpisodeId: 'ep01',
      episodes: [{ id: 'ep01', title: '第 1 集 · 开篇', index: 1 }],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    finalId,
  );

  const projectDir = getProjectDir(finalId);
  await fs.mkdir(path.join(projectDir, 'bible', 'characters'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'bible', 'locations'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'bible', 'props'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'scenes', 'sc01'), {
    recursive: true,
  });
  await fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'keyframes'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'videos'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'audio'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'blockouts'), { recursive: true });
  await fs.mkdir(path.join(projectDir, 'episodes', 'ep01', 'exports'), { recursive: true });

  const starterBible: SeriesBible = {
    schemaVersion: SCHEMA_VERSION,
    characters: [
      {
        id: 'char_lead_a',
        name: '主角 A / Lead A',
        role: '主角',
        boneStructurePrompt:
          'distinctive facial bone structure, expressive eyes, natural skin texture, film lighting',
        mannequinColor: '#38bdf8',
        heightCm: 178,
        defaultVoice: 'zh-CN-YunxiNeural',
        variants: [
          {
            id: 'var_lead_a_default',
            name: '日常主造型',
            wardrobePrompt: 'modern tailored urban jacket, dark monochrome inner shirt',
            status: 'draft',
          },
        ],
      },
      {
        id: 'char_lead_b',
        name: '主角 B / Lead B',
        role: '对手戏主角',
        boneStructurePrompt:
          'sharp jawline, calm gaze, memorable silhouette, cinematic realism',
        mannequinColor: '#f472b6',
        heightCm: 168,
        defaultVoice: 'zh-CN-XiaoxiaoNeural',
        variants: [
          {
            id: 'var_lead_b_default',
            name: '日常主造型',
            wardrobePrompt: 'minimalist trench coat, subtle silver pendant',
            status: 'draft',
          },
        ],
      },
    ],
    locations: [
      {
        id: 'loc_main',
        name: '主场景 · 街角咖啡馆卡座',
        roomPreset: 'neon_cafe_booth',
        compassNotes: ROOM_PRESETS.neon_cafe_booth.compassSummaryZh,
        lightingMood: ROOM_PRESETS.neon_cafe_booth.lightingDefaultZh,
        status: 'draft',
      },
    ],
    props: [],
  };

  const actorA = {
    characterId: 'char_lead_a',
    variantId: 'var_lead_a_default',
    label: '主角 A',
    color: '#38bdf8',
    heightCm: 178,
    position: [-1.2, 0, -0.45] as [number, number, number],
    bodyYawDeg: 0,
    pose: 'sitting_upright' as const,
    headYawDeg: 0,
    headPitchDeg: 0,
  };
  const actorB = {
    characterId: 'char_lead_b',
    variantId: 'var_lead_b_default',
    label: '主角 B',
    color: '#f472b6',
    heightCm: 168,
    position: [-1.2, 0, 0.85] as [number, number, number],
    bodyYawDeg: 180,
    pose: 'sitting_upright' as const,
    headYawDeg: 0,
    headPitchDeg: 0,
  };
  const rig = compute180DegreeRig(actorA, actorB, 1);

  const starterLayout: StageLayout = {
    schemaVersion: SCHEMA_VERSION,
    sceneId: 'sc01',
    roomPreset: 'neon_cafe_booth',
    safeSideSign: 1,
    actors: [actorA, actorB],
    fixtures: ROOM_PRESETS.neon_cafe_booth.fixtures,
    cameras: rig.cameras,
  };

  const starterStoryboard: Storyboard = {
    schemaVersion: SCHEMA_VERSION,
    episodeId: 'ep01',
    title: '第 1 集 · 开篇分镜',
    scenes: [
      {
        id: 'sc01',
        index: 1,
        title: '第一场 · 咖啡馆初次交锋',
        locationId: 'loc_main',
        timeOfDay: '雨夜 / Rainy Night',
        summary: '两位主角在窗边卡座隔桌试探彼此底牌。',
      },
    ],
    shots: [
      {
        id: 'shot_01',
        sceneId: 'sc01',
        index: 1,
        title: '双人卡座建立主镜',
        shotSize: 'MS',
        focalLengthMm: 35,
        cameraPreset: 'master',
        interpolationMode: 'single',
        durationSec: 4,
        characterIds: ['char_lead_a', 'char_lead_b'],
        variantMap: {
          char_lead_a: 'var_lead_a_default',
          char_lead_b: 'var_lead_b_default',
        },
        locationId: 'loc_main',
        propIds: [],
        actionSummary: '街景冷暖光影透过落地窗洒在桌面，两人隔桌相对而坐。',
        motionDescription: 'Slow dolly in toward booth table, warm table lamp reflections on glass.',
        speakerCharacterId: 'char_lead_a',
        dialogue: '你比约定的时间早到了十分钟。',
        veoPrompt:
          '35mm cinematic medium establishing shot inside a corner cafe booth, two leads sitting across a wooden table, warm amber lamp and street light reflections on glass window, atmospheric film grain.',
        cameraRigA: rig.master,
        keyframeACandidates: [],
        keyframeBCandidates: [],
        videoCandidates: [],
        audioTracks: { ambienceGainDb: -6 },
        status: 'planned',
      },
    ],
  };

  const starterQueue: AgentQueueFile = {
    schemaVersion: SCHEMA_VERSION,
    projectId: finalId,
    updatedAt: nowIso,
    tasks: [],
  };

  await Promise.all([
    writeJsonAtomic(path.join(projectDir, 'project.json'), project),
    writeJsonAtomic(path.join(projectDir, 'bible', 'bible.json'), starterBible),
    writeJsonAtomic(path.join(projectDir, 'episodes', 'ep01', 'storyboard.json'), starterStoryboard),
    writeJsonAtomic(
      path.join(projectDir, 'episodes', 'ep01', 'scenes', 'sc01', 'stage_layout.json'),
      starterLayout,
    ),
    writeJsonAtomic(path.join(projectDir, 'scenes', 'sc01', 'stage_layout.json'), starterLayout),
    writeJsonAtomic(path.join(projectDir, 'agent_queue.json'), starterQueue),
  ]);

  return project;
}

export async function updateProject(
  projectId: string,
  patch: Partial<ProjectMeta>,
): Promise<ProjectMeta | null> {
  const existing = await getProject(projectId);
  if (!existing) return null;
  const updated = normalizeProject(
    {
      ...existing,
      ...patch,
      id: existing.id,
      schemaVersion: SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    },
    existing.id,
  );
  await writeJsonAtomic(path.join(getProjectDir(existing.id), 'project.json'), updated);
  return updated;
}

export async function deleteProject(projectId: string): Promise<boolean> {
  const dir = getProjectDir(projectId);
  if (!(await pathExists(path.join(dir, 'project.json')))) {
    return false;
  }
  await fs.rm(dir, { recursive: true, force: true });
  return true;
}

async function touchProjectTimestamp(projectId: string): Promise<void> {
  const existing = await getProject(projectId);
  if (!existing) return;
  existing.updatedAt = new Date().toISOString();
  await writeJsonAtomic(path.join(getProjectDir(existing.id), 'project.json'), existing);
}

// ============================================================================
// Series Bible (`bible/bible.json`)
// ============================================================================

export async function getBible(projectId: string): Promise<SeriesBible> {
  const biblePath = path.join(getProjectDir(projectId), 'bible', 'bible.json');
  const raw = await readJsonSafe(biblePath);
  return normalizeBible(raw);
}

export async function saveBible(projectId: string, bibleInput: unknown): Promise<SeriesBible> {
  const normalized = normalizeBible(bibleInput);
  const biblePath = path.join(getProjectDir(projectId), 'bible', 'bible.json');
  await writeJsonAtomic(biblePath, normalized);
  await touchProjectTimestamp(projectId);
  return normalized;
}

// ============================================================================
// Storyboard (`episodes/<epId>/storyboard.json`)
// ============================================================================

export async function getStoryboard(projectId: string, episodeId: string): Promise<Storyboard> {
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const sbPath = path.join(getProjectDir(projectId), 'episodes', safeEp, 'storyboard.json');
  const raw = await readJsonSafe(sbPath);
  return normalizeStoryboard(raw, safeEp);
}

export async function saveStoryboard(
  projectId: string,
  episodeId: string,
  storyboardInput: unknown,
): Promise<Storyboard> {
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const normalized = normalizeStoryboard(storyboardInput, safeEp);
  const sbPath = path.join(getProjectDir(projectId), 'episodes', safeEp, 'storyboard.json');
  await writeJsonAtomic(sbPath, normalized);
  await touchProjectTimestamp(projectId);
  return normalized;
}

// ============================================================================
// Stage Layout (`episodes/<epId>/scenes/<scId>/stage_layout.json` & `scenes/<scId>/stage_layout.json`)
// ============================================================================

export async function getStageLayout(
  projectId: string,
  episodeId: string,
  sceneId: string,
): Promise<StageLayout> {
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const safeSc = sanitizeSlug(sceneId, 'sc01');
  const epPath = path.join(
    getProjectDir(projectId),
    'episodes',
    safeEp,
    'scenes',
    safeSc,
    'stage_layout.json',
  );
  const rootScenePath = path.join(
    getProjectDir(projectId),
    'scenes',
    safeSc,
    'stage_layout.json',
  );

  const raw = (await readJsonSafe(epPath)) ?? (await readJsonSafe(rootScenePath));
  if (raw !== null) {
    return normalizeStageLayout(raw, safeSc);
  }

  return normalizeStageLayout(
    {
      schemaVersion: SCHEMA_VERSION,
      sceneId: safeSc,
      roomPreset: 'interrogation_room',
      safeSideSign: 1,
      actors: [],
      fixtures: ROOM_PRESETS.interrogation_room.fixtures,
      cameras: [],
    },
    safeSc,
  );
}

export async function saveStageLayout(
  projectId: string,
  episodeId: string,
  sceneId: string,
  layoutInput: unknown,
): Promise<StageLayout> {
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const safeSc = sanitizeSlug(sceneId, 'sc01');
  const normalized = normalizeStageLayout(layoutInput, safeSc);

  const epPath = path.join(
    getProjectDir(projectId),
    'episodes',
    safeEp,
    'scenes',
    safeSc,
    'stage_layout.json',
  );
  const rootScenePath = path.join(
    getProjectDir(projectId),
    'scenes',
    safeSc,
    'stage_layout.json',
  );

  await Promise.all([
    writeJsonAtomic(epPath, normalized),
    writeJsonAtomic(rootScenePath, normalized),
  ]);
  await touchProjectTimestamp(projectId);
  return normalized;
}

// ============================================================================
// Agent Queue (`agent_queue.json`)
// ============================================================================

export async function getQueue(projectId: string): Promise<AgentQueueFile> {
  const safeProject = sanitizeSlug(projectId);
  const queuePath = path.join(getProjectDir(safeProject), 'agent_queue.json');
  const raw = await readJsonSafe(queuePath);
  return normalizeQueue(raw, safeProject);
}

export async function saveQueue(
  projectId: string,
  queueInput: unknown,
): Promise<AgentQueueFile> {
  const safeProject = sanitizeSlug(projectId);
  const normalized = normalizeQueue(queueInput, safeProject);
  normalized.updatedAt = new Date().toISOString();
  const queuePath = path.join(getProjectDir(safeProject), 'agent_queue.json');
  await writeJsonAtomic(queuePath, normalized);
  return normalized;
}

export type NewQueueTaskInput = Omit<
  AgentQueueTask,
  'id' | 'projectId' | 'status' | 'createdAt' | 'updatedAt'
> &
  Partial<Pick<AgentQueueTask, 'id' | 'status'>>;

export async function enqueueTasks(
  projectId: string,
  inputs: readonly NewQueueTaskInput[],
): Promise<AgentQueueFile> {
  const safeProject = sanitizeSlug(projectId);
  const current = await getQueue(safeProject);
  const nowIso = new Date().toISOString();

  const createdTasks: AgentQueueTask[] = inputs.map((item, idx) => ({
    ...item,
    id: item.id ?? `task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${idx}`,
    projectId: safeProject,
    status: item.status ?? 'pending',
    createdAt: nowIso,
    updatedAt: nowIso,
  }));

  const updated: AgentQueueFile = {
    schemaVersion: SCHEMA_VERSION,
    projectId: safeProject,
    updatedAt: nowIso,
    tasks: [...current.tasks, ...createdTasks],
  };

  const queuePath = path.join(getProjectDir(safeProject), 'agent_queue.json');
  await writeJsonAtomic(queuePath, updated);
  return updated;
}

// ============================================================================
// Multipart Asset Upload & Base64 Blockout PNG Saving
// ============================================================================

export interface SaveUploadParams {
  projectId: string;
  category?: string;
  subDir?: string;
  originalName: string;
  buffer: Buffer;
}

export async function saveUploadedAsset(
  params: SaveUploadParams,
): Promise<{ relativePath: string; mediaUrl: string }> {
  const safeProject = sanitizeSlug(params.projectId);
  const allowedCategories = new Set(['bible', 'keyframes', 'videos', 'audio', 'uploads']);
  const cat = params.category && allowedCategories.has(params.category) ? params.category : 'bible';
  const cleanSub = params.subDir ? sanitizeSlug(params.subDir, 'uploads') : 'uploads';
  const fileName = `${Date.now()}_${sanitizeFileName(params.originalName)}`;

  const relativePosix = path.posix.join(cat, cleanSub, fileName);
  const absPath = path.join(getProjectDir(safeProject), ...relativePosix.split('/'));
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, params.buffer);
  await touchProjectTimestamp(safeProject);

  return {
    relativePath: relativePosix,
    mediaUrl: `/media/${safeProject}/${relativePosix}`,
  };
}

export interface SaveBlockoutParams {
  projectId: string;
  episodeId?: string;
  shotId: string;
  slot: 'A' | 'B';
  dataUrl: string;
  updateStoryboard?: boolean;
}

export async function saveBlockoutPng(
  params: SaveBlockoutParams,
): Promise<{ relativePath: string; mediaUrl: string }> {
  const safeProject = sanitizeSlug(params.projectId);
  const safeEp = sanitizeSlug(params.episodeId ?? 'ep01', 'ep01');
  const safeShot = sanitizeSlug(params.shotId, 'shot_01');
  const slot = params.slot === 'B' ? 'B' : 'A';

  const base64Payload = params.dataUrl.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '');
  const buffer = Buffer.from(base64Payload, 'base64');

  const fileName = `${safeShot}_blockout_${slot}_${Date.now()}.png`;
  const relativePosix = path.posix.join('episodes', safeEp, 'blockouts', fileName);
  const absPath = path.join(getProjectDir(safeProject), ...relativePosix.split('/'));
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, buffer);

  if (params.updateStoryboard !== false) {
    const sb = await getStoryboard(safeProject, safeEp);
    const shot = sb.shots.find((s) => s.id === params.shotId || s.id === safeShot);
    if (shot) {
      if (slot === 'A') {
        shot.blockoutAPath = relativePosix;
      } else {
        shot.blockoutBPath = relativePosix;
        shot.interpolationMode = 'start_end';
      }
      if (shot.status === 'planned') {
        shot.status = 'blockout_ready';
      }
      await saveStoryboard(safeProject, safeEp, sb);
    }
  }

  return {
    relativePath: relativePosix,
    mediaUrl: `/media/${safeProject}/${relativePosix}`,
  };
}
