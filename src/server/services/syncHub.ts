import chokidar, { type FSWatcher } from 'chokidar';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import type { WsEventType, WsMessage } from '../../shared/types';
import type { ServerContext } from '../index';

export interface SyncHubHandle {
  watcher: FSWatcher;
  reconcileRoot: () => Promise<void>;
  withPausedWatcher: <T>(fn: () => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
}

async function validateJsonWithRetry(absPath: string, maxAttempts = 3): Promise<boolean> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const raw = await fs.readFile(absPath, 'utf8');
      if (raw.trim().length > 0) {
        JSON.parse(raw);
        return true;
      }
    } catch {
      // File may still be mid-write by an external Agent or Google Drive sync
    }
    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
  return false;
}

function isIgnoredDriveOrTempPath(targetPath: string, resolvedRoot: string): boolean {
  if (path.resolve(targetPath) === resolvedRoot) {
    return false;
  }
  const normalized = targetPath.replace(/\\/g, '/');
  const lowerNorm = normalized.toLowerCase();
  if (lowerNorm.includes('.shortcut-targets-by-id') || /(?:^|\/)_slates(?:\/|$)/.test(lowerNorm)) {
    return true;
  }
  const base = path.basename(targetPath);
  if (!base) return false;
  const lower = base.toLowerCase();
  if (base.startsWith('.') || base.startsWith('~$')) return true;
  if (lower === 'desktop.ini' || lower === 'thumbs.db' || lower === '.ds_store') return true;
  if (lower.includes('.tmp.') || lower.includes('.conflict-') || lower.startsWith('_seg_')) {
    return true;
  }
  return false;
}

function extractEpisodeIdFromSegments(segments: readonly string[], baseName: string): string | undefined {
  const epIdx = segments.indexOf('episodes');
  if (epIdx >= 0 && segments[epIdx + 1]) {
    return segments[epIdx + 1];
  }
  const prefixMatch = baseName.match(/^(ep\d{2,})_/i);
  if (prefixMatch?.[1]) {
    return prefixMatch[1].toLowerCase();
  }
  return undefined;
}

function mapChangedPathToWsEvent(
  projectsRoot: string,
  changedAbsPath: string,
): (Omit<WsMessage, 'timestamp'> & { dedupeKey: string }) | null {
  const relNative = path.relative(projectsRoot, changedAbsPath);
  if (!relNative || relNative.startsWith('..') || path.isAbsolute(relNative)) {
    return null;
  }

  const relPosix = relNative.replace(/\\/g, '/');
  const segments = relPosix.split('/').filter(Boolean);
  if (segments.length < 2) {
    return null;
  }

  const projectId = segments[0]!;
  const projectSubPath = segments.slice(1).join('/');
  const baseName = segments[segments.length - 1]!.toLowerCase();
  const topFolder = segments[1] ?? '';

  let episodeId = extractEpisodeIdFromSegments(segments, baseName);

  let sceneId: string | undefined;
  const scIdx = segments.indexOf('scenes');
  if (scIdx >= 0 && segments[scIdx + 1]) {
    sceneId = segments[scIdx + 1];
  }

  let eventType: WsEventType | null = null;

  if (baseName === 'project.json') {
    eventType = 'project:updated';
  } else if (baseName === 'bible.json') {
    eventType = 'bible:updated';
  } else if (baseName === 'storyboard.json') {
    eventType = 'storyboard:updated';
  } else if (baseName === 'stage_layout.json') {
    eventType = 'stage_layout:updated';
  } else if (baseName === 'story_blueprint.json') {
    eventType = 'blueprint:updated';
    episodeId = episodeId ?? 'ep01';
  } else if (baseName === 'gemini_coach.json') {
    eventType = 'coach:updated';
    episodeId = episodeId ?? 'ep01';
  } else if (baseName === 'agent_queue.json') {
    eventType = 'queue:updated';
  } else if (topFolder === STUDIO_DIRS.scripts) {
    if (/\.(md|txt)$/i.test(baseName)) {
      eventType = 'project:updated';
    }
  } else if (
    topFolder === STUDIO_DIRS.masters ||
    topFolder === STUDIO_DIRS.blockouts ||
    topFolder === STUDIO_DIRS.keyframes ||
    topFolder === STUDIO_DIRS.videos ||
    topFolder === STUDIO_DIRS.exports ||
    /(^|\/)(keyframes|flow_inbox|videos|blockouts|uploads|characters|locations|props)\//i.test(
      projectSubPath,
    )
  ) {
    if (/\.(png|jpg|jpeg|webp|svg|mp4|webm|mov)$/i.test(baseName) && !baseName.startsWith('_seg_')) {
      eventType = 'media:ingested';
    }
  } else if (
    topFolder === STUDIO_DIRS.audio ||
    /(^|\/)(stems|audio)\//i.test(projectSubPath)
  ) {
    if (/\.(wav|mp3|ogg|m4a|flac|srt)$/i.test(baseName)) {
      eventType = 'audio:processed';
    }
  }

  if (!eventType) {
    return null;
  }

  return {
    type: eventType,
    projectId,
    episodeId,
    sceneId,
    relativePath: projectSubPath,
    dedupeKey:
      eventType === 'blueprint:updated' || eventType === 'coach:updated'
        ? `${eventType}:${projectId}:${episodeId ?? 'ep01'}`
        : `${eventType}:${projectId}:${episodeId ?? ''}:${sceneId ?? ''}:${projectSubPath}`,
  };
}

