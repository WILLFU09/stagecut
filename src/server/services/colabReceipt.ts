import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { STUDIO_DIRS } from '../../shared/presets';
import type { MediaCandidate, ProjectMeta, SeriesBible, ShotItem, Storyboard } from '../../shared/types';
import { probeMediaInfo } from './audioService';
import * as store from './projectStore';

const receiptSuffix = '.stagecut.json';
const digestPattern = /^[a-f0-9]{64}$/;

export const COLAB_DELIVERY_DIRS = [
  STUDIO_DIRS.masters,
  STUDIO_DIRS.keyframes,
  STUDIO_DIRS.videos,
  STUDIO_DIRS.audio,
  STUDIO_DIRS.exports,
] as const;

export type ColabReceiptRole =
  | 'bible_master'
  | 'bible_grid'
  | 'bible_location'
  | 'bible_prop'
  | 'keyframe_a'
  | 'keyframe_b'
  | 'video'
  | 'dialogue_tts'
  | 'stem_vocals'
  | 'stem_ambience'
  | 'master_export';

interface RoleRule {
  dir: string;
  ext: RegExp;
  scope: 'bible' | 'shot' | 'export';
}

const ROLE_RULES: Record<ColabReceiptRole, RoleRule> = {
  bible_master: { dir: STUDIO_DIRS.masters, ext: /\.(png|jpe?g|webp)$/i, scope: 'bible' },
  bible_grid: { dir: STUDIO_DIRS.masters, ext: /\.(png|jpe?g|webp)$/i, scope: 'bible' },
  bible_location: { dir: STUDIO_DIRS.masters, ext: /\.(png|jpe?g|webp)$/i, scope: 'bible' },
  bible_prop: { dir: STUDIO_DIRS.masters, ext: /\.(png|jpe?g|webp)$/i, scope: 'bible' },
  keyframe_a: { dir: STUDIO_DIRS.keyframes, ext: /\.(png|jpe?g|webp)$/i, scope: 'shot' },
  keyframe_b: { dir: STUDIO_DIRS.keyframes, ext: /\.(png|jpe?g|webp)$/i, scope: 'shot' },
  video: { dir: STUDIO_DIRS.videos, ext: /\.(mp4|webm|mov)$/i, scope: 'shot' },
  dialogue_tts: { dir: STUDIO_DIRS.audio, ext: /\.(wav|mp3|m4a|flac|ogg)$/i, scope: 'shot' },
  stem_vocals: { dir: STUDIO_DIRS.audio, ext: /\.(wav|mp3|m4a|flac|ogg)$/i, scope: 'shot' },
  stem_ambience: { dir: STUDIO_DIRS.audio, ext: /\.(wav|mp3|m4a|flac|ogg)$/i, scope: 'shot' },
  master_export: { dir: STUDIO_DIRS.exports, ext: /\.(mp4|webm|mov)$/i, scope: 'export' },
};

export interface ColabReceipt {
  schemaVersion: 1;
  producer: 'colab';
  projectId: string;
  episodeId: string;
  shotId?: string;
  targetEntityId?: string;
  variantId?: string;
  role: ColabReceiptRole;
  sourcePath?: string;
  sourceSha256?: string;
  outputPath: string;
  sha256: string;
  upscaled4k?: boolean;
  fps?: number;
  engine?: string;
}

const COLAB_RETURN_ZIP_RE = /^stagecut_colab_return(?:[_.\s-]+[\p{L}\p{N}_·.() -]+)?\.zip$/iu;

export function isColabReturnZipFilename(fileName: string): boolean {
  return COLAB_RETURN_ZIP_RE.test(path.basename(fileName).trim());
}

export function isColabDelivery(rel: string): boolean {
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  return COLAB_DELIVERY_DIRS.some((dir) => clean.startsWith(`${dir}/colab/`));
}

export function isColabReceipt(rel: string): boolean {
  return isColabDelivery(rel) && rel.endsWith(receiptSuffix);
}

