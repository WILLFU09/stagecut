import { OrbitControls, TransformControls } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import {
  Camera,
  Compass,
  Download,
  Eye,
  FlipHorizontal,
  Grid,
  Layers,
  Move,
  Play,
  RotateCcw,
  RotateCw,
  Save,
  Sparkles,
  Square,
  Trash2,
  UserPlus,
} from 'lucide-react';
import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import {
  ASPECT_SPECS,
  compute180DegreeRig,
  computeVerticalFovDeg,
  FOCAL_LENGTH_OPTIONS,
  MANNEQUIN_POSES,
  ROOM_PRESETS,
  type AspectRatio,
  type FocalLengthMm,
  type MannequinPoseId,
  type RoomPresetId,
} from '../../../shared/presets';
import {
  isRoomPresetId,
  SCHEMA_VERSION,
  type InterpolationMode,
  type SeriesBible,
  type ShotItem,
  type StageActorState,
  type StageCameraRig,
  type StageLayout,
} from '../../../shared/types';
import { saveBlockoutApi, toMediaUrl } from '../../api';
import { useI18n } from '../../i18n';
import { ArticulatedMannequin } from './ArticulatedMannequin';
import { CameraFrustumGizmo } from './CameraFrustumGizmo';
import {
  FallbackMonitor2D,
  FallbackSandbox2D,
  type FallbackMonitor2DHandle,
} from './FallbackStage2D';
import {
  clamp,
  computeAxis180Geometry,
  computeLookAtPartnerAngles,
  createActorFromCharacter,
  createDefaultRigBFromRigA,
  degToRad,
  detectWebGLSupport,
  ensureInitializedStageLayout,
  exportCanvasToAspectPngDataUrl,
  HEAD_PITCH_MAX,
  HEAD_PITCH_MIN,
  HEAD_YAW_MAX,
  HEAD_YAW_MIN,
  interpolateCameraRig,
  isCameraCrossing180Axis,
  normalizeAngleDeg,
  radToDeg,
  round2,
  swapRoomPresetFixtures,
  waitAnimationFrames,
} from './poseRigging';
import { RoomWhitebox } from './RoomWhitebox';
import { SafeFrameHud } from './SafeFrameHud';
import { getStage3DText } from './stage3dI18n';
import './stage3d.css';

export interface DualScreenStage3DProps {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  bible: SeriesBible;
  shot: ShotItem;
  stageLayout: StageLayout;
  onSaveStageLayout: (next: StageLayout) => Promise<void>;
  onUpdateShot: (next: ShotItem) => Promise<void>;
  onNotify?: (msg: string) => void;
}

// ============================================================================
// WebGL ErrorBoundary for Graceful 2D Canvas Degradation
// ============================================================================

interface WebGLBoundaryProps {
  onErrorFallback: (err: Error) => void;
  fallback: React.ReactNode;
  children: React.ReactNode;
}

interface WebGLBoundaryState {
  hasError: boolean;
}

class StageWebGLErrorBoundary extends React.Component<WebGLBoundaryProps, WebGLBoundaryState> {
  public state: WebGLBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): WebGLBoundaryState {
    return { hasError: true };
  }

  public componentDidCatch(error: Error): void {
    this.props.onErrorFallback(error);
  }

  public render(): React.ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

// ============================================================================
// Right Viewport Imperative Optical Camera Controller (Clean WebGL Capture)
// ============================================================================

interface OpticalMonitorHandle {
  captureRigPng: (rigOverride?: StageCameraRig) => string;
}

