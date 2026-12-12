import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyShotDurationPreservingTrimIn,
  clampMuteWindowBounds,
  computeMovedMuteWindow,
  getEffectiveShotDuration,
  MIN_MUTE_WINDOW_SEC,
  reorderShotInList,
} from '../src/client/components/timeline/timelineMath';
import type { ShotItem } from '../src/shared/types';

function makeShot(id: string, index: number, overrides: Partial<ShotItem> = {}): ShotItem {
  return {
    id,
    sceneId: 'sc01',
    index,
    title: `Shot ${index}`,
    shotSize: 'MS',
    focalLengthMm: 35,
    cameraPreset: 'master',
    interpolationMode: 'single',
    durationSec: 4,
    characterIds: [],
    variantMap: {},
    locationId: 'loc_1',
    propIds: [],
    actionSummary: '',
    motionDescription: '',
    dialogue: '',
    veoPrompt: '',
    cameraRigA: {
      id: `${id}_cam_a`,
      name: 'Master',
      preset: 'master',
      focalLengthMm: 35,
      position: [0, 1.5, 3],
      target: [0, 1.4, 0],
    },
    keyframeACandidates: [],
    keyframeBCandidates: [],
    videoCandidates: [],
    audioTracks: {},
    status: 'planned',
    ...overrides,
  };
}

test('applyShotDurationPreservingTrimIn keeps non-zero trimInSec and updates trimOutSec', () => {
  const shot = makeShot('shot_01', 1, { durationSec: 4, trimInSec: 1.5, trimOutSec: 5.5 });
  const updated = applyShotDurationPreservingTrimIn(shot, 2.5);
  assert.equal(updated.trimInSec, 1.5);
  assert.equal(updated.trimOutSec, 4.0);
  assert.equal(updated.durationSec, 2.5);
  assert.equal(getEffectiveShotDuration(updated), 2.5);
});

test('applyShotDurationPreservingTrimIn updates plain shots without inventing trimInSec', () => {
  const shot = makeShot('shot_02', 2, { durationSec: 4 });
  const updated = applyShotDurationPreservingTrimIn(shot, 6.0);
  assert.equal(updated.trimInSec, undefined);
  assert.equal(updated.trimOutSec, undefined);
  assert.equal(updated.durationSec, 6.0);
});

test('reorderShotInList swaps neighbors and reindexes 1..N cleanly', () => {
  const list = [makeShot('a', 1), makeShot('b', 2), makeShot('c', 3)];
  const movedEarlier = reorderShotInList(list, 'b', -1);
  assert.ok(movedEarlier);
  assert.deepEqual(
    movedEarlier.map((s) => `${s.id}:${s.index}`),
    ['b:1', 'a:2', 'c:3'],
  );
  assert.equal(reorderShotInList(list, 'a', -1), null);
  assert.equal(reorderShotInList(list, 'c', 1), null);
});

test('clampMuteWindowBounds enforces minimum width and timeline bounds', () => {
  const res = clampMuteWindowBounds(
    { id: 'm1', label: 'Cut', startSec: 16.5, endSec: 18 },
    31.95,
    33,
    32,
  );
  assert.ok(res.startSec >= 0 && res.endSec <= 32);
  assert.ok(Math.round((res.endSec - res.startSec) * 10) / 10 >= MIN_MUTE_WINDOW_SEC);

  const frac = clampMuteWindowBounds({ id: 'm2', label: 'Cut', startSec: 9.9, endSec: 10.5 }, 9.9, 10.5, 10.05);
  assert.ok(frac.endSec <= 10.05, `expected ${frac.endSec} <= 10.05`);

  const tiny = clampMuteWindowBounds({ id: 'm3', label: 'Cut', startSec: 0, endSec: 0.2 }, 0, 0.2, 0.1);
  assert.ok(tiny.endSec <= 0.1, `expected ${tiny.endSec} <= 0.1`);

  const nanSafe = clampMuteWindowBounds(
    { id: 'm4', label: 'Cut', startSec: 1, endSec: 2 },
    Number.NaN,
    Number.POSITIVE_INFINITY,
    10,
  );
  assert.ok(Number.isFinite(nanSafe.startSec) && Number.isFinite(nanSafe.endSec));
  assert.ok(nanSafe.startSec >= 0 && nanSafe.endSec <= 10);
});

test('computeMovedMuteWindow remains draggable when timeline shrinks below old window width', () => {
  const wide = { id: 'm_wide', label: 'Wide', startSec: 1, endSec: 7 };
  const movedRight = computeMovedMuteWindow(wide, 1.5, 4);
  assert.ok(movedRight.endSec <= 4 && movedRight.startSec >= 0);
  assert.ok(movedRight.endSec - movedRight.startSec < 4, 'must not lock to 100% episode mute');
});

test('applyShotDurationPreservingTrimIn clamps trimOutSec to physical source video duration', () => {
  const shot = makeShot('s_trim', 1, {
    trimInSec: 2.0,
    trimOutSec: 4.0,
    durationSec: 2.0,
    videoCandidates: [
      {
        id: 'v1',
        path: '06_动态成片/s1.mp4',
        source: 'flow',
        durationSec: 4.0,
        hasEmbeddedAudio: false,
        createdAt: new Date().toISOString(),
      },
    ],
    activeVideoId: 'v1',
  });

  const extended = applyShotDurationPreservingTrimIn(shot, 6.0);
  assert.equal(extended.trimInSec, 2.0);
  assert.equal(extended.trimOutSec, 4.0);
  assert.equal(extended.durationSec, 2.0);
});

test('reorderShotInList aligns sceneId across scene boundary so StoryboardView stays monotonic', () => {
  const s1 = makeShot('s1', 1, { sceneId: 'sc01' });
  const s2 = makeShot('s2', 2, { sceneId: 'sc01' });
  const s3 = makeShot('s3', 3, { sceneId: 'sc02' });
  const s4 = makeShot('s4', 4, { sceneId: 'sc02' });

  const moved = reorderShotInList([s1, s2, s3, s4], 's3', -1);
  assert.ok(moved);
  const sc01Indices = moved.filter((s) => s.sceneId === 'sc01').map((s) => s.index);
  const sc02Indices = moved.filter((s) => s.sceneId === 'sc02').map((s) => s.index);
  assert.deepEqual(sc01Indices, [1, 2, 3]);
  assert.deepEqual(sc02Indices, [4]);
});