function isColabRole(val: unknown): val is ColabReceiptRole {
  return typeof val === 'string' && Object.prototype.hasOwnProperty.call(ROLE_RULES, val);
}

function isSafeRelativePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.split('/').every(
      (part) =>
        part.length > 0 &&
        part !== '.' &&
        part !== '..' &&
        !/[<>:"\\|?*\x00-\x1f]/.test(part) &&
        !/[ .]$/.test(part) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    )
  );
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

// Serialise Bible read/modify/write across concurrent receipts so two characters don't clobber each other.
const bibleWrites = new Map<string, Promise<unknown>>();
function updateBibleSerial(projectId: string, mutate: (bible: SeriesBible) => boolean): Promise<boolean> {
  const key = store.getBibleJsonPath(projectId);
  const previous = bibleWrites.get(key) ?? Promise.resolve();
  const result = previous
    .catch(() => undefined)
    .then(async () => {
      const bible = await store.getBible(projectId);
      if (!mutate(bible)) return false;
      await store.saveBible(projectId, bible);
      return true;
    });
  bibleWrites.set(key, result);
  const release = (): void => {
    if (bibleWrites.get(key) === result) bibleWrites.delete(key);
  };
  void result.then(release, release);
  return result;
}

function parseReceipt(raw: string, project: ProjectMeta, relativeReceipt: string): ColabReceipt {
  const r: unknown = JSON.parse(raw);
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('无效的 Colab 回执');
  const fields = r as Record<string, unknown>;
  const { projectId, role, outputPath, sha256 } = fields;
  const episodeId =
    typeof fields.episodeId === 'string' && fields.episodeId
      ? fields.episodeId
      : project.defaultEpisodeId;

  if (fields.schemaVersion !== 1 || fields.producer !== 'colab' || projectId !== project.id || !isColabRole(role)) {
    throw new Error('回执的项目、分集、镜号或用途无效');
  }
  const rule = ROLE_RULES[role];
  if (rule.scope !== 'bible' && !project.episodes.some((ep) => ep.id === episodeId)) {
    throw new Error('回执的项目、分集、镜号或用途无效');
  }

  const shotId = typeof fields.shotId === 'string' && fields.shotId.trim() ? fields.shotId.trim() : undefined;
  const targetEntityId =
    typeof fields.targetEntityId === 'string' && fields.targetEntityId.trim()
      ? fields.targetEntityId.trim()
      : undefined;
  const variantId =
    typeof fields.variantId === 'string' && fields.variantId.trim() ? fields.variantId.trim() : undefined;

  if (rule.scope === 'shot' && !shotId) throw new Error('回执的项目、分集、镜号或用途无效');
  if (rule.scope === 'bible' && !targetEntityId) throw new Error('回执缺少目标母版资产 ID');

  if (
    !isSafeRelativePath(outputPath) ||
    !outputPath.startsWith(`${rule.dir}/colab/`) ||
    outputPath + receiptSuffix !== relativeReceipt ||
    !rule.ext.test(outputPath) ||
    typeof sha256 !== 'string' ||
    !digestPattern.test(sha256)
  ) {
    throw new Error('回执的原文件、产物路径或 SHA-256 无效');
  }

  const hasSource = fields.sourcePath !== undefined && fields.sourcePath !== '';
  // TTS can be synthesised directly from dialogue text + voice reference; transforms must prove their input.
  const sourceRequired = role === 'keyframe_a' || role === 'keyframe_b' || role === 'video' ||
    role === 'stem_vocals' || role === 'stem_ambience';
  let sourcePath: string | undefined;
  let sourceSha256: string | undefined;
  if (sourceRequired || hasSource) {
    if (
      !isSafeRelativePath(fields.sourcePath) ||
      fields.sourcePath.toLowerCase() === outputPath.toLowerCase() ||
      typeof fields.sourceSha256 !== 'string' ||
      !digestPattern.test(fields.sourceSha256)
    ) {
      throw new Error('回执的原文件、产物路径或 SHA-256 无效');
    }
    sourcePath = fields.sourcePath;
    sourceSha256 = fields.sourceSha256;
  }

  return {
    schemaVersion: 1,
    producer: 'colab',
    projectId,
    episodeId,
    shotId,
    targetEntityId,
    variantId,
    role,
    sourcePath,
    sourceSha256,
    outputPath,
    sha256,
    upscaled4k: fields.upscaled4k === true ? true : undefined,
    fps: typeof fields.fps === 'number' && Number.isFinite(fields.fps) && fields.fps > 0 ? fields.fps : undefined,
    engine: typeof fields.engine === 'string' ? fields.engine.slice(0, 48) : undefined,
  };
}

