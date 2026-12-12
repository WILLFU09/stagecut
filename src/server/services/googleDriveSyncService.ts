import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import {
  normalizeDriveSyncManifest,
  normalizeProject,
  SCHEMA_VERSION,
  type DriveRemoteProjectSummary,
  type DriveSyncFileEntry,
  type DriveSyncManifest,
  type DriveSyncMode,
  type GoogleDriveSyncResult,
  type GoogleDriveSyncStatus,
  type ProjectMeta,
} from '../../shared/types';
import {
  dispatchToAntigravityConversation,
  getAntigravityDispatchAvailability,
} from './antigravityDispatchService';
import {
  COLAB_DELIVERY_DIRS,
  isColabDelivery,
  isColabReceipt,
  registerColabReceipt,
} from './colabReceipt';
import * as projectStore from './projectStore';
import { runWithPausedSyncWatcher } from './syncHub';

interface DriveSyncStateRecord {
  lastSyncedAt?: string;
  targetDir?: string;
  machineId?: string;
  baseManifest?: DriveSyncManifest;
}

interface CollectedFileEntry {
  absPath: string;
  relPosix: string;
  relNative: string;
  stat: Stats;
}

const SYNC_MANIFEST_FILENAME = 'sync_manifest.json';
const LOCAL_STATE_FILENAME = 'gdrive_sync_state.json';
const SHA1_ELIGIBLE_EXT_RE = /\.(json|md|txt|srt|csv|tsv|fcpxml|py|ipynb|svg)$/i;
const MAX_SHA1_FILE_BYTES = 4 * 1024 * 1024;
const MTIME_TOLERANCE_MS = 1500;

function sanitizeHostSlug(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return clean || 'remote';
}

function getLocalMachineId(): string {
  return sanitizeHostSlug(process.env.STAGECUT_MACHINE_ID || os.hostname());
}

async function isDirStat(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function statSafe(targetPath: string): Promise<Stats | null> {
  try {
    return await fs.stat(targetPath);
  } catch {
    return null;
  }
}

function isTransientCopyError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return (
    code === 'ENOENT' ||
    code === 'EPERM' ||
    code === 'EBUSY' ||
    code === 'EAGAIN' ||
    code === 'EACCES'
  );
}

async function copyFileSafe(srcPath: string, destPath: string): Promise<void> {
  await projectStore.ensureDirSafe(path.dirname(destPath));
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      await fs.copyFile(srcPath, destPath);
      return;
    } catch (err) {
      if (!isTransientCopyError(err) || attempt === 4) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 60 * attempt));
    }
  }
}

export function shouldSkipSyncEntry(name: string, relPosix: string): boolean {
  const lower = name.toLowerCase();
  if (name.startsWith('.') || name.startsWith('~$')) {
    return true;
  }
  if (lower === 'desktop.ini' || lower === 'thumbs.db' || lower === '.ds_store') {
    return true;
  }
  if (lower === '_slates' || relPosix.split('/').some((seg) => seg.toLowerCase() === '_slates')) {
    return true;
  }
  if (lower === LOCAL_STATE_FILENAME || lower === SYNC_MANIFEST_FILENAME) {
    return true;
  }
  if (lower.includes('.tmp.') || lower.includes('.conflict-') || lower.endsWith('.partial')) {
    return true;
  }
  return false;
}

async function collectFilesRecursive(
  rootDir: string,
  currentDir = rootDir,
  relSegments: readonly string[] = [],
): Promise<CollectedFileEntry[]> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true }).catch(() => []);
  const results: CollectedFileEntry[] = [];

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const nextSegments = [...relSegments, entry.name];
    const relPosix = nextSegments.join('/');
    if (shouldSkipSyncEntry(entry.name, relPosix)) {
      continue;
    }
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      const nested = await collectFilesRecursive(rootDir, absPath, nextSegments);
      results.push(...nested);
    } else if (entry.isFile()) {
      const stat = await statSafe(absPath);
      if (stat && stat.isFile()) {
        results.push({
          absPath,
          relPosix,
          relNative: path.join(...nextSegments),
          stat,
        });
      }
    }
  }

  return results;
}

