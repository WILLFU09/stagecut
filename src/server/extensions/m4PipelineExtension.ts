import type { NextFunction, Request, Response } from 'express';
import type { VoiceCloneEngine } from '../../shared/types';
import type { ServerContext } from '../index';
import {
  splitShotAudioStems,
  synthesizeDialogueTts,
  type StemSplitRequestMode,
} from '../services/audioService';
import { startDownloadsIngest } from '../services/downloadsIngest';
import {
  generateViaComfyUi,
  synthesizeViaVoiceClone,
  testComfyUiConnection,
  testVoiceCloneConnection,
} from '../services/localComputeService';
import { startSyncHub } from '../services/syncHub';

function asRecord(val: unknown): Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

export function registerM4Pipeline(ctx: ServerContext): void {
  const syncHub = startSyncHub(ctx);
  const downloadsIngest = startDownloadsIngest(ctx);
  ctx.reconcileSyncHub = syncHub.reconcileRoot;
  ctx.withPausedSyncHub = syncHub.withPausedWatcher;

  ctx.httpServer.once('close', () => {
    void syncHub.close();
    void downloadsIngest.close();
  });

  ctx.registerCleanup?.(async () => {
    await Promise.allSettled([syncHub.close(), downloadsIngest.close()]);
  });

  // Retarget downloads watcher and SyncHub root immediately whenever `/api/settings` is updated
  ctx.app.use('/api/settings', (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'PUT' || req.method === 'POST') {
      res.once('finish', () => {
        void downloadsIngest.reconcileWithSettings();
        void syncHub.reconcileRoot();
      });
    }
    next();
  });

  // ==========================================================================
  // Downloads Focus Auto-Ingest Endpoints
  // ==========================================================================

  ctx.app.get('/api/ingest/focus', async (_req: Request, res: Response) => {
    try {
      await downloadsIngest.reconcileWithSettings();
      const status = await downloadsIngest.getStatus();
      res.json(status);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ ok: false, error: msg });
    }
  });

  ctx.app.post('/api/ingest/focus', async (req: Request, res: Response) => {
    try {
      const body = asRecord(req.body);
      const projectId = asOptionalString(body.projectId);
      if (!projectId) {
        res.status(400).json({ ok: false, error: 'Missing required field "projectId"' });
        return;
      }
      const status = await downloadsIngest.setFocus({
        projectId,
        episodeId: asOptionalString(body.episodeId),
        shotId: asOptionalString(body.shotId),
      });
      res.json(status);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const statusCode = /not found/i.test(msg) ? 404 : 400;
      res.status(statusCode).json({ ok: false, error: msg });
    }
  });

  ctx.app.delete('/api/ingest/focus', async (_req: Request, res: Response) => {
    try {
      const status = await downloadsIngest.clearFocus();
      res.json(status);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ ok: false, error: msg });
    }
  });

  ctx.app.post('/api/projects/:id/ingest/scan', async (req: Request, res: Response) => {
    try {
      const projectId = String(req.params.id ?? '');
      const body = asRecord(req.body);
      const ingested = await downloadsIngest.scanNow({
        projectId,
        episodeId: asOptionalString(body.episodeId ?? body.targetEpisodeId),
        shotId: asOptionalString(body.shotId ?? body.targetShotId),
        lookbackMs:
          typeof body.lookbackMs === 'number' && Number.isFinite(body.lookbackMs)
            ? body.lookbackMs
            : undefined,
      });
      const status = await downloadsIngest.getStatus();
      res.json({
        ok: true,
        ingestedCount: ingested.length,
        ingested,
        focus: status.focus,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ ok: false, error: msg });
    }
  });

  // ==========================================================================
  // Multi-Track Audio Pipeline: Edge-TTS & Demucs / Fast FFmpeg Stem Split
  // ==========================================================================

  ctx.app.post(
    '/api/projects/:id/episodes/:epId/shots/:shotId/tts',
    async (req: Request, res: Response) => {
      try {
        const projectId = String(req.params.id ?? '');
        const episodeId = String(req.params.epId ?? 'ep01');
        const shotId = String(req.params.shotId ?? '');
        const body = asRecord(req.body);

        const settings = await ctx.projectStore.getSettings();
        const bible = await ctx.projectStore.getBible(projectId);
        const sb = await ctx.projectStore.getStoryboard(projectId, episodeId);
        const shot = sb.shots.find((s) => s.id === shotId);
        const speaker = shot?.speakerCharacterId
          ? bible.characters.find((c) => c.id === shot.speakerCharacterId)
          : undefined;

        const useVoiceClone =
          body.preferVoiceClone === true ||
          (body.preferVoiceClone !== false &&
            settings.voiceCloneEnabled &&
            Boolean(speaker?.voiceCloneRefAudio));

        if (useVoiceClone) {
          const cloned = await synthesizeViaVoiceClone({
            projectId,
            episodeId,
            shotId,
            text: asOptionalString(body.text),
            fallbackToEdgeTts: true,
            getHardwareProfile: ctx.getHardwareProfile,
            broadcastWs: ctx.broadcastWs,
          });
          res.json(cloned);
          return;
        }

        const result = await synthesizeDialogueTts({
          projectId,
          episodeId,
          shotId,
          text: asOptionalString(body.text),
          voice: asOptionalString(body.voice),
          rate: asOptionalString(body.rate),
          getHardwareProfile: ctx.getHardwareProfile,
          broadcastWs: ctx.broadcastWs,
        });
        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const statusCode = /not found/i.test(msg) ? 404 : 500;
        res.status(statusCode).json({ ok: false, error: msg });
      }
    },
  );

  const handleStemSplit = async (req: Request, res: Response): Promise<void> => {
    try {
      const projectId = String(req.params.id ?? '');
      const episodeId = String(req.params.epId ?? 'ep01');
      const shotId = String(req.params.shotId ?? '');
      const body = asRecord(req.body);

      const rawMode = asOptionalString(body.mode);
      let mode: StemSplitRequestMode = 'auto';
      if (rawMode === 'demucs_htdemucs' || rawMode === 'demucs') {
        mode = 'demucs_htdemucs';
      } else if (rawMode === 'ffmpeg_fast' || rawMode === 'fast') {
        mode = 'ffmpeg_fast';
      }

      const result = await splitShotAudioStems({
        projectId,
        episodeId,
        shotId,
        mode,
        inputRelativePath: asOptionalString(body.inputRelativePath),
        getHardwareProfile: ctx.getHardwareProfile,
        broadcastWs: ctx.broadcastWs,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const statusCode = /not found/i.test(msg) ? 404 : 500;
      res.status(statusCode).json({ ok: false, error: msg });
    }
  };

  ctx.app.post('/api/projects/:id/episodes/:epId/shots/:shotId/stems', handleStemSplit);
  ctx.app.post('/api/projects/:id/episodes/:epId/shots/:shotId/split-stems', handleStemSplit);

  // ==========================================================================
  // Tier 2 Pluggable Local Compute Endpoints (ComfyUI & Voice Clone)
  // ==========================================================================

  ctx.app.post('/api/local/comfyui/test', async (req: Request, res: Response) => {
    const body = asRecord(req.body);
    const settings = await ctx.projectStore.getSettings();
    const url = asOptionalString(body.url) ?? settings.comfyuiUrl;
    const result = await testComfyUiConnection(url);
    res.json(result);
  });

  ctx.app.post('/api/local/comfyui/keyframe', async (req: Request, res: Response) => {
    try {
      const body = asRecord(req.body);
      const projectId = asOptionalString(body.projectId);
      const episodeId = asOptionalString(body.episodeId) ?? 'ep01';
      const shotId = asOptionalString(body.shotId);

      if (!projectId || !shotId) {
        res.status(400).json({
          ok: false,
          error: 'Both "projectId" and "shotId" are required',
        });
        return;
      }

      const result = await generateViaComfyUi({
        projectId,
        episodeId,
        shotId,
        slot: body.slot === 'B' ? 'B' : 'A',
        prompt: asOptionalString(body.prompt),
        negativePrompt: asOptionalString(body.negativePrompt),
        comfyuiUrl: asOptionalString(body.comfyuiUrl),
        checkpointName: asOptionalString(body.checkpointName),
        seed: typeof body.seed === 'number' ? body.seed : undefined,
        steps: typeof body.steps === 'number' ? body.steps : undefined,
        broadcastWs: ctx.broadcastWs,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const statusCode = /not found/i.test(msg) ? 404 : 502;
      res.status(statusCode).json({ ok: false, error: msg });
    }
  });

  ctx.app.post('/api/local/voice-clone/test', async (req: Request, res: Response) => {
    const body = asRecord(req.body);
    const settings = await ctx.projectStore.getSettings();
    const engine: VoiceCloneEngine =
      body.engine === 'gpt-sovits'
        ? 'gpt-sovits'
        : body.engine === 'cosyvoice'
          ? 'cosyvoice'
          : settings.voiceCloneEngine;
    const url = asOptionalString(body.url) ?? settings.voiceCloneUrl;
    const result = await testVoiceCloneConnection(url, engine);
    res.json(result);
  });

  ctx.app.post('/api/local/voice-clone/synthesize', async (req: Request, res: Response) => {
    try {
      const body = asRecord(req.body);
      const projectId = asOptionalString(body.projectId);
      const episodeId = asOptionalString(body.episodeId) ?? 'ep01';
      const shotId = asOptionalString(body.shotId);

      if (!projectId || !shotId) {
        res.status(400).json({
          ok: false,
          error: 'Both "projectId" and "shotId" are required',
        });
        return;
      }

      const engine: VoiceCloneEngine | undefined =
        body.engine === 'gpt-sovits'
          ? 'gpt-sovits'
          : body.engine === 'cosyvoice'
            ? 'cosyvoice'
            : undefined;

      const result = await synthesizeViaVoiceClone({
        projectId,
        episodeId,
        shotId,
        text: asOptionalString(body.text),
        engine,
        voiceCloneUrl: asOptionalString(body.voiceCloneUrl),
        refAudioPath: asOptionalString(body.refAudioPath),
        promptText: asOptionalString(body.promptText),
        fallbackToEdgeTts: body.fallbackToEdgeTts !== false,
        getHardwareProfile: ctx.getHardwareProfile,
        broadcastWs: ctx.broadcastWs,
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const statusCode = /not found/i.test(msg) ? 404 : 502;
      res.status(statusCode).json({ ok: false, error: msg });
    }
  });
}
