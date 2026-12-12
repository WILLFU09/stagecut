import { version as appVersion } from '../../package.json';
import express, { type Express, type Request, type Response } from 'express';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import multer from 'multer';
import { WebSocket, WebSocketServer } from 'ws';
import {
  isAspectRatio,
  type HardwareProfile,
  type LocalComputeSettings,
  type RuntimeMode,
  type SystemOpenPathTarget,
  type WsMessage,
} from '../shared/types';
import { STUDIO_DIRS } from '../shared/presets';
import { registerM4Pipeline } from './extensions/m4PipelineExtension';
import { registerM5Exporters } from './extensions/m5ExportersExtension';
import { registerM6Story } from './extensions/m6StoryExtension';
import { registerV3Cloud } from './extensions/v3CloudExtension';
import { registerV3Flow } from './extensions/v3FlowExtension';
import { createLoopbackGuard, isAllowedUpgradeRequest } from './security/loopbackGuard';
import {
  attachGeminiBridgeHub,
  isGeminiBridgeSocketRequest,
} from './services/geminiBridgeHub';
import { cascadeProjectAspectRatioChange } from './services/geminiCoachService';
import { getCachedHardwareProfile, probeHardware } from './services/hardwareProfiler';
import * as projectStore from './services/projectStore';
import {
  getSystemOverview,
  openAllowedSystemPath,
  SystemPathError,
} from './services/systemOverviewService';

export interface ServerContext {
  app: Express;
  httpServer: http.Server;
  wss: WebSocketServer;
  broadcastWs: (msg: Omit<WsMessage, 'timestamp'> & { timestamp?: string }) => void;
  getHardwareProfile: (forceRefresh?: boolean) => Promise<HardwareProfile>;
  projectStore: typeof projectStore;
  reconcileSyncHub?: () => Promise<void>;
  withPausedSyncHub?: <T>(fn: () => Promise<T>) => Promise<T>;
  registerCleanup?: (fn: () => void | Promise<void>) => void;
  close?: () => Promise<void>;
}

export type ServerExtensionRegistrar = (ctx: ServerContext) => void | Promise<void>;

const extensionRegistrars: ServerExtensionRegistrar[] = [];

/**
 * Modular registration hook allowing Wave 2 services (M4 syncHub / downloadsIngest /
 * audioService / localComputeService & M5 NLE exporters) to attach routes and watchers cleanly.
 */
export function registerServerExtension(registrar: ServerExtensionRegistrar): void {
  extensionRegistrars.push(registrar);
}

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 250 * 1024 * 1024, // 250MB for local MP4/WAV/PNG assets
  },
});

export interface CreateServerOptions {
  isProd?: boolean;
}