function expectedShot(board: Storyboard, receipt: ColabReceipt): ShotItem {
  const shot = board.shots.find((item) => item.id === receipt.shotId);
  if (!shot) throw new Error('目标镜头不存在');
  if (receipt.sourcePath) {
    const sources =
      receipt.role === 'video' || receipt.role === 'stem_vocals' || receipt.role === 'stem_ambience'
        ? [
            ...shot.videoCandidates.map((c) => c.path),
            shot.audioTracks.dialogueTtsPath,
            shot.audioTracks.sfxPath,
          ]
        : receipt.role === 'keyframe_a'
          ? [shot.blockoutAPath, ...shot.keyframeACandidates.map((c) => c.path)]
          : receipt.role === 'keyframe_b'
            ? [shot.blockoutBPath, ...shot.keyframeBCandidates.map((c) => c.path)]
            : [shot.audioTracks.dialogueTtsPath];
    if (receipt.role !== 'dialogue_tts' && !sources.includes(receipt.sourcePath)) {
      throw new Error('原素材不属于指定镜头的这个位置');
    }
  }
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
    if (!current.isFile() || (await fileHash(local)) !== sha256) {
      throw new Error('同名本地文件内容不同，已保留原件');
    }
    return false;
  }
  await fs.mkdir(path.dirname(local), { recursive: true });
  const temporary = `${local}.tmp.${randomUUID()}`;
  try {
    await fs.copyFile(remote, temporary, constants.COPYFILE_EXCL);
    if ((await fileHash(temporary)) !== sha256) throw new Error('产物尚未完整同步或校验值不匹配');
    await fs.copyFile(temporary, local, constants.COPYFILE_EXCL);
    return true;
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function buildVideoNotes(receipt: ColabReceipt): string {
  const badges: string[] = ['Colab'];
  if (receipt.upscaled4k) badges.push('4K');
  if (receipt.fps && receipt.fps >= 50) badges.push(`${Math.round(receipt.fps)}fps`);
  const tail = receipt.sourcePath ? ` · ${receipt.sourcePath}` : '';
  return `${badges.join('·')}${tail}`;
}

function isBibleCandidatePresent(bible: SeriesBible, receipt: ColabReceipt, id: string): boolean {
  if (receipt.role === 'bible_master' || receipt.role === 'bible_grid') {
    const ch = bible.characters.find((item) => item.id === receipt.targetEntityId);
    if (!ch) return false;
    if (receipt.role === 'bible_master') {
      return (ch.masterCandidates ?? []).some((c) => c.id === id && c.path === receipt.outputPath);
    }
    const variant = receipt.variantId
      ? ch.variants.find((v) => v.id === receipt.variantId)
      : ch.variants[0];
    return (variant?.gridCandidates ?? []).some((c) => c.id === id && c.path === receipt.outputPath);
  }
  if (receipt.role === 'bible_location') {
    const loc = bible.locations.find((item) => item.id === receipt.targetEntityId);
    return (loc?.conceptCandidates ?? []).some((c) => c.id === id && c.path === receipt.outputPath);
  }
  const prop = bible.props.find((item) => item.id === receipt.targetEntityId);
  return (prop?.refCandidates ?? []).some((c) => c.id === id && c.path === receipt.outputPath);
}

export async function registerColabReceipt(project: ProjectMeta, remoteDir: string, rel: string) {
  const cleanRel = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const receiptFile = await projectPath(remoteDir, cleanRel);
  const receiptStat = await fs.stat(receiptFile);
  if (!receiptStat.isFile() || receiptStat.size > 32 * 1024) throw new Error('无效的回执文件大小');
  const raw = await fs.readFile(receiptFile, 'utf8');
  const receipt = parseReceipt(raw, project, cleanRel);
  const rule = ROLE_RULES[receipt.role];
  const localDir = store.getProjectDir(project.id);
  const id = `colab_${receipt.sha256}`;
  const local = await projectPath(localDir, receipt.outputPath);
  const localReceipt = await projectPath(localDir, cleanRel);

  const previous = await fs.readFile(localReceipt, 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  if (previous !== null && previous !== raw) throw new Error('同名回执内容冲突，已保留本地版本');

  const localExists = await fs.stat(local).then(
    (s) => s.isFile(),
    () => false,
  );

  // Fast idempotent retry before opening remote media or checking historical source hashes.
  if (previous === raw && localExists) {
    if (rule.scope === 'export') {
      return { copied: false, registered: false, episodeId: receipt.episodeId };
    }
    if (rule.scope === 'bible') {
      const bible = await store.getBible(project.id);
      if (isBibleCandidatePresent(bible, receipt, id)) {
        return { copied: false, registered: false, episodeId: receipt.episodeId };
      }
    } else {
      const board = await store.getStoryboard(project.id, receipt.episodeId);
      const shot = board.shots.find((item) => item.id === receipt.shotId);
      if (shot) {
        const alreadyMounted =
          receipt.role === 'video'
            ? shot.videoCandidates.some((c) => c.id === id && c.path === receipt.outputPath)
            : receipt.role === 'keyframe_a'
              ? shot.keyframeACandidates.some((c) => c.id === id && c.path === receipt.outputPath)
              : receipt.role === 'keyframe_b'
                ? shot.keyframeBCandidates.some((c) => c.id === id && c.path === receipt.outputPath)
                : receipt.role === 'dialogue_tts'
                  ? shot.audioTracks.dialogueTtsPath === receipt.outputPath
                  : receipt.role === 'stem_vocals'
                    ? shot.audioTracks.vocalsStemPath === receipt.outputPath
                    : shot.audioTracks.ambienceStemPath === receipt.outputPath;
        if (alreadyMounted) {
          return { copied: false, registered: false, episodeId: receipt.episodeId };
        }
      }
    }
  }

  if (rule.scope === 'shot') {
    const board = await store.getStoryboard(project.id, receipt.episodeId);
    expectedShot(board, receipt);
  } else if (rule.scope === 'bible') {
    const bible = await store.getBible(project.id);
    const found =
      receipt.role === 'bible_master' || receipt.role === 'bible_grid'
        ? bible.characters.some((c) => c.id === receipt.targetEntityId)
        : receipt.role === 'bible_location'
          ? bible.locations.some((l) => l.id === receipt.targetEntityId)
          : bible.props.some((p) => p.id === receipt.targetEntityId);
    if (!found) throw new Error('目标母版资产不存在');
  }

  if (receipt.sourcePath && receipt.sourceSha256) {
    const source = await projectPath(localDir, receipt.sourcePath);
    if ((await fileHash(source)) !== receipt.sourceSha256) {
      throw new Error('原素材已变更，无法匹配此回执');
    }
  }

  const remote = await projectPath(remoteDir, receipt.outputPath);
  const isAudioRole =
    receipt.role === 'dialogue_tts' || receipt.role === 'stem_vocals' || receipt.role === 'stem_ambience';
  const isVideoRole = receipt.role === 'video' || receipt.role === 'master_export';

  const probe = await probeMediaInfo(remote);
  if (isAudioRole) {
    if (!probe.hasAudio && probe.durationSec <= 0) {
      throw new Error('无法解码 Colab 音频产物，请检查媒体文件');
    }
  } else if (!probe.hasVideo || !probe.width || !probe.height || (isVideoRole && !probe.durationSec)) {
    throw new Error('无法解码校色产物，请检查媒体文件');
  }

  const copied = await receiveMedia(remote, local, receipt.sha256);
  const createdAt = receiptStat.mtime.toISOString();

  let registered = false;
  if (rule.scope === 'bible') {
    const candidate: MediaCandidate = {
      id,
      path: receipt.outputPath,
      source: 'colab',
      createdAt,
      width: probe.width,
      height: probe.height,
      notes: receipt.upscaled4k ? 'Colab·4K' : `Colab${receipt.sourcePath ? ` · ${receipt.sourcePath}` : ''}`,
    };
    registered = await updateBibleSerial(project.id, (bible) => {
      if (receipt.role === 'bible_master' || receipt.role === 'bible_grid') {
        const ch = bible.characters.find((c) => c.id === receipt.targetEntityId);
        if (!ch) throw new Error('目标母版资产不存在');
        if (receipt.role === 'bible_master') {
          ch.masterCandidates ??= [];
          if (ch.masterCandidates.some((c) => c.id === id || c.path === receipt.outputPath)) return false;
          ch.masterCandidates.push(candidate);
          ch.masterImage ??= receipt.outputPath;
          return true;
        }
        const variant = receipt.variantId
          ? ch.variants.find((v) => v.id === receipt.variantId)
          : ch.variants[0];
        if (!variant) throw new Error('目标角色造型变体不存在');
        variant.gridCandidates ??= [];
        if (variant.gridCandidates.some((c) => c.id === id || c.path === receipt.outputPath)) return false;
        variant.gridCandidates.push(candidate);
        if (!variant.gridImage2x2) {
          variant.gridImage2x2 = receipt.outputPath;
          variant.status = 'ready';
        }
        return true;
      }
      if (receipt.role === 'bible_location') {
        const loc = bible.locations.find((l) => l.id === receipt.targetEntityId);
        if (!loc) throw new Error('目标母版资产不存在');
        loc.conceptCandidates ??= [];
        if (loc.conceptCandidates.some((c) => c.id === id || c.path === receipt.outputPath)) return false;
        loc.conceptCandidates.push(candidate);
        if (!loc.conceptImage) {
          loc.conceptImage = receipt.outputPath;
          loc.status = 'ready';
        }
        return true;
      }
      const prop = bible.props.find((p) => p.id === receipt.targetEntityId);
      if (!prop) throw new Error('目标母版资产不存在');
      prop.refCandidates ??= [];
      if (prop.refCandidates.some((c) => c.id === id || c.path === receipt.outputPath)) return false;
      prop.refCandidates.push(candidate);
      if (!prop.referenceImage) {
        prop.referenceImage = receipt.outputPath;
        prop.status = 'ready';
      }
      return true;
    });
  } else if (rule.scope === 'shot') {
    registered = await store.updateStoryboard(project.id, receipt.episodeId, (latest) => {
      const shot = expectedShot(latest, receipt);
      if (receipt.role === 'video') {
        if (shot.videoCandidates.some((c) => c.id === id || c.path === receipt.outputPath)) return false;
        shot.videoCandidates.push({
          id,
          path: receipt.outputPath,
          source: 'colab',
          createdAt,
          notes: buildVideoNotes(receipt),
          width: probe.width,
          height: probe.height,
          durationSec: probe.durationSec,
          hasEmbeddedAudio: probe.hasAudio,
        });
        shot.activeVideoId ??= id;
        if (shot.status !== 'approved') shot.status = 'video_ready';
        return true;
      }
      if (receipt.role === 'keyframe_a' || receipt.role === 'keyframe_b') {
        const isA = receipt.role === 'keyframe_a';
        const candidates = isA ? shot.keyframeACandidates : shot.keyframeBCandidates;
        if (candidates.some((c) => c.id === id || c.path === receipt.outputPath)) return false;
        candidates.push({
          id,
          path: receipt.outputPath,
          source: 'colab',
          createdAt,
          notes: `Colab · ${receipt.sourcePath ?? ''}`.trim(),
          width: probe.width,
          height: probe.height,
        });
        if (isA) shot.activeKeyframeAId ??= id;
        else shot.activeKeyframeBId ??= id;
        if (!shot.status || shot.status === 'planned' || shot.status === 'blockout_ready') {
          shot.status = 'keyframe_ready';
        }
        return true;
      }
      if (receipt.role === 'dialogue_tts') {
        if (shot.audioTracks.dialogueTtsPath === receipt.outputPath) return false;
        shot.audioTracks.dialogueTtsPath = receipt.outputPath;
        if (probe.durationSec > 0) shot.audioTracks.dialogueDurationSec = probe.durationSec;
        shot.audioTracks.dialogueEngine = receipt.engine === 'gpt-sovits' ? 'gpt-sovits' : 'cosyvoice';
        return true;
      }
      if (receipt.role === 'stem_vocals') {
        if (shot.audioTracks.vocalsStemPath === receipt.outputPath) return false;
        shot.audioTracks.vocalsStemPath = receipt.outputPath;
        shot.audioTracks.stemMode = 'demucs_htdemucs';
        return true;
      }
      if (shot.audioTracks.ambienceStemPath === receipt.outputPath) return false;
      shot.audioTracks.ambienceStemPath = receipt.outputPath;
      shot.audioTracks.stemMode = 'demucs_htdemucs';
      return true;
    });
  } else {
    // `master_export`: the verified 4K/60fps delivery lives directly under `07_成片与剪辑工程/colab/`.
    registered = copied || previous === null;
  }

  if (path.resolve(localReceipt) !== path.resolve(receiptFile)) {
    await fs.writeFile(localReceipt, raw, { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') throw err;
    });
  }
  return { copied, registered, episodeId: receipt.episodeId };
}

// ============================================================================
// Pure-Node ZIP Return Fallback (`stagecut_colab_return*.zip` — no Drive Desktop needed)
// ============================================================================

const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_LFH_SIG = 0x04034b50;
const MAX_RETURN_ZIP_BYTES = 1024 * 1024 * 1024; // 1 GiB compressed ceiling
const MAX_UNPACKED_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB unpacked ceiling
const MAX_ZIP_ENTRIES = 1024;

interface ZipEntryRecord {
  relPosix: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function parseZipDirectory(buf: Buffer): ZipEntryRecord[] {
  let eocdOffset = -1;
  const minEocd = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minEocd; i -= 1) {
    if (buf.readUInt32LE(i) === ZIP_EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error('无效的 Colab 返回 ZIP（缺少目录尾）');
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (totalEntries === 0 || totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error('Colab 返回 ZIP 条目数量超出安全上限');
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('Colab 返回 ZIP 中央目录越界');
  }

  const entries: ZipEntryRecord[] = [];
  let cursor = cdOffset;
  let unpackedTotal = 0;
  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== ZIP_CD_SIG) {
      throw new Error('Colab 返回 ZIP 中央目录损坏');
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const extAttrs = buf.readUInt32LE(cursor + 38);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const rawName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    // Directory entries end with `/`; skip them. Reject Unix symlink mode (0120000).
    const unixMode = (extAttrs >>> 16) & 0xf000;
    if (unixMode === 0xa000) throw new Error('Colab 返回 ZIP 含有符号链接，已拒绝解包');
    if (rawName.endsWith('/')) continue;

    const cleanName = rawName.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!isSafeRelativePath(cleanName) || !isColabDelivery(cleanName)) {
      throw new Error(`Colab 返回 ZIP 含越界或非 colab 目录条目：${rawName}`);
    }
    if (method !== 0 && method !== 8) {
      throw new Error(`Colab 返回 ZIP 使用了不支持的压缩算法 (${method})`);
    }
    unpackedTotal += uncompressedSize;
    if (unpackedTotal > MAX_UNPACKED_TOTAL_BYTES) {
      throw new Error('Colab 返回 ZIP 解压总大小超出 2GB 安全上限');
    }
    entries.push({ relPosix: cleanName, method, compressedSize, uncompressedSize, localHeaderOffset });
  }
  return entries;
}

function extractZipEntry(buf: Buffer, entry: ZipEntryRecord): Buffer {
  const off = entry.localHeaderOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== ZIP_LFH_SIG) {
    throw new Error('Colab 返回 ZIP 本地文件头损坏');
  }
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) throw new Error('Colab 返回 ZIP 数据截断');
  const slice = buf.subarray(dataStart, dataEnd);
  const out =
    entry.method === 0
      ? Buffer.from(slice)
      : inflateRawSync(slice, { maxOutputLength: entry.uncompressedSize + 64 });
  if (out.length !== entry.uncompressedSize) {
    throw new Error('Colab 返回 ZIP 解压字节数与文件头不一致');
  }
  return out;
}