async function toSyncFileEntry(
  file: CollectedFileEntry,
  machineId: string,
): Promise<DriveSyncFileEntry> {
  let sha1: string | undefined;
  if (SHA1_ELIGIBLE_EXT_RE.test(file.relPosix) && file.stat.size <= MAX_SHA1_FILE_BYTES) {
    try {
      const buf = await fs.readFile(file.absPath);
      sha1 = createHash('sha1').update(buf).digest('hex');
    } catch {
      sha1 = undefined;
    }
  }
  return {
    size: file.stat.size,
    mtimeMs: Math.floor(file.stat.mtimeMs),
    sha1,
    machineId,
  };
}

async function buildSnapshotMap(
  files: readonly CollectedFileEntry[],
  machineId: string,
): Promise<Record<string, DriveSyncFileEntry>> {
  const out: Record<string, DriveSyncFileEntry> = {};
  for (const file of files) {
    if (isColabDelivery(file.relPosix)) continue;
    out[file.relPosix] = await toSyncFileEntry(file, machineId);
  }
  return out;
}

// ============================================================================
// Pure Three-Way Manifest Diff Planner
// ============================================================================

export function areSyncEntriesEqual(a: DriveSyncFileEntry, b: DriveSyncFileEntry): boolean {
  if (a.sha1 && b.sha1) {
    return a.sha1 === b.sha1;
  }
  return a.size === b.size && Math.abs(Math.floor(a.mtimeMs) - Math.floor(b.mtimeMs)) <= MTIME_TOLERANCE_MS;
}

export interface ThreeWaySyncPlan {
  toPush: string[];
  toPull: string[];
  conflicts: string[];
  unchanged: string[];
}

export function buildConflictRelPosix(relPosix: string, remoteHostSlug: string): string {
  const host = sanitizeHostSlug(remoteHostSlug);
  const ext = path.posix.extname(relPosix);
  const stem = ext ? relPosix.slice(0, relPosix.length - ext.length) : relPosix;
  return `${stem}.conflict-${host}${ext}`;
}

/**
 * Pure three-way diff over `base` (last agreed sync snapshot on this PC), `local` (`01~07 + 99`),
 * and `remote` (Google Drive project folder). Never deletes files on either side; divergent edits
 * on both sides are flagged as `conflicts` so both versions are preserved.
 */
export function computeThreeWaySyncPlan(
  baseFiles: Readonly<Record<string, DriveSyncFileEntry>> | null,
  localFiles: Readonly<Record<string, DriveSyncFileEntry>>,
  remoteFiles: Readonly<Record<string, DriveSyncFileEntry>>,
): ThreeWaySyncPlan {
  const allPaths = Array.from(
    new Set([...Object.keys(localFiles), ...Object.keys(remoteFiles)]),
  ).sort();
  const toPush: string[] = [];
  const toPull: string[] = [];
  const conflicts: string[] = [];
  const unchanged: string[] = [];

  for (const rel of allPaths) {
    if (isColabDelivery(rel)) continue;
    const loc = localFiles[rel];
    const rem = remoteFiles[rel];
    const base = baseFiles ? baseFiles[rel] : undefined;

    if (loc && !rem) {
      toPush.push(rel);
      continue;
    }
    if (!loc && rem) {
      toPull.push(rel);
      continue;
    }
    if (!loc || !rem) continue;

    if (areSyncEntriesEqual(loc, rem)) {
      unchanged.push(rel);
      continue;
    }

    if (!base) {
      // First connection between two non-empty folders: text/JSON divergence is a conflict;
      // binary media prefers whichever side has newer content.
      if (loc.sha1 && rem.sha1 && loc.sha1 !== rem.sha1) {
        conflicts.push(rel);
      } else if (rem.mtimeMs > loc.mtimeMs + MTIME_TOLERANCE_MS) {
        toPull.push(rel);
      } else {
        toPush.push(rel);
      }
      continue;
    }

    const localChanged = !areSyncEntriesEqual(loc, base);
    const remoteChanged = !areSyncEntriesEqual(rem, base);

    if (localChanged && !remoteChanged) {
      toPush.push(rel);
    } else if (!localChanged && remoteChanged) {
      toPull.push(rel);
    } else if (localChanged && remoteChanged) {
      conflicts.push(rel);
    } else {
      unchanged.push(rel);
    }
  }

  return { toPush, toPull, conflicts, unchanged };
}

// ============================================================================
// Drive Root & Transport Mode Resolution
// ============================================================================

export async function resolveDriveRootDir(): Promise<string> {
  const envOverride = process.env.STAGECUT_GDRIVE_SYNC_ROOT?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  const settings = await projectStore.getSettings();
  const configured = settings.googleDriveSyncDir?.trim();
  return path.resolve(configured || projectStore.getDefaultGoogleDriveSyncRoot());
}