export async function createStageCutServer(
  options: CreateServerOptions = {},
): Promise<ServerContext> {
  const isProd =
    options.isProd ??
    (process.argv.includes('--prod') || process.env.NODE_ENV === 'production');

  const app = express();
  const httpServer = http.createServer(app);
  // Disable Node's default 5-minute requestTimeout on loopback so long local jobs (Demucs, FFmpeg, sync Gemini) never get dropped mid-flight.
  httpServer.requestTimeout = 0;
  const wss = new WebSocketServer({ noServer: true });

  const bridgeSockets = new WeakSet<WebSocket>();

  const broadcastWs: ServerContext['broadcastWs'] = (partial) => {
    const fullMessage: WsMessage = {
      ...partial,
      timestamp: partial.timestamp ?? new Date().toISOString(),
    };
    const serialized = JSON.stringify(fullMessage);
    for (const client of wss.clients) {
      if (!bridgeSockets.has(client) && client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };

  wss.on('connection', (socket, request) => {
    if (isGeminiBridgeSocketRequest(request)) {
      bridgeSockets.add(socket);
      socket.send(
        JSON.stringify({
          type: 'connected',
          role: 'gemini-bridge',
          message: 'StageCut Gemini Bridge WebSocket connected',
          timestamp: new Date().toISOString(),
        }),
      );
      return;
    }

    const welcome: WsMessage = {
      type: 'connected',
      message: 'StageCut Studio WebSocket connected',
      timestamp: new Date().toISOString(),
    };
    socket.send(JSON.stringify(welcome));
  });

  httpServer.on('upgrade', (request, socket, head) => {
    const reqUrl = request.url ?? '/';
    const pathname = reqUrl.split('?')[0];
    if (pathname === '/ws') {
      if (!isAllowedUpgradeRequest(request.headers)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      const expected = new URLSearchParams(reqUrl.split('?')[1]).get('studioRoot');
      if (expected !== null && expected !== projectStore.getRuntimePaths().dataRoot) {
        socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  // Loopback-only Host + strict Origin policy (replaces the former wide-open `cors()`).
  app.use(createLoopbackGuard());
  // A bookmarked or embedded workspace can outlive a process and its port.
  app.use((req, res, next) => {
    const dataRoot = projectStore.getRuntimePaths().dataRoot;
    const expected = req.get('X-StageCut-Root');
    if ((req.query.studioRoot !== undefined && req.query.studioRoot !== dataRoot) ||
        (expected !== undefined && expected !== encodeURIComponent(dataRoot))) {
      res.status(409).send('所选的 StageCut 工作台已更换端口，请刷新插件并重新连接。');
      return;
    }
    next();
  });
  app.use(express.json({ limit: '30mb' }));

  // Initialize settings first (probes Google Drive root / config override) then ensure directory exists
  await projectStore.getSettings();
  await projectStore.ensureProjectsRoot();

  // Dynamic static mount `/media` -> active `projectStore.getProjectsRoot()` with Unicode decode & traversal guard
  let cachedMediaRoot = '';
  let cachedMediaStatic: ReturnType<typeof express.static> | null = null;

  app.use('/media', (req: Request, res: Response, next) => {
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(req.path);
    } catch {
      res.status(400).json({ error: 'Malformed media URL encoding' });
      return;
    }
    if (decodedPath.includes('\0')) {
      res.status(400).json({ error: 'Invalid media path' });
      return;
    }

    const resolvedBase = path.resolve(projectStore.getProjectsRoot());
    const cleanRel = decodedPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const resolvedTarget = path.resolve(resolvedBase, ...cleanRel.split('/').filter(Boolean));
    if (
      resolvedTarget !== resolvedBase &&
      !resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)
    ) {
      res.status(403).json({ error: 'Forbidden media path' });
      return;
    }

    if (!cachedMediaStatic || cachedMediaRoot !== resolvedBase) {
      cachedMediaRoot = resolvedBase;
      cachedMediaStatic = express.static(resolvedBase, {
        setHeaders: (staticRes) => {
          staticRes.setHeader('Access-Control-Allow-Origin', '*');
          staticRes.setHeader('Cache-Control', 'no-cache');
        },
      });
    }
    cachedMediaStatic(req, res, next);
  });

  const cleanupHandlers: Array<() => void | Promise<void>> = [];
  let closingPromise: Promise<void> | null = null;

  const registerCleanup = (fn: () => void | Promise<void>): void => {
    cleanupHandlers.push(fn);
  };

  const closeServer = async (): Promise<void> => {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      for (const fn of [...cleanupHandlers].reverse()) {
        try {
          await fn();
        } catch {
          // Best-effort cleanup during shutdown
        }
      }
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // Ignore individual client terminate errors
        }
      }
      await new Promise<void>((resolve) => {
        try {
          wss.close(() => resolve());
        } catch {
          resolve();
        }
      });
      if (httpServer.listening) {
        await new Promise<void>((resolve) => {
          const forceTimer = setTimeout(resolve, 2500);
          forceTimer.unref?.();
          httpServer.close(() => {
            clearTimeout(forceTimer);
            resolve();
          });
          httpServer.closeIdleConnections?.();
          httpServer.closeAllConnections?.();
        });
      }
    })();
    return closingPromise;
  };

  const ctx: ServerContext = {
    app,
    httpServer,
    wss,
    broadcastWs,
    getHardwareProfile: probeHardware,
    projectStore,
    registerCleanup,
    close: closeServer,
  };

  // Attach Gemini Browser Bridge Hub before registering extensions
  attachGeminiBridgeHub(ctx);

  // Mount M4 (SyncHub, Downloads Focus Auto-Ingest, Audio & Local Compute) and
  // M5 (FCPXML / JianYing / FFmpeg Exporters & Script Workshop) before core routes
  // so `/api/settings` finish-hooks and sub-routes attach in deterministic order.
  registerM4Pipeline(ctx);
  registerM5Exporters(ctx);
  registerM6Story(ctx);
  registerV3Cloud(ctx);
  registerV3Flow(ctx);
  for (const registrar of extensionRegistrars) {
    await registrar(ctx);
  }

  // ==========================================================================
  // Core M1 REST Endpoints
  // ==========================================================================

  const wrapAsync =
    (handler: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response, next: (err?: unknown) => void): void => {
      Promise.resolve(handler(req, res)).catch((err: unknown) => {
        if (res.headersSent) {
          next(err);
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      });
    };

  app.get(
    '/api/health',
    wrapAsync(async (_req: Request, res: Response) => {
      const hw = getCachedHardwareProfile() ?? (await probeHardware());
      const runtime = projectStore.getRuntimePaths();
      res.json({
        ok: true,
        status: 'ok',
        name: 'stagecut',
        version: appVersion,
        videoDeliveryReceipts: true,
        runtimeMode: runtime.runtimeMode,
        dataRoot: runtime.dataRoot,
        projectsRoot: projectStore.getProjectsRoot(),
        hardwareTier: hw.tier,
        preferredEncoder: hw.preferredEncoder,
        timestamp: new Date().toISOString(),
      });
    }),
  );

  app.get(
    '/api/system/overview',
    wrapAsync(async (_req: Request, res: Response) => {
      const overview = await getSystemOverview(ctx.getHardwareProfile);
      res.json(overview);
    }),
  );

  app.post(
    '/api/system/open-path',
    wrapAsync(async (req: Request, res: Response) => {
      const origin = req.get('origin');
      if (origin && origin !== `${req.protocol}://${req.get('host')}`) {
        res.status(403).json({ ok: false, error: 'Open folders from the local StageCut window.' });
        return;
      }
      const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<
        string,
        unknown
      >;
      const rawTarget = typeof body.target === 'string' ? body.target.trim() : '';
      const validTargets: readonly SystemOpenPathTarget[] = [
        'projectsRoot',
        'dataRoot',
        'extensionDir',
        'downloadsDir',
        'jianyingDraftRoot',
        'googleDriveSyncDir',
        'project',
      ];
      const target = validTargets.includes(rawTarget as SystemOpenPathTarget)
        ? (rawTarget as SystemOpenPathTarget)
        : undefined;
      if (rawTarget && !target) {
        res.status(400).json({ ok: false, error: `Unsupported target: ${rawTarget}` });
        return;
      }

      try {
        const result = await openAllowedSystemPath({
          target,
          projectId: typeof body.projectId === 'string' ? body.projectId : undefined,
          subDir: typeof body.subDir === 'string' ? body.subDir : undefined,
          path: typeof body.path === 'string' ? body.path : undefined,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof SystemPathError) {
          res.status(err.statusCode).json({ ok: false, error: err.message });
          return;
        }
        throw err;
      }
    }),
  );

  app.get(
    '/api/hardware',
    wrapAsync(async (req: Request, res: Response) => {
      const force = req.query.refresh === '1' || req.query.refresh === 'true';
      const profile = await probeHardware(force);
      if (force) {
        broadcastWs({ type: 'hardware:updated', message: profile.summaryZh });
      }
      res.json(profile);
    }),
  );

  const handleSaveSettings = wrapAsync(async (req: Request, res: Response): Promise<void> => {
    const patch = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Partial<LocalComputeSettings>;
    const saved = await projectStore.saveSettings(patch);
    await projectStore.ensureProjectsRoot();
    await ctx.reconcileSyncHub?.();
    broadcastWs({ type: 'settings:updated' });
    res.json(saved);
  });

  app.get(
    '/api/settings',
    wrapAsync(async (_req: Request, res: Response) => {
      const settings = await projectStore.getSettings();
      res.json(settings);
    }),
  );

  app.put('/api/settings', handleSaveSettings);
  app.post('/api/settings', handleSaveSettings);

  app.get(
    '/api/projects',
    wrapAsync(async (_req: Request, res: Response) => {
      const projects = await projectStore.listProjects();
      res.json(projects);
    }),
  );

  app.post(
    '/api/projects',
    wrapAsync(async (req: Request, res: Response) => {
      const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<
        string,
        unknown
      >;
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) {
        res.status(400).json({ error: 'Project title is required / 剧集名称不能为空' });
        return;
      }
      const created = await projectStore.createProject({
        id: typeof body.id === 'string' ? body.id : undefined,
        title,
        synopsis: typeof body.synopsis === 'string' ? body.synopsis : undefined,
        aspectRatio: isAspectRatio(body.aspectRatio) ? body.aspectRatio : '9:16',
        fps: typeof body.fps === 'number' ? body.fps : 24,
        stylePrompt: typeof body.stylePrompt === 'string' ? body.stylePrompt : undefined,
      });
      broadcastWs({ type: 'project:updated', projectId: created.id });
      res.status(201).json(created);
    }),
  );

  app.get(
    '/api/projects/:id',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      res.json(project);
    }),
  );

  const handleUpdateProject = wrapAsync(async (req: Request, res: Response): Promise<void> => {
    const projectId = String(req.params.id ?? '');
    const patch = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<
      string,
      unknown
    >;
    const prevProject = await projectStore.getProject(projectId);
    const updated = await projectStore.updateProject(projectId, patch);
    if (!updated) {
      res.status(404).json({ error: `Project not found: ${projectId}` });
      return;
    }
    const aspectExplicit = isAspectRatio(patch.aspectRatio);
    if (aspectExplicit || (prevProject && prevProject.aspectRatio !== updated.aspectRatio)) {
      await cascadeProjectAspectRatioChange(updated.id);
    }
    broadcastWs({ type: 'project:updated', projectId: updated.id });
    res.json(updated);
  });

  app.put('/api/projects/:id', handleUpdateProject);
  app.patch('/api/projects/:id', handleUpdateProject);

  app.delete(
    '/api/projects/:id',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const onlyIfEmpty =
        req.query.onlyIfEmpty === 'true' || req.query.onlyIfEmpty === '1';
      if (onlyIfEmpty) {
        const existing = await projectStore.getProject(projectId);
        if (!existing) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const empty = await projectStore.isProjectRollbackEmpty(projectId);
        if (!empty) {
          res.status(409).json({
            error: 'Project already contains committed story/coach data and cannot be auto-rolled back',
            code: 'PROJECT_NOT_EMPTY',
          });
          return;
        }
      }
      const ok = ctx.withPausedSyncHub
        ? await ctx.withPausedSyncHub(() => projectStore.deleteProject(projectId))
        : await projectStore.deleteProject(projectId);
      if (!ok) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      broadcastWs({ type: 'project:updated', projectId });
      res.json({ ok: true, deletedId: projectId });
    }),
  );

  app.get(
    '/api/projects/:id/bible',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const bible = await projectStore.getBible(project.id);
      res.json(bible);
    }),
  );

  app.put(
    '/api/projects/:id/bible',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const saved = await projectStore.saveBible(project.id, req.body);
      broadcastWs({ type: 'bible:updated', projectId: project.id });
      res.json(saved);
    }),
  );

  app.get(
    '/api/projects/:id/episodes/:epId/storyboard',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const epId = String(req.params.epId ?? 'ep01');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const sb = await projectStore.getStoryboard(project.id, epId);
      res.json(sb);
    }),
  );

  app.put(
    '/api/projects/:id/episodes/:epId/storyboard',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const epId = String(req.params.epId ?? 'ep01');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const saved = await projectStore.saveStoryboard(project.id, epId, req.body);
      broadcastWs({
        type: 'storyboard:updated',
        projectId: project.id,
        episodeId: epId,
      });
      res.json(saved);
    }),
  );

  app.get(
    '/api/projects/:id/episodes/:epId/scenes/:scId/stage-layout',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const epId = String(req.params.epId ?? 'ep01');
      const scId = String(req.params.scId ?? 'sc01');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const layout = await projectStore.getStageLayout(project.id, epId, scId);
      res.json(layout);
    }),
  );

  app.put(
    '/api/projects/:id/episodes/:epId/scenes/:scId/stage-layout',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const epId = String(req.params.epId ?? 'ep01');
      const scId = String(req.params.scId ?? 'sc01');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const saved = await projectStore.saveStageLayout(project.id, epId, scId, req.body);
      broadcastWs({
        type: 'stage_layout:updated',
        projectId: project.id,
        episodeId: epId,
        sceneId: scId,
      });
      res.json(saved);
    }),
  );

  app.get(
    '/api/projects/:id/queue',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const queue = await projectStore.getQueue(project.id);
      res.json(queue);
    }),
  );

  app.put(
    '/api/projects/:id/queue',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const saved = await projectStore.saveQueue(project.id, req.body);
      broadcastWs({ type: 'queue:updated', projectId: project.id });
      res.json(saved);
    }),
  );

  app.post(
    '/api/projects/:id/queue',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const body = req.body as unknown;
      const rawTasks = Array.isArray(body)
        ? body
        : typeof body === 'object' &&
            body !== null &&
            Array.isArray((body as Record<string, unknown>).tasks)
          ? ((body as Record<string, unknown>).tasks as unknown[])
          : [body];

      const validInputs: projectStore.NewQueueTaskInput[] = rawTasks
        .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
        .map((t) => ({
          type:
            typeof t.type === 'string'
              ? (t.type as projectStore.NewQueueTaskInput['type'])
              : 'shot_keyframe_a',
          episodeId: typeof t.episodeId === 'string' ? t.episodeId : undefined,
          sceneId: typeof t.sceneId === 'string' ? t.sceneId : undefined,
          shotId: typeof t.shotId === 'string' ? t.shotId : undefined,
          targetAssetId: typeof t.targetAssetId === 'string' ? t.targetAssetId : undefined,
          variantId: typeof t.variantId === 'string' ? t.variantId : undefined,
          aspectRatio: isAspectRatio(t.aspectRatio) ? t.aspectRatio : project.aspectRatio,
          title: typeof t.title === 'string' ? t.title : 'AI Asset Task',
          prompt: typeof t.prompt === 'string' ? t.prompt : '',
          referenceImages: Array.isArray(t.referenceImages)
            ? t.referenceImages.filter((x): x is string => typeof x === 'string')
            : [],
          outputRelativePath:
            typeof t.outputRelativePath === 'string'
              ? t.outputRelativePath
              : `${STUDIO_DIRS.mastersUploads}/generated_${Date.now()}.png`,
        }));

      const updated = await projectStore.enqueueTasks(project.id, validInputs);
      broadcastWs({ type: 'queue:updated', projectId: project.id });
      res.status(201).json(updated);
    }),
  );

  app.post(
    '/api/projects/:id/upload',
    uploadMiddleware.single('file'),
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Missing multipart field "file"' });
        return;
      }
      const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<
        string,
        unknown
      >;
      const saved = await projectStore.saveUploadedAsset({
        projectId: project.id,
        category: typeof body.category === 'string' ? body.category : 'bible',
        subDir: typeof body.subDir === 'string' ? body.subDir : 'uploads',
        originalName: req.file.originalname,
        buffer: req.file.buffer,
      });
      broadcastWs({
        type: 'media:ingested',
        projectId: project.id,
        relativePath: saved.relativePath,
      });
      res.status(201).json(saved);
    }),
  );

  app.post(
    '/api/projects/:id/blockout',
    wrapAsync(async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<
        string,
        unknown
      >;
      const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
      const shotId = typeof body.shotId === 'string' ? body.shotId : 'shot_01';
      if (!dataUrl) {
        res.status(400).json({ error: 'Missing base64 PNG field "dataUrl"' });
        return;
      }
      const saved = await projectStore.saveBlockoutPng({
        projectId: project.id,
        episodeId: typeof body.episodeId === 'string' ? body.episodeId : project.defaultEpisodeId,
        shotId,
        slot: body.slot === 'B' ? 'B' : 'A',
        dataUrl,
        updateStoryboard: body.updateStoryboard !== false,
      });
      broadcastWs({
        type: 'storyboard:updated',
        projectId: project.id,
        shotId,
        relativePath: saved.relativePath,
      });
      res.status(201).json(saved);
    }),
  );

  // Frontend hosting: Vite middleware in dev, dist/client static SPA in --prod
  if (isProd) {
    const clientDist = projectStore.getClientDistRoot();
    app.use(express.static(clientDist));
    app.get('*', async (req: Request, res: Response, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/media')) {
        next();
        return;
      }
      try {
        const html = await fs.readFile(path.join(clientDist, 'index.html'), 'utf8');
        res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').end(html);
      } catch {
        res
          .status(503)
          .send('Frontend bundle dist/client not built yet. Run npm.cmd run build first.');
      }
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: projectStore.getAppRoot(),
      server: { middlewareMode: true },
      appType: 'spa',
    });
    registerCleanup(() => vite.close());
    app.use(vite.middlewares);
  }

  return ctx;
}

