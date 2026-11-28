import chokidar, { type FSWatcher } from 'chokidar';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { VideoCandidate } from '../../shared/types';
import type { ServerContext } from '../index';
import { probeMediaInfo, splitShotAudioStems } from './audioService';
import * as projectStore from './projectStore';

const TEMP_DOWNLOAD_SUFFIXES = [
  '.crdownload',
  '.part',
  '.tmp',
  '.download',
  '.opdownload',
  '.partial',
] as const;

const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.mkv']);

export interface IngestFocusTarget {
  projectId: string;
  episodeId: string;
  shotId: string;
  armedAt: number;
}

export interface IngestedMediaRecord {
  id: string;
  sourceFileName: string;
  sizeBytes: number;
  mtimeMs: number;
  projectId: string;
  episodeId: string;
  shotId: string;
  relativePath: string;
  durationSec: number;
  ingestedAt: string;
}

export interface DownloadsIngestStatus {
  ok: true;
  focus: IngestFocusTarget | null;
  projectId: string | null;
  episodeId: string | null;
  shotId: string | null;
  armedAt: number | null;
  autoIngestDownloads: boolean;
  downloadsWatchDir: string;
  recentIngests: IngestedMediaRecord[];
}

export interface DownloadsIngestService {
  getFocus: () => IngestFocusTarget | null;
  getStatus: () => Promise<DownloadsIngestStatus>;
  setFocus: (input: {
    projectId: string;
    episodeId?: string;
    shotId?: string;
  }) => Promise<DownloadsIngestStatus>;
  clearFocus: () => Promise<DownloadsIngestStatus>;
  reconcileWithSettings: () => Promise<void>;
  scanNow: (options?: {
    projectId?: string;
    episodeId?: string;
    shotId?: string;
    lookbackMs?: number;
  }) => Promise<IngestedMediaRecord[]>;
  close: () => Promise<void>;
}

function isIgnoredDownloadCandidate(filePath: string): boolean {
  const base = path.basename(filePath);
  if (!base || base.startsWith('.') || base.startsWith('~$')) {
    return true;
  }
  const lower = base.toLowerCase();
  for (const suffix of TEMP_DOWNLOAD_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      return true;
    }
  }
  const ext = path.extname(lower);
  return !VIDEO_EXTENSIONS.has(ext);
}

async function waitStableReadableFile(
  absPath: string,
): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const stat1 = await fs.stat(absPath);
    if (!stat1.isFile() || stat1.size <= 0) {
      return null;
    }

    await new Promise((r) => setTimeout(r, 220));

    const stat2 = await fs.stat(absPath);
    if (!stat2.isFile() || stat2.size <= 0 || stat2.size !== stat1.size) {
      return null;
    }

    // Confirm OS write lock has been released by reading header bytes
    const fh = await fs.open(absPath, 'r');
    try {
      const probeBuf = Buffer.alloc(Math.min(16, stat2.size));
      const { bytesRead } = await fh.read(probeBuf, 0, probeBuf.length, 0);
      if (bytesRead <= 0) return null;
    } finally {
      await fh.close();
    }

    return { size: stat2.size, mtimeMs: stat2.mtimeMs };
  } catch {
    return null;
  }
}