export async function checkDriveWritableRoot(driveRootDir: string): Promise<boolean> {
  const resolved = path.resolve(driveRootDir);
  if (await isDirStat(resolved)) {
    return true;
  }
  const parent = path.dirname(resolved);
  if (parent && parent !== resolved && (await isDirStat(parent))) {
    return true;
  }
  return false;
}

export function resolveDriveSyncMode(driveFsAvailable: boolean): DriveSyncMode {
  if (driveFsAvailable) return 'drivefs';
  if (getAntigravityDispatchAvailability().available) return 'gdrive_cli';
  return 'offline';
}

function buildMissingDriveError(driveRootDir: string): Error {
  return new Error(
    `未检测到 Google 云端硬盘（${path.dirname(driveRootDir)}），请确认已启动 Google Drive 桌面版或检查设置中的同步目录`,
  );
}

function getSyncStateFilePath(projectId: string): string {
  return path.join(projectStore.getSystemDir(projectId), LOCAL_STATE_FILENAME);
}

function getLocalManifestPath(projectId: string): string {
  return path.join(projectStore.getSystemDir(projectId), SYNC_MANIFEST_FILENAME);
}

function getRemoteManifestPath(projectTargetDir: string): string {
  return path.join(projectTargetDir, STUDIO_DIRS.system, SYNC_MANIFEST_FILENAME);
}

async function readSyncState(projectId: string): Promise<DriveSyncStateRecord | null> {
  try {
    const raw = await fs.readFile(getSyncStateFilePath(projectId), 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const rec = parsed as Record<string, unknown>;
    return {
      lastSyncedAt: typeof rec.lastSyncedAt === 'string' ? rec.lastSyncedAt : undefined,
      targetDir: typeof rec.targetDir === 'string' ? rec.targetDir : undefined,
      machineId: typeof rec.machineId === 'string' ? rec.machineId : undefined,
      baseManifest:
        typeof rec.baseManifest === 'object' && rec.baseManifest !== null
          ? normalizeDriveSyncManifest(rec.baseManifest, projectId)
          : undefined,
    };
  } catch {
    return null;
  }
}

async function readManifestFileSafe(
  filePath: string,
  fallbackProjectId: string,
): Promise<DriveSyncManifest | null> {
  try {
    const raw = JSON.parse(await fs.readFile(filePath, 'utf8')) as unknown;
    return normalizeDriveSyncManifest(raw, fallbackProjectId);
  } catch {
    return null;
  }
}

async function resolveProjectDriveTarget(project: ProjectMeta): Promise<{
  driveRootDir: string;
  projectTargetDir: string;
  colabDrivePath?: string;
}> {
  const driveRootDir = await resolveDriveRootDir();
  const folderName = projectStore.sanitizeSlug(project.title, project.id);
  const projectTargetDir = path.join(driveRootDir, folderName);
  const colabDrivePath = projectStore.toColabDrivePath(projectTargetDir);
  return { driveRootDir, projectTargetDir, colabDrivePath };
}

export async function resolveProjectColabDrivePath(projectId: string): Promise<string | undefined> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    const driveRootDir = await resolveDriveRootDir();
    const fallbackFolder = projectStore.sanitizeSlug(projectId);
    return projectStore.toColabDrivePath(path.join(driveRootDir, fallbackFolder));
  }
  const { colabDrivePath } = await resolveProjectDriveTarget(project);
  return colabDrivePath;
}

async function ensureTargetProjectDirectoryTree(
  driveRootDir: string,
  targetDir: string,
): Promise<void> {
  await projectStore.ensureDirSafe(driveRootDir);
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
  ];

  for (const rel of orderedSubdirs) {
    const absTarget = rel ? path.join(targetDir, ...rel.split('/')) : targetDir;
    await projectStore.ensureDirSafe(absTarget);
  }
}

function isSameDirectoryPath(a: string, b: string): boolean {
  const resA = path.resolve(a);
  const resB = path.resolve(b);
  return process.platform === 'win32' ? resA.toLowerCase() === resB.toLowerCase() : resA === resB;
}

// ============================================================================
// Remote Project Discovery & Cross-PC Clone (`GET /api/gdrive/remote-projects`, `POST /api/gdrive/clone`)
// ============================================================================

