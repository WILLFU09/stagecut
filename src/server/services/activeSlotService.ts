/**
 * StageCut v3 — Active Slot Lease + Flow "捕手池" (catch pool).
 *
 * The lease names the ONE Bible / shot slot the director is focused on. Passive captures
 * (manual Flow submits, Flow Music tracks, Downloads auto-ingest) are routed only into the
 * slot named by the lease that was live *when the generation was submitted*, so switching
 * shots while Veo renders never pollutes another shot. With no lease, captures wait in the
 * catch pool until the director assigns them.
 *
 * Zero dependencies on connector services (they import this module, never the reverse).
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  normalizeActiveSlotLease,
  type ActiveSlotLease,
  type CoachTargetRole,
  type ProducerGateId,
} from '../../shared/types';
import { getDataRoot } from './runtimePaths';

export type CaptureMediaKind = 'image' | 'video' | 'audio';
export type CaptureSource = 'flow' | 'downloads' | 'flow_music' | 'colab';

export type ActiveSlotInput = Omit<ActiveSlotLease, 'leaseId' | 'updatedAt'>;

export type BibleImageRole = Extract<
  CoachTargetRole,
  'character_master' | 'character_grid' | 'location_master' | 'prop_master'
>;
export type ShotImageRole = Extract<CoachTargetRole, 'shot_keyframe_a' | 'shot_keyframe_b'>;

export type CaptureRoute =
  | {
      kind: 'image_slot';
      lease: ActiveSlotLease;
      role: BibleImageRole | ShotImageRole;
    }
  | { kind: 'shot_video'; lease: ActiveSlotLease; shotId: string }
  | { kind: 'episode_bgm'; lease: ActiveSlotLease }
  | { kind: 'pool'; reason: string };

const BIBLE_IMAGE_ROLES: readonly BibleImageRole[] = [
  'character_master',
  'character_grid',
  'location_master',
  'prop_master',
];

export function isBibleImageRole(role: CoachTargetRole): role is BibleImageRole {
  return (BIBLE_IMAGE_ROLES as readonly string[]).includes(role);
}

export function isShotImageRole(role: CoachTargetRole): role is ShotImageRole {
  return role === 'shot_keyframe_a' || role === 'shot_keyframe_b';
}

/** Default gate for a slot role when a caller (e.g. a dispatched Flow job) does not name one. */
export function inferGateForRole(role: CoachTargetRole): ProducerGateId {
  if (isBibleImageRole(role)) return 'gate1_cast_sets';
  if (role === 'episode_bgm' || role === 'shot_keyframe_a') return 'gate2_animatic';
  return 'gate3_dailies';
}

/**
 * Pure routing decision for one captured media item.
 * - video  → the lease's shot (any role) — Gate 3 "本镜视频 take" uses `general + shotId`.
 * - image  → Bible master slots, or shot keyframe A/B when the lease carries `shotId`.
 * - audio  → the lease episode's BGM candidates.
 * Anything else waits in the catch pool; nothing is ever guessed into another shot/project.
 */
export function resolveCaptureRoute(
  lease: ActiveSlotLease | null,
  mediaKind: CaptureMediaKind,
): CaptureRoute {
  if (!lease) {
    return { kind: 'pool', reason: '当前没有激活的接片槽位，已放入 Flow 捕手池等待分配。' };
  }
  if (mediaKind === 'audio') {
    return { kind: 'episode_bgm', lease };
  }
  if (mediaKind === 'video') {
    if (lease.shotId) return { kind: 'shot_video', lease, shotId: lease.shotId };
    return { kind: 'pool', reason: '当前槽位是母版卡，视频不能直接入槽，已放入捕手池。' };
  }
  if (isBibleImageRole(lease.targetRole)) {
    if (!lease.targetEntityId) {
      return { kind: 'pool', reason: '当前母版槽位缺少目标角色/场景，已放入捕手池。' };
    }
    return { kind: 'image_slot', lease, role: lease.targetRole };
  }
  if (isShotImageRole(lease.targetRole) && lease.shotId) {
    return { kind: 'image_slot', lease, role: lease.targetRole };
  }
  return { kind: 'pool', reason: '当前槽位不接收图片，已放入捕手池。' };
}

// ============================================================================
// Lease state (in-memory; the UI re-arms it whenever the director focuses a slot)
// ============================================================================

type LeaseListener = (lease: ActiveSlotLease | null) => void;

let currentLease: ActiveSlotLease | null = null;
const leaseHistory = new Map<string, { lease: ActiveSlotLease; armedAt: number }>();
const leaseListeners = new Set<LeaseListener>();
const LEASE_HISTORY_LIMIT = 64;

function sameSlot(a: ActiveSlotInput, b: ActiveSlotInput): boolean {
  return (
    a.projectId === b.projectId &&
    a.episodeId === b.episodeId &&
    a.targetRole === b.targetRole &&
    (a.targetEntityId ?? '') === (b.targetEntityId ?? '') &&
    (a.variantId ?? '') === (b.variantId ?? '') &&
    (a.shotId ?? '') === (b.shotId ?? '')
  );
}