export function startDownloadsIngest(ctx: ServerContext): DownloadsIngestService {
  let activeFocus: IngestFocusTarget | null = null;
  let currentWatchedDir = '';
  let downloadsWatcher: FSWatcher | null = null;
  let settingsWatcher: FSWatcher | null = null;
  let activeFocusPollTimer: NodeJS.Timeout | null = null;
  let closed = false;

  const processedFingerprints = new Set<string>();
  const inFlightPaths = new Set<string>();
  const recentIngests: IngestedMediaRecord[] = [];

  const stopDownloadsWatcher = async (): Promise<void> => {
    const existing = downloadsWatcher;
    downloadsWatcher = null;
    currentWatchedDir = '';
    if (existing) {
      await existing.close().catch(() => undefined);
    }
  };

  const ingestSingleFile = async (
    filePath: string,
    target: IngestFocusTarget,
    minMtimeMs: number,
  ): Promise<IngestedMediaRecord | null> => {
    if (closed || isIgnoredDownloadCandidate(filePath)) {
      return null;
    }

    const normalizedAbs = path.resolve(filePath);
    if (inFlightPaths.has(normalizedAbs)) {
      return null;
    }

    inFlightPaths.add(normalizedAbs);
    try {
      const initialStat = await fs.stat(normalizedAbs).catch(() => null);
      if (!initialStat || !initialStat.isFile() || initialStat.size <= 0) {
        return null;
      }
      if (initialStat.mtimeMs < minMtimeMs) {
        return null;
      }

      const preFingerprint = `${normalizedAbs}|${initialStat.size}|${Math.floor(initialStat.mtimeMs)}`;
      if (processedFingerprints.has(preFingerprint)) {
        return null;
      }

      const stable = await waitStableReadableFile(normalizedAbs);
      if (!stable || closed) {
        return null;
      }
      if (stable.mtimeMs < minMtimeMs) {
        return null;
      }

      const fingerprint = `${normalizedAbs}|${stable.size}|${Math.floor(stable.mtimeMs)}`;
      if (processedFingerprints.has(fingerprint)) {
        return null;
      }

      const safeProject = projectStore.sanitizeSlug(target.projectId);
      const safeEp = projectStore.sanitizeSlug(target.episodeId, 'ep01');
      const safeShot = projectStore.sanitizeSlug(target.shotId, 'shot_01');

      const project = await projectStore.getProject(safeProject);
      if (!project) {
        return null;
      }

      const sb = await projectStore.getStoryboard(safeProject, safeEp);
      const shot =
        sb.shots.find((s) => s.id === target.shotId || s.id === safeShot) ??
        sb.shots.find((s) => !s.activeVideoId) ??
        sb.shots[0];

      if (!shot) {
        return null;
      }

      processedFingerprints.add(preFingerprint);
      processedFingerprints.add(fingerprint);

      const ext = path.extname(normalizedAbs).toLowerCase() || '.mp4';
      const cleanOrigBase = path
        .basename(normalizedAbs, path.extname(normalizedAbs))
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 36);
      const destFileName = `${projectStore.sanitizeSlug(shot.id, safeShot)}_${
        cleanOrigBase || 'flow'
      }_${Date.now()}${ext}`;

      const relVideoPath = path.posix.join('episodes', safeEp, 'flow_inbox', destFileName);
      const destAbs = path.join(
        projectStore.getProjectDir(safeProject),
        ...relVideoPath.split('/'),
      );

      await fs.mkdir(path.dirname(destAbs), { recursive: true });
      await fs.copyFile(normalizedAbs, destAbs);

      const probe = await probeMediaInfo(destAbs);
      const durationSec =
        probe.durationSec > 0 ? probe.durationSec : Math.max(1, shot.durationSec);

      const candidateId = `vid_flow_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const candidate: VideoCandidate = {
        id: candidateId,
        path: relVideoPath,
        source: 'flow_auto_ingest',
        durationSec,
        createdAt: new Date().toISOString(),
        width: probe.width,
        height: probe.height,
        hasEmbeddedAudio: probe.hasAudio,
        notes: `Auto-ingested from ${path.basename(normalizedAbs)}`,
      };

      // Reload storyboard right before saving to preserve concurrent fields
      const latestSb = await projectStore.getStoryboard(safeProject, safeEp);
      const latestShot = latestSb.shots.find((s) => s.id === shot.id) ?? shot;
      latestShot.videoCandidates.push(candidate);
      latestShot.activeVideoId = candidate.id;
      if (latestShot.status !== 'approved') {
        latestShot.status = 'video_ready';
      }

      await projectStore.saveStoryboard(safeProject, safeEp, latestSb);

      // Run instant `<0.5s` ffmpeg_fast stem split automatically & update shot.audioTracks
      await splitShotAudioStems({
        projectId: safeProject,
        episodeId: safeEp,
        shotId: latestShot.id,
        mode: 'ffmpeg_fast',
        inputRelativePath: relVideoPath,
        getHardwareProfile: ctx.getHardwareProfile,
        broadcastWs: ctx.broadcastWs,
      });

      const record: IngestedMediaRecord = {
        id: candidateId,
        sourceFileName: path.basename(normalizedAbs),
        sizeBytes: stable.size,
        mtimeMs: stable.mtimeMs,
        projectId: safeProject,
        episodeId: safeEp,
        shotId: latestShot.id,
        relativePath: relVideoPath,
        durationSec,
        ingestedAt: new Date().toISOString(),
      };

      recentIngests.unshift(record);
      if (recentIngests.length > 25) {
        recentIngests.length = 25;
      }

      ctx.broadcastWs({
        type: 'media:ingested',
        projectId: safeProject,
        episodeId: safeEp,
        shotId: latestShot.id,
        relativePath: relVideoPath,
        message: `Auto-ingested ${record.sourceFileName} -> ${latestShot.id}`,
        payload: {
          candidateId: record.id,
          durationSec: record.durationSec,
          source: 'flow_auto_ingest',
        },
      });

      return record;
    } finally {
      inFlightPaths.delete(normalizedAbs);
    }
  };

  const handleWatchedCandidate = async (filePath: string): Promise<void> => {
    if (closed || !activeFocus) return;
    const settings = await projectStore.getSettings();
    if (!settings.autoIngestDownloads) return;
    await ingestSingleFile(filePath, activeFocus, activeFocus.armedAt - 2_000);
  };

  const updateFocusPollTimer = (): void => {
    if (activeFocusPollTimer) {
      clearInterval(activeFocusPollTimer);
      activeFocusPollTimer = null;
    }
    if (!closed && activeFocus) {
      activeFocusPollTimer = setInterval(() => {
        if (closed || !activeFocus || !currentWatchedDir) return;
        const focusSnapshot = activeFocus;
        const dirSnapshot = currentWatchedDir;
        void (async () => {
          const settings = await projectStore.getSettings();
          if (!settings.autoIngestDownloads || closed) return;
          const entries = await fs.readdir(dirSnapshot, { withFileTypes: true }).catch(() => []);
          for (const entry of entries) {
            if (!entry.isFile()) continue;
            await ingestSingleFile(
              path.join(dirSnapshot, entry.name),
              focusSnapshot,
              focusSnapshot.armedAt - 2_000,
            );
          }
        })();
      }, 450);
    }
  };

  const reconcileWithSettings = async (): Promise<void> => {
    if (closed) return;
    const settings = await projectStore.getSettings();
    const desiredDir = settings.downloadsWatchDir.trim();

    if (!settings.autoIngestDownloads || !desiredDir) {
      await stopDownloadsWatcher();
      return;
    }

    const resolvedDir = path.resolve(desiredDir);
    if (downloadsWatcher && currentWatchedDir === resolvedDir) {
      return;
    }

    await stopDownloadsWatcher();

    // Only attach watcher if directory exists (do not fail if user typed a non-existent path)
    const dirExists = await fs
      .stat(resolvedDir)
      .then((st) => st.isDirectory())
      .catch(() => false);
    if (!dirExists || closed) {
      return;
    }

    currentWatchedDir = resolvedDir;
    const watcher = chokidar.watch(resolvedDir, {
      ignoreInitial: true,
      persistent: true,
      depth: 0,
      awaitWriteFinish: {
        stabilityThreshold: 250,
        pollInterval: 80,
      },
      ignored: (targetPath: string) => {
        if (path.resolve(targetPath) === resolvedDir) return false;
        return isIgnoredDownloadCandidate(targetPath);
      },
    });

    downloadsWatcher = watcher;

    watcher.on('add', (fp) => {
      void handleWatchedCandidate(fp);
    });
    watcher.on('change', (fp) => {
      void handleWatchedCandidate(fp);
    });
    watcher.on('error', (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[StageCut DownloadsIngest] Watcher warning:', msg);
    });

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      watcher.once('ready', finish);
      setTimeout(finish, 1_000);
    });
  };

  // Watch `config/settings.json` so external edits or API updates retarget automatically
  settingsWatcher = chokidar.watch(projectStore.SETTINGS_FILE, {
    ignoreInitial: true,
    persistent: true,
    awaitWriteFinish: {
      stabilityThreshold: 150,
      pollInterval: 60,
    },
  });
  settingsWatcher.on('add', () => {
    void reconcileWithSettings();
  });
  settingsWatcher.on('change', () => {
    void reconcileWithSettings();
  });
  settingsWatcher.on('error', () => undefined);

  void reconcileWithSettings();

  const buildStatus = async (): Promise<DownloadsIngestStatus> => {
    const settings = await projectStore.getSettings();
    return {
      ok: true,
      focus: activeFocus,
      projectId: activeFocus?.projectId ?? null,
      episodeId: activeFocus?.episodeId ?? null,
      shotId: activeFocus?.shotId ?? null,
      armedAt: activeFocus?.armedAt ?? null,
      autoIngestDownloads: settings.autoIngestDownloads,
      downloadsWatchDir: settings.downloadsWatchDir,
      recentIngests: [...recentIngests],
    };
  };

  const setFocus: DownloadsIngestService['setFocus'] = async (input) => {
    const safeProject = projectStore.sanitizeSlug(input.projectId);
    const project = await projectStore.getProject(safeProject);
    if (!project) {
      throw new Error(`Project not found: ${input.projectId}`);
    }

    const safeEp = projectStore.sanitizeSlug(
      input.episodeId || project.defaultEpisodeId,
      project.defaultEpisodeId,
    );
    const sb = await projectStore.getStoryboard(safeProject, safeEp);

    let resolvedShotId = input.shotId?.trim() ?? '';
    if (!resolvedShotId) {
      const firstMissing = sb.shots.find((s) => !s.activeVideoId) ?? sb.shots[0];
      resolvedShotId = firstMissing?.id ?? 'shot_01';
    }

    activeFocus = {
      projectId: safeProject,
      episodeId: safeEp,
      shotId: resolvedShotId,
      armedAt: Date.now(),
    };

    await reconcileWithSettings();
    updateFocusPollTimer();

    return buildStatus();
  };

  const clearFocus: DownloadsIngestService['clearFocus'] = async () => {
    activeFocus = null;
    updateFocusPollTimer();
    return buildStatus();
  };

  const scanNow: DownloadsIngestService['scanNow'] = async (options = {}) => {
    await reconcileWithSettings();
    const settings = await projectStore.getSettings();
    const watchDir = settings.downloadsWatchDir.trim();
    if (!watchDir) return [];

    let target: IngestFocusTarget | null = activeFocus;
    if (options.projectId) {
      const safeProject = projectStore.sanitizeSlug(options.projectId);
      const proj = await projectStore.getProject(safeProject);
      if (proj) {
        const epId = options.episodeId || proj.defaultEpisodeId;
        const sb = await projectStore.getStoryboard(safeProject, epId);
        const fallbackShot = sb.shots.find((s) => !s.activeVideoId) ?? sb.shots[0];
        target = {
          projectId: safeProject,
          episodeId: epId,
          shotId: options.shotId || fallbackShot?.id || 'shot_01',
          armedAt: activeFocus?.armedAt ?? Date.now() - (options.lookbackMs ?? 120_000),
        };
      }
    }

    if (!target) return [];

    const minMtimeMs = options.lookbackMs
      ? Date.now() - options.lookbackMs
      : target.armedAt - 2_000;

    const entries = await fs.readdir(watchDir, { withFileTypes: true }).catch(() => []);
    const ingested: IngestedMediaRecord[] = [];

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const rec = await ingestSingleFile(path.join(watchDir, entry.name), target, minMtimeMs);
      if (rec) {
        ingested.push(rec);
      }
    }

    return ingested;
  };

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    activeFocus = null;
    if (activeFocusPollTimer) {
      clearInterval(activeFocusPollTimer);
      activeFocusPollTimer = null;
    }
    await Promise.all([
      stopDownloadsWatcher(),
      settingsWatcher ? settingsWatcher.close().catch(() => undefined) : Promise.resolve(),
    ]);
    settingsWatcher = null;
  };

  ctx.httpServer.once('close', () => {
    void close();
  });

  return {
    getFocus: () => activeFocus,
    getStatus: buildStatus,
    setFocus,
    clearFocus,
    reconcileWithSettings,
    scanNow,
    close,
  };
}
