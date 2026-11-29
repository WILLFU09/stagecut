import type { Request, Response } from 'express';
import { isStoryPhaseId, type StoryBeatItem } from '../../shared/types';
import type { ServerContext } from '../index';
import { buildColorMatchNotebook } from '../services/colabColorMatch';
import {
  attachGeminiBridgeHub,
  getBridgeStatus,
  openFlowWithPrompt,
  openGeminiWebTab,
} from '../services/geminiBridgeHub';
import {
  advanceToNextCoachStep,
  askCoachInCurrentStep,
  executeCoachImageAction,
  getCoachSession,
  importManualStepReply,
  initCoachSession,
  selectCoachStep,
} from '../services/geminiCoachService';
import {
  advanceStoryPhase,
  generateStoryBlueprint,
  getStoryBlueprint,
  importStoryFromMarkdown,
  probeOllamaStatus,
  saveStoryBlueprint,
  syncStoryBeat,
} from '../services/storyDirectorService';
import {
  getProjectDriveSyncStatus,
  openProjectGoogleDriveFolder,
  resolveProjectColabDrivePath,
  syncProjectToGoogleDrive,
} from '../services/googleDriveSyncService';

function asRecord(val: unknown): Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function asOptionalNumber(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

/**
 * Registers M6 Story-Driven Workstation (`StoryBlueprint` 4-stage alignment engine,
 * free local Ollama probe, single-beat live sync, and Gemini Web SOP importer):
 * - `GET  /api/local/ollama/status`
 * - `GET  /api/projects/:id/story-blueprint`
 * - `PUT  /api/projects/:id/story-blueprint`
 * - `POST /api/projects/:id/story-blueprint/generate`
 * - `POST /api/projects/:id/story-blueprint/advance`
 * - `POST /api/projects/:id/story-blueprint/sync-beat`
 * - `POST /api/projects/:id/story-blueprint/import-markdown`
 * - `GET  /api/gemini-bridge/status`
 * - `POST /api/gemini-bridge/open-gemini`
 * - `POST /api/gemini-bridge/open-flow`
 * - `GET  /api/projects/:id/coach`
 * - `POST /api/projects/:id/coach/init`
 * - `POST /api/projects/:id/coach/ask`
 * - `POST /api/projects/:id/coach/next-step`
 * - `POST /api/projects/:id/coach/select-step`
 * - `POST /api/projects/:id/coach/execute-image`
 * - `POST /api/projects/:id/coach/import-step-reply`
 * - `GET  /api/projects/:id/gdrive/status`
 * - `POST /api/projects/:id/gdrive/sync`
 * - `POST /api/projects/:id/gdrive/open-folder`
 */
export function registerM6Story(ctx: ServerContext): void {
  attachGeminiBridgeHub(ctx);
  const { app, broadcastWs, projectStore } = ctx;

  app.get('/api/projects/:id/episodes/:epId/colab-color-match.ipynb', async (req, res, next) => {
    try {
      const project = await projectStore.getProject(String(req.params.id));
      const episodeId = String(req.params.epId);
      if (!project || !project.episodes.some((episode) => episode.id === episodeId)) {
        res.status(404).json({ error: 'Project or episode not found' });
        return;
      }
      const drivePath = await resolveProjectColabDrivePath(project.id);
      res.attachment('StageCut-color-match.ipynb').type('application/x-ipynb+json')
        .send(JSON.stringify(buildColorMatchNotebook(project.id, episodeId, drivePath), null, 2));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/local/ollama/status', async (_req: Request, res: Response): Promise<void> => {
    const status = await probeOllamaStatus();
    res.json({
      available: status.available,
      models: status.models,
      preferredModel: status.preferredModel,
      url: status.url,
    });
  });

  app.get(
    '/api/projects/:id/story-blueprint',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const episodeId =
          typeof req.query.episodeId === 'string' && req.query.episodeId.trim()
            ? req.query.episodeId.trim()
            : project.defaultEpisodeId;
        const blueprint = await getStoryBlueprint(project.id, episodeId);
        res.json(blueprint);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  app.put(
    '/api/projects/:id/story-blueprint',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const episodeId =
          asOptionalString(body.episodeId) ??
          (typeof req.query.episodeId === 'string' ? req.query.episodeId : undefined) ??
          project.defaultEpisodeId;

        const saved = await saveStoryBlueprint(project.id, req.body, episodeId);
        broadcastWs({
          type: 'blueprint:updated',
          projectId: project.id,
          episodeId: saved.episodeId,
        });
        res.json(saved);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/story-blueprint/generate',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const rawPremise =
          asOptionalString(body.rawPremise) ??
          asOptionalString(body.premise) ??
          asOptionalString(body.sourceText) ??
          '';

        if (!rawPremise) {
          res.status(400).json({ error: 'Story premise is required / 请输入故事剧情或一句话灵感' });
          return;
        }

        const dispatchToAgentQueue = body.dispatchToAgentQueue === true;
        const blueprint = await generateStoryBlueprint(project.id, {
          episodeId: asOptionalString(body.episodeId),
          rawPremise,
          genre: asOptionalString(body.genre),
          tone: asOptionalString(body.tone),
          filmStockPrompt: asOptionalString(body.filmStockPrompt),
          targetDurationSec: asOptionalNumber(body.targetDurationSec),
          shotCount: asOptionalNumber(body.shotCount),
          preferOllama: typeof body.preferOllama === 'boolean' ? body.preferOllama : undefined,
          dispatchToAgentQueue,
        });

        broadcastWs({
          type: 'blueprint:updated',
          projectId: project.id,
          episodeId: blueprint.episodeId,
        });
        if (dispatchToAgentQueue) {
          broadcastWs({ type: 'queue:updated', projectId: project.id });
        }
        res.status(201).json(blueprint);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/story-blueprint/advance',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const approvePhase = isStoryPhaseId(body.approvePhase) ? body.approvePhase : 'outline';
        const result = await advanceStoryPhase(project.id, {
          episodeId: asOptionalString(body.episodeId),
          approvePhase,
          blueprint: body.blueprint,
        });

        broadcastWs({
          type: 'blueprint:updated',
          projectId: project.id,
          episodeId: result.blueprint.episodeId,
        });
        if (approvePhase === 'outline') {
          broadcastWs({ type: 'project:updated', projectId: project.id });
        } else if (approvePhase === 'cast_sets') {
          broadcastWs({ type: 'bible:updated', projectId: project.id });
        } else if (approvePhase === 'beats_blocking' || approvePhase === 'shoot_deliver') {
          broadcastWs({ type: 'bible:updated', projectId: project.id });
          broadcastWs({
            type: 'storyboard:updated',
            projectId: project.id,
            episodeId: result.blueprint.episodeId,
          });
          broadcastWs({
            type: 'stage_layout:updated',
            projectId: project.id,
            episodeId: result.blueprint.episodeId,
            sceneId: result.stageLayout.sceneId,
          });
        }

        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/story-blueprint/sync-beat',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const beatId = asOptionalString(body.beatId);
        if (!beatId) {
          res.status(400).json({ error: 'Missing required field "beatId"' });
          return;
        }

        const beatPatch = isRecordOrUndefined(body.beatPatch);
        const result = await syncStoryBeat(project.id, {
          episodeId: asOptionalString(body.episodeId),
          beatId,
          beatPatch,
        });

        broadcastWs({
          type: 'blueprint:updated',
          projectId: project.id,
          episodeId: result.blueprint.episodeId,
        });
        broadcastWs({
          type: 'storyboard:updated',
          projectId: project.id,
          episodeId: result.blueprint.episodeId,
        });

        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = /not found/i.test(message) ? 404 : 500;
        res.status(code).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/story-blueprint/import-markdown',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const rawMarkdownOrJson =
          asOptionalString(body.rawMarkdownOrJson) ??
          asOptionalString(body.markdown) ??
          asOptionalString(body.rawText) ??
          asOptionalString(body.content) ??
          '';

        if (!rawMarkdownOrJson) {
          res.status(400).json({
            error: 'Please paste Gemini Markdown or JSON blueprint / 请粘贴 Gemini 生成的流程内容',
          });
          return;
        }

        const blueprint = await importStoryFromMarkdown(project.id, {
          episodeId: asOptionalString(body.episodeId),
          rawMarkdownOrJson,
          rawPremise: asOptionalString(body.rawPremise),
          genre: asOptionalString(body.genre),
          filmStockPrompt: asOptionalString(body.filmStockPrompt),
        });

        broadcastWs({
          type: 'blueprint:updated',
          projectId: project.id,
          episodeId: blueprint.episodeId,
        });
        res.status(201).json(blueprint);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  // ==========================================================================
  // Web Gemini Real-Time Co-Director Bridge & Step-by-Step Coach Endpoints
  // ==========================================================================

  app.get('/api/gemini-bridge/status', (_req: Request, res: Response): void => {
    res.json(getBridgeStatus());
  });

  app.post('/api/gemini-bridge/open-gemini', async (req: Request, res: Response): Promise<void> => {
    try {
      const body = asRecord(req.body);
      const conversationUrl = asOptionalString(body.conversationUrl);
      const result = await openGeminiWebTab(conversationUrl);
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/gemini-bridge/open-flow', async (req: Request, res: Response): Promise<void> => {
    try {
      const body = asRecord(req.body);
      const projectId = asOptionalString(body.projectId);
      const episodeId = asOptionalString(body.episodeId);
      const shotId = asOptionalString(body.shotId);
      let prompt = asOptionalString(body.prompt) ?? '';

      if (!prompt && projectId && shotId) {
        const sb = await projectStore.getStoryboard(projectId, episodeId ?? 'ep01');
        const shot = sb.shots.find((s) => s.id === shotId);
        prompt = shot?.veoPrompt ?? '';
      }

      if (!prompt) {
        res.status(400).json({ error: 'Missing required field "prompt" for Google Flow' });
        return;
      }

      const result = await openFlowWithPrompt({
        projectId,
        episodeId,
        shotId,
        prompt,
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/projects/:id/coach', async (req: Request, res: Response): Promise<void> => {
    try {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const episodeId =
        typeof req.query.episodeId === 'string' && req.query.episodeId.trim()
          ? req.query.episodeId.trim()
          : project.defaultEpisodeId;
      const session = await getCoachSession(project.id, episodeId);
      res.json(session);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/projects/:id/coach/init', async (req: Request, res: Response): Promise<void> => {
    try {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const body = asRecord(req.body);
      const rawPremise =
        asOptionalString(body.rawPremise) ??
        asOptionalString(body.premise) ??
        asOptionalString(body.sourceText) ??
        '';

      if (!rawPremise) {
        res.status(400).json({ error: 'Story premise is required / 请输入故事剧情或灵感' });
        return;
      }

      const session = await initCoachSession(project.id, {
        episodeId: asOptionalString(body.episodeId),
        rawPremise,
        genre: asOptionalString(body.genre),
        filmStockPrompt: asOptionalString(body.filmStockPrompt),
        shotCount: asOptionalNumber(body.shotCount),
        preferGeminiWeb:
          typeof body.preferGeminiWeb === 'boolean' ? body.preferGeminiWeb : undefined,
      });
      res.status(201).json(session);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/projects/:id/coach/ask', async (req: Request, res: Response): Promise<void> => {
    try {
      const projectId = String(req.params.id ?? '');
      const project = await projectStore.getProject(projectId);
      if (!project) {
        res.status(404).json({ error: `Project not found: ${projectId}` });
        return;
      }
      const body = asRecord(req.body);
      const question = asOptionalString(body.question) ?? asOptionalString(body.message) ?? '';
      if (!question) {
        res.status(400).json({ error: 'Missing required field "question"' });
        return;
      }
      const session = await askCoachInCurrentStep(project.id, {
        episodeId: asOptionalString(body.episodeId),
        stepNumber: asOptionalNumber(body.stepNumber),
        question,
      });
      res.json(session);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const code = /not initialized|not found/i.test(message) ? 404 : 500;
      res.status(code).json({ error: message });
    }
  });

  app.post(
    '/api/projects/:id/coach/next-step',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const session = await advanceToNextCoachStep(project.id, {
          episodeId: asOptionalString(body.episodeId),
          currentStepNumber: asOptionalNumber(body.currentStepNumber),
          userNote: asOptionalString(body.userNote),
        });
        res.json(session);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = /not initialized|not found/i.test(message) ? 404 : 500;
        res.status(code).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/coach/select-step',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const stepNumber = asOptionalNumber(body.stepNumber);
        if (!stepNumber) {
          res.status(400).json({ error: 'Missing required numeric field "stepNumber"' });
          return;
        }
        const session = await selectCoachStep(project.id, {
          episodeId: asOptionalString(body.episodeId),
          stepNumber,
        });
        res.json(session);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = /尚未解锁|locked/i.test(message)
          ? 400
          : /not initialized|not found/i.test(message)
            ? 404
            : 500;
        res.status(code).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/coach/execute-image',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const stepNumber = asOptionalNumber(body.stepNumber);
        const actionId = asOptionalString(body.actionId);
        if (!stepNumber || !actionId) {
          res.status(400).json({ error: 'Missing required fields "stepNumber" and "actionId"' });
          return;
        }
        const referencePaths = Array.isArray(body.referencePaths)
          ? body.referencePaths.filter((x): x is string => typeof x === 'string')
          : undefined;
        const result = await executeCoachImageAction(project.id, {
          episodeId: asOptionalString(body.episodeId),
          stepNumber,
          actionId,
          promptOverride: asOptionalString(body.promptOverride),
          referencePaths,
        });
        res.json({
          ...result,
          mediaUrl: projectStore.encodeMediaUrl(project.id, result.savedRelativePath),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = /not initialized|not found/i.test(message) ? 404 : 500;
        res.status(code).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/coach/import-step-reply',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const rawMarkdown =
          asOptionalString(body.rawMarkdown) ??
          asOptionalString(body.markdown) ??
          asOptionalString(body.content) ??
          '';
        if (!rawMarkdown) {
          res.status(400).json({ error: 'Missing required field "rawMarkdown"' });
          return;
        }
        const session = await importManualStepReply(project.id, {
          episodeId: asOptionalString(body.episodeId),
          stepNumber: asOptionalNumber(body.stepNumber),
          rawMarkdown,
        });
        res.json(session);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = /not initialized|not found/i.test(message) ? 404 : 500;
        res.status(code).json({ error: message });
      }
    },
  );

  // ==========================================================================
  // Google Drive Explicit Incremental Sync & Folder Open Endpoints
  // ==========================================================================

  app.get(
    '/api/projects/:id/gdrive/status',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const status = await getProjectDriveSyncStatus(project.id);
        res.json(status);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/gdrive/sync',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const result = await syncProjectToGoogleDrive(project.id);
        if (result.pulledCount > 0 || result.registeredCount > 0) {
          const episodes = result.registeredEpisodes.length ? result.registeredEpisodes : [project.defaultEpisodeId];
          for (const episodeId of episodes) {
            broadcastWs({
              type: 'media:ingested',
              projectId: project.id,
              episodeId,
              message: `已从 Google 云端硬盘拉回 ${result.pulledCount} 个新素材`,
              payload: {
                pulledCount: result.pulledCount,
                registeredCount: result.registeredCount,
                pushedCount: result.pushedCount,
                targetDir: result.targetDir,
              },
            });
          }
        }
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = /not found/i.test(message)
          ? 404
          : /未检测到 Google 云端硬盘/.test(message)
            ? 400
            : 500;
        res.status(code).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/gdrive/open-folder',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const result = await openProjectGoogleDriveFolder(project.id);
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = /not found/i.test(message)
          ? 404
          : /未检测到 Google 云端硬盘/.test(message)
            ? 400
            : 500;
        res.status(code).json({ error: message });
      }
    },
  );
}

function isRecordOrUndefined(val: unknown): Partial<StoryBeatItem> | undefined {
  if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
    return val as Partial<StoryBeatItem>;
  }
  return undefined;
}
