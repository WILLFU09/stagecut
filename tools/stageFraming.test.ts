import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerspectiveCamera, Vector3 } from 'three';
import { upgradeLegacyCafeMaster } from '../src/client/components/stage3d/poseRigging';
import { ASPECT_SPECS, compute180DegreeRig, computeVerticalFovDeg, frameActorPair, ROOM_PRESETS } from '../src/shared/presets';
import type { StageActorState, StageCameraRig, StageFixture, StageLayout } from '../src/shared/types';

const a: StageActorState = {
  characterId: 'a', label: 'A', heightCm: 178, position: [-1.2, 0, -0.45], bodyYawDeg: 0,
  color: '#38bdf8', pose: 'sitting_upright', headYawDeg: 0, headPitchDeg: 0,
};
const b: StageActorState = { ...a, characterId: 'b', label: 'B', heightCm: 168, position: [-1.2, 0, 0.85], bodyYawDeg: 180 };
const room = ROOM_PRESETS.neon_cafe_booth;
const original = compute180DegreeRig(a, b, 1).master;
const layout: StageLayout = {
  schemaVersion: 1, sceneId: 'sc01', roomPreset: room.id, safeSideSign: 1,
  actors: [a, b], fixtures: room.fixtures, cameras: [original],
};

for (const { ratio, aspectNum } of Object.values(ASPECT_SPECS)) {
  test(`cafe ${ratio}: both faces fit inside the frame, in front of the west window`, () => {
    const rig = compute180DegreeRig(a, b, 1, { ...layout, aspectRatio: ratio }).master;
    const camera = new PerspectiveCamera(computeVerticalFovDeg(35, aspectNum), aspectNum, 0.05, 100);
    camera.position.fromArray(rig.position);
    camera.lookAt(...rig.target);
    camera.updateMatrixWorld();
    assert.ok(rig.position[0] > -3.10 && rig.position[0] < a.position[0]);
    assert.ok(Math.abs(rig.position[2]) < room.dimensions[2] / 2);
    for (const actor of [a, b]) {
      const eye = new Vector3(actor.position[0], actor.heightCm * 0.0072, actor.position[2]).project(camera);
      assert.ok(Math.abs(eye.x) < 0.9 && Math.abs(eye.y) < 0.9 && eye.z > -1 && eye.z < 1);
    }
    assert.deepEqual(upgradeLegacyCafeMaster(original, layout, ratio).position, rig.position);
  });
}

test('a manually aimed camera keeps its composition', () => {
  const manual: StageCameraRig = { ...original, target: [0, 1.3, 0.2] };
  assert.equal(upgradeLegacyCafeMaster(manual, layout, '9:16'), manual);
});

test('a fully enclosed actor yields no clear pair framing', () => {
  const blocker: StageFixture = { ...room.fixtures[0], position: [-1.2, 1.2, -0.45], size: [1, 2, 1], rotationYDeg: 35 };
  assert.equal(frameActorPair(a, b, 1, {
    ...layout, aspectRatio: '9:16', fixtures: [...room.fixtures, blocker],
  }), null);
});
