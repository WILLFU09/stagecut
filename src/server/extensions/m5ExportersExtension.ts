import type { Request, Response } from 'express';
import {
  isAspectRatio,
  type EncoderOverride,
} from '../../shared/types';
import {
  listEpisodeExports,
  recordExportHistory,
} from '../exporters/exportHelpers';
import { exportEpisodeFcpxml } from '../exporters/fcpxmlExporter';
import { exportEpisodeRoughCutMp4 } from '../exporters/ffmpegRoughCutExporter';
import { exportEpisodeJianying } from '../exporters/jianyingExporter';
import type { ServerContext } from '../index';
import {
  runScriptWorkshop,
  type ScriptWorkshopResult,
  type WorkshopMode,
} from '../services/scriptWorkshopService';

export {
  exportEpisodeFcpxml,
  exportEpisodeJianying,
  exportEpisodeRoughCutMp4,
  listEpisodeExports,
  runScriptWorkshop,
};
export type { ScriptWorkshopResult, WorkshopMode };

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function parseEncoderOverride(val: unknown): EncoderOverride | undefined {
  if (
    val === 'auto' ||
    val === 'h264_nvenc' ||
    val === 'h264_videotoolbox' ||
    val === 'h264_amf' ||
    val === 'h264_qsv' ||
    val === 'libx264'
  ) {
    return val;
  }
  return undefined;
}

/**
 * Registers Milestone M5 NLE/Video Exporters & Dual-Entry Script Workshop REST endpoints:
 * - `POST /api/projects/:id/episodes/:epId/export/fcpxml`
 * - `POST /api/projects/:id/episodes/:epId/export/jianying`
 * - `POST /api/projects/:id/episodes/:epId/export/roughcut`
 * - `GET  /api/projects/:id/episodes/:epId/exports`
 * - `POST /api/projects/:id/script/workshop` (plus `/api/projects/:id/workshop` alias)
 */