export interface StartStageCutServerOptions extends CreateServerOptions {
  providePluginEndpoint?: boolean;
  host?: string;
  port?: number;
  runtimeMode?: RuntimeMode;
  appRoot?: string;
  resourcesRoot?: string;
  extensionDirPath?: string;
  clientDistRoot?: string;
  dataRoot?: string;
  projectsRoot?: string;
  quiet?: boolean;
}

export interface StartedStageCutServer {
  ctx: ServerContext;
  host: string;
  port: number;
  url: string;
  close: () => Promise<void>;
}

// Serve this instance's own API, client and WebSocket on a host-approved loopback
// origin when the main window uses a custom or fallback port.
const pluginPorts = [13210, 13211, 3214, 3213, 3212, 3211, 3210];

async function providePluginEndpoint(ctx: ServerContext, primaryPort: number): Promise<void> {
  if (pluginPorts.includes(primaryPort)) return;
  for (const port of pluginPorts) {
    const server = http.createServer(ctx.app);
    const upgraded = new Set<import('node:stream').Duplex>();
    server.on('upgrade', (request, socket, head) => {
      if (request.url?.split('?')[0] !== '/ws') { socket.destroy(); return; }
      upgraded.add(socket);
      socket.once('close', () => upgraded.delete(socket));
      ctx.httpServer.emit('upgrade', request, socket, head);
    });
    const listening = await new Promise<boolean>((resolve) => {
      const onError = (): void => { resolve(false); };
      server.once('error', onError);
      server.listen(port, '127.0.0.1', () => { server.off('error', onError); resolve(true); });
    });
    if (!listening) continue;
    ctx.registerCleanup?.(() => new Promise<void>((resolve) => {
      server.close(() => resolve());
      for (const socket of upgraded) socket.destroy();
      server.closeAllConnections();
    }));
    return;
  }
  console.warn('[StageCut] All seven Cindy connection ports are occupied. Close an unused studio to free a plugin endpoint.');
}

