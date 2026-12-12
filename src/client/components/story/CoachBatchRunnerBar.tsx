import {
  AlertTriangle,
  Box,
  Check,
  Layers,
  Play,
  RefreshCw,
  Square,
  Video,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CoachStepActionCard,
  CoachStepNode,
  GeminiBridgeStatus,
  GeminiCoachSession,
  SeriesBible,
  Storyboard,
} from '../../../shared/types';
import {
  resolveCharacterTarget,
  resolveLocationTarget,
  resolvePropTarget,
  resolveShotTarget,
} from '../../../shared/entityMatcher';
import { isRasterImageRelPath } from '../../../shared/referenceResolver';
import { fetchBible, fetchStoryboard } from '../../api';
import type { WorkspaceTab } from '../HeaderBar';
import {
  dispatchFlowImageApi,
  dispatchFlowVideoApi,
  executeCoachImageApi,
  fetchCoachSessionApi,
} from './storyApi';
import { resolveAutoReferenceItems, resolveShotForCoachAction } from './storyHelpers';

export interface CoachBatchRunnerBarProps {
  projectId: string;
  episodeId: string;
  activeStep: CoachStepNode;
  bridgeStatus: GeminiBridgeStatus | null;
  bible: SeriesBible;
  storyboard: Storyboard | null;
  isZh: boolean;
  onActiveBatchActionChange: (actionId: string | null) => void;
  onSessionChange: (next: GeminiCoachSession) => void;
  onOpenBridgeModal: () => void;
  onJumpToTab: (tab: WorkspaceTab) => void;
  onNotify: (msg: string) => void;
}

interface BatchRunProgress {
  channel: 'flow_image' | 'gemini_image' | 'flow_video';
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  currentTitle: string;
  failedLabels: string[];
}

function isShotScopedAction(action: CoachStepActionCard): boolean {
  return (
    action.kind === 'flow_video' ||
    action.targetRole === 'shot_keyframe_a' ||
    action.targetRole === 'shot_keyframe_b'
  );
}

function isActionAssetMaterialized(
  action: CoachStepActionCard,
  bible: SeriesBible,
  storyboard: Storyboard | null,
): boolean {
  const role = action.targetRole;
  if (role === 'character_master') {
    const ch = resolveCharacterTarget(bible.characters, {
      targetEntityId: action.targetEntityId,
      actionId: action.id,
      targetFileName: action.targetFileName,
      title: action.title,
    });
    if (ch) return isRasterImageRelPath(ch.masterImage);
  } else if (role === 'character_grid') {
    const ch = resolveCharacterTarget(bible.characters, {
      targetEntityId: action.targetEntityId,
      actionId: action.id,
      targetFileName: action.targetFileName,
      title: action.title,
    });
    if (ch) {
      return ch.variants.some((v) => isRasterImageRelPath(v.gridImage2x2));
    }
  } else if (role === 'location_master') {
    const loc = resolveLocationTarget(bible.locations, {
      targetEntityId: action.targetEntityId,
      actionId: action.id,
      targetFileName: action.targetFileName,
      title: action.title,
    });
    if (loc) return isRasterImageRelPath(loc.conceptImage);
  } else if (role === 'prop_master') {
    const prop = resolvePropTarget(bible.props, {
      targetEntityId: action.targetEntityId,
      actionId: action.id,
      targetFileName: action.targetFileName,
      title: action.title,
    });
    if (prop) return isRasterImageRelPath(prop.referenceImage);
  } else if (role === 'shot_keyframe_a' || role === 'shot_keyframe_b') {
    const shot = storyboard
      ? resolveShotTarget(storyboard.shots, {
          targetEntityId: action.targetEntityId,
          actionId: action.id,
          targetFileName: action.targetFileName,
          title: action.title,
        })
      : undefined;
    if (shot) {
      return role === 'shot_keyframe_a'
        ? shot.keyframeACandidates.some((c) => isRasterImageRelPath(c.path))
        : shot.keyframeBCandidates.some((c) => isRasterImageRelPath(c.path));
    }
  }
  return action.status === 'done' && Boolean(action.resultRelativePath);
}

