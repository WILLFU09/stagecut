/**
 * StageCut v3 — Flow Track HTTP Contracts (`registerV3Flow`):
 * - `PUT    /api/connectors/active-slot`
 * - `DELETE /api/connectors/active-slot`
 * - `GET    /api/connectors/catch-pool`
 * - `GET    /api/connectors/catch-pool/:id/file`
 * - `POST   /api/connectors/catch-pool/:id/assign`
 * - `DELETE /api/connectors/catch-pool/:id`
 * - `POST   /api/connectors/ingest-binary`
 * - `POST   /api/projects/:id/episodes/:epId/shots/:shotId/relay-prev-last-frame`
 * - `POST   /api/projects/:id/lore-pack/build`
 * - `POST   /api/projects/:id/notebooklm/ask`
 */
import express, { type Request, type Response } from 'express';
import fs from 'node:fs/promises';
import type { ExternalConnectorId } from '../../shared/types';
import type { ServerContext } from '../index';
import {
  clearActiveSlotLease,
  getCatchPoolItem,
  listCatchPool,
  removeCatchPoolItem,
  setActiveSlotLease,
  type ActiveSlotInput,
  type CaptureMediaKind,
} from '../services/activeSlotService';
import {
  assignCatchPoolItemToSlot,
  ingestBinaryFromConnector,
} from '../services/externalConnectorService';
import {
  relayPreviousShotLastFrame,
  type FrameRelayMode,
} from '../services/frameRelayService';
import {
  askNotebookLmForProject,
  buildAndSaveLorePack,
} from '../services/lorePackService';

function asRecord(val: unknown): Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function decodeHeaderSafe(raw: string | undefined): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    return decodeURIComponent(raw.trim());
  } catch {
    return raw.trim();
  }
}

