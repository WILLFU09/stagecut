import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { compute180DegreeRig, ROOM_PRESETS, STUDIO_DIRS } from '../../shared/presets';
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
import {
  configureRuntimePaths as configureBaseRuntimePaths,
  getAppRoot,
  getClientDistRoot,
  getConfigRoot,
  getDataRoot,
  getExtensionDirPath,
  getPythonToolsDir,
  getResourcesRoot,
  getRuntimeMode,
  getRuntimePaths,
  getSettingsFile,
  type ResolvedRuntimePaths,
  type RuntimePathsConfig,
} from './runtimePaths';

export {
  getAppRoot,
  getClientDistRoot,
  getConfigRoot,
  getDataRoot,
  getExtensionDirPath,
  getPythonToolsDir,
  getResourcesRoot,
  getRuntimeMode,
  getRuntimePaths,
  getSettingsFile,
  type ResolvedRuntimePaths,
  type RuntimePathsConfig,
};

export let REPO_ROOT = getAppRoot();
export let APP_ROOT = getAppRoot();
export let RESOURCES_ROOT = getResourcesRoot();
export let CLIENT_DIST_ROOT = getClientDistRoot();
export let DATA_ROOT = getDataRoot();
export let CONFIG_ROOT = getConfigRoot();
export let SETTINGS_FILE = getSettingsFile();

const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

