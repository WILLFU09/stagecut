import { Html, Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import React, { useMemo } from 'react';
import type * as THREE from 'three';
import { MANNEQUIN_POSES } from '../../../shared/presets';
import type { StageActorState, Vec3Tuple } from '../../../shared/types';
import type { Locale } from '../../i18n';
import { clamp, degToRad } from './poseRigging';
import { getStage3DText } from './stage3dI18n';

export interface ArticulatedMannequinProps {
  actor: StageActorState;
  selected?: boolean;
  sandboxMode: boolean;
  lang: Locale;
  onSelect?: (characterId: string) => void;
  groupRefCallback?: (characterId: string, node: THREE.Group | null) => void;
}

function toEulerRad(degTuple: Vec3Tuple): [number, number, number] {
  return [degToRad(degTuple[0]), degToRad(degTuple[1]), degToRad(degTuple[2])];
}

export const ArticulatedMannequin: React.FC<ArticulatedMannequinProps> = ({
  actor,
  selected = false,
  sandboxMode,
  lang,
  onSelect,
  groupRefCallback,
}) => {
  const poseSpec = MANNEQUIN_POSES[actor.pose] ?? MANNEQUIN_POSES.standing_neutral;
  const txt = getStage3DText(lang);
  const heightM = clamp((actor.heightCm || 175) / 100, 1.25, 2.25);

  // Proportional anatomical segments scaled to total heightM
  const pelvisY = heightM * poseSpec.pelvisOffsetYFactor;
  const torsoLen = heightM * 0.29;
  const neckLen = heightM * 0.045;
  const headRadius = heightM * 0.068;
  const shoulderHalfSpan = heightM * 0.115;
  const hipHalfSpan = heightM * 0.062;
  const upperArmLen = heightM * 0.165;
  const forearmLen = heightM * 0.145;
  const thighLen = heightM * 0.245;
  const shinLen = heightM * 0.235;
  const limbRadius = heightM * 0.028;

  const torsoRot = useMemo(() => toEulerRad(poseSpec.torsoRotDeg), [poseSpec.torsoRotDeg]);
  const lUpperArmRot = useMemo(
    () => toEulerRad(poseSpec.leftUpperArmDeg),
    [poseSpec.leftUpperArmDeg],
  );
  const lForearmRot = useMemo(
    () => toEulerRad(poseSpec.leftForearmDeg),
    [poseSpec.leftForearmDeg],
  );
  const rUpperArmRot = useMemo(
    () => toEulerRad(poseSpec.rightUpperArmDeg),
    [poseSpec.rightUpperArmDeg],
  );
  const rForearmRot = useMemo(
    () => toEulerRad(poseSpec.rightForearmDeg),
    [poseSpec.rightForearmDeg],
  );
  const lThighRot = useMemo(() => toEulerRad(poseSpec.leftThighDeg), [poseSpec.leftThighDeg]);
  const lShinRot = useMemo(() => toEulerRad(poseSpec.leftShinDeg), [poseSpec.leftShinDeg]);
  const rThighRot = useMemo(() => toEulerRad(poseSpec.rightThighDeg), [poseSpec.rightThighDeg]);
  const rShinRot = useMemo(() => toEulerRad(poseSpec.rightShinDeg), [poseSpec.rightShinDeg]);

  const headYawRad = degToRad(clamp(actor.headYawDeg, -60, 60));
  const headPitchRad = degToRad(clamp(actor.headPitchDeg, -35, 35));
  const bodyYawRad = degToRad(actor.bodyYawDeg);

  const handlePointerDown = (ev: ThreeEvent<PointerEvent>): void => {
    if (!sandboxMode || !onSelect) return;
    ev.stopPropagation();
    onSelect(actor.characterId);
  };

  const badgeHeightY = Math.max(0.55, heightM * poseSpec.eyeHeightFactor + 0.24);
  const jointAccent = '#e2e8f0';
  const darkTrim = '#0f172a';

  return (
    <group
      ref={(node) => {
        if (groupRefCallback) {
          groupRefCallback(actor.characterId, node);
        }
      }}
      position={actor.position}
      rotation={[0, bodyYawRad, 0]}
      onPointerDown={handlePointerDown}
    >
      {/* Sandbox-only floor selection ring & forward orientation indicator */}
      {sandboxMode ? (
        <group position={[0, 0.014, 0]}>
          <mesh rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.24, selected ? 0.34 : 0.28, 32]} />
            <meshBasicMaterial
              color={selected ? '#38bdf8' : actor.color}
              transparent
              opacity={selected ? 0.95 : 0.55}
            />
          </mesh>
          {/* Body forward (+Z) floor arrow */}
          <mesh position={[0, 0.005, 0.37]} rotation={[Math.PI / 2, 0, 0]}>
            <coneGeometry args={[0.065, 0.14, 12]} />
            <meshBasicMaterial color={selected ? '#38bdf8' : actor.color} />
          </mesh>
        </group>
      ) : null}

      {/* Hierarchical Pelvis Root */}
      <group position={[0, pelvisY, 0]}>
        {/* Pelvis Block */}
        <mesh>
          <boxGeometry args={[hipHalfSpan * 2.15, heightM * 0.075, heightM * 0.095]} />
          <meshStandardMaterial color={actor.color} roughness={0.42} metalness={0.12} />
        </mesh>

        {/* Torso + Neck + Head + Arms */}
        <group position={[0, heightM * 0.035, 0]} rotation={torsoRot}>
          {/* Lower & Upper Torso */}
          <mesh position={[0, torsoLen * 0.5, 0]}>
            <boxGeometry args={[shoulderHalfSpan * 1.82, torsoLen, heightM * 0.11]} />
            <meshStandardMaterial color={actor.color} roughness={0.38} metalness={0.15} />
          </mesh>

          {/* Chest Front Emblem (+Z) so front vs back of torso is immediately legible in blockout PNGs */}
          <mesh position={[0, torsoLen * 0.62, heightM * 0.058]}>
            <boxGeometry args={[shoulderHalfSpan * 1.1, torsoLen * 0.32, 0.012]} />
            <meshStandardMaterial color={jointAccent} roughness={0.35} />
          </mesh>

          {/* Neck & Head Pivot */}
          <group position={[0, torsoLen, 0]}>
            <mesh position={[0, neckLen * 0.5, 0]}>
              <cylinderGeometry args={[limbRadius * 0.85, limbRadius * 0.95, neckLen, 12]} />
              <meshStandardMaterial color={jointAccent} roughness={0.45} />
            </mesh>

            {/* Independent Head Yaw (Y) then Pitch (X) */}
            <group position={[0, neckLen + headRadius * 0.85, 0]} rotation={[0, headYawRad, 0]}>
              <group rotation={[headPitchRad, 0, 0]}>
                {/* Cranium */}
                <mesh scale={[0.88, 1.08, 0.96]}>
                  <sphereGeometry args={[headRadius, 20, 16]} />
                  <meshStandardMaterial color={actor.color} roughness={0.32} metalness={0.1} />
                </mesh>

                {/* Eye Visor Band (+Z front) */}
                <mesh position={[0, headRadius * 0.12, headRadius * 0.82]}>
                  <boxGeometry args={[headRadius * 1.15, headRadius * 0.24, headRadius * 0.22]} />
                  <meshStandardMaterial color={darkTrim} roughness={0.25} />
                </mesh>

                {/* Distinct Nose Indicator (+Z front) */}
                <mesh
                  position={[0, -headRadius * 0.04, headRadius * 1.04]}
                  rotation={[Math.PI / 2, 0, 0]}
                >
                  <coneGeometry args={[headRadius * 0.2, headRadius * 0.42, 10]} />
                  <meshStandardMaterial color={jointAccent} roughness={0.35} />
                </mesh>

                {/* Sandbox-only Forward Gaze Ray (+Z) */}
                {sandboxMode ? (
                  <group>
                    <Line
                      points={[
                        [0, headRadius * 0.12, headRadius * 0.95],
                        [0, headRadius * 0.12, 2.35],
                      ]}
                      color={selected ? '#fde047' : actor.color}
                      lineWidth={selected ? 2.2 : 1.5}
                      dashed
                      dashSize={0.12}
                      gapSize={0.08}
                    />
                    <mesh
                      position={[0, headRadius * 0.12, 2.38]}
                      rotation={[Math.PI / 2, 0, 0]}
                    >
                      <coneGeometry args={[0.04, 0.11, 8]} />
                      <meshBasicMaterial color={selected ? '#fde047' : actor.color} />
                    </mesh>
                  </group>
                ) : null}
              </group>
            </group>
          </group>

          {/* Left Arm (+X side when facing +Z) */}
          <group position={[shoulderHalfSpan, torsoLen * 0.88, 0]} rotation={lUpperArmRot}>
            <mesh>
              <sphereGeometry args={[limbRadius * 1.18, 12, 12]} />
              <meshStandardMaterial color={jointAccent} roughness={0.4} />
            </mesh>
            <mesh position={[0, -upperArmLen * 0.5, 0]}>
              <cylinderGeometry args={[limbRadius * 0.95, limbRadius * 0.82, upperArmLen, 12]} />
              <meshStandardMaterial color={actor.color} roughness={0.42} />
            </mesh>
            {/* Left Elbow & Forearm */}
            <group position={[0, -upperArmLen, 0]} rotation={lForearmRot}>
              <mesh>
                <sphereGeometry args={[limbRadius * 1.02, 10, 10]} />
                <meshStandardMaterial color={jointAccent} roughness={0.4} />
              </mesh>
              <mesh position={[0, -forearmLen * 0.5, 0]}>
                <cylinderGeometry args={[limbRadius * 0.8, limbRadius * 0.68, forearmLen, 12]} />
                <meshStandardMaterial color={actor.color} roughness={0.42} />
              </mesh>
              <mesh position={[0, -forearmLen - limbRadius * 0.5, 0]}>
                <sphereGeometry args={[limbRadius * 0.85, 10, 10]} />
                <meshStandardMaterial color={jointAccent} roughness={0.45} />
              </mesh>
            </group>
          </group>

          {/* Right Arm (-X side when facing +Z) */}
          <group position={[-shoulderHalfSpan, torsoLen * 0.88, 0]} rotation={rUpperArmRot}>
            <mesh>
              <sphereGeometry args={[limbRadius * 1.18, 12, 12]} />
              <meshStandardMaterial color={jointAccent} roughness={0.4} />
            </mesh>
            <mesh position={[0, -upperArmLen * 0.5, 0]}>
              <cylinderGeometry args={[limbRadius * 0.95, limbRadius * 0.82, upperArmLen, 12]} />
              <meshStandardMaterial color={actor.color} roughness={0.42} />
            </mesh>
            {/* Right Elbow & Forearm */}
            <group position={[0, -upperArmLen, 0]} rotation={rForearmRot}>
              <mesh>
                <sphereGeometry args={[limbRadius * 1.02, 10, 10]} />
                <meshStandardMaterial color={jointAccent} roughness={0.4} />
              </mesh>
              <mesh position={[0, -forearmLen * 0.5, 0]}>
                <cylinderGeometry args={[limbRadius * 0.8, limbRadius * 0.68, forearmLen, 12]} />
                <meshStandardMaterial color={actor.color} roughness={0.42} />
              </mesh>
              <mesh position={[0, -forearmLen - limbRadius * 0.5, 0]}>
                <sphereGeometry args={[limbRadius * 0.85, 10, 10]} />
                <meshStandardMaterial color={jointAccent} roughness={0.45} />
              </mesh>
            </group>
          </group>
        </group>

        {/* Left Leg (+X side when facing +Z) */}
        <group position={[hipHalfSpan, -heightM * 0.02, 0]} rotation={lThighRot}>
          <mesh>
            <sphereGeometry args={[limbRadius * 1.25, 12, 12]} />
            <meshStandardMaterial color={jointAccent} roughness={0.4} />
          </mesh>
          <mesh position={[0, -thighLen * 0.5, 0]}>
            <cylinderGeometry args={[limbRadius * 1.18, limbRadius * 0.96, thighLen, 12]} />
            <meshStandardMaterial color={actor.color} roughness={0.45} />
          </mesh>
          {/* Left Knee & Shin */}
          <group position={[0, -thighLen, 0]} rotation={lShinRot}>
            <mesh>
              <sphereGeometry args={[limbRadius * 1.05, 10, 10]} />
              <meshStandardMaterial color={jointAccent} roughness={0.4} />
            </mesh>
            <mesh position={[0, -shinLen * 0.5, 0]}>
              <cylinderGeometry args={[limbRadius * 0.94, limbRadius * 0.75, shinLen, 12]} />
              <meshStandardMaterial color={actor.color} roughness={0.45} />
            </mesh>
            {/* Left Foot (+Z toe) */}
            <mesh position={[0, -shinLen, limbRadius * 1.1]}>
              <boxGeometry args={[limbRadius * 1.8, limbRadius * 1.0, limbRadius * 3.8]} />
              <meshStandardMaterial color={darkTrim} roughness={0.6} />
            </mesh>
          </group>
        </group>

        {/* Right Leg (-X side when facing +Z) */}
        <group position={[-hipHalfSpan, -heightM * 0.02, 0]} rotation={rThighRot}>
          <mesh>
            <sphereGeometry args={[limbRadius * 1.25, 12, 12]} />
            <meshStandardMaterial color={jointAccent} roughness={0.4} />
          </mesh>
          <mesh position={[0, -thighLen * 0.5, 0]}>
            <cylinderGeometry args={[limbRadius * 1.18, limbRadius * 0.96, thighLen, 12]} />
            <meshStandardMaterial color={actor.color} roughness={0.45} />
          </mesh>
          {/* Right Knee & Shin */}
          <group position={[0, -thighLen, 0]} rotation={rShinRot}>
            <mesh>
              <sphereGeometry args={[limbRadius * 1.05, 10, 10]} />
              <meshStandardMaterial color={jointAccent} roughness={0.4} />
            </mesh>
            <mesh position={[0, -shinLen * 0.5, 0]}>
              <cylinderGeometry args={[limbRadius * 0.94, limbRadius * 0.75, shinLen, 12]} />
              <meshStandardMaterial color={actor.color} roughness={0.45} />
            </mesh>
            {/* Right Foot (+Z toe) */}
            <mesh position={[0, -shinLen, limbRadius * 1.1]}>
              <boxGeometry args={[limbRadius * 1.8, limbRadius * 1.0, limbRadius * 3.8]} />
              <meshStandardMaterial color={darkTrim} roughness={0.6} />
            </mesh>
          </group>
        </group>
      </group>

      {/* Sandbox-only Floating Actor Name & Pose Tag */}
      {sandboxMode ? (
        <Html
          position={[0, badgeHeightY, 0]}
          center
          zIndexRange={[10, 0]}
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          <div
            className={`sc-stage3d-actor-badge${selected ? ' sc-stage3d-actor-badge--active' : ''}`}
            style={{ borderColor: actor.color }}
          >
            <span className="sc-stage3d-actor-dot" style={{ backgroundColor: actor.color }} />
            <strong>{actor.label}</strong>
            <span>{txt.poseLabels[actor.pose] ?? (lang === 'zh' ? poseSpec.nameZh : poseSpec.nameEn)}</span>
          </div>
        </Html>
      ) : null}
    </group>
  );
};

export default ArticulatedMannequin;
