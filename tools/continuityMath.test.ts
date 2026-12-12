import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateStage180Safety,
  type Stage180LayoutInput,
  type Stage180ShotInput,
} from '../src/shared/continuityMath';
import { compute180DegreeRig } from '../src/shared/presets';
import type { StageActorState, StageCameraRig, Vec3Tuple } from '../src/shared/types';

function actor(characterId: string, position: Vec3Tuple): StageActorState {
  return {
    characterId,
    label: characterId,
    color: '#38bdf8',
    heightCm: 175,
    position,
    bodyYawDeg: 0,
    pose: 'standing_neutral',
    headYawDeg: 0,
    headPitchDeg: 0,
  };
}

const lin = actor('lin', [-0.9, 0, 0]);
const zhao = actor('zhao', [0.9, 0, 0]);

function layout(safeSideSign: 1 | -1, actors = [lin, zhao]): Stage180LayoutInput {
  return { actors, safeSideSign };
}

function mirror(cam: StageCameraRig): StageCameraRig {
  return {
    ...cam,
    id: `${cam.id}_mirror`,
    position: [cam.position[0], cam.position[1], -cam.position[2]],
    target: [cam.target[0], cam.target[1], -cam.target[2]],
  };
}

function shot(cameraRigA: StageCameraRig, extra: Partial<Stage180ShotInput> = {}): Stage180ShotInput {
  return { id: 'shot', sceneId: 'sc01', characterIds: ['lin', 'zhao'], cameraRigA, ...extra };
}

const rigPlus = compute180DegreeRig(lin, zhao, 1);

test('a master solved for safe side +1 is safe and reported on the left (+1) side', () => {
  const result = evaluateStage180Safety(layout(1), null, shot(rigPlus.master, { shotSize: 'WS' }));
  assert.equal(result.side, 'left');
  assert.equal(result.safe, true);
  assert.equal(result.axisFlippedFromPrev, false);
  assert.match(result.summaryZh, /180° 安全/);
});

test('the same camera is flagged when the scene safe side is -1', () => {
  const result = evaluateStage180Safety(layout(-1), null, shot(rigPlus.master));
  assert.equal(result.side, 'left');
  assert.equal(result.safe, false);
  assert.match(result.summaryZh, /错误一侧/);
});

test('cutting from an OTS on one side to a mirrored OTS on the other is an axis flip', () => {
  const prev = shot(rigPlus.otsA, { id: 'prev', focalLengthMm: 50, shotSize: 'MCU' });
  const current = shot(mirror(rigPlus.otsB), { id: 'cur', focalLengthMm: 50, shotSize: 'MCU' });
  const result = evaluateStage180Safety(layout(1), prev, current);
  assert.equal(result.side, 'right');
  assert.equal(result.axisFlippedFromPrev, true);
  assert.equal(result.safe, false);
  assert.match(result.summaryEn, /Crosses the line/);
});

test('OTS-A to OTS-B on the same side keeps the axis', () => {
  const prev = shot(rigPlus.otsA, { focalLengthMm: 50, shotSize: 'MCU' });
  const current = shot(rigPlus.otsB, { focalLengthMm: 50, shotSize: 'MCU' });
  const result = evaluateStage180Safety(layout(1), prev, current);
  assert.equal(result.axisFlippedFromPrev, false);
  assert.equal(result.safe, true);
  assert.equal(result.focalJumpWarning, false);
});

test('a previous shot from another scene never counts as an axis flip', () => {
  const prev = shot(mirror(rigPlus.master), { sceneId: 'sc00' });
  const result = evaluateStage180Safety(layout(1), prev, shot(rigPlus.master));
  assert.equal(result.axisFlippedFromPrev, false);
  assert.equal(result.safe, true);
});

test('a camera sitting on the line of action is a neutral, safe bridge', () => {
  const onAxis: StageCameraRig = { ...rigPlus.master, position: [4, 1.6, 0.05], target: [0, 1.4, 0] };
  const result = evaluateStage180Safety(layout(-1), null, shot(onAxis));
  assert.equal(result.side, 'on_axis');
  assert.equal(result.safe, true);
});

test('a single-actor stage has no line to protect', () => {
  const result = evaluateStage180Safety(layout(1, [lin]), null, shot(rigPlus.master));
  assert.equal(result.side, 'single_actor');
  assert.equal(result.safe, true);
});

test('lens jumps of two or more steps raise a focal warning', () => {
  const prev = shot(rigPlus.master, { focalLengthMm: 16, shotSize: 'EWS' });
  const current = shot(rigPlus.otsA, { focalLengthMm: 85, shotSize: 'CU' });
  const result = evaluateStage180Safety(layout(1), prev, current);
  assert.equal(result.focalJumpWarning, true);
  assert.match(result.summaryZh, /16mm 直跳 85mm/);
});

test('same lens, same size and a tiny re-angle is a 30-degree-rule jump cut', () => {
  const nudged: StageCameraRig = {
    ...rigPlus.master,
    position: [rigPlus.master.position[0] + 0.3, rigPlus.master.position[1], rigPlus.master.position[2]],
  };
  const prev = shot(rigPlus.master, { focalLengthMm: 35, shotSize: 'WS' });
  const current = shot(nudged, { focalLengthMm: 35, shotSize: 'WS' });
  const result = evaluateStage180Safety(layout(1), prev, current);
  assert.equal(result.focalJumpWarning, true);
  assert.equal(result.safe, true);
});

test('the actor pair follows the shot characterIds, not just stage order', () => {
  const extra = actor('extra', [0, 0, -3]);
  const stage = layout(1, [extra, lin, zhao]);
  const result = evaluateStage180Safety(stage, null, shot(rigPlus.master));
  assert.equal(result.side, 'left');
  assert.equal(result.safe, true);
});

test('falls back to the first stage camera and handles a stage with no camera', () => {
  const withCam = evaluateStage180Safety({ ...layout(1), cameras: [rigPlus.master] });
  assert.equal(withCam.side, 'left');
  const empty = evaluateStage180Safety(layout(1));
  assert.equal(empty.safe, true);
  assert.equal(empty.side, 'on_axis');
});

test('evaluation stays far below the 10 ms live-drag budget', () => {
  const prev = shot(rigPlus.otsA, { focalLengthMm: 50, shotSize: 'MCU' });
  const current = shot(rigPlus.otsB, { focalLengthMm: 50, shotSize: 'MCU', cameraRigB: rigPlus.master });
  const runs = 2000;
  const start = performance.now();
  for (let i = 0; i < runs; i += 1) evaluateStage180Safety(layout(1), prev, current);
  const perCallMs = (performance.now() - start) / runs;
  assert.ok(perCallMs < 10, `expected < 10 ms per call, got ${perCallMs.toFixed(4)} ms`);
});