interface DiscoveredRemoteProject extends DriveRemoteProjectSummary {
  folderName: string;
  remoteDir: string;
}

async function scanDriveRootProjects(driveRootDir: string): Promise<DiscoveredRemoteProject[]> {
  if (!(await isDirStat(driveRootDir))) return [];
  const entries = await fs.readdir(driveRootDir, { withFileTypes: true }).catch(() => []);
  const found: DiscoveredRemoteProject[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    const remoteDir = path.join(driveRootDir, entry.name);
    const candidates = [
      path.join(remoteDir, STUDIO_DIRS.system, 'project.json'),
      path.join(remoteDir, 'project.json'),
    ];
    for (const candidate of candidates) {
      try {
        const raw = JSON.parse(await fs.readFile(candidate, 'utf8')) as unknown;
        const meta = normalizeProject(raw, entry.name);
        found.push({
          id: meta.id,
          title: meta.title,
          updatedAt: meta.updatedAt,
          folderName: entry.name,
          remoteDir,
        });
        break;
      } catch {
        // try next candidate
      }
    }
  }

  found.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return found;
}

export async function listRemoteGoogleDriveProjects(): Promise<{
  ok: true;
  projects: DriveRemoteProjectSummary[];
  syncMode: DriveSyncMode;
}> {
  const driveRootDir = await resolveDriveRootDir();
  const available = await checkDriveWritableRoot(driveRootDir);
  const syncMode = resolveDriveSyncMode(available);
  const discovered = available ? await scanDriveRootProjects(driveRootDir) : [];
  return {
    ok: true,
    projects: discovered.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })),
    syncMode,
  };
}

export async function cloneProjectFromGoogleDrive(
  remoteId: string,
): Promise<{ ok: true; projectId: string; pulledCount: number }> {
  const cleanId = remoteId.trim();
  if (!cleanId) throw new Error('请指定要拉取的云端剧集 ID');
  const driveRootDir = await resolveDriveRootDir();
  const available = await checkDriveWritableRoot(driveRootDir);
  if (!available) {
    throw buildMissingDriveError(driveRootDir);
  }

  const discovered = await scanDriveRootProjects(driveRootDir);
  const target =
    discovered.find((p) => p.id === cleanId) ??
    discovered.find((p) => p.folderName === cleanId) ??
    null;
  if (!target) {
    throw new Error(`未在 Google 云端硬盘中找到剧集：${cleanId}`);
  }

  const projectId = projectStore.sanitizeSlug(target.id);
  const localProjectDir = projectStore.getProjectDir(projectId);
  const remoteFiles = await collectFilesRecursive(target.remoteDir);
  const machineId = getLocalMachineId();

  let pulledCount = 0;
  await runWithPausedSyncWatcher(async () => {
    await projectStore.ensureProjectDirectoryTree(projectId);
    for (const file of remoteFiles) {
      if (isColabDelivery(file.relPosix)) continue;
      const destAbs = path.join(localProjectDir, file.relNative);
      await copyFileSafe(file.absPath, destAbs);
      pulledCount += 1;
    }

    const project = await projectStore.getProject(projectId);
    if (project) {
      for (const directory of COLAB_DELIVERY_DIRS) {
        const inbox = path.join(target.remoteDir, ...directory.split('/'), 'colab');
        if (!(await fs.lstat(inbox).catch(() => null))?.isDirectory()) continue;
        const incoming = await collectFilesRecursive(inbox);
        for (const item of incoming) {
          const rel = path.posix.join(directory, 'colab', item.relPosix);
          if (!isColabReceipt(rel)) continue;
          try {
            const imported = await registerColabReceipt(project, target.remoteDir, rel);
            if (imported.copied) pulledCount += 1;
          } catch {
            // Skip invalid receipt on initial clone; next explicit sync reports receiptErrors.
          }
        }
      }
    }

    const localFiles = await collectFilesRecursive(localProjectDir);
    const snapshot = await buildSnapshotMap(localFiles, machineId);
    const syncedAt = new Date().toISOString();
    const manifest: DriveSyncManifest = {
      schemaVersion: SCHEMA_VERSION,
      projectId,
      updatedAt: syncedAt,
      machineId,
      files: snapshot,
    };
    await projectStore.writeJsonAtomic(getLocalManifestPath(projectId), manifest);
    await projectStore.writeJsonAtomic(getSyncStateFilePath(projectId), {
      lastSyncedAt: syncedAt,
      targetDir: target.remoteDir,
      machineId,
      baseManifest: manifest,
    });
  });

  return { ok: true, projectId, pulledCount };
}