export async function startStageCutServer(
  options: StartStageCutServerOptions = {},
): Promise<StartedStageCutServer> {
  if (
    options.runtimeMode !== undefined ||
    options.appRoot !== undefined ||
    options.resourcesRoot !== undefined ||
    options.extensionDirPath !== undefined ||
    options.clientDistRoot !== undefined ||
    options.dataRoot !== undefined ||
    options.projectsRoot !== undefined
  ) {
    projectStore.configureRuntimePaths({
      runtimeMode: options.runtimeMode,
      appRoot: options.appRoot,
      resourcesRoot: options.resourcesRoot,
      extensionDirPath: options.extensionDirPath,
      clientDistRoot: options.clientDistRoot,
      dataRoot: options.dataRoot,
      projectsRoot: options.projectsRoot,
    });
  }

  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const requestedPort =
    typeof options.port === 'number' && Number.isFinite(options.port) && options.port >= 0
      ? options.port
      : Number.parseInt(process.env.PORT ?? '3210', 10) || 3210;

  const ctx = await createStageCutServer({ isProd: options.isProd });

  const boundPort = await new Promise<number>((resolve, reject) => {
    const onError = (err: Error): void => {
      ctx.httpServer.off('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      ctx.httpServer.off('error', onError);
      const addr = ctx.httpServer.address();
      const port = typeof addr === 'object' && addr ? addr.port : requestedPort;
      resolve(port);
    };
    ctx.httpServer.once('error', onError);
    ctx.httpServer.once('listening', onListening);
    ctx.httpServer.listen(requestedPort, host);
  }).catch(async (error: unknown) => {
    await ctx.close?.();
    throw error;
  });

  const url = `http://${host}:${boundPort}`;

  if (options.providePluginEndpoint && ['127.0.0.1', 'localhost'].includes(host)) {
    await providePluginEndpoint(ctx, boundPort);
  }
  // Probe hardware asynchronously so desktop startup stays snappy
  void probeHardware()
    .then((hw) => {
      if (!options.quiet) {
        console.log(`[StageCut] ${hw.summaryEn}`);
      }
    })
    .catch(() => undefined);

  if (!options.quiet) {
    console.log(`[StageCut] Studio server listening on ${url}`);
  }

  return {
    ctx,
    host,
    port: boundPort,
    url,
    close: async () => {
      await ctx.close?.();
    },
  };
}

export async function startCliServer(): Promise<ServerContext> {
  const started = await startStageCutServer({ providePluginEndpoint: true });
  return started.ctx;
}

function isDirectCliEntry(): boolean {
  // CJS bundle guard (when required by Electron desktop/main.cjs, require.main !== module)
  if (typeof require !== 'undefined' && typeof module !== 'undefined') {
    return require.main === module;
  }
  try {
    if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url) {
      const currentFilePath = fileURLToPath(import.meta.url);
      const entryArgPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
      return Boolean(entryArgPath && path.normalize(currentFilePath) === path.normalize(entryArgPath));
    }
  } catch {
    // Ignore
  }
  return false;
}

if (isDirectCliEntry()) {
  startCliServer().catch((err: unknown) => {
    console.error('[StageCut] Fatal server startup error:', err);
    process.exit(1);
  });
}
