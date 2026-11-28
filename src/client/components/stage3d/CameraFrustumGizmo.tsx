import { Html, Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import React, { useMemo } from 'react';
import * as THREE from 'three';
import { computeVerticalFovDeg } from '../../../shared/presets';
import type { InterpolationMode, StageCameraRig, Vec3Tuple } from '../../../shared/types';
import type { Locale } from '../../i18n';
import {
  degToRad,
  isCameraCrossing180Axis,
  type Axis180Geometry,
} from './poseRigging';
import { formatPlainCameraPresetLabel, getStage3DText } from './stage3dI18n';

interface SingleFrustumProps {
  rig: StageCameraRig;
  aspectNum: number;
  color: string;
  label: string;
  active: boolean;
  crossedAxis: boolean;
  coneLength?: number;
  opacity?: number;
  onClick?: () => void;
}

const SingleFrustumWireframe: React.FC<SingleFrustumProps> = ({
  rig,
  aspectNum,
  color,
  label,
  active,
  crossedAxis,
  coneLength = 1.35,
  opacity = 0.92,
  onClick,
}) => {
  const effectiveColor = crossedAxis ? '#ef4444' : color;

  const { quaternion, frustumLines, upIndicatorPts } = useMemo(() => {
    const eye = new THREE.Vector3(rig.position[0], rig.position[1], rig.position[2]);
    const target = new THREE.Vector3(rig.target[0], rig.target[1], rig.target[2]);
    if (eye.distanceToSquared(target) < 0.0001) {
      target.z -= 1;
    }

    const lookMat = new THREE.Matrix4().lookAt(eye, target, new THREE.Vector3(0, 1, 0));
    if (rig.rollDeg) {
      const rollMat = new THREE.Matrix4().makeRotationZ(degToRad(rig.rollDeg));
      lookMat.multiply(rollMat);
    }
    const q = new THREE.Quaternion().setFromRotationMatrix(lookMat);

    const vFovRad = degToRad(computeVerticalFovDeg(rig.focalLengthMm, aspectNum));
    const halfH = Math.tan(vFovRad * 0.5) * coneLength;
    const halfW = halfH * aspectNum;
    const zFar = -coneLength;

    const tl: Vec3Tuple = [-halfW, halfH, zFar];
    const tr: Vec3Tuple = [halfW, halfH, zFar];
    const br: Vec3Tuple = [halfW, -halfH, zFar];
    const bl: Vec3Tuple = [-halfW, -halfH, zFar];
    const origin: Vec3Tuple = [0, 0, 0];

    const lines: Vec3Tuple[][] = [
      [origin, tl],
      [origin, tr],
      [origin, br],
      [origin, bl],
      [tl, tr, br, bl, tl],
    ];

    const upPts: Vec3Tuple[] = [
      [-halfW * 0.28, halfH + 0.03, zFar],
      [0, halfH + Math.max(0.09, halfH * 0.24), zFar],
      [halfW * 0.28, halfH + 0.03, zFar],
    ];

    return { quaternion: q, frustumLines: lines, upIndicatorPts: upPts };
  }, [rig.position, rig.target, rig.rollDeg, rig.focalLengthMm, aspectNum, coneLength]);

  const handlePointerDown = (ev: ThreeEvent<PointerEvent>): void => {
    if (!onClick) return;
    ev.stopPropagation();
    onClick();
  };

  return (
    <group name={`frustum-${rig.id}`}>
      {/* Sightline to target */}
      <Line
        points={[rig.position, rig.target]}
        color={effectiveColor}
        lineWidth={active ? 1.5 : 1.0}
        dashed
        dashSize={0.14}
        gapSize={0.1}
        transparent
        opacity={opacity * 0.65}
      />

      {/* Target focus point */}
      <mesh position={rig.target}>
        <sphereGeometry args={[active ? 0.055 : 0.038, 10, 10]} />
        <meshBasicMaterial color={effectiveColor} transparent opacity={opacity * 0.8} />
      </mesh>

      {/* Camera Body + Optical Cone */}
      <group position={rig.position} quaternion={quaternion} onPointerDown={handlePointerDown}>
        <mesh>
          <boxGeometry args={[0.18, 0.13, 0.24]} />
          <meshStandardMaterial
            color={effectiveColor}
            emissive={effectiveColor}
            emissiveIntensity={active ? 0.45 : 0.18}
            roughness={0.35}
          />
        </mesh>
        <mesh position={[0, 0, -0.15]} rotation={[Math.PI / 2, 0, 0]}>
          <cylinderGeometry args={[0.055, 0.068, 0.1, 14]} />
          <meshStandardMaterial color="#0f172a" metalness={0.5} roughness={0.3} />
        </mesh>

        {frustumLines.map((pts, idx) => (
          <Line
            key={idx}
            points={pts}
            color={effectiveColor}
            lineWidth={active ? 2.1 : 1.25}
            transparent
            opacity={opacity}
          />
        ))}

        <Line
          points={upIndicatorPts}
          color={effectiveColor}
          lineWidth={active ? 1.8 : 1.1}
          transparent
          opacity={opacity}
        />

        <Html
          position={[0, 0.22, 0]}
          center
          zIndexRange={[10, 0]}
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          <span
            className={`sc-stage3d-cam-tag${active ? ' sc-stage3d-cam-tag--active' : ''}${
              crossedAxis ? ' sc-stage3d-cam-tag--danger' : ''
            }`}
            style={{ borderColor: effectiveColor }}
          >
            {label}
          </span>
        </Html>
      </group>
    </group>
  );
};

export interface CameraFrustumGizmoProps {
  cameraRigA: StageCameraRig;
  cameraRigB?: StageCameraRig;
  interpolationMode: InterpolationMode;
  activeSlot: 'A' | 'B';
  stageCameras: readonly StageCameraRig[];
  showStageCameras?: boolean;
  aspectNum: number;
  axisGeometry: Axis180Geometry | null;
  showAxis180: boolean;
  lang: Locale;
  onSelectSlot?: (slot: 'A' | 'B') => void;
  onApplyStageCamera?: (cam: StageCameraRig) => void;
}

export const CameraFrustumGizmo: React.FC<CameraFrustumGizmoProps> = ({
  cameraRigA,
  cameraRigB,
  interpolationMode,
  activeSlot,
  stageCameras,
  showStageCameras = true,
  aspectNum,
  axisGeometry,
  showAxis180,
  lang,
  onSelectSlot,
  onApplyStageCamera,
}) => {
  const txt = getStage3DText(lang);
  const crossedA = isCameraCrossing180Axis(cameraRigA.position, showAxis180 ? axisGeometry : null);
  const crossedB =
    interpolationMode === 'start_end' && cameraRigB
      ? isCameraCrossing180Axis(cameraRigB.position, showAxis180 ? axisGeometry : null)
      : false;

  // Motion arrow orientation from Rig A -> Rig B
  const motionArrow = useMemo(() => {
    if (interpolationMode !== 'start_end' || !cameraRigB) return null;
    const pA = new THREE.Vector3(...cameraRigA.position);
    const pB = new THREE.Vector3(...cameraRigB.position);
    const dir = pB.clone().sub(pA);
    const len = dir.length();
    if (len < 0.06) return null;
    dir.normalize();
    const mid = pA.clone().lerp(pB, 0.58);
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    return {
      midPos: [mid.x, mid.y, mid.z] as Vec3Tuple,
      quat,
    };
  }, [interpolationMode, cameraRigA.position, cameraRigB]);

  // 180-degree Safe Zone & Violation Zone floor strip geometry
  const safeZoneFloor = useMemo(() => {
    if (!showAxis180 || !axisGeometry) return null;
    const yawRad = Math.atan2(axisGeometry.axisDir[0], axisGeometry.axisDir[2]);
    // Local +X after rotating by yawRad around Y:
    // (1, 0, 0) -> (cos(yaw), 0, -sin(yaw)). Let's align local +X with safeNormal!
    const safeYawRad = Math.atan2(-axisGeometry.safeNormal[2], axisGeometry.safeNormal[0]);
    return { yawRad, safeYawRad };
  }, [showAxis180, axisGeometry]);

  return (
    <group name="camera-frustums-and-180-axis">
      {/* 180-Degree Line of Action & Safe Camera Side Floor Overlay */}
      {showAxis180 && axisGeometry && safeZoneFloor ? (
        <group name="axis-180-overlay">
          {/* Dashed 180° Line-of-Action */}
          <Line
            points={[axisGeometry.extendedStart, axisGeometry.extendedEnd]}
            color="#34d399"
            lineWidth={2.4}
            dashed
            dashSize={0.22}
            gapSize={0.14}
          />

          {/* Safe Camera Side translucent floor band */}
          <group
            position={[axisGeometry.midpoint[0], 0.008, axisGeometry.midpoint[2]]}
            rotation={[0, safeZoneFloor.safeYawRad, 0]}
          >
            <mesh position={[1.45, 0, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[2.9, 6.4]} />
              <meshBasicMaterial color="#10b981" transparent opacity={0.11} depthWrite={false} />
            </mesh>
            <mesh position={[-1.45, 0, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[2.9, 6.4]} />
              <meshBasicMaterial color="#ef4444" transparent opacity={0.07} depthWrite={false} />
            </mesh>
          </group>

          {/* Safe Normal Direction Badge */}
          <Html
            position={[
              axisGeometry.midpoint[0] + axisGeometry.safeNormal[0] * 1.55,
              0.08,
              axisGeometry.midpoint[2] + axisGeometry.safeNormal[2] * 1.55,
            ]}
            center
            zIndexRange={[10, 0]}
            style={{ pointerEvents: 'none', userSelect: 'none' }}
          >
            <span className="sc-stage3d-safe-pill">{txt.axisSafeZone}</span>
          </Html>
        </group>
      ) : null}

      {/* Ghost Frustums for Stage 3-Camera Presets (Master / OTS-A / OTS-B) */}
      {showStageCameras
        ? stageCameras.map((cam) => {
            const matchesA =
              Math.hypot(
                cam.position[0] - cameraRigA.position[0],
                cam.position[1] - cameraRigA.position[1],
                cam.position[2] - cameraRigA.position[2],
              ) < 0.08;
            const matchesB =
              interpolationMode === 'start_end' &&
              cameraRigB &&
              Math.hypot(
                cam.position[0] - cameraRigB.position[0],
                cam.position[1] - cameraRigB.position[1],
                cam.position[2] - cameraRigB.position[2],
              ) < 0.08;
            if (matchesA || matchesB) return null;
            return (
              <SingleFrustumWireframe
                key={cam.id}
                rig={cam}
                aspectNum={aspectNum}
                color="#94a3b8"
                label={formatPlainCameraPresetLabel(cam.preset, cam.focalLengthMm, lang)}
                active={false}
                crossedAxis={isCameraCrossing180Axis(
                  cam.position,
                  showAxis180 ? axisGeometry : null,
                )}
                coneLength={0.85}
                opacity={0.42}
                onClick={onApplyStageCamera ? () => onApplyStageCamera(cam) : undefined}
              />
            );
          })
        : null}

      {/* Primary Shot Camera Rig A (Cyan) */}
      <SingleFrustumWireframe
        rig={cameraRigA}
        aspectNum={aspectNum}
        color="#22d3ee"
        label={
          interpolationMode === 'start_end'
            ? `${txt.frustumStartA} · ${cameraRigA.focalLengthMm}mm`
            : `${txt.frustumCurrentCam} · ${cameraRigA.focalLengthMm}mm`
        }
        active={activeSlot === 'A' || interpolationMode === 'single'}
        crossedAxis={crossedA}
        coneLength={1.4}
        opacity={0.96}
        onClick={onSelectSlot ? () => onSelectSlot('A') : undefined}
      />

      {/* End Shot Camera Rig B (Amber) + Dashed Motion Arrow A ➔ B */}
      {interpolationMode === 'start_end' && cameraRigB ? (
        <group name="rig-b-and-motion">
          <SingleFrustumWireframe
            rig={cameraRigB}
            aspectNum={aspectNum}
            color="#fbbf24"
            label={`${txt.frustumEndB} · ${cameraRigB.focalLengthMm}mm`}
            active={activeSlot === 'B'}
            crossedAxis={crossedB}
            coneLength={1.32}
            opacity={0.94}
            onClick={onSelectSlot ? () => onSelectSlot('B') : undefined}
          />
          <Line
            points={[cameraRigA.position, cameraRigB.position]}
            color="#fbbf24"
            lineWidth={2.3}
            dashed
            dashSize={0.12}
            gapSize={0.08}
          />
          {motionArrow ? (
            <group position={motionArrow.midPos} quaternion={motionArrow.quat}>
              <mesh>
                <coneGeometry args={[0.07, 0.18, 12]} />
                <meshBasicMaterial color="#fbbf24" />
              </mesh>
            </group>
          ) : null}
        </group>
      ) : null}
    </group>
  );
};

export default CameraFrustumGizmo;
