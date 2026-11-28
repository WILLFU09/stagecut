import chokidar, { type FSWatcher } from 'chokidar';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { WsEventType, WsMessage } from '../../shared/types';
import type { ServerContext } from '../index';

export interface SyncHubHandle {
  watcher: FSWatcher;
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
      // File may still be mid-write by an external Agent
    }
    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
  return false;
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

  let episodeId: string | undefined;
  const epIdx = segments.indexOf('episodes');
  if (epIdx >= 0 && segments[epIdx + 1]) {
    episodeId = segments[epIdx + 1];
  }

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
  } else if (baseName === 'agent_queue.json') {
    eventType = 'queue:updated';
  } else if (
    /(^|\/)(keyframes|flow_inbox|videos|blockouts|uploads|characters|locations|props)\//i.test(
      projectSubPath,
    )
  ) {
    if (/\.(png|jpg|jpeg|webp|svg|mp4|webm|mov)$/i.test(baseName)) {
      eventType = 'media:ingested';
    }
  } else if (/(^|\/)(stems|audio)\//i.test(projectSubPath)) {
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
      eventType === 'blueprint:updated'
        ? `blueprint:updated:${projectId}:${episodeId ?? 'ep01'}`
        : `${eventType}:${projectId}:${episodeId ?? ''}:${sceneId ?? ''}:${projectSubPath}`,
  };
}

export function startSyncHub(ctx: ServerContext): SyncHubHandle {
  const projectsRoot = ctx.projectStore.PROJECTS_ROOT;
  const pendingTimers = new Map<string, NodeJS.Timeout>();
  let closed = false;

  const watcher = chokidar.watch(projectsRoot, {
    ignoreInitial: true,
    persistent: true,
    awaitWriteFinish: {
      stabilityThreshold: 250,
      pollInterval: 80,
    },
    ignored: (targetPath: string) => {
      const base = path.basename(targetPath);
      if (base.startsWith('.') || base.startsWith('~$')) return true;
      if (base.includes('.tmp.')) return true;
      return false;
    },
  });

  const handleFileMutation = (absPath: string, isUnlink = false): void => {
    if (closed) return;
    const mapped = mapChangedPathToWsEvent(projectsRoot, absPath);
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

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const timer of pendingTimers.values()) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
    await watcher.close().catch(() => undefined);
  };

  ctx.httpServer.once('close', () => {
    void close();
  });

  return { watcher, close };
}
