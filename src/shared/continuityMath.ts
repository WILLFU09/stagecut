/**
 * StageCut v3 — deterministic, dependency-free 180° Line-of-Action evaluator.
 *
 * Runs in well under 10 ms (pure arithmetic over a handful of actors/cameras) so the
 * Gate 2 timeline and the 3D stage can flag axis flips live while a camera is dragged.
 *
 * Side convention matches `compute180DegreeRig` in `presets.ts`: for the A→B line in the
 * XZ plane, the signed cross product
 *   s = (xB − xA)(zC − zA) − (zB − zA)(xC − xA)
 * is positive on the `safeSideSign = +1` side (reported as `'left'`) and negative on the
 * `safeSideSign = −1` side (`'right'`).
 */
import type {
  FocalLengthMm,
  ShotItem,
  ShotSize,
  StageActorState,
  StageCameraRig,
  StageLayout,
  Vec3Tuple,
} from './types';

export type Stage180Side = 'left' | 'right' | 'on_axis' | 'single_actor';

export interface Stage180Evaluation {
  safe: boolean;
  side: Stage180Side;
  axisFlippedFromPrev: boolean;
  focalJumpWarning: boolean;
  summaryZh: string;
  summaryEn: string;
}

export type Stage180LayoutInput = Pick<StageLayout, 'actors' | 'safeSideSign'> &
  Partial<Pick<StageLayout, 'cameras'>>;

export type Stage180ShotInput = Pick<ShotItem, 'cameraRigA'> &
  Partial<Pick<ShotItem, 'id' | 'sceneId' | 'characterIds' | 'cameraRigB' | 'focalLengthMm' | 'shotSize'>>;

/** Perpendicular distance (metres) inside which a camera counts as sitting on the line. */
export const ON_AXIS_TOLERANCE_M = 0.15;
/** Classic 30-degree rule: smaller re-angles on the same lens read as a jump cut. */
export const JUMP_CUT_MIN_ANGLE_DEG = 30;

const FOCAL_STEPS: readonly FocalLengthMm[] = [16, 35, 50, 85];

interface ActorPair {
  a: StageActorState;
  b: StageActorState;
}

function pickActorPair(layout: Stage180LayoutInput, shot?: Stage180ShotInput): ActorPair | null {
  const actors = layout.actors;
  if (actors.length < 2) return null;
  const wanted = shot?.characterIds ?? [];
  if (wanted.length >= 2) {
    const matched = wanted
      .map((id) => actors.find((actor) => actor.characterId === id))
      .filter((actor): actor is StageActorState => actor !== undefined);
    if (matched.length >= 2) return { a: matched[0]!, b: matched[1]! };
  }
  return { a: actors[0]!, b: actors[1]! };
}

/** Signed perpendicular distance of `point` from the A→B line (positive = `safeSideSign +1`). */
export function signedLineDistance(pair: ActorPair, point: Vec3Tuple): number {
  const ax = pair.a.position[0];
  const az = pair.a.position[2];
  const dx = pair.b.position[0] - ax;
  const dz = pair.b.position[2] - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return 0;
  return (dx * (point[2] - az) - dz * (point[0] - ax)) / len;
}

function sideOf(pair: ActorPair, cam: StageCameraRig): Exclude<Stage180Side, 'single_actor'> {
  const d = signedLineDistance(pair, cam.position);
  if (Math.abs(d) <= ON_AXIS_TOLERANCE_M) return 'on_axis';
  return d > 0 ? 'left' : 'right';
}

function sideSign(side: Stage180Side): 1 | -1 | 0 {
  return side === 'left' ? 1 : side === 'right' ? -1 : 0;
}

