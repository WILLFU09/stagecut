import {
  ASPECT_SPECS,
  compute180DegreeRig,
  MANNEQUIN_POSES,
  ROOM_PRESETS,
  type AspectRatio,
  type MannequinPoseId,
  type RoomPresetId,
} from '../../../shared/presets';
import {
  SCHEMA_VERSION,
  type CharacterAsset,
  type SeriesBible,
  type ShotItem,
  type StageActorState,
  type StageCameraRig,
  type StageFixture,
  type StageLayout,
  type Vec3Tuple,
} from '../../../shared/types';

export const HEAD_YAW_MIN = -60;
export const HEAD_YAW_MAX = 60;
export const HEAD_PITCH_MIN = -35;
export const HEAD_PITCH_MAX = 35;

const BUILTIN_FIXTURE_PREFIXES = ['ir_', 'cafe_', 'exec_', 'bed_', 'alley_'] as const;

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function round2(val: number): number {
  return Number((Number.isFinite(val) ? val : 0).toFixed(2));
}

export function round3(val: number): number {
  return Number((Number.isFinite(val) ? val : 0).toFixed(3));
}

export function normalizeAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a === -180) a = 180;
  return round2(a);
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpVec3(a: Vec3Tuple, b: Vec3Tuple, t: number): Vec3Tuple {
  return [
    round3(lerp(a[0], b[0], t)),
    round3(lerp(a[1], b[1], t)),
    round3(lerp(a[2], b[2], t)),
  ];
}

export function interpolateCameraRig(
  rigA: StageCameraRig,
  rigB: StageCameraRig,
  tRaw: number,
): StageCameraRig {
  // Smoothstep easing for cinematic camera preview
  const tClamped = clamp(tRaw, 0, 1);
  const t = tClamped * tClamped * (3 - 2 * tClamped);
  const rollA = rigA.rollDeg ?? 0;
  const rollB = rigB.rollDeg ?? 0;
  return {
    ...rigA,
    position: lerpVec3(rigA.position, rigB.position, t),
    target: lerpVec3(rigA.target, rigB.target, t),
    rollDeg: round2(lerp(rollA, rollB, t)),
    focalLengthMm: t < 0.5 ? rigA.focalLengthMm : rigB.focalLengthMm,
  };
}

/**
 * Safely checks whether the current browser / headless environment can create a WebGL context.
 */
export function detectWebGLSupport(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('experimental-webgl');
    return Boolean(gl);
  } catch {
    return false;
  }
}

export function isBuiltinPresetFixtureId(fixtureId: string): boolean {
  return BUILTIN_FIXTURE_PREFIXES.some((prefix) => fixtureId.startsWith(prefix));
}

/**
 * Merges the active room preset's canonical fixtures with any user-custom fixtures in `stageLayout`,
 * eliminating duplicate IDs (no Z-fighting) and dropping stale fixtures from previously active room presets.
 */
export function mergeRoomFixtures(
  roomPreset: RoomPresetId,
  layoutFixtures: readonly StageFixture[],
): StageFixture[] {
  const presetSpec = ROOM_PRESETS[roomPreset] ?? ROOM_PRESETS.interrogation_room;
  const overrideMap = new Map<string, StageFixture>();
  const customList: StageFixture[] = [];
  const presetIds = new Set(presetSpec.fixtures.map((f) => f.id));

  for (const fix of layoutFixtures) {
    if (presetIds.has(fix.id)) {
      overrideMap.set(fix.id, fix);
    } else if (!isBuiltinPresetFixtureId(fix.id)) {
      customList.push(fix);
    }
  }

  const mergedPreset = presetSpec.fixtures.map((base) => overrideMap.get(base.id) ?? base);
  return [...mergedPreset, ...customList];
}

export function swapRoomPresetFixtures(
  nextPreset: RoomPresetId,
  currentFixtures: readonly StageFixture[],
): StageFixture[] {
  const customOnly = currentFixtures.filter((f) => !isBuiltinPresetFixtureId(f.id));
  return [...ROOM_PRESETS[nextPreset].fixtures, ...customOnly];
}

export function getActorEyeWorldPosition(actor: StageActorState): Vec3Tuple {
  const heightM = clamp(actor.heightCm / 100, 1.2, 2.3);
  const poseSpec = MANNEQUIN_POSES[actor.pose] ?? MANNEQUIN_POSES.standing_neutral;
  return [
    actor.position[0],
    round3(actor.position[1] + heightM * poseSpec.eyeHeightFactor),
    actor.position[2],
  ];
}

