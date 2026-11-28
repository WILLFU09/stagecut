import cors from 'cors';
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
  type WsMessage,
} from '../shared/types';
import { registerM4Pipeline } from './extensions/m4PipelineExtension';
import { registerM5Exporters } from './extensions/m5ExportersExtension';
import { registerM6Story } from './extensions/m6StoryExtension';
import { DEMO_PROJECT_ID, ensureDemoProject } from './services/demoGenerator';
import { getCachedHardwareProfile, probeHardware } from './services/hardwareProfiler';
import * as projectStore from './services/projectStore';
import { getStoryBlueprint } from './services/storyDirectorService';

export interface ServerContext {
  app: Express;
  httpServer: http.Server;
  wss: WebSocketServer;
  broadcastWs: (msg: Omit<WsMessage, 'timestamp'> & { timestamp?: string }) => void;
  getHardwareProfile: (forceRefresh?: boolean) => Promise<HardwareProfile>;
  projectStore: typeof projectStore;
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
  skipDemoInit?: boolean;
}

export async function createStageCutServer(
  options: CreateServerOptions = {},
): Promise<ServerContext> {
  const isProd =
    options.isProd ??
    (process.argv.includes('--prod') || process.env.NODE_ENV === 'production');

  const app = express();
  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  const broadcastWs: ServerContext['broadcastWs'] = (partial) => {
    const fullMessage: WsMessage = {
      ...partial,
      timestamp: partial.timestamp ?? new Date().toISOString(),
    };
    const serialized = JSON.stringify(fullMessage);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };

  wss.on('connection', (socket) => {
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
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  app.use(cors());
  app.use(express.json({ limit: '30mb' }));

  // Ensure projects root, settings & demo project are initialized
  await projectStore.ensureProjectsRoot();
  await projectStore.getSettings();
  if (!options.skipDemoInit) {
    await ensureDemoProject();
    await getStoryBlueprint(DEMO_PROJECT_ID, 'ep01').catch(() => undefined);
  }

  // Static mount `/media` -> `projects/` with CORS-clean headers for WebGL canvas & <video>
  app.use(
    '/media',
    express.static(projectStore.PROJECTS_ROOT, {
      setHeaders: (res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  const ctx: ServerContext = {
    app,
    httpServer,
    wss,
    broadcastWs,
    getHardwareProfile: probeHardware,
    projectStore,
  };

  // Mount M4 (SyncHub, Downloads Focus Auto-Ingest, Audio & Local Compute) and
  // M5 (FCPXML / JianYing / FFmpeg Exporters & Script Workshop) before core routes
  // so `/api/settings` finish-hooks and sub-routes attach in deterministic order.
  registerM4Pipeline(ctx);
  registerM5Exporters(ctx);
  registerM6Story(ctx);
  for (const registrar of extensionRegistrars) {
    await registrar(ctx);
  }

  // ==========================================================================
  // Core M1 REST Endpoints
  // ==========================================================================

  app.get('/api/health', async (_req: Request, res: Response) => {
    const hw = getCachedHardwareProfile() ?? (await probeHardware());
    res.json({
      ok: true,
      status: 'ok',
      name: 'stagecut',
      version: '0.1.0',
      hardwareTier: hw.tier,
      preferredEncoder: hw.preferredEncoder,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/hardware', async (req: Request, res: Response) => {
    const force = req.query.refresh === '1' || req.query.refresh === 'true';
    const profile = await probeHardware(force);
    if (force) {
      broadcastWs({ type: 'hardware:updated', message: profile.summaryZh });
    }
    res.json(profile);
  });

  const handleSaveSettings = async (req: Request, res: Response): Promise<void> => {
    const patch = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Partial<LocalComputeSettings>;
    const saved = await projectStore.saveSettings(patch);
    broadcastWs({ type: 'settings:updated' });
    res.json(saved);
  };

  app.get('/api/settings', async (_req: Request, res: Response) => {
    const settings = await projectStore.getSettings();
    res.json(settings);
  });

  app.put('/api/settings', handleSaveSettings);
  app.post('/api/settings', handleSaveSettings);

  app.get('/api/projects', async (_req: Request, res: Response) => {
    const projects = await projectStore.listProjects();
    res.json(projects);
  });

  app.post('/api/projects', async (req: Request, res: Response) => {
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
  });

  app.get('/api/projects/:id', async (req: Request, res: Response) => {
    const projectId = String(req.params.id ?? '');
    const project = await projectStore.getProject(projectId);
    if (!project) {
      res.status(404).json({ error: `Project not found: ${projectId}` });
      return;
    }
    res.json(project);
  });

  const handleUpdateProject = async (req: Request, res: Response): Promise<void> => {
    const projectId = String(req.params.id ?? '');
    const patch = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<
      string,
      unknown
    >;
    const updated = await projectStore.updateProject(projectId, patch);
    if (!updated) {
      res.status(404).json({ error: `Project not found: ${projectId}` });
      return;
    }
    broadcastWs({ type: 'project:updated', projectId: updated.id });
    res.json(updated);
  };

  app.put('/api/projects/:id', handleUpdateProject);
  app.patch('/api/projects/:id', handleUpdateProject);

  app.delete('/api/projects/:id', async (req: Request, res: Response) => {
    const projectId = String(req.params.id ?? '');
    const ok = await projectStore.deleteProject(projectId);
    if (!ok) {
      res.status(404).json({ error: `Project not found: ${projectId}` });
      return;
    }
    broadcastWs({ type: 'project:updated', projectId });
    res.json({ ok: true, deletedId: projectId });
  });

  app.get('/api/projects/:id/bible', async (req: Request, res: Response) => {
    const projectId = String(req.params.id ?? '');
    const project = await projectStore.getProject(projectId);
    if (!project) {
      res.status(404).json({ error: `Project not found: ${projectId}` });
      return;
    }
    const bible = await projectStore.getBible(project.id);
    res.json(bible);
  });

  app.put('/api/projects/:id/bible', async (req: Request, res: Response) => {
    const projectId = String(req.params.id ?? '');
    const project = await projectStore.getProject(projectId);
    if (!project) {
      res.status(404).json({ error: `Project not found: ${projectId}` });
      return;
    }
    const saved = await projectStore.saveBible(project.id, req.body);
    broadcastWs({ type: 'bible:updated', projectId: project.id });
    res.json(saved);
  });

  app.get(
    '/api/projects/:id/episodes/:epId/storyboard',
    async (req: Request, res: Response) => {
      const projectId = String(req.params.id ?? '');
      const epId = String(req.params.epId ?? 'ep01');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const sb = await projectStore.getStoryboard(project.id, epId);
      res.json(sb);
    },
  );

  app.put(
    '/api/projects/:id/episodes/:epId/storyboard',
    async (req: Request, res: Response) => {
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
    },
  );

  app.get(
    '/api/projects/:id/episodes/:epId/scenes/:scId/stage-layout',
    async (req: Request, res: Response) => {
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
    },
  );

  app.put(
    '/api/projects/:id/episodes/:epId/scenes/:scId/stage-layout',
    async (req: Request, res: Response) => {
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
    },
  );

  app.get('/api/projects/:id/queue', async (req: Request, res: Response) => {
    const projectId = String(req.params.id ?? '');
    const project = await projectStore.getProject(projectId);
    if (!project) {
      res.status(404).json({ error: `Project not found: ${projectId}` });
      return;
    }
    const queue = await projectStore.getQueue(project.id);
    res.json(queue);
  });

  app.put('/api/projects/:id/queue', async (req: Request, res: Response) => {
    const projectId = String(req.params.id ?? '');
    const project = await projectStore.getProject(projectId);
    if (!project) {
      res.status(404).json({ error: `Project not found: ${projectId}` });
      return;
    }
    const saved = await projectStore.saveQueue(project.id, req.body);
    broadcastWs({ type: 'queue:updated', projectId: project.id });
    res.json(saved);
  });

  app.post('/api/projects/:id/queue', async (req: Request, res: Response) => {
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
            : `bible/uploads/generated_${Date.now()}.png`,
      }));

    const updated = await projectStore.enqueueTasks(project.id, validInputs);
    broadcastWs({ type: 'queue:updated', projectId: project.id });
    res.status(201).json(updated);
  });

  app.post(
    '/api/projects/:id/upload',
    uploadMiddleware.single('file'),
    async (req: Request, res: Response) => {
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
    },
  );

  app.post('/api/projects/:id/blockout', async (req: Request, res: Response) => {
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
  });

  // Frontend hosting: Vite middleware in dev, dist/client static SPA in --prod
  if (isProd) {
    const clientDist = path.join(projectStore.REPO_ROOT, 'dist', 'client');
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
      root: projectStore.REPO_ROOT,
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  return ctx;
}

export async function startCliServer(): Promise<ServerContext> {
  const port = Number.parseInt(process.env.PORT ?? '3210', 10) || 3210;
  const host = process.env.HOST ?? '127.0.0.1';
  const hw = await probeHardware();
  const ctx = await createStageCutServer();

  await new Promise<void>((resolve) => {
    ctx.httpServer.listen(port, host, () => {
      console.log(`[StageCut] Studio server listening on http://${host}:${port}`);
      console.log(`[StageCut] ${hw.summaryEn}`);
      resolve();
    });
  });

  return ctx;
}

const currentFilePath = fileURLToPath(import.meta.url);
const entryArgPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entryArgPath && path.normalize(currentFilePath) === path.normalize(entryArgPath)) {
  startCliServer().catch((err: unknown) => {
    console.error('[StageCut] Fatal server startup error:', err);
    process.exit(1);
  });
}