export const CoachBatchRunnerBar: React.FC<CoachBatchRunnerBarProps> = ({
  projectId,
  episodeId,
  activeStep,
  bridgeStatus,
  bible,
  storyboard,
  isZh,
  onActiveBatchActionChange,
  onSessionChange,
  onOpenBridgeModal,
  onJumpToTab,
  onNotify,
}) => {
  const [progress, setProgress] = useState<BatchRunProgress | null>(null);
  const [lastSummary, setLastSummary] = useState<{
    succeeded: number;
    failed: number;
    skipped: number;
    stopped: boolean;
    failedLabels: string[];
  } | null>(null);
  const cancelRef = useRef<boolean>(false);
  const contextKey = `${projectId}::${episodeId}::${activeStep.stepNumber}`;
  const activeContextRef = useRef<string>(contextKey);
  activeContextRef.current = contextKey;

  useEffect(() => {
    setLastSummary(null);
    return () => {
      cancelRef.current = true;
    };
  }, [contextKey]);

  const imageActions = useMemo(
    () =>
      activeStep.actions.filter(
        (a) => a.kind === 'gemini_image' || a.kind === 'flow_image',
      ),
    [activeStep.actions],
  );

  const pendingImageActions = useMemo(
    () => imageActions.filter((a) => !isActionAssetMaterialized(a, bible, storyboard)),
    [imageActions, bible, storyboard],
  );

  const videoActions = useMemo(
    () => activeStep.actions.filter((a) => a.kind === 'flow_video'),
    [activeStep.actions],
  );

  const videoBatchPlan = useMemo(() => {
    const ready: CoachStepActionCard[] = [];
    const missingFrames: CoachStepActionCard[] = [];
    const alreadyDone: CoachStepActionCard[] = [];

    for (const act of videoActions) {
      const shot = resolveShotForCoachAction(act, storyboard);
      if (shot && shot.videoCandidates.length > 0) {
        alreadyDone.push(act);
        continue;
      }
      if (shot && shot.keyframeACandidates.length > 0) {
        ready.push(act);
      } else {
        missingFrames.push(act);
      }
    }
    return { ready, missingFrames, alreadyDone };
  }, [videoActions, storyboard]);

  const blockoutStats = useMemo(() => {
    const shots = storyboard?.shots ?? [];
    const ready = shots.filter(
      (s) =>
        Boolean(s.blockoutAPath) &&
        (s.interpolationMode !== 'start_end' || Boolean(s.blockoutBPath)),
    ).length;
    return { total: shots.length, ready };
  }, [storyboard]);

  const connected = Boolean(bridgeStatus?.connected);
  const geminiLoggedIn = Boolean(bridgeStatus?.geminiLoggedIn);

  // Step 7 special station: 3D blockout readiness + 1-click jump to batch capture
  if (activeStep.stepNumber === 7 && blockoutStats.total > 0) {
    const allReady = blockoutStats.ready === blockoutStats.total;
    return (
      <div className="sc-batch-runner sc-batch-runner--stage3d">
        <div className="sc-batch-runner__info">
          <Box size={15} strokeWidth={1.75} aria-hidden="true" />
          <div>
            <strong className="sc-tabular-nums">
              {isZh
                ? `3D 构图草图进度：${blockoutStats.ready} / ${blockoutStats.total} 拍已落盘`
                : `3D Blockout Readiness: ${blockoutStats.ready} / ${blockoutStats.total} shots`}
            </strong>
            <p>
              {allReady
                ? isZh
                  ? '全部镜头的 180° 防跳轴构图草图已就绪，进入 Step 8 后将自动挂载到每拍生图卡。'
                  : 'All 180°-safe 3D blockouts are ready and will auto-attach in Step 8.'
                : isZh
                  ? '进入 3D 导演台点击「一键导出本场全部镜头 A/B 草图」，免去逐镜手动切镜截屏，Step 8 会自动挂载对应草图。'
                  : 'Use Batch Export in 3D Stage to capture all A/B blockouts at once — Step 8 will auto-attach them.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          className={`sc-btn sc-btn--sm${allReady ? '' : ' sc-btn--primary'}`}
          onClick={() => onJumpToTab('stage3d')}
        >
          <Layers size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>
            {allReady
              ? isZh
                ? '去 3D 导演台复查机位'
                : 'Review in 3D Stage'
              : isZh
                ? '去 3D 导演台一键批量出草图'
                : 'Batch Export in 3D Stage'}
          </span>
        </button>
      </div>
    );
  }

  const runImageBatch = async (channel: 'flow_image' | 'gemini_image'): Promise<void> => {
    if (progress) return;
    const queue = pendingImageActions;
    if (queue.length === 0) return;

    if (!connected) {
      onOpenBridgeModal();
      return;
    }
    if (channel === 'gemini_image' && !geminiLoggedIn) {
      onNotify(
        isZh
          ? '请先在浏览器登录 Gemini 网页账号，再启动 Gemini 批量生图队列'
          : 'Please sign in to Gemini Web first before starting batch generation.',
      );
      onOpenBridgeModal();
      return;
    }

    cancelRef.current = false;
    setLastSummary(null);
    const runContextKey = contextKey;
    const isStillCurrentRun = (): boolean =>
      !cancelRef.current && activeContextRef.current === runContextKey;

    let latestBible = bible;
    let latestStoryboard = storyboard;
    let succeeded = 0;
    let failed = 0;
    let openedOnlyPaused = false;
    let openedOnlyHint = '';
    const failedLabels: string[] = [];

    setProgress({
      channel,
      total: queue.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      currentTitle: queue[0]!.title,
      failedLabels: [],
    });

    try {
      for (let i = 0; i < queue.length; i += 1) {
        if (!isStillCurrentRun()) break;
        const act = queue[i]!;
        onActiveBatchActionChange(act.id);
        setProgress({
          channel,
          total: queue.length,
          completed: i,
          succeeded,
          failed,
          skipped: 0,
          currentTitle: act.title,
          failedLabels: [...failedLabels],
        });

        // Recompute auto references from freshest disk state so Frame B immediately gets newly generated Frame A
        const autoRefs = resolveAutoReferenceItems({
          action: act,
          bible: latestBible,
          storyboard: latestStoryboard,
          maxCount: 6,
        }).map((r) => r.path);

        const matchedShot = isShotScopedAction(act)
          ? resolveShotForCoachAction(act, latestStoryboard)
          : null;
        const slotBlockout =
          act.targetRole === 'shot_keyframe_b'
            ? matchedShot?.blockoutBPath ?? matchedShot?.blockoutAPath
            : act.targetRole === 'shot_keyframe_a'
              ? matchedShot?.blockoutAPath ?? matchedShot?.blockoutBPath
              : undefined;
        // Reserve a dedicated slot for this shot's 3D blockout so maxCount=6 never silently clips it.
        const refPaths = slotBlockout
          ? [...autoRefs.filter((p) => p !== slotBlockout).slice(0, 5), slotBlockout]
          : autoRefs.slice(0, 6);

        try {
          if (channel === 'flow_image') {
            const flowRes = await dispatchFlowImageApi(projectId, {
              episodeId,
              stepNumber: activeStep.stepNumber,
              actionId: act.id,
              targetRole: act.targetRole ?? 'shot_keyframe_a',
              targetEntityId: act.targetEntityId,
              shotId: matchedShot?.id,
              targetFileNameHint: act.targetFileName,
              title: act.title,
              prompt: act.promptOrCode,
              referencePaths: refPaths,
              candidateCount: 4,
              async: false,
            });
            if (!isStillCurrentRun()) break;
            if (flowRes.openedOnly || !(flowRes.savedPaths && flowRes.savedPaths.length > 0)) {
              failed += 1;
              failedLabels.push(act.title);
              openedOnlyPaused = true;
              openedOnlyHint =
                flowRes.message ||
                (isZh
                  ? 'Flow 未自动回传新图（仅打开页面或回图被去重过滤），已暂停队列避免覆盖前镜。'
                  : 'Flow opened without saving new images; batch paused to avoid overwriting target.');
              break;
            }
          } else {
            const res = await executeCoachImageApi(projectId, {
              episodeId,
              stepNumber: activeStep.stepNumber,
              actionId: act.id,
              referencePaths: refPaths,
            });
            if (!isStillCurrentRun()) break;
            onSessionChange(res.session);
          }

          succeeded += 1;

          // Pull fresh Bible / Storyboard / Coach session for next card continuity
          const [nextBible, nextSb, nextCoach] = await Promise.all([
            fetchBible(projectId).catch(() => latestBible),
            fetchStoryboard(projectId, episodeId).catch(() => latestStoryboard),
            fetchCoachSessionApi(projectId, episodeId).catch(() => null),
          ]);
          if (!isStillCurrentRun()) break;
          latestBible = nextBible;
          latestStoryboard = nextSb;
          if (nextCoach) onSessionChange(nextCoach);
        } catch (err) {
          if (!isStillCurrentRun()) break;
          failed += 1;
          failedLabels.push(act.title);
          console.error(`[StageCut Batch] Image action failed (${act.id}):`, err);
        }

        if (!isStillCurrentRun()) break;
        setProgress({
          channel,
          total: queue.length,
          completed: i + 1,
          succeeded,
          failed,
          skipped: 0,
          currentTitle: act.title,
          failedLabels: [...failedLabels],
        });
      }

      if (activeContextRef.current !== runContextKey) {
        return;
      }

      const stopped = cancelRef.current || openedOnlyPaused;
      setLastSummary({
        succeeded,
        failed,
        skipped: 0,
        stopped,
        failedLabels,
      });

      onNotify(
        openedOnlyPaused
          ? openedOnlyHint
          : isZh
            ? cancelRef.current
              ? `已停止批处理队列：完成 ${succeeded} 张，失败 ${failed} 张`
              : failed > 0
                ? `批量出图结束：成功 ${succeeded} 张，失败 ${failed} 张（可单独重试失败卡）`
                : `✓ 批量出图完成：全部 ${succeeded} 张已归档入选片灯箱`
            : cancelRef.current
              ? `Batch stopped: ${succeeded} succeeded, ${failed} failed`
              : failed > 0
                ? `Batch done: ${succeeded} succeeded, ${failed} failed`
                : `✓ Batch finished: ${succeeded} asset(s) archived`,
      );
    } finally {
      if (activeContextRef.current === runContextKey) {
        onActiveBatchActionChange(null);
        setProgress(null);
      }
    }
  };

  const runVideoBatch = async (): Promise<void> => {
    if (progress) return;
    if (!connected) {
      onOpenBridgeModal();
      return;
    }
    const queue = videoBatchPlan.ready;
    if (queue.length === 0) {
      onNotify(
        isZh
          ? '目前没有“已备齐关键帧且尚未出片”的镜头，请先在 Step 8 生成至少一张首帧 A。'
          : 'No shots have keyframes ready yet — complete Step 8 keyframes first.',
      );
      return;
    }

    cancelRef.current = false;
    setLastSummary(null);
    const runContextKey = contextKey;
    const isStillCurrentRun = (): boolean =>
      !cancelRef.current && activeContextRef.current === runContextKey;

    let succeeded = 0;
    let failed = 0;
    let openedOnlyPaused = false;
    let openedOnlyHint = '';
    const skipped = videoBatchPlan.missingFrames.length;
    const failedLabels: string[] = [];

    setProgress({
      channel: 'flow_video',
      total: queue.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      skipped,
      currentTitle: queue[0]!.title,
      failedLabels: [],
    });

    try {
      for (let i = 0; i < queue.length; i += 1) {
        if (!isStillCurrentRun()) break;
        const act = queue[i]!;
        const shot = resolveShotForCoachAction(act, storyboard);
        if (!shot) {
          failed += 1;
          failedLabels.push(act.title);
          continue;
        }

        onActiveBatchActionChange(act.id);
        setProgress({
          channel: 'flow_video',
          total: queue.length,
          completed: i,
          succeeded,
          failed,
          skipped,
          currentTitle: act.title,
          failedLabels: [...failedLabels],
        });

        try {
          const videoRes = await dispatchFlowVideoApi(projectId, {
            episodeId,
            shotId: shot.id,
            prompt: act.promptOrCode,
            async: false,
          });
          if (!isStillCurrentRun()) break;
          if (videoRes.openedOnly || !(videoRes.savedPaths && videoRes.savedPaths.length > 0)) {
            failed += 1;
            failedLabels.push(act.title);
            openedOnlyPaused = true;
            openedOnlyHint =
              videoRes.message ||
              (isZh
                ? 'Flow Veo 未自动回传成片（仅打开页面），已暂停后续实拍队列；请在 Flow 出片后手动吸取。'
                : 'Flow Veo opened without saving a video; batch paused.');
            break;
          }
          succeeded += 1;
          const nextCoach = await fetchCoachSessionApi(projectId, episodeId).catch(() => null);
          if (!isStillCurrentRun()) break;
          if (nextCoach) onSessionChange(nextCoach);
        } catch (err) {
          if (!isStillCurrentRun()) break;
          failed += 1;
          failedLabels.push(act.title);
          console.error(`[StageCut Batch] Veo video dispatch failed (${shot.id}):`, err);
        }

        if (!isStillCurrentRun()) break;
        setProgress({
          channel: 'flow_video',
          total: queue.length,
          completed: i + 1,
          succeeded,
          failed,
          skipped,
          currentTitle: act.title,
          failedLabels: [...failedLabels],
        });
      }

      if (activeContextRef.current !== runContextKey) {
        return;
      }

      const stopped = cancelRef.current || openedOnlyPaused;
      setLastSummary({
        succeeded,
        failed,
        skipped,
        stopped,
        failedLabels,
      });

      onNotify(
        openedOnlyPaused
          ? openedOnlyHint
          : isZh
            ? cancelRef.current
              ? `已停止 Veo 队列：成功 ${succeeded} 镜，失败 ${failed} 镜`
              : `Veo 3.1 批量实拍结束：成功 ${succeeded} 镜${failed > 0 ? `，失败 ${failed} 镜` : ''}${skipped > 0 ? `，跳过缺关键帧 ${skipped} 镜` : ''}`
            : cancelRef.current
              ? `Veo batch stopped: ${succeeded} succeeded, ${failed} failed`
              : `Veo 3.1 batch finished: ${succeeded} succeeded${failed > 0 ? `, ${failed} failed` : ''}`,
      );
    } finally {
      if (activeContextRef.current === runContextKey) {
        onActiveBatchActionChange(null);
        setProgress(null);
      }
    }
  };

  // Render batch toolbar for multi-card image steps (Step 3/4/5/6/8)
  if (imageActions.length >= 2) {
    const doneCount = imageActions.length - pendingImageActions.length;
    return (
      <div className="sc-batch-runner">
        {progress ? (
          <div className="sc-batch-runner__active" role="status" aria-live="polite">
            <div className="sc-batch-runner__active-head">
              <div className="sc-batch-runner__active-title">
                <RefreshCw size={13} strokeWidth={1.85} className="sc-icon-spin" aria-hidden="true" />
                <span className="sc-tabular-nums">
                  {isZh
                    ? `串行出图中 (${progress.completed}/${progress.total}) · ${progress.currentTitle}`
                    : `Running queue (${progress.completed}/${progress.total}) · ${progress.currentTitle}`}
                </span>
              </div>
              <button
                type="button"
                className="sc-btn sc-btn--sm sc-btn--ghost"
                onClick={() => {
                  cancelRef.current = true;
                }}
              >
                <Square size={11} strokeWidth={1.85} aria-hidden="true" />
                <span>{isZh ? '停止队列' : 'Stop Queue'}</span>
              </button>
            </div>
            <div className="sc-batch-runner__bar" aria-hidden="true">
              <div
                className="sc-batch-runner__bar-fill"
                style={{
                  transform: `scaleX(${Math.max(
                    0.04,
                    progress.completed / Math.max(1, progress.total),
                  )})`,
                }}
              />
            </div>
            <div className="sc-batch-runner__meta sc-tabular-nums">
              {isZh
                ? `已完成 ${progress.succeeded} 张 · 失败跳过 ${progress.failed} 张（每拍完成后自动将首帧 A 注入尾帧 B 参考）`
                : `${progress.succeeded} done · ${progress.failed} failed (Frame A auto-chains into Frame B)`}
            </div>
          </div>
        ) : (
          <div className="sc-batch-runner__idle">
            <div className="sc-batch-runner__stats sc-tabular-nums">
              <Layers size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>
                {pendingImageActions.length === 0
                  ? isZh
                    ? `本步全部 ${imageActions.length} 张资产已生成并归档`
                    : `All ${imageActions.length} assets archived`
                  : isZh
                    ? `本步进度 ${doneCount} / ${imageActions.length}，剩余 ${pendingImageActions.length} 张可一键串行连发`
                    : `${doneCount} / ${imageActions.length} done · ${pendingImageActions.length} remaining`}
              </span>
            </div>

            {pendingImageActions.length > 0 ? (
              <div className="sc-batch-runner__actions">
                <button
                  type="button"
                  className="sc-btn sc-btn--primary sc-btn--sm"
                  onClick={() => void runImageBatch('flow_image')}
                >
                  <Play size={12} strokeWidth={2} aria-hidden="true" />
                  <span>
                    {isZh
                      ? `顺序生成剩余 ${pendingImageActions.length} 张 (Flow)`
                      : `Run Remaining ${pendingImageActions.length} in Flow`}
                  </span>
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn--sm sc-btn--ghost"
                  onClick={() => void runImageBatch('gemini_image')}
                >
                  <span>
                    {isZh
                      ? `Gemini 顺序补齐 (${pendingImageActions.length})`
                      : `Run in Gemini (${pendingImageActions.length})`}
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        )}

        {lastSummary && !progress ? (
          <div className="sc-batch-runner__summary" role="status">
            {lastSummary.failed > 0 ? (
              <AlertTriangle size={13} strokeWidth={1.85} aria-hidden="true" />
            ) : (
              <Check size={13} strokeWidth={2} aria-hidden="true" />
            )}
            <span className="sc-tabular-nums">
              {isZh
                ? `${lastSummary.stopped ? '队列已手动停止' : '批处理完成'}：成功 ${lastSummary.succeeded} 张${
                    lastSummary.failed > 0
                      ? `，失败 ${lastSummary.failed} 张（${lastSummary.failedLabels.slice(0, 2).join('、')}${
                          lastSummary.failedLabels.length > 2 ? '…' : ''
                        }，可在下方单独重试）`
                      : ''
                  }`
                : `${lastSummary.stopped ? 'Stopped' : 'Finished'}: ${lastSummary.succeeded} succeeded${
                    lastSummary.failed > 0 ? `, ${lastSummary.failed} failed` : ''
                  }`}
            </span>
          </div>
        ) : null}
      </div>
    );
  }

  // Render batch toolbar for Step 10 Veo 3.1 multi-shot video step
  if (videoActions.length >= 2) {
    return (
      <div className="sc-batch-runner">
        {progress ? (
          <div className="sc-batch-runner__active" role="status" aria-live="polite">
            <div className="sc-batch-runner__active-head">
              <div className="sc-batch-runner__active-title">
                <RefreshCw size={13} strokeWidth={1.85} className="sc-icon-spin" aria-hidden="true" />
                <span className="sc-tabular-nums">
                  {isZh
                    ? `正在顺序派发 Veo 3.1 (${progress.completed}/${progress.total}) · ${progress.currentTitle}`
                    : `Dispatching Veo 3.1 (${progress.completed}/${progress.total}) · ${progress.currentTitle}`}
                </span>
              </div>
              <button
                type="button"
                className="sc-btn sc-btn--sm sc-btn--ghost"
                onClick={() => {
                  cancelRef.current = true;
                }}
              >
                <Square size={11} strokeWidth={1.85} aria-hidden="true" />
                <span>{isZh ? '停止队列' : 'Stop Queue'}</span>
              </button>
            </div>
            <div className="sc-batch-runner__bar" aria-hidden="true">
              <div
                className="sc-batch-runner__bar-fill"
                style={{
                  transform: `scaleX(${Math.max(
                    0.04,
                    progress.completed / Math.max(1, progress.total),
                  )})`,
                }}
              />
            </div>
          </div>
        ) : (
          <div className="sc-batch-runner__idle">
            <div className="sc-batch-runner__stats sc-tabular-nums">
              <Video size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>
                {isZh
                  ? `已出片 ${videoBatchPlan.alreadyDone.length}/${videoActions.length} 镜 · 可立即实拍 ${videoBatchPlan.ready.length} 镜${
                      videoBatchPlan.missingFrames.length > 0
                        ? ` · ${videoBatchPlan.missingFrames.length} 镜待补关键帧`
                        : ''
                    }`
                  : `${videoBatchPlan.alreadyDone.length}/${videoActions.length} filmed · ${videoBatchPlan.ready.length} ready for Veo`}
              </span>
            </div>

            {videoBatchPlan.ready.length > 0 ? (
              <div className="sc-batch-runner__actions">
                <button
                  type="button"
                  className="sc-btn sc-btn--primary sc-btn--sm"
                  onClick={() => void runVideoBatch()}
                >
                  <Play size={12} strokeWidth={2} aria-hidden="true" />
                  <span>
                    {isZh
                      ? `顺序实拍就绪的 ${videoBatchPlan.ready.length} 镜 (Veo 3.1)`
                      : `Shoot ${videoBatchPlan.ready.length} Ready Shots in Veo 3.1`}
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        )}

        {lastSummary && !progress ? (
          <div className="sc-batch-runner__summary" role="status">
            {lastSummary.failed > 0 ? (
              <AlertTriangle size={13} strokeWidth={1.85} aria-hidden="true" />
            ) : (
              <Check size={13} strokeWidth={2} aria-hidden="true" />
            )}
            <span className="sc-tabular-nums">
              {isZh
                ? `${lastSummary.stopped ? '队列已停止' : '实拍批处理结束'}：成功 ${lastSummary.succeeded} 镜${
                    lastSummary.failed > 0 ? `，失败 ${lastSummary.failed} 镜` : ''
                  }${lastSummary.skipped > 0 ? `，自动跳过缺帧 ${lastSummary.skipped} 镜` : ''}`
                : `${lastSummary.stopped ? 'Stopped' : 'Done'}: ${lastSummary.succeeded} filmed${
                    lastSummary.failed > 0 ? `, ${lastSummary.failed} failed` : ''
                  }`}
            </span>
          </div>
        ) : null}
      </div>
    );
  }

  return null;
};
