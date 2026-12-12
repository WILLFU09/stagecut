import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clapperboard,
  Columns2,
  LayoutGrid,
  MonitorPlay,
  Play,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { evaluateStage180Safety, type Stage180Evaluation } from '../../../shared/continuityMath';
import type {
  ActiveSlotLease,
  AspectRatio,
  GeminiBridgeStatus,
  GoogleDriveSyncStatus,
  ProducerGateId,
  SeriesBible,
  ShotItem,
  StageLayout,
  Storyboard,
} from '../../../shared/types';
import { fetchStageLayout, toMediaUrl, type EnqueueTaskDraft } from '../../api';
import { useI18n } from '../../i18n';
import { runViewTransition } from '../../motion';
import { SeriesBibleView } from '../SeriesBibleView';
import type { CabinTab } from '../storyboard/StoryboardView';
import { AiCoDirectorPanel } from './AiCoDirectorPanel';
import { AssetCrateSidebar } from './AssetCrateSidebar';
import { ShotDualMonitor } from './ShotDualMonitor';
import {
  formatCameraPresetShort,
  formatDailiesReviewBadge,
  formatShotCode,
  getActiveShotMedia,
  pickRecommendedCandidate,
  type ActiveSlotFocusTarget,
  type ActiveSlotLeaseDraft,
  type ProducerGatesSummary,
} from './v3Helpers';
import './v3Desk.css';

export type CenterStageViewMode = 'overview' | 'monitor';

export interface DirectorDeskV3Props {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  stylePrompt: string;
  activeGate: ProducerGateId;
  gatesSummary: ProducerGatesSummary;
  bible: SeriesBible;
  storyboard: Storyboard | null;
  stageLayout: StageLayout | null;
  stageError?: string;
  selectedShotId: string | null;
  bridgeStatus: GeminiBridgeStatus | null;
  activeLease: ActiveSlotLease | null;
  pendingLeaseDraft: ActiveSlotLeaseDraft | null;
  catchPoolRevision: number;
  driveSyncStatus: GoogleDriveSyncStatus | null;
  driveSyncBusy: boolean;
  rightPanelOpen: boolean;
  onCenterModeChange?: (mode: CenterStageViewMode) => void;
  onSelectGate: (gate: ProducerGateId) => void;
  onSelectShot: (shotId: string) => void;
  onFocusSlot: (target: ActiveSlotFocusTarget) => void;
  onClearLease: () => Promise<void>;
  onSaveBible: (next: SeriesBible) => Promise<void>;
  onEnqueueTask: (draft: EnqueueTaskDraft) => Promise<void>;
  onSaveStageLayout: (next: StageLayout) => Promise<void>;
  onRetryStage: () => void;
  onUpdateShot: (next: ShotItem) => Promise<void>;
  onBatchUpdateShots: (updated: readonly ShotItem[]) => Promise<void>;
  onStoryboardReplaced: (next: Storyboard) => void;
  onOpenShotCabin: (shot: ShotItem, initialTab?: CabinTab) => void;
  onOpenStoryStudio: () => void;
  onOpenStoryboardFull: () => void;
  onOpenStage3DFullscreen: () => void;
  onOpenWorkshop: () => void;
  onOpenBridgeModal: () => void;
  onSyncDrive: () => Promise<void> | void;
  onClonedRemoteProject: (projectId: string) => Promise<void>;
  onRefreshAssets: () => Promise<void>;
  onNotify: (msg: string) => void;
}

