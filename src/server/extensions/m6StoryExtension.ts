import type { Request, Response } from 'express';
import {
  isAspectRatio,
  isCoachTargetRole,
  isStoryIdeationMode,
  isStoryPhaseId,
  type BgmMuteWindow,
  type CoachTargetRole,
  type ExternalConnectorId,
  type StoryBeatItem,
} from '../../shared/types';
import type { ServerContext } from '../index';
import {
  AntigravityDispatchError,
  dispatchToAntigravityConversation,
  evaluateRegisterHostRequest,
  getAntigravityConversationStatus,
  getAntigravityDispatchAvailability,
} from '../services/antigravityDispatchService';
import { buildColorMatchNotebook } from '../services/colabColorMatch';
import {
  attachPassiveConnectorAutoIngest,
  deleteAssetCandidate,
  dispatchFlowImageGeneration,
  dispatchFlowMusicGeneration,
  dispatchFlowVideoGeneration,
  healOrResetCoachActions,
  pullFromConnectorPageAndIngest,
  selectAssetCandidate,
  updateEpisodeBgmSettings,
} from '../services/externalConnectorService';
import {
  attachGeminiBridgeHub,
  getBridgeStatus,
  listConnectorJobs,
  openConnectorTab,
  openFlowWithPrompt,
  openGeminiWebTab,
} from '../services/geminiBridgeHub';
import {
  adoptCoachInitReply,
  advanceToNextCoachStep,
  askCoachInCurrentStep,
  CoachServiceError,
  executeCoachImageAction,
  getCoachSession,
  importManualStepReply,
  initCoachSession,
  refreshCoachStepsFromWorkspace,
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
  brainstormStoryPitches,
  StoryIdeationError,
} from '../services/storyIdeationService';
import {
  getProjectDriveSyncStatus,
  openLocalProjectFolder,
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
  attachPassiveConnectorAutoIngest();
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

  app.get('/api/antigravity/status', (_req: Request, res: Response): void => {
    res.json(getAntigravityDispatchAvailability());
  });

  // Loopback-only, no-Origin: the local MCP server hands over the live Antigravity session.
  // The response never contains the CSRF token.
  app.post('/api/antigravity/register-host', (req: Request, res: Response): void => {
    const result = evaluateRegisterHostRequest({
      remoteAddress: req.socket.remoteAddress,
      origin: req.headers.origin,
      body: req.body,
    });
    res.status(result.status).json(result.body);
  });

  app.post('/api/antigravity/dispatch', async (req: Request, res: Response): Promise<void> => {
    try {
      const body = asRecord(req.body);
      const prompt = asOptionalString(body.prompt) ?? asOptionalString(body.text) ?? '';
      if (!prompt) {
        res.status(400).json({ error: 'Missing required field "prompt"' });
        return;
      }
      const tagsRaw = Array.isArray(body.tags)
        ? body.tags.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : undefined;
      const result = await dispatchToAntigravityConversation({
        prompt,
        title: asOptionalString(body.title),
        model: asOptionalString(body.model),
        projectId: asOptionalString(body.projectId),
        tags: tagsRaw,
      });
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof AntigravityDispatchError) {
        res.status(err.httpStatus).json({ error: err.message, code: err.code });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.get(
    '/api/antigravity/dispatch/:conversationId',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const conversationId = String(req.params.conversationId ?? '');
        const status = await getAntigravityConversationStatus(conversationId);
        res.json(status);
      } catch (err) {
        if (err instanceof AntigravityDispatchError) {
          res.status(err.httpStatus).json({ error: err.message, code: err.code });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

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
      const session =
        (await healOrResetCoachActions(project.id, episodeId)) ??
        (await getCoachSession(project.id, episodeId));
      res.json(session);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/projects/:id/coach/reset-action', async (req: Request, res: Response): Promise<void> => {
    try {
      const projectId = String(req.params.id ?? '');
      const body = asRecord(req.body);
      const session = await healOrResetCoachActions(
        projectId,
        asOptionalString(body.episodeId),
        asOptionalString(body.actionId),
      );
      res.json(session);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/story/ideate', async (req: Request, res: Response): Promise<void> => {
    try {
      const body = asRecord(req.body);
      const mode = isStoryIdeationMode(body.mode) ? body.mode : 'expand_3';
      const seedIdea = asOptionalString(body.seedIdea) ?? asOptionalString(body.premise) ?? '';
      if (mode === 'polish' && !seedIdea) {
        res.status(400).json({ error: '请先写下故事草稿或片段再进行润色提炼' });
        return;
      }
      const excludeTitles = Array.isArray(body.excludeTitles)
        ? body.excludeTitles.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : undefined;
      const result = await brainstormStoryPitches({
        seedIdea,
        mode,
        aspectRatio: isAspectRatio(body.aspectRatio) ? body.aspectRatio : undefined,
        shotCount: asOptionalNumber(body.shotCount),
        filmStockPrompt: asOptionalString(body.filmStockPrompt),
        conversationUrl: asOptionalString(body.conversationUrl),
        newChat: body.newChat === true,
        excludeTitles,
        lang: body.lang === 'en' ? 'en' : 'zh',
        preferGeminiWeb:
          typeof body.preferGeminiWeb === 'boolean' ? body.preferGeminiWeb : undefined,
      });
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof StoryIdeationError) {
        res.status(err.httpStatus).json({ error: err.message, code: err.code });
        return;
      }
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

      const isAsync = body.async === true;
      const session = await initCoachSession(project.id, {
        episodeId: asOptionalString(body.episodeId),
        rawPremise,
        genre: asOptionalString(body.genre),
        filmStockPrompt: asOptionalString(body.filmStockPrompt),
        shotCount: asOptionalNumber(body.shotCount),
        hook: asOptionalString(body.hook),
        twist: asOptionalString(body.twist),
        preferGeminiWeb:
          typeof body.preferGeminiWeb === 'boolean' ? body.preferGeminiWeb : undefined,
        conversationUrl: asOptionalString(body.conversationUrl),
        newChat: body.newChat === true,
        async: isAsync,
      });
      res.status(isAsync && (session.initStatus === 'planning' || typeof session.streamingStepNumber === 'number') ? 202 : 201).json(session);
    } catch (err) {
      if (err instanceof CoachServiceError) {
        res.status(err.httpStatus).json({ error: err.message, code: err.code });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.post(
    '/api/projects/:id/coach/adopt-page-reply',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const session = await adoptCoachInitReply(project.id, {
          episodeId: asOptionalString(body.episodeId),
          conversationUrl: asOptionalString(body.conversationUrl),
          rawMarkdown: asOptionalString(body.rawMarkdown) ?? asOptionalString(body.markdown),
          shotCount: asOptionalNumber(body.shotCount),
          genre: asOptionalString(body.genre),
          filmStockPrompt: asOptionalString(body.filmStockPrompt),
          hook: asOptionalString(body.hook),
          twist: asOptionalString(body.twist),
        });
        res.status(200).json(session);
      } catch (err) {
        if (err instanceof CoachServiceError) {
          res.status(err.httpStatus).json({ error: err.message, code: err.code });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(message) ? 404 : 500).json({ error: message });
      }
    },
  );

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
      const isAsync = body.async === true;
      const session = await askCoachInCurrentStep(project.id, {
        episodeId: asOptionalString(body.episodeId),
        stepNumber: asOptionalNumber(body.stepNumber),
        question,
        async: isAsync,
      });
      res.status(isAsync ? 202 : 200).json(session);
    } catch (err) {
      if (err instanceof CoachServiceError) {
        res.status(err.httpStatus).json({ error: err.message, code: err.code });
        return;
      }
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
          skipGemini: body.skipGemini === true,
          asyncGemini: body.asyncGemini === true,
        });
        res.status(body.asyncGemini === true ? 202 : 200).json(session);
      } catch (err) {
        if (err instanceof CoachServiceError) {
          res.status(err.httpStatus).json({ error: err.message, code: err.code });
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        const code = /not initialized|not found/i.test(message) ? 404 : 500;
        res.status(code).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/coach/refresh',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const session = await refreshCoachStepsFromWorkspace(
          project.id,
          asOptionalString(body.episodeId) ?? project.defaultEpisodeId,
        );
        res.json(session);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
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

  app.post(
    '/api/projects/:id/open-local-folder',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const subDir = asOptionalString(body.subDir);
        const result = await openLocalProjectFolder(projectId, subDir);
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(message) ? 404 : 500).json({ error: message });
      }
    },
  );

  // ==========================================================================
  // Universal Four-Connector Hub (flow.google.com / flowmusic.app / gemini / colab)
  // ==========================================================================

  app.post('/api/connectors/open', async (req: Request, res: Response): Promise<void> => {
    try {
      const body = asRecord(req.body);
      const rawConn = asOptionalString(body.connector) ?? 'flow';
      const connector: ExternalConnectorId =
        rawConn === 'flow' ||
        rawConn === 'flow_music' ||
        rawConn === 'gemini' ||
        rawConn === 'colab'
          ? rawConn
          : 'flow';
      const result = await openConnectorTab(connector, asOptionalString(body.targetUrl));
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: message });
    }
  });

  app.get(
    '/api/projects/:id/connectors/jobs',
    async (req: Request, res: Response): Promise<void> => {
      const projectId = String(req.params.id ?? '');
      res.json({ jobs: listConnectorJobs(projectId) });
    },
  );

  app.post(
    '/api/projects/:id/connectors/flow-image',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const prompt = asOptionalString(body.prompt) ?? '';
        if (!prompt) {
          res.status(400).json({ error: '请输入生图提示词 (prompt)' });
          return;
        }
        const role: CoachTargetRole = isCoachTargetRole(body.targetRole)
          ? body.targetRole
          : 'shot_keyframe_a';
        const isAsync = body.async !== false;
        const result = await dispatchFlowImageGeneration({
          projectId,
          episodeId: asOptionalString(body.episodeId),
          stepNumber: asOptionalNumber(body.stepNumber),
          actionId: asOptionalString(body.actionId),
          targetRole: role,
          targetEntityId: asOptionalString(body.targetEntityId),
          variantId: asOptionalString(body.variantId),
          shotId: asOptionalString(body.shotId),
          targetFileNameHint: asOptionalString(body.targetFileNameHint),
          title: asOptionalString(body.title),
          prompt,
          referencePaths: Array.isArray(body.referencePaths)
            ? body.referencePaths.filter((x): x is string => typeof x === 'string')
            : undefined,
          candidateCount: asOptionalNumber(body.candidateCount),
          async: isAsync,
        });
        res.status(isAsync ? 202 : 200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(message) ? 404 : 500).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/connectors/flow-video',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const shotId = asOptionalString(body.shotId) ?? 'shot_01';
        const isAsync = body.async !== false;
        const result = await dispatchFlowVideoGeneration({
          projectId,
          episodeId: asOptionalString(body.episodeId),
          shotId,
          prompt: asOptionalString(body.prompt),
          async: isAsync,
        });
        res.status(isAsync ? 202 : 200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(message) ? 404 : 500).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/connectors/flow-music',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const prompt = asOptionalString(body.prompt) ?? '';
        if (!prompt) {
          res.status(400).json({ error: '请输入配乐风格与情绪描述 (prompt)' });
          return;
        }
        const isAsync = body.async !== false;
        const result = await dispatchFlowMusicGeneration({
          projectId,
          episodeId: asOptionalString(body.episodeId),
          prompt,
          lyrics: asOptionalString(body.lyrics),
          durationSec: asOptionalNumber(body.durationSec),
          async: isAsync,
        });
        res.status(isAsync ? 202 : 200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(message) ? 404 : 500).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/connectors/pull',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const rawConn = asOptionalString(body.connector) ?? 'flow';
        const connector: ExternalConnectorId =
          rawConn === 'flow' ||
          rawConn === 'flow_music' ||
          rawConn === 'gemini' ||
          rawConn === 'colab'
            ? rawConn
            : 'flow';
        const result = await pullFromConnectorPageAndIngest({
          projectId,
          episodeId: asOptionalString(body.episodeId),
          connector,
          targetRole: isCoachTargetRole(body.targetRole) ? body.targetRole : undefined,
          targetEntityId: asOptionalString(body.targetEntityId),
          variantId: asOptionalString(body.variantId),
          shotId: asOptionalString(body.shotId),
          stepNumber: asOptionalNumber(body.stepNumber),
          actionId: asOptionalString(body.actionId),
        });
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(message) ? 404 : 500).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/candidates/select',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const rawRole = asOptionalString(body.role) ?? 'shot_keyframe_a';
        const role: CoachTargetRole | 'shot_video' | 'episode_bgm' =
          rawRole === 'shot_video' || rawRole === 'episode_bgm'
            ? rawRole
            : isCoachTargetRole(rawRole)
              ? rawRole
              : 'shot_keyframe_a';
        const result = await selectAssetCandidate(projectId, {
          episodeId: asOptionalString(body.episodeId),
          role,
          targetEntityId: asOptionalString(body.targetEntityId),
          variantId: asOptionalString(body.variantId),
          shotId: asOptionalString(body.shotId),
          stepNumber: asOptionalNumber(body.stepNumber),
          actionId: asOptionalString(body.actionId),
          candidatePath: asOptionalString(body.candidatePath),
          candidateId: asOptionalString(body.candidateId),
        });
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(message) ? 404 : 500).json({ error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/candidates/delete',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const roleRaw = asOptionalString(body.role) ?? asOptionalString(body.targetRole);
        const role: CoachTargetRole | 'shot_video' | 'episode_bgm' =
          roleRaw === 'shot_video' || roleRaw === 'episode_bgm'
            ? roleRaw
            : isCoachTargetRole(roleRaw)
              ? roleRaw
              : 'shot_keyframe_a';
        const result = await deleteAssetCandidate(projectId, {
          episodeId: asOptionalString(body.episodeId),
          role,
          targetEntityId: asOptionalString(body.targetEntityId),
          variantId: asOptionalString(body.variantId),
          shotId: asOptionalString(body.shotId),
          stepNumber: asOptionalNumber(body.stepNumber),
          actionId: asOptionalString(body.actionId),
          candidatePath: asOptionalString(body.candidatePath),
          candidateId: asOptionalString(body.candidateId),
        });
        res.json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(message) ? 404 : 500).json({ error: message });
      }
    },
  );

  app.put(
    '/api/projects/:id/episodes/:epId/bgm-settings',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const episodeId = String(req.params.epId ?? 'ep01');
        const body = asRecord(req.body);
        const muteWindows = Array.isArray(body.muteWindows)
          ? body.muteWindows
              .filter(
                (m): m is Record<string, unknown> =>
                  typeof m === 'object' && m !== null && !Array.isArray(m),
              )
              .map(
                (m, idx): BgmMuteWindow => ({
                  id: asOptionalString(m.id) ?? `mute_${idx + 1}`,
                  label: asOptionalString(m.label) ?? `静音卡点 ${idx + 1}`,
                  startSec: typeof m.startSec === 'number' ? m.startSec : 0,
                  endSec: typeof m.endSec === 'number' ? m.endSec : 0,
                }),
              )
              .filter((m) => m.endSec > m.startSec)
          : undefined;
        const updated = await updateEpisodeBgmSettings(projectId, episodeId, {
          activeBgmId:
            body.activeBgmId === null
              ? ''
              : asOptionalString(body.activeBgmId),
          volumeDb: asOptionalNumber(body.volumeDb),
          duckUnderDialogue:
            typeof body.duckUnderDialogue === 'boolean'
              ? body.duckUnderDialogue
              : undefined,
          muteWindows,
        });
        res.json(updated);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(message) ? 404 : 500).json({ error: message });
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