// ============================================================================
// Status & Bidirectional Manifest Sync (`01~07 + 99`)
// ============================================================================

export async function getProjectDriveSyncStatus(
  projectId: string,
): Promise<GoogleDriveSyncStatus> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const { driveRootDir, projectTargetDir, colabDrivePath } =
    await resolveProjectDriveTarget(project);
  const available = await checkDriveWritableRoot(driveRootDir);
  const syncMode = resolveDriveSyncMode(available);
  const existsOnDrive = available ? await isDirStat(projectTargetDir) : false;
  const [syncState, remoteProjects, manifest] = await Promise.all([
    readSyncState(project.id),
    available ? scanDriveRootProjects(driveRootDir) : Promise.resolve([]),
    existsOnDrive
      ? readManifestFileSafe(getRemoteManifestPath(projectTargetDir), project.id)
      : readManifestFileSafe(getLocalManifestPath(project.id), project.id),
  ]);

  return {
    available,
    driveRootDir,
    projectTargetDir,
    colabDrivePath,
    existsOnDrive,
    lastSyncedAt: syncState?.lastSyncedAt,
    remoteProjects: remoteProjects.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })),
    syncMode,
    manifestSyncedAt: manifest?.updatedAt,
  };
}

const runningSyncs = new Map<string, Promise<GoogleDriveSyncResult>>();

export function syncProjectToGoogleDrive(projectId: string): Promise<GoogleDriveSyncResult> {
  const active = runningSyncs.get(projectId);
  if (active) return active;
  const sync = syncToDrive(projectId).finally(() => runningSyncs.delete(projectId));
  runningSyncs.set(projectId, sync);
  return sync;
}

async function dispatchDriveCliFallback(project: ProjectMeta): Promise<GoogleDriveSyncResult> {
  const prompt = [
    `请使用已安装的 \`gdrive\` 技能为 StageCut 剧集《${project.title}》（\`projects/${project.id}\`）执行云端增量同步：`,
    `1. 用 \`gdrive readonly search --name-exact "${STUDIO_DIRS.rootFolderName}"\` 定位（若不存在则 \`gdrive mutate mkdir\` 创建）工作坊根目录及子目录 \`${projectStore.sanitizeSlug(project.title, project.id)}\`。`,
    `2. 同步 \`projects/${project.id}/\` 下 \`01~07\` 与 \`${STUDIO_DIRS.system}\` 的新增/修改文件（跳过 \`_slates\`、\`gdrive_sync_state.json\`），若远端与本机同时修改同一 JSON 则将远端另存为 \`.conflict-cloud.json\` 保留双份。`,
    `3. 将云端目录 ID 与同步时间写入 \`projects/${project.id}/${STUDIO_DIRS.system}/gdrive_cloud_ids.json\`。`,
  ].join('\n');

  const dispatched = await dispatchToAntigravityConversation({
    prompt,
    title: `StageCut · 云盘 CLI 同步 ${project.title}`.slice(0, 72),
    tags: ['stagecut', 'gdrive-sync'],
  });
  const syncedAt = new Date().toISOString();
  return {
    ok: true,
    projectId: project.id,
    projectTitle: project.title,
    targetDir: `gdrive://${STUDIO_DIRS.rootFolderName}/${projectStore.sanitizeSlug(project.title, project.id)}`,
    pushedCount: 0,
    pulledCount: 0,
    registeredCount: 0,
    registeredEpisodes: [],
    receiptErrors: [],
    totalFiles: 0,
    syncedAt,
    conflicts: [],
    syncMode: 'gdrive_cli',
    conversationId: dispatched.conversationId,
  };
}

