import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { STUDIO_DIRS } from '../../shared/presets';
import type { ProjectMeta, ShotItem, Storyboard } from '../../shared/types';
import { probeMediaInfo } from './audioService';
import * as store from './projectStore';

const receiptSuffix = '.stagecut.json';
const digestPattern = /^[a-f0-9]{64}$/;
type Role = 'keyframe_a' | 'keyframe_b' | 'video';

interface Receipt {
  schemaVersion: 1;
  producer: 'colab';
  projectId: string;
  episodeId: string;
  shotId: string;
  role: Role;
  sourcePath: string;
  sourceSha256: string;
  outputPath: string;
  sha256: string;
}

export function isColabDelivery(rel: string): boolean {
  return rel.startsWith(STUDIO_DIRS.keyframes + '/colab/') || rel.startsWith(STUDIO_DIRS.videos + '/colab/');
}

export function isColabReceipt(rel: string): boolean {
  return isColabDelivery(rel) && rel.endsWith(receiptSuffix);
}

function isSafeRelativePath(value: unknown): value is string {
  return typeof value === 'string' && value.split('/').every(part =>
    part.length > 0 && part !== '.' && part !== '..' && !/[<>:"\\|?*\x00-\x1f]/.test(part) &&
    !/[ .]$/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

// Reject symlinks/junctions anywhere below the configured project, including parent directories.
async function projectPath(root: string, rel: string): Promise<string> {
  if (!isSafeRelativePath(rel)) throw new Error('回执文件路径无效');
  let file = root;
  for (const segment of rel.split('/')) {
    file = path.join(file, segment);
    const stat = await fs.lstat(file).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    if (stat?.isSymbolicLink()) throw new Error('回执路径包含符号链接');
  }
  return file;
}

function parseReceipt(raw: string, project: ProjectMeta, relativeReceipt: string): Receipt {
  const r: unknown = JSON.parse(raw);
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('无效的 Colab 回执');
  const fields = r as Record<string, unknown>;
  const { projectId, episodeId, shotId, role, sourcePath, outputPath, sourceSha256, sha256 } = fields;
  if (fields.schemaVersion !== 1 || fields.producer !== 'colab' || projectId !== project.id ||
      typeof episodeId !== 'string' || !project.episodes.some(ep => ep.id === episodeId) ||
      typeof shotId !== 'string' || !shotId || (role !== 'keyframe_a' && role !== 'keyframe_b' && role !== 'video')) {
    throw new Error('回执的项目、分集、镜号或用途无效');
  }
  const directory = role === 'video' ? STUDIO_DIRS.videos : STUDIO_DIRS.keyframes;
  const ext = role === 'video' ? /\.(mp4|webm|mov)$/i : /\.(png|jpe?g|webp)$/i;
  if (!isSafeRelativePath(sourcePath) || !isSafeRelativePath(outputPath) || sourcePath.toLowerCase() === outputPath.toLowerCase() ||
      !outputPath.startsWith(directory + '/colab/') || outputPath + receiptSuffix !== relativeReceipt || !ext.test(outputPath) ||
      typeof sourceSha256 !== 'string' || !digestPattern.test(sourceSha256) || typeof sha256 !== 'string' || !digestPattern.test(sha256)) {
    throw new Error('回执的原文件、产物路径或 SHA-256 无效');
  }
  return { schemaVersion: 1, producer: 'colab', projectId, episodeId, shotId, role, sourcePath, sourceSha256, outputPath, sha256 };
}

function expectedShot(board: Storyboard, receipt: Receipt): ShotItem {
  const shot = board.shots.find(item => item.id === receipt.shotId);
  if (!shot) throw new Error('目标镜头不存在');
  const sources = receipt.role === 'video' ? shot.videoCandidates.map(c => c.path)
    : receipt.role === 'keyframe_a' ? [shot.blockoutAPath, ...shot.keyframeACandidates.map(c => c.path)]
    : [shot.blockoutBPath, ...shot.keyframeBCandidates.map(c => c.path)];
  if (!sources.includes(receipt.sourcePath)) throw new Error('原素材不属于指定镜头的这个位置');
  return shot;
}

async function fileHash(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function receiveMedia(remote: string, local: string, sha256: string): Promise<boolean> {
  const current = await fs.stat(local).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  if (current) {
    if (!current.isFile() || await fileHash(local) !== sha256) throw new Error('同名本地文件内容不同，已保留原件');
    return false;
  }
  await fs.mkdir(path.dirname(local), { recursive: true });
  const temporary = local + '.tmp.' + randomUUID();
  try {
    await fs.copyFile(remote, temporary, constants.COPYFILE_EXCL);
    if (await fileHash(temporary) !== sha256) throw new Error('产物尚未完整同步或校验值不匹配');
    await fs.copyFile(temporary, local, constants.COPYFILE_EXCL);
    return true;
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

export async function registerColabReceipt(project: ProjectMeta, remoteDir: string, rel: string) {
  const receiptFile = await projectPath(remoteDir, rel);
  const receiptStat = await fs.stat(receiptFile);
  if (!receiptStat.isFile() || receiptStat.size > 32 * 1024) throw new Error('无效的回执文件大小');
  const raw = await fs.readFile(receiptFile, 'utf8');
  const receipt = parseReceipt(raw, project, rel);
  const localDir = store.getProjectDir(project.id);
  const board = await store.getStoryboard(project.id, receipt.episodeId);
  const shot = board.shots.find(item => item.id === receipt.shotId);
  if (!shot) throw new Error('目标镜头不存在');
  const id = 'colab_' + receipt.sha256;
  const candidates = receipt.role === 'video' ? shot.videoCandidates :
    receipt.role === 'keyframe_a' ? shot.keyframeACandidates : shot.keyframeBCandidates;
  const local = await projectPath(localDir, receipt.outputPath);
  const localReceipt = await projectPath(localDir, rel);
  const previous = await fs.readFile(localReceipt, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  if (previous !== null && previous !== raw) throw new Error('同名回执内容冲突，已保留本地版本');
  // Retry a completed delivery without reopening a cloud video or requiring an old source version.
  if (previous === raw && candidates.some(c => c.id === id && c.path === receipt.outputPath) &&
      await fs.stat(local).then(s => s.isFile(), () => false)) {
    return { copied: false, registered: false, episodeId: receipt.episodeId };
  }
  expectedShot(board, receipt);
  const source = await projectPath(localDir, receipt.sourcePath);
  if (await fileHash(source) !== receipt.sourceSha256) throw new Error('原素材已变更，无法匹配此回执');
  const remote = await projectPath(remoteDir, receipt.outputPath);
  const candidateFields = {
    id, path: receipt.outputPath, source: 'colab' as const,
    createdAt: receiptStat.mtime.toISOString(), notes: 'Colab · ' + receipt.sourcePath,
  };
  const probe = await probeMediaInfo(remote);
  if (!probe.hasVideo || !probe.width || !probe.height || (receipt.role === 'video' && !probe.durationSec)) {
    throw new Error('无法解码校色产物，请检查媒体文件');
  }
  const copied = await receiveMedia(remote, local, receipt.sha256);
  const candidate = { ...candidateFields, width: probe.width, height: probe.height };
  const registered = await store.updateStoryboard(project.id, receipt.episodeId, latest => {
    const shot = expectedShot(latest, receipt);
    if (receipt.role === 'video') {
      if (shot.videoCandidates.some(c => c.id === id || c.path === receipt.outputPath)) return false;
      shot.videoCandidates.push({ ...candidate, durationSec: probe.durationSec, hasEmbeddedAudio: probe.hasAudio });
      shot.activeVideoId ??= id;
      if (shot.status !== 'approved') shot.status = 'video_ready';
    } else {
      const isA = receipt.role === 'keyframe_a';
      const candidates = isA ? shot.keyframeACandidates : shot.keyframeBCandidates;
      if (candidates.some(c => c.id === id || c.path === receipt.outputPath)) return false;
      candidates.push(candidate);
      if (isA) shot.activeKeyframeAId ??= id;
      else shot.activeKeyframeBId ??= id;
      if (!shot.status || shot.status === 'planned' || shot.status === 'blockout_ready') shot.status = 'keyframe_ready';
    }
    return true;
  });
  if (path.resolve(localReceipt) !== path.resolve(receiptFile)) {
    await fs.writeFile(localReceipt, raw, { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') throw err;
    });
  }
  return { copied, registered, episodeId: receipt.episodeId };
}
