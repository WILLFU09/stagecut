import { OrbitControls, TransformControls } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import {
  Camera,
  Check,
  ChevronDown,
  Compass,
  Eye,
  FlipHorizontal,
  Grid,
  Layers,
  Move,
  Play,
  RotateCcw,
  RotateCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  UserPlus,
  Video,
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
import { PorcelainSelect } from '../PorcelainSelect';
import {
  ASPECT_SPECS,
  compute180DegreeRig,
  computeVerticalFovDeg,
  frameActorPair,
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
  type CharacterAsset,
  type InterpolationMode,
  type SeriesBible,
  type ShotItem,
  type StageActorState,
  type StageCameraRig,
  type StageLayout,
} from '../../../shared/types';
import { saveBlockoutApi, toMediaUrl } from '../../api';
import { useI18n } from '../../i18n';
import { useImageZoom } from '../ImageZoomLightbox';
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
  hasSameFraming,
  interpolateCameraRig,
  isCameraCrossing180Axis,
  normalizeAngleDeg,
  radToDeg,
  round2,
  swapRoomPresetFixtures,
  upgradeLegacyCafeMaster,
} from './poseRigging';
import { RoomWhitebox } from './RoomWhitebox';
import { SafeFrameHud } from './SafeFrameHud';
import {
  clearShotCameraDraft,
  readShotCameraDraft,
  useShotCameraDraft,
} from './shotCameraDraft';
import { formatPlainCameraPresetLabel, getStage3DText } from './stage3dI18n';
import './stage3d.css';

export interface DualScreenStage3DProps {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  bible: SeriesBible;
  shot: ShotItem;
  sceneShots?: readonly ShotItem[];
  stageLayout: StageLayout;
  onSaveStageLayout: (next: StageLayout) => Promise<void>;
  onUpdateShot: (next: ShotItem) => Promise<void>;
  onBatchUpdateShots?: (updatedShots: readonly ShotItem[]) => Promise<void>;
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
        try {
          applyRigToThreeCamera(camera, targetRig, spec.aspectNum);
          gl.render(scene, camera);
          return exportCanvasToAspectPngDataUrl(gl.domElement, aspectRatio);
        } finally {
          applyRigToThreeCamera(camera, activeRig, spec.aspectNum);
          invalidate();
        }
      },
    }),
    [activeRig, aspectRatio, camera, gl, scene, spec.aspectNum, invalidate],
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

function isRigNearPreset(rig: StageCameraRig, presetCam: StageCameraRig): boolean {
  const posDist = Math.hypot(
    rig.position[0] - presetCam.position[0],
    rig.position[1] - presetCam.position[1],
    rig.position[2] - presetCam.position[2],
  );
  return posDist < 0.08 && rig.focalLengthMm === presetCam.focalLengthMm;
}

