import {
  Box,
  CheckSquare,
  Crosshair,
  Edit3,
  Film,
  FolderTree,
  Layers,
  Mic,
  Plus,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { compute180DegreeRig, ROOM_PRESETS } from '../../../shared/presets';
import {
  SCHEMA_VERSION,
  type AgentQueueFile,
  type AspectRatio,
  type EpisodeSummary,
  type MediaCandidate,
  type SceneItem,
  type SeriesBible,
  type ShotItem,
  type StageCameraRig,
  type StageLayout,
  type Storyboard,
  type VideoCandidate,
} from '../../../shared/types';
import { enqueueTasksApi, saveStoryboardApi, uploadAssetApi } from '../../api';
import { useI18n } from '../../i18n';
import { ModalDialog } from '../ModalDialog';
import { getEffectiveShotDuration } from '../timeline/timelineMath';
import {
  armIngestFocusApi,
  clearIngestFocusApi,
  fetchIngestFocusApi,
} from './m2Api';
import { useM2I18n } from './m2I18n';
import {
  buildDeduplicatedShotQueueDrafts,
  buildFlowClipboardPackage,
  buildVeoPrompt,
  validateDroppedMediaFile,
  type BatchShotTaskType,
} from './promptBuilder';
import { ShotCard } from './ShotCard';
import {
  ShotRefinementCabin,
  type CabinTab,
  type Stage3DRenderContext,
} from './ShotRefinementCabin';
import './storyboard.css';

export { ShotCard, ShotRefinementCabin };
export type { CabinTab, Stage3DRenderContext };

type ShotFilterMode =
  | 'all'
  | 'missing_kf'
  | 'missing_video'
  | 'missing_audio'
  | 'audit_issues';

export interface StoryboardViewProps {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  stylePrompt?: string;
  episodes?: readonly EpisodeSummary[];
  bible: SeriesBible;
  storyboard: Storyboard | null;
  queue?: AgentQueueFile | null;
  stageLayout?: StageLayout | null;
  selectedShotId?: string | null;
  focusedShotId?: string | null;
  onSelectEpisode?: (episodeId: string) => void;
  onSelectShot?: (shotId: string) => void;
  onSaveStoryboard?: (next: Storyboard) => Promise<void>;
  onSaveStageLayout?: (next: StageLayout) => Promise<void>;
  onQueueUpdated?: (nextQueue: AgentQueueFile) => void;
  onFocusShotChange?: (shotId: string | null) => void;
  onOpenShotCabin?: (shot: ShotItem, initialTab?: CabinTab) => void;
  onOpenStage3D?: (sceneId: string, shotId?: string) => void;
  renderStage3D?: (ctx: Stage3DRenderContext) => React.ReactNode;
  onNotify?: (msg: string) => void;
}

function makeUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function reindexShots(shots: readonly ShotItem[]): ShotItem[] {
  return shots.map((sh, idx) => ({
    ...sh,
    index: idx + 1,
  }));
}

async function copyTextSafe(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  document.execCommand('copy');
  document.body.removeChild(area);
}

async function probeBrowserVideoDuration(url: string): Promise<number> {
  return new Promise<number>((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    const finish = (sec: number): void => {
      video.removeAttribute('src');
      video.load();
      resolve(sec);
    };
    video.onloadedmetadata = () => {
      const d = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 4.0;
      finish(Math.round(d * 10) / 10);
    };
    video.onerror = () => finish(4.0);
    video.src = url;
  });
}

function createDefaultCameraRig(shotId: string): StageCameraRig {
  const solved = compute180DegreeRig(
    { position: [-1.0, 0, 0], heightCm: 176 },
    { position: [1.0, 0, 0], heightCm: 168 },
    1,
  );
  return {
    ...solved.master,
    id: `${shotId}_cam_a`,
  };
}

export const StoryboardView: React.FC<StoryboardViewProps> = ({
  projectId,
  episodeId,
  aspectRatio,
  stylePrompt,
  episodes,
  bible,
  storyboard,
  queue = null,
  stageLayout = null,
  selectedShotId = null,
  focusedShotId: controlledFocusId,
  onSelectEpisode,
  onSelectShot,
  onSaveStoryboard,
  onSaveStageLayout,
  onQueueUpdated,
  onFocusShotChange,
  onOpenShotCabin,
  onOpenStage3D,
  renderStage3D,
  onNotify,
}) => {
  const { t } = useI18n();
  const { lang, m2t } = useM2I18n();

  const [activeSceneFilter, setActiveSceneFilter] = useState<string>('ALL');
  const [shotFilter, setShotFilter] = useState<ShotFilterMode>('all');
  const [checkedShotIds, setCheckedShotIds] = useState<Set<string>>(() => new Set());
  const [internalFocusShotId, setInternalFocusShotId] = useState<string | null>(null);
  const [internalSelectedShotId, setInternalSelectedShotId] = useState<string | null>(null);

  // Built-in ShotRefinementCabin state (used when parent does not override `onOpenShotCabin`)
  const [cabinState, setCabinState] = useState<{
    shotId: string;
    initialTab: CabinTab;
  } | null>(null);

  // Scene Add / Edit Modal state
  const [sceneModal, setSceneModal] = useState<{
    scene: SceneItem;
    isNew: boolean;
  } | null>(null);

  const effectiveFocusShotId =
    controlledFocusId !== undefined ? controlledFocusId : internalFocusShotId;
  const effectiveSelectedShotId =
    selectedShotId !== undefined ? selectedShotId : internalSelectedShotId;

  // Initial sync of active Focus shot from `/api/ingest/focus` when uncontrolled
  useEffect(() => {
    if (controlledFocusId !== undefined) return;
    let cancelled = false;
    void fetchIngestFocusApi().then((target) => {
      if (cancelled) return;
      if (target && target.projectId === projectId && target.episodeId === episodeId) {
        setInternalFocusShotId(target.shotId);
      } else {
        setInternalFocusShotId(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, episodeId, controlledFocusId]);

  // Reset scene filter if active scene no longer exists
  useEffect(() => {
    if (
      activeSceneFilter !== 'ALL' &&
      storyboard &&
      !storyboard.scenes.some((sc) => sc.id === activeSceneFilter)
    ) {
      setActiveSceneFilter('ALL');
    }
  }, [activeSceneFilter, storyboard]);

  const persistStoryboard = useCallback(
    async (next: Storyboard): Promise<void> => {
      const normalizedNext: Storyboard = {
        ...next,
        schemaVersion: SCHEMA_VERSION,
      };
      if (onSaveStoryboard) {
        await onSaveStoryboard(normalizedNext);
      } else {
        await saveStoryboardApi(projectId, episodeId, normalizedNext);
      }
    },
    [projectId, episodeId, onSaveStoryboard],
  );

  const queuedShotIds = useMemo(() => {
    const ids = new Set<string>();
    for (const task of queue?.tasks ?? []) {
      if ((task.status === 'pending' || task.status === 'processing') && task.shotId) {
        ids.add(task.shotId);
      }
    }
    return ids;
  }, [queue]);

  const matchesShotFilter = useCallback(
    (shot: ShotItem): boolean => {
      if (shotFilter === 'missing_kf') {
        return shot.keyframeACandidates.length === 0;
      }
      if (shotFilter === 'missing_video') {
        return shot.videoCandidates.length === 0;
      }
      if (shotFilter === 'missing_audio') {
        return !shot.audioTracks.dialogueTtsPath && !shot.audioTracks.vocalsStemPath;
      }
      if (shotFilter === 'audit_issues') {
        return Boolean(shot.continuityAudit && !shot.continuityAudit.passed);
      }
      return true;
    },
    [shotFilter],
  );

  const orderedScenes = useMemo(
    () => [...(storyboard?.scenes ?? [])].sort((a, b) => a.index - b.index),
    [storyboard?.scenes],
  );

  const orderedShots = useMemo(
    () => [...(storyboard?.shots ?? [])].sort((a, b) => a.index - b.index),
    [storyboard?.shots],
  );

  const visibleShots = useMemo(() => {
    return orderedShots.filter((sh) => {
      if (activeSceneFilter !== 'ALL' && sh.sceneId !== activeSceneFilter) return false;
      return matchesShotFilter(sh);
    });
  }, [orderedShots, activeSceneFilter, matchesShotFilter]);

  const totalDurationSec = useMemo(
    () => orderedShots.reduce((sum, sh) => sum + getEffectiveShotDuration(sh), 0),
    [orderedShots],
  );

  const handleSelectShotUnified = (shotId: string): void => {
    setInternalSelectedShotId(shotId);
    onSelectShot?.(shotId);
  };

  const handleOpenCabinUnified = (shot: ShotItem, initialTab: CabinTab = 'params'): void => {
    handleSelectShotUnified(shot.id);
    if (onOpenShotCabin) {
      onOpenShotCabin(shot, initialTab);
    } else {
      setCabinState({ shotId: shot.id, initialTab });
    }
  };

  const handleToggleSelect = (shotId: string): void => {
    setCheckedShotIds((prev) => {
      const next = new Set(prev);
      if (next.has(shotId)) next.delete(shotId);
      else next.add(shotId);
      return next;
    });
  };

  const handleSelectVisible = (): void => {
    setCheckedShotIds(new Set(visibleShots.map((s) => s.id)));
  };

  const handleClearSelection = (): void => {
    setCheckedShotIds(new Set());
  };

  const handleSelectSceneShots = (sceneId: string): void => {
    const sceneShotIds = orderedShots.filter((s) => s.sceneId === sceneId).map((s) => s.id);
    setCheckedShotIds((prev) => {
      const next = new Set(prev);
      for (const id of sceneShotIds) next.add(id);
      return next;
    });
  };

  // ==========================================================================
  // Batch Queue Dispatch (`shot_keyframe_a`, `shot_keyframe_b`, `shot_audio_tts`, `shot_continuity_audit`)
  // ==========================================================================

  const handleDispatchTasksForShots = useCallback(
    async (targetShots: readonly ShotItem[], taskType: BatchShotTaskType): Promise<void> => {
      if (targetShots.length === 0) return;
      const drafts = buildDeduplicatedShotQueueDrafts({
        episodeId,
        aspectRatio,
        stylePrompt,
        shots: targetShots,
        taskType,
        bible,
        existingQueue: queue ?? null,
      });

      if (drafts.length === 0) {
        onNotify?.(m2t('toastBatchAlreadyQueued'));
        return;
      }

      const updatedQueue = await enqueueTasksApi(projectId, drafts);
      onQueueUpdated?.(updatedQueue);
      onNotify?.(`${m2t('toastBatchQueued')} (+${drafts.length})`);
    },
    [episodeId, aspectRatio, stylePrompt, bible, queue, projectId, onQueueUpdated, onNotify, m2t],
  );

  const handleBatchEnqueue = async (taskType: BatchShotTaskType): Promise<void> => {
    const chosen = orderedShots.filter((sh) => checkedShotIds.has(sh.id));
    await handleDispatchTasksForShots(chosen, taskType);
  };

  // ==========================================================================
  // Shoot in Flow (Copy Veo 3.1 + Ingredients & Arm `POST /api/ingest/focus`)
  // ==========================================================================

  const handleShootInFlow = useCallback(
    async (shot: ShotItem): Promise<void> => {
      const clipboardText = buildFlowClipboardPackage(shot, bible, aspectRatio, stylePrompt);
      await copyTextSafe(clipboardText);
      const focusRes = await armIngestFocusApi({
        projectId,
        episodeId,
        shotId: shot.id,
      });
      setInternalFocusShotId(shot.id);
      onFocusShotChange?.(shot.id);
      onNotify?.(focusRes.ok ? m2t('toastFlowArmed') : m2t('toastFlowClipboardOnly'));
    },
    [bible, aspectRatio, stylePrompt, projectId, episodeId, onFocusShotChange, onNotify, m2t],
  );

  const handleDisarmFocus = async (): Promise<void> => {
    await clearIngestFocusApi();
    setInternalFocusShotId(null);
    onFocusShotChange?.(null);
    onNotify?.(m2t('toastFocusCleared'));
  };

  // ==========================================================================
  // Shot CRUD, Reordering & Drag-Drop Upload
  // ==========================================================================

  const handleUpdateSingleShot = useCallback(
    async (nextShot: ShotItem): Promise<void> => {
      if (!storyboard) return;
      const updatedShots = storyboard.shots.map((s) => (s.id === nextShot.id ? nextShot : s));
      await persistStoryboard({
        ...storyboard,
        shots: updatedShots,
      });
    },
    [storyboard, persistStoryboard],
  );

  const handleDropMediaOnCard = useCallback(
    async (shot: ShotItem, file: File): Promise<void> => {
      if (!storyboard) return;
      const check = validateDroppedMediaFile(file);
      if (!check.ok) {
        onNotify?.(m2t(check.errorKey));
        return;
      }

      const category = check.kind === 'video' ? 'videos' : 'keyframes';
      const uploaded = await uploadAssetApi(projectId, file, category, episodeId);
      const nowIso = new Date().toISOString();

      let nextShot: ShotItem;
      if (check.kind === 'video') {
        const dur = await probeBrowserVideoDuration(uploaded.mediaUrl);
        const vidCandidate: VideoCandidate = {
          id: makeUid('vid'),
          path: uploaded.relativePath,
          source: 'upload',
          durationSec: dur,
          createdAt: nowIso,
        };
        nextShot = {
          ...shot,
          videoCandidates: [...shot.videoCandidates, vidCandidate],
          activeVideoId: vidCandidate.id,
          status: 'video_ready',
        };
        onNotify?.(m2t('toastMediaUploadedVid'));
      } else {
        const imgCandidate: MediaCandidate = {
          id: makeUid('kfA'),
          path: uploaded.relativePath,
          source: 'upload',
          createdAt: nowIso,
        };
        nextShot = {
          ...shot,
          keyframeACandidates: [...shot.keyframeACandidates, imgCandidate],
          activeKeyframeAId: imgCandidate.id,
          status: shot.videoCandidates.length > 0 ? 'video_ready' : 'keyframe_ready',
        };
        onNotify?.(m2t('toastMediaUploadedImg'));
      }

      await handleUpdateSingleShot(nextShot);
    },
    [storyboard, projectId, episodeId, handleUpdateSingleShot, onNotify, m2t],
  );

  const buildStarterShot = (scene: SceneItem, nextOrderIdx: number): ShotItem => {
    const shotId = makeUid('shot');
    const defaultChars = bible.characters.slice(0, 2).map((c) => c.id);
    const variantMap: Record<string, string> = {};
    for (const cid of defaultChars) {
      const ch = bible.characters.find((c) => c.id === cid);
      if (ch?.variants[0]) {
        variantMap[cid] = ch.variants[0].id;
      }
    }
    const baseShot: ShotItem = {
      id: shotId,
      sceneId: scene.id,
      index: nextOrderIdx,
      title: lang === 'zh' ? `新镜头 ${nextOrderIdx}` : `New Shot ${nextOrderIdx}`,
      shotSize: 'MS',
      focalLengthMm: 35,
      cameraPreset: 'master',
      interpolationMode: 'single',
      durationSec: 4.0,
      characterIds: defaultChars,
      variantMap,
      locationId: scene.locationId || (bible.locations[0]?.id ?? ''),
      propIds: [],
      actionSummary:
        lang === 'zh'
          ? '角色在场景中对峙交谈，注意保持视线与站位连贯。'
          : 'Characters confront each other in frame with consistent eyelines.',
      motionDescription: 'Slow dolly push-in, steady cinema framing',
      speakerCharacterId: defaultChars[0],
      dialogue: '',
      veoPrompt: '',
      cameraRigA: createDefaultCameraRig(shotId),
      keyframeACandidates: [],
      keyframeBCandidates: [],
      videoCandidates: [],
      audioTracks: {},
      status: 'planned',
    };
    baseShot.veoPrompt = buildVeoPrompt(baseShot, bible, aspectRatio, stylePrompt);
    return baseShot;
  };

  const handleAddShotToScene = async (scene: SceneItem, afterShotId?: string): Promise<void> => {
    if (!storyboard) return;
    const currentOrdered = [...storyboard.shots].sort((a, b) => a.index - b.index);
    const newShot = buildStarterShot(scene, currentOrdered.length + 1);

    let inserted: ShotItem[];
    if (afterShotId) {
      const pos = currentOrdered.findIndex((s) => s.id === afterShotId);
      if (pos >= 0) {
        inserted = [
          ...currentOrdered.slice(0, pos + 1),
          newShot,
          ...currentOrdered.slice(pos + 1),
        ];
      } else {
        inserted = [...currentOrdered, newShot];
      }
    } else {
      // Insert after last shot of this scene, or at end
      let lastSceneShotIdx = -1;
      currentOrdered.forEach((s, i) => {
        if (s.sceneId === scene.id) lastSceneShotIdx = i;
      });
      if (lastSceneShotIdx >= 0) {
        inserted = [
          ...currentOrdered.slice(0, lastSceneShotIdx + 1),
          newShot,
          ...currentOrdered.slice(lastSceneShotIdx + 1),
        ];
      } else {
        inserted = [...currentOrdered, newShot];
      }
    }

    await persistStoryboard({
      ...storyboard,
      shots: reindexShots(inserted),
    });
    handleSelectShotUnified(newShot.id);
  };

  const handleDuplicateShot = async (source: ShotItem): Promise<void> => {
    if (!storyboard) return;
    const currentOrdered = [...storyboard.shots].sort((a, b) => a.index - b.index);
    const pos = currentOrdered.findIndex((s) => s.id === source.id);
    const copyId = makeUid('shot');
    const cloned: ShotItem = {
      ...source,
      id: copyId,
      title: `${source.title ?? source.id} (Copy)`,
      cameraRigA: { ...source.cameraRigA, id: `${copyId}_cam_a` },
      cameraRigB: source.cameraRigB
        ? { ...source.cameraRigB, id: `${copyId}_cam_b` }
        : undefined,
    };
    const nextShots =
      pos >= 0
        ? [...currentOrdered.slice(0, pos + 1), cloned, ...currentOrdered.slice(pos + 1)]
        : [...currentOrdered, cloned];
    await persistStoryboard({
      ...storyboard,
      shots: reindexShots(nextShots),
    });
  };

  const handleMoveShot = async (shotId: string, direction: -1 | 1): Promise<void> => {
    if (!storyboard) return;
    const currentOrdered = [...storyboard.shots].sort((a, b) => a.index - b.index);
    const idx = currentOrdered.findIndex((s) => s.id === shotId);
    const swapIdx = idx + direction;
    if (idx < 0 || swapIdx < 0 || swapIdx >= currentOrdered.length) return;
    const swapped = [...currentOrdered];
    const a = swapped[idx];
    const b = swapped[swapIdx];
    if (!a || !b) return;
    swapped[idx] = b;
    swapped[swapIdx] = a;
    await persistStoryboard({
      ...storyboard,
      shots: reindexShots(swapped),
    });
  };

  const handleDeleteShot = async (shotId: string): Promise<void> => {
    if (!storyboard) return;
    const filtered = storyboard.shots
      .filter((s) => s.id !== shotId)
      .sort((a, b) => a.index - b.index);
    setCheckedShotIds((prev) => {
      const next = new Set(prev);
      next.delete(shotId);
      return next;
    });
    await persistStoryboard({
      ...storyboard,
      shots: reindexShots(filtered),
    });
  };

  // ==========================================================================
  // Scene CRUD
  // ==========================================================================

  const openAddSceneModal = (): void => {
    const nextIndex = orderedScenes.length + 1;
    setSceneModal({
      isNew: true,
      scene: {
        id: `sc${String(nextIndex).padStart(2, '0')}_${Date.now().toString(36).slice(-3)}`,
        index: nextIndex,
        title: lang === 'zh' ? `第 ${nextIndex} 场` : `Scene ${nextIndex}`,
        locationId: bible.locations[0]?.id ?? '',
        timeOfDay: lang === 'zh' ? '夜 · 内景' : 'INT. NIGHT',
        summary: '',
      },
    });
  };

  const handleSaveSceneModal = async (): Promise<void> => {
    if (!storyboard || !sceneModal) return;
    const { scene, isNew } = sceneModal;
    const trimmedTitle = scene.title.trim() || `Scene ${scene.index}`;
    const cleanScene: SceneItem = { ...scene, title: trimmedTitle };

    const nextScenes = isNew
      ? [...orderedScenes, cleanScene]
      : orderedScenes.map((s) => (s.id === cleanScene.id ? cleanScene : s));

    await persistStoryboard({
      ...storyboard,
      scenes: nextScenes.map((sc, i) => ({ ...sc, index: i + 1 })),
    });
    setSceneModal(null);
  };

  const handleDeleteScene = async (sceneId: string): Promise<void> => {
    if (!storyboard || orderedScenes.length <= 1) return;
    const remainingScenes = orderedScenes
      .filter((s) => s.id !== sceneId)
      .map((s, idx) => ({ ...s, index: idx + 1 }));
    const fallbackSceneId = remainingScenes[0]?.id ?? 'sc01';
    // Reassign any shots from deleted scene to fallback scene so no shot is silently lost
    const reassignedShots = orderedShots.map((sh) =>
      sh.sceneId === sceneId ? { ...sh, sceneId: fallbackSceneId } : sh,
    );
    if (activeSceneFilter === sceneId) {
      setActiveSceneFilter('ALL');
    }
    await persistStoryboard({
      ...storyboard,
      scenes: remainingScenes,
      shots: reindexShots(reassignedShots),
    });
  };

  const activeCabinShot = cabinState
    ? orderedShots.find((s) => s.id === cabinState.shotId) ?? null
    : null;

  const scenesToRender =
    activeSceneFilter === 'ALL'
      ? orderedScenes
      : orderedScenes.filter((sc) => sc.id === activeSceneFilter);

  const isVerticalAspect = aspectRatio === '9:16';

  return (
    <div className="sc-sb-layout" data-slot="m2-storyboard-kanban">
      {/* Left Episode & Scene Tree Navigator */}
      <aside className="sc-sb-sidebar">
        <div className="sc-sb-sidebar__header">
          <h3 className="sc-sb-sidebar__title">
            <FolderTree size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
            {m2t('navEpisodes')}
          </h3>
          <button
            type="button"
            className="sc-btn sc-btn--sm"
            onClick={openAddSceneModal}
          >
            <Plus size={13} />
            <span>{m2t('btnAddScene')}</span>
          </button>
        </div>

        {/* Episode Summary / Switcher */}
        {episodes && episodes.length > 0 ? (
          <div className="sc-sb-ep-list">
            {episodes.map((ep) => {
              const isEpActive = ep.id === episodeId;
              return (
                <button
                  key={ep.id}
                  type="button"
                  className={`sc-sb-tree-item${isEpActive ? ' sc-sb-tree-item--active' : ''}`}
                  onClick={() => onSelectEpisode?.(ep.id)}
                >
                  <span>
                    <Film size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} />
                    {ep.title}
                  </span>
                  {isEpActive ? (
                    <span className="sc-badge">
                      {orderedShots.length}
                      {m2t('shotsUnit')}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="sc-prompt-box">
            <strong>{storyboard?.title ?? episodeId}</strong> · {orderedShots.length}{' '}
            {m2t('shotsUnit')} · {totalDurationSec.toFixed(1)}
            {m2t('secUnit')}
          </div>
        )}

        {/* Scene Tree */}
        <div className="sc-sb-scene-tree">
          <button
            type="button"
            className={`sc-sb-tree-item${activeSceneFilter === 'ALL' ? ' sc-sb-tree-item--active' : ''}`}
            onClick={() => setActiveSceneFilter('ALL')}
          >
            <span>{m2t('navAllScenes')}</span>
            <span className="sc-badge">
              {orderedShots.length} · {totalDurationSec.toFixed(1)}s
            </span>
          </button>

          {orderedScenes.map((scene) => {
            const sceneShots = orderedShots.filter((s) => s.id && s.sceneId === scene.id);
            const loc = bible.locations.find((l) => l.id === scene.locationId);
            const isActive = activeSceneFilter === scene.id;
            return (
              <div key={scene.id} className="sc-sb-scene-row">
                <button
                  type="button"
                  className={`sc-sb-tree-item${isActive ? ' sc-sb-tree-item--active' : ''}`}
                  onClick={() => setActiveSceneFilter(scene.id)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      S{String(scene.index).padStart(2, '0')} · {scene.title}
                    </div>
                    <span className="sc-sb-scene-meta">
                      {loc ? loc.name : m2t('sceneUnboundLocation')} · {scene.timeOfDay}
                    </span>
                  </div>
                  <span className="sc-badge">{sceneShots.length}</span>
                </button>

                <button
                  type="button"
                  className="sc-btn sc-btn--ghost sc-btn--sm"
                  title={m2t('btnEditScene')}
                  onClick={() => setSceneModal({ scene: { ...scene }, isNew: false })}
                >
                  <Edit3 size={12} />
                </button>

                {orderedScenes.length > 1 ? (
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--danger sc-btn--sm"
                    title={m2t('btnDeleteScene')}
                    onClick={() => void handleDeleteScene(scene.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </aside>

      {/* Right Main Kanban Content */}
      <div className="sc-sb-main">
        {/* Batch Selection & Filter Bar */}
        <div className="sc-sb-toolbar">
          <div className="sc-sb-toolbar__row">
            <div className="sc-sb-toolbar__group">
              {(
                [
                  ['all', m2t('filterAll')],
                  ['missing_kf', m2t('filterMissingKf')],
                  ['missing_video', m2t('filterMissingVideo')],
                  ['missing_audio', m2t('filterMissingAudio')],
                  ['audit_issues', m2t('filterAuditIssues')],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  className={`sc-tab${shotFilter === mode ? ' sc-tab--active' : ''}`}
                  style={{ padding: '5px 10px', fontSize: 12 }}
                  onClick={() => setShotFilter(mode)}
                >
                  <span>{label}</span>
                </button>
              ))}
            </div>

            <div className="sc-sb-toolbar__group">
              {effectiveFocusShotId ? (
                <span className="sc-sb-focus-pill">
                  <Crosshair size={13} />
                  <span>
                    {m2t('focusPillActive')}: {effectiveFocusShotId}
                  </span>
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm"
                    style={{ padding: '1px 5px' }}
                    title={m2t('btnClearFocus')}
                    onClick={() => void handleDisarmFocus()}
                  >
                    <X size={12} />
                  </button>
                </span>
              ) : null}

              <button
                type="button"
                className="sc-btn sc-btn--sm"
                onClick={handleSelectVisible}
              >
                <CheckSquare size={13} />
                <span>{m2t('btnSelectAll')}</span>
              </button>

              {checkedShotIds.size > 0 ? (
                <button
                  type="button"
                  className="sc-btn sc-btn--ghost sc-btn--sm"
                  onClick={handleClearSelection}
                >
                  <Square size={13} />
                  <span>{m2t('btnClearSelection')}</span>
                </button>
              ) : null}
            </div>
          </div>

          {/* Batch Queue Action Row */}
          <div className="sc-sb-toolbar__row">
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {m2t('selectedCountLabel')}: <strong>{checkedShotIds.size}</strong> /{' '}
              {orderedShots.length}
            </span>

            <div className="sc-sb-toolbar__group">
              <button
                type="button"
                className="sc-btn sc-btn--sm"
                disabled={checkedShotIds.size === 0}
                onClick={() => void handleBatchEnqueue('shot_keyframe_a')}
              >
                <Sparkles size={13} />
                <span>{m2t('btnBatchKfA')}</span>
              </button>

              <button
                type="button"
                className="sc-btn sc-btn--sm"
                disabled={checkedShotIds.size === 0}
                onClick={() => void handleBatchEnqueue('shot_keyframe_b')}
              >
                <Layers size={13} />
                <span>{m2t('btnBatchKfB')}</span>
              </button>

              <button
                type="button"
                className="sc-btn sc-btn--sm"
                disabled={checkedShotIds.size === 0}
                onClick={() => void handleBatchEnqueue('shot_audio_tts')}
              >
                <Mic size={13} />
                <span>{m2t('btnBatchTts')}</span>
              </button>

              <button
                type="button"
                className="sc-btn sc-btn--sm"
                disabled={checkedShotIds.size === 0}
                onClick={() => void handleBatchEnqueue('shot_continuity_audit')}
              >
                <ShieldCheck size={13} />
                <span>{m2t('btnBatchAudit')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Scene Sections & Shot Kanban Grids */}
        {scenesToRender.map((scene) => {
          const sceneShotsAll = orderedShots.filter((sh) => sh.sceneId === scene.id);
          const sceneShotsFiltered = sceneShotsAll.filter(matchesShotFilter);
          const loc = bible.locations.find((l) => l.id === scene.locationId);
          const roomSpec = loc ? ROOM_PRESETS[loc.roomPreset] : null;
          const sceneDur = sceneShotsAll.reduce(
            (sum, sh) => sum + getEffectiveShotDuration(sh),
            0,
          );

          return (
            <section key={scene.id} className="sc-scene-block">
              <div className="sc-scene-block__header">
                <div className="sc-scene-block__title-wrap">
                  <h3 className="sc-scene-block__title">
                    S{String(scene.index).padStart(2, '0')} · {scene.title}
                  </h3>
                  <span className="sc-badge">{scene.timeOfDay}</span>
                  {loc ? (
                    <span className="sc-badge sc-badge--tier1">
                      {loc.name} ·{' '}
                      {roomSpec
                        ? lang === 'zh'
                          ? roomSpec.nameZh
                          : roomSpec.nameEn
                        : loc.roomPreset}
                    </span>
                  ) : (
                    <span className="sc-badge sc-badge--queued">
                      {m2t('sceneUnboundLocation')}
                    </span>
                  )}
                  <span className="sc-badge">
                    {sceneShotsAll.length} {m2t('shotsUnit')} · {sceneDur.toFixed(1)}s
                  </span>
                </div>

                <div className="sc-sb-toolbar__group">
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm"
                    onClick={() => handleSelectSceneShots(scene.id)}
                  >
                    <CheckSquare size={13} />
                    <span>{m2t('btnSelectSceneShots')}</span>
                  </button>

                  {onOpenStage3D ? (
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm"
                      onClick={() => onOpenStage3D(scene.id, sceneShotsAll[0]?.id)}
                    >
                      <Box size={13} />
                      <span>{m2t('btnEnterStage3d')}</span>
                    </button>
                  ) : null}

                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-btn--sm"
                    onClick={() => void handleAddShotToScene(scene)}
                  >
                    <Plus size={13} />
                    <span>{m2t('btnAddShot')}</span>
                  </button>
                </div>
              </div>

              {scene.summary ? (
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {scene.summary}
                </div>
              ) : null}

              {sceneShotsFiltered.length === 0 ? (
                <div className="sc-media-empty" style={{ padding: '28px 16px' }}>
                  <span>{m2t('emptySceneHint')}</span>
                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-btn--sm"
                    onClick={() => void handleAddShotToScene(scene)}
                  >
                    <Plus size={13} />
                    <span>{m2t('btnCreateFirstShot')}</span>
                  </button>
                </div>
              ) : (
                <div
                  className={`sc-shot-grid${
                    isVerticalAspect ? ' sc-shot-grid--vertical' : ''
                  }`}
                >
                  {sceneShotsFiltered.map((shot) => {
                    const globalPos = orderedShots.findIndex((s) => s.id === shot.id);
                    return (
                      <ShotCard
                        key={shot.id}
                        projectId={projectId}
                        aspectRatio={aspectRatio}
                        shot={shot}
                        bible={bible}
                        isSelected={checkedShotIds.has(shot.id)}
                        isTimelineActive={effectiveSelectedShotId === shot.id}
                        isFocusedForIngest={effectiveFocusShotId === shot.id}
                        hasQueuedTask={queuedShotIds.has(shot.id)}
                        canMoveUp={globalPos > 0}
                        canMoveDown={globalPos >= 0 && globalPos < orderedShots.length - 1}
                        onToggleSelect={handleToggleSelect}
                        onClickCard={handleSelectShotUnified}
                        onOpenCabin={(sh) => handleOpenCabinUnified(sh, 'params')}
                        onShootInFlow={handleShootInFlow}
                        onDropMediaFile={handleDropMediaOnCard}
                        onInlineUpdateShot={handleUpdateSingleShot}
                        onMoveShot={handleMoveShot}
                        onDuplicateShot={handleDuplicateShot}
                        onAddShotAfter={(sh) => handleAddShotToScene(scene, sh.id)}
                        onDeleteShot={handleDeleteShot}
                        onErrorNotify={onNotify}
                      />
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Built-in Shot Refinement Cabin Modal (when uncontrolled by parent) */}
      <ShotRefinementCabin
        open={Boolean(activeCabinShot)}
        projectId={projectId}
        episodeId={episodeId}
        aspectRatio={aspectRatio}
        stylePrompt={stylePrompt}
        bible={bible}
        shot={activeCabinShot}
        stageLayout={stageLayout}
        initialTab={cabinState?.initialTab ?? 'params'}
        onClose={() => setCabinState(null)}
        onUpdateShot={handleUpdateSingleShot}
        onSaveStageLayout={onSaveStageLayout}
        onShootInFlow={handleShootInFlow}
        onQueueShotTask={(sh, taskType) => handleDispatchTasksForShots([sh], taskType)}
        onJumpToWorkspaceStage3d={onOpenStage3D}
        renderStage3D={renderStage3D}
        onNotify={onNotify}
      />

      {/* Scene Create / Edit Modal */}
      <ModalDialog
        open={Boolean(sceneModal)}
        title={sceneModal?.isNew ? m2t('modalAddSceneTitle') : m2t('modalEditSceneTitle')}
        onClose={() => setSceneModal(null)}
        closeLabel={t('btnClose')}
        footer={
          <>
            <button type="button" className="sc-btn" onClick={() => setSceneModal(null)}>
              {t('btnCancel')}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              onClick={() => void handleSaveSceneModal()}
            >
              {t('btnSave')}
            </button>
          </>
        }
      >
        {sceneModal ? (
          <>
            <label className="sc-field">
              <span className="sc-field__label">{m2t('fieldSceneTitle')}</span>
              <input
                className="sc-input"
                value={sceneModal.scene.title}
                onChange={(e) =>
                  setSceneModal({
                    ...sceneModal,
                    scene: { ...sceneModal.scene, title: e.target.value },
                  })
                }
              />
            </label>

            <div className="sc-grid-2">
              <label className="sc-field">
                <span className="sc-field__label">{m2t('fieldSceneLocation')}</span>
                <select
                  className="sc-select"
                  value={sceneModal.scene.locationId}
                  onChange={(e) =>
                    setSceneModal({
                      ...sceneModal,
                      scene: { ...sceneModal.scene, locationId: e.target.value },
                    })
                  }
                >
                  {bible.locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name} ({loc.roomPreset})
                    </option>
                  ))}
                </select>
              </label>

              <label className="sc-field">
                <span className="sc-field__label">{m2t('fieldSceneTime')}</span>
                <input
                  className="sc-input"
                  value={sceneModal.scene.timeOfDay}
                  onChange={(e) =>
                    setSceneModal({
                      ...sceneModal,
                      scene: { ...sceneModal.scene, timeOfDay: e.target.value },
                    })
                  }
                />
              </label>
            </div>

            <label className="sc-field">
              <span className="sc-field__label">{m2t('fieldSceneSummary')}</span>
              <textarea
                className="sc-textarea"
                value={sceneModal.scene.summary}
                onChange={(e) =>
                  setSceneModal({
                    ...sceneModal,
                    scene: { ...sceneModal.scene, summary: e.target.value },
                  })
                }
              />
            </label>
          </>
        ) : null}
      </ModalDialog>
    </div>
  );
};

export const StoryboardWorkspace = StoryboardView;
export default StoryboardView;
