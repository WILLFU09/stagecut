import React, { useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import {
  ASPECT_SPECS,
  computeVerticalFovDeg,
  MANNEQUIN_POSES,
  ROOM_PRESETS,
  type AspectRatio,
  type RoomPresetId,
} from '../../../shared/presets';
import type {
  InterpolationMode,
  StageActorState,
  StageCameraRig,
  StageFixture,
  Vec3Tuple,
} from '../../../shared/types';
import type { Locale } from '../../i18n';
import {
  clamp,
  degToRad,
  mergeRoomFixtures,
  round2,
  type Axis180Geometry,
} from './poseRigging';
import { getStage3DText } from './stage3dI18n';

// ============================================================================
// Left Fallback: Interactive 2D Top-Down God's-Eye Sandbox Canvas
// ============================================================================

export interface FallbackSandbox2DProps {
  roomPreset: RoomPresetId;
  fixtures: readonly StageFixture[];
  actors: readonly StageActorState[];
  selectedActorId: string | null;
  cameraRigA: StageCameraRig;
  cameraRigB?: StageCameraRig;
  interpolationMode: InterpolationMode;
  activeSlot: 'A' | 'B';
  axisGeometry: Axis180Geometry | null;
  showAxis180: boolean;
  aspectNum: number;
  lang: Locale;
  onSelectActor: (characterId: string) => void;
  onMoveActorXZ: (characterId: string, nextX: number, nextZ: number) => void;
}

export const FallbackSandbox2D: React.FC<FallbackSandbox2DProps> = ({
  roomPreset,
  fixtures,
  actors,
  selectedActorId,
  cameraRigA,
  cameraRigB,
  interpolationMode,
  activeSlot,
  axisGeometry,
  showAxis180,
  aspectNum,
  lang,
  onSelectActor,
  onMoveActorXZ,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const draggingActorRef = useRef<string | null>(null);
  const spec = ROOM_PRESETS[roomPreset] ?? ROOM_PRESETS.interrogation_room;
  const txt = getStage3DText(lang);

  const worldToScreen = useCallback(
    (wx: number, wz: number, w: number, h: number): [number, number, number] => {
      const span = Math.max(spec.dimensions[0], spec.dimensions[2]) + 3.2;
      const scale = Math.min(w, h) / span;
      return [w * 0.5 + wx * scale, h * 0.5 + wz * scale, scale];
    },
    [spec.dimensions],
  );

  const screenToWorld = useCallback(
    (sx: number, sy: number, w: number, h: number): [number, number] => {
      const span = Math.max(spec.dimensions[0], spec.dimensions[2]) + 3.2;
      const scale = Math.min(w, h) / span;
      return [round2((sx - w * 0.5) / scale), round2((sy - h * 0.5) / scale)];
    },
    [spec.dimensions],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, w, h);

    const [cx, cz, scale] = worldToScreen(0, 0, w, h);
    const rw = spec.dimensions[0] * scale;
    const rd = spec.dimensions[2] * scale;

    // Room floor
    ctx.fillStyle = spec.floorColor;
    ctx.fillRect(cx - rw * 0.5, cz - rd * 0.5, rw, rd);

    // Metric grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    const halfGrid = 5;
    for (let g = -halfGrid; g <= halfGrid; g += 1) {
      const [gx] = worldToScreen(g, 0, w, h);
      const [, gz] = worldToScreen(0, g, w, h);
      ctx.beginPath();
      ctx.moveTo(gx, cz - rd * 0.5);
      ctx.lineTo(gx, cz + rd * 0.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - rw * 0.5, gz);
      ctx.lineTo(cx + rw * 0.5, gz);
      ctx.stroke();
    }

    // Room border walls
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(cx - rw * 0.5, cz - rd * 0.5, rw, rd);

    // 180° Line of Action & Safe Half-Plane
    if (showAxis180 && axisGeometry) {
      const [sx1, sz1] = worldToScreen(
        axisGeometry.extendedStart[0],
        axisGeometry.extendedStart[2],
        w,
        h,
      );
      const [sx2, sz2] = worldToScreen(
        axisGeometry.extendedEnd[0],
        axisGeometry.extendedEnd[2],
        w,
        h,
      );
      const [mx, mz] = worldToScreen(axisGeometry.midpoint[0], axisGeometry.midpoint[2], w, h);

      ctx.save();
      ctx.strokeStyle = '#34d399';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(sx1, sz1);
      ctx.lineTo(sx2, sz2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Safe normal arrow
      const nx = mx + axisGeometry.safeNormal[0] * scale * 1.1;
      const nz = mz + axisGeometry.safeNormal[2] * scale * 1.1;
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.75)';
      ctx.beginPath();
      ctx.moveTo(mx, mz);
      ctx.lineTo(nx, nz);
      ctx.stroke();
      ctx.fillStyle = '#34d399';
      ctx.font = '600 11px sans-serif';
      ctx.fillText(txt.axisSafeZone, nx - 36, nz - 6);
      ctx.restore();
    }

    // Fixtures
    const activeFixtures = mergeRoomFixtures(roomPreset, fixtures);
    for (const fix of activeFixtures) {
      const [fx, fz] = worldToScreen(fix.position[0], fix.position[2], w, h);
      const fw = Math.max(6, fix.size[0] * scale);
      const fd = Math.max(6, fix.size[2] * scale);
      ctx.save();
      ctx.translate(fx, fz);
      ctx.rotate(degToRad(fix.rotationYDeg ?? 0));
      ctx.fillStyle = fix.emissive || fix.color;
      ctx.globalAlpha = 0.82;
      ctx.fillRect(-fw * 0.5, -fd * 0.5, fw, fd);
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(-fw * 0.5, -fd * 0.5, fw, fd);
      ctx.restore();
    }

    // Helper to draw camera frustum cone in 2D XZ
    const drawCam2D = (rig: StageCameraRig, color: string, tag: string, isActive: boolean): void => {
      const [px, pz] = worldToScreen(rig.position[0], rig.position[2], w, h);
      const [tx, tz] = worldToScreen(rig.target[0], rig.target[2], w, h);
      const angle = Math.atan2(tz - pz, tx - px);
      const vFov = degToRad(computeVerticalFovDeg(rig.focalLengthMm, aspectNum));
      const hFov = 2 * Math.atan(Math.tan(vFov * 0.5) * aspectNum);
      const coneR = scale * 1.35;

      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = isActive ? 0.16 : 0.08;
      ctx.beginPath();
      ctx.moveTo(px, pz);
      ctx.lineTo(px + Math.cos(angle - hFov * 0.5) * coneR, pz + Math.sin(angle - hFov * 0.5) * coneR);
      ctx.lineTo(px + Math.cos(angle + hFov * 0.5) * coneR, pz + Math.sin(angle + hFov * 0.5) * coneR);
      ctx.closePath();
      ctx.fill();

      ctx.globalAlpha = 0.95;
      ctx.strokeStyle = color;
      ctx.lineWidth = isActive ? 2 : 1.3;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(px, pz, 6, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.font = '700 11px sans-serif';
      ctx.fillText(`${tag} (${rig.focalLengthMm}mm)`, px + 9, pz + 4);
      ctx.restore();
    };

    drawCam2D(
      cameraRigA,
      '#22d3ee',
      interpolationMode === 'start_end' ? txt.frustumStartA : txt.frustumCurrentCam,
      activeSlot === 'A' || interpolationMode === 'single',
    );
    if (interpolationMode === 'start_end' && cameraRigB) {
      drawCam2D(cameraRigB, '#fbbf24', txt.frustumEndB, activeSlot === 'B');
      const [ax, az] = worldToScreen(cameraRigA.position[0], cameraRigA.position[2], w, h);
      const [bx, bz] = worldToScreen(cameraRigB.position[0], cameraRigB.position[2], w, h);
      ctx.save();
      ctx.strokeStyle = '#fbbf24';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(bx, bz);
      ctx.stroke();
      ctx.restore();
    }

    // Actors
    for (const actor of actors) {
      const [ax, az] = worldToScreen(actor.position[0], actor.position[2], w, h);
      const r = Math.max(11, scale * 0.28);
      const isSel = actor.characterId === selectedActorId;
      // Forward +Z with bodyYawDeg: dx = sin(yaw), dz = cos(yaw)
      const bodyRad = degToRad(actor.bodyYawDeg);
      const gazeRad = degToRad(actor.bodyYawDeg + actor.headYawDeg);

      ctx.save();
      // Gaze ray
      ctx.strokeStyle = isSel ? '#fde047' : actor.color;
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(ax + Math.sin(gazeRad) * scale * 1.6, az + Math.cos(gazeRad) * scale * 1.6);
      ctx.stroke();
      ctx.setLineDash([]);

      // Body circle
      ctx.beginPath();
      ctx.arc(ax, az, r, 0, Math.PI * 2);
      ctx.fillStyle = actor.color;
      ctx.fill();
      ctx.lineWidth = isSel ? 3 : 1.5;
      ctx.strokeStyle = isSel ? '#ffffff' : '#0f172a';
      ctx.stroke();

      // Body facing nose tick
      ctx.beginPath();
      ctx.moveTo(ax, az);
      ctx.lineTo(ax + Math.sin(bodyRad) * (r + 6), az + Math.cos(bodyRad) * (r + 6));
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.font = '600 12px sans-serif';
      ctx.fillText(actor.label, ax - r, az - r - 6);
      ctx.restore();
    }

    // Compass Labels
    ctx.fillStyle = '#38bdf8';
    ctx.font = '700 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(txt.compassN, cx, 18);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(txt.compassS, cx, h - 8);
    ctx.fillText(txt.compassW, 34, cz + 4);
    ctx.fillText(txt.compassE, w - 34, cz + 4);
  }, [
    roomPreset,
    fixtures,
    actors,
    selectedActorId,
    cameraRigA,
    cameraRigB,
    interpolationMode,
    activeSlot,
    axisGeometry,
    showAxis180,
    aspectNum,
    spec,
    txt,
    worldToScreen,
  ]);

  const getPointerCoords = (ev: React.PointerEvent<HTMLCanvasElement>): [number, number] => {
    const canvas = canvasRef.current;
    if (!canvas) return [0, 0];
    const rect = canvas.getBoundingClientRect();
    const sx = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * canvas.width;
    const sy = ((ev.clientY - rect.top) / Math.max(1, rect.height)) * canvas.height;
    return [sx, sy];
  };

  const handlePointerDown = (ev: React.PointerEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const [sx, sy] = getPointerCoords(ev);
    for (const actor of actors) {
      const [ax, az, scale] = worldToScreen(
        actor.position[0],
        actor.position[2],
        canvas.width,
        canvas.height,
      );
      if (Math.hypot(sx - ax, sy - az) <= Math.max(16, scale * 0.36)) {
        onSelectActor(actor.characterId);
        draggingActorRef.current = actor.characterId;
        ev.currentTarget.setPointerCapture(ev.pointerId);
        return;
      }
    }
  };

  const handlePointerMove = (ev: React.PointerEvent<HTMLCanvasElement>): void => {
    const draggingId = draggingActorRef.current;
    const canvas = canvasRef.current;
    if (!draggingId || !canvas) return;
    const [sx, sy] = getPointerCoords(ev);
    const [wx, wz] = screenToWorld(sx, sy, canvas.width, canvas.height);
    const halfW = spec.dimensions[0] * 0.46;
    const halfD = spec.dimensions[2] * 0.46;
    onMoveActorXZ(draggingId, clamp(wx, -halfW, halfW), clamp(wz, -halfD, halfD));
  };

  const handlePointerUp = (): void => {
    draggingActorRef.current = null;
  };

  return (
    <canvas
      ref={canvasRef}
      width={680}
      height={480}
      className="sc-stage3d-fallback-canvas"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    />
  );
};

// ============================================================================
// Right Fallback: Clean 3D-Projected Pinhole Optical Monitor Canvas (PNG Export Ready!)
// ============================================================================

export interface FallbackMonitor2DHandle {
  captureRigPng: (rigOverride?: StageCameraRig) => string;
}

export interface FallbackMonitor2DProps {
  aspectRatio: AspectRatio;
  roomPreset: RoomPresetId;
  fixtures: readonly StageFixture[];
  actors: readonly StageActorState[];
  activeRig: StageCameraRig;
}

interface ProjectedPoint {
  x: number;
  y: number;
  depth: number;
  visible: boolean;
}

function renderCleanOpticalSceneTo2DCanvas(
  canvas: HTMLCanvasElement,
  aspectRatio: AspectRatio,
  roomPreset: RoomPresetId,
  fixtures: readonly StageFixture[],
  actors: readonly StageActorState[],
  rig: StageCameraRig,
): void {
  const aspectSpec = ASPECT_SPECS[aspectRatio] ?? ASPECT_SPECS['16:9'];
  const w = aspectSpec.previewWidth - (aspectSpec.previewWidth % 2);
  const h = aspectSpec.previewHeight - (aspectSpec.previewHeight % 2);
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const roomSpec = ROOM_PRESETS[roomPreset] ?? ROOM_PRESETS.interrogation_room;
  const vFovRad = degToRad(computeVerticalFovDeg(rig.focalLengthMm, w / h));
  const focalPx = (h * 0.5) / Math.tan(vFovRad * 0.5);

  // Build camera basis vectors: forward, right, up
  let fx = rig.target[0] - rig.position[0];
  let fy = rig.target[1] - rig.position[1];
  let fz = rig.target[2] - rig.position[2];
  const fLen = Math.hypot(fx, fy, fz) || 1;
  fx /= fLen;
  fy /= fLen;
  fz /= fLen;

  // right = normalize(forward × worldUp(0,1,0)) = (-fz, 0, fx)
  let rx = -fz;
  let ry = 0;
  let rz = fx;
  const rLen = Math.hypot(rx, rz) || 1;
  rx /= rLen;
  rz /= rLen;

  // up = right × forward
  let ux = ry * fz - rz * fy;
  let uy = rz * fx - rx * fz;
  let uz = rx * fy - ry * fx;

  if (rig.rollDeg) {
    const cr = Math.cos(degToRad(rig.rollDeg));
    const sr = Math.sin(degToRad(rig.rollDeg));
    const nrx = rx * cr + ux * sr;
    const nry = ry * cr + uy * sr;
    const nrz = rz * cr + uz * sr;
    ux = ux * cr - rx * sr;
    uy = uy * cr - ry * sr;
    uz = uz * cr - rz * sr;
    rx = nrx;
    ry = nry;
    rz = nrz;
  }

  const project = (pt: Vec3Tuple): ProjectedPoint => {
    const dx = pt[0] - rig.position[0];
    const dy = pt[1] - rig.position[1];
    const dz = pt[2] - rig.position[2];
    const camZ = dx * fx + dy * fy + dz * fz;
    const camX = dx * rx + dy * ry + dz * rz;
    const camY = dx * ux + dy * uy + dz * uz;
    if (camZ <= 0.08) {
      return { x: w * 0.5, y: h * 0.5, depth: camZ, visible: false };
    }
    return {
      x: w * 0.5 + (camX / camZ) * focalPx,
      y: h * 0.5 - (camY / camZ) * focalPx,
      depth: camZ,
      visible: true,
    };
  };

  // Atmospheric wall + floor gradient background
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, roomSpec.wallColor);
  grad.addColorStop(0.54, '#111827');
  grad.addColorStop(1, roomSpec.floorColor);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Room perspective wireframe corners
  const [rw, rh, rd] = roomSpec.dimensions;
  const hw = rw * 0.5;
  const hd = rd * 0.5;
  const corners: Vec3Tuple[] = [
    [-hw, 0, -hd],
    [hw, 0, -hd],
    [hw, 0, hd],
    [-hw, 0, hd],
    [-hw, rh, -hd],
    [hw, rh, -hd],
    [hw, rh, hd],
    [-hw, rh, hd],
  ];
  const edges: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
  ];
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.34)';
  ctx.lineWidth = Math.max(1.5, w / 640);
  for (const [i, j] of edges) {
    const p1 = project(corners[i]);
    const p2 = project(corners[j]);
    if (p1.visible && p2.visible) {
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
  }

  // Depth-sort fixtures & actors (Painter's algorithm)
  interface DrawItem {
    depth: number;
    draw: () => void;
  }
  const drawQueue: DrawItem[] = [];

  for (const fix of mergeRoomFixtures(roomPreset, fixtures)) {
    const centerProj = project(fix.position);
    if (!centerProj.visible) continue;
    drawQueue.push({
      depth: centerProj.depth,
      draw: () => {
        const [sx, sy, sz] = fix.size;
        const approxW = Math.max(8, ((sx + sz) * 0.5 * focalPx) / centerProj.depth);
        const approxH = Math.max(8, (sy * focalPx) / centerProj.depth);
        ctx.fillStyle = fix.emissive || fix.color;
        ctx.fillRect(centerProj.x - approxW * 0.5, centerProj.y - approxH * 0.5, approxW, approxH);
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.25)';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(
          centerProj.x - approxW * 0.5,
          centerProj.y - approxH * 0.5,
          approxW,
          approxH,
        );
      },
    });
  }

  for (const actor of actors) {
    const heightM = clamp(actor.heightCm / 100, 1.25, 2.25);
    const poseSpec = MANNEQUIN_POSES[actor.pose] ?? MANNEQUIN_POSES.standing_neutral;
    const pelvisPos: Vec3Tuple = [
      actor.position[0],
      actor.position[1] + heightM * poseSpec.pelvisOffsetYFactor,
      actor.position[2],
    ];
    const headPos: Vec3Tuple = [
      actor.position[0],
      actor.position[1] + heightM * poseSpec.eyeHeightFactor,
      actor.position[2],
    ];
    const footPos: Vec3Tuple = [actor.position[0], actor.position[1], actor.position[2]];

    const pHead = project(headPos);
    const pPelvis = project(pelvisPos);
    const pFoot = project(footPos);
    if (!pHead.visible || !pPelvis.visible) continue;

    drawQueue.push({
      depth: pPelvis.depth,
      draw: () => {
        const headR = Math.max(6, (heightM * 0.08 * focalPx) / pHead.depth);
        const shoulderW = Math.max(12, (heightM * 0.24 * focalPx) / pPelvis.depth);

        // Legs
        if (pFoot.visible) {
          ctx.strokeStyle = actor.color;
          ctx.lineWidth = Math.max(4, shoulderW * 0.22);
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(pPelvis.x - shoulderW * 0.22, pPelvis.y);
          ctx.lineTo(pFoot.x - shoulderW * 0.24, pFoot.y);
          ctx.moveTo(pPelvis.x + shoulderW * 0.22, pPelvis.y);
          ctx.lineTo(pFoot.x + shoulderW * 0.24, pFoot.y);
          ctx.stroke();
        }

        // Torso
        ctx.fillStyle = actor.color;
        const torsoTopY = pHead.y + headR * 1.1;
        const torsoH = Math.max(12, pPelvis.y - torsoTopY);
        ctx.beginPath();
        ctx.roundRect(pPelvis.x - shoulderW * 0.5, torsoTopY, shoulderW, torsoH, 6);
        ctx.fill();

        // Arms
        ctx.strokeStyle = actor.color;
        ctx.lineWidth = Math.max(3.5, shoulderW * 0.18);
        ctx.beginPath();
        ctx.moveTo(pPelvis.x - shoulderW * 0.54, torsoTopY + headR * 0.3);
        ctx.lineTo(pPelvis.x - shoulderW * 0.68, pPelvis.y + headR * 0.4);
        ctx.moveTo(pPelvis.x + shoulderW * 0.54, torsoTopY + headR * 0.3);
        ctx.lineTo(pPelvis.x + shoulderW * 0.68, pPelvis.y + headR * 0.4);
        ctx.stroke();

        // Head + Nose direction
        ctx.beginPath();
        ctx.arc(pHead.x, pHead.y, headR, 0, Math.PI * 2);
        ctx.fillStyle = actor.color;
        ctx.fill();

        const gazeYaw = degToRad(actor.bodyYawDeg + actor.headYawDeg);
        const noseWorld: Vec3Tuple = [
          headPos[0] + Math.sin(gazeYaw) * 0.12,
          headPos[1] - Math.sin(degToRad(actor.headPitchDeg)) * 0.08,
          headPos[2] + Math.cos(gazeYaw) * 0.12,
        ];
        const pNose = project(noseWorld);
        if (pNose.visible) {
          ctx.beginPath();
          ctx.arc(pNose.x, pNose.y, Math.max(2.5, headR * 0.28), 0, Math.PI * 2);
          ctx.fillStyle = '#f8fafc';
          ctx.fill();
        }
      },
    });
  }

  drawQueue.sort((a, b) => b.depth - a.depth);
  for (const item of drawQueue) {
    item.draw();
  }
}

