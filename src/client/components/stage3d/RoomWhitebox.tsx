import { Html, Line } from '@react-three/drei';
import React, { useMemo } from 'react';
import * as THREE from 'three';
import { ROOM_PRESETS, type RoomPresetId } from '../../../shared/presets';
import type { StageFixture } from '../../../shared/types';
import type { Locale } from '../../i18n';
import { degToRad, mergeRoomFixtures } from './poseRigging';
import { formatCleanLandmarkLabel, getStage3DText } from './stage3dI18n';

export interface RoomWhiteboxProps {
  roomPreset: RoomPresetId;
  fixtures: readonly StageFixture[];
  sandboxMode: boolean;
  lang: Locale;
}

const FixtureGeometry: React.FC<{
  fixture: StageFixture;
  sandboxMode: boolean;
  lang: Locale;
}> = ({ fixture, sandboxMode, lang }) => {
  const [sx, sy, sz] = fixture.size;
  const rotY = degToRad(fixture.rotationYDeg ?? 0);
  const emissiveColor = fixture.emissive ?? '#000000';
  const hasEmissive = Boolean(fixture.emissive);

  const renderShape = (): React.ReactNode => {
    switch (fixture.kind) {
      case 'table': {
        const topThick = Math.min(0.08, sy * 0.14);
        const legH = Math.max(0.1, sy - topThick);
        const legThick = Math.min(0.07, Math.min(sx, sz) * 0.1);
        const ox = Math.max(0.05, sx * 0.5 - legThick * 0.9);
        const oz = Math.max(0.05, sz * 0.5 - legThick * 0.9);
        return (
          <group>
            {/* Tabletop */}
            <mesh position={[0, sy * 0.5 - topThick * 0.5, 0]}>
              <boxGeometry args={[sx, topThick, sz]} />
              <meshStandardMaterial color={fixture.color} roughness={0.55} metalness={0.2} />
            </mesh>
            {/* Four table legs */}
            {[
              [-ox, -oz],
              [ox, -oz],
              [-ox, oz],
              [ox, oz],
            ].map(([lx, lz], idx) => (
              <mesh key={idx} position={[lx, -topThick * 0.5, lz]}>
                <boxGeometry args={[legThick, legH, legThick]} />
                <meshStandardMaterial color={fixture.color} roughness={0.65} metalness={0.3} />
              </mesh>
            ))}
          </group>
        );
      }

      case 'desk': {
        const topThick = Math.min(0.09, sy * 0.14);
        const sideW = Math.min(0.12, sx * 0.12);
        const bodyH = Math.max(0.1, sy - topThick);
        return (
          <group>
            <mesh position={[0, sy * 0.5 - topThick * 0.5, 0]}>
              <boxGeometry args={[sx, topThick, sz]} />
              <meshStandardMaterial color={fixture.color} roughness={0.48} metalness={0.18} />
            </mesh>
            <mesh position={[-sx * 0.5 + sideW * 0.5, -topThick * 0.5, 0]}>
              <boxGeometry args={[sideW, bodyH, sz * 0.92]} />
              <meshStandardMaterial color={fixture.color} roughness={0.6} />
            </mesh>
            <mesh position={[sx * 0.5 - sideW * 0.5, -topThick * 0.5, 0]}>
              <boxGeometry args={[sideW, bodyH, sz * 0.92]} />
              <meshStandardMaterial color={fixture.color} roughness={0.6} />
            </mesh>
            {/* Modesty front panel */}
            <mesh position={[0, -topThick * 0.5 + bodyH * 0.15, -sz * 0.36]}>
              <boxGeometry args={[Math.max(0.1, sx - sideW * 2), bodyH * 0.7, 0.05]} />
              <meshStandardMaterial color={fixture.color} roughness={0.65} />
            </mesh>
          </group>
        );
      }

      case 'chair': {
        // Distinguish sofa/booth vs single chair by aspect/height
        const seatY = -sy * 0.5 + Math.min(0.44, sy * 0.52);
        const seatThick = Math.min(0.1, sy * 0.16);
        const legH = Math.max(0.08, seatY + sy * 0.5);
        const backH = Math.max(0.22, sy * 0.55);
        return (
          <group>
            {/* Seat cushion */}
            <mesh position={[0, seatY, 0]}>
              <boxGeometry args={[sx, seatThick, sz]} />
              <meshStandardMaterial color={fixture.color} roughness={0.65} />
            </mesh>
            {/* Base / legs */}
            <mesh position={[0, -sy * 0.5 + legH * 0.5, 0]}>
              <boxGeometry args={[sx * 0.86, legH, sz * 0.86]} />
              <meshStandardMaterial color="#1e293b" roughness={0.75} />
            </mesh>
            {/* Backrest on local -Z side */}
            <mesh position={[0, seatY + backH * 0.48, -sz * 0.42]}>
              <boxGeometry args={[sx, backH, Math.max(0.07, sz * 0.16)]} />
              <meshStandardMaterial color={fixture.color} roughness={0.6} />
            </mesh>
          </group>
        );
      }

      case 'bed': {
        const frameH = sy * 0.45;
        const mattressH = sy * 0.55;
        const headboardH = sy * 1.45;
        return (
          <group>
            {/* Bed frame */}
            <mesh position={[0, -sy * 0.5 + frameH * 0.5, 0]}>
              <boxGeometry args={[sx, frameH, sz]} />
              <meshStandardMaterial color="#1e293b" roughness={0.7} />
            </mesh>
            {/* Mattress */}
            <mesh position={[0, -sy * 0.5 + frameH + mattressH * 0.5, 0.03]}>
              <boxGeometry args={[sx * 0.95, mattressH, sz * 0.94]} />
              <meshStandardMaterial color={fixture.color} roughness={0.8} />
            </mesh>
            {/* Pillows near -Z headboard */}
            <mesh position={[-sx * 0.23, sy * 0.5 + 0.05, -sz * 0.34]}>
              <boxGeometry args={[sx * 0.36, 0.11, sz * 0.18]} />
              <meshStandardMaterial color="#cbd5e1" roughness={0.85} />
            </mesh>
            <mesh position={[sx * 0.23, sy * 0.5 + 0.05, -sz * 0.34]}>
              <boxGeometry args={[sx * 0.36, 0.11, sz * 0.18]} />
              <meshStandardMaterial color="#cbd5e1" roughness={0.85} />
            </mesh>
            {/* Headboard */}
            <mesh position={[0, -sy * 0.5 + headboardH * 0.5, -sz * 0.48]}>
              <boxGeometry args={[sx, headboardH, 0.09]} />
              <meshStandardMaterial color="#0f172a" roughness={0.65} />
            </mesh>
          </group>
        );
      }

      case 'window': {
        return (
          <group>
            <mesh>
              <boxGeometry args={[sx, sy, sz]} />
              <meshStandardMaterial
                color={fixture.color}
                emissive={emissiveColor}
                emissiveIntensity={hasEmissive ? 0.55 : 0.12}
                roughness={0.18}
                metalness={0.4}
              />
            </mesh>
            {/* Window cross mullion bar */}
            <mesh>
              <boxGeometry args={[sx * 1.02, Math.min(0.05, sy * 0.06), sz * 1.02]} />
              <meshStandardMaterial color="#0f172a" roughness={0.5} />
            </mesh>
          </group>
        );
      }

      case 'door': {
        const knobX = sx > sz ? sx * 0.32 : 0;
        const knobZ = sz >= sx ? sz * 0.32 : 0;
        return (
          <group>
            <mesh>
              <boxGeometry args={[sx, sy, sz]} />
              <meshStandardMaterial color={fixture.color} roughness={0.55} metalness={0.25} />
            </mesh>
            {/* Door handle accent */}
            <mesh position={[knobX, -0.05, knobZ]}>
              <sphereGeometry args={[0.045, 10, 10]} />
              <meshStandardMaterial color="#fbbf24" metalness={0.7} roughness={0.3} />
            </mesh>
          </group>
        );
      }

      case 'lamp': {
        return (
          <group>
            <mesh>
              <boxGeometry args={[sx, sy, sz]} />
              <meshStandardMaterial
                color={fixture.color}
                emissive={hasEmissive ? emissiveColor : fixture.color}
                emissiveIntensity={0.85}
                roughness={0.25}
              />
            </mesh>
            <pointLight
              color={hasEmissive ? emissiveColor : fixture.color}
              intensity={0.55}
              distance={5.5}
            />
          </group>
        );
      }

      case 'pillar': {
        const radius = Math.min(sx, sz) * 0.5;
        return (
          <mesh>
            <cylinderGeometry args={[radius, radius, sy, 16]} />
            <meshStandardMaterial color={fixture.color} roughness={0.6} metalness={0.2} />
          </mesh>
        );
      }

      case 'wall':
      case 'prop_block':
      default: {
        return (
          <mesh>
            <boxGeometry args={[sx, sy, sz]} />
            <meshStandardMaterial
              color={fixture.color}
              emissive={emissiveColor}
              emissiveIntensity={hasEmissive ? 0.4 : 0}
              roughness={0.62}
            />
          </mesh>
        );
      }
    }
  };

  return (
    <group position={fixture.position} rotation={[0, rotY, 0]}>
      {renderShape()}
      {sandboxMode && (fixture.kind === 'window' || fixture.kind === 'door') ? (
        <Html
          position={[0, sy * 0.5 + 0.14, 0]}
          center
          zIndexRange={[10, 0]}
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          <span className="sc-stage3d-fixture-tag">
            {formatCleanLandmarkLabel(
              lang === 'zh' ? fixture.labelZh : fixture.labelEn,
              lang,
            )}
          </span>
        </Html>
      ) : null}
    </group>
  );
};

