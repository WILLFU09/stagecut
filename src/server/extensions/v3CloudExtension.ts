import type { Request, Response } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isCoachTargetRole, type CoachTargetRole } from '../../shared/types';
import type { ServerContext } from '../index';
import {
  enqueueColabGpuTask,
  getColabQueue,
  isColabGpuOperator,
} from '../services/colabQueueService';
import {
  recordShotDailiesDecision,
  reviewSlotCandidates,
} from '../services/dailiesReviewService';
import {
  cloneProjectFromGoogleDrive,
  listRemoteGoogleDriveProjects,
  resolveProjectColabDrivePath,
} from '../services/googleDriveSyncService';
import * as store from '../services/projectStore';
import {
  exportEpisodeScheduleCsv,
  getWorkspaceLinks,
  pullScriptFromGoogleDocs,
  pushScriptToGoogleDocs,
  saveWorkspaceLinks,
  syncScheduleToGoogleSheets,
} from '../services/workspaceLinksService';

function asRecord(val: unknown): Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asOptStr(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function statusFromErrorMessage(message: string): number {
  if (/not found|未找到|未在 Google 云端硬盘中找到/i.test(message)) return 404;
  if (/未检测到 Google 云端硬盘|请指定|格式不正确/i.test(message)) return 400;
  return 500;
}

export function registerV3Cloud(ctx: ServerContext): void {
  const { app, broadcastWs } = ctx;

  // ==========================================================================
  // 1. Multimodal AI Dailies Supervisor & Gate 3 Director Decision
  // ==========================================================================

  app.post(
    '/api/projects/:id/dailies/review',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const targetRole: CoachTargetRole = isCoachTargetRole(body.targetRole)
          ? body.targetRole
          : 'shot_keyframe_a';
        const episodeId = asOptStr(body.episodeId);
        const shotId = asOptStr(body.shotId);
        const outcome = await reviewSlotCandidates({
          projectId,
          episodeId,
          targetRole,
          targetEntityId: asOptStr(body.targetEntityId),
          variantId: asOptStr(body.variantId),
          shotId,
        });

        const isBibleRole =
          targetRole === 'character_master' ||
          targetRole === 'character_grid' ||
          targetRole === 'location_master' ||
          targetRole === 'prop_master';
        broadcastWs({
          type: isBibleRole ? 'bible:updated' : 'storyboard:updated',
          projectId,
          episodeId,
          shotId,
        });
        res.json(outcome);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(statusFromErrorMessage(message)).json({ ok: false, error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/episodes/:epId/shots/:shotId/dailies-decision',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const episodeId = String(req.params.epId ?? '');
        const shotId = String(req.params.shotId ?? '');
        const body = asRecord(req.body);
        if (body.decision !== 'pass' && body.decision !== 'retake') {
          res.status(400).json({ ok: false, error: 'decision 必须为 "pass" 或 "retake"' });
          return;
        }
        const storyboard = await recordShotDailiesDecision({
          projectId,
          episodeId,
          shotId,
          decision: body.decision,
          note: asOptStr(body.note),
        });
        broadcastWs({ type: 'storyboard:updated', projectId, episodeId, shotId });
        res.json({ ok: true, storyboard });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(statusFromErrorMessage(message)).json({ ok: false, error: message });
      }
    },
  );

  // ==========================================================================
  // 2. Google Drive Remote Project Discovery & Cross-PC Clone
  // ==========================================================================

  app.get(
    '/api/gdrive/remote-projects',
    async (_req: Request, res: Response): Promise<void> => {
      try {
        const listing = await listRemoteGoogleDriveProjects();
        res.json(listing);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ ok: false, error: message });
      }
    },
  );

  app.post('/api/gdrive/clone', async (req: Request, res: Response): Promise<void> => {
    try {
      const body = asRecord(req.body);
      const remoteId = asOptStr(body.remoteId);
      if (!remoteId) {
        res.status(400).json({ ok: false, error: '缺少 remoteId' });
        return;
      }
      const cloned = await cloneProjectFromGoogleDrive(remoteId);
      broadcastWs({ type: 'project:updated', projectId: cloned.projectId });
      res.status(201).json({ ok: true, projectId: cloned.projectId });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(statusFromErrorMessage(message)).json({ ok: false, error: message });
    }
  });

  // ==========================================================================
  // 3. Google Colab Free-GPU Queue & Worker Notebook Download
  // ==========================================================================

  app.get(
    '/api/projects/:id/colab/queue',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await store.getProject(projectId);
        if (!project) {
          res.status(404).json({ ok: false, error: `Project not found: ${projectId}` });
          return;
        }
        const queue = await getColabQueue(project.id);
        res.json({ ok: true, queue });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ ok: false, error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/colab/queue',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        if (!isColabGpuOperator(body.operator)) {
          res.status(400).json({
            ok: false,
            error:
              'operator 必须为 voice_clone_batch | demucs_stems_batch | video_upscale_interp | color_match_batch',
          });
          return;
        }
        const shotIds = Array.isArray(body.shotIds)
          ? body.shotIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          : undefined;
        const paramsObj: Record<string, string | number | boolean> = {};
        if (typeof body.params === 'object' && body.params !== null && !Array.isArray(body.params)) {
          for (const [k, v] of Object.entries(body.params as Record<string, unknown>)) {
            if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
              paramsObj[k] = v;
            }
          }
        }
        const { queue, task } = await enqueueColabGpuTask(projectId, {
          operator: body.operator,
          episodeId: asOptStr(body.episodeId),
          shotIds,
          params: Object.keys(paramsObj).length > 0 ? paramsObj : undefined,
        });
        res.status(201).json({ ok: true, queue, task });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(statusFromErrorMessage(message)).json({ ok: false, error: message });
      }
    },
  );

  app.get(
    '/api/projects/:id/colab/worker.ipynb',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await store.getProject(projectId);
        if (!project) {
          res.status(404).json({ ok: false, error: `Project not found: ${projectId}` });
          return;
        }
        const nbPath = path.join(
          store.getAppRoot(),
          'tools',
          'colab',
          'StageCut_Colab_GPU_Worker.ipynb',
        );
        const colabDrivePath =
          (await resolveProjectColabDrivePath(project.id)) ??
          `/content/drive/MyDrive/AI影视制片工坊/${store.sanitizeSlug(project.title, project.id)}`;
        const raw = await fs.readFile(nbPath, 'utf8');
        const filled = raw.replace(
          '/content/drive/MyDrive/AI影视制片工坊/示例剧集',
          colabDrivePath.replace(/\\/g, '/'),
        );
        res
          .type('application/x-ipynb+json')
          .attachment(`StageCut_Colab_GPU_Worker_${project.id}.ipynb`)
          .send(filled);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(statusFromErrorMessage(message)).json({ ok: false, error: message });
      }
    },
  );

  // ==========================================================================
  // 4. Google Workspace Links, Docs Screenplay Sync & Sheets Schedule Export
  // ==========================================================================

  app.get(
    '/api/projects/:id/workspace/links',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await store.getProject(projectId);
        if (!project) {
          res.status(404).json({ ok: false, error: `Project not found: ${projectId}` });
          return;
        }
        const links = await getWorkspaceLinks(project.id);
        res.json({ ok: true, links });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ ok: false, error: message });
      }
    },
  );

  app.put(
    '/api/projects/:id/workspace/links',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const project = await store.getProject(projectId);
        if (!project) {
          res.status(404).json({ ok: false, error: `Project not found: ${projectId}` });
          return;
        }
        const body = asRecord(req.body);
        const links = await saveWorkspaceLinks(project.id, {
          scriptDocId: asOptStr(body.scriptDocId),
          scriptDocUrl: asOptStr(body.scriptDocUrl),
          scriptTabId: asOptStr(body.scriptTabId),
          notebookLmUrl: asOptStr(body.notebookLmUrl),
          scheduleSheetId: asOptStr(body.scheduleSheetId),
          scheduleSheetUrl: asOptStr(body.scheduleSheetUrl),
          lastSyncedAt: asOptStr(body.lastSyncedAt),
        });
        res.json({ ok: true, links });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(500).json({ ok: false, error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/workspace/gdocs-pull',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const outcome = await pullScriptFromGoogleDocs({
          projectId,
          episodeId: asOptStr(body.episodeId),
          docUrlOrId: asOptStr(body.docUrlOrId) ?? asOptStr(body.scriptDocUrl) ?? asOptStr(body.scriptDocId),
          tabId: asOptStr(body.tabId) ?? asOptStr(body.scriptTabId),
        });
        res.json(outcome);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(statusFromErrorMessage(message)).json({ ok: false, error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/workspace/gdocs-push',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const outcome = await pushScriptToGoogleDocs({
          projectId,
          episodeId: asOptStr(body.episodeId),
          docUrlOrId: asOptStr(body.docUrlOrId) ?? asOptStr(body.scriptDocUrl) ?? asOptStr(body.scriptDocId),
          tabId: asOptStr(body.tabId) ?? asOptStr(body.scriptTabId),
        });
        res.json(outcome);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(statusFromErrorMessage(message)).json({ ok: false, error: message });
      }
    },
  );

  app.post(
    '/api/projects/:id/workspace/gsheets-sync',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const outcome = await syncScheduleToGoogleSheets({
          projectId,
          episodeId: asOptStr(body.episodeId),
          sheetUrlOrId:
            asOptStr(body.sheetUrlOrId) ??
            asOptStr(body.scheduleSheetUrl) ??
            asOptStr(body.scheduleSheetId),
        });
        res.json(outcome);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(statusFromErrorMessage(message)).json({ ok: false, error: message });
      }
    },
  );

  app.get(
    '/api/projects/:id/episodes/:epId/schedule.csv',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const episodeId = String(req.params.epId ?? '');
        const out = await exportEpisodeScheduleCsv(projectId, episodeId);
        res
          .type('text/csv; charset=utf-8')
          .attachment(out.fileName)
          .send(out.csv);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(statusFromErrorMessage(message)).json({ ok: false, error: message });
      }
    },
  );
}
