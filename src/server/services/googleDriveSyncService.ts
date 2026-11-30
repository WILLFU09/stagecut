import { spawn } from 'node:child_process';
import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import type { GoogleDriveSyncResult, GoogleDriveSyncStatus, ProjectMeta } from '../../shared/types';
import * as projectStore from './projectStore';
import { isColabDelivery, isColabReceipt, registerColabReceipt } from './colabReceipt';

interface DriveSyncStateRecord {
  lastSyncedAt?: string;
  targetDir?: string;
}

interface CollectedFileEntry {
  absPath: string;
  relPosix: string;
  relNative: string;
  stat: Stats;
}

const PULLABLE_MEDIA_EXT_RE = /\.(png|jpe?g|webp|mp4|webm|mov)$/i;
const PULL_SUBDIRS = [STUDIO_DIRS.keyframes, STUDIO_DIRS.videos] as const;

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

function shouldSkipSyncEntry(name: string, relPosix: string): boolean {
  const lower = name.toLowerCase();
  if (name.startsWith('.') || name.startsWith('~$')) {
    return true;
  }
  if (lower === 'desktop.ini' || lower === 'thumbs.db' || lower === '.ds_store') {
    return true;
  }
  if (lower === '_slates' || relPosix.split('/').includes('_slates')) {
    return true;
  }
  if (lower === 'gdrive_sync_state.json') {
    return true;
  }
  if (lower.includes('.tmp.')) {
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

export async function resolveDriveRootDir(): Promise<string> {
  const envOverride = process.env.STAGECUT_GDRIVE_SYNC_ROOT?.trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  const settings = await projectStore.getSettings();
  const configured = settings.googleDriveSyncDir?.trim();
  return path.resolve(configured || projectStore.getDefaultGoogleDriveSyncRoot());
}

/**
 * Checks whether the configured Google Drive sync root or its parent My Drive root
 * is currently mounted and accessible on disk.
 */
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

function buildMissingDriveError(driveRootDir: string): Error {
  return new Error(
    `未检测到 Google 云端硬盘（${path.dirname(driveRootDir)}），请确认已启动 Google Drive 桌面版或检查设置中的同步目录`,
  );
}

function getSyncStateFilePath(projectId: string): string {
  return path.join(projectStore.getSystemDir(projectId), 'gdrive_sync_state.json');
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
    };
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

/**
 * Resolves the expected `/content/drive/MyDrive/...` Colab path for a project
 * based on its target Google Drive sync directory.
 */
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
  const existsOnDrive = available ? await isDirStat(projectTargetDir) : false;
  const syncState = await readSyncState(project.id);

  return {
    available,
    driveRootDir,
    projectTargetDir,
    colabDrivePath,
    existsOnDrive,
    lastSyncedAt: syncState?.lastSyncedAt,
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

async function syncToDrive(
  projectId: string,
): Promise<GoogleDriveSyncResult> {
  const project = await projectStore.getProject(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  const { driveRootDir, projectTargetDir, colabDrivePath } =
    await resolveProjectDriveTarget(project);
  const available = await checkDriveWritableRoot(driveRootDir);
  if (!available) {
    throw buildMissingDriveError(driveRootDir);
  }

  await ensureTargetProjectDirectoryTree(driveRootDir, projectTargetDir);

  const localProjectDir = projectStore.getProjectDir(project.id);
  const prevState = await readSyncState(project.id);
  const prevSyncMs =
    prevState?.lastSyncedAt && Number.isFinite(Date.parse(prevState.lastSyncedAt))
      ? Date.parse(prevState.lastSyncedAt)
      : null;

  const localFiles = await collectFilesRecursive(localProjectDir);
  const sameLocation = isSameDirectoryPath(localProjectDir, projectTargetDir);

  let pushedCount = 0;
  let pulledCount = 0;
  let totalFiles = 0;
  const pushedRelPaths = new Set<string>();

  if (sameLocation) {
    totalFiles = localFiles.length;
  } else {
    // 3) Incremental local -> Google Drive push
    for (const file of localFiles) {
      // Colab owns this incoming directory. Do not publish stale files over a new cloud delivery.
      if (isColabDelivery(file.relPosix)) continue;
      totalFiles += 1;
      const destAbsPath = path.join(projectTargetDir, file.relNative);
      const destStat = await statSafe(destAbsPath);

      if (destStat && destStat.isFile()) {
        // If remote media in 04/05 was modified strictly after last sync while local stayed unchanged,
        // defer to Step 4 pull instead of overwriting newer Colab/remote output.
        const isPullableSubdir = PULL_SUBDIRS.some((sub) => file.relPosix.startsWith(`${sub}/`));
        if (
          isPullableSubdir &&
          PULLABLE_MEDIA_EXT_RE.test(file.relPosix) &&
          prevSyncMs !== null &&
          Math.floor(file.stat.mtimeMs) <= prevSyncMs + 1000 &&
          Math.floor(destStat.mtimeMs) > prevSyncMs + 1000 &&
          Math.floor(destStat.mtimeMs) > Math.floor(file.stat.mtimeMs) + 1000
        ) {
          continue;
        }

        if (
          Math.floor(file.stat.mtimeMs) <= Math.floor(destStat.mtimeMs) + 1000 &&
          file.stat.size === destStat.size
        ) {
          continue;
        }
      }

      await copyFileSafe(file.absPath, destAbsPath);
      pushedCount += 1;
      pushedRelPaths.add(file.relPosix);
    }

    // 4) Bidirectional pull for new/updated media created on Google Drive (04 keyframes & 05 Flow videos)
    for (const subDir of PULL_SUBDIRS) {
      const remoteSubDir = path.join(projectTargetDir, subDir);
      if (!(await isDirStat(remoteSubDir))) {
        continue;
      }

      const remoteMediaFiles = await collectFilesRecursive(remoteSubDir);
      for (const remoteFile of remoteMediaFiles) {
        if (!PULLABLE_MEDIA_EXT_RE.test(remoteFile.relPosix)) {
          continue;
        }
        const projectRelPosix = path.posix.join(subDir, remoteFile.relPosix);
        if (isColabDelivery(projectRelPosix)) continue;
        if (pushedRelPaths.has(projectRelPosix)) {
          continue;
        }

        const localDestPath = path.join(localProjectDir, subDir, remoteFile.relNative);
        const localStat = await statSafe(localDestPath);

        if (!localStat || !localStat.isFile()) {
          await copyFileSafe(remoteFile.absPath, localDestPath);
          pulledCount += 1;
          totalFiles += 1;
          continue;
        }

        if (
          prevSyncMs !== null &&
          Math.floor(localStat.mtimeMs) <= prevSyncMs + 1000 &&
          Math.floor(remoteFile.stat.mtimeMs) > prevSyncMs + 1000 &&
          Math.floor(remoteFile.stat.mtimeMs) > Math.floor(localStat.mtimeMs) + 1000
        ) {
          await copyFileSafe(remoteFile.absPath, localDestPath);
          pulledCount += 1;
        }
      }
    }
  }

  let registeredCount = 0;
  const registeredEpisodes = new Set<string>();
  const receiptErrors: string[] = [];
  for (const directory of PULL_SUBDIRS) {
    const inbox = path.join(projectTargetDir, directory, 'colab');
    // An incoming Google Drive shortcut/junction must not escape the target project.
    if (!(await fs.lstat(inbox).catch(() => null))?.isDirectory()) continue;
    const incoming = await collectFilesRecursive(inbox);
    for (const file of incoming) {
      const rel = path.posix.join(directory, 'colab', file.relPosix);
      if (!isColabReceipt(rel)) continue;
      try {
        const imported = await registerColabReceipt(project, projectTargetDir, rel);
        if (imported.copied) { pulledCount++; totalFiles++; }
        if (imported.registered) {
          registeredEpisodes.add(imported.episodeId);
          registeredCount++;
        }
      } catch (err) {
        receiptErrors.push(`${rel} — ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  // 5) Persist sync metadata locally under 99_系统工程档案/gdrive_sync_state.json
  const syncedAt = new Date().toISOString();
  await projectStore.writeJsonAtomic(getSyncStateFilePath(project.id), {
    lastSyncedAt: syncedAt,
    targetDir: projectTargetDir,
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
