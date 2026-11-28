import type { Request, Response } from 'express';
import { isStoryPhaseId, type StoryBeatItem } from '../../shared/types';
import type { ServerContext } from '../index';
import {
  advanceStoryPhase,
  generateStoryBlueprint,
  getStoryBlueprint,
  importStoryFromMarkdown,
  probeOllamaStatus,
  saveStoryBlueprint,
  syncStoryBeat,
} from '../services/storyDirectorService';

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
 */
export function registerM6Story(ctx: ServerContext): void {
  const { app, broadcastWs, projectStore } = ctx;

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
}

function isRecordOrUndefined(val: unknown): Partial<StoryBeatItem> | undefined {
  if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
    return val as Partial<StoryBeatItem>;
  }
  return undefined;
}
