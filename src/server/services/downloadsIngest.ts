import chokidar, { type FSWatcher } from 'chokidar';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import type { ActiveSlotLease, VideoCandidate } from '../../shared/types';
import type { ServerContext } from '../index';
import {
  addToCatchPool,
  clearActiveSlotLease,
  getActiveSlotArmedAt,
  getActiveSlotLease,
  resolveCaptureRoute,
  setActiveSlotLease,
  subscribeActiveSlotLease,
  type CaptureMediaKind,
} from './activeSlotService';
import { probeMediaInfo, splitShotAudioStems } from './audioService';
import { ingestColabReturnZip, isColabReturnZipFilename } from './colabReceipt';
import {
  saveAndMountBgmCandidates,
  saveAndMountImageCandidates,
} from './externalConnectorService';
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
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.flac']);

function classifyDownloadMediaKind(filePath: string): CaptureMediaKind | 'colab_zip' | null {
  const base = path.basename(filePath);
  if (!base || base.startsWith('.') || base.startsWith('~$')) return null;
  const lower = base.toLowerCase();
  for (const suffix of TEMP_DOWNLOAD_SUFFIXES) {
    if (lower.endsWith(suffix)) return null;
  }
  if (isColabReturnZipFilename(base)) return 'colab_zip';
  const ext = path.extname(lower);
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  return null;
}