export interface ColabZipIngestResult {
  ok: boolean;
  projectId: string;
  copiedCount: number;
  registeredCount: number;
  registeredEpisodes: string[];
  errors: string[];
}

/**
 * Unpacks a `stagecut_colab_return*.zip` downloaded directly from Colab into a disposable
 * staging directory, verifies every `.stagecut.json` SHA-256 receipt, and imports the media
 * into the target project's `02~07/colab/` slots.
 */
export async function ingestColabReturnZip(
  zipAbsPath: string,
  hintProjectId?: string,
): Promise<ColabZipIngestResult> {
  const stat = await fs.stat(zipAbsPath);
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_RETURN_ZIP_BYTES) {
    throw new Error('Colab 返回 ZIP 文件不存在或超出 1GB 上限');
  }
  const buf = await fs.readFile(zipAbsPath);
  const entries = parseZipDirectory(buf);
  const receiptEntries = entries.filter((e) => isColabReceipt(e.relPosix));
  if (receiptEntries.length === 0) {
    throw new Error('Colab 返回 ZIP 中未找到 .stagecut.json 校验回执');
  }

  const stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stagecut-colab-zip-'));
  try {
    let detectedProjectId = '';
    for (const entry of entries) {
      const data = extractZipEntry(buf, entry);
      if (isColabReceipt(entry.relPosix)) {
        const parsed = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        const pid = typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '';
        if (!pid) throw new Error('Colab 返回 ZIP 内的回执缺少 projectId');
        if (detectedProjectId && detectedProjectId !== pid) {
          throw new Error('Colab 返回 ZIP 混入了多个不同项目的回执');
        }
        detectedProjectId = pid;
      }
      const dest = path.join(stagingDir, ...entry.relPosix.split('/'));
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, data);
    }

    if (hintProjectId && hintProjectId.trim() && hintProjectId.trim() !== detectedProjectId) {
      throw new Error(`Colab 返回包属于项目 ${detectedProjectId}，与当前指定的 ${hintProjectId} 不一致`);
    }
    const project = await store.getProject(detectedProjectId);
    if (!project) throw new Error(`本地未找到项目：${detectedProjectId}`);

    let copiedCount = 0;
    let registeredCount = 0;
    const episodes = new Set<string>();
    const errors: string[] = [];

    for (const rec of receiptEntries) {
      try {
        const outcome = await registerColabReceipt(project, stagingDir, rec.relPosix);
        if (outcome.copied) copiedCount += 1;
        if (outcome.registered) {
          registeredCount += 1;
          episodes.add(outcome.episodeId);
        }
      } catch (err) {
        errors.push(`${rec.relPosix} — ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      ok: errors.length === 0 && (registeredCount > 0 || copiedCount === 0),
      projectId: project.id,
      copiedCount,
      registeredCount,
      registeredEpisodes: [...episodes],
      errors,
    };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
