import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Film,
  Maximize2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Star,
  ZoomIn,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import type { Stage180Evaluation } from '../../../shared/continuityMath';
import type {
  AspectRatio,
  MediaCandidate,
  SeriesBible,
  ShotItem,
  StageLayout,
  Storyboard,
  VideoCandidate,
} from '../../../shared/types';
import { toMediaUrl } from '../../api';
import { useI18n } from '../../i18n';
import { useImageZoom, type ZoomGalleryItem } from '../ImageZoomLightbox';
import { StageViewport } from '../stage3d/StageViewport';
import type { CabinTab } from '../storyboard/StoryboardView';
import {
  relayPrevLastFrameApi,
  submitDailiesDecisionApi,
  triggerDailiesReviewApi,
} from './v3Api';
import {
  formatCameraPresetShort,
  formatDailiesReviewBadge,
  formatShotCode,
  getActiveShotMedia,
  type ActiveSlotFocusTarget,
} from './v3Helpers';

export type DailiesMonitorSlot = 'video' | 'keyframe_a' | 'keyframe_b';

export interface ShotDualMonitorProps {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  bible: SeriesBible;
  storyboard: Storyboard;
  shot: ShotItem;
  prevShot: ShotItem | null;
  stageLayout: StageLayout | null;
  stageError?: string;
  safety: Stage180Evaluation | null;
  onRetryStage: () => void;
  onSaveStageLayout: (next: StageLayout) => Promise<void>;
  onUpdateShot: (next: ShotItem) => Promise<void>;
  onBatchUpdateShots: (updated: readonly ShotItem[]) => Promise<void>;
  onStoryboardReplaced: (next: Storyboard) => void;
  onFocusSlot: (target: ActiveSlotFocusTarget) => void;
  onOpenShotCabin: (shot: ShotItem, initialTab?: CabinTab) => void;
  onOpenStage3DFullscreen: () => void;
  onNotify: (msg: string) => void;
}