export const RoomWhitebox: React.FC<RoomWhiteboxProps> = ({
  roomPreset,
  fixtures,
  sandboxMode,
  lang,
}) => {
  const spec = ROOM_PRESETS[roomPreset] ?? ROOM_PRESETS.interrogation_room;
  const [roomW, roomH, roomD] = spec.dimensions;
  const txt = getStage3DText(lang);

  const activeFixtures = useMemo(
    () => mergeRoomFixtures(roomPreset, fixtures),
    [roomPreset, fixtures],
  );

  const halfW = roomW * 0.5;
  const halfD = roomD * 0.5;

  // Architectural room corner & baseboard lines so AI keyframe generators clearly read 3D vanishing points
  const roomCornerSegments = useMemo(() => {
    const y0 = 0.006;
    const y1 = roomH;
    return [
      // Floor perimeter
      [
        [-halfW, y0, -halfD],
        [halfW, y0, -halfD],
        [halfW, y0, halfD],
        [-halfW, y0, halfD],
        [-halfW, y0, -halfD],
      ] as Array<[number, number, number]>,
      // Vertical corners
      [
        [-halfW, y0, -halfD],
        [-halfW, y1, -halfD],
      ] as Array<[number, number, number]>,
      [
        [halfW, y0, -halfD],
        [halfW, y1, -halfD],
      ] as Array<[number, number, number]>,
      [
        [halfW, y0, halfD],
        [halfW, y1, halfD],
      ] as Array<[number, number, number]>,
      [
        [-halfW, y0, halfD],
        [-halfW, y1, halfD],
      ] as Array<[number, number, number]>,
    ];
  }, [halfW, halfD, roomH]);

  const gridSize = Math.ceil(Math.max(roomW, roomD) + 2);

  return (
    <group name={`room-whitebox-${roomPreset}`}>
      {/* Three-point stage illumination suitable for Tier 0 GPUs (zero expensive shadow maps) */}
      <ambientLight color={spec.ambientColor} intensity={0.75} />
      <hemisphereLight args={['#cbd5e1', spec.floorColor, 0.65]} />
      <directionalLight
        color={spec.keyLightColor}
        position={spec.keyLightPosition}
        intensity={1.35}
      />
      <directionalLight
        color="#94a3b8"
        position={[-spec.keyLightPosition[0] - 1.5, 2.6, 2.8]}
        intensity={0.45}
      />

      {/* Solid Stage Floor */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
        <planeGeometry args={[roomW, roomD]} />
        <meshStandardMaterial color={spec.floorColor} roughness={0.82} metalness={0.12} />
      </mesh>

      {/* BackSide Room Shell:
          - Automatically cutaway from outside in God's-Eye Sandbox as user orbits 360°!
          - Solid walls + ceiling from inside in Director's Monitor (even if a wide Master rig steps outside a wall)! */}
      <mesh position={[0, roomH * 0.5, 0]}>
        <boxGeometry args={[roomW, roomH, roomD]} />
        <meshStandardMaterial
          color={spec.wallColor}
          side={THREE.BackSide}
          roughness={0.88}
          metalness={0.06}
        />
      </mesh>

      {/* Crisp interior corner lines for clean perspective anchor recognition */}
      {roomCornerSegments.map((pts, idx) => (
        <Line
          key={idx}
          points={pts}
          color="#475569"
          lineWidth={1.2}
          transparent
          opacity={sandboxMode ? 0.7 : 0.42}
        />
      ))}

      {/* Room Fixtures */}
      {activeFixtures.map((fixture) => (
        <FixtureGeometry
          key={fixture.id}
          fixture={fixture}
          sandboxMode={sandboxMode}
          lang={lang}
        />
      ))}

      {/* Sandbox-Only Floor Grid & N/S/E/W Compass Markers (Never rendered in right optical monitor!) */}
      {sandboxMode ? (
        <group name="sandbox-compass-and-grid">
          <gridHelper
            args={[gridSize, gridSize * 2, '#334155', '#1e293b']}
            position={[0, 0.004, 0]}
          />

          {/* North (-Z) Marker */}
          <group position={[0, 0.03, -halfD - 0.42]}>
            <mesh rotation={[-Math.PI / 2, 0, 0]}>
              <coneGeometry args={[0.16, 0.36, 3]} />
              <meshBasicMaterial color="#38bdf8" />
            </mesh>
            <Html
              position={[0, 0.22, 0]}
              center
              zIndexRange={[10, 0]}
              style={{ pointerEvents: 'none' }}
            >
              <span className="sc-stage3d-compass sc-stage3d-compass--n">{txt.compassN}</span>
            </Html>
          </group>

          {/* South (+Z) Unlit Floor Strip & Marker */}
          <group position={[0, 0.03, halfD + 0.42]}>
            <mesh position={[0, -0.02, -0.22]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[0.36, 0.06]} />
              <meshBasicMaterial color="#34d399" transparent opacity={0.7} />
            </mesh>
            <Html
              position={[0, 0.18, 0]}
              center
              zIndexRange={[10, 0]}
              style={{ pointerEvents: 'none' }}
            >
              <span className="sc-stage3d-compass sc-stage3d-compass--s">{txt.compassS}</span>
            </Html>
          </group>

          {/* East (+X) Unlit Floor Strip & Marker */}
          <group position={[halfW + 0.42, 0.03, 0]}>
            <mesh position={[-0.22, -0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[0.06, 0.36]} />
              <meshBasicMaterial color="#94a3b8" transparent opacity={0.55} />
            </mesh>
            <Html
              position={[0, 0.18, 0]}
              center
              zIndexRange={[10, 0]}
              style={{ pointerEvents: 'none' }}
            >
              <span className="sc-stage3d-compass">{txt.compassE}</span>
            </Html>
          </group>

          {/* West (-X) Unlit Floor Strip & Marker */}
          <group position={[-halfW - 0.42, 0.03, 0]}>
            <mesh position={[0.22, -0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[0.06, 0.36]} />
              <meshBasicMaterial color="#94a3b8" transparent opacity={0.55} />
            </mesh>
            <Html
              position={[0, 0.18, 0]}
              center
              zIndexRange={[10, 0]}
              style={{ pointerEvents: 'none' }}
            >
              <span className="sc-stage3d-compass">{txt.compassW}</span>
            </Html>
          </group>
        </group>
      ) : null}
    </group>
  );
};

export default RoomWhitebox;