export function registerM5Exporters(ctx: ServerContext): void {
  const { app, broadcastWs, getHardwareProfile, projectStore } = ctx;

  // 1. Export DaVinci Resolve / Premiere Pro Multi-Track FCPXML v1.9 + UTF-8 .srt
  app.post(
    '/api/projects/:id/episodes/:epId/export/fcpxml',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const epId = String(req.params.epId ?? 'ep01');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }

        broadcastWs({
          type: 'export:progress',
          projectId: project.id,
          episodeId: epId,
          progress: 15,
          message: 'Building FCPXML v1.9 timeline & SRT subtitles...',
        });

        const [storyboard, bible] = await Promise.all([
          projectStore.getStoryboard(project.id, epId),
          projectStore.getBible(project.id),
        ]);

        const result = await exportEpisodeFcpxml({ project, storyboard, bible });
        await recordExportHistory(project.id, epId, result);

        broadcastWs({
          type: 'export:completed',
          projectId: project.id,
          episodeId: epId,
          relativePath: result.relativeUrl,
          progress: 100,
          message: 'FCPXML v1.9 export completed',
          payload: { format: result.format, outputPath: result.outputPath },
        });

        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  // 2. Export JianYing Pro 5.9 / CapCut Plain-Text Multi-Track Draft Directory
  app.post(
    '/api/projects/:id/episodes/:epId/export/jianying',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const epId = String(req.params.epId ?? 'ep01');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }

        broadcastWs({
          type: 'export:progress',
          projectId: project.id,
          episodeId: epId,
          progress: 15,
          message: 'Assembling JianYing 5.9 / CapCut plain-text multi-track draft...',
        });

        const [storyboard, bible, settings] = await Promise.all([
          projectStore.getStoryboard(project.id, epId),
          projectStore.getBible(project.id),
          projectStore.getSettings(),
        ]);

        const result = await exportEpisodeJianying({
          project,
          storyboard,
          bible,
          settings,
        });
        await recordExportHistory(project.id, epId, result);

        broadcastWs({
          type: 'export:completed',
          projectId: project.id,
          episodeId: epId,
          relativePath: result.relativeUrl,
          progress: 100,
          message: 'JianYing 5.9 draft export completed',
          payload: { format: result.format, outputPath: result.outputPath },
        });

        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  // 3. Export Hardware-Accelerated Subtitled Rough-Cut MP4 (Windows CJK/colon safe cwd)
  app.post(
    '/api/projects/:id/episodes/:epId/export/roughcut',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const epId = String(req.params.epId ?? 'ep01');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }

        const body = isRecord(req.body) ? req.body : {};
        const encoderOverride = parseEncoderOverride(body.encoderOverride);

        const [storyboard, bible, settings, hardware] = await Promise.all([
          projectStore.getStoryboard(project.id, epId),
          projectStore.getBible(project.id),
          projectStore.getSettings(),
          getHardwareProfile(),
        ]);

        const result = await exportEpisodeRoughCutMp4({
          project,
          storyboard,
          bible,
          hardware,
          settings,
          encoderOverride,
          onProgress: (progress, message) => {
            broadcastWs({
              type: 'export:progress',
              projectId: project.id,
              episodeId: epId,
              progress,
              message,
            });
          },
        });

        await recordExportHistory(project.id, epId, result);

        broadcastWs({
          type: 'export:completed',
          projectId: project.id,
          episodeId: epId,
          relativePath: result.relativeUrl,
          progress: 100,
          message: `Rough-cut MP4 rendered (${result.encoderUsed ?? 'libx264'})`,
          payload: {
            format: result.format,
            outputPath: result.outputPath,
            encoderUsed: result.encoderUsed,
          },
        });

        res.status(200).json(result);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  // 4. List Episode Export History
  app.get(
    '/api/projects/:id/episodes/:epId/exports',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const epId = String(req.params.epId ?? 'ep01');
        const project = await projectStore.getProject(projectId);
        if (!project) {
          res.status(404).json({ error: `Project not found: ${projectId}` });
          return;
        }
        const exportsList = await listEpisodeExports(project.id, epId);
        res.status(200).json(exportsList);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: message });
      }
    },
  );

  // 5. Dual-Entry Script Workshop (`Idea2Drama` & `Novel2Drama`)
  const handleScriptWorkshop = async (req: Request, res: Response): Promise<void> => {
    try {
      const projectId = String(req.params.id ?? '');
      const body = isRecord(req.body) ? req.body : {};

      const mode: WorkshopMode = body.mode === 'novel2drama' ? 'novel2drama' : 'idea2drama';
      const rawSource =
        typeof body.sourceText === 'string'
          ? body.sourceText
          : typeof body.premise === 'string'
            ? body.premise
            : typeof body.novelText === 'string'
              ? body.novelText
              : typeof body.prompt === 'string'
                ? body.prompt
                : '';

      if (!rawSource.trim()) {
        res.status(400).json({
          error:
            mode === 'idea2drama'
              ? 'Premise text is required / 请输入一句话故事灵感'
              : 'Novel chapter text is required / 请粘贴小说章节文本',
        });
        return;
      }

      const episodeTitle =
        typeof body.episodeTitle === 'string'
          ? body.episodeTitle
          : typeof body.title === 'string'
            ? body.title
            : undefined;
      const targetShotCount =
        typeof body.targetShotCount === 'number'
          ? body.targetShotCount
          : typeof body.shotCount === 'number'
            ? body.shotCount
            : undefined;

      const workshopResult = await runScriptWorkshop({
        projectId,
        mode,
        sourceText: rawSource,
        episodeTitle,
        episodeId: typeof body.episodeId === 'string' ? body.episodeId : undefined,
        createNewEpisode:
          typeof body.createNewEpisode === 'boolean' ? body.createNewEpisode : true,
        genre: typeof body.genre === 'string' ? body.genre : undefined,
        targetShotCount,
        aspectRatio: isAspectRatio(body.aspectRatio) ? body.aspectRatio : undefined,
      });

      broadcastWs({ type: 'project:updated', projectId: workshopResult.projectId });
      broadcastWs({ type: 'bible:updated', projectId: workshopResult.projectId });
      broadcastWs({
        type: 'storyboard:updated',
        projectId: workshopResult.projectId,
        episodeId: workshopResult.episodeId,
      });
      broadcastWs({
        type: 'stage_layout:updated',
        projectId: workshopResult.projectId,
        episodeId: workshopResult.episodeId,
        sceneId: 'sc01',
      });
      broadcastWs({ type: 'queue:updated', projectId: workshopResult.projectId });

      res.status(201).json(workshopResult);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const status = message.startsWith('Project not found:') ? 404 : 500;
      res.status(status).json({ error: message });
    }
  };

  app.post('/api/projects/:id/script/workshop', handleScriptWorkshop);
  app.post('/api/projects/:id/workshop', handleScriptWorkshop);
}