function emitLease(): void {
  for (const fn of leaseListeners) {
    try {
      fn(currentLease);
    } catch {
      // A misbehaving listener must never break lease updates.
    }
  }
}

export function getActiveSlotLease(): ActiveSlotLease | null {
  return currentLease;
}

/** Wall-clock time the current slot was first armed (stable while the same slot stays focused). */
export function getActiveSlotArmedAt(): number | null {
  if (!currentLease) return null;
  return leaseHistory.get(currentLease.leaseId)?.armedAt ?? null;
}

/**
 * Arms (or refreshes) the active slot. Re-focusing the same slot keeps its `leaseId`, so
 * captures already attributed to it keep routing there.
 */
export function setActiveSlotLease(input: unknown): ActiveSlotLease {
  const draft = normalizeActiveSlotLease({
    ...(typeof input === 'object' && input !== null ? input : {}),
    leaseId: 'pending',
    updatedAt: new Date().toISOString(),
  });
  if (!draft) {
    throw new Error('槽位参数无效：需要 projectId、episodeId、gate 与 targetRole。');
  }
  const nowIso = new Date().toISOString();
  const keepId = currentLease && sameSlot(currentLease, draft) ? currentLease.leaseId : undefined;
  const lease: ActiveSlotLease = {
    ...draft,
    leaseId: keepId ?? `lease_${randomUUID().slice(0, 12)}`,
    updatedAt: nowIso,
  };
  const prior = leaseHistory.get(lease.leaseId);
  leaseHistory.delete(lease.leaseId);
  leaseHistory.set(lease.leaseId, { lease, armedAt: prior?.armedAt ?? Date.now() });
  while (leaseHistory.size > LEASE_HISTORY_LIMIT) {
    const oldest = leaseHistory.keys().next().value;
    if (!oldest) break;
    leaseHistory.delete(oldest);
  }
  currentLease = lease;
  emitLease();
  return lease;
}

export function clearActiveSlotLease(): void {
  if (!currentLease) return;
  currentLease = null;
  emitLease();
}

/**
 * Lease a capture belongs to: the lease captured at submit time when still known, otherwise
 * the live lease. An unknown/expired id falls back to the live lease (never another shot).
 */
export function resolveLeaseForCapture(leaseId?: string | null): ActiveSlotLease | null {
  if (leaseId) {
    const hit = leaseHistory.get(leaseId);
    if (hit) return hit.lease;
  }
  return currentLease;
}

export function subscribeActiveSlotLease(fn: LeaseListener): () => void {
  leaseListeners.add(fn);
  return () => {
    leaseListeners.delete(fn);
  };
}

/** Test helper: forget all leases and listeners. */
export function resetActiveSlotStateForTests(): void {
  currentLease = null;
  leaseHistory.clear();
  leaseListeners.clear();
}

// ============================================================================
// Catch pool (persisted under `<dataRoot>/flow_catch_pool/`)
// ============================================================================

export interface CatchPoolItem {
  id: string;
  kind: CaptureMediaKind;
  mimeType: string;
  fileName: string;
  storedFileName: string;
  source: CaptureSource;
  tabUrl?: string;
  sizeBytes: number;
  capturedAt: string;
}

interface CatchPoolIndex {
  schemaVersion: 1;
  items: CatchPoolItem[];
}

const POOL_LIMIT = 60;
let poolDirOverride: string | null = null;
let poolChain: Promise<unknown> = Promise.resolve();
type PoolListener = (count: number) => void;
const poolListeners = new Set<PoolListener>();

export function configureCatchPoolDir(dir: string | null): void {
  poolDirOverride = dir;
}

export function getCatchPoolDir(): string {
  return poolDirOverride ?? path.join(getDataRoot(), 'flow_catch_pool');
}

export function subscribeCatchPool(fn: PoolListener): () => void {
  poolListeners.add(fn);
  return () => {
    poolListeners.delete(fn);
  };
}