async function syncToDrive(projectId: string): Promise<GoogleDriveSyncResult> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const { driveRootDir, projectTargetDir, colabDrivePath } =
    await resolveProjectDriveTarget(project);
  const available = await checkDriveWritableRoot(driveRootDir);
  if (!available) {
    if (getAntigravityDispatchAvailability().available) {
      return dispatchDriveCliFallback(project);
    }
    throw buildMissingDriveError(driveRootDir);
  }

  await ensureTargetProjectDirectoryTree(driveRootDir, projectTargetDir);

  const localProjectDir = projectStore.getProjectDir(project.id);
  const prevState = await readSyncState(project.id);
  const machineId = getLocalMachineId();
  const sameLocation = isSameDirectoryPath(localProjectDir, projectTargetDir);

  let pushedCount = 0;
  let pulledCount = 0;
  let totalFiles = 0;
  const conflicts: string[] = [];

  if (sameLocation) {
    const localFiles = await collectFilesRecursive(localProjectDir);
    totalFiles = localFiles.filter((f) => !isColabDelivery(f.relPosix)).length;
  } else {
    const [localList, remoteList, remoteManifest] = await Promise.all([
      collectFilesRecursive(localProjectDir),
      collectFilesRecursive(projectTargetDir),
      readManifestFileSafe(getRemoteManifestPath(projectTargetDir), project.id),
    ]);
    const remoteHost = sanitizeHostSlug(remoteManifest?.machineId || 'remote');
    const localByRel = new Map(localList.map((f) => [f.relPosix, f]));
    const remoteByRel = new Map(remoteList.map((f) => [f.relPosix, f]));

    const [localSnap, remoteSnap] = await Promise.all([
      buildSnapshotMap(localList, machineId),
      buildSnapshotMap(remoteList, remoteHost),
    ]);

    const baseFiles = prevState?.baseManifest?.files ?? null;
    const plan = computeThreeWaySyncPlan(baseFiles, localSnap, remoteSnap);

    // 1) Push local-only / locally updated files (`01~07 + 99`; `*/colab/*` excluded by planner).
    for (const rel of plan.toPush) {
      const src = localByRel.get(rel);
      if (!src) continue;
      await copyFileSafe(src.absPath, path.join(projectTargetDir, src.relNative));
      pushedCount += 1;
    }

    // 2) Pull remote-only / remotely updated files + write `.conflict-<host>` sidecars with
    //    Chokidar paused so multi-JSON updates land atomically without intermediate UI flicker.
    if (plan.toPull.length > 0 || plan.conflicts.length > 0) {
      await runWithPausedSyncWatcher(async () => {
        for (const rel of plan.toPull) {
          const rem = remoteByRel.get(rel);
          if (!rem) continue;
          await copyFileSafe(rem.absPath, path.join(localProjectDir, rem.relNative));
          pulledCount += 1;
        }
        for (const rel of plan.conflicts) {
          const rem = remoteByRel.get(rel);
          if (!rem) continue;
          const conflictRel = buildConflictRelPosix(
            rel,
            remoteHost === machineId ? 'cloud' : remoteHost,
          );
          const conflictAbs = path.join(localProjectDir, ...conflictRel.split('/'));
          await copyFileSafe(rem.absPath, conflictAbs);
          conflicts.push(conflictRel);
        }
      });
    }

    totalFiles =
      plan.unchanged.length + plan.toPush.length + plan.toPull.length + plan.conflicts.length;
  }

  // 3) Verify & import Colab SHA-256 receipts across all 5 media directories (`02, 04, 05, 06, 07`).
  let registeredCount = 0;
  const registeredEpisodes = new Set<string>();
  const receiptErrors: string[] = [];
  for (const directory of COLAB_DELIVERY_DIRS) {
    const inbox = path.join(projectTargetDir, ...directory.split('/'), 'colab');
    // An incoming Google Drive shortcut/junction must not escape the target project.
    if (!(await fs.lstat(inbox).catch(() => null))?.isDirectory()) continue;
    const incoming = await collectFilesRecursive(inbox);
    for (const file of incoming) {
      const rel = path.posix.join(directory, 'colab', file.relPosix);
      if (!isColabReceipt(rel)) continue;
      try {
        const imported = await registerColabReceipt(project, projectTargetDir, rel);
        if (imported.copied) {
          pulledCount += 1;
          totalFiles += 1;
        }
        if (imported.registered) {
          registeredEpisodes.add(imported.episodeId);
          registeredCount += 1;
        }
      } catch (err) {
        receiptErrors.push(`${rel} — ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // If Colab receipt registration updated local `bible.json` / `storyboard.json`, mirror those
  // updated JSON files to Drive before recording `baseManifest` so both sides stay at the same rev.
  if (!sameLocation && registeredCount > 0) {
    const dirtyJsons = [
      path.posix.join(STUDIO_DIRS.system, 'bible.json'),
      ...[...registeredEpisodes].map((ep) =>
        path.posix.join(
          STUDIO_DIRS.system,
          'episodes',
          projectStore.sanitizeSlug(ep, 'ep01'),
          'storyboard.json',
        ),
      ),
    ];
    for (const relPosix of dirtyJsons) {
      const localAbs = path.join(localProjectDir, ...relPosix.split('/'));
      if (await statSafe(localAbs)) {
        await copyFileSafe(localAbs, path.join(projectTargetDir, ...relPosix.split('/')));
      }
    }
  }

  // 4) Persist agreed post-sync manifest (conflicted files keep their old base entry until resolved
  //    so a second sync does not silently overwrite the remote side either).
  const syncedAt = new Date().toISOString();
  const finalLocalFiles = await collectFilesRecursive(localProjectDir);
  const finalSnapshot = await buildSnapshotMap(finalLocalFiles, machineId);
  const conflictOriginals = new Set(
    conflicts.map((c) => c.replace(/\.conflict-[a-z0-9_-]+(?=\.[^./]+$|$)/i, '')),
  );
  for (const origRel of conflictOriginals) {
    const previousBase = prevState?.baseManifest?.files[origRel];
    if (previousBase) {
      finalSnapshot[origRel] = previousBase;
    } else {
      delete finalSnapshot[origRel];
    }
  }

  const nextManifest: DriveSyncManifest = {
    schemaVersion: SCHEMA_VERSION,
    projectId: project.id,
    updatedAt: syncedAt,
    machineId,
    files: finalSnapshot,
  };

  await projectStore.writeJsonAtomic(getLocalManifestPath(project.id), nextManifest);
  if (!sameLocation && conflicts.length === 0) {
    await projectStore.writeJsonAtomic(getRemoteManifestPath(projectTargetDir), nextManifest);
  }
  await projectStore.writeJsonAtomic(getSyncStateFilePath(project.id), {
    lastSyncedAt: syncedAt,
    targetDir: projectTargetDir,
    machineId,
    baseManifest: nextManifest,
  });

  return {
    ok: true,
    projectId: project.id,
    projectTitle: project.title,
    targetDir: projectTargetDir,
    colabDrivePath,
    pushedCount,
    pulledCount,
    registeredCount,
    registeredEpisodes: [...registeredEpisodes],
    receiptErrors,
    totalFiles,
    syncedAt,
    conflicts,
    syncMode: 'drivefs',
  };
}

export async function openProjectGoogleDriveFolder(
  projectId: string,
): Promise<{ ok: boolean; targetDir: string; suppressed?: boolean }> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const { driveRootDir, projectTargetDir } = await resolveProjectDriveTarget(project);
  const available = await checkDriveWritableRoot(driveRootDir);
  if (!available) {
    throw buildMissingDriveError(driveRootDir);
  }

  await ensureTargetProjectDirectoryTree(driveRootDir, projectTargetDir);

  if (process.env.STAGECUT_SUPPRESS_EXPLORER === '1') {
    return { ok: true, targetDir: projectTargetDir, suppressed: true };
  }

  const command =
    process.platform === 'win32'
      ? 'explorer.exe'
      : process.platform === 'darwin'
        ? 'open'
        : 'xdg-open';

  const child = spawn(command, [projectTargetDir], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.on('error', (err) => {
    console.warn('[StageCut GoogleDrive] Failed to launch file explorer:', err.message);
  });
  child.unref();

  return { ok: true, targetDir: projectTargetDir };
}

export async function openLocalProjectFolder(
  projectId: string,
  subDir?: string,
): Promise<{ ok: boolean; targetDir: string; suppressed?: boolean }> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const projectDir = projectStore.getProjectDir(project.id);
  const cleanSub = (subDir ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  let targetDir = projectDir;
  if (cleanSub) {
    const candidate = path.resolve(projectDir, ...cleanSub.split('/'));
    const rel = path.relative(projectDir, candidate);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      targetDir = candidate;
    }
  }
  await fs.mkdir(targetDir, { recursive: true });

  if (process.env.STAGECUT_SUPPRESS_EXPLORER === '1') {
    return { ok: true, targetDir, suppressed: true };
  }

  const command =
    process.platform === 'win32'
      ? 'explorer.exe'
      : process.platform === 'darwin'
        ? 'open'
        : 'xdg-open';

  const child = spawn(command, [targetDir], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.on('error', (err) => {
    console.warn('[StageCut LocalFolder] Failed to launch file explorer:', err.message);
  });
  child.unref();

  return { ok: true, targetDir };
}