let activeSyncHubHandle: SyncHubHandle | null = null;

/**
 * Runs a multi-file filesystem mutation (e.g. a cross-PC Drive pull or clone) with the Chokidar
 * watcher paused when a live SyncHub is active, falling back to a direct call in unit tests.
 */
export async function runWithPausedSyncWatcher<T>(fn: () => Promise<T>): Promise<T> {
  if (activeSyncHubHandle) {
    return activeSyncHubHandle.withPausedWatcher(fn);
  }
  return fn();
}

export function startSyncHub(ctx: ServerContext): SyncHubHandle {
  let watchedRoot = path.resolve(ctx.projectStore.getProjectsRoot());
  const pendingTimers = new Map<string, NodeJS.Timeout>();
  let closed = false;
  let reconcileInFlight: Promise<void> | null = null;

  const createWatcher = (rootDir: string): FSWatcher => {
    const resolvedRoot = path.resolve(rootDir);
    const watcher = chokidar.watch(resolvedRoot, {
      ignoreInitial: true,
      persistent: true,
      ignorePermissionErrors: true,
      awaitWriteFinish: {
        stabilityThreshold: 250,
        pollInterval: 80,
      },
      ignored: (targetPath: string) => isIgnoredDriveOrTempPath(targetPath, resolvedRoot),
    });

    const handleFileMutation = (absPath: string, isUnlink = false): void => {
      if (closed) return;
      const mapped = mapChangedPathToWsEvent(resolvedRoot, absPath);
      if (!mapped) return;

      const existingTimer = pendingTimers.get(mapped.dedupeKey);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }

      const timer = setTimeout(() => {
        pendingTimers.delete(mapped.dedupeKey);
        if (closed) return;

        void (async () => {
          if (!isUnlink && absPath.toLowerCase().endsWith('.json')) {
            const valid = await validateJsonWithRetry(absPath);
            if (!valid || closed) return;
          }

          const { dedupeKey: _unusedKey, ...wsPayload } = mapped;
          ctx.broadcastWs(wsPayload);
        })();
      }, 120);

      pendingTimers.set(mapped.dedupeKey, timer);
    };

    watcher.on('add', (filePath) => handleFileMutation(filePath, false));
    watcher.on('change', (filePath) => handleFileMutation(filePath, false));
    watcher.on('unlink', (filePath) => handleFileMutation(filePath, true));
    watcher.on('error', (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[StageCut SyncHub] Watcher warning:', msg);
    });

    return watcher;
  };

  let activeWatcher = createWatcher(watchedRoot);

  const clearPendingTimers = (): void => {
    for (const timer of pendingTimers.values()) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
  };

  const reconcileRoot = async (): Promise<void> => {
    if (closed) return;
    if (reconcileInFlight) {
      await reconcileInFlight;
    }

    const nextRoot = path.resolve(ctx.projectStore.getProjectsRoot());
    if (closed || nextRoot === watchedRoot) {
      return;
    }

    reconcileInFlight = (async () => {
      clearPendingTimers();
      await activeWatcher.close().catch(() => undefined);
      if (closed) return;
      await fs.mkdir(nextRoot, { recursive: true }).catch(() => undefined);
      watchedRoot = nextRoot;
      activeWatcher = createWatcher(nextRoot);
    })();

    try {
      await reconcileInFlight;
    } finally {
      reconcileInFlight = null;
    }
  };

  const withPausedWatcher = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (reconcileInFlight) {
      await reconcileInFlight;
    }
    let outcome!: T;
    reconcileInFlight = (async () => {
      clearPendingTimers();
      await activeWatcher.close().catch(() => undefined);
      try {
        outcome = await fn();
      } finally {
        if (!closed) {
          watchedRoot = path.resolve(ctx.projectStore.getProjectsRoot());
          await fs.mkdir(watchedRoot, { recursive: true }).catch(() => undefined);
          activeWatcher = createWatcher(watchedRoot);
        }
      }
    })();

    try {
      await reconcileInFlight;
    } finally {
      reconcileInFlight = null;
    }
    return outcome;
  };

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (activeSyncHubHandle === handle) {
      activeSyncHubHandle = null;
    }
    clearPendingTimers();
    await activeWatcher.close().catch(() => undefined);
  };

  ctx.httpServer.once('close', () => {
    void close();
  });

  const handle: SyncHubHandle = {
    get watcher(): FSWatcher {
      return activeWatcher;
    },
    reconcileRoot,
    withPausedWatcher,
    close,
  };
  activeSyncHubHandle = handle;
  return handle;
}