/**
 * Computes natural body + head orientation so `observer` looks directly at `partner`'s eyes.
 * Local forward of the mannequin is +Z (`bodyYawDeg = 0` faces +Z, `+90` faces +X).
 */
export function computeLookAtPartnerAngles(
  observer: StageActorState,
  partner: StageActorState,
): { bodyYawDeg: number; headYawDeg: number; headPitchDeg: number; lookAtTarget: Vec3Tuple } {
  const obsEye = getActorEyeWorldPosition(observer);
  const tgtEye = getActorEyeWorldPosition(partner);

  const dx = tgtEye[0] - obsEye[0];
  const dy = tgtEye[1] - obsEye[1];
  const dz = tgtEye[2] - obsEye[2];
  const horizDist = Math.hypot(dx, dz);

  if (horizDist < 0.05) {
    return {
      bodyYawDeg: observer.bodyYawDeg,
      headYawDeg: 0,
      headPitchDeg: 0,
      lookAtTarget: tgtEye,
    };
  }

  // World yaw where (0, 0, 1) has yaw 0 and (+1, 0, 0) has yaw +90
  const worldTargetYawDeg = radToDeg(Math.atan2(dx, dz));
  let bodyYawDeg = normalizeAngleDeg(observer.bodyYawDeg);
  let deltaYaw = normalizeAngleDeg(worldTargetYawDeg - bodyYawDeg);

  // If partner is outside comfortable neck range (-60..+60), turn the body partially toward partner
  if (Math.abs(deltaYaw) > HEAD_YAW_MAX) {
    const excess = deltaYaw > 0 ? deltaYaw - 35 : deltaYaw + 35;
    bodyYawDeg = normalizeAngleDeg(bodyYawDeg + excess);
    deltaYaw = normalizeAngleDeg(worldTargetYawDeg - bodyYawDeg);
  }

  const headYawDeg = round2(clamp(deltaYaw, HEAD_YAW_MIN, HEAD_YAW_MAX));
  // Positive pitch in MANNEQUIN_POSES tilts chin down (+X rotation of +Z forward moves Y negative),
  // negative pitch tilts chin up toward higher targets.
  const rawPitchDeg = radToDeg(Math.atan2(-dy, horizDist));
  const headPitchDeg = round2(clamp(rawPitchDeg, HEAD_PITCH_MIN, HEAD_PITCH_MAX));

  return {
    bodyYawDeg,
    headYawDeg,
    headPitchDeg,
    lookAtTarget: tgtEye,
  };
}

export interface Axis180Geometry {
  actorA: StageActorState;
  actorB: StageActorState;
  midpoint: Vec3Tuple;
  axisDir: Vec3Tuple;
  safeNormal: Vec3Tuple;
  extendedStart: Vec3Tuple;
  extendedEnd: Vec3Tuple;
  isDegenerateClose: boolean;
}

export function computeAxis180Geometry(
  actorA: StageActorState,
  actorB: StageActorState,
  safeSideSign: 1 | -1,
): Axis180Geometry {
  const ax = actorA.position[0];
  const az = actorA.position[2];
  const bx = actorB.position[0];
  const bz = actorB.position[2];

  let dx = bx - ax;
  let dz = bz - az;
  const dist = Math.hypot(dx, dz);
  const isDegenerateClose = dist < 0.3;

  if (dist < 0.001) {
    dx = 1;
    dz = 0;
  } else {
    dx /= dist;
    dz /= dist;
  }

  const sign = safeSideSign === -1 ? -1 : 1;
  const nx = sign * -dz;
  const nz = sign * dx;
  const midX = (ax + bx) * 0.5;
  const midZ = (az + bz) * 0.5;
  const halfSpan = Math.max(3.6, dist * 0.5 + 2.2);

  return {
    actorA,
    actorB,
    midpoint: [round3(midX), 0.02, round3(midZ)],
    axisDir: [round3(dx), 0, round3(dz)],
    safeNormal: [round3(nx), 0, round3(nz)],
    extendedStart: [round3(midX - dx * halfSpan), 0.02, round3(midZ - dz * halfSpan)],
    extendedEnd: [round3(midX + dx * halfSpan), 0.02, round3(midZ + dz * halfSpan)],
    isDegenerateClose,
  };
}

/**
 * Returns true if `cameraPosition` crosses the 180-degree Line of Action into the violation half-plane.
 */