function viewAngleDeg(pair: ActorPair, prevCam: StageCameraRig, cam: StageCameraRig): number {
  const mx = (pair.a.position[0] + pair.b.position[0]) / 2;
  const mz = (pair.a.position[2] + pair.b.position[2]) / 2;
  const ux = prevCam.position[0] - mx;
  const uz = prevCam.position[2] - mz;
  const vx = cam.position[0] - mx;
  const vz = cam.position[2] - mz;
  const lu = Math.hypot(ux, uz);
  const lv = Math.hypot(vx, vz);
  if (lu < 1e-6 || lv < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, (ux * vx + uz * vz) / (lu * lv)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function focalOf(shot: Stage180ShotInput): FocalLengthMm {
  return shot.focalLengthMm ?? shot.cameraRigA.focalLengthMm;
}

function focalStepGap(a: FocalLengthMm, b: FocalLengthMm): number {
  return Math.abs(FOCAL_STEPS.indexOf(a) - FOCAL_STEPS.indexOf(b));
}

function sameShotSize(a?: ShotSize, b?: ShotSize): boolean {
  return a !== undefined && a === b;
}

const SIDE_LABEL_ZH: Record<Stage180Side, string> = {
  left: '安全侧 +1',
  right: '安全侧 −1',
  on_axis: '轴线上（中性机位）',
  single_actor: '单人镜头（无轴线）',
};

/**
 * Evaluates the current shot's camera against the scene's line of action and the previous
 * shot in the same scene. With no `currentShot`, the first stage camera is evaluated.
 */
export function evaluateStage180Safety(
  stageLayout: Stage180LayoutInput,
  prevShot?: Stage180ShotInput | null,
  currentShot?: Stage180ShotInput | null,
): Stage180Evaluation {
  const pair = pickActorPair(stageLayout, currentShot ?? undefined);
  const camA = currentShot?.cameraRigA ?? stageLayout.cameras?.[0];

  if (!pair) {
    return {
      safe: true,
      side: 'single_actor',
      axisFlippedFromPrev: false,
      focalJumpWarning: false,
      summaryZh: '单人或空场：无需 180° 轴线约束。',
      summaryEn: 'Single actor or empty stage: no 180° line to protect.',
    };
  }
  if (!camA) {
    return {
      safe: true,
      side: 'on_axis',
      axisFlippedFromPrev: false,
      focalJumpWarning: false,
      summaryZh: '尚未放置机位，暂无法评估 180° 轴线。',
      summaryEn: 'No camera placed yet; nothing to evaluate.',
    };
  }

  const side = sideOf(pair, camA);
  const safeSign = stageLayout.safeSideSign === -1 ? -1 : 1;
  const onSafeSide = side === 'on_axis' || sideSign(side) === safeSign;

  const prevComparable =
    prevShot &&
    (prevShot.sceneId === undefined ||
      currentShot?.sceneId === undefined ||
      prevShot.sceneId === currentShot.sceneId)
      ? prevShot
      : null;

  let axisFlippedFromPrev = false;
  let focalJumpWarning = false;
  const notesZh: string[] = [];
  const notesEn: string[] = [];

  if (prevComparable) {
    // The previous shot hands over from where it ends (Frame B camera for A→B moves).
    const prevEndCam = prevComparable.cameraRigB ?? prevComparable.cameraRigA;
    const prevSide = sideOf(pair, prevEndCam);
    const ps = sideSign(prevSide);
    const cs = sideSign(side);
    axisFlippedFromPrev = ps !== 0 && cs !== 0 && ps !== cs;
    if (axisFlippedFromPrev) {
      notesZh.push('与上一镜分处轴线两侧（越轴跳切），请把机位移回上一镜同侧，或插入轴线上中性镜头过渡。');
      notesEn.push('Crosses the line versus the previous shot; move back to its side or bridge with a neutral on-axis shot.');
    }

    const prevFocal = focalOf(prevComparable);
    const curFocal = currentShot ? focalOf(currentShot) : camA.focalLengthMm;
    if (focalStepGap(prevFocal, curFocal) >= 2) {
      focalJumpWarning = true;
      notesZh.push(`焦段从 ${prevFocal}mm 直跳 ${curFocal}mm，跨度过大，建议加一档过渡焦段。`);
      notesEn.push(`Lens jumps ${prevFocal}mm → ${curFocal}mm; add an intermediate focal length.`);
    } else if (
      prevFocal === curFocal &&
      sameShotSize(prevComparable.shotSize, currentShot?.shotSize) &&
      viewAngleDeg(pair, prevComparable.cameraRigA, camA) < JUMP_CUT_MIN_ANGLE_DEG
    ) {
      focalJumpWarning = true;
      notesZh.push('同焦段同景别且机位夹角不足 30°，会产生跳切感，请改变景别或加大机位角度。');
      notesEn.push('Same lens and size with under 30° re-angle reads as a jump cut; change size or angle.');
    }
  }

  if (!onSafeSide) {
    notesZh.unshift(`机位位于轴线错误一侧（场景安全侧为 ${safeSign > 0 ? '+1' : '−1'}），请镜像到对侧。`);
    notesEn.unshift(`Camera is on the wrong side of the line (scene safe side ${safeSign > 0 ? '+1' : '-1'}); mirror it across.`);
  }

  if (currentShot?.cameraRigB) {
    const endSide = sideOf(pair, currentShot.cameraRigB);
    const es = sideSign(endSide);
    const cs = sideSign(side);
    if (es !== 0 && cs !== 0 && es !== cs) {
      notesZh.push('本镜 A→B 运镜连续穿越轴线，下一镜需沿用结束侧。');
      notesEn.push('This A→B move crosses the line continuously; the next shot must stay on the end side.');
    }
  }

  const safe = onSafeSide && !axisFlippedFromPrev;
  const headZh = `${safe ? '✓ 180° 安全' : '⚠ 越轴风险'}：${SIDE_LABEL_ZH[side]}`;
  const headEn = `${safe ? '180° safe' : '180° risk'}: ${side}`;

  return {
    safe,
    side,
    axisFlippedFromPrev,
    focalJumpWarning,
    summaryZh: notesZh.length > 0 ? `${headZh}。${notesZh.join(' ')}` : `${headZh}。`,
    summaryEn: notesEn.length > 0 ? `${headEn}. ${notesEn.join(' ')}` : `${headEn}.`,
  };
}