export const DirectorDeskV3: React.FC<DirectorDeskV3Props> = ({
  projectId,
  episodeId,
  aspectRatio,
  stylePrompt,
  activeGate,
  gatesSummary,
  bible,
  storyboard,
  stageLayout,
  stageError,
  selectedShotId,
  bridgeStatus,
  activeLease,
  pendingLeaseDraft,
  catchPoolRevision,
  driveSyncStatus,
  driveSyncBusy,
  rightPanelOpen,
  onCenterModeChange,
  onSelectGate,
  onSelectShot,
  onFocusSlot,
  onClearLease,
  onSaveBible,
  onEnqueueTask,
  onSaveStageLayout,
  onRetryStage,
  onUpdateShot,
  onBatchUpdateShots,
  onStoryboardReplaced,
  onOpenShotCabin,
  onOpenStoryStudio,
  onOpenStoryboardFull,
  onOpenStage3DFullscreen,
  onOpenWorkshop,
  onOpenBridgeModal,
  onSyncDrive,
  onClonedRemoteProject,
  onRefreshAssets,
  onNotify,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';

  const [centerMode, setCenterMode] = useState<CenterStageViewMode>(() =>
    activeGate === 'gate3_dailies' ? 'monitor' : 'overview',
  );
  const [leftRailMode, setLeftRailMode] = useState<'assets' | 'shots'>(() =>
    activeGate === 'gate3_dailies' ? 'shots' : 'assets',
  );
  const [denseGrid, setDenseGrid] = useState(true);

  // Sync center mode & left rail naturally when the director clicks a Gate in the top stepper
  const prevGateRef = useRef<ProducerGateId>(activeGate);
  useEffect(() => {
    if (prevGateRef.current === activeGate) return;
    prevGateRef.current = activeGate;
    if (activeGate === 'gate3_dailies') {
      setCenterMode('monitor');
      setLeftRailMode('shots');
      onCenterModeChange?.('monitor');
    } else if (activeGate === 'gate2_animatic') {
      setCenterMode('overview');
      setLeftRailMode('assets');
      onCenterModeChange?.('overview');
    }
  }, [activeGate, onCenterModeChange]);

  // Cache stage layouts per scene so every shot card renders a real evaluateStage180Safety badge
  const [sceneLayouts, setSceneLayouts] = useState<Record<string, StageLayout>>({});
  useEffect(() => {
    setSceneLayouts({});
  }, [projectId, episodeId]);

  useEffect(() => {
    if (!stageLayout?.sceneId) return;
    setSceneLayouts((prev) => ({
      ...prev,
      [stageLayout.sceneId]: stageLayout,
    }));
  }, [stageLayout]);

  const sceneIdsKey = useMemo(
    () =>
      Array.from(new Set((storyboard?.shots ?? []).map((s) => s.sceneId).filter(Boolean))).join(','),
    [storyboard],
  );

  useEffect(() => {
    if (!projectId || !episodeId || !sceneIdsKey) return;
    const ids = sceneIdsKey.split(',').filter(Boolean);
    let cancelled = false;
    for (const scId of ids) {
      if (sceneLayouts[scId]) continue;
      void fetchStageLayout(projectId, episodeId, scId)
        .then((layout) => {
          if (!cancelled) {
            setSceneLayouts((prev) => (prev[scId] ? prev : { ...prev, [scId]: layout }));
          }
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, episodeId, sceneIdsKey]);

  const shots = storyboard?.shots ?? [];
  const selectedShotIndex = useMemo(() => {
    if (shots.length === 0) return -1;
    const idx = selectedShotId ? shots.findIndex((s) => s.id === selectedShotId) : -1;
    return idx >= 0 ? idx : 0;
  }, [shots, selectedShotId]);

  const selectedShot = selectedShotIndex >= 0 ? shots[selectedShotIndex]! : null;
  const prevShot = selectedShotIndex > 0 ? shots[selectedShotIndex - 1]! : null;

  // Compute deterministic 180° axis evaluations for every shot (<10ms total)
  const shotSafetyMap = useMemo(() => {
    const map = new Map<string, Stage180Evaluation>();
    for (let i = 0; i < shots.length; i++) {
      const current = shots[i]!;
      const layout =
        sceneLayouts[current.sceneId] ??
        (stageLayout?.sceneId === current.sceneId ? stageLayout : null);
      if (!layout) continue;
      const prev = i > 0 ? shots[i - 1]! : null;
      map.set(current.id, evaluateStage180Safety(layout, prev, current));
    }
    return map;
  }, [shots, sceneLayouts, stageLayout]);

  const selectedShotSafety = selectedShot ? (shotSafetyMap.get(selectedShot.id) ?? null) : null;
  const selectedSceneLayout = selectedShot
    ? (sceneLayouts[selectedShot.sceneId] ??
      (stageLayout?.sceneId === selectedShot.sceneId ? stageLayout : null))
    : stageLayout;

  const switchCenterMode = (nextMode: CenterStageViewMode): void => {
    if (nextMode === centerMode) return;
    runViewTransition('section', () => {
      setCenterMode(nextMode);
      setLeftRailMode(nextMode === 'monitor' ? 'shots' : 'assets');
    });
    onCenterModeChange?.(nextMode);
  };

  const handleSelectShotCard = (shot: ShotItem): void => {
    onSelectShot(shot.id);
    onFocusSlot(
      activeGate === 'gate3_dailies' || centerMode === 'monitor'
        ? { kind: 'shot_video', shot }
        : { kind: 'shot_keyframe_a', shot, gate: 'gate2_animatic' },
    );
  };

  const handleOpenShotMonitor = (shot: ShotItem): void => {
    onSelectShot(shot.id);
    runViewTransition('section', () => {
      setCenterMode('monitor');
      setLeftRailMode('shots');
    });
    onCenterModeChange?.('monitor');
  };

  const isGate1View = activeGate === 'gate1_cast_sets';

  return (
    <div
      className={`sc-v3-desk${isGate1View ? ' sc-v3-desk--no-left' : ''}${
        !rightPanelOpen ? ' sc-v3-desk--no-right' : ''
      }${!isGate1View && centerMode === 'monitor' ? ' sc-v3-desk--monitor' : ''}`}
    >
      {/* Left Rail: Cast & Sets Crate ⇄ Compact Shot Rail (hidden in Gate 1 where full Bible is center) */}
      {!isGate1View ? (
        <AssetCrateSidebar
          projectId={projectId}
          bible={bible}
          storyboard={storyboard}
          mode={leftRailMode}
          selectedShotId={selectedShot?.id ?? null}
          activeLease={activeLease}
          shotSafetyMap={shotSafetyMap}
          onChangeMode={setLeftRailMode}
          onSelectShot={(id) => {
            const target = shots.find((s) => s.id === id);
            if (target) handleSelectShotCard(target);
            else onSelectShot(id);
          }}
          onFocusSlot={onFocusSlot}
          onOpenBibleEditor={() => onSelectGate('gate1_cast_sets')}
        />
      ) : null}

      {/* Center Stage: Gate 1 SeriesBibleView OR Storyboard Overview ⇄ Dual-Screen Shot Monitor */}
      <section className="sc-v3-center" aria-label={isZh ? '主舞台' : 'Main Stage'}>
        {isGate1View ? (
          <div className="sc-v3-gate1-wrap">
            <div className="sc-v3-stage-bar">
              <div className="sc-v3-stage-bar__left">
                <strong>{isZh ? '① 定妆布景 · 剧组视觉母版' : '① Cast & Sets Bible'}</strong>
                <span className="sc-v3-stage-bar__hint">
                  {isZh ? gatesSummary.gate1.hintZh : gatesSummary.gate1.hintEn}
                </span>
              </div>
              <div className="sc-v3-stage-bar__right">
                <button
                  type="button"
                  className="sc-btn sc-btn--ghost sc-btn--sm"
                  onClick={onOpenStoryStudio}
                >
                  <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>{isZh ? '剧情共创台' : 'Story Studio'}</span>
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn--primary sc-btn--sm"
                  onClick={() => onSelectGate('gate2_animatic')}
                >
                  <span>{isZh ? '进入 ② 有声故事板' : 'Next: Audio Animatic'}</span>
                  <ArrowRight size={13} strokeWidth={1.9} aria-hidden="true" />
                </button>
              </div>
            </div>

            <SeriesBibleView
              projectId={projectId}
              aspectRatio={aspectRatio}
              stylePrompt={stylePrompt}
              bible={bible}
              onSaveBible={onSaveBible}
              onEnqueueTask={onEnqueueTask}
              onNotify={onNotify}
            />
          </div>
        ) : (
          <>
            {/* Center Mode Header: Storyboard Overview ⇄ Dual-Screen Monitor */}
            <div className="sc-v3-stage-bar">
              <div className="sc-v3-stage-bar__left">
                <div className="sc-v3-mode-switch" role="tablist" aria-label={isZh ? '舞台视图切换' : 'Stage mode'}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={centerMode === 'overview'}
                    className={centerMode === 'overview' ? 'is-active' : undefined}
                    onClick={() => switchCenterMode('overview')}
                  >
                    <LayoutGrid size={13} strokeWidth={1.85} aria-hidden="true" />
                    <span>{isZh ? '故事板总览' : 'Storyboard Grid'}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={centerMode === 'monitor'}
                    className={centerMode === 'monitor' ? 'is-active' : undefined}
                    disabled={shots.length === 0}
                    onClick={() => switchCenterMode('monitor')}
                  >
                    <Columns2 size={13} strokeWidth={1.85} aria-hidden="true" />
                    <span>{isZh ? '单镜双联监视器' : 'Dual Shot Monitor'}</span>
                  </button>
                </div>

                <span className="sc-v3-stage-bar__meta sc-tabular">
                  {isZh
                    ? `共 ${shots.length} 镜 · 已过审 ${gatesSummary.passedShotCount}`
                    : `${shots.length} shots · ${gatesSummary.passedShotCount} passed`}
                </span>
              </div>

              <div className="sc-v3-stage-bar__right">
                {centerMode === 'overview' && shots.length > 0 ? (
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm"
                    onClick={() => setDenseGrid((d) => !d)}
                    title={isZh ? '切换网格密度' : 'Toggle grid density'}
                  >
                    <span>
                      {denseGrid
                        ? isZh
                          ? '紧凑 4 列'
                          : '4-Col Grid'
                        : isZh
                          ? '宽松 2 列'
                          : '2-Col Grid'}
                    </span>
                  </button>
                ) : null}

                <button
                  type="button"
                  className="sc-btn sc-btn--ghost sc-btn--sm"
                  onClick={onOpenStoryboardFull}
                  title={isZh ? '打开完整分镜看台进行批量编辑与建镜' : 'Open full Storyboard editor'}
                >
                  <SlidersHorizontal size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>{isZh ? '分镜批处理' : 'Full Board'}</span>
                </button>
              </div>
            </div>

            {/* Center Body */}
            {shots.length === 0 ? (
              <div className="sc-v3-empty-stage">
                <Clapperboard size={28} strokeWidth={1.5} aria-hidden="true" />
                <h3>{isZh ? '本集尚未生成分镜镜头' : 'No shots in this episode yet'}</h3>
                <p>
                  {isZh
                    ? '你可以进入「剧情共创台」让 Gemini Coach 逐幕规划 180° 分镜，或用「写剧本 / 拆小说」一键拆出结构化分镜。'
                    : 'Use Story Studio or Script Workshop to generate structured scenes and shots.'}
                </p>
                <div className="sc-v3-empty-stage__actions">
                  <button
                    type="button"
                    className="sc-btn sc-btn--primary"
                    onClick={onOpenStoryStudio}
                  >
                    <Sparkles size={14} strokeWidth={1.8} aria-hidden="true" />
                    <span>{isZh ? '打开剧情共创台' : 'Open Story Studio'}</span>
                  </button>
                  <button type="button" className="sc-btn" onClick={onOpenWorkshop}>
                    <span>{isZh ? '写剧本 / 拆小说' : 'Script Workshop'}</span>
                  </button>
                  <button type="button" className="sc-btn sc-btn--ghost" onClick={onOpenStoryboardFull}>
                    <span>{isZh ? '手动添加分镜' : 'Add Shots Manually'}</span>
                  </button>
                </div>
              </div>
            ) : centerMode === 'monitor' && selectedShot && storyboard ? (
              <ShotDualMonitor
                projectId={projectId}
                episodeId={episodeId}
                aspectRatio={aspectRatio}
                bible={bible}
                storyboard={storyboard}
                shot={selectedShot}
                prevShot={prevShot}
                stageLayout={selectedSceneLayout}
                stageError={stageError}
                safety={selectedShotSafety}
                onRetryStage={onRetryStage}
                onSaveStageLayout={onSaveStageLayout}
                onUpdateShot={onUpdateShot}
                onBatchUpdateShots={onBatchUpdateShots}
                onStoryboardReplaced={onStoryboardReplaced}
                onFocusSlot={onFocusSlot}
                onOpenShotCabin={onOpenShotCabin}
                onOpenStage3DFullscreen={onOpenStage3DFullscreen}
                onNotify={onNotify}
              />
            ) : (
              /* Storyboard Twin-Thumbnail Grid (Mockup 1) */
              <div className={`sc-v3-shot-grid${denseGrid ? ' is-dense' : ' is-wide'}`}>
                {shots.map((shot) => {
                  const isSelected = shot.id === selectedShot?.id;
                  const { activeVideo, activeKeyframeA, activeKeyframeB } = getActiveShotMedia(shot);
                  const urlA = toMediaUrl(projectId, activeKeyframeA?.path ?? shot.blockoutAPath);
                  const urlB = toMediaUrl(projectId, activeKeyframeB?.path ?? shot.blockoutBPath);
                  const videoUrl = activeVideo ? toMediaUrl(projectId, activeVideo.path) : '';
                  const safety = shotSafetyMap.get(shot.id);
                  const bestReviewed =
                    shot.videoCandidates.length > 0
                      ? pickRecommendedCandidate(shot.videoCandidates)
                      : pickRecommendedCandidate(shot.keyframeACandidates);
                  const reviewBadge = formatDailiesReviewBadge(bestReviewed);
                  const isLeased = Boolean(activeLease && activeLease.shotId === shot.id);

                  return (
                    <article
                      key={shot.id}
                      className={`sc-v3-shot-card${isSelected ? ' is-selected' : ''}${
                        isLeased ? ' is-leased' : ''
                      }`}
                      onClick={() => handleSelectShotCard(shot)}
                      onDoubleClick={() => handleOpenShotMonitor(shot)}
                    >
                      {/* Twin A / B Thumbnail Deck */}
                      <div className="sc-v3-twin-deck">
                        <div className="sc-v3-twin-pane">
                          {urlA ? (
                            <img src={urlA} alt={`${formatShotCode(shot.index)} A`} loading="lazy" />
                          ) : videoUrl ? (
                            <video src={videoUrl} muted playsInline preload="metadata" />
                          ) : (
                            <span className="sc-v3-media-placeholder">
                              {isZh ? '待首帧 A' : 'Frame A'}
                            </span>
                          )}
                          <span className="sc-v3-twin-tag">A</span>
                        </div>

                        <div className="sc-v3-twin-pane">
                          {urlB ? (
                            <img src={urlB} alt={`${formatShotCode(shot.index)} B`} loading="lazy" />
                          ) : videoUrl ? (
                            <video src={videoUrl} muted playsInline preload="metadata" />
                          ) : (
                            <span className="sc-v3-media-placeholder sc-v3-media-placeholder--subtle">
                              {shot.interpolationMode === 'start_end'
                                ? isZh
                                  ? '待尾帧 B'
                                  : 'Frame B'
                                : isZh
                                  ? '单帧推进'
                                  : 'Single'}
                            </span>
                          )}
                          <span className="sc-v3-twin-tag">B</span>
                        </div>

                        {/* Bottom Floating Bar on Thumbnail */}
                        <div className="sc-v3-twin-overlay">
                          <button
                            type="button"
                            className="sc-v3-overlay-btn"
                            title={isZh ? '进入单镜双联监视器审阅' : 'Inspect in Dual Monitor'}
                            aria-label={isZh ? '打开双联监视器' : 'Open Dual Monitor'}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenShotMonitor(shot);
                            }}
                          >
                            {videoUrl ? (
                              <Play size={11} fill="currentColor" strokeWidth={1.8} aria-hidden="true" />
                            ) : (
                              <MonitorPlay size={11} strokeWidth={1.9} aria-hidden="true" />
                            )}
                          </button>

                          <span className="sc-v3-code-pill sc-tabular">
                            {formatShotCode(shot.index)}
                          </span>

                          <button
                            type="button"
                            className="sc-v3-overlay-btn"
                            title={isZh ? '打开单镜精修舱' : 'Open Shot Refinement Cabin'}
                            aria-label={isZh ? '单镜精修舱' : 'Refine Shot'}
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectShot(shot.id);
                              onOpenShotCabin(shot, 'candidates');
                            }}
                          >
                            <SlidersHorizontal size={11} strokeWidth={1.9} aria-hidden="true" />
                          </button>
                        </div>

                        {/* Top-Right Status Pill (Dailies Pass/Retake or AI Pick) */}
                        {shot.dailiesStatus === 'passed' ? (
                          <span className="sc-v3-card-flag sc-v3-card-flag--ok">
                            <CheckCircle2 size={10} strokeWidth={2.2} aria-hidden="true" />
                            <span>{isZh ? '过审' : 'Pass'}</span>
                          </span>
                        ) : shot.dailiesStatus === 'retake_requested' ? (
                          <span
                            className="sc-v3-card-flag sc-v3-card-flag--warn"
                            title={shot.retakeNote || undefined}
                          >
                            <RotateCcw size={10} strokeWidth={2.2} aria-hidden="true" />
                            <span>{isZh ? '重拍' : 'Retake'}</span>
                          </span>
                        ) : reviewBadge ? (
                          <span
                            className={`sc-v3-card-flag sc-v3-card-flag--${reviewBadge.tone}`}
                            title={reviewBadge.detail}
                          >
                            {isZh ? reviewBadge.textZh : reviewBadge.textEn}
                          </span>
                        ) : null}
                      </div>

                      {/* Telemetry Strip: Lens / Preset / 180° Safety / Duration */}
                      <div className="sc-v3-shot-meta">
                        <span className="sc-v3-shot-lens">
                          {shot.focalLengthMm}mm {shot.shotSize} ·{' '}
                          {formatCameraPresetShort(shot.cameraPreset)}
                        </span>

                        <div className="sc-v3-shot-meta__right">
                          {safety ? (
                            <span
                              className={`sc-v3-safety-badge ${
                                !safety.safe
                                  ? 'is-danger'
                                  : safety.focalJumpWarning
                                    ? 'is-warn'
                                    : 'is-safe'
                              }`}
                              title={isZh ? safety.summaryZh : safety.summaryEn}
                            >
                              {safety.safe ? (
                                <ShieldCheck size={10} strokeWidth={2.2} aria-hidden="true" />
                              ) : (
                                <AlertTriangle size={10} strokeWidth={2.2} aria-hidden="true" />
                              )}
                              <span>
                                {!safety.safe
                                  ? isZh
                                    ? '越轴'
                                    : 'Flip'
                                  : safety.focalJumpWarning
                                    ? isZh
                                      ? '跳切'
                                      : 'Jump'
                                    : isZh
                                      ? '180° 安全'
                                      : '180° Safe'}
                              </span>
                            </span>
                          ) : null}

                          <span className="sc-v3-shot-dur sc-tabular">
                            {shot.durationSec.toFixed(1)}s
                          </span>
                        </div>
                      </div>

                      {/* Dialogue / Action Caption */}
                      <p className="sc-v3-shot-caption" title={shot.dialogue || shot.actionSummary}>
                        {shot.dialogue.trim()
                          ? `“${shot.dialogue.trim()}”`
                          : shot.actionSummary.trim() || shot.title || formatShotCode(shot.index)}
                      </p>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </section>

      {/* Right Rail: AI Co-Director & Flow Catcher */}
      {rightPanelOpen ? (
        <AiCoDirectorPanel
          projectId={projectId}
          episodeId={episodeId}
          bible={bible}
          selectedShot={selectedShot}
          selectedShotSafety={selectedShotSafety}
          bridgeStatus={bridgeStatus}
          activeLease={activeLease}
          pendingLeaseDraft={pendingLeaseDraft}
          catchPoolRevision={catchPoolRevision}
          driveSyncStatus={driveSyncStatus}
          driveSyncBusy={driveSyncBusy}
          onClearLease={onClearLease}
          onSyncDrive={onSyncDrive}
          onOpenBridgeModal={onOpenBridgeModal}
          onOpenStoryStudio={onOpenStoryStudio}
          onClonedRemoteProject={onClonedRemoteProject}
          onRefreshAssets={onRefreshAssets}
          onNotify={onNotify}
        />
      ) : null}
    </div>
  );
};