function isExistingDirectorySync(targetPath: string): boolean {
  try {
    return fsSync.statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Synchronously detects a mounted Google Drive "我的云端硬盘" / "My Drive" root on Windows.
 * Checks `G:` first, then scans `D:` through `Z:`.
 */
export function detectGoogleDriveMyDriveRoot(): string | null {
  if (process.platform !== 'win32') {
    return null;
  }

  const folderNames = ['我的云端硬盘', 'My Drive'] as const;
  const priorityCandidates = folderNames.map((name) => path.win32.join('G:\\', name));
  for (const candidate of priorityCandidates) {
    if (isExistingDirectorySync(candidate)) {
      return candidate;
    }
  }

  const driveLetters = 'DEFGHIJKLMNOPQRSTUVWXYZ';
  for (const letter of driveLetters) {
    if (letter === 'G') continue;
    for (const name of folderNames) {
      const candidate = path.win32.join(`${letter}:\\`, name);
      if (isExistingDirectorySync(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

export function getDefaultProjectsRoot(): string {
  const envOverride = process.env.STAGECUT_PROJECTS_ROOT?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  return getRuntimePaths().defaultProjectsRoot;
}

export function configureRuntimePaths(
  overrides: RuntimePathsConfig = {},
): ResolvedRuntimePaths {
  const resolved = configureBaseRuntimePaths(overrides);
  REPO_ROOT = resolved.appRoot;
  APP_ROOT = resolved.appRoot;
  RESOURCES_ROOT = resolved.resourcesRoot;
  CLIENT_DIST_ROOT = resolved.clientDistRoot;
  DATA_ROOT = resolved.dataRoot;
  CONFIG_ROOT = resolved.configRoot;
  SETTINGS_FILE = resolved.settingsFile;
  applyProjectsRoot(overrides.projectsRoot);
  return resolved;
}

export function getDefaultGoogleDriveSyncRoot(): string {
  const envOverride = process.env.STAGECUT_GDRIVE_SYNC_ROOT?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  const driveRoot = detectGoogleDriveMyDriveRoot();
  if (driveRoot) {
    return path.join(driveRoot, STUDIO_DIRS.rootFolderName);
  }
  if (process.platform === 'win32') {
    return path.win32.join('G:\\我的云端硬盘', STUDIO_DIRS.rootFolderName);
  }
  return path.join(os.homedir(), 'Google Drive', STUDIO_DIRS.rootFolderName);
}

export function isGoogleDriveMounted(): boolean {
  const envOverride = process.env.STAGECUT_GDRIVE_SYNC_ROOT?.trim();
  if (envOverride) {
    const resolved = path.resolve(envOverride);
    return isExistingDirectorySync(resolved) || isExistingDirectorySync(path.dirname(resolved));
  }
  return detectGoogleDriveMyDriveRoot() !== null;
}

let currentProjectsRoot = getDefaultProjectsRoot();
export let PROJECTS_ROOT = currentProjectsRoot;

export function getProjectsRoot(): string {
  const envOverride = process.env.STAGECUT_PROJECTS_ROOT?.trim();
  if (envOverride) {
    const resolved = path.resolve(envOverride);
    if (currentProjectsRoot !== resolved) {
      currentProjectsRoot = resolved;
      PROJECTS_ROOT = resolved;
    }
  }
  return currentProjectsRoot;
}

function applyProjectsRoot(nextRoot?: string): string {
  const envOverride = process.env.STAGECUT_PROJECTS_ROOT?.trim();
  if (envOverride) {
    currentProjectsRoot = path.resolve(envOverride);
  } else if (nextRoot && nextRoot.trim().length > 0) {
    currentProjectsRoot = path.resolve(nextRoot.trim());
  } else {
    currentProjectsRoot = getDefaultProjectsRoot();
  }
  PROJECTS_ROOT = currentProjectsRoot;
  return currentProjectsRoot;
}

export function toColabDrivePath(absProjectPath: string): string | undefined {
  const normalized = absProjectPath.replace(/\\/g, '/').trim();
  if (!normalized) return undefined;
  const match = normalized.match(/(?:^|\/)(?:我的云端硬盘|My Drive)(?:\/(.*))?$/i);
  if (!match) {
    return undefined;
  }
  const tail = (match[1] ?? '').replace(/^\/+|\/+$/g, '');
  return tail ? `/content/drive/MyDrive/${tail}` : '/content/drive/MyDrive';
}

export function encodeMediaUrl(projectId: string, relativePosix?: string): string {
  if (!relativePosix || !relativePosix.trim()) {
    return '';
  }
  const trimmed = relativePosix.trim();
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/media/') ||
    trimmed.startsWith('data:')
  ) {
    return trimmed;
  }
  const cleanRel = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  const encodedSegments = cleanRel
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `/media/${encodeURIComponent(projectId)}/${encodedSegments}`;
}

export function sanitizeSlug(raw: string, fallback = '未命名剧集'): string {
  const cleaned = raw
    .trim()
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '-')
    .replace(/\.\.+/g, '-')
    .replace(/[^\p{L}\p{N}_\-·.]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^[\s.-]+|[\s.-]+$/g, '');
  const limited = Array.from(cleaned)
    .slice(0, 64)
    .join('')
    .replace(/^[\s.-]+|[\s.-]+$/g, '');

  if (!limited || WINDOWS_RESERVED_NAME_RE.test(limited)) {
    return fallback;
  }
  return limited;
}

export function sanitizeFileName(raw: string): string {
  const base = path.basename(raw.replace(/\\/g, '/')).trim();
  const ext = path.extname(base);
  const stemRaw = ext ? base.slice(0, base.length - ext.length) : base;
  const safeExt = ext.replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
  const safeStem = stemRaw
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/[^\p{L}\p{N}_\-·.()（）\s]+/gu, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[\s._-]+|[\s._-]+$/g, '');
  const limitedStem = Array.from(safeStem).slice(0, 80).join('');

  if (!limitedStem || WINDOWS_RESERVED_NAME_RE.test(limitedStem)) {
    return `asset${safeExt || '.bin'}`;
  }
  return `${limitedStem}${safeExt}`;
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

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function isTransientDriveFsError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return (
    code === 'ENOENT' ||
    code === 'EPERM' ||
    code === 'EBUSY' ||
    code === 'EAGAIN' ||
    code === 'ENOTEMPTY' ||
    code === 'EACCES'
  );
}

/**
 * Recursively removes a directory reliably on virtual cloud filesystems (Google DriveFS / WinFsp)
 * by combining Node's built-in `maxRetries` with an outer transient-lock retry loop.
 */
export async function removeDirSafe(targetPath: string): Promise<void> {
  const resolved = path.resolve(targetPath);
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await fs.rm(resolved, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 120,
      });
      if (!(await pathExists(resolved))) {
        return;
      }
    } catch (err) {
      if (!isTransientDriveFsError(err) || attempt === 5) {
        throw err;
      }
    }
    await sleepMs(160 * attempt);
  }
}

/**
 * Creates a directory tree reliably on virtual cloud filesystems (e.g. Google DriveFS / WinFsp)
 * by creating ancestors sequentially and retrying transient DriveFS handle races.
 */
export async function ensureDirSafe(dirPath: string): Promise<void> {
  const resolved = path.resolve(dirPath);
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      await fs.mkdir(resolved, { recursive: true });
      return;
    } catch (err) {
      if (!isTransientDriveFsError(err) || attempt === 4) {
        throw err;
      }
      const parent = path.dirname(resolved);
      if (parent && parent !== resolved) {
        await fs.mkdir(parent, { recursive: true }).catch(() => undefined);
      }
      await sleepMs(45 * attempt);
    }
  }
}

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await ensureDirSafe(dir);
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}`;
  await fs.writeFile(tempPath, serialized, 'utf8');

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await fs.rename(tempPath, filePath);
      return;
    } catch (err) {
      if (!isTransientDriveFsError(err) || attempt === 3) {
        await fs.writeFile(filePath, serialized, 'utf8');
        await fs.rm(tempPath, { force: true }).catch(() => undefined);
        return;
      }
      await sleepMs(45 * attempt);
    }
  }
}

async function resolveReadablePath(candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    if (await pathExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function resolveWritableJsonPath(
  systemPath: string,
  legacyPath: string,
): Promise<string> {
  if (await pathExists(systemPath)) {
    return systemPath;
  }
  if (await pathExists(legacyPath)) {
    return legacyPath;
  }
  return systemPath;
}

export function getProjectDir(projectId: string): string {
  const safeId = sanitizeSlug(projectId);
  return path.join(getProjectsRoot(), safeId);
}

export function getSystemDir(projectId: string): string {
  return path.join(getProjectDir(projectId), STUDIO_DIRS.system);
}

export function getProjectJsonPath(projectId: string): string {
  return path.join(getSystemDir(projectId), 'project.json');
}

function getLegacyProjectJsonPath(projectId: string): string {
  return path.join(getProjectDir(projectId), 'project.json');
}

export function getBibleJsonPath(projectId: string): string {
  return path.join(getSystemDir(projectId), 'bible.json');
}

function getLegacyBibleJsonPath(projectId: string): string {
  return path.join(getProjectDir(projectId), 'bible', 'bible.json');
}

export function getQueueJsonPath(projectId: string): string {
  return path.join(getSystemDir(projectId), 'agent_queue.json');
}

function getLegacyQueueJsonPath(projectId: string): string {
  return path.join(getProjectDir(projectId), 'agent_queue.json');
}

export function getStoryboardJsonPath(projectId: string, episodeId: string): string {
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  return path.join(getSystemDir(projectId), 'episodes', safeEp, 'storyboard.json');
}

function getLegacyStoryboardJsonPath(projectId: string, episodeId: string): string {
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  return path.join(getProjectDir(projectId), 'episodes', safeEp, 'storyboard.json');
}

export function getStageLayoutJsonPath(
  projectId: string,
  episodeId: string,
  sceneId: string,
): string {
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const safeSc = sanitizeSlug(sceneId, 'sc01');
  return path.join(
    getSystemDir(projectId),
    'episodes',
    safeEp,
    'scenes',
    safeSc,
    'stage_layout.json',
  );
}

export function getEpisodeExportHistoryPath(projectId: string, episodeId: string): string {
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  return path.join(getSystemDir(projectId), 'episodes', safeEp, 'exports_history.json');
}

export function getEpisodeSlatesDir(projectId: string, episodeId: string): string {
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  return path.join(getSystemDir(projectId), 'episodes', safeEp, '_slates');
}

// ============================================================================
// Settings Store (`config/settings.json`)
// ============================================================================

export async function getSettings(): Promise<LocalComputeSettings> {
  const raw = await readJsonSafe(getSettingsFile());
  const settings = normalizeSettings(
    raw,
    getDefaultDownloadsDir(),
    getDefaultJianyingDraftRoot(),
    getDefaultProjectsRoot(),
    getDefaultGoogleDriveSyncRoot(),
  );
  if (!process.env.STAGECUT_PROJECTS_ROOT?.trim() && settings.projectsRootDir?.trim()) {
    applyProjectsRoot(settings.projectsRootDir);
  } else {
    applyProjectsRoot();
  }
  return settings;
}

export async function saveSettings(
  patch: Partial<LocalComputeSettings>,
): Promise<LocalComputeSettings> {
  const current = await getSettings();
  const merged = normalizeSettings(
    { ...current, ...patch, schemaVersion: SCHEMA_VERSION },
    getDefaultDownloadsDir(),
    getDefaultJianyingDraftRoot(),
    getDefaultProjectsRoot(),
    getDefaultGoogleDriveSyncRoot(),
  );
  await writeJsonAtomic(getSettingsFile(), merged);
  if (!process.env.STAGECUT_PROJECTS_ROOT?.trim() && merged.projectsRootDir?.trim()) {
    applyProjectsRoot(merged.projectsRootDir);
  } else {
    applyProjectsRoot();
  }
  await ensureProjectsRoot();
  return merged;
}

// ============================================================================
// Project Metadata CRUD (`99_系统工程档案/project.json` w/ Legacy Fallback)
// ============================================================================

export async function ensureProjectsRoot(): Promise<void> {
  await ensureDirSafe(getProjectsRoot());
}

/**
 * Ensures the canonical 01~07 + 99 Chinese studio directories exist sequentially
 * to prevent WinFsp/Google DriveFS concurrent parent-mkdir ENOENT races.
 */
export async function ensureProjectDirectoryTree(
  projectId: string,
  episodeId = 'ep01',
  sceneId = 'sc01',
): Promise<void> {
  const projectDir = getProjectDir(projectId);
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const safeSc = sanitizeSlug(sceneId, 'sc01');

  const orderedSubdirs = [
    '',
    STUDIO_DIRS.scripts,
    STUDIO_DIRS.masters,
    STUDIO_DIRS.mastersCharacters,
    STUDIO_DIRS.mastersLocations,
    STUDIO_DIRS.mastersProps,
    STUDIO_DIRS.mastersUploads,
    STUDIO_DIRS.blockouts,
    STUDIO_DIRS.keyframes,
    STUDIO_DIRS.videos,
    STUDIO_DIRS.audio,
    STUDIO_DIRS.exports,
    STUDIO_DIRS.system,
    path.posix.join(STUDIO_DIRS.system, 'episodes'),
    path.posix.join(STUDIO_DIRS.system, 'episodes', safeEp),
    path.posix.join(STUDIO_DIRS.system, 'episodes', safeEp, 'scenes'),
    path.posix.join(STUDIO_DIRS.system, 'episodes', safeEp, 'scenes', safeSc),
  ];

  for (const rel of orderedSubdirs) {
    const absTarget = rel ? path.join(projectDir, ...rel.split('/')) : projectDir;
    await ensureDirSafe(absTarget);
  }
}

export async function listProjects(): Promise<ProjectMeta[]> {
  await ensureProjectsRoot();
  const root = getProjectsRoot();
  const entries = await fs.readdir(root, { withFileTypes: true });
  const projects: ProjectMeta[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const projectDir = path.join(root, entry.name);
    const projectFile = await resolveReadablePath([
      path.join(projectDir, STUDIO_DIRS.system, 'project.json'),
      path.join(projectDir, 'project.json'),
    ]);
    if (!projectFile) continue;
    const raw = await readJsonSafe(projectFile);
    projects.push(normalizeProject(raw, entry.name));
  }

  projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return projects;
}

export async function getProject(projectId: string): Promise<ProjectMeta | null> {
  const safeId = sanitizeSlug(projectId);
  const projectFile = await resolveReadablePath([
    getProjectJsonPath(safeId),
    getLegacyProjectJsonPath(safeId),
  ]);
  if (!projectFile) {
    return null;
  }
  const raw = await readJsonSafe(projectFile);
  return normalizeProject(raw, safeId);
}

export interface CreateProjectInput {
  id?: string;
  title: string;
  synopsis?: string;
  aspectRatio?: AspectRatio;
  fps?: number;
  stylePrompt?: string;
}

function buildStarterBible(): SeriesBible {
  return {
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
}

export async function createProject(input: CreateProjectInput): Promise<ProjectMeta> {
  await ensureProjectsRoot();
  const root = getProjectsRoot();
  const baseSlug = sanitizeSlug(
    input.id || input.title,
    `剧集_${Date.now().toString(36)}`,
  );
  let finalId = baseSlug;
  let suffix = 2;
  while (
    (await pathExists(path.join(root, finalId, STUDIO_DIRS.system, 'project.json'))) ||
    (await pathExists(path.join(root, finalId, 'project.json')))
  ) {
    finalId = `${baseSlug}-${suffix}`;
    suffix += 1;
  }

  const nowIso = new Date().toISOString();
  const project = normalizeProject(
    {
      schemaVersion: SCHEMA_VERSION,
      id: finalId,
      title: input.title.trim() || '未命名剧集',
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

  await ensureProjectDirectoryTree(finalId, 'ep01', 'sc01');

  const starterBible: SeriesBible = buildStarterBible();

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
  const rig = compute180DegreeRig(actorA, actorB, 1, { roomPreset: 'neon_cafe_booth', aspectRatio: project.aspectRatio });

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

  await writeJsonAtomic(getProjectJsonPath(finalId), project);
  await writeJsonAtomic(getBibleJsonPath(finalId), starterBible);
  await writeJsonAtomic(getStoryboardJsonPath(finalId, 'ep01'), starterStoryboard);
  await writeJsonAtomic(getStageLayoutJsonPath(finalId, 'ep01', 'sc01'), starterLayout);
  await writeJsonAtomic(getQueueJsonPath(finalId), starterQueue);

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
  const targetPath = await resolveWritableJsonPath(
    getProjectJsonPath(existing.id),
    getLegacyProjectJsonPath(existing.id),
  );
  await writeJsonAtomic(targetPath, updated);
  return updated;
}

async function strictPathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

export async function isProjectRollbackEmpty(projectId: string): Promise<boolean> {
  // Fail closed on ANY I/O / permission error so protected rollback can NEVER delete an unreadable or modified project.
  try {
    const safeId = sanitizeSlug(projectId);
    const project = await getProject(safeId);
    if (!project) {
      return false;
    }
    if (project.updatedAt !== project.createdAt) {
      return false;
    }
    const projectDir = getProjectDir(safeId);
    const epId = project.defaultEpisodeId || 'ep01';

    // 1. Check canonical coach session filename (`gemini_coach.json`) across all episodes (new & legacy roots)
    const episodeRoots = [
      path.join(projectDir, STUDIO_DIRS.system, 'episodes'),
      path.join(projectDir, 'episodes'),
    ];
    const episodeIds = new Set<string>([epId, ...project.episodes.map((e) => e.id)]);
    for (const root of episodeRoots) {
      try {
        const dirs = await fs.readdir(root, { withFileTypes: true });
        for (const d of dirs) {
          if (d.isDirectory()) episodeIds.add(d.name);
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
          return false;
        }
      }
    }

    for (const id of episodeIds) {
      const coachCandidates = [
        path.join(projectDir, STUDIO_DIRS.system, 'episodes', id, 'gemini_coach.json'),
        path.join(projectDir, 'episodes', id, 'gemini_coach.json'),
        path.join(projectDir, STUDIO_DIRS.system, 'episodes', id, 'gemini_coach_session.json'),
        path.join(projectDir, 'episodes', id, 'gemini_coach_session.json'),
      ];
      for (const candidate of coachCandidates) {
        if (await strictPathExists(candidate)) {
          return false;
        }
      }

      // 2. Check if any non-seed story_blueprint.json exists
      const bpCandidates = [
        path.join(projectDir, STUDIO_DIRS.system, 'episodes', id, 'story_blueprint.json'),
        path.join(projectDir, 'episodes', id, 'story_blueprint.json'),
      ];
      for (const candidate of bpCandidates) {
        if (await strictPathExists(candidate)) {
          const rawText = await fs.readFile(candidate, 'utf8');
          const parsed = JSON.parse(rawText) as unknown;
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            !Array.isArray(parsed) &&
            (parsed as Record<string, unknown>).generatedBy !== 'seed'
          ) {
            return false;
          }
        }
      }
    }

    // 3. Check if Series Bible has been edited away from the untouched createProject starter defaults
    const currentBible = await getBible(safeId);
    if (JSON.stringify(normalizeBible(currentBible)) !== JSON.stringify(normalizeBible(buildStarterBible()))) {
      return false;
    }

    // 4. Check if any generated scripts or director guides exist in 01_剧本与导演讲义
    const scriptsDir = path.join(projectDir, STUDIO_DIRS.scripts);
    try {
      const entries = await fs.readdir(scriptsDir);
      if (entries.some((name) => !name.startsWith('.'))) {
        return false;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
        return false;
      }
    }

    // 5. Check if storyboard has been edited beyond the exact createProject starter placeholder
    const sb = await getStoryboard(safeId, epId);
    if (sb.scenes.length !== 1 || sb.shots.length !== 1) {
      return false;
    }
    const starterShot = sb.shots[0]!;
    const isUntouchedStarterShot =
      starterShot.id === 'shot_01' &&
      starterShot.title === '双人卡座建立主镜' &&
      starterShot.dialogue === '你比约定的时间早到了十分钟。' &&
      starterShot.actionSummary === '街景冷暖光影透过落地窗洒在桌面，两人隔桌相对而坐。' &&
      starterShot.shotSize === 'MS' &&
      starterShot.focalLengthMm === 35 &&
      starterShot.durationSec === 4 &&
      starterShot.keyframeACandidates.length === 0 &&
      starterShot.keyframeBCandidates.length === 0 &&
      starterShot.videoCandidates.length === 0;
    if (!isUntouchedStarterShot) {
      return false;
    }

    // 6. Check if 3D stage layout has been edited beyond untouched starter blocking
    const layout = await getStageLayout(safeId, epId, 'sc01');
    if (layout.roomPreset !== 'neon_cafe_booth' || layout.actors.length !== 2) {
      return false;
    }
    const a0 = layout.actors[0]!;
    const a1 = layout.actors[1]!;
    const isUntouchedStage =
      a0.characterId === 'char_lead_a' &&
      a0.bodyYawDeg === 0 &&
      a0.pose === 'sitting_upright' &&
      a0.headYawDeg === 0 &&
      a0.headPitchDeg === 0 &&
      a1.characterId === 'char_lead_b' &&
      a1.bodyYawDeg === 180 &&
      a1.pose === 'sitting_upright' &&
      a1.headYawDeg === 0 &&
      a1.headPitchDeg === 0;
    if (!isUntouchedStage) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export async function deleteProject(projectId: string): Promise<boolean> {
  const safeId = sanitizeSlug(projectId);
  const projectFile = await resolveReadablePath([
    getProjectJsonPath(safeId),
    getLegacyProjectJsonPath(safeId),
  ]);
  if (!projectFile) {
    return false;
  }
  await removeDirSafe(getProjectDir(safeId));
  return true;
}

async function touchProjectTimestamp(projectId: string): Promise<void> {
  const existing = await getProject(projectId);
  if (!existing) return;
  existing.updatedAt = new Date().toISOString();
  const targetPath = await resolveWritableJsonPath(
    getProjectJsonPath(existing.id),
    getLegacyProjectJsonPath(existing.id),
  );
  await writeJsonAtomic(targetPath, existing);
}

// ============================================================================
// Series Bible (`99_系统工程档案/bible.json` w/ Legacy Fallback)
// ============================================================================

export async function getBible(projectId: string): Promise<SeriesBible> {
  const safeId = sanitizeSlug(projectId);
  const biblePath = await resolveReadablePath([
    getBibleJsonPath(safeId),
    getLegacyBibleJsonPath(safeId),
  ]);
  const raw = biblePath ? await readJsonSafe(biblePath) : null;
  return normalizeBible(raw);
}

export async function saveBible(projectId: string, bibleInput: unknown): Promise<SeriesBible> {
  const safeId = sanitizeSlug(projectId);
  const normalized = normalizeBible(bibleInput);
  const targetPath = await resolveWritableJsonPath(
    getBibleJsonPath(safeId),
    getLegacyBibleJsonPath(safeId),
  );
  await writeJsonAtomic(targetPath, normalized);
  await touchProjectTimestamp(safeId);
  return normalized;
}

// ============================================================================
// Storyboard (`99_系统工程档案/episodes/<epId>/storyboard.json` w/ Legacy Fallback)
// ============================================================================

export async function getStoryboard(projectId: string, episodeId: string): Promise<Storyboard> {
  const safeId = sanitizeSlug(projectId);
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const sbPath = await resolveReadablePath([
    getStoryboardJsonPath(safeId, safeEp),
    getLegacyStoryboardJsonPath(safeId, safeEp),
  ]);
  const raw = sbPath ? await readJsonSafe(sbPath) : null;
  return normalizeStoryboard(raw, safeEp);
}

export async function saveStoryboard(
  projectId: string,
  episodeId: string,
  storyboardInput: unknown,
): Promise<Storyboard> {
  return withStoryboardWrite(projectId, episodeId, () => writeStoryboard(projectId, episodeId, storyboardInput));
}

// Serialize a storyboard read/modify/write with other saves to the same episode.
// In particular a slow media download must not overwrite a second returning shot.
const storyboardWrites = new Map<string, Promise<unknown>>();
function withStoryboardWrite<T>(
  projectId: string,
  episodeId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const key = getStoryboardJsonPath(projectId, episodeId);
  const previous = storyboardWrites.get(key) ?? Promise.resolve();
  const result = previous.catch(() => undefined).then(operation);
  storyboardWrites.set(key, result);
  const release = () => { if (storyboardWrites.get(key) === result) storyboardWrites.delete(key); };
  void result.then(release, release);
  return result;
}

export function updateStoryboard(
  projectId: string,
  episodeId: string,
  mutate: (board: Storyboard) => boolean,
): Promise<boolean> {
  return withStoryboardWrite(projectId, episodeId, async () => {
    const board = await getStoryboard(projectId, episodeId);
    if (!mutate(board)) return false;
    await writeStoryboard(projectId, episodeId, board);
    return true;
  });
}

async function writeStoryboard(
  projectId: string,
  episodeId: string,
  storyboardInput: unknown,
): Promise<Storyboard> {
  const safeId = sanitizeSlug(projectId);
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const normalized = normalizeStoryboard(storyboardInput, safeEp);
  const targetPath = await resolveWritableJsonPath(
    getStoryboardJsonPath(safeId, safeEp),
    getLegacyStoryboardJsonPath(safeId, safeEp),
  );
  await writeJsonAtomic(targetPath, normalized);
  await touchProjectTimestamp(safeId);
  return normalized;
}

// ============================================================================
// Stage Layout (`99_系统工程档案/episodes/<epId>/scenes/<scId>/stage_layout.json` w/ Legacy Fallback)
// ============================================================================

export async function getStageLayout(
  projectId: string,
  episodeId: string,
  sceneId: string,
): Promise<StageLayout> {
  const safeId = sanitizeSlug(projectId);
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const safeSc = sanitizeSlug(sceneId, 'sc01');
  const projectDir = getProjectDir(safeId);

  const layoutPath = await resolveReadablePath([
    getStageLayoutJsonPath(safeId, safeEp, safeSc),
    path.join(projectDir, 'episodes', safeEp, 'scenes', safeSc, 'stage_layout.json'),
    path.join(projectDir, 'scenes', safeSc, 'stage_layout.json'),
  ]);

  const raw = layoutPath ? await readJsonSafe(layoutPath) : null;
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
  const safeId = sanitizeSlug(projectId);
  const safeEp = sanitizeSlug(episodeId, 'ep01');
  const safeSc = sanitizeSlug(sceneId, 'sc01');
  const normalized = normalizeStageLayout(layoutInput, safeSc);

  const systemLayoutPath = getStageLayoutJsonPath(safeId, safeEp, safeSc);
  const legacyEpPath = path.join(
    getProjectDir(safeId),
    'episodes',
    safeEp,
    'scenes',
    safeSc,
    'stage_layout.json',
  );
  const targetPath = await resolveWritableJsonPath(systemLayoutPath, legacyEpPath);

  await writeJsonAtomic(targetPath, normalized);
  await touchProjectTimestamp(safeId);
  return normalized;
}

// ============================================================================
// Agent Queue (`99_系统工程档案/agent_queue.json` w/ Legacy Fallback)
// ============================================================================

export async function getQueue(projectId: string): Promise<AgentQueueFile> {
  const safeProject = sanitizeSlug(projectId);
  const queuePath = await resolveReadablePath([
    getQueueJsonPath(safeProject),
    getLegacyQueueJsonPath(safeProject),
  ]);
  const raw = queuePath ? await readJsonSafe(queuePath) : null;
  return normalizeQueue(raw, safeProject);
}

export async function saveQueue(
  projectId: string,
  queueInput: unknown,
): Promise<AgentQueueFile> {
  const safeProject = sanitizeSlug(projectId);
  const normalized = normalizeQueue(queueInput, safeProject);
  normalized.updatedAt = new Date().toISOString();
  const targetPath = await resolveWritableJsonPath(
    getQueueJsonPath(safeProject),
    getLegacyQueueJsonPath(safeProject),
  );
  await writeJsonAtomic(targetPath, normalized);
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

  const targetPath = await resolveWritableJsonPath(
    getQueueJsonPath(safeProject),
    getLegacyQueueJsonPath(safeProject),
  );
  await writeJsonAtomic(targetPath, updated);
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

function resolveUploadTargetDir(category: string, subDir?: string): {
  dirPosix: string;
  filePrefix: string;
} {
  const cleanSub = subDir ? sanitizeSlug(subDir, 'uploads') : 'uploads';
  if (category === 'bible') {
    if (cleanSub === 'characters') {
      return { dirPosix: STUDIO_DIRS.mastersCharacters, filePrefix: '' };
    }
    if (cleanSub === 'locations') {
      return { dirPosix: STUDIO_DIRS.mastersLocations, filePrefix: '' };
    }
    if (cleanSub === 'props') {
      return { dirPosix: STUDIO_DIRS.mastersProps, filePrefix: '' };
    }
    return { dirPosix: STUDIO_DIRS.mastersUploads, filePrefix: '' };
  }
  if (category === 'keyframes') {
    return {
      dirPosix: STUDIO_DIRS.keyframes,
      filePrefix: cleanSub !== 'uploads' ? `${cleanSub}_` : '',
    };
  }
  if (category === 'videos') {
    return {
      dirPosix: STUDIO_DIRS.videos,
      filePrefix: cleanSub !== 'uploads' ? `${cleanSub}_` : '',
    };
  }
  if (category === 'audio') {
    return {
      dirPosix: STUDIO_DIRS.audio,
      filePrefix: cleanSub !== 'uploads' ? `${cleanSub}_` : '',
    };
  }
  return { dirPosix: STUDIO_DIRS.mastersUploads, filePrefix: '' };
}

export async function saveUploadedAsset(
  params: SaveUploadParams,
): Promise<{ relativePath: string; mediaUrl: string }> {
  const safeProject = sanitizeSlug(params.projectId);
  const allowedCategories = new Set(['bible', 'keyframes', 'videos', 'audio', 'uploads']);
  const cat = params.category && allowedCategories.has(params.category) ? params.category : 'bible';
  const { dirPosix, filePrefix } = resolveUploadTargetDir(cat, params.subDir);
  const fileName = `${filePrefix}${Date.now()}_${sanitizeFileName(params.originalName)}`;

  const relativePosix = path.posix.join(dirPosix, fileName);
  const absPath = path.join(getProjectDir(safeProject), ...relativePosix.split('/'));
  await ensureDirSafe(path.dirname(absPath));
  await fs.writeFile(absPath, params.buffer);
  await touchProjectTimestamp(safeProject);

  return {
    relativePath: relativePosix,
    mediaUrl: encodeMediaUrl(safeProject, relativePosix),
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

  const fileName = `${safeEp}_${safeShot}_机位草图_${slot}_${Date.now()}.png`;
  const relativePosix = path.posix.join(STUDIO_DIRS.blockouts, fileName);
  const absPath = path.join(getProjectDir(safeProject), ...relativePosix.split('/'));
  await ensureDirSafe(path.dirname(absPath));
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
    mediaUrl: encodeMediaUrl(safeProject, relativePosix),
  };
}