function mimeForExt(ext: string, kind: CaptureMediaKind): string {
  const lower = ext.toLowerCase();
  if (kind === 'image') {
    if (lower === '.jpg' || lower === '.jpeg') return 'image/jpeg';
    if (lower === '.webp') return 'image/webp';
    return 'image/png';
  }
  if (kind === 'video') {
    if (lower === '.webm') return 'video/webm';
    if (lower === '.mov') return 'video/quicktime';
    if (lower === '.mkv') return 'video/x-matroska';
    return 'video/mp4';
  }
  if (lower === '.wav') return 'audio/wav';
  if (lower === '.ogg') return 'audio/ogg';
  if (lower === '.m4a') return 'audio/mp4';
  if (lower === '.flac') return 'audio/flac';
  return 'audio/mpeg';
}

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
  return classifyDownloadMediaKind(filePath) === null;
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

  const ingestColabZipFile = async (
    normalizedAbs: string,
    hintProjectId?: string,
  ): Promise<IngestedMediaRecord | null> => {
    if (closed || inFlightPaths.has(normalizedAbs)) return null;
    inFlightPaths.add(normalizedAbs);
    try {
      const initialStat = await fs.stat(normalizedAbs).catch(() => null);
      if (!initialStat || !initialStat.isFile() || initialStat.size <= 0) return null;
      const preFingerprint = `${normalizedAbs}|${initialStat.size}|${Math.floor(initialStat.mtimeMs)}`;
      if (processedFingerprints.has(preFingerprint)) return null;
      const stable = await waitStableReadableFile(normalizedAbs);
      if (!stable || closed) return null;
      const fingerprint = `${normalizedAbs}|${stable.size}|${Math.floor(stable.mtimeMs)}`;
      if (processedFingerprints.has(fingerprint)) return null;

      const res = await ingestColabReturnZip(normalizedAbs, hintProjectId);
      processedFingerprints.add(preFingerprint);
      processedFingerprints.add(fingerprint);
      if (res.registeredCount > 0 || res.copiedCount > 0) {
        const episodes = res.registeredEpisodes.length > 0 ? res.registeredEpisodes : ['ep01'];
        for (const epId of episodes) {
          ctx.broadcastWs({
            type: 'storyboard:updated',
            projectId: res.projectId,
            episodeId: epId,
          });
        }
        ctx.broadcastWs({
          type: 'bible:updated',
          projectId: res.projectId,
        });
        ctx.broadcastWs({
          type: 'media:ingested',
          projectId: res.projectId,
          episodeId: episodes[0],
          message: `已自动导入 Colab 回流包 ${path.basename(normalizedAbs)}（注册 ${res.registeredCount} 项产物）`,
        });
        const record: IngestedMediaRecord = {
          id: `colab_zip_${Date.now().toString(36)}`,
          sourceFileName: path.basename(normalizedAbs),
          sizeBytes: stable.size,
          mtimeMs: stable.mtimeMs,
          projectId: res.projectId,
          episodeId: episodes[0] ?? 'ep01',
          shotId: '',
          relativePath: STUDIO_DIRS.videos,
          durationSec: 0,
          ingestedAt: new Date().toISOString(),
        };
        recentIngests.unshift(record);
        if (recentIngests.length > 25) recentIngests.length = 25;
        return record;
      }
      return null;
    } catch {
      return null;
    } finally {
      inFlightPaths.delete(normalizedAbs);
    }
  };

  const resolveEffectiveTarget = (): {
    focus: IngestFocusTarget | null;
    lease: ActiveSlotLease | null;
    armedAt: number | null;
  } => {
    const liveLease = getActiveSlotLease();
    if (liveLease) {
      const armedAt = getActiveSlotArmedAt() ?? Date.parse(liveLease.updatedAt) ?? Date.now();
      return {
        focus: {
          projectId: liveLease.projectId,
          episodeId: liveLease.episodeId,
          shotId: liveLease.shotId ?? '',
          armedAt,
        },
        lease: liveLease,
        armedAt,
      };
    }
    if (activeFocus) {
      return {
        focus: activeFocus,
        lease: {
          leaseId: `focus_${activeFocus.armedAt}`,
          projectId: activeFocus.projectId,
          episodeId: activeFocus.episodeId,
          gate: 'gate3_dailies',
          targetRole: 'general',
          shotId: activeFocus.shotId,
          updatedAt: new Date(activeFocus.armedAt).toISOString(),
        },
        armedAt: activeFocus.armedAt,
      };
    }
    return { focus: null, lease: null, armedAt: null };
  };

  const ingestSingleFile = async (
    filePath: string,
    target: IngestFocusTarget | null,
    minMtimeMs: number,
    explicitLease?: ActiveSlotLease | null,
  ): Promise<IngestedMediaRecord | null> => {
    if (closed) return null;
    const kind = classifyDownloadMediaKind(filePath);
    if (!kind) return null;

    const normalizedAbs = path.resolve(filePath);
    if (kind === 'colab_zip') {
      const hintProjectId = explicitLease?.projectId ?? target?.projectId ?? getActiveSlotLease()?.projectId;
      return ingestColabZipFile(normalizedAbs, hintProjectId);
    }

    const effectiveLease: ActiveSlotLease | null =
      explicitLease !== undefined
        ? explicitLease
        : target
          ? {
              leaseId: `focus_${target.armedAt}`,
              projectId: target.projectId,
              episodeId: target.episodeId,
              gate: 'gate3_dailies',
              targetRole: 'general',
              shotId: target.shotId,
              updatedAt: new Date(target.armedAt).toISOString(),
            }
          : getActiveSlotLease();

    if (!effectiveLease) return null;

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

      const route = resolveCaptureRoute(effectiveLease, kind);
      const ext = path.extname(normalizedAbs).toLowerCase();
      const mimeType = mimeForExt(ext, kind);

      if (route.kind === 'pool') {
        const buf = await fs.readFile(normalizedAbs);
        const pooled = await addToCatchPool({
          buffer: buf,
          kind,
          mimeType,
          source: 'downloads',
          fileName: path.basename(normalizedAbs),
        });
        processedFingerprints.add(preFingerprint);
        processedFingerprints.add(fingerprint);
        const rec: IngestedMediaRecord = {
          id: pooled.id,
          sourceFileName: path.basename(normalizedAbs),
          sizeBytes: stable.size,
          mtimeMs: stable.mtimeMs,
          projectId: effectiveLease.projectId,
          episodeId: effectiveLease.episodeId,
          shotId: effectiveLease.shotId ?? '',
          relativePath: pooled.storedFileName,
          durationSec: 0,
          ingestedAt: new Date().toISOString(),
        };
        recentIngests.unshift(rec);
        if (recentIngests.length > 25) recentIngests.length = 25;
        return rec;
      }

      const safeProject = projectStore.sanitizeSlug(route.lease.projectId);
      const safeEp = projectStore.sanitizeSlug(route.lease.episodeId, 'ep01');

      const project = await projectStore.getProject(safeProject);
      if (!project) {
        return null;
      }

      // Gate 1 Bible image slots & Gate 2/3 Shot Keyframe A/B slots
      if (route.kind === 'image_slot') {
        const buf = await fs.readFile(normalizedAbs);
        const res = await saveAndMountImageCandidates({
          projectId: safeProject,
          episodeId: safeEp,
          role: route.role,
          targetEntityId: route.lease.targetEntityId,
          variantId: route.lease.variantId,
          shotId: route.lease.shotId,
          actionId: route.lease.actionId,
          targetFileNameHint: path.basename(normalizedAbs),
          source: 'upload',
          images: [{ mimeType, dataBase64: buf.toString('base64'), fileName: path.basename(normalizedAbs) }],
          autoActivateFirst: true,
        });
        processedFingerprints.add(preFingerprint);
        processedFingerprints.add(fingerprint);
        const rec: IngestedMediaRecord = {
          id: `img_dl_${Date.now().toString(36)}`,
          sourceFileName: path.basename(normalizedAbs),
          sizeBytes: stable.size,
          mtimeMs: stable.mtimeMs,
          projectId: safeProject,
          episodeId: safeEp,
          shotId: route.lease.shotId ?? route.lease.targetEntityId ?? '',
          relativePath: res.activePath,
          durationSec: 0,
          ingestedAt: new Date().toISOString(),
        };
        recentIngests.unshift(rec);
        if (recentIngests.length > 25) recentIngests.length = 25;
        return rec;
      }

      // Gate 2/3 Episode BGM audio downloads
      if (route.kind === 'episode_bgm') {
        const buf = await fs.readFile(normalizedAbs);
        const res = await saveAndMountBgmCandidates({
          projectId: safeProject,
          episodeId: safeEp,
          tracks: [
            {
              mimeType,
              dataBase64: buf.toString('base64'),
              fileName: path.basename(normalizedAbs),
              title: path.basename(normalizedAbs, ext),
            },
          ],
          source: 'upload',
        });
        processedFingerprints.add(preFingerprint);
        processedFingerprints.add(fingerprint);
        const primary = res.savedCandidates[0];
        const rec: IngestedMediaRecord = {
          id: primary?.id ?? `bgm_dl_${Date.now().toString(36)}`,
          sourceFileName: path.basename(normalizedAbs),
          sizeBytes: stable.size,
          mtimeMs: stable.mtimeMs,
          projectId: safeProject,
          episodeId: safeEp,
          shotId: '',
          relativePath: primary?.path ?? STUDIO_DIRS.audio,
          durationSec: primary?.durationSec ?? 0,
          ingestedAt: new Date().toISOString(),
        };
        recentIngests.unshift(rec);
        if (recentIngests.length > 25) recentIngests.length = 25;
        return rec;
      }

      // Gate 3 Shot Video download -> copy into 05_Flow动态视频原片 + instant ffmpeg_fast stem split
      const sb = await projectStore.getStoryboard(safeProject, safeEp);
      const shot = sb.shots.find((s) => s.id === route.shotId);
      if (!shot) {
        return null;
      }

      const vidExt = ext || '.mp4';
      const cleanOrigBase = projectStore
        .sanitizeSlug(path.basename(normalizedAbs, path.extname(normalizedAbs)), 'flow')
        .slice(0, 36);
      const destFileName = `${safeEp}_${projectStore.sanitizeSlug(shot.id, 'shot')}_${
        cleanOrigBase || 'flow'
      }_${Date.now()}${vidExt}`;

      const relVideoPath = path.posix.join(STUDIO_DIRS.videos, destFileName);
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

      const attached = await projectStore.updateStoryboard(safeProject, safeEp, (latestSb) => {
        const latestShot = latestSb.shots.find((s) => s.id === shot.id);
        if (!latestShot) return false;
        latestShot.videoCandidates.push(candidate);
        latestShot.activeVideoId = candidate.id;
        if (latestShot.status !== 'approved') latestShot.status = 'video_ready';
        return true;
      });
      if (!attached) {
        await fs.unlink(destAbs);
        return null;
      }
      processedFingerprints.add(preFingerprint);
      processedFingerprints.add(fingerprint);

      // Run instant `<0.5s` ffmpeg_fast stem split automatically & update shot.audioTracks
      await splitShotAudioStems({
        projectId: safeProject,
        episodeId: safeEp,
        shotId: shot.id,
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
        shotId: shot.id,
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
        shotId: shot.id,
        relativePath: relVideoPath,
        message: `Auto-ingested ${record.sourceFileName} -> ${shot.id}`,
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
    if (closed) return;
    const settings = await projectStore.getSettings();
    if (!settings.autoIngestDownloads) return;
    const { focus, lease, armedAt } = resolveEffectiveTarget();
    if (isColabReturnZipFilename(path.basename(filePath))) {
      await ingestSingleFile(filePath, focus, 0, lease);
      return;
    }
    if (!lease || armedAt === null) return;
    await ingestSingleFile(filePath, focus, armedAt - 2_000, lease);
  };

  const updateFocusPollTimer = (): void => {
    if (activeFocusPollTimer) {
      clearInterval(activeFocusPollTimer);
      activeFocusPollTimer = null;
    }
    const { lease } = resolveEffectiveTarget();
    if (!closed && (activeFocus || lease)) {
      activeFocusPollTimer = setInterval(() => {
        const snapshot = resolveEffectiveTarget();
        if (closed || !snapshot.lease || !currentWatchedDir) return;
        const dirSnapshot = currentWatchedDir;
        void (async () => {
          const settings = await projectStore.getSettings();
          if (!settings.autoIngestDownloads || closed) return;
          const entries = await fs.readdir(dirSnapshot, { withFileTypes: true }).catch(() => []);
          for (const entry of entries) {
            if (!entry.isFile()) continue;
            await ingestSingleFile(
              path.join(dirSnapshot, entry.name),
              snapshot.focus,
              (snapshot.armedAt ?? Date.now()) - 2_000,
              snapshot.lease,
            );
          }
        })();
      }, 450);
    }
  };

  const unsubscribeLease = subscribeActiveSlotLease((lease) => {
    if (closed) return;
    if (lease) {
      void reconcileWithSettings().then(() => updateFocusPollTimer());
    } else {
      updateFocusPollTimer();
    }
  });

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
    const { focus } = resolveEffectiveTarget();
    return {
      ok: true,
      focus,
      projectId: focus?.projectId ?? null,
      episodeId: focus?.episodeId ?? null,
      shotId: focus?.shotId ?? null,
      armedAt: focus?.armedAt ?? null,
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

    setActiveSlotLease({
      projectId: safeProject,
      episodeId: safeEp,
      gate: 'gate3_dailies',
      targetRole: 'general',
      shotId: resolvedShotId,
      label: `${safeEp} · ${resolvedShotId} · 视频 Take`,
    });

    await reconcileWithSettings();
    updateFocusPollTimer();

    return buildStatus();
  };

  const clearFocus: DownloadsIngestService['clearFocus'] = async () => {
    activeFocus = null;
    clearActiveSlotLease();
    updateFocusPollTimer();
    return buildStatus();
  };

  const scanNow: DownloadsIngestService['scanNow'] = async (options = {}) => {
    await reconcileWithSettings();
    const settings = await projectStore.getSettings();
    const watchDir = settings.downloadsWatchDir.trim();
    if (!watchDir) return [];

    const effective = resolveEffectiveTarget();
    let target: IngestFocusTarget | null = effective.focus;
    let scanLease: ActiveSlotLease | null = effective.lease;
    if (options.projectId) {
      const safeProject = projectStore.sanitizeSlug(options.projectId);
      const proj = await projectStore.getProject(safeProject);
      if (proj) {
        const epId = options.episodeId || proj.defaultEpisodeId;
        const sb = await projectStore.getStoryboard(safeProject, epId);
        const fallbackShot = sb.shots.find((s) => !s.activeVideoId) ?? sb.shots[0];
        const shotId = options.shotId || fallbackShot?.id || 'shot_01';
        target = {
          projectId: safeProject,
          episodeId: epId,
          shotId,
          armedAt: effective.armedAt ?? Date.now() - (options.lookbackMs ?? 120_000),
        };
        if (
          !scanLease ||
          scanLease.projectId !== safeProject ||
          (options.shotId && scanLease.shotId !== options.shotId)
        ) {
          scanLease = {
            leaseId: `scan_${Date.now().toString(36)}`,
            projectId: safeProject,
            episodeId: epId,
            gate: 'gate3_dailies',
            targetRole: 'general',
            shotId,
            updatedAt: new Date().toISOString(),
          };
        }
      }
    }

    const minMtimeMs = options.lookbackMs
      ? Date.now() - options.lookbackMs
      : (target?.armedAt ?? Date.now() - 120_000) - 2_000;

    const entries = await fs.readdir(watchDir, { withFileTypes: true }).catch(() => []);
    const ingested: IngestedMediaRecord[] = [];

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const rec = await ingestSingleFile(
        path.join(watchDir, entry.name),
        target,
        minMtimeMs,
        scanLease,
      );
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
    unsubscribeLease();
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
    getFocus: () => resolveEffectiveTarget().focus,
    getStatus: buildStatus,
    setFocus,
    clearFocus,
    reconcileWithSettings,
    scanNow,
    close,
  };
}