function applyRigToThreeCamera(
  cam: THREE.Camera,
  rig: StageCameraRig,
  aspectNum: number,
): void {
  if ((cam as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const pCam = cam as THREE.PerspectiveCamera;
    pCam.fov = computeVerticalFovDeg(rig.focalLengthMm, aspectNum);
    pCam.near = 0.08;
    pCam.far = 80;
    pCam.position.set(rig.position[0], rig.position[1], rig.position[2]);
    pCam.up.set(0, 1, 0);
    pCam.lookAt(rig.target[0], rig.target[1], rig.target[2]);
    if (rig.rollDeg) {
      pCam.rotateZ(degToRad(rig.rollDeg));
    }
    pCam.updateMatrixWorld(true);
    pCam.updateProjectionMatrix();
  }
}

const OpticalCameraDriver = React.forwardRef<
  OpticalMonitorHandle,
  { activeRig: StageCameraRig; aspectRatio: AspectRatio }
>(({ activeRig, aspectRatio }, ref) => {
  const { camera, gl, scene, invalidate } = useThree();
  const spec = ASPECT_SPECS[aspectRatio] ?? ASPECT_SPECS['16:9'];

  useLayoutEffect(() => {
    applyRigToThreeCamera(camera, activeRig, spec.aspectNum);
    invalidate();
  }, [camera, activeRig, spec.aspectNum, invalidate]);

  useImperativeHandle(
    ref,
    () => ({
      captureRigPng: (rigOverride?: StageCameraRig): string => {
        const targetRig = rigOverride ?? activeRig;
        applyRigToThreeCamera(camera, targetRig, spec.aspectNum);
        gl.render(scene, camera);
        return exportCanvasToAspectPngDataUrl(gl.domElement, aspectRatio);
      },
    }),
    [activeRig, aspectRatio, camera, gl, scene, spec.aspectNum],
  );

  return null;
});

OpticalCameraDriver.displayName = 'OpticalCameraDriver';

// ============================================================================
// Left Sandbox Interactive Transform Gizmo Wrapper
// ============================================================================

interface SandboxTransformBridgeProps {
  targetGroup: THREE.Group | null;
  mode: 'translate' | 'rotate';
  roomHalfW: number;
  roomHalfD: number;
  onDraggingChange: (dragging: boolean) => void;
  onCommitTransform: (nextPos: [number, number, number], nextYawDeg: number) => void;
}

const SandboxTransformBridge: React.FC<SandboxTransformBridgeProps> = ({
  targetGroup,
  mode,
  roomHalfW,
  roomHalfD,
  onDraggingChange,
  onCommitTransform,
}) => {
  if (!targetGroup) return null;

  const syncFromObject = (): void => {
    targetGroup.position.y = 0;
    targetGroup.position.x = clamp(targetGroup.position.x, -roomHalfW, roomHalfW);
    targetGroup.position.z = clamp(targetGroup.position.z, -roomHalfD, roomHalfD);

    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(targetGroup.quaternion);
    const yawDeg = normalizeAngleDeg(radToDeg(Math.atan2(fwd.x, fwd.z)));
    onCommitTransform([round2(targetGroup.position.x), 0, round2(targetGroup.position.z)], yawDeg);
  };

  return (
    <TransformControls
      object={targetGroup}
      mode={mode}
      size={0.72}
      showX={mode === 'translate'}
      showY={mode === 'rotate'}
      showZ={mode === 'translate'}
      onMouseDown={() => onDraggingChange(true)}
      onMouseUp={() => {
        onDraggingChange(false);
        syncFromObject();
      }}
      onObjectChange={syncFromObject}
    />
  );
};

// ============================================================================
// Main DualScreenStage3D Component
// ============================================================================

const POSE_IDS = Object.keys(MANNEQUIN_POSES) as MannequinPoseId[];
const ROOM_IDS = Object.keys(ROOM_PRESETS) as RoomPresetId[];

export const DualScreenStage3D: React.FC<DualScreenStage3DProps> = ({
  projectId,
  episodeId,
  aspectRatio,
  bible,
  shot,
  stageLayout,
  onSaveStageLayout,
  onUpdateShot,
  onNotify,
}) => {
  const { lang } = useI18n();
  const txt = getStage3DText(lang);
  const aspectSpec = ASPECT_SPECS[aspectRatio] ?? ASPECT_SPECS['16:9'];

  // WebGL detection & graceful 2D canvas fallback state
  const [webglSupported, setWebglSupported] = useState<boolean>(() => detectWebGLSupport());
  const [force2dFallback, setForce2dFallback] = useState<boolean>(false);
  const use2dMode = !webglSupported || force2dFallback;

  // Local editable stage layout state synced when scene changes
  const [localLayout, setLocalLayout] = useState<StageLayout>(() =>
    ensureInitializedStageLayout(stageLayout, bible, shot),
  );
  const lastSceneIdRef = useRef<string>(stageLayout.sceneId);

  useEffect(() => {
    const initialized = ensureInitializedStageLayout(stageLayout, bible, shot);
    setLocalLayout(initialized);
    if (lastSceneIdRef.current !== stageLayout.sceneId) {
      lastSceneIdRef.current = stageLayout.sceneId;
      setSelectedActorId(initialized.actors[0]?.characterId ?? null);
    }
  }, [stageLayout, bible, shot]);

  // Selected actor & gizmo state
  const [selectedActorId, setSelectedActorId] = useState<string | null>(
    () => localLayout.actors[0]?.characterId ?? null,
  );
  const [selectedGroupObj, setSelectedGroupObj] = useState<THREE.Group | null>(null);
  const [transformMode, setTransformMode] = useState<'translate' | 'rotate'>('translate');
  const [isDraggingGizmo, setIsDraggingGizmo] = useState<boolean>(false);
  const [addCharacterPick, setAddCharacterPick] = useState<string>('');
  const [lookAtPartnerId, setLookAtPartnerId] = useState<string>('');

  useEffect(() => {
    if (
      localLayout.actors.length > 0 &&
      (!selectedActorId || !localLayout.actors.some((a) => a.characterId === selectedActorId))
    ) {
      setSelectedActorId(localLayout.actors[0].characterId);
    } else if (localLayout.actors.length === 0) {
      setSelectedActorId(null);
      setSelectedGroupObj(null);
    }
  }, [localLayout.actors, selectedActorId]);

  const handleSelectedActorRef = useCallback((_charId: string, node: THREE.Group | null) => {
    setSelectedGroupObj((prev) => (prev === node ? prev : node));
  }, []);

  // 180-Degree Line-of-Action pair state
  const [showAxis180, setShowAxis180] = useState<boolean>(true);
  const [axisActorAId, setAxisActorAId] = useState<string>('');
  const [axisActorBId, setAxisActorBId] = useState<string>('');

  useEffect(() => {
    if (localLayout.actors.length >= 2) {
      const validA = localLayout.actors.some((a) => a.characterId === axisActorAId);
      const validB =
        localLayout.actors.some((a) => a.characterId === axisActorBId) &&
        axisActorBId !== axisActorAId;
      if (!validA || !validB) {
        setAxisActorAId(localLayout.actors[0].characterId);
        setAxisActorBId(localLayout.actors[1].characterId);
      }
    }
  }, [localLayout.actors, axisActorAId, axisActorBId]);

  const axisGeometry = useMemo(() => {
    if (localLayout.actors.length < 2) return null;
    const actorA =
      localLayout.actors.find((a) => a.characterId === axisActorAId) ?? localLayout.actors[0];
    const actorB =
      localLayout.actors.find(
        (a) => a.characterId === axisActorBId && a.characterId !== actorA.characterId,
      ) ??
      localLayout.actors.find((a) => a.characterId !== actorA.characterId) ??
      localLayout.actors[1];
    if (!actorA || !actorB) return null;
    return computeAxis180Geometry(actorA, actorB, localLayout.safeSideSign);
  }, [localLayout.actors, localLayout.safeSideSign, axisActorAId, axisActorBId]);

  // Shot Optical Camera State (Rig A, Rig B, Interpolation Mode, Active Slot)
  const [localMode, setLocalMode] = useState<InterpolationMode>(shot.interpolationMode);
  const [localRigA, setLocalRigA] = useState<StageCameraRig>(shot.cameraRigA);
  const [localRigB, setLocalRigB] = useState<StageCameraRig>(() =>
    shot.cameraRigB ?? createDefaultRigBFromRigA(shot.cameraRigA),
  );
  const [activeSlot, setActiveSlot] = useState<'A' | 'B'>('A');
  const [showHud, setShowHud] = useState<boolean>(true);

  // Sync camera rigs when switching to a different shot
  const prevShotIdRef = useRef<string>(shot.id);
  useEffect(() => {
    if (prevShotIdRef.current !== shot.id) {
      prevShotIdRef.current = shot.id;
      setLocalMode(shot.interpolationMode);
      setLocalRigA(shot.cameraRigA);
      setLocalRigB(shot.cameraRigB ?? createDefaultRigBFromRigA(shot.cameraRigA));
      setActiveSlot('A');
      setIsPreviewingMotion(false);
    }
  }, [shot]);

  // A ➔ B Camera Motion Preview Animation
  const [isPreviewingMotion, setIsPreviewingMotion] = useState<boolean>(false);
  const [previewProgress, setPreviewProgress] = useState<number>(0);

  useEffect(() => {
    if (!isPreviewingMotion) return;
    let rafId = 0;
    const durationMs = Math.max(1800, (shot.durationSec || 3) * 650);
    const startTs = performance.now();

    const tick = (now: number): void => {
      const elapsed = now - startTs;
      const t = clamp(elapsed / durationMs, 0, 1);
      setPreviewProgress(t);
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        setIsPreviewingMotion(false);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPreviewingMotion, shot.durationSec]);

  const activeEditingRig = localMode === 'start_end' && activeSlot === 'B' ? localRigB : localRigA;
  const monitorDisplayRig = useMemo(() => {
    if (isPreviewingMotion && localMode === 'start_end') {
      return interpolateCameraRig(localRigA, localRigB, previewProgress);
    }
    return activeEditingRig;
  }, [isPreviewingMotion, localMode, localRigA, localRigB, previewProgress, activeEditingRig]);

  const activeCameraCrossedAxis = useMemo(
    () => isCameraCrossing180Axis(monitorDisplayRig.position, showAxis180 ? axisGeometry : null),
    [monitorDisplayRig.position, showAxis180, axisGeometry],
  );

  // Saving & Exporting states
  const [isSavingLayout, setIsSavingLayout] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const webglMonitorRef = useRef<OpticalMonitorHandle | null>(null);
  const fallbackMonitorRef = useRef<FallbackMonitor2DHandle | null>(null);

  const selectedActor = useMemo(
    () => localLayout.actors.find((a) => a.characterId === selectedActorId) ?? null,
    [localLayout.actors, selectedActorId],
  );

  const roomSpec = ROOM_PRESETS[localLayout.roomPreset] ?? ROOM_PRESETS.interrogation_room;
  const roomHalfW = round2(roomSpec.dimensions[0] * 0.46);
  const roomHalfD = round2(roomSpec.dimensions[2] * 0.46);

  // ============================================================================
  // Stage & Actor Mutation Handlers
  // ============================================================================

  const updateSelectedActor = useCallback(
    (patcher: (prev: StageActorState) => StageActorState) => {
      if (!selectedActorId) return;
      setLocalLayout((prev) => ({
        ...prev,
        actors: prev.actors.map((a) => (a.characterId === selectedActorId ? patcher(a) : a)),
      }));
    },
    [selectedActorId],
  );

  const handleCommitGizmoTransform = useCallback(
    (nextPos: [number, number, number], nextYawDeg: number) => {
      if (!selectedActorId) return;
      setLocalLayout((prev) => ({
        ...prev,
        actors: prev.actors.map((a) =>
          a.characterId === selectedActorId
            ? { ...a, position: nextPos, bodyYawDeg: nextYawDeg }
            : a,
        ),
      }));
    },
    [selectedActorId],
  );

  const handleMoveActor2D = useCallback((charId: string, nextX: number, nextZ: number) => {
    setLocalLayout((prev) => ({
      ...prev,
      actors: prev.actors.map((a) =>
        a.characterId === charId ? { ...a, position: [nextX, 0, nextZ] } : a,
      ),
    }));
  }, []);

  const handleRoomPresetChange = (nextPresetRaw: string): void => {
    if (!isRoomPresetId(nextPresetRaw)) return;
    setLocalLayout((prev) => ({
      ...prev,
      roomPreset: nextPresetRaw,
      fixtures: swapRoomPresetFixtures(nextPresetRaw, prev.fixtures),
    }));
  };

  const handleAddCharacterToStage = (): void => {
    const candidate =
      bible.characters.find((c) => c.id === addCharacterPick) ??
      bible.characters.find(
        (c) => !localLayout.actors.some((existing) => existing.characterId === c.id),
      );
    if (!candidate) return;
    if (localLayout.actors.some((a) => a.characterId === candidate.id)) {
      setSelectedActorId(candidate.id);
      return;
    }
    const created = createActorFromCharacter(candidate, localLayout.actors.length);
    setLocalLayout((prev) => ({
      ...prev,
      actors: [...prev.actors, created],
    }));
    setSelectedActorId(created.characterId);
    setAddCharacterPick('');
  };

  const handleRemoveSelectedActor = (): void => {
    if (!selectedActorId) return;
    setSelectedGroupObj(null);
    setLocalLayout((prev) => {
      const remaining = prev.actors.filter((a) => a.characterId !== selectedActorId);
      setSelectedActorId(remaining[0]?.characterId ?? null);
      return { ...prev, actors: remaining };
    });
  };

  const handleSelectPose = (poseId: MannequinPoseId): void => {
    const spec = MANNEQUIN_POSES[poseId];
    updateSelectedActor((prev) => ({
      ...prev,
      pose: poseId,
      headYawDeg: spec.defaultHeadYawDeg ?? prev.headYawDeg,
      headPitchDeg: spec.defaultHeadPitchDeg ?? prev.headPitchDeg,
    }));
  };

  const handleLookAtPartner = (): void => {
    if (!selectedActor) return;
    const others = localLayout.actors.filter((a) => a.characterId !== selectedActor.characterId);
    const partner = others.find((a) => a.characterId === lookAtPartnerId) ?? others[0] ?? null;
    if (!partner) return;

    const solved = computeLookAtPartnerAngles(selectedActor, partner);
    updateSelectedActor((prev) => ({
      ...prev,
      bodyYawDeg: solved.bodyYawDeg,
      headYawDeg: solved.headYawDeg,
      headPitchDeg: solved.headPitchDeg,
      lookAtTarget: solved.lookAtTarget,
    }));
    onNotify?.(txt.toastLookAtApplied);
  };

  // ============================================================================
  // 180-Degree Safe Side & 3-Camera Rig Solver
  // ============================================================================

  const handleFlipSafeSide = (): void => {
    setLocalLayout((prev) => {
      const nextSign: 1 | -1 = prev.safeSideSign === 1 ? -1 : 1;
      if (prev.actors.length >= 2) {
        const a = prev.actors.find((x) => x.characterId === axisActorAId) ?? prev.actors[0];
        const b =
          prev.actors.find(
            (x) => x.characterId === axisActorBId && x.characterId !== a.characterId,
          ) ?? prev.actors[1];
        const rig3 = compute180DegreeRig(a, b, nextSign);
        return { ...prev, safeSideSign: nextSign, cameras: rig3.cameras };
      }
      return { ...prev, safeSideSign: nextSign };
    });
  };

  const handleGenerate180ThreeCamRig = (): void => {
    if (localLayout.actors.length < 2) return;
    const actorA =
      localLayout.actors.find((a) => a.characterId === axisActorAId) ?? localLayout.actors[0];
    const actorB =
      localLayout.actors.find(
        (a) => a.characterId === axisActorBId && a.characterId !== actorA.characterId,
      ) ?? localLayout.actors[1];
    if (!actorA || !actorB) return;

    const solved = compute180DegreeRig(actorA, actorB, localLayout.safeSideSign);
    const masterCam: StageCameraRig = {
      ...solved.master,
      name:
        lang === 'zh'
          ? `Master (35mm) 全景主镜`
          : `Master (35mm) Establishing`,
    };
    const otsACam: StageCameraRig = {
      ...solved.otsA,
      name:
        lang === 'zh'
          ? `OTS A->B (50mm) 拍 ${actorB.label}`
          : `OTS A->B (50mm) on ${actorB.label}`,
    };
    const otsBCam: StageCameraRig = {
      ...solved.otsB,
      name:
        lang === 'zh'
          ? `OTS B->A (50mm) 拍 ${actorA.label}`
          : `OTS B->A (50mm) on ${actorA.label}`,
    };
    const nextCameras = [masterCam, otsACam, otsBCam];

    setLocalLayout((prev) => ({
      ...prev,
      cameras: nextCameras,
    }));

    // Match current shot preset if ots_a / ots_b, otherwise apply Master to active rig
    const matched =
      shot.cameraPreset === 'ots_a'
        ? otsACam
        : shot.cameraPreset === 'ots_b'
          ? otsBCam
          : masterCam;
    if (localMode === 'start_end' && activeSlot === 'B') {
      setLocalRigB(matched);
    } else {
      setLocalRigA(matched);
    }
    onNotify?.(txt.toastRigGenerated);
  };

  const handleSaveLayoutClick = async (): Promise<void> => {
    setIsSavingLayout(true);
    try {
      const normalizedToSave: StageLayout = {
        ...localLayout,
        schemaVersion: SCHEMA_VERSION,
      };
      await onSaveStageLayout(normalizedToSave);
      onNotify?.(txt.toastLayoutSaved);
    } finally {
      setIsSavingLayout(false);
    }
  };

  const handleRevertLayoutClick = (): void => {
    setLocalLayout(ensureInitializedStageLayout(stageLayout, bible, shot));
    onNotify?.(txt.toastLayoutReset);
  };

  // ============================================================================
  // Active Camera Rig Controls & Frame A / Frame B Blockout Export
  // ============================================================================

  const updateActiveRig = (patcher: (prev: StageCameraRig) => StageCameraRig): void => {
    setIsPreviewingMotion(false);
    if (localMode === 'start_end' && activeSlot === 'B') {
      setLocalRigB((prev) => patcher(prev));
    } else {
      setLocalRigA((prev) => patcher(prev));
    }
  };

  const handleSelectLens = (mm: FocalLengthMm): void => {
    updateActiveRig((prev) => ({ ...prev, focalLengthMm: mm }));
  };

  const handleApplyStagePresetCam = (cam: StageCameraRig): void => {
    setIsPreviewingMotion(false);
    if (localMode === 'start_end' && activeSlot === 'B') {
      setLocalRigB({ ...cam, id: `${cam.id}_b` });
    } else {
      setLocalRigA({ ...cam });
    }
  };

  const handleSwitchMode = (nextMode: InterpolationMode): void => {
    setIsPreviewingMotion(false);
    setLocalMode(nextMode);
    if (nextMode === 'single') {
      setActiveSlot('A');
    } else if (!localRigB) {
      setLocalRigB(createDefaultRigBFromRigA(localRigA));
    }
  };

  const captureCleanDataUrlForRig = (targetRig: StageCameraRig): string => {
    if (!use2dMode && webglMonitorRef.current) {
      return webglMonitorRef.current.captureRigPng(targetRig);
    }
    if (fallbackMonitorRef.current) {
      return fallbackMonitorRef.current.captureRigPng(targetRig);
    }
    throw new Error('Optical monitor capture handle is not mounted');
  };

  const handleExportFrameA = async (): Promise<void> => {
    if (isExporting) return;
    setIsExporting(true);
    setIsPreviewingMotion(false);
    try {
      setActiveSlot('A');
      await waitAnimationFrames(2);
      const dataUrlA = captureCleanDataUrlForRig(localRigA);

      const savedA = await saveBlockoutApi(projectId, {
        episodeId,
        shotId: shot.id,
        slot: 'A',
        dataUrl: dataUrlA,
        updateStoryboard: true,
      });

      const nextStatus =
        !shot.status || shot.status === 'planned' ? 'blockout_ready' : shot.status;

      await onUpdateShot({
        ...shot,
        focalLengthMm: localRigA.focalLengthMm,
        cameraPreset: localRigA.preset,
        interpolationMode: localMode,
        cameraRigA: localRigA,
        cameraRigB: localMode === 'start_end' ? localRigB : shot.cameraRigB,
        blockoutAPath: savedA.relativePath,
        status: nextStatus,
      });

      onNotify?.(txt.toastFrameASaved);
    } catch (err) {
      console.error('[StageCut Stage3D] Export Frame A failed:', err);
      onNotify?.(txt.toastExportError);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportDualFramesAB = async (): Promise<void> => {
    if (isExporting) return;
    setIsExporting(true);
    setIsPreviewingMotion(false);
    try {
      // 1. Ensure start_end mode and a distinct cinematic cameraRigB if absent or identical
      const samePos =
        Math.hypot(
          localRigA.position[0] - localRigB.position[0],
          localRigA.position[1] - localRigB.position[1],
          localRigA.position[2] - localRigB.position[2],
        ) < 0.02;
      const ensuredRigB =
        !shot.cameraRigB && samePos ? createDefaultRigBFromRigA(localRigA) : localRigB;

      setLocalMode('start_end');
      setLocalRigB(ensuredRigB);

      // 2. Switch monitor to Rig A, wait 2 rAF ticks, capture & save Frame A
      setActiveSlot('A');
      await waitAnimationFrames(2);
      const dataUrlA = captureCleanDataUrlForRig(localRigA);
      const savedA = await saveBlockoutApi(projectId, {
        episodeId,
        shotId: shot.id,
        slot: 'A',
        dataUrl: dataUrlA,
        updateStoryboard: true,
      });

      // 3. Switch monitor to Rig B, wait 2 rAF ticks, capture & save Frame B
      setActiveSlot('B');
      await waitAnimationFrames(2);
      const dataUrlB = captureCleanDataUrlForRig(ensuredRigB);
      const savedB = await saveBlockoutApi(projectId, {
        episodeId,
        shotId: shot.id,
        slot: 'B',
        dataUrl: dataUrlB,
        updateStoryboard: true,
      });

      const nextStatus =
        !shot.status || shot.status === 'planned' ? 'blockout_ready' : shot.status;

      await onUpdateShot({
        ...shot,
        interpolationMode: 'start_end',
        focalLengthMm: localRigA.focalLengthMm,
        cameraPreset: localRigA.preset,
        cameraRigA: localRigA,
        cameraRigB: ensuredRigB,
        blockoutAPath: savedA.relativePath,
        blockoutBPath: savedB.relativePath,
        status: nextStatus,
      });

      onNotify?.(txt.toastFrameABSaved);
    } catch (err) {
      console.error('[StageCut Stage3D] Export Dual A->B failed:', err);
      onNotify?.(txt.toastExportError);
    } finally {
      setIsExporting(false);
    }
  };

  // Compute CSS dimensions for aspect-locked monitor frame inside 406px inner height well
  const monitorFrameStyle = useMemo((): React.CSSProperties => {
    if (aspectRatio === '9:16') {
      return { height: '100%', aspectRatio: '9 / 16' };
    }
    if (aspectRatio === '2.39:1') {
      return { width: '100%', aspectRatio: '1920 / 804' };
    }
    return { width: '100%', aspectRatio: '16 / 9' };
  }, [aspectRatio]);

  const unplacedCharacters = useMemo(
    () =>
      bible.characters.filter(
        (c) => !localLayout.actors.some((actor) => actor.characterId === c.id),
      ),
    [bible.characters, localLayout.actors],
  );

  const partnerOptions = useMemo(
    () =>
      selectedActor
        ? localLayout.actors.filter((a) => a.characterId !== selectedActor.characterId)
        : [],
    [localLayout.actors, selectedActor],
  );

  return (
    <section className="sc-stage3d" data-testid="dual-screen-stage-3d">
      {/* Top Stage Continuity & 180° Rig Bar */}
      <div className="sc-stage3d-topbar">
        <div className="sc-stage3d-topbar__group">
          <Compass size={16} color="var(--accent)" />
          <strong>
            #{shot.index} · {shot.title ?? shot.id}
          </strong>
          <span className="sc-badge">Scene: {localLayout.sceneId}</span>

          <select
            className="sc-select"
            style={{ width: 'auto', minWidth: 210 }}
            aria-label={txt.roomPresetLabel}
            value={localLayout.roomPreset}
            onChange={(e) => handleRoomPresetChange(e.target.value)}
          >
            {ROOM_IDS.map((pid) => (
              <option key={pid} value={pid}>
                {lang === 'zh' ? ROOM_PRESETS[pid].nameZh : ROOM_PRESETS[pid].nameEn}
              </option>
            ))}
          </select>
        </div>

        <div className="sc-stage3d-topbar__group">
          {localLayout.actors.length >= 2 ? (
            <>
              {localLayout.actors.length >= 3 ? (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {txt.axisPairLabel}:
                  </span>
                  <select
                    className="sc-select"
                    style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                    value={axisActorAId}
                    onChange={(e) => setAxisActorAId(e.target.value)}
                  >
                    {localLayout.actors.map((a) => (
                      <option key={a.characterId} value={a.characterId}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                  <span>↔</span>
                  <select
                    className="sc-select"
                    style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                    value={axisActorBId}
                    onChange={(e) => setAxisActorBId(e.target.value)}
                  >
                    {localLayout.actors
                      .filter((a) => a.characterId !== axisActorAId)
                      .map((a) => (
                        <option key={a.characterId} value={a.characterId}>
                          {a.label}
                        </option>
                      ))}
                  </select>
                </div>
              ) : null}

              <button
                type="button"
                className={`sc-btn sc-btn--sm${showAxis180 ? ' sc-btn--primary' : ''}`}
                onClick={() => setShowAxis180((v) => !v)}
              >
                <Layers size={13} />
                <span>{txt.toggleAxis180}</span>
              </button>

              <button
                type="button"
                className="sc-btn sc-btn--sm"
                onClick={handleFlipSafeSide}
                title={txt.btnFlipSafeSide}
              >
                <FlipHorizontal size={13} />
                <span>
                  {localLayout.safeSideSign === 1 ? txt.safeSidePlus : txt.safeSideMinus}
                </span>
              </button>

              <button
                type="button"
                className="sc-btn sc-btn--sm sc-btn--primary"
                onClick={handleGenerate180ThreeCamRig}
              >
                <Sparkles size={13} />
                <span>{txt.btnGenerate180Rigs}</span>
              </button>
            </>
          ) : (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {txt.axisSingleActorHint}
            </span>
          )}

          {webglSupported ? (
            <button
              type="button"
              className="sc-btn sc-btn--sm sc-btn--ghost"
              onClick={() => setForce2dFallback((v) => !v)}
            >
              <span>{force2dFallback ? txt.mode3dToggle : txt.mode2dToggle}</span>
            </button>
          ) : null}

          <button
            type="button"
            className="sc-btn sc-btn--sm"
            onClick={handleRevertLayoutClick}
          >
            <RotateCcw size={13} />
            <span>{txt.btnLoadResetLayout}</span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--sm sc-btn--primary"
            disabled={isSavingLayout}
            onClick={() => void handleSaveLayoutClick()}
          >
            <Save size={13} />
            <span>{isSavingLayout ? txt.savingLayout : txt.btnSaveLayout}</span>
          </button>
        </div>
      </div>

      {/* Headless / Fallback Informational Banner */}
      {!webglSupported ? (
        <div className="sc-stage3d-fallback-banner">
          <div>
            <strong>{txt.fallbackBannerTitle}</strong> · {txt.fallbackBannerDesc}
          </div>
          <button
            type="button"
            className="sc-btn sc-btn--sm"
            onClick={() => setWebglSupported(detectWebGLSupport())}
          >
            {txt.btnRetryWebGL}
          </button>
        </div>
      ) : null}

      {/* Dual-Screen Viewports: Left God's-Eye Sandbox + Right Optical Focal-Length Monitor */}
      <div className="sc-stage3d-viewports">
        {/* LEFT VIEWPORT: God's-Eye Sandbox */}
        <div className="sc-stage3d-pane">
          <div className="sc-stage3d-pane__header">
            <div className="sc-stage3d-pane__title">
              <strong>{txt.sandboxTitle}</strong>
              <span>
                {lang === 'zh' ? roomSpec.compassSummaryZh : roomSpec.compassSummaryEn}
              </span>
            </div>

            <div className="sc-stage3d-topbar__group">
              <button
                type="button"
                className={`sc-btn sc-btn--sm${
                  transformMode === 'translate' ? ' sc-btn--primary' : ''
                }`}
                onClick={() => setTransformMode('translate')}
              >
                <Move size={13} />
                <span>{txt.modeTranslate}</span>
              </button>
              <button
                type="button"
                className={`sc-btn sc-btn--sm${
                  transformMode === 'rotate' ? ' sc-btn--primary' : ''
                }`}
                onClick={() => setTransformMode('rotate')}
              >
                <RotateCw size={13} />
                <span>{txt.modeRotate}</span>
              </button>
            </div>
          </div>

          <div className="sc-stage3d-sandbox-wrap">
            {use2dMode ? (
              <FallbackSandbox2D
                roomPreset={localLayout.roomPreset}
                fixtures={localLayout.fixtures}
                actors={localLayout.actors}
                selectedActorId={selectedActorId}
                cameraRigA={localRigA}
                cameraRigB={localMode === 'start_end' ? localRigB : undefined}
                interpolationMode={localMode}
                activeSlot={activeSlot}
                axisGeometry={axisGeometry}
                showAxis180={showAxis180}
                aspectNum={aspectSpec.aspectNum}
                lang={lang}
                onSelectActor={setSelectedActorId}
                onMoveActorXZ={handleMoveActor2D}
              />
            ) : (
              <StageWebGLErrorBoundary
                onErrorFallback={() => setWebglSupported(false)}
                fallback={
                  <FallbackSandbox2D
                    roomPreset={localLayout.roomPreset}
                    fixtures={localLayout.fixtures}
                    actors={localLayout.actors}
                    selectedActorId={selectedActorId}
                    cameraRigA={localRigA}
                    cameraRigB={localMode === 'start_end' ? localRigB : undefined}
                    interpolationMode={localMode}
                    activeSlot={activeSlot}
                    axisGeometry={axisGeometry}
                    showAxis180={showAxis180}
                    aspectNum={aspectSpec.aspectNum}
                    lang={lang}
                    onSelectActor={setSelectedActorId}
                    onMoveActorXZ={handleMoveActor2D}
                  />
                }
              >
                <Canvas
                  camera={{ position: [0, 5.4, 6.2], fov: 46, near: 0.1, far: 100 }}
                  dpr={[1, 1.5]}
                >
                  <color attach="background" args={['#070b13']} />

                  <RoomWhitebox
                    roomPreset={localLayout.roomPreset}
                    fixtures={localLayout.fixtures}
                    sandboxMode={true}
                    lang={lang}
                  />

                  {localLayout.actors.map((actor) => {
                    const isSel = actor.characterId === selectedActorId;
                    return (
                      <ArticulatedMannequin
                        key={actor.characterId}
                        actor={actor}
                        selected={isSel}
                        sandboxMode={true}
                        lang={lang}
                        onSelect={setSelectedActorId}
                        groupRefCallback={isSel ? handleSelectedActorRef : undefined}
                      />
                    );
                  })}

                  <SandboxTransformBridge
                    targetGroup={selectedGroupObj}
                    mode={transformMode}
                    roomHalfW={roomHalfW}
                    roomHalfD={roomHalfD}
                    onDraggingChange={setIsDraggingGizmo}
                    onCommitTransform={handleCommitGizmoTransform}
                  />

                  <CameraFrustumGizmo
                    cameraRigA={localRigA}
                    cameraRigB={localMode === 'start_end' ? localRigB : undefined}
                    interpolationMode={localMode}
                    activeSlot={activeSlot}
                    stageCameras={localLayout.cameras}
                    aspectNum={aspectSpec.aspectNum}
                    axisGeometry={axisGeometry}
                    showAxis180={showAxis180}
                    lang={lang}
                    onSelectSlot={(slot) => setActiveSlot(slot)}
                    onApplyStageCamera={handleApplyStagePresetCam}
                  />

                  <OrbitControls
                    makeDefault
                    enabled={!isDraggingGizmo}
                    enableDamping
                    dampingFactor={0.08}
                    maxPolarAngle={Math.PI * 0.49}
                    minDistance={1.8}
                    maxDistance={18}
                  />
                </Canvas>
              </StageWebGLErrorBoundary>
            )}
          </div>
        </div>

        {/* RIGHT VIEWPORT: True Optical Focal-Length Director's Monitor */}
        <div className="sc-stage3d-pane">
          <div className="sc-stage3d-pane__header">
            <div className="sc-stage3d-pane__title">
              <strong>{txt.monitorTitle}</strong>
              <span>
                {lang === 'zh' ? aspectSpec.labelZh : aspectSpec.labelEn} ·{' '}
                {monitorDisplayRig.focalLengthMm}mm
              </span>
            </div>

            <div className="sc-stage3d-topbar__group">
              {localMode === 'start_end' ? (
                <>
                  <button
                    type="button"
                    className={`sc-stage3d-chip${
                      activeSlot === 'A' && !isPreviewingMotion ? ' sc-stage3d-chip--active' : ''
                    }`}
                    onClick={() => {
                      setIsPreviewingMotion(false);
                      setActiveSlot('A');
                    }}
                  >
                    {txt.slotFrameA}
                  </button>
                  <button
                    type="button"
                    className={`sc-stage3d-chip sc-stage3d-chip--amber${
                      activeSlot === 'B' && !isPreviewingMotion ? ' sc-stage3d-chip--active' : ''
                    }`}
                    onClick={() => {
                      setIsPreviewingMotion(false);
                      setActiveSlot('B');
                    }}
                  >
                    {txt.slotFrameB}
                  </button>
                  <button
                    type="button"
                    className="sc-btn sc-btn--sm"
                    onClick={() => setIsPreviewingMotion((v) => !v)}
                  >
                    {isPreviewingMotion ? <Square size={12} /> : <Play size={12} />}
                    <span>{isPreviewingMotion ? txt.btnStopPreview : txt.btnPreviewMotion}</span>
                  </button>
                </>
              ) : null}

              <button
                type="button"
                className={`sc-btn sc-btn--sm${showHud ? ' sc-btn--primary' : ''}`}
                onClick={() => setShowHud((v) => !v)}
              >
                <Grid size={13} />
                <span>{txt.toggleHud}</span>
              </button>
            </div>
          </div>

          <div className="sc-stage3d-monitor-well">
            <div className="sc-stage3d-monitor-frame" style={monitorFrameStyle}>
              {use2dMode ? (
                <FallbackMonitor2D
                  ref={fallbackMonitorRef}
                  aspectRatio={aspectRatio}
                  roomPreset={localLayout.roomPreset}
                  fixtures={localLayout.fixtures}
                  actors={localLayout.actors}
                  activeRig={monitorDisplayRig}
                />
              ) : (
                <StageWebGLErrorBoundary
                  onErrorFallback={() => setWebglSupported(false)}
                  fallback={
                    <FallbackMonitor2D
                      ref={fallbackMonitorRef}
                      aspectRatio={aspectRatio}
                      roomPreset={localLayout.roomPreset}
                      fixtures={localLayout.fixtures}
                      actors={localLayout.actors}
                      activeRig={monitorDisplayRig}
                    />
                  }
                >
                  <Canvas
                    gl={{ preserveDrawingBuffer: true, antialias: true }}
                    dpr={[1, 1.5]}
                  >
                    <color attach="background" args={['#090d16']} />
                    <OpticalCameraDriver
                      ref={webglMonitorRef}
                      activeRig={monitorDisplayRig}
                      aspectRatio={aspectRatio}
                    />
                    <RoomWhitebox
                      roomPreset={localLayout.roomPreset}
                      fixtures={localLayout.fixtures}
                      sandboxMode={false}
                      lang={lang}
                    />
                    {localLayout.actors.map((actor) => (
                      <ArticulatedMannequin
                        key={actor.characterId}
                        actor={actor}
                        sandboxMode={false}
                        lang={lang}
                      />
                    ))}
                  </Canvas>
                </StageWebGLErrorBoundary>
              )}

              {/* Pure HTML Cinema HUD Overlay — Never Baked into Captured PNG! */}
              <SafeFrameHud
                visible={showHud}
                aspectRatio={aspectRatio}
                activeRig={monitorDisplayRig}
                interpolationMode={localMode}
                activeSlot={activeSlot}
                isPreviewingMotion={isPreviewingMotion}
                crossedAxis={activeCameraCrossedAxis}
                lang={lang}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Dual Control Panels: Left Actor & 12-Pose Inspector + Right Camera & Blockout Exporter */}
      <div className="sc-stage3d-inspectors">
        {/* LEFT INSPECTOR: Stage Actors, 12 Poses, Head Yaw/Pitch & Look-At Partner */}
        <div className="sc-card">
          <div className="sc-card__header">
            <strong>{txt.actorsPanelTitle}</strong>

            <div className="sc-stage3d-topbar__group">
              {unplacedCharacters.length > 0 ? (
                <>
                  <select
                    className="sc-select"
                    style={{ width: 'auto', padding: '4px 8px', fontSize: 12 }}
                    value={addCharacterPick}
                    onChange={(e) => setAddCharacterPick(e.target.value)}
                  >
                    <option value="">{txt.addActorPlaceholder}</option>
                    {unplacedCharacters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.heightCm}cm)
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="sc-btn sc-btn--sm"
                    onClick={handleAddCharacterToStage}
                  >
                    <UserPlus size={13} />
                    <span>{txt.btnAddActor}</span>
                  </button>
                </>
              ) : null}

              {selectedActor ? (
                <button
                  type="button"
                  className="sc-btn sc-btn--sm sc-btn--danger"
                  onClick={handleRemoveSelectedActor}
                >
                  <Trash2 size={13} />
                  <span>{txt.btnRemoveActor}</span>
                </button>
              ) : null}
            </div>
          </div>

          <div className="sc-card__body">
            {localLayout.actors.length === 0 ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
                  {txt.noActorsHint}
                </span>
                {bible.characters.length > 0 ? (
                  <button
                    type="button"
                    className="sc-btn sc-btn--sm sc-btn--primary"
                    onClick={handleAddCharacterToStage}
                  >
                    <UserPlus size={13} />
                    <span>{txt.btnAutoPopulateActors}</span>
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {/* Actor Selector Chips */}
                <div className="sc-stage3d-actor-chips">
                  {localLayout.actors.map((actor) => {
                    const isSel = actor.characterId === selectedActorId;
                    return (
                      <button
                        key={actor.characterId}
                        type="button"
                        className={`sc-stage3d-chip${isSel ? ' sc-stage3d-chip--active' : ''}`}
                        onClick={() => setSelectedActorId(actor.characterId)}
                      >
                        <span
                          className="sc-stage3d-actor-dot"
                          style={{ backgroundColor: actor.color }}
                        />
                        <span>{actor.label}</span>
                        <span style={{ fontSize: 11, opacity: 0.75 }}>
                          {actor.heightCm}
                          {txt.heightBadgeUnit}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {selectedActor ? (
                  <>
                    {/* 12 Cinema Pose Selector + Look At Partner */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <span className="sc-field__label">{txt.poseSectionLabel}</span>

                      <div className="sc-stage3d-topbar__group">
                        {partnerOptions.length >= 2 ? (
                          <select
                            className="sc-select"
                            style={{ width: 'auto', padding: '3px 7px', fontSize: 11 }}
                            value={lookAtPartnerId || partnerOptions[0].characterId}
                            onChange={(e) => setLookAtPartnerId(e.target.value)}
                          >
                            {partnerOptions.map((p) => (
                              <option key={p.characterId} value={p.characterId}>
                                {p.label}
                              </option>
                            ))}
                          </select>
                        ) : null}

                        {partnerOptions.length >= 1 ? (
                          <button
                            type="button"
                            className="sc-btn sc-btn--sm sc-btn--primary"
                            onClick={handleLookAtPartner}
                          >
                            <Eye size={13} />
                            <span>{txt.btnLookAtPartner}</span>
                          </button>
                        ) : null}

                        <button
                          type="button"
                          className="sc-btn sc-btn--sm"
                          onClick={() =>
                            updateSelectedActor((prev) => ({
                              ...prev,
                              headYawDeg: 0,
                              headPitchDeg: 0,
                            }))
                          }
                        >
                          <span>{txt.btnResetHead}</span>
                        </button>
                      </div>
                    </div>

                    <div className="sc-stage3d-pose-grid">
                      {POSE_IDS.map((pid) => {
                        const pSpec = MANNEQUIN_POSES[pid];
                        const active = selectedActor.pose === pid;
                        return (
                          <button
                            key={pid}
                            type="button"
                            className={`sc-stage3d-pose-btn${
                              active ? ' sc-stage3d-pose-btn--active' : ''
                            }`}
                            onClick={() => handleSelectPose(pid)}
                          >
                            {lang === 'zh' ? pSpec.nameZh : pSpec.nameEn}
                          </button>
                        );
                      })}
                    </div>

                    {/* Numeric Position, Body Yaw & Head Gaze Sliders */}
                    <div className="sc-stage3d-sliders-grid">
                      <label className="sc-stage3d-slider-item">
                        <div className="sc-stage3d-slider-item__head">
                          <span>{txt.sliderPosX}</span>
                          <code>{selectedActor.position[0].toFixed(2)}</code>
                        </div>
                        <input
                          type="range"
                          min={-roomHalfW}
                          max={roomHalfW}
                          step={0.05}
                          value={selectedActor.position[0]}
                          onChange={(e) =>
                            updateSelectedActor((prev) => ({
                              ...prev,
                              position: [Number(e.target.value), 0, prev.position[2]],
                            }))
                          }
                        />
                      </label>

                      <label className="sc-stage3d-slider-item">
                        <div className="sc-stage3d-slider-item__head">
                          <span>{txt.sliderPosZ}</span>
                          <code>{selectedActor.position[2].toFixed(2)}</code>
                        </div>
                        <input
                          type="range"
                          min={-roomHalfD}
                          max={roomHalfD}
                          step={0.05}
                          value={selectedActor.position[2]}
                          onChange={(e) =>
                            updateSelectedActor((prev) => ({
                              ...prev,
                              position: [prev.position[0], 0, Number(e.target.value)],
                            }))
                          }
                        />
                      </label>

                      <label className="sc-stage3d-slider-item">
                        <div className="sc-stage3d-slider-item__head">
                          <span>{txt.sliderBodyYaw}</span>
                          <code>{Math.round(selectedActor.bodyYawDeg)}°</code>
                        </div>
                        <input
                          type="range"
                          min={-180}
                          max={180}
                          step={1}
                          value={selectedActor.bodyYawDeg}
                          onChange={(e) =>
                            updateSelectedActor((prev) => ({
                              ...prev,
                              bodyYawDeg: Number(e.target.value),
                            }))
                          }
                        />
                      </label>

                      <label className="sc-stage3d-slider-item">
                        <div className="sc-stage3d-slider-item__head">
                          <span>{txt.sliderHeadYaw}</span>
                          <code>{Math.round(selectedActor.headYawDeg)}°</code>
                        </div>
                        <input
                          type="range"
                          min={HEAD_YAW_MIN}
                          max={HEAD_YAW_MAX}
                          step={1}
                          value={clamp(selectedActor.headYawDeg, HEAD_YAW_MIN, HEAD_YAW_MAX)}
                          onChange={(e) =>
                            updateSelectedActor((prev) => ({
                              ...prev,
                              headYawDeg: Number(e.target.value),
                            }))
                          }
                        />
                      </label>

                      <label className="sc-stage3d-slider-item">
                        <div className="sc-stage3d-slider-item__head">
                          <span>{txt.sliderHeadPitch}</span>
                          <code>{Math.round(selectedActor.headPitchDeg)}°</code>
                        </div>
                        <input
                          type="range"
                          min={HEAD_PITCH_MIN}
                          max={HEAD_PITCH_MAX}
                          step={1}
                          value={clamp(selectedActor.headPitchDeg, HEAD_PITCH_MIN, HEAD_PITCH_MAX)}
                          onChange={(e) =>
                            updateSelectedActor((prev) => ({
                              ...prev,
                              headPitchDeg: Number(e.target.value),
                            }))
                          }
                        />
                      </label>
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        </div>

        {/* RIGHT INSPECTOR: Prime Lenses, A➔B Camera Rigs & Clean PNG Blockout Exporter */}
        <div className="sc-card">
          <div className="sc-card__header">
            <strong>{txt.camerasPanelTitle}</strong>

            <div className="sc-stage3d-topbar__group">
              <button
                type="button"
                className={`sc-stage3d-chip${
                  localMode === 'single' ? ' sc-stage3d-chip--active' : ''
                }`}
                onClick={() => handleSwitchMode('single')}
              >
                {txt.modeSingleFrame}
              </button>
              <button
                type="button"
                className={`sc-stage3d-chip sc-stage3d-chip--amber${
                  localMode === 'start_end' ? ' sc-stage3d-chip--active' : ''
                }`}
                onClick={() => handleSwitchMode('start_end')}
              >
                {txt.modeStartEnd}
              </button>
            </div>
          </div>

          <div className="sc-card__body">
            {/* Stage 180° Preset Cameras Quick Apply */}
            {localLayout.cameras.length > 0 ? (
              <div className="sc-field">
                <span className="sc-field__label">{txt.btnApplyPresetCam}</span>
                <div className="sc-stage3d-cam-chips">
                  {localLayout.cameras.map((cam) => (
                    <button
                      key={cam.id}
                      type="button"
                      className="sc-btn sc-btn--sm"
                      onClick={() => handleApplyStagePresetCam(cam)}
                    >
                      <Camera size={12} />
                      <span>{cam.name}</span>
                    </button>
                  ))}

                  {localMode === 'start_end' ? (
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm"
                      onClick={() => {
                        setLocalRigB(createDefaultRigBFromRigA(localRigA));
                        setActiveSlot('B');
                      }}
                    >
                      <span>{txt.btnCopyAtoB}</span>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* 1-Click Optical Focal Length Selector (16 / 35 / 50 / 85mm) */}
            <div className="sc-field">
              <span className="sc-field__label">{txt.lensSectionLabel}</span>
              <div className="sc-stage3d-lens-row">
                {FOCAL_LENGTH_OPTIONS.map((mm) => {
                  const isActive = activeEditingRig.focalLengthMm === mm;
                  return (
                    <button
                      key={mm}
                      type="button"
                      className={`sc-stage3d-chip${isActive ? ' sc-stage3d-chip--active' : ''}`}
                      onClick={() => handleSelectLens(mm)}
                    >
                      <strong>{mm}mm</strong>
                      <span style={{ fontSize: 10, opacity: 0.75 }}>
                        {computeVerticalFovDeg(mm, aspectSpec.aspectNum)}°
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Camera Position, Height, Target & Roll Controls */}
            <div className="sc-stage3d-sliders-grid">
              <label className="sc-stage3d-slider-item">
                <div className="sc-stage3d-slider-item__head">
                  <span>{txt.camPosX}</span>
                  <code>{activeEditingRig.position[0].toFixed(2)}</code>
                </div>
                <input
                  type="range"
                  min={-6}
                  max={6}
                  step={0.05}
                  value={activeEditingRig.position[0]}
                  onChange={(e) =>
                    updateActiveRig((prev) => ({
                      ...prev,
                      position: [Number(e.target.value), prev.position[1], prev.position[2]],
                    }))
                  }
                />
              </label>

              <label className="sc-stage3d-slider-item">
                <div className="sc-stage3d-slider-item__head">
                  <span>{txt.camPosY}</span>
                  <code>{activeEditingRig.position[1].toFixed(2)}</code>
                </div>
                <input
                  type="range"
                  min={0.25}
                  max={3.8}
                  step={0.05}
                  value={activeEditingRig.position[1]}
                  onChange={(e) =>
                    updateActiveRig((prev) => ({
                      ...prev,
                      position: [prev.position[0], Number(e.target.value), prev.position[2]],
                    }))
                  }
                />
              </label>

              <label className="sc-stage3d-slider-item">
                <div className="sc-stage3d-slider-item__head">
                  <span>{txt.camPosZ}</span>
                  <code>{activeEditingRig.position[2].toFixed(2)}</code>
                </div>
                <input
                  type="range"
                  min={-6}
                  max={6}
                  step={0.05}
                  value={activeEditingRig.position[2]}
                  onChange={(e) =>
                    updateActiveRig((prev) => ({
                      ...prev,
                      position: [prev.position[0], prev.position[1], Number(e.target.value)],
                    }))
                  }
                />
              </label>

              <label className="sc-stage3d-slider-item">
                <div className="sc-stage3d-slider-item__head">
                  <span>{txt.camTargetX}</span>
                  <code>{activeEditingRig.target[0].toFixed(2)}</code>
                </div>
                <input
                  type="range"
                  min={-4.5}
                  max={4.5}
                  step={0.05}
                  value={activeEditingRig.target[0]}
                  onChange={(e) =>
                    updateActiveRig((prev) => ({
                      ...prev,
                      target: [Number(e.target.value), prev.target[1], prev.target[2]],
                    }))
                  }
                />
              </label>

              <label className="sc-stage3d-slider-item">
                <div className="sc-stage3d-slider-item__head">
                  <span>{txt.camTargetY}</span>
                  <code>{activeEditingRig.target[1].toFixed(2)}</code>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={2.6}
                  step={0.05}
                  value={activeEditingRig.target[1]}
                  onChange={(e) =>
                    updateActiveRig((prev) => ({
                      ...prev,
                      target: [prev.target[0], Number(e.target.value), prev.target[2]],
                    }))
                  }
                />
              </label>

              <label className="sc-stage3d-slider-item">
                <div className="sc-stage3d-slider-item__head">
                  <span>{txt.camTargetZ}</span>
                  <code>{activeEditingRig.target[2].toFixed(2)}</code>
                </div>
                <input
                  type="range"
                  min={-4.5}
                  max={4.5}
                  step={0.05}
                  value={activeEditingRig.target[2]}
                  onChange={(e) =>
                    updateActiveRig((prev) => ({
                      ...prev,
                      target: [prev.target[0], prev.target[1], Number(e.target.value)],
                    }))
                  }
                />
              </label>
            </div>

            {/* Clean Blockout PNG Export Actions */}
            <div className="sc-stage3d-export-bar">
              <button
                type="button"
                className="sc-btn sc-btn--primary"
                disabled={isExporting}
                onClick={() => void handleExportFrameA()}
              >
                <Download size={14} />
                <span>{isExporting ? txt.exportingBusy : txt.btnExportFrameA}</span>
              </button>

              <button
                type="button"
                className="sc-btn"
                style={{ borderColor: 'rgba(251, 191, 36, 0.55)', color: '#fde68a' }}
                disabled={isExporting}
                onClick={() => void handleExportDualFramesAB()}
              >
                <Download size={14} />
                <span>{isExporting ? txt.exportingBusy : txt.btnExportFrameAB}</span>
              </button>
            </div>

            {/* Live Exported Blockout Thumbnails */}
            {shot.blockoutAPath || shot.blockoutBPath ? (
              <div className="sc-stage3d-thumbs">
                {shot.blockoutAPath ? (
                  <div className="sc-stage3d-thumb-card">
                    <img
                      src={toMediaUrl(projectId, shot.blockoutAPath)}
                      alt="Blockout Frame A"
                    />
                    <span>{txt.savedBadgeA}</span>
                  </div>
                ) : null}

                {shot.blockoutBPath ? (
                  <div className="sc-stage3d-thumb-card">
                    <img
                      src={toMediaUrl(projectId, shot.blockoutBPath)}
                      alt="Blockout Frame B"
                    />
                    <span>{txt.savedBadgeB}</span>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
};

export const DualStageDirectorView = DualScreenStage3D;

export default DualScreenStage3D;