export const FallbackMonitor2D = React.forwardRef<FallbackMonitor2DHandle, FallbackMonitor2DProps>(
  ({ aspectRatio, roomPreset, fixtures, actors, activeRig }, ref) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
      if (!canvasRef.current) return;
      renderCleanOpticalSceneTo2DCanvas(
        canvasRef.current,
        aspectRatio,
        roomPreset,
        fixtures,
        actors,
        activeRig,
      );
    }, [aspectRatio, roomPreset, fixtures, actors, activeRig]);

    useImperativeHandle(
      ref,
      () => ({
        captureRigPng: (rigOverride?: StageCameraRig): string => {
          const tempCanvas = document.createElement('canvas');
          renderCleanOpticalSceneTo2DCanvas(
            tempCanvas,
            aspectRatio,
            roomPreset,
            fixtures,
            actors,
            rigOverride ?? activeRig,
          );
          return tempCanvas.toDataURL('image/png');
        },
      }),
      [aspectRatio, roomPreset, fixtures, actors, activeRig],
    );

    const spec = ASPECT_SPECS[aspectRatio] ?? ASPECT_SPECS['16:9'];

    return (
      <canvas
        ref={canvasRef}
        width={spec.previewWidth}
        height={spec.previewHeight}
        className="sc-stage3d-monitor-canvas2d"
      />
    );
  },
);

FallbackMonitor2D.displayName = 'FallbackMonitor2D';
