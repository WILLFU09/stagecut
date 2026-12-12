import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ASPECT_SPECS, STUDIO_DIRS } from '../../shared/presets';
import {
  normalizeColabQueue,
  SCHEMA_VERSION,
  type ColabGpuOperator,
  type ColabQueueFile,
  type ColabQueueTask,
} from '../../shared/types';
import * as store from './projectStore';

const COLAB_QUEUE_FILE = 'colab_queue.json';

const VALID_OPERATORS: readonly ColabGpuOperator[] = [
  'voice_clone_batch',
  'demucs_stems_batch',
  'video_upscale_interp',
  'color_match_batch',
];

export function isColabGpuOperator(val: unknown): val is ColabGpuOperator {
  return typeof val === 'string' && (VALID_OPERATORS as readonly string[]).includes(val);
}

export function getColabQueueJsonPath(projectId: string): string {
  return path.join(store.getSystemDir(projectId), COLAB_QUEUE_FILE);
}

export async function getColabQueue(projectId: string): Promise<ColabQueueFile> {
  const safeId = store.sanitizeSlug(projectId);
  let raw: unknown = null;
  try {
    raw = JSON.parse(await fs.readFile(getColabQueueJsonPath(safeId), 'utf8'));
  } catch {
    raw = null;
  }
  return normalizeColabQueue(raw, safeId);
}

const queueWrites = new Map<string, Promise<unknown>>();
function withQueueWrite<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const key = getColabQueueJsonPath(store.sanitizeSlug(projectId));
  const previous = queueWrites.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  queueWrites.set(key, next);
  const release = (): void => {
    if (queueWrites.get(key) === next) queueWrites.delete(key);
  };
  void next.then(release, release);
  return next;
}

export interface EnqueueColabTaskInput {
  operator: ColabGpuOperator;
  episodeId?: string;
  shotIds?: string[];
  params?: Record<string, string | number | boolean>;
}

const OPERATOR_OUTPUT_DIR: Record<ColabGpuOperator, string> = {
  voice_clone_batch: `${STUDIO_DIRS.audio}/colab`,
  demucs_stems_batch: `${STUDIO_DIRS.audio}/colab`,
  video_upscale_interp: `${STUDIO_DIRS.videos}/colab`,
  color_match_batch: `${STUDIO_DIRS.keyframes}/colab`,
};

/**
 * Resolves the concrete input asset paths from `bible.json` / `storyboard.json` for a requested
 * Colab GPU batch and appends a task to `99_系统工程档案/colab_queue.json`.
 */
export async function enqueueColabGpuTask(
  projectId: string,
  input: EnqueueColabTaskInput,
): Promise<{ queue: ColabQueueFile; task: ColabQueueTask }> {
  const project = await store.getProject(projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);
  const episodeId = input.episodeId?.trim() || project.defaultEpisodeId;
  const [bible, board] = await Promise.all([
    store.getBible(project.id),
    store.getStoryboard(project.id, episodeId),
  ]);

  const wantedIds =
    Array.isArray(input.shotIds) && input.shotIds.length > 0
      ? new Set(input.shotIds.map((s) => s.trim()).filter(Boolean))
      : null;
  const targetShots = board.shots.filter((sh) => !wantedIds || wantedIds.has(sh.id));

  const inputs = new Set<string>();
  const resolvedShotIds: string[] = [];

  for (const shot of targetShots) {
    if (input.operator === 'voice_clone_batch') {
      if (!shot.dialogue.trim()) continue;
      resolvedShotIds.push(shot.id);
      const speaker = bible.characters.find((c) => c.id === shot.speakerCharacterId) ?? bible.characters[0];
      if (speaker?.voiceCloneRefAudio) inputs.add(speaker.voiceCloneRefAudio);
    } else if (input.operator === 'demucs_stems_batch' || input.operator === 'video_upscale_interp') {
      const activeVid =
        shot.videoCandidates.find((v) => v.id === shot.activeVideoId) ?? shot.videoCandidates[0];
      if (!activeVid?.path) continue;
      resolvedShotIds.push(shot.id);
      inputs.add(activeVid.path);
    } else {
      const activeKf =
        shot.keyframeACandidates.find((k) => k.id === shot.activeKeyframeAId) ??
        shot.keyframeACandidates[0];
      if (!activeKf?.path) continue;
      resolvedShotIds.push(shot.id);
      inputs.add(activeKf.path);
    }
  }

  // Even-pixel ×2 4K dimensions strictly divisible by 4 (9:16 -> 2160×3840, 16:9 -> 3840×2160, 2.39:1 -> 3840×1608).
  const spec = ASPECT_SPECS[project.aspectRatio];
  const defaultParams: Record<string, string | number | boolean> =
    input.operator === 'video_upscale_interp'
      ? {
          targetWidth: spec.width * 2,
          targetHeight: spec.height * 2,
          targetFps: 60,
          aspectRatio: project.aspectRatio,
        }
      : input.operator === 'voice_clone_batch'
        ? { engine: 'cosyvoice' }
        : input.operator === 'demucs_stems_batch'
          ? { model: 'htdemucs', twoStems: 'vocals' }
          : { frame: 'A' };

  const nowIso = new Date().toISOString();
  const task: ColabQueueTask = {
    id: `colab_${Date.now()}_${randomUUID().slice(0, 6)}`,
    operator: input.operator,
    status: 'pending',
    projectId: project.id,
    episodeId,
    shotIds: resolvedShotIds.length > 0 ? resolvedShotIds : targetShots.map((s) => s.id),
    inputRelativePaths: [...inputs].map((p) => p.replace(/\\/g, '/')),
    outputRelativeDir: OPERATOR_OUTPUT_DIR[input.operator],
    params: { ...defaultParams, ...(input.params ?? {}) },
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const queue = await withQueueWrite(project.id, async () => {
    const current = await getColabQueue(project.id);
    const updated: ColabQueueFile = {
      schemaVersion: SCHEMA_VERSION,
      projectId: project.id,
      updatedAt: nowIso,
      tasks: [...current.tasks, task],
    };
    await store.writeJsonAtomic(getColabQueueJsonPath(project.id), updated);
    return updated;
  });

  return { queue, task };
}