export function isCameraCrossing180Axis(
  cameraPosition: Vec3Tuple,
  axis: Axis180Geometry | null,
): boolean {
  if (!axis) return false;
  const relX = cameraPosition[0] - axis.midpoint[0];
  const relZ = cameraPosition[2] - axis.midpoint[2];
  const signedDist = relX * axis.safeNormal[0] + relZ * axis.safeNormal[2];
  return signedDist < -0.05;
}

/**
 * Synthesizes a cinematic Frame B camera rig (gentle dolly push-in + subtle lateral parallax)
 * from Frame A when switching to `start_end` mode without an existing `cameraRigB`.
 */
export function createDefaultRigBFromRigA(rigA: StageCameraRig): StageCameraRig {
  const vx = rigA.target[0] - rigA.position[0];
  const vy = rigA.target[1] - rigA.position[1];
  const vz = rigA.target[2] - rigA.position[2];
  const dist = Math.hypot(vx, vy, vz);

  if (dist < 0.25) {
    return {
      ...rigA,
      id: `${rigA.id}_b`,
      name: `${rigA.name} ➔ B`,
      position: [
        round3(rigA.position[0] + 0.2),
        round3(rigA.position[1] + 0.04),
        round3(rigA.position[2] - 0.35),
      ],
    };
  }

  // Right vector in XZ plane: forward × up = (vx, 0, vz) × (0, 1, 0) = (-vz, 0, vx)
  const horiz = Math.hypot(vx, vz) || 1;
  const rx = -vz / horiz;
  const rz = vx / horiz;
  const pushFactor = 0.26;
  const lateralOffset = 0.18;

  return {
    ...rigA,
    id: `${rigA.id}_b`,
    name: `${rigA.name} ➔ Frame B`,
    position: [
      round3(rigA.position[0] + vx * pushFactor + rx * lateralOffset),
      round3(rigA.position[1] + vy * (pushFactor * 0.5) + 0.03),
      round3(rigA.position[2] + vz * pushFactor + rz * lateralOffset),
    ],
    target: [
      round3(rigA.target[0]),
      round3(rigA.target[1] + 0.02),
      round3(rigA.target[2]),
    ],
  };
}

export function createActorFromCharacter(
  char: CharacterAsset,
  index: number,
  preferredPose: MannequinPoseId = 'standing_neutral',
): StageActorState {
  const poseSpec = MANNEQUIN_POSES[preferredPose];
  const xOffset = index === 0 ? -0.85 : index === 1 ? 0.85 : (index - 1) * 0.75;
  const zOffset = index >= 2 ? 0.65 : 0;
  const yaw = index === 0 ? 90 : index === 1 ? -90 : 180;
  return {
    characterId: char.id,
    variantId: char.variants[0]?.id,
    label: char.name,
    color: char.mannequinColor || (index % 2 === 0 ? '#38bdf8' : '#f472b6'),
    heightCm: clamp(char.heightCm || 175, 130, 220),
    position: [round2(xOffset), 0, round2(zOffset)],
    bodyYawDeg: yaw,
    pose: preferredPose,
    headYawDeg: poseSpec.defaultHeadYawDeg ?? 0,
    headPitchDeg: poseSpec.defaultHeadPitchDeg ?? 0,
  };
}

export function hasSameFraming(a: StageCameraRig, b: StageCameraRig): boolean {
  return a.focalLengthMm === b.focalLengthMm && (a.rollDeg ?? 0) === (b.rollDeg ?? 0) &&
    a.position.every((v, i) => Math.abs(v - b.position[i]) < 0.0005) &&
    a.target.every((v, i) => Math.abs(v - b.target[i]) < 0.0005);
}

export function upgradeLegacyCafeMaster(
  rig: StageCameraRig,
  layout: StageLayout,
  aspectRatio: AspectRatio,
): StageCameraRig {
  if (layout.roomPreset !== 'neon_cafe_booth' || rig.preset !== 'master' ||
      rig.focalLengthMm !== 35 || rig.rollDeg || layout.actors.length < 2) return rig;
  const [a, b] = layout.actors;
  const framed = compute180DegreeRig(a, b, layout.safeSideSign, { ...layout, aspectRatio }).master;
  if (hasSameFraming(rig, framed)) return rig;
  // Only migrate a generated preset, including a preset saved before a change of aspect ratio.
  const legacy = compute180DegreeRig(a, b, layout.safeSideSign).master;
  const isGenerated = hasSameFraming(rig, legacy) || Object.values(ASPECT_SPECS).some(({ ratio }) =>
    ratio !== aspectRatio && hasSameFraming(rig, compute180DegreeRig(a, b, layout.safeSideSign, { ...layout, aspectRatio: ratio }).master),
  );
  if (!isGenerated) return rig;
  return { ...rig, position: framed.position, target: framed.target };
}

