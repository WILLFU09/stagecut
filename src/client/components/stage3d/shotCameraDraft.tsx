import { useCallback, useSyncExternalStore, type SetStateAction } from 'react';
import { normalizeCameraRig, type InterpolationMode, type ShotItem, type StageCameraRig } from '../../../shared/types';

interface CameraSettings {
  rigA: StageCameraRig;
  rigB: StageCameraRig;
  mode: InterpolationMode;
  slot: 'A' | 'B';
}

// Store only the fields the director changed. Other fields follow the saved shot.
type CameraDraft = Partial<CameraSettings>;
const drafts = new Map<string, CameraDraft | null>();
const changes = new EventTarget();
const prefix = 'stagecut.camera-draft.v1:';

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    const keys = event.key === null ? [...drafts.keys()] : [event.key];
    for (const key of keys) {
      if (!key.startsWith(prefix)) continue;
      drafts.delete(key);
      changes.dispatchEvent(new Event(key));
    }
  });
}

function storageKey(projectId: string, episodeId: string, shotId: string): string {
  return prefix + JSON.stringify([projectId, episodeId, shotId]);
}

function parseDraft(raw: string | null): CameraDraft | null {
  if (!raw) return null;
  const data: unknown = JSON.parse(raw);
  if (!data || typeof data !== 'object') return null;
  const result: CameraDraft = {};
  if ('rigA' in data && data.rigA && typeof data.rigA === 'object') result.rigA = normalizeCameraRig(data.rigA);
  if ('rigB' in data && data.rigB && typeof data.rigB === 'object') result.rigB = normalizeCameraRig(data.rigB);
  if ('mode' in data && (data.mode === 'single' || data.mode === 'start_end')) result.mode = data.mode;
  if ('slot' in data && data.slot === 'B') result.slot = 'B';
  return result;
}

function readDraft(key: string): CameraDraft | null {
  if (!drafts.has(key)) {
    try {
      drafts.set(key, parseDraft(window.localStorage.getItem(key)));
    } catch {
      drafts.set(key, null);
    }
  }
  return drafts.get(key) ?? null;
}

function writeDraft(key: string, draft: CameraDraft | null): void {
  const value = draft && Object.keys(draft).length ? draft : null;
  if (JSON.stringify(readDraft(key)) === JSON.stringify(value)) return;
  drafts.set(key, value);
  try {
    if (value) window.localStorage.setItem(key, JSON.stringify(value));
    else window.localStorage.removeItem(key);
  } catch {
    // The in-memory draft still survives shot and workspace switches in this tab.
  }
  changes.dispatchEvent(new Event(key));
}

export type ShotCameraDraftSnapshot = CameraDraft;

export function readShotCameraDraft(
  projectId: string,
  episodeId: string,
  shotId: string,
): ShotCameraDraftSnapshot | null {
  return readDraft(storageKey(projectId, episodeId, shotId));
}

export function clearShotCameraDraft(
  projectId: string,
  episodeId: string,
  shotId: string,
): void {
  const key = storageKey(projectId, episodeId, shotId);
  const current = readDraft(key);
  if (!current) return;
  const next: CameraDraft = current.slot === 'B' ? { slot: 'B' } : {};
  writeDraft(key, next);
}

function useStoredDraft(key: string): CameraDraft | null {
  const subscribe = useCallback((notify: () => void) => {
    changes.addEventListener(key, notify);
    return () => changes.removeEventListener(key, notify);
  }, [key]);
  return useSyncExternalStore(subscribe, () => readDraft(key));
}

function hasCameraChanges(draft: CameraDraft | null): boolean {
  return Boolean(draft?.mode || draft?.rigA || draft?.rigB);
}

function sameSetting(a: StageCameraRig | string, b: StageCameraRig | string): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  const close = (x: number, y: number): boolean => Math.abs(x - y) < 0.00001;
  return a.preset === b.preset && a.focalLengthMm === b.focalLengthMm
    && close(a.rollDeg ?? 0, b.rollDeg ?? 0)
    && a.position.every((v, i) => close(v, b.position[i]))
    && a.target.every((v, i) => close(v, b.target[i]));
}

export function useShotCameraDraft(projectId: string, episodeId: string, shot: ShotItem, rigA: StageCameraRig, rigB: StageCameraRig) {
  const key = storageKey(projectId, episodeId, shot.id);
  const draft = useStoredDraft(key);
  const saved: CameraSettings = { mode: shot.interpolationMode, rigA, rigB, slot: 'A' };

  function update<K extends keyof CameraSettings>(field: K, action: SetStateAction<CameraSettings[K]>): void {
    const current = readDraft(key);
    const previous = current?.[field] ?? saved[field];
    const value = typeof action === 'function' ? action(previous) : action;
    const next = { ...current, [field]: value };
    if (sameSetting(value, saved[field])) delete next[field];
    writeDraft(key, next);
  }

  return {
    draftKey: key,
    hasDraft: hasCameraChanges(draft),
    localRigA: draft?.rigA ?? rigA,
    localRigB: draft?.rigB ?? rigB,
    localMode: draft?.mode ?? shot.interpolationMode,
    activeSlot: draft?.slot ?? 'A',
    setLocalRigA: (action: SetStateAction<StageCameraRig>) => update('rigA', action),
    setLocalRigB: (action: SetStateAction<StageCameraRig>) => update('rigB', action),
    setLocalMode: (mode: InterpolationMode) => update('mode', mode),
    setActiveSlot: (slot: 'A' | 'B') => update('slot', slot),
    restoreSaved: () => writeDraft(key, null),
    captureSucceeded: () => {
      // Clear the captured values, keeping only edits made since the shutter was pressed.
      const current = readDraft(key);
      const next: CameraDraft = current?.slot === 'B' ? { slot: 'B' } : {};
      if (current?.rigA !== draft?.rigA) next.rigA = current?.rigA ?? saved.rigA;
      if (current?.rigB !== draft?.rigB) next.rigB = current?.rigB ?? saved.rigB;
      if (current?.mode !== draft?.mode) next.mode = current?.mode ?? saved.mode;
      writeDraft(key, next);
      return !hasCameraChanges(next);
    },
  };
}

export function ShotLensLabel({ projectId, episodeId, shot, isZh }: {
  projectId: string; episodeId: string; shot: ShotItem; isZh: boolean;
}) {
  const draft = useStoredDraft(storageKey(projectId, episodeId, shot.id));
  const isB = (draft?.mode ?? shot.interpolationMode) === 'start_end' && draft?.slot === 'B';
  const rig = isB ? draft?.rigB ?? shot.cameraRigB : draft?.rigA ?? shot.cameraRigA;
  return (
    <span className="sc-code-id">
      {isB ? 'B · ' : ''}{rig?.focalLengthMm ?? shot.focalLengthMm}mm
      {hasCameraChanges(draft) && (isZh ? ' · 草稿' : ' · Draft')}
    </span>
  );
}