export function registerV3Flow(ctx: ServerContext): void {
  const { app } = ctx;

  // --------------------------------------------------------------------------
  // Active Slot Lease
  // --------------------------------------------------------------------------
  app.put('/api/connectors/active-slot', (req: Request, res: Response): void => {
    try {
      const lease = setActiveSlotLease(req.body);
      res.json({ ok: true, lease });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.delete('/api/connectors/active-slot', (_req: Request, res: Response): void => {
    clearActiveSlotLease();
    res.json({ ok: true });
  });

  // --------------------------------------------------------------------------
  // Unassigned Flow Catch Pool ("Flow 捕手池")
  // --------------------------------------------------------------------------
  app.get('/api/connectors/catch-pool', async (_req: Request, res: Response): Promise<void> => {
    try {
      const rawItems = await listCatchPool();
      const items = rawItems.map((it) => ({
        id: it.id,
        kind: it.kind,
        previewUrl: `/api/connectors/catch-pool/${encodeURIComponent(it.id)}/file`,
        fileName: it.fileName,
        capturedAt: it.capturedAt,
        source: it.source,
        sizeBytes: it.sizeBytes,
      }));
      res.json({ ok: true, items });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ ok: false, error: msg });
    }
  });

  app.get(
    '/api/connectors/catch-pool/:id/file',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const id = String(req.params.id ?? '');
        const found = await getCatchPoolItem(id);
        if (!found) {
          res.status(404).json({ ok: false, error: '捕手池素材不存在或已被清理' });
          return;
        }
        const buf = await fs.readFile(found.absPath).catch(() => null);
        if (!buf) {
          res.status(404).json({ ok: false, error: '捕手池素材文件丢失' });
          return;
        }
        res.setHeader('Content-Type', found.item.mimeType || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(buf);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(500).json({ ok: false, error: msg });
      }
    },
  );

  app.post(
    '/api/connectors/catch-pool/:id/assign',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const id = String(req.params.id ?? '');
        const result = await assignCatchPoolItemToSlot(id, req.body as ActiveSlotInput);
        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = /not found/i.test(msg) ? 404 : 400;
        res.status(code).json({ ok: false, error: msg });
      }
    },
  );

  app.delete(
    '/api/connectors/catch-pool/:id',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const id = String(req.params.id ?? '');
        const removed = await removeCatchPoolItem(id);
        if (!removed) {
          res.status(404).json({ ok: false, error: '捕手池素材不存在' });
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(500).json({ ok: false, error: msg });
      }
    },
  );

  // --------------------------------------------------------------------------
  // Binary Ingest Endpoint (for MV3 SW 4MB-chunked Port reassembly & HTTPS fetch)
  // --------------------------------------------------------------------------
  app.post(
    '/api/connectors/ingest-binary',
    express.raw({ type: () => true, limit: '250mb' }),
    async (req: Request, res: Response): Promise<void> => {
      try {
        const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (bodyBuf.length === 0) {
          res.status(400).json({ ok: false, error: '请求体为空，未接收到二进制媒体数据' });
          return;
        }
        const rawConnector = (req.get('X-StageCut-Connector') ?? 'flow').trim();
        const connector: ExternalConnectorId | 'downloads' =
          rawConnector === 'flow' ||
          rawConnector === 'flow_music' ||
          rawConnector === 'gemini' ||
          rawConnector === 'colab' ||
          rawConnector === 'downloads'
            ? rawConnector
            : 'flow';

        const contentType = (req.get('Content-Type') ?? 'application/octet-stream')
          .split(';')[0]!
          .trim()
          .toLowerCase();
        const rawKind = (req.get('X-StageCut-Kind') ?? '').trim().toLowerCase();
        const kind: CaptureMediaKind =
          rawKind === 'image' || rawKind === 'video' || rawKind === 'audio'
            ? rawKind
            : contentType.startsWith('image/')
              ? 'image'
              : contentType.startsWith('audio/')
                ? 'audio'
                : 'video';

        const durHeader = req.get('X-StageCut-Duration-Sec');
        const parsedDur = durHeader ? Number.parseFloat(durHeader) : Number.NaN;

        const outcome = await ingestBinaryFromConnector({
          buffer: bodyBuf,
          kind,
          mimeType: contentType,
          connector,
          leaseId: asOptionalString(req.get('X-StageCut-Lease-Id')),
          fileName: decodeHeaderSafe(req.get('X-StageCut-FileName')),
          tabUrl: decodeHeaderSafe(req.get('X-StageCut-Tab-Url')),
          durationSec: Number.isFinite(parsedDur) && parsedDur > 0 ? parsedDur : undefined,
        });
        res.json({ ok: true, ...outcome });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(500).json({ ok: false, error: msg });
      }
    },
  );

  // --------------------------------------------------------------------------
  // Previous-Shot Last Frame -> Next Shot Frame A Relay
  // --------------------------------------------------------------------------
  app.post(
    '/api/projects/:id/episodes/:epId/shots/:shotId/relay-prev-last-frame',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const episodeId = String(req.params.epId ?? 'ep01');
        const shotId = String(req.params.shotId ?? '');
        const body = asRecord(req.body);
        const mode: FrameRelayMode =
          body.mode === 'physical_end' ? 'physical_end' : 'cut_point';
        const result = await relayPreviousShotLastFrame({
          projectId,
          episodeId,
          shotId,
          mode,
          sourceShotId: asOptionalString(body.sourceShotId),
        });
        res.json({
          ok: true,
          candidate: result.candidate,
          storyboard: result.storyboard,
          sourceShotId: result.sourceShotId,
          extractAtSec: result.extractAtSec,
          mode: result.mode,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = /not found/i.test(msg)
          ? 404
          : /首镜|尚未生成|不存在或为空/i.test(msg)
            ? 400
            : 500;
        res.status(code).json({ ok: false, error: msg });
      }
    },
  );

  // --------------------------------------------------------------------------
  // NotebookLM Lore Pack & Grounded Q&A
  // --------------------------------------------------------------------------
  app.post(
    '/api/projects/:id/lore-pack/build',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const result = await buildAndSaveLorePack(projectId, asOptionalString(body.episodeId));
        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(msg) ? 404 : 500).json({ ok: false, error: msg });
      }
    },
  );

  app.post(
    '/api/projects/:id/notebooklm/ask',
    async (req: Request, res: Response): Promise<void> => {
      try {
        const projectId = String(req.params.id ?? '');
        const body = asRecord(req.body);
        const question = asOptionalString(body.question) ?? '';
        if (!question) {
          res.status(400).json({ ok: false, error: 'Missing required field "question"' });
          return;
        }
        const result = await askNotebookLmForProject({
          projectId,
          question,
          notebookUrl: asOptionalString(body.notebookUrl),
        });
        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(/not found/i.test(msg) ? 404 : 500).json({ ok: false, error: msg });
      }
    },
  );
}