/** Initialize missing cast and presets without replacing manually authored scene data. */
export function ensureInitializedStageLayout(
  stageLayout: StageLayout,
  bible: SeriesBible,
  shot: ShotItem,
  aspectRatio: AspectRatio,
): StageLayout {
  const matchedLoc = bible.locations.find((loc) => loc.id === shot.locationId);
  const effectivePreset: RoomPresetId =
    stageLayout.actors.length === 0 && matchedLoc
      ? matchedLoc.roomPreset
      : stageLayout.roomPreset;

  const mergedFixtures = mergeRoomFixtures(
    effectivePreset,
    matchedLoc?.customFixtures?.length
      ? [...stageLayout.fixtures, ...matchedLoc.customFixtures]
      : stageLayout.fixtures,
  );

  if (stageLayout.actors.length > 0) {
    const layout = { ...stageLayout, fixtures: mergedFixtures };
    return {
      ...layout,
      schemaVersion: SCHEMA_VERSION,
      cameras: layout.cameras.map((cam) => upgradeLegacyCafeMaster(cam, layout, aspectRatio)),
    };
  }

  // Pick cast from shot.characterIds, falling back to first two bible characters
  const castChars: CharacterAsset[] = [];
  for (const cid of shot.characterIds) {
    const found = bible.characters.find((c) => c.id === cid);
    if (found && !castChars.some((x) => x.id === found.id)) {
      castChars.push(found);
    }
  }
  if (castChars.length === 0) {
    castChars.push(...bible.characters.slice(0, 2));
  }

  const defaultSitting =
    effectivePreset === 'interrogation_room' || effectivePreset === 'neon_cafe_booth';
  const actors = castChars.map((c, idx) =>
    createActorFromCharacter(c, idx, defaultSitting ? 'sitting_upright' : 'standing_neutral'),
  );

  let cameras = stageLayout.cameras;
  if (cameras.length === 0 && actors.length >= 2) {
    cameras = compute180DegreeRig(actors[0], actors[1], stageLayout.safeSideSign, {
      roomPreset: effectivePreset, fixtures: mergedFixtures, aspectRatio,
    }).cameras;
  } else if (cameras.length === 0) {
    cameras = [shot.cameraRigA];
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    sceneId: stageLayout.sceneId || shot.sceneId || 'sc01',
    roomPreset: effectivePreset,
    safeSideSign: stageLayout.safeSideSign,
    actors,
    fixtures: mergedFixtures,
    cameras,
  };
}

/**
 * Scales a captured source `<canvas>` into an exact even-dimension PNG DataURL matching
 * `ASPECT_SPECS[aspectRatio].previewWidth × previewHeight` (e.g. 1280×720, 720×1280, 1434×600).
 */
export function exportCanvasToAspectPngDataUrl(
  sourceCanvas: HTMLCanvasElement,
  aspectRatio: AspectRatio,
): string {
  const spec = ASPECT_SPECS[aspectRatio] ?? ASPECT_SPECS['16:9'];
  // Guarantee even integer dimensions
  const outW = spec.previewWidth - (spec.previewWidth % 2);
  const outH = spec.previewHeight - (spec.previewHeight % 2);

  const offscreen = document.createElement('canvas');
  offscreen.width = outW;
  offscreen.height = outH;
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    return sourceCanvas.toDataURL('image/png');
  }

  ctx.fillStyle = '#0b101b';
  ctx.fillRect(0, 0, outW, outH);

  const srcW = sourceCanvas.width || outW;
  const srcH = sourceCanvas.height || outH;
  const srcAspect = srcW / srcH;
  const dstAspect = outW / outH;

  // Center-crop / cover fit (they already share aspectNum, so crop is < 1px rounding)
  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  if (Math.abs(srcAspect - dstAspect) > 0.005) {
    if (srcAspect > dstAspect) {
      sw = srcH * dstAspect;
      sx = (srcW - sw) * 0.5;
    } else {
      sh = srcW / dstAspect;
      sy = (srcH - sh) * 0.5;
    }
  }

  ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
  return offscreen.toDataURL('image/png');
}

export function waitAnimationFrames(count = 2): Promise<void> {
  return new Promise((resolve) => {
    let remaining = Math.max(1, count);
    const step = (): void => {
      remaining -= 1;
      if (remaining <= 0) {
        resolve();
      } else {
        window.requestAnimationFrame(step);
      }
    };
    window.requestAnimationFrame(step);
  });
}