export const ShotDualMonitor: React.FC<ShotDualMonitorProps> = ({
  projectId,
  episodeId,
  aspectRatio,
  bible,
  storyboard,
  shot,
  prevShot,
  stageLayout,
  stageError,
  safety,
  onRetryStage,
  onSaveStageLayout,
  onUpdateShot,
  onBatchUpdateShots,
  onStoryboardReplaced,
  onFocusSlot,
  onOpenShotCabin,
  onOpenStage3DFullscreen,
  onNotify,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';
  const { openImageZoom } = useImageZoom();
  const aspectSpec = ASPECT_SPECS[aspectRatio];

  const [slotKind, setSlotKind] = useState<DailiesMonitorSlot>(() =>
    shot.videoCandidates.length > 0 ? 'video' : 'keyframe_a',
  );
  const [relayMode, setRelayMode] = useState<'cut_point' | 'physical_end'>('cut_point');
  const [relayBusy, setRelayBusy] = useState(false);
  const [decisionBusy, setDecisionBusy] = useState<'pass' | 'retake' | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [retakeComposerOpen, setRetakeComposerOpen] = useState(false);
  const [retakeNoteDraft, setRetakeNoteDraft] = useState(shot.retakeNote ?? '');

  // Keep draft synced when switching shots; auto-select video when takes exist
  useEffect(() => {
    setRetakeNoteDraft(shot.retakeNote ?? '');
    setRetakeComposerOpen(false);
    setSlotKind((prev) => {
      if (shot.videoCandidates.length > 0 && prev === 'video') return 'video';
      if (shot.videoCandidates.length > 0) return 'video';
      if (prev === 'keyframe_b' && shot.interpolationMode !== 'start_end') return 'keyframe_a';
      return prev === 'video' ? 'keyframe_a' : prev;
    });
  }, [shot.id, shot.interpolationMode, shot.retakeNote, shot.videoCandidates.length]);

  // Keep ActiveSlotLease synchronized with whichever slot the director is monitoring
  useEffect(() => {
    if (slotKind === 'video') {
      onFocusSlot({ kind: 'shot_video', shot });
    } else if (slotKind === 'keyframe_b') {
      onFocusSlot({ kind: 'shot_keyframe_b', shot, gate: 'gate3_dailies' });
    } else {
      onFocusSlot({ kind: 'shot_keyframe_a', shot, gate: 'gate3_dailies' });
    }
    // Intentionally scoped to shot identity & active slot tab
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shot.id, slotKind]);

  const { activeVideo, activeKeyframeA, activeKeyframeB } = useMemo(
    () => getActiveShotMedia(shot),
    [shot],
  );

  const prevShotHasVideo = Boolean(prevShot && prevShot.videoCandidates.length > 0);
  const sceneShots = useMemo(
    () => storyboard.shots.filter((s) => s.sceneId === shot.sceneId),
    [storyboard.shots, shot.sceneId],
  );

  const candidates: readonly (VideoCandidate | MediaCandidate)[] =
    slotKind === 'video'
      ? shot.videoCandidates
      : slotKind === 'keyframe_b'
        ? shot.keyframeBCandidates
        : shot.keyframeACandidates;

  const activeCandidateId =
    slotKind === 'video'
      ? activeVideo?.id
      : slotKind === 'keyframe_b'
        ? activeKeyframeB?.id
        : activeKeyframeA?.id;

  const activeCandidate =
    candidates.find((c) => c.id === activeCandidateId) ?? candidates[0] ?? null;

  const activeTakeIndex = activeCandidate
    ? Math.max(0, candidates.findIndex((c) => c.id === activeCandidate.id)) + 1
    : 0;

  const handleActivateCandidate = async (candidateId: string): Promise<void> => {
    if (slotKind === 'video') {
      if (shot.activeVideoId === candidateId) return;
      await onUpdateShot({ ...shot, activeVideoId: candidateId });
    } else if (slotKind === 'keyframe_b') {
      if (shot.activeKeyframeBId === candidateId) return;
      await onUpdateShot({ ...shot, activeKeyframeBId: candidateId });
    } else {
      if (shot.activeKeyframeAId === candidateId) return;
      await onUpdateShot({ ...shot, activeKeyframeAId: candidateId });
    }
  };

  const handleRelayPrevLastFrame = async (): Promise<void> => {
    if (!prevShotHasVideo || relayBusy) return;
    setRelayBusy(true);
    try {
      const res = await relayPrevLastFrameApi(projectId, episodeId, shot.id, relayMode, isZh);
      onStoryboardReplaced(res.storyboard);
      setSlotKind('keyframe_a');
      onNotify(
        isZh
          ? `✓ 已截取 ${formatShotCode(prevShot!.index)} 尾帧并设为 ${formatShotCode(shot.index)} 首帧 A`
          : `✓ Relayed last frame from ${formatShotCode(prevShot!.index)} into Frame A`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setRelayBusy(false);
    }
  };

  const handleDecision = async (decision: 'pass' | 'retake', note?: string): Promise<void> => {
    if (decisionBusy) return;
    setDecisionBusy(decision);
    try {
      const res = await submitDailiesDecisionApi(projectId, episodeId, shot.id, decision, note, isZh);
      onStoryboardReplaced(res.storyboard);
      setRetakeComposerOpen(false);
      onNotify(
        decision === 'pass'
          ? isZh
            ? `✓ ${formatShotCode(shot.index)} 已过审定稿`
            : `✓ ${formatShotCode(shot.index)} passed`
          : isZh
            ? `↻ ${formatShotCode(shot.index)} 已标记局部重拍`
            : `↻ ${formatShotCode(shot.index)} marked for retake`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setDecisionBusy(null);
    }
  };

  const handleRunAiReview = async (): Promise<void> => {
    if (reviewBusy) return;
    setReviewBusy(true);
    try {
      const targetRole =
        slotKind === 'keyframe_b'
          ? 'shot_keyframe_b'
          : slotKind === 'keyframe_a'
            ? 'shot_keyframe_a'
            : 'general';
      const res = await triggerDailiesReviewApi(
        projectId,
        { episodeId, targetRole, shotId: shot.id },
        isZh,
      );
      onNotify(
        res.message ||
          (isZh
            ? res.via === 'antigravity'
              ? `✓ 已派发 Antigravity 多模态审片（${formatShotCode(shot.index)}），评分将自动回填`
              : `✓ 已完成快速审片评估（${res.reviewed} 条候选）`
            : `✓ Dailies review completed (${res.reviewed} candidates)`),
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setReviewBusy(false);
    }
  };

  const openKeyframeLightbox = (focusId?: string): void => {
    if (slotKind === 'video') return;
    const items: ZoomGalleryItem[] = candidates.map((cand, idx) => ({
      url: toMediaUrl(projectId, cand.path),
      title: `${formatShotCode(shot.index)} · ${slotKind === 'keyframe_a' ? (isZh ? '首帧 A' : 'Frame A') : (isZh ? '尾帧 B' : 'Frame B')} #${idx + 1}`,
      subtitle: cand.dailiesReview?.summary,
      isActiveTake: cand.id === activeCandidateId,
      onSelectAsActive: () => handleActivateCandidate(cand.id),
    }));
    if (items.length === 0) return;
    const initialIndex = focusId ? Math.max(0, candidates.findIndex((c) => c.id === focusId)) : 0;
    openImageZoom({ items, initialIndex });
  };

  const activeUrl = activeCandidate
    ? toMediaUrl(projectId, activeCandidate.path)
    : slotKind === 'keyframe_a'
      ? toMediaUrl(projectId, shot.blockoutAPath)
      : slotKind === 'keyframe_b'
        ? toMediaUrl(projectId, shot.blockoutBPath)
        : '';

  const activeBadge = formatDailiesReviewBadge(activeCandidate);

  return (
    <div className="sc-v3-dual-monitor">
      {/* Left Pane: 3D 180° Stage */}
      <section className="sc-v3-monitor-pane sc-v3-monitor-pane--stage">
        <header className="sc-v3-pane-head">
          <div className="sc-v3-pane-head__title">
            <strong>
              {isZh
                ? `3D 180° 轴线机位台 · ${formatShotCode(shot.index)}`
                : `3D 180° Stage · ${formatShotCode(shot.index)}`}
            </strong>
            <span className="sc-v3-pill sc-v3-pill--muted">
              {shot.focalLengthMm}mm {shot.shotSize} · {formatCameraPresetShort(shot.cameraPreset)}
            </span>
          </div>

          <div className="sc-v3-pane-head__actions">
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
                  <ShieldCheck size={12} strokeWidth={2} aria-hidden="true" />
                ) : (
                  <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
                )}
                <span>
                  {!safety.safe
                    ? isZh
                      ? '⚠ 越轴风险'
                      : 'Axis Flip'
                    : safety.focalJumpWarning
                      ? isZh
                        ? '⚠ 焦段跳切'
                        : 'Jump Cut'
                      : isZh
                        ? '180° 安全'
                        : '180° Safe'}
                </span>
              </span>
            ) : null}

            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              onClick={onOpenStage3DFullscreen}
              title={isZh ? '进入 3D 机位全屏精调' : 'Open fullscreen 3D Stage'}
            >
              <Maximize2 size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '全屏' : 'Full'}</span>
            </button>
          </div>
        </header>

        <div className="sc-v3-stage-embed">
          {stageLayout ? (
            <StageViewport
              key={`${projectId}:${episodeId}:${shot.sceneId}`}
              projectId={projectId}
              episodeId={episodeId}
              aspectRatio={aspectRatio}
              bible={bible}
              shot={shot}
              sceneShots={sceneShots}
              stageLayout={stageLayout}
              onSaveStageLayout={onSaveStageLayout}
              onUpdateShot={onUpdateShot}
              onBatchUpdateShots={onBatchUpdateShots}
              onNotify={onNotify}
            />
          ) : (
            <div className="sc-workspace-notice" role="status">
              {stageError ? (
                <>
                  <strong>{isZh ? '场景布景加载失败' : 'Stage layout failed to load'}</strong>
                  <small>{stageError}</small>
                  <button type="button" className="sc-btn sc-btn--sm" onClick={onRetryStage}>
                    {isZh ? '重试' : 'Retry'}
                  </button>
                </>
              ) : (
                <span>{isZh ? '正在加载 3D 180° 舞台…' : 'Loading 3D 180° stage…'}</span>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Right Pane: Veo 3.1 Dailies Monitor & AI Picks */}
      <section className="sc-v3-monitor-pane sc-v3-monitor-pane--dailies">
        <header className="sc-v3-pane-head">
          <div className="sc-v3-pane-head__title">
            <strong>
              {isZh
                ? `Veo 3.1 样片审阅 & AI 挑片 · ${formatShotCode(shot.index)}${activeTakeIndex > 0 ? ` / Take ${String(activeTakeIndex).padStart(2, '0')}` : ''}`
                : `Veo 3.1 Dailies · ${formatShotCode(shot.index)}${activeTakeIndex > 0 ? ` / Take ${String(activeTakeIndex).padStart(2, '0')}` : ''}`}
            </strong>
            {shot.dailiesStatus === 'passed' ? (
              <span className="sc-v3-pill sc-v3-pill--ok">
                <CheckCircle2 size={11} strokeWidth={2.2} aria-hidden="true" />
                {isZh ? '已过审' : 'Passed'}
              </span>
            ) : shot.dailiesStatus === 'retake_requested' ? (
              <span className="sc-v3-pill sc-v3-pill--warn">
                <RotateCcw size={11} strokeWidth={2.2} aria-hidden="true" />
                {isZh ? '待重拍' : 'Retake'}
              </span>
            ) : null}
          </div>

          <div className="sc-v3-pane-head__actions">
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={reviewBusy || candidates.length === 0}
              onClick={() => void handleRunAiReview()}
              title={
                candidates.length === 0
                  ? isZh
                    ? '当前槽位尚无候选素材可供审片'
                    : 'No candidates to review yet'
                  : isZh
                    ? '调用 AI 审片场记评分并标记 ★ AI 首选 / ⚠ 穿帮提示'
                    : 'Run AI dailies review on candidates'
              }
            >
              {reviewBusy ? (
                <RefreshCw size={13} className="sc-icon-spin" aria-hidden="true" />
              ) : (
                <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
              )}
              <span>{isZh ? 'AI 审片' : 'AI Review'}</span>
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              onClick={() => onOpenShotCabin(shot, slotKind === 'video' ? 'candidates' : 'params')}
              title={isZh ? '打开单镜精修舱（提示词 / 上传 / 配音分轨）' : 'Open Shot Refinement Cabin'}
            >
              <SlidersHorizontal size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '精修舱' : 'Cabin'}</span>
            </button>
          </div>
        </header>

        {/* Relay Prev Last Frame Bar + Slot Switcher */}
        <div className="sc-v3-dailies-toolbar">
          <div className="sc-v3-slot-tabs" role="tablist" aria-label={isZh ? '审片槽位' : 'Media slot'}>
            <button
              type="button"
              role="tab"
              aria-selected={slotKind === 'video'}
              className={slotKind === 'video' ? 'is-active' : undefined}
              onClick={() => setSlotKind('video')}
            >
              <Film size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '样片' : 'Video'}</span>
              <span className="sc-tabular">{shot.videoCandidates.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={slotKind === 'keyframe_a'}
              className={slotKind === 'keyframe_a' ? 'is-active' : undefined}
              onClick={() => setSlotKind('keyframe_a')}
            >
              <span>{isZh ? '首帧 A' : 'Frame A'}</span>
              <span className="sc-tabular">{shot.keyframeACandidates.length}</span>
            </button>
            {shot.interpolationMode === 'start_end' || shot.keyframeBCandidates.length > 0 ? (
              <button
                type="button"
                role="tab"
                aria-selected={slotKind === 'keyframe_b'}
                className={slotKind === 'keyframe_b' ? 'is-active' : undefined}
                onClick={() => setSlotKind('keyframe_b')}
              >
                <span>{isZh ? '尾帧 B' : 'Frame B'}</span>
                <span className="sc-tabular">{shot.keyframeBCandidates.length}</span>
              </button>
            ) : null}
          </div>

          <div className="sc-v3-relay-group">
            <button
              type="button"
              className="sc-btn sc-btn--sm sc-v3-relay-btn"
              disabled={!prevShotHasVideo || relayBusy}
              onClick={() => void handleRelayPrevLastFrame()}
              title={
                !prevShot
                  ? isZh
                    ? '本镜是第 1 镜，无上一镜可接'
                    : 'No previous shot'
                  : !prevShotHasVideo
                    ? isZh
                      ? `上一镜 ${formatShotCode(prevShot.index)} 尚未生成视频样片`
                      : `Previous shot ${formatShotCode(prevShot.index)} has no video yet`
                    : isZh
                      ? `提取 ${formatShotCode(prevShot.index)} 尾帧并自动设为本镜首帧 A`
                      : `Extract last frame of ${formatShotCode(prevShot.index)} as Frame A`
              }
            >
              {relayBusy ? (
                <RefreshCw size={13} className="sc-icon-spin" aria-hidden="true" />
              ) : (
                <SkipForward size={13} strokeWidth={1.85} aria-hidden="true" />
              )}
              <span>
                {isZh ? '截上一镜尾帧 → 接本镜首帧' : 'Relay Prev Last Frame → Frame A'}
              </span>
            </button>
            {prevShotHasVideo ? (
              <button
                type="button"
                className="sc-v3-relay-mode"
                onClick={() =>
                  setRelayMode((m) => (m === 'cut_point' ? 'physical_end' : 'cut_point'))
                }
                title={
                  relayMode === 'cut_point'
                    ? isZh
                      ? '当前：按时间轴出点切帧（点此切换为取原片物理末帧）'
                      : 'Cut point mode (click for physical end)'
                    : isZh
                      ? '当前：取原片物理末帧（点此切换为按时间轴出点）'
                      : 'Physical end mode (click for cut point)'
                }
              >
                {relayMode === 'cut_point'
                  ? isZh
                    ? '切点'
                    : 'Cut'
                  : isZh
                    ? '末帧'
                    : 'End'}
              </button>
            ) : null}
          </div>
        </div>

        {/* Main Preview Viewport */}
        <div className="sc-v3-dailies-stage">
          <div
            className={`sc-v3-dailies-frame${aspectSpec.aspectNum < 1 ? ' is-vertical' : ''}`}
            style={
              {
                aspectRatio: String(aspectSpec.aspectNum),
                '--frame-aspect': String(aspectSpec.aspectNum),
              } as React.CSSProperties
            }
          >
            {slotKind === 'video' && activeCandidate && activeUrl ? (
              <video
                key={activeCandidate.id}
                className="sc-v3-dailies-frame__media"
                src={activeUrl}
                controls
                playsInline
                preload="metadata"
              />
            ) : activeUrl ? (
              <>
                <img
                  key={activeUrl}
                  className="sc-v3-dailies-frame__media"
                  src={activeUrl}
                  alt={formatShotCode(shot.index)}
                  onClick={() => openKeyframeLightbox(activeCandidate?.id)}
                />
                <button
                  type="button"
                  className="sc-v3-zoom-fab"
                  onClick={() => openKeyframeLightbox(activeCandidate?.id)}
                  aria-label={isZh ? '放大查看' : 'Zoom'}
                  title={isZh ? '放大查看原图' : 'Zoom image'}
                >
                  <ZoomIn size={14} strokeWidth={1.85} aria-hidden="true" />
                </button>
              </>
            ) : (
              <div className="sc-v3-dailies-empty">
                <Film size={24} strokeWidth={1.5} aria-hidden="true" />
                <strong>
                  {slotKind === 'video'
                    ? isZh
                      ? '等待 Veo 3.1 样片入箱'
                      : 'Waiting for Veo 3.1 takes'
                    : isZh
                      ? '等待首尾关键帧入箱'
                      : 'Waiting for keyframes'}
                </strong>
                <span>
                  {isZh
                    ? '已自动锁定本镜接片槽：在 Flow 生成后将无感捕获至此，或点右上角「精修舱」手动上传。'
                    : 'Active slot leased: Flow renders will auto-catch here, or upload in Cabin.'}
                </span>
              </div>
            )}

            {activeBadge ? (
              <div
                className={`sc-v3-frame-verdict sc-v3-frame-verdict--${activeBadge.tone}`}
                title={activeBadge.detail}
              >
                <span>{isZh ? activeBadge.textZh : activeBadge.textEn}</span>
              </div>
            ) : null}
          </div>

          {shot.dialogue.trim() ? (
            <p className="sc-v3-dailies-dialogue">“{shot.dialogue.trim()}”</p>
          ) : null}
          {shot.retakeNote ? (
            <div className="sc-v3-retake-banner" role="note">
              <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
              <span>
                {isZh ? '重拍意见：' : 'Retake note: '}
                {shot.retakeNote}
              </span>
            </div>
          ) : null}
        </div>

        {/* Bottom: 4-Candidate Strip + Pass / Retake Decisions */}
        <div className="sc-v3-dailies-footer">
          <div className="sc-v3-cand-strip" role="listbox" aria-label={isZh ? '候选样片' : 'Candidates'}>
            {candidates.length === 0 ? (
              <div className="sc-v3-cand-placeholder">
                {isZh ? '暂无候选（最多自动展示 4+ 条 Take 供 AI 挑片）' : 'No takes yet'}
              </div>
            ) : (
              candidates.map((cand, idx) => {
                const isActive = cand.id === activeCandidateId;
                const badge = formatDailiesReviewBadge(cand);
                const thumbUrl = toMediaUrl(projectId, cand.path);
                const isVideo = 'durationSec' in cand;
                return (
                  <button
                    key={cand.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={`sc-v3-cand-tile${isActive ? ' is-active' : ''}${
                      badge?.tone === 'recommended' ? ' is-ai-pick' : ''
                    }${badge?.tone === 'warning' ? ' is-ai-warn' : ''}`}
                    onClick={() => void handleActivateCandidate(cand.id)}
                    title={badge?.detail || cand.notes || `#${idx + 1}`}
                  >
                    <div className="sc-v3-cand-tile__media">
                      {isVideo ? (
                        <video src={thumbUrl} muted playsInline preload="metadata" />
                      ) : (
                        <img src={thumbUrl} alt={`#${idx + 1}`} loading="lazy" />
                      )}
                      <span className="sc-v3-cand-tile__idx">#{idx + 1}</span>
                      {isActive ? (
                        <span className="sc-v3-cand-tile__check" aria-hidden="true">
                          <Star size={10} fill="currentColor" strokeWidth={2} />
                        </span>
                      ) : null}
                    </div>
                    {badge ? (
                      <span
                        className={`sc-v3-cand-tile__badge sc-v3-cand-tile__badge--${badge.tone}`}
                      >
                        {isZh ? badge.textZh : badge.textEn}
                      </span>
                    ) : (
                      <span className="sc-v3-cand-tile__badge sc-v3-cand-tile__badge--muted">
                        {isVideo ? `${cand.durationSec.toFixed(1)}s` : `v${idx + 1}`}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>

          <div className="sc-v3-decisions">
            <button
              type="button"
              className={`sc-btn sc-v3-decision-pass${shot.dailiesStatus === 'passed' ? ' is-current' : ''}`}
              disabled={decisionBusy !== null}
              onClick={() => void handleDecision('pass')}
            >
              {decisionBusy === 'pass' ? (
                <RefreshCw size={14} className="sc-icon-spin" aria-hidden="true" />
              ) : (
                <Check size={14} strokeWidth={2.2} aria-hidden="true" />
              )}
              <span>{isZh ? '过审定稿 Pass' : 'Pass'}</span>
            </button>

            <button
              type="button"
              className={`sc-btn sc-v3-decision-retake${shot.dailiesStatus === 'retake_requested' ? ' is-current' : ''}`}
              disabled={decisionBusy !== null}
              onClick={() => setRetakeComposerOpen((open) => !open)}
            >
              <RotateCcw size={14} strokeWidth={2} aria-hidden="true" />
              <span>{isZh ? '局部重拍 Retake' : 'Retake'}</span>
            </button>
          </div>
        </div>

        {/* Non-blocking inline retake note composer (UX Rule 6: Toast / inline, no blocking modal) */}
        {retakeComposerOpen ? (
          <form
            className="sc-v3-retake-form"
            onSubmit={(e) => {
              e.preventDefault();
              void handleDecision('retake', retakeNoteDraft);
            }}
          >
            <input
              type="text"
              className="sc-input"
              value={retakeNoteDraft}
              onChange={(e) => setRetakeNoteDraft(e.target.value)}
              placeholder={
                isZh
                  ? '写下重拍修改意见（例如：左手多指、霓虹反光偏暗，可留空）…'
                  : 'Retake note (optional, e.g. hand artifact, darker rim light)…'
              }
              autoFocus
            />
            <button
              type="submit"
              className="sc-btn sc-btn--sm sc-v3-decision-retake"
              disabled={decisionBusy !== null}
            >
              {isZh ? '确认标记重拍' : 'Confirm Retake'}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              onClick={() => setRetakeComposerOpen(false)}
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
          </form>
        ) : null}
      </section>
    </div>
  );
};