export const DualScreenStage3D: React.FC<DualScreenStage3DProps> = ({
  projectId,
  episodeId,
  aspectRatio,
  bible,
  shot,
  sceneShots,
  stageLayout,
  onSaveStageLayout,
  onUpdateShot,
  onBatchUpdateShots,
  onNotify,
}) => {
  const { lang } = useI18n();
  const { openSingleImage } = useImageZoom();
  const txt = getStage3DText(lang);
  const aspectSpec = ASPECT_SPECS[aspectRatio] ?? ASPECT_SPECS['16:9'];

  // WebGL detection & graceful 2D canvas fallback state
  const [webglSupported, setWebglSupported] = useState<boolean>(() => detectWebGLSupport());
  const [force2dFallback, setForce2dFallback] = useState<boolean>(false);
  const use2dMode = !webglSupported || force2dFallback;

  // Baseline & local editable stage layout state synced when scene changes
  const baselineLayout = useMemo(
    () => ensureInitializedStageLayout(stageLayout, bible, shot, aspectRatio),
    [stageLayout, bible, shot, aspectRatio],
  );
  const baseRigA = useMemo(
    () => shot.blockoutAPath ? shot.cameraRigA : upgradeLegacyCafeMaster(shot.cameraRigA, baselineLayout, aspectRatio),
    [shot.cameraRigA, shot.blockoutAPath, baselineLayout, aspectRatio],
  );
  const [localLayout, setLocalLayout] = useState<StageLayout>(baselineLayout);
  const lastSceneIdRef = useRef<string>(stageLayout.sceneId);

  useEffect(() => {
    setLocalLayout(baselineLayout);
    if (lastSceneIdRef.current !== stageLayout.sceneId) {
      lastSceneIdRef.current = stageLayout.sceneId;
      setSelectedActorId(baselineLayout.actors[0]?.characterId ?? null);
      setConfirmingRemoveActor(false);
    }
  }, [baselineLayout, stageLayout.sceneId]);

  const hasUnsavedLayoutChanges = useMemo(
    () => JSON.stringify(localLayout) !== JSON.stringify(baselineLayout),
    [localLayout, baselineLayout],
  );

  // Selected actor, progressive disclosure drawers & 2-step remove confirmation
  const [selectedActorId, setSelectedActorId] = useState<string | null>(
    () => localLayout.actors[0]?.characterId ?? null,
  );
  const [selectedGroupObj, setSelectedGroupObj] = useState<THREE.Group | null>(null);
  const [transformMode, setTransformMode] = useState<'translate' | 'rotate'>('translate');
  const [isDraggingGizmo, setIsDraggingGizmo] = useState<boolean>(false);
  const [addCharacterPick, setAddCharacterPick] = useState<string>('');
  const [lookAtPartnerId, setLookAtPartnerId] = useState<string>('');
  const [actorFineTuneOpen, setActorFineTuneOpen] = useState<boolean>(false);
  const [camFineTuneOpen, setCamFineTuneOpen] = useState<boolean>(false);
  const [confirmingRemoveActor, setConfirmingRemoveActor] = useState<boolean>(false);

  // Transient inline confirmation states (icon morphs without modal interruption)
  const [justSavedLayout, setJustSavedLayout] = useState<boolean>(false);
  const [justGeneratedRigs, setJustGeneratedRigs] = useState<boolean>(false);
  const [justLookedAt, setJustLookedAt] = useState<boolean>(false);
  const [justExported, setJustExported] = useState<boolean>(false);
  const [batchExportState, setBatchExportState] = useState<{
    running: boolean;
    done: number;
    total: number;
    currentLabel: string;
  } | null>(null);
  const batchCancelRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const [justBatchExportedCount, setJustBatchExportedCount] = useState<number>(0);

  const savedTimerRef = useRef<number | null>(null);
  const rigTimerRef = useRef<number | null>(null);
  const lookTimerRef = useRef<number | null>(null);
  const exportTimerRef = useRef<number | null>(null);
  const batchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      batchCancelRef.current = true;
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      if (rigTimerRef.current !== null) window.clearTimeout(rigTimerRef.current);
      if (lookTimerRef.current !== null) window.clearTimeout(lookTimerRef.current);
      if (exportTimerRef.current !== null) window.clearTimeout(exportTimerRef.current);
      if (batchTimerRef.current !== null) window.clearTimeout(batchTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setConfirmingRemoveActor(false);
  }, [selectedActorId]);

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

  // 180-Degree Safe Line pair state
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
  const baseRigB = useMemo(() => shot.cameraRigB ?? createDefaultRigBFromRigA(baseRigA), [shot.cameraRigB, baseRigA]);
  const {
    draftKey, hasDraft, restoreSaved, captureSucceeded,
    localMode, localRigA, localRigB, activeSlot,
    setLocalMode, setLocalRigA, setLocalRigB, setActiveSlot,
  } = useShotCameraDraft(projectId, episodeId, shot, baseRigA, baseRigB);
  const [showHud, setShowHud] = useState<boolean>(true);

  // A ➔ B Camera Motion Preview & 1:1 Interruptible Trajectory Scrubber
  const [isPreviewingMotion, setIsPreviewingMotion] = useState<boolean>(false);
  const [previewProgress, setPreviewProgress] = useState<number>(0);
  const [scrubProgress, setScrubProgress] = useState<number | null>(null);

  const visibleDraftKey = useRef<string | null>(draftKey);
  useLayoutEffect(() => {
    visibleDraftKey.current = draftKey;
    setIsPreviewingMotion(false);
    setScrubProgress(null);
    setJustExported(false);
    return () => { visibleDraftKey.current = null; };
  }, [draftKey]);

  useEffect(() => {
    if (!isPreviewingMotion) return;
    let rafId = 0;
    const durationMs = Math.max(1800, (shot.durationSec || 3) * 650);
    const startOffset = scrubProgress !== null && scrubProgress < 0.98 ? scrubProgress : 0;
    const startTs = performance.now() - startOffset * durationMs;
    setScrubProgress(null);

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
  }, [isPreviewingMotion, shot.durationSec]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeEditingRig = localMode === 'start_end' && activeSlot === 'B' ? localRigB : localRigA;
  const isInterpolatingView =
    localMode === 'start_end' && (isPreviewingMotion || scrubProgress !== null);
  const effectiveTrajectoryT =
    scrubProgress !== null
      ? scrubProgress
      : isPreviewingMotion
        ? previewProgress
        : activeSlot === 'B'
          ? 1
          : 0;

  const monitorDisplayRig = useMemo(() => {
    if (isInterpolatingView) {
      return interpolateCameraRig(localRigA, localRigB, effectiveTrajectoryT);
    }
    return activeEditingRig;
  }, [isInterpolatingView, localRigA, localRigB, effectiveTrajectoryT, activeEditingRig]);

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
      setJustSavedLayout(false);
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
      setJustSavedLayout(false);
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
    setJustSavedLayout(false);
    setLocalLayout((prev) => ({
      ...prev,
      actors: prev.actors.map((a) =>
        a.characterId === charId ? { ...a, position: [nextX, 0, nextZ] } : a,
      ),
    }));
  }, []);

  const handleRoomPresetChange = (nextPresetRaw: string): void => {
    if (!isRoomPresetId(nextPresetRaw)) return;
    setJustSavedLayout(false);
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
    const defaultSitting =
      localLayout.roomPreset === 'interrogation_room' ||
      localLayout.roomPreset === 'neon_cafe_booth';
    const created = createActorFromCharacter(
      candidate,
      localLayout.actors.length,
      defaultSitting ? 'sitting_upright' : 'standing_neutral',
    );
    setJustSavedLayout(false);
    setLocalLayout((prev) => ({
      ...prev,
      actors: [...prev.actors, created],
    }));
    setSelectedActorId(created.characterId);
    setAddCharacterPick('');
  };

  const handlePopulateShotCast = (): void => {
    const preferred: CharacterAsset[] = [];
    for (const cid of shot.characterIds) {
      const found = bible.characters.find((c) => c.id === cid);
      if (found && !preferred.some((x) => x.id === found.id)) {
        preferred.push(found);
      }
    }
    if (preferred.length === 0) {
      preferred.push(...bible.characters.slice(0, 2));
    }
    if (preferred.length === 0) return;

    const defaultSitting =
      localLayout.roomPreset === 'interrogation_room' ||
      localLayout.roomPreset === 'neon_cafe_booth';
    const createdActors = preferred.map((c, idx) =>
      createActorFromCharacter(c, idx, defaultSitting ? 'sitting_upright' : 'standing_neutral'),
    );
    const solvedCams =
      createdActors.length >= 2
        ? compute180DegreeRig(createdActors[0], createdActors[1], localLayout.safeSideSign, { ...localLayout, aspectRatio }).cameras
        : localLayout.cameras;

    setJustSavedLayout(false);
    setLocalLayout((prev) => ({
      ...prev,
      actors: createdActors,
      cameras: solvedCams,
    }));
    setSelectedActorId(createdActors[0]?.characterId ?? null);
  };

  const handleConfirmRemoveSelectedActor = (): void => {
    if (!selectedActorId) return;
    setConfirmingRemoveActor(false);
    setSelectedGroupObj(null);
    setJustSavedLayout(false);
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
    setJustLookedAt(true);
    if (lookTimerRef.current !== null) window.clearTimeout(lookTimerRef.current);
    lookTimerRef.current = window.setTimeout(() => setJustLookedAt(false), 1500);
    onNotify?.(txt.toastLookAtApplied);
  };

  // ============================================================================
  // 180-Degree Safe Side & 1-Click 3-Camera Rig Solver
  // ============================================================================

  const handleFlipSafeSide = (): void => {
    setJustSavedLayout(false);
    setLocalLayout((prev) => {
      const nextSign: 1 | -1 = prev.safeSideSign === 1 ? -1 : 1;
      if (prev.actors.length >= 2) {
        const a = prev.actors.find((x) => x.characterId === axisActorAId) ?? prev.actors[0];
        const b =
          prev.actors.find(
            (x) => x.characterId === axisActorBId && x.characterId !== a.characterId,
          ) ?? prev.actors[1];
        const rig3 = compute180DegreeRig(a, b, nextSign, { ...prev, aspectRatio });
        const masterCam: StageCameraRig = {
          ...rig3.master,
          name: formatPlainCameraPresetLabel('master', rig3.master.focalLengthMm, lang),
        };
        const otsACam: StageCameraRig = {
          ...rig3.otsA,
          name: formatPlainCameraPresetLabel('ots_a', rig3.otsA.focalLengthMm, lang),
        };
        const otsBCam: StageCameraRig = {
          ...rig3.otsB,
          name: formatPlainCameraPresetLabel('ots_b', rig3.otsB.focalLengthMm, lang),
        };
        const nextCameras = [masterCam, otsACam, otsBCam];

        // Keep active camera synchronized on the newly flipped safe side
        const activePreset = activeEditingRig.preset;
        const flippedMatch =
          activePreset === 'ots_a'
            ? otsACam
            : activePreset === 'ots_b'
              ? otsBCam
              : activePreset === 'master'
                ? masterCam
                : null;
        if (flippedMatch) {
          if (localMode === 'start_end' && activeSlot === 'B') {
            setLocalRigB({ ...flippedMatch, id: `${flippedMatch.id}_b` });
          } else {
            setLocalRigA({ ...flippedMatch });
          }
        }

        return { ...prev, safeSideSign: nextSign, cameras: nextCameras };
      }
      return { ...prev, safeSideSign: nextSign };
    });
  };

  const handleGenerate180ThreeCamRig = (): void => {
    let workingActors = localLayout.actors;

    // UX Rule 3: If fewer than 2 actors are on stage, auto-bring available Bible characters onto the set
    if (workingActors.length < 2 && bible.characters.length >= 2) {
      const defaultSitting =
        localLayout.roomPreset === 'interrogation_room' ||
        localLayout.roomPreset === 'neon_cafe_booth';
      const nextActors = [...workingActors];
      for (const char of bible.characters) {
        if (nextActors.length >= 2) break;
        if (!nextActors.some((a) => a.characterId === char.id)) {
          nextActors.push(
            createActorFromCharacter(
              char,
              nextActors.length,
              defaultSitting ? 'sitting_upright' : 'standing_neutral',
            ),
          );
        }
      }
      workingActors = nextActors;
    }

    if (workingActors.length < 2) {
      onNotify?.(txt.axisSingleActorHint);
      return;
    }

    const actorA =
      workingActors.find((a) => a.characterId === axisActorAId) ?? workingActors[0];
    const actorB =
      workingActors.find(
        (a) => a.characterId === axisActorBId && a.characterId !== actorA.characterId,
      ) ?? workingActors[1];
    if (!actorA || !actorB) return;

    const solved = compute180DegreeRig(actorA, actorB, localLayout.safeSideSign, { ...localLayout, aspectRatio });
    const masterCam: StageCameraRig = {
      ...solved.master,
      name: formatPlainCameraPresetLabel('master', solved.master.focalLengthMm, lang),
    };
    const otsACam: StageCameraRig = {
      ...solved.otsA,
      name: formatPlainCameraPresetLabel('ots_a', solved.otsA.focalLengthMm, lang),
    };
    const otsBCam: StageCameraRig = {
      ...solved.otsB,
      name: formatPlainCameraPresetLabel('ots_b', solved.otsB.focalLengthMm, lang),
    };
    const nextCameras = [masterCam, otsACam, otsBCam];

    setJustSavedLayout(false);
    setShowAxis180(true);
    setLocalLayout((prev) => ({
      ...prev,
      actors: workingActors,
      cameras: nextCameras,
    }));

    const matched =
      shot.cameraPreset === 'ots_a'
        ? otsACam
        : shot.cameraPreset === 'ots_b'
          ? otsBCam
          : masterCam;
    setIsPreviewingMotion(false);
    setScrubProgress(null);
    if (localMode === 'start_end' && activeSlot === 'B') {
      setLocalRigB({ ...matched, id: `${matched.id}_b` });
    } else {
      setLocalRigA({ ...matched });
    }

    setJustGeneratedRigs(true);
    if (rigTimerRef.current !== null) window.clearTimeout(rigTimerRef.current);
    rigTimerRef.current = window.setTimeout(() => setJustGeneratedRigs(false), 1800);
    onNotify?.(txt.toastRigGenerated);
  };

  const handleSaveLayoutClick = async (): Promise<void> => {
    if (isSavingLayout) return;
    setIsSavingLayout(true);
    try {
      const normalizedToSave: StageLayout = {
        ...localLayout,
        schemaVersion: SCHEMA_VERSION,
      };
      await onSaveStageLayout(normalizedToSave);
      setJustSavedLayout(true);
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => setJustSavedLayout(false), 1900);
      onNotify?.(txt.toastLayoutSaved);
    } finally {
      setIsSavingLayout(false);
    }
  };

  const handleRevertLayoutClick = (): void => {
    setLocalLayout(baselineLayout);
    setConfirmingRemoveActor(false);
    onNotify?.(txt.toastLayoutReset);
  };

  // ============================================================================
  // Active Camera Rig Controls & Frame A / Frame B Blockout Export
  // ============================================================================

  const updateActiveRig = (patcher: (prev: StageCameraRig) => StageCameraRig): void => {
    setIsPreviewingMotion(false);
    setScrubProgress(null);
    setJustExported(false);
    if (localMode === 'start_end' && activeSlot === 'B') {
      setLocalRigB((prev) => patcher(prev));
    } else {
      setLocalRigA((prev) => patcher(prev));
    }
  };

  const handleSelectLens = (mm: FocalLengthMm): void => {
    updateActiveRig((prev) => ({ ...prev, focalLengthMm: mm }));
  };

  const [previousFraming, setPreviousFraming] = useState<{
    shotId: string;
    slot: 'A' | 'B';
    before: StageCameraRig;
    after: StageCameraRig;
  } | null>(null);
  const canUndoFraming = previousFraming?.shotId === shot.id &&
    previousFraming.slot === activeSlot && hasSameFraming(previousFraming.after, activeEditingRig);

  const handleFramePair = (): void => {
    if (canUndoFraming && previousFraming) {
      updateActiveRig(() => previousFraming.before);
      setPreviousFraming(null);
      return;
    }
    const a = localLayout.actors.find((actor) => actor.characterId === axisActorAId) ?? localLayout.actors[0];
    const b = localLayout.actors.find((actor) => actor.characterId === axisActorBId && actor !== a)
      ?? localLayout.actors.find((actor) => actor !== a);
    if (!a || !b) return;
    const frame = frameActorPair(a, b, localLayout.safeSideSign, { ...localLayout, aspectRatio });
    if (!frame) {
      onNotify?.(txt.noClearPair);
      return;
    }
    const after: StageCameraRig = {
      ...frame,
      id: activeSlot === 'B' ? 'cam_master_b' : 'cam_master',
      preset: 'master',
      focalLengthMm: 35,
      name: formatPlainCameraPresetLabel('master', 35, lang),
    };
    setPreviousFraming({ shotId: shot.id, slot: activeSlot, before: activeEditingRig, after });
    updateActiveRig(() => after);
  };

  const handleApplyStagePresetCam = (cam: StageCameraRig): void => {
    setIsPreviewingMotion(false);
    setScrubProgress(null);
    setJustExported(false);
    const plainName = formatPlainCameraPresetLabel(cam.preset, cam.focalLengthMm, lang);
    if (localMode === 'start_end' && activeSlot === 'B') {
      setLocalRigB({ ...cam, id: `${cam.id}_b`, name: plainName });
    } else {
      setLocalRigA({ ...cam, name: plainName });
    }
  };

  const handleSwitchMode = (nextMode: InterpolationMode): void => {
    setIsPreviewingMotion(false);
    setScrubProgress(null);
    setLocalMode(nextMode);
    if (nextMode === 'single') {
      setActiveSlot('A');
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

  const triggerExportedFeedback = (): void => {
    setJustExported(true);
    if (exportTimerRef.current !== null) window.clearTimeout(exportTimerRef.current);
    exportTimerRef.current = window.setTimeout(() => setJustExported(false), 2200);
  };

  const handleExportFrameA = async (): Promise<void> => {
    if (isExporting) return;
    setIsExporting(true);
    setIsPreviewingMotion(false);
    setScrubProgress(null);
    try {
      const dataUrlA = captureCleanDataUrlForRig(localRigA);

      const savedA = await saveBlockoutApi(projectId, {
        episodeId,
        shotId: shot.id,
        slot: 'A',
        dataUrl: dataUrlA,
        updateStoryboard: false,
      });

      const nextStatus =
        !shot.status || shot.status === 'planned' ? 'blockout_ready' : shot.status;

      await onUpdateShot({
        ...shot,
        focalLengthMm: localRigA.focalLengthMm,
        cameraPreset: localRigA.preset,
        interpolationMode: 'single',
        cameraRigA: localRigA,
        blockoutAPath: savedA.relativePath,
        status: nextStatus,
      });

      if (captureSucceeded() && visibleDraftKey.current === draftKey) triggerExportedFeedback();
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
    setScrubProgress(null);
    try {
      // Capture both ends before yielding: the director can switch shots during the disk writes.
      const dataUrlA = captureCleanDataUrlForRig(localRigA);
      const dataUrlB = captureCleanDataUrlForRig(localRigB);
      const savedA = await saveBlockoutApi(projectId, {
        episodeId,
        shotId: shot.id,
        slot: 'A',
        dataUrl: dataUrlA,
        updateStoryboard: false,
      });

      const savedB = await saveBlockoutApi(projectId, {
        episodeId,
        shotId: shot.id,
        slot: 'B',
        dataUrl: dataUrlB,
        updateStoryboard: false,
      });

      const nextStatus =
        !shot.status || shot.status === 'planned' ? 'blockout_ready' : shot.status;

      await onUpdateShot({
        ...shot,
        interpolationMode: 'start_end',
        focalLengthMm: localRigA.focalLengthMm,
        cameraPreset: localRigA.preset,
        cameraRigA: localRigA,
        cameraRigB: localRigB,
        blockoutAPath: savedA.relativePath,
        blockoutBPath: savedB.relativePath,
        status: nextStatus,
      });

      if (captureSucceeded() && visibleDraftKey.current === draftKey) triggerExportedFeedback();
      onNotify?.(txt.toastFrameABSaved);
    } catch (err) {
      console.error('[StageCut Stage3D] Export Dual A->B failed:', err);
      onNotify?.(txt.toastExportError);
    } finally {
      setIsExporting(false);
    }
  };

  const handlePrimaryCaptureClick = (): void => {
    if (localMode === 'start_end') {
      void handleExportDualFramesAB();
    } else {
      void handleExportFrameA();
    }
  };

  const batchCandidateShots = useMemo(() => sceneShots ?? [], [sceneShots]);
  const missingBlockoutShots = useMemo(
    () =>
      batchCandidateShots.filter((item) => {
        const effMode: InterpolationMode =
          item.id === shot.id
            ? localMode
            : readShotCameraDraft(projectId, episodeId, item.id)?.mode ?? item.interpolationMode;
        if (!item.blockoutAPath) return true;
        if (effMode === 'start_end' && !item.blockoutBPath) return true;
        return false;
      }),
    [batchCandidateShots, episodeId, localMode, projectId, shot.id],
  );

  const handleBatchExportSceneBlockouts = async (mode: 'missing' | 'all'): Promise<void> => {
    if (isExporting || batchExportState?.running || !onBatchUpdateShots) return;
    const targets = mode === 'missing' ? missingBlockoutShots : batchCandidateShots;
    if (targets.length === 0) return;

    batchCancelRef.current = false;
    setIsExporting(true);
    setIsPreviewingMotion(false);
    setScrubProgress(null);
    setJustBatchExportedCount(0);
    setBatchExportState({
      running: true,
      done: 0,
      total: targets.length,
      currentLabel: `#${targets[0]!.index}`,
    });

    const updatedShots: ShotItem[] = [];
    const exportedShotIds = new Set<string>();
    let failedCount = 0;

    try {
      for (let idx = 0; idx < targets.length; idx += 1) {
        if (batchCancelRef.current || !mountedRef.current) break;
        const item = targets[idx]!;
        const isCurrentEditingShot = item.id === shot.id;
        const storedDraft = isCurrentEditingShot
          ? null
          : readShotCameraDraft(projectId, episodeId, item.id);
        const rigA = isCurrentEditingShot
          ? localRigA
          : storedDraft?.rigA
            ? storedDraft.rigA
            : item.blockoutAPath
              ? item.cameraRigA
              : upgradeLegacyCafeMaster(item.cameraRigA, localLayout, aspectRatio);
        const effMode: InterpolationMode = isCurrentEditingShot
          ? localMode
          : storedDraft?.mode ?? item.interpolationMode;
        const rigB =
          effMode === 'start_end'
            ? isCurrentEditingShot
              ? localRigB
              : storedDraft?.rigB ?? item.cameraRigB ?? createDefaultRigBFromRigA(rigA)
            : undefined;

        setBatchExportState({
          running: true,
          done: idx,
          total: targets.length,
          currentLabel: `#${item.index} ${item.title ?? item.id}`,
        });

        try {
          const dataUrlA = captureCleanDataUrlForRig(rigA);
          const dataUrlB = rigB ? captureCleanDataUrlForRig(rigB) : undefined;

          const savedA = await saveBlockoutApi(projectId, {
            episodeId,
            shotId: item.id,
            slot: 'A',
            dataUrl: dataUrlA,
            updateStoryboard: false,
          });
          if (!mountedRef.current) break;

          let savedBPath = item.blockoutBPath;
          if (dataUrlB) {
            const savedB = await saveBlockoutApi(projectId, {
              episodeId,
              shotId: item.id,
              slot: 'B',
              dataUrl: dataUrlB,
              updateStoryboard: false,
            });
            if (!mountedRef.current) break;
            savedBPath = savedB.relativePath;
          }

          const nextStatus =
            !item.status || item.status === 'planned' ? 'blockout_ready' : item.status;

          updatedShots.push({
            ...item,
            interpolationMode: effMode,
            focalLengthMm: rigA.focalLengthMm,
            cameraPreset: rigA.preset,
            cameraRigA: rigA,
            cameraRigB: rigB ?? item.cameraRigB,
            blockoutAPath: savedA.relativePath,
            blockoutBPath: effMode === 'start_end' ? savedBPath : item.blockoutBPath,
            status: nextStatus,
          });
          exportedShotIds.add(item.id);
        } catch (shotErr) {
          failedCount += 1;
          console.error(`[StageCut Stage3D] Batch export failed for ${item.id}:`, shotErr);
        }

        if (!mountedRef.current) break;
        setBatchExportState({
          running: true,
          done: idx + 1,
          total: targets.length,
          currentLabel: `#${item.index} ${item.title ?? item.id}`,
        });
      }

      if (updatedShots.length > 0 && mountedRef.current) {
        await onBatchUpdateShots(updatedShots);
        if (exportedShotIds.has(shot.id)) {
          captureSucceeded();
        }
        for (const exportedId of exportedShotIds) {
          if (exportedId !== shot.id) {
            clearShotCameraDraft(projectId, episodeId, exportedId);
          }
        }
        if (mountedRef.current) {
          setJustBatchExportedCount(updatedShots.length);
          if (batchTimerRef.current !== null) window.clearTimeout(batchTimerRef.current);
          batchTimerRef.current = window.setTimeout(() => setJustBatchExportedCount(0), 2800);
        }
      }

      if (!mountedRef.current) return;
      const wasStopped = batchCancelRef.current;
      onNotify?.(
        lang === 'zh'
          ? wasStopped
            ? `已停止批量导出，已保存 ${updatedShots.length} 镜 3D 构图草图`
            : failedCount > 0
              ? `批量导出完成：成功 ${updatedShots.length} 镜，失败 ${failedCount} 镜`
              : `✓ 已一键落盘本场 ${updatedShots.length} 镜 3D 构图草图，Step 8 生图将自动挂载`
          : wasStopped
            ? `Batch stopped — saved ${updatedShots.length} shot blockouts`
            : failedCount > 0
              ? `Batch complete: ${updatedShots.length} saved, ${failedCount} failed`
              : `✓ Exported ${updatedShots.length} scene blockouts — ready for Step 8 keyframes`,
      );
    } finally {
      setBatchExportState(null);
      setIsExporting(false);
    }
  };

  // Compute CSS dimensions for aspect-locked monitor frame inside dark monitor well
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

  const canSolveThreeCamRig = localLayout.actors.length >= 2 || bible.characters.length >= 2;
  const activeLensIndex = Math.max(0, FOCAL_LENGTH_OPTIONS.indexOf(activeEditingRig.focalLengthMm));
  const transformSegStyle = {
    '--seg-count': 2,
    '--seg-index': transformMode === 'rotate' ? 1 : 0,
  } as React.CSSProperties;
  const modeSegStyle = {
    '--seg-count': 2,
    '--seg-index': localMode === 'start_end' ? 1 : 0,
  } as React.CSSProperties;
  const lensSegStyle = {
    '--seg-count': FOCAL_LENGTH_OPTIONS.length,
    '--seg-index': activeLensIndex,
  } as React.CSSProperties;
  const slotSegStyle = {
    '--seg-count': 2,
    '--seg-index': activeSlot === 'B' ? 1 : 0,
  } as React.CSSProperties;

  return (
    <section className="sc-stage3d" data-testid="dual-screen-stage-3d">
      {/* Clean Top Context Strip (1 compact row) + 3-Preset Quick Preview Sub-Row */}
      <div className="sc-stage3d-top-shell">
        <div className="sc-stage3d-topbar">
          <div className="sc-stage3d-topbar__left">
            <span className="sc-stage3d-shot-pill" title={shot.title ?? shot.id}>
              <Compass
                size={14}
                strokeWidth={1.75}
                aria-hidden="true"
                className="sc-stage3d-shot-pill__icon"
              />
              <strong>#{shot.index}</strong>
              <span className="sc-stage3d-shot-pill__title">{shot.title ?? shot.id}</span>
            </span>

            <div className="sc-stage3d-room-picker">
              <span className="sc-stage3d-room-picker__label">{txt.roomPresetLabel}</span>
              <PorcelainSelect
                size="sm"
                className="sc-stage3d-room-select"
                ariaLabel={txt.roomPresetLabel}
                value={localLayout.roomPreset}
                onChange={handleRoomPresetChange}
                options={ROOM_IDS.map((pid) => ({
                  value: pid,
                  label: txt.roomNames[pid],
                }))}
              />
            </div>
          </div>

          <div className="sc-stage3d-topbar__right">
            <button
              type="button"
              className={`sc-stage3d-hero-rig-btn${
                justGeneratedRigs ? ' sc-stage3d-hero-rig-btn--done' : ''
              }`}
              disabled={!canSolveThreeCamRig}
              title={!canSolveThreeCamRig ? txt.axisSingleActorHint : undefined}
              onClick={handleGenerate180ThreeCamRig}
            >
              {justGeneratedRigs ? (
                <Check size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>{justGeneratedRigs ? txt.btnRigReadyDone : txt.btnGenerate180Rigs}</span>
            </button>

            {hasUnsavedLayoutChanges ? (
              <button
                type="button"
                className="sc-btn sc-btn--sm sc-btn--ghost sc-stage3d-tactile"
                onClick={handleRevertLayoutClick}
              >
                <RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>{txt.btnLoadResetLayout}</span>
              </button>
            ) : null}

            <button
              type="button"
              className={`sc-btn sc-btn--sm sc-stage3d-save-btn sc-stage3d-tactile${
                justSavedLayout ? ' sc-stage3d-save-btn--saved' : ''
              }${hasUnsavedLayoutChanges && !justSavedLayout ? ' sc-btn--primary' : ''}`}
              disabled={isSavingLayout}
              onClick={() => void handleSaveLayoutClick()}
            >
              {justSavedLayout ? (
                <Check size={13} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Save size={13} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {isSavingLayout
                  ? txt.savingLayout
                  : justSavedLayout
                    ? txt.savedLayoutInline
                    : txt.btnSaveLayout}
              </span>
            </button>
          </div>
        </div>

        {/* 1-Click 3-Preset Quick Preview Strip right below Top Context Bar */}
        {localLayout.cameras.length > 0 ? (
          <div className="sc-stage3d-preset-strip">
            <div className="sc-stage3d-preset-strip__cams">
              <span className="sc-stage3d-preset-strip__label">{txt.presetStripLabel}</span>
              {localLayout.cameras.map((cam) => {
                const isMatched = isRigNearPreset(activeEditingRig, cam);
                const plainLabel = formatPlainCameraPresetLabel(
                  cam.preset,
                  cam.focalLengthMm,
                  lang,
                );
                return (
                  <button
                    key={cam.id}
                    type="button"
                    className={`sc-stage3d-preset-pill sc-stage3d-tactile${
                      isMatched ? ' sc-stage3d-preset-pill--active' : ''
                    }`}
                    onClick={() => handleApplyStagePresetCam(cam)}
                  >
                    <Camera size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>{plainLabel}</span>
                  </button>
                );
              })}
            </div>

            {localLayout.actors.length >= 2 ? (
              <div className="sc-stage3d-preset-strip__side">
                {localLayout.actors.length >= 3 ? (
                  <div className="sc-stage3d-pair-picker">
                    <span>{txt.axisPairLabel}</span>
                    <PorcelainSelect
                      size="sm"
                      className="sc-stage3d-mini-select"
                      ariaLabel={`${txt.axisPairLabel} A`}
                      value={axisActorAId}
                      onChange={setAxisActorAId}
                      options={localLayout.actors.map((a) => ({
                        value: a.characterId,
                        label: a.label,
                      }))}
                    />
                    <span aria-hidden="true">↔</span>
                    <PorcelainSelect
                      size="sm"
                      className="sc-stage3d-mini-select"
                      ariaLabel={`${txt.axisPairLabel} B`}
                      value={axisActorBId}
                      onChange={setAxisActorBId}
                      options={localLayout.actors
                        .filter((a) => a.characterId !== axisActorAId)
                        .map((a) => ({
                          value: a.characterId,
                          label: a.label,
                        }))}
                    />
                  </div>
                ) : null}

                <button
                  type="button"
                  className="sc-stage3d-side-flip-btn sc-stage3d-tactile"
                  onClick={handleFlipSafeSide}
                >
                  <FlipHorizontal size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{txt.btnFlipSafeSide}</span>
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Headless / WebGL Unavailable Informational Banner */}
      {!webglSupported ? (
        <div className="sc-stage3d-fallback-banner">
          <div>
            <strong>{txt.fallbackBannerTitle}</strong> · {txt.fallbackBannerDesc}
          </div>
          <button
            type="button"
            className="sc-btn sc-btn--sm sc-stage3d-tactile"
            onClick={() => setWebglSupported(detectWebGLSupport())}
          >
            {txt.btnRetryWebGL}
          </button>
        </div>
      ) : null}

      {/* Dual-Screen Integrated Cards: Left God's-Eye Sandbox + Right WYSIWYG Camera Viewfinder */}
      <div className="sc-stage3d-viewports">
        {/* ====================================================================
            LEFT CARD: 摆演员与机位（上帝沙盘）
            ==================================================================== */}
        <div className="sc-stage3d-pane">
          <div className="sc-stage3d-pane__header">
            <div className="sc-stage3d-pane__title">
              <strong>{txt.sandboxTitle}</strong>
              <span>{txt.roomSummaries[localLayout.roomPreset]}</span>
            </div>

            <div className="sc-stage3d-header-controls">
              <div
                className="sc-stage3d-segmented"
                style={transformSegStyle}
                role="group"
                aria-label={txt.sandboxTitle}
              >
                <span className="sc-stage3d-segmented__thumb" aria-hidden="true" />
                <button
                  type="button"
                  className={`sc-stage3d-segmented__btn${
                    transformMode === 'translate' ? ' is-active' : ''
                  }`}
                  onClick={() => setTransformMode('translate')}
                >
                  <Move size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>{txt.modeTranslate}</span>
                </button>
                <button
                  type="button"
                  className={`sc-stage3d-segmented__btn${
                    transformMode === 'rotate' ? ' is-active' : ''
                  }`}
                  onClick={() => setTransformMode('rotate')}
                >
                  <RotateCw size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>{txt.modeRotate}</span>
                </button>
              </div>

              <button
                type="button"
                className={`sc-stage3d-toggle-pill sc-stage3d-tactile${
                  showAxis180 ? ' is-active' : ''
                }`}
                title={txt.toggleAxis180Tooltip}
                onClick={() => setShowAxis180((v) => !v)}
              >
                <Layers size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>{txt.toggleAxis180Short}</span>
              </button>
            </div>
          </div>

          {/* 3D / 2D Sandbox Viewport (Strict z-index & paint isolation preserved!) */}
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
                    onSelectSlot={(slot) => {
                      setIsPreviewingMotion(false);
                      setScrubProgress(null);
                      setActiveSlot(slot);
                    }}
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

            <div className="sc-stage3d-viewport-caption" aria-hidden="true">
              {txt.sandboxOrbitHint}
            </div>
          </div>

          {/* Below Left Canvas: Actor Pill Selector + Look-At + 12 Pose Grid + Progressive Disclosure */}
          <div className="sc-stage3d-pane__body">
            {localLayout.actors.length === 0 ? (
              <div className="sc-stage3d-empty-cast">
                <span>{txt.noActorsHint}</span>
                {bible.characters.length > 0 ? (
                  <button
                    type="button"
                    className="sc-btn sc-btn--sm sc-btn--primary sc-stage3d-tactile"
                    onClick={handlePopulateShotCast}
                  >
                    <UserPlus size={13} strokeWidth={1.75} aria-hidden="true" />
                    <span>{txt.btnAutoPopulateActors}</span>
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {/* Actor Pill Selector + 1-Click Look-At Partner */}
                <div className="sc-stage3d-actor-bar">
                  <div className="sc-stage3d-actor-chips">
                    {localLayout.actors.map((actor) => {
                      const isSel = actor.characterId === selectedActorId;
                      return (
                        <button
                          key={actor.characterId}
                          type="button"
                          className={`sc-stage3d-actor-pill sc-stage3d-tactile${
                            isSel ? ' is-active' : ''
                          }`}
                          onClick={() => setSelectedActorId(actor.characterId)}
                        >
                          <span
                            className="sc-stage3d-actor-dot"
                            style={{ backgroundColor: actor.color }}
                            aria-hidden="true"
                          />
                          <span>{actor.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {selectedActor && partnerOptions.length >= 1 ? (
                    <div className="sc-stage3d-lookat-group">
                      {partnerOptions.length >= 2 ? (
                        <PorcelainSelect
                          size="sm"
                          className="sc-stage3d-mini-select"
                          ariaLabel={txt.btnLookAtPartner}
                          value={lookAtPartnerId || partnerOptions[0].characterId}
                          onChange={setLookAtPartnerId}
                          options={partnerOptions.map((p) => ({
                            value: p.characterId,
                            label: p.label,
                          }))}
                        />
                      ) : null}

                      <button
                        type="button"
                        className={`sc-stage3d-lookat-btn sc-stage3d-tactile${
                          justLookedAt ? ' is-done' : ''
                        }`}
                        onClick={handleLookAtPartner}
                      >
                        {justLookedAt ? (
                          <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Eye size={13} strokeWidth={1.75} aria-hidden="true" />
                        )}
                        <span>{justLookedAt ? txt.lookAtDoneInline : txt.btnLookAtPartner}</span>
                      </button>
                    </div>
                  ) : null}
                </div>

                {/* 12 Cinema Pose Segmented Grid */}
                {selectedActor ? (
                  <div className="sc-stage3d-pose-grid" role="group" aria-label={txt.poseSectionLabel}>
                    {POSE_IDS.map((pid) => {
                      const pSpec = MANNEQUIN_POSES[pid];
                      const active = selectedActor.pose === pid;
                      return (
                        <button
                          key={pid}
                          type="button"
                          className={`sc-stage3d-pose-btn sc-stage3d-tactile${
                            active ? ' sc-stage3d-pose-btn--active' : ''
                          }`}
                          title={lang === 'zh' ? pSpec.nameZh : pSpec.nameEn}
                          onClick={() => handleSelectPose(pid)}
                        >
                          {txt.poseLabels[pid]}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </>
            )}

            {/* Progressive Disclosure: Gaze Sliders / Add-Remove Cast / 2D Compatibility */}
            <div className="sc-stage3d-disclosure">
              <button
                type="button"
                className="sc-stage3d-disclosure__trigger"
                aria-expanded={actorFineTuneOpen}
                onClick={() => setActorFineTuneOpen((v) => !v)}
              >
                <span className="sc-stage3d-disclosure__trigger-left">
                  <SlidersHorizontal size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>
                    {actorFineTuneOpen ? txt.actorFineTuneCollapse : txt.actorFineTuneExpand}
                  </span>
                </span>
                <ChevronDown
                  size={15}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className={`sc-stage3d-disclosure__chevron${
                    actorFineTuneOpen ? ' is-open' : ''
                  }`}
                />
              </button>

              <div
                className={`sc-stage3d-collapse${actorFineTuneOpen ? ' is-open' : ''}`}
                aria-hidden={!actorFineTuneOpen}
              >
                <div className="sc-stage3d-collapse__inner">
                  {selectedActor ? (
                    <div className="sc-stage3d-sliders-grid">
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
                          <span>{txt.sliderPosX}</span>
                          <code>{selectedActor.position[0].toFixed(2)}m</code>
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
                          <code>{selectedActor.position[2].toFixed(2)}m</code>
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
                    </div>
                  ) : null}

                  {/* Secondary Actions: Reset Gaze, Add/Remove Cast (with 2-Step Confirm), 2D Fallback */}
                  <div className="sc-stage3d-fine-actions">
                    {selectedActor &&
                    (Math.abs(selectedActor.headYawDeg) > 0.5 ||
                      Math.abs(selectedActor.headPitchDeg) > 0.5) ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm sc-stage3d-tactile"
                        onClick={() =>
                          updateSelectedActor((prev) => ({
                            ...prev,
                            headYawDeg: 0,
                            headPitchDeg: 0,
                          }))
                        }
                      >
                        <RotateCcw size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{txt.btnResetHead}</span>
                      </button>
                    ) : null}

                    {unplacedCharacters.length > 0 ? (
                      <div className="sc-stage3d-add-cast-inline">
                        <PorcelainSelect
                          size="sm"
                          className="sc-stage3d-mini-select"
                          ariaLabel={txt.btnAddActor}
                          value={addCharacterPick}
                          onChange={setAddCharacterPick}
                          options={[
                            { value: '', label: txt.addActorPlaceholder },
                            ...unplacedCharacters.map((c) => ({
                              value: c.id,
                              label: `${c.name} (${c.heightCm}${txt.heightBadgeUnit})`,
                            })),
                          ]}
                        />
                        <button
                          type="button"
                          className="sc-btn sc-btn--sm sc-stage3d-tactile"
                          onClick={handleAddCharacterToStage}
                        >
                          <UserPlus size={12} strokeWidth={1.75} aria-hidden="true" />
                          <span>{txt.btnAddActor}</span>
                        </button>
                      </div>
                    ) : null}

                    {selectedActor ? (
                      confirmingRemoveActor ? (
                        <div className="sc-stage3d-confirm-strip" role="alert">
                          <span>
                            {txt.confirmRemovePrompt} ({selectedActor.label})
                          </span>
                          <button
                            type="button"
                            className="sc-btn sc-btn--sm sc-btn--danger sc-stage3d-tactile"
                            onClick={handleConfirmRemoveSelectedActor}
                          >
                            {txt.btnConfirmRemove}
                          </button>
                          <button
                            type="button"
                            className="sc-btn sc-btn--sm sc-btn--ghost sc-stage3d-tactile"
                            onClick={() => setConfirmingRemoveActor(false)}
                          >
                            {txt.btnCancelRemove}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="sc-btn sc-btn--sm sc-btn--danger sc-stage3d-tactile"
                          onClick={() => setConfirmingRemoveActor(true)}
                        >
                          <Trash2 size={12} strokeWidth={1.75} aria-hidden="true" />
                          <span>{txt.btnRemoveActor}</span>
                        </button>
                      )
                    ) : null}

                    {webglSupported ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm sc-btn--ghost sc-stage3d-tactile"
                        onClick={() => setForce2dFallback((v) => !v)}
                      >
                        <span>{force2dFallback ? txt.mode3dToggle : txt.mode2dToggle}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ====================================================================
            RIGHT CARD: 摄影机取景框（所见即所得）
            ==================================================================== */}
        <div className="sc-stage3d-pane">
          <div className="sc-stage3d-pane__header sc-stage3d-pane__header--monitor">
            <div className="sc-stage3d-monitor-head-top">
              <div className="sc-stage3d-pane__title">
                <strong>{txt.monitorTitle}</strong>
                <span>{lang === 'zh' ? aspectSpec.labelZh : aspectSpec.labelEn}</span>
              </div>

              <div className="sc-stage3d-header-controls">
                {/* Single Frame vs A ➔ B Camera Move Segmented Toggle */}
                {localLayout.actors.length >= 2 && (
                  <button type="button" className="sc-stage3d-toggle-pill sc-stage3d-tactile" onClick={handleFramePair}>
                    {canUndoFraming ? <RotateCcw size={13} aria-hidden="true" /> : <Camera size={13} aria-hidden="true" />}
                    <span>{canUndoFraming ? txt.undoFramePair : txt.framePair}</span>
                  </button>
                )}
                <div
                  className="sc-stage3d-segmented"
                  style={modeSegStyle}
                  role="group"
                  aria-label={txt.monitorTitle}
                >
                  <span className="sc-stage3d-segmented__thumb" aria-hidden="true" />
                  <button
                    type="button"
                    className={`sc-stage3d-segmented__btn${
                      localMode === 'single' ? ' is-active' : ''
                    }`}
                    onClick={() => handleSwitchMode('single')}
                  >
                    <span>{txt.modeSingleFrame}</span>
                  </button>
                  <button
                    type="button"
                    className={`sc-stage3d-segmented__btn${
                      localMode === 'start_end' ? ' is-active' : ''
                    }`}
                    onClick={() => handleSwitchMode('start_end')}
                  >
                    <span>{txt.modeStartEnd}</span>
                  </button>
                </div>

                <button
                  type="button"
                  className={`sc-stage3d-toggle-pill sc-stage3d-tactile${
                    showHud ? ' is-active' : ''
                  }`}
                  title={txt.toggleHudTooltip}
                  onClick={() => setShowHud((v) => !v)}
                >
                  <Grid size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>{txt.toggleHud}</span>
                </button>
              </div>
            </div>

            {/* Apple Camera Inspired Focal Length Segmented Pill Bar */}
            <div
              className="sc-stage3d-segmented sc-stage3d-segmented--lenses"
              style={lensSegStyle}
              role="group"
              aria-label="Focal Length"
            >
              <span className="sc-stage3d-segmented__thumb" aria-hidden="true" />
              {FOCAL_LENGTH_OPTIONS.map((mm) => {
                const isActive = activeEditingRig.focalLengthMm === mm;
                return (
                  <button
                    key={mm}
                    type="button"
                    aria-pressed={isActive}
                    className={`sc-stage3d-segmented__btn sc-stage3d-lens-pill${
                      isActive ? ' is-active' : ''
                    }`}
                    onClick={() => handleSelectLens(mm)}
                  >
                    {txt.lensLabels[mm].pill}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Optical Monitor Well (Dark Cinema Viewfinder in Both Light & Dark Modes!) */}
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
                isDraft={hasDraft}
                visible={showHud}
                aspectRatio={aspectRatio}
                activeRig={monitorDisplayRig}
                interpolationMode={localMode}
                activeSlot={activeSlot}
                isPreviewingMotion={isInterpolatingView}
                crossedAxis={activeCameraCrossedAxis}
                lang={lang}
              />
            </div>
          </div>

          {/* Below Right Viewfinder: Conditional A➔B Controls + Hero Capture Button + Fine-Tune Drawer */}
          <div className="sc-stage3d-pane__body">
            {/* Rule 2: ONLY reveal Start A / End B switcher & trajectory scrubber in A ➔ B mode */}
            <div
              className={`sc-stage3d-collapse${localMode === 'start_end' ? ' is-open' : ''}`}
              aria-hidden={localMode !== 'start_end'}
            >
              <div className="sc-stage3d-collapse__inner">
                <div className="sc-stage3d-ab-panel">
                  <div className="sc-stage3d-ab-panel__top">
                    <div
                      className="sc-stage3d-segmented"
                      style={slotSegStyle}
                      role="group"
                      aria-label={txt.modeStartEnd}
                    >
                      <span className="sc-stage3d-segmented__thumb" aria-hidden="true" />
                      <button
                        type="button"
                        className={`sc-stage3d-segmented__btn${
                          activeSlot === 'A' && !isInterpolatingView ? ' is-active' : ''
                        }`}
                        onClick={() => {
                          setIsPreviewingMotion(false);
                          setScrubProgress(null);
                          setActiveSlot('A');
                        }}
                      >
                        {txt.slotFrameA}
                      </button>
                      <button
                        type="button"
                        className={`sc-stage3d-segmented__btn${
                          activeSlot === 'B' && !isInterpolatingView ? ' is-active' : ''
                        }`}
                        onClick={() => {
                          setIsPreviewingMotion(false);
                          setScrubProgress(null);
                          setActiveSlot('B');
                        }}
                      >
                        {txt.slotFrameB}
                      </button>
                    </div>

                    <button
                      type="button"
                      className="sc-btn sc-btn--sm sc-stage3d-tactile"
                      onClick={() => {
                        setIsPreviewingMotion(false);
                        setScrubProgress(null);
                        setLocalRigB(createDefaultRigBFromRigA(localRigA));
                        setActiveSlot('B');
                      }}
                    >
                      <span>{txt.btnCopyAtoB}</span>
                    </button>
                  </div>

                  {/* 1:1 Interruptible Trajectory Preview Bar */}
                  <div className="sc-stage3d-trajectory-row">
                    <button
                      type="button"
                      className={`sc-btn sc-btn--sm sc-stage3d-tactile${
                        isPreviewingMotion ? ' sc-btn--primary' : ''
                      }`}
                      onClick={() => setIsPreviewingMotion((v) => !v)}
                    >
                      {isPreviewingMotion ? (
                        <Square size={11} strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <Play size={11} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>{isPreviewingMotion ? txt.btnStopPreview : txt.btnPreviewMotion}</span>
                    </button>

                    <input
                      type="range"
                      className="sc-stage3d-trajectory-slider"
                      aria-label={txt.scrubTrajectoryLabel}
                      min={0}
                      max={100}
                      step={1}
                      value={Math.round(effectiveTrajectoryT * 100)}
                      onChange={(e) => {
                        const nextT = Number(e.target.value) / 100;
                        setIsPreviewingMotion(false);
                        setScrubProgress(nextT);
                      }}
                    />

                    <code className="sc-stage3d-trajectory-pct">
                      {Math.round(effectiveTrajectoryT * 100)}%
                    </code>
                  </div>
                </div>
              </div>
            </div>

            {/* Primary Capture CTA with Inline Loading ➔ Saved Morph */}
            <button
              type="button"
              className={`sc-stage3d-capture-btn sc-stage3d-tactile${
                justExported ? ' is-exported' : ''
              }`}
              disabled={isExporting}
              onClick={handlePrimaryCaptureClick}
            >
              {justExported ? (
                <>
                  <Check size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span>{txt.exportedDoneInline}</span>
                </>
              ) : isExporting && !batchExportState?.running ? (
                <>
                  <Camera size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span>{txt.exportingBusy}</span>
                </>
              ) : (
                <>
                  {localMode === 'start_end' ? (
                    <Video size={16} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <Camera size={16} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>
                    {localMode === 'start_end' ? txt.btnExportStartEnd : txt.btnExportSingle}
                  </span>
                </>
              )}
            </button>

            {/* Scene-Wide Batch Blockout Export (Solves 8-16 shot per-shot friction) */}
            {batchCandidateShots.length > 1 && onBatchUpdateShots ? (
              <div className="sc-stage3d-batch-box">
                {batchExportState?.running ? (
                  <div className="sc-stage3d-batch-progress" role="status" aria-live="polite">
                    <div className="sc-stage3d-batch-progress__head">
                      <span className="sc-tabular-nums">
                        {lang === 'zh'
                          ? `正在批量渲染 3D 草图 (${batchExportState.done}/${batchExportState.total}) · ${batchExportState.currentLabel}`
                          : `Batch rendering blockouts (${batchExportState.done}/${batchExportState.total}) · ${batchExportState.currentLabel}`}
                      </span>
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm sc-btn--ghost"
                        onClick={() => {
                          batchCancelRef.current = true;
                        }}
                      >
                        <Square size={11} strokeWidth={1.75} aria-hidden="true" />
                        <span>{lang === 'zh' ? '停止' : 'Stop'}</span>
                      </button>
                    </div>
                    <div className="sc-stage3d-batch-bar" aria-hidden="true">
                      <div
                        className="sc-stage3d-batch-bar__fill"
                        style={{
                          transform: `scaleX(${Math.max(
                            0.04,
                            batchExportState.done / Math.max(1, batchExportState.total),
                          )})`,
                        }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="sc-stage3d-batch-row">
                    <button
                      type="button"
                      className={`sc-btn sc-btn--sm sc-stage3d-tactile sc-stage3d-batch-btn${
                        justBatchExportedCount > 0 ? ' is-done' : ''
                      }`}
                      disabled={isExporting}
                      onClick={() =>
                        void handleBatchExportSceneBlockouts(
                          missingBlockoutShots.length > 0 ? 'missing' : 'all',
                        )
                      }
                    >
                      {justBatchExportedCount > 0 ? (
                        <>
                          <Check size={13} strokeWidth={1.9} aria-hidden="true" />
                          <span className="sc-tabular-nums">
                            {lang === 'zh'
                              ? `已落盘 ${justBatchExportedCount} 镜 3D 草图`
                              : `Saved ${justBatchExportedCount} blockouts`}
                          </span>
                        </>
                      ) : (
                        <>
                          <Layers size={13} strokeWidth={1.75} aria-hidden="true" />
                          <span className="sc-tabular-nums">
                            {missingBlockoutShots.length === batchCandidateShots.length
                              ? lang === 'zh'
                                ? `一键导出本场全部 ${batchCandidateShots.length} 镜 A/B 草图`
                                : `Batch Export All ${batchCandidateShots.length} Scene Blockouts`
                              : missingBlockoutShots.length > 0
                                ? lang === 'zh'
                                  ? `一键补齐剩余 ${missingBlockoutShots.length}/${batchCandidateShots.length} 镜草图`
                                  : `Export Remaining ${missingBlockoutShots.length}/${batchCandidateShots.length} Blockouts`
                                : lang === 'zh'
                                  ? `全部 ${batchCandidateShots.length} 镜草图已就绪 · 点击全部重导`
                                  : `All ${batchCandidateShots.length} Ready · Re-export All`}
                          </span>
                        </>
                      )}
                    </button>

                    {missingBlockoutShots.length > 0 &&
                    missingBlockoutShots.length < batchCandidateShots.length ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm sc-btn--ghost sc-stage3d-tactile"
                        disabled={isExporting}
                        onClick={() => void handleBatchExportSceneBlockouts('all')}
                      >
                        {lang === 'zh' ? '全部重导' : 'Re-export All'}
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}

            {hasDraft && (
              <button
                type="button"
                className="sc-stage3d-toggle-pill sc-stage3d-tactile"
                onClick={() => {
                  setIsPreviewingMotion(false);
                  setScrubProgress(null);
                  setJustExported(false);
                  restoreSaved();
                }}
              >
                {shot.interpolationMode === 'start_end' || localMode === 'start_end'
                  ? (lang === 'zh' ? '恢复已存构图' : 'Restore saved framing')
                  : (lang === 'zh' ? `恢复已存 ${baseRigA.focalLengthMm} mm` : `Restore saved ${baseRigA.focalLengthMm} mm`)}
              </button>
            )}

            {/* Captured Blockout Draft Filmstrip (Shown only when drafts exist) */}
            {shot.blockoutAPath || (localMode === 'start_end' && shot.blockoutBPath) ? (
              <div className="sc-stage3d-thumbs">
                {shot.blockoutAPath ? (
                  <button
                    type="button"
                    className="sc-stage3d-thumb-card"
                    style={{ cursor: 'zoom-in', textAlign: 'left', font: 'inherit', color: 'inherit' }}
                    aria-label={`${shot.title ?? shot.id} · ${txt.savedBadgeA}`}
                    onClick={() =>
                      shot.blockoutAPath &&
                      openSingleImage({
                        url: toMediaUrl(projectId, shot.blockoutAPath),
                        title: `${shot.title ?? shot.id} · ${txt.savedBadgeA}`,
                        downloadName: shot.blockoutAPath.split('/').pop(),
                      })
                    }
                  >
                    <img
                      src={toMediaUrl(projectId, shot.blockoutAPath)}
                      alt={txt.savedBadgeA}
                    />
                    <span>
                      <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                      {txt.savedBadgeA}
                    </span>
                  </button>
                ) : null}

                {localMode === 'start_end' && shot.blockoutBPath ? (
                  <button
                    type="button"
                    className="sc-stage3d-thumb-card"
                    style={{ cursor: 'zoom-in', textAlign: 'left', font: 'inherit', color: 'inherit' }}
                    aria-label={`${shot.title ?? shot.id} · ${txt.savedBadgeB}`}
                    onClick={() =>
                      shot.blockoutBPath &&
                      openSingleImage({
                        url: toMediaUrl(projectId, shot.blockoutBPath),
                        title: `${shot.title ?? shot.id} · ${txt.savedBadgeB}`,
                        downloadName: shot.blockoutBPath.split('/').pop(),
                      })
                    }
                  >
                    <img
                      src={toMediaUrl(projectId, shot.blockoutBPath)}
                      alt={txt.savedBadgeB}
                    />
                    <span>
                      <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                      {txt.savedBadgeB}
                    </span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {/* Progressive Disclosure: Fine-Tune Camera Height & Distance */}
            <div className="sc-stage3d-disclosure">
              <button
                type="button"
                className="sc-stage3d-disclosure__trigger"
                aria-expanded={camFineTuneOpen}
                onClick={() => setCamFineTuneOpen((v) => !v)}
              >
                <span className="sc-stage3d-disclosure__trigger-left">
                  <SlidersHorizontal size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{camFineTuneOpen ? txt.camFineTuneCollapse : txt.camFineTuneExpand}</span>
                </span>
                <ChevronDown
                  size={15}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className={`sc-stage3d-disclosure__chevron${camFineTuneOpen ? ' is-open' : ''}`}
                />
              </button>

              <div
                className={`sc-stage3d-collapse${camFineTuneOpen ? ' is-open' : ''}`}
                aria-hidden={!camFineTuneOpen}
              >
                <div className="sc-stage3d-collapse__inner">
                  <div className="sc-stage3d-sliders-grid">
                    <label className="sc-stage3d-slider-item">
                      <div className="sc-stage3d-slider-item__head">
                        <span>{txt.camPosY}</span>
                        <code>{activeEditingRig.position[1].toFixed(2)}m</code>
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
                        <code>{activeEditingRig.position[2].toFixed(2)}m</code>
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
                        <span>{txt.camPosX}</span>
                        <code>{activeEditingRig.position[0].toFixed(2)}m</code>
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
                        <span>{txt.camTargetY}</span>
                        <code>{activeEditingRig.target[1].toFixed(2)}m</code>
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
                        <span>{txt.camTargetX}</span>
                        <code>{activeEditingRig.target[0].toFixed(2)}m</code>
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
                        <span>{txt.camRoll}</span>
                        <code>{Math.round(activeEditingRig.rollDeg ?? 0)}°</code>
                      </div>
                      <input
                        type="range"
                        min={-30}
                        max={30}
                        step={1}
                        value={activeEditingRig.rollDeg ?? 0}
                        onChange={(e) =>
                          updateActiveRig((prev) => ({
                            ...prev,
                            rollDeg: Number(e.target.value),
                          }))
                        }
                      />
                    </label>
                  </div>

                  {activeEditingRig.rollDeg ? (
                    <div className="sc-stage3d-fine-actions">
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm sc-btn--ghost sc-stage3d-tactile"
                        onClick={() => updateActiveRig((prev) => ({ ...prev, rollDeg: 0 }))}
                      >
                        <RotateCcw size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{txt.btnResetCamRoll}</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export const DualStageDirectorView = DualScreenStage3D;

export default DualScreenStage3D;