function withPoolLock<T>(work: () => Promise<T>): Promise<T> {
  const next = poolChain.then(work, work);
  poolChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

function isCaptureKind(val: unknown): val is CaptureMediaKind {
  return val === 'image' || val === 'video' || val === 'audio';
}

function isCaptureSource(val: unknown): val is CaptureSource {
  return val === 'flow' || val === 'downloads' || val === 'flow_music' || val === 'colab';
}

async function readPoolIndex(): Promise<CatchPoolIndex> {
  try {
    const raw = await fs.readFile(path.join(getCatchPoolDir(), 'index.json'), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    const list =
      typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { items?: unknown }).items)
        ? ((parsed as { items: unknown[] }).items)
        : [];
    const items: CatchPoolItem[] = [];
    for (const entry of list) {
      if (typeof entry !== 'object' || entry === null) continue;
      const e = entry as Record<string, unknown>;
      if (
        typeof e.id !== 'string' ||
        !isCaptureKind(e.kind) ||
        typeof e.storedFileName !== 'string' ||
        !/^[a-z0-9_.-]+$/i.test(e.storedFileName)
      ) {
        continue;
      }
      items.push({
        id: e.id,
        kind: e.kind,
        mimeType: typeof e.mimeType === 'string' ? e.mimeType : 'application/octet-stream',
        fileName: typeof e.fileName === 'string' ? e.fileName : e.storedFileName,
        storedFileName: e.storedFileName,
        source: isCaptureSource(e.source) ? e.source : 'flow',
        tabUrl: typeof e.tabUrl === 'string' ? e.tabUrl : undefined,
        sizeBytes: typeof e.sizeBytes === 'number' ? e.sizeBytes : 0,
        capturedAt: typeof e.capturedAt === 'string' ? e.capturedAt : new Date(0).toISOString(),
      });
    }
    return { schemaVersion: 1, items };
  } catch {
    return { schemaVersion: 1, items: [] };
  }
}

async function writePoolIndex(index: CatchPoolIndex): Promise<void> {
  const dir = getCatchPoolDir();
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, 'index.json');
  const tmp = `${target}.tmp.${randomUUID().slice(0, 8)}`;
  await fs.writeFile(tmp, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, target);
}

function notifyPool(count: number): void {
  for (const fn of poolListeners) {
    try {
      fn(count);
    } catch {
      // ignore listener failure
    }
  }
}

export function extForMime(mimeType: string, kind: CaptureMediaKind, fileName?: string): string {
  const fromName = fileName ? path.extname(fileName).toLowerCase() : '';
  if (/^\.(png|jpe?g|webp|mp4|webm|mov|mp3|wav|m4a|ogg|flac)$/.test(fromName)) return fromName;
  const lower = mimeType.toLowerCase();
  if (kind === 'image') {
    if (lower.includes('jpeg') || lower.includes('jpg')) return '.jpg';
    if (lower.includes('webp')) return '.webp';
    return '.png';
  }
  if (kind === 'video') {
    if (lower.includes('webm')) return '.webm';
    if (lower.includes('quicktime')) return '.mov';
    return '.mp4';
  }
  if (lower.includes('wav')) return '.wav';
  if (lower.includes('ogg')) return '.ogg';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return '.m4a';
  if (lower.includes('flac')) return '.flac';
  return '.mp3';
}

export async function addToCatchPool(params: {
  buffer: Buffer;
  kind: CaptureMediaKind;
  mimeType: string;
  source: CaptureSource;
  fileName?: string;
  tabUrl?: string;
}): Promise<CatchPoolItem> {
  const item = await withPoolLock(async () => {
    const dir = getCatchPoolDir();
    await fs.mkdir(dir, { recursive: true });
    const id = `catch_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`;
    const ext = extForMime(params.mimeType, params.kind, params.fileName);
    const storedFileName = `${id}${ext}`;
    await fs.writeFile(path.join(dir, storedFileName), params.buffer);
    const entry: CatchPoolItem = {
      id,
      kind: params.kind,
      mimeType: params.mimeType || 'application/octet-stream',
      fileName: params.fileName?.trim() || storedFileName,
      storedFileName,
      source: params.source,
      tabUrl: params.tabUrl,
      sizeBytes: params.buffer.length,
      capturedAt: new Date().toISOString(),
    };
    const index = await readPoolIndex();
    index.items.unshift(entry);
    const evicted = index.items.splice(POOL_LIMIT);
    await writePoolIndex(index);
    for (const old of evicted) {
      await fs.rm(path.join(dir, old.storedFileName), { force: true }).catch(() => undefined);
    }
    return { entry, count: index.items.length };
  });
  notifyPool(item.count);
  return item.entry;
}

export async function listCatchPool(): Promise<CatchPoolItem[]> {
  const index = await readPoolIndex();
  return index.items;
}

export async function getCatchPoolItem(
  id: string,
): Promise<{ item: CatchPoolItem; absPath: string } | null> {
  const index = await readPoolIndex();
  const item = index.items.find((it) => it.id === id);
  if (!item) return null;
  return { item, absPath: path.join(getCatchPoolDir(), item.storedFileName) };
}

export async function removeCatchPoolItem(id: string): Promise<boolean> {
  const result = await withPoolLock(async () => {
    const index = await readPoolIndex();
    const hit = index.items.find((it) => it.id === id);
    if (!hit) return { removed: false, count: index.items.length };
    index.items = index.items.filter((it) => it.id !== id);
    await writePoolIndex(index);
    await fs.rm(path.join(getCatchPoolDir(), hit.storedFileName), { force: true }).catch(() => undefined);
    return { removed: true, count: index.items.length };
  });
  if (result.removed) notifyPool(result.count);
  return result.removed;
}
