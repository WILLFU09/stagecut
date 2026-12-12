import {
  BookOpen,
  CloudDownload,
  CloudUpload,
  Cpu,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Film,
  Inbox,
  Plug,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Table2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { Stage180Evaluation } from '../../../shared/continuityMath';
import type {
  ActiveSlotLease,
  ColabGpuOperator,
  ColabQueueFile,
  DriveRemoteProjectSummary,
  DriveSyncMode,
  GeminiBridgeStatus,
  GoogleDriveSyncStatus,
  SeriesBible,
  ShotItem,
  WorkspaceLinksFile,
} from '../../../shared/types';
import { useI18n } from '../../i18n';
import { openExternalUrl } from '../../runtimeEnv';
import { ConfirmDangerButton } from '../ConfirmDangerButton';
import { ModalDialog } from '../ModalDialog';
import { openConnectorTabApi } from '../story/storyApi';
import {
  askNotebookLmApi,
  assignCatchPoolItemApi,
  buildLorePackApi,
  cloneDriveRemoteProjectApi,
  deleteCatchPoolItemApi,
  enqueueColabOperatorApi,
  fetchCatchPoolApi,
  fetchColabQueueApi,
  fetchDriveRemoteProjectsApi,
  fetchWorkspaceLinksApi,
  getScheduleCsvUrl,
  syncWorkspaceActionApi,
  triggerDailiesReviewApi,
  type CatchPoolItem,
} from './v3Api';
import {
  buildActiveSlotLeasePayload,
  formatDailiesReviewBadge,
  formatShotCode,
  getActiveShotMedia,
  pickRecommendedCandidate,
  resolveDailiesReviewTargetFromLease,
  type ActiveSlotLeaseDraft,
} from './v3Helpers';

export interface AiCoDirectorPanelProps {
  projectId: string;
  episodeId: string;
  bible: SeriesBible;
  selectedShot: ShotItem | null;
  selectedShotSafety: Stage180Evaluation | null;
  bridgeStatus: GeminiBridgeStatus | null;
  activeLease: ActiveSlotLease | null;
  pendingLeaseDraft: ActiveSlotLeaseDraft | null;
  catchPoolRevision: number;
  driveSyncStatus: GoogleDriveSyncStatus | null;
  driveSyncBusy: boolean;
  onClearLease: () => Promise<void>;
  onSyncDrive: () => Promise<void> | void;
  onOpenBridgeModal: () => void;
  onOpenStoryStudio: () => void;
  onClonedRemoteProject: (projectId: string) => Promise<void>;
  onRefreshAssets: () => Promise<void>;
  onNotify: (msg: string) => void;
}

const COLAB_OPERATORS: readonly {
  id: ColabGpuOperator;
  labelZh: string;
  labelEn: string;
  hintZh: string;
}[] = [
  { id: 'voice_clone_batch', labelZh: '音色克隆', labelEn: 'Voice Clone', hintZh: 'CosyVoice2 / Fish-Speech 批量配音' },
  { id: 'demucs_stems_batch', labelZh: 'Demucs 分轨', labelEn: 'Demucs Stems', hintZh: '人声与环境声高精度分离' },
  { id: 'video_upscale_interp', labelZh: '4K60 超分补帧', labelEn: '4K60 Upscale', hintZh: 'Real-ESRGAN ×2 + RIFE 60fps' },
  { id: 'color_match_batch', labelZh: '跨镜校色', labelEn: 'Color Match', hintZh: '统一全集色调与曝光' },
];

export const AiCoDirectorPanel: React.FC<AiCoDirectorPanelProps> = ({
  projectId,
  episodeId,
  selectedShot,
  selectedShotSafety,
  bridgeStatus,
  activeLease,
  pendingLeaseDraft,
  catchPoolRevision,
  driveSyncStatus,
  driveSyncBusy,
  onClearLease,
  onSyncDrive,
  onOpenBridgeModal,
  onOpenStoryStudio,
  onClonedRemoteProject,
  onRefreshAssets,
  onNotify,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';

  // Catch pool state
  const [catchPool, setCatchPool] = useState<CatchPoolItem[]>([]);
  const [catchPoolUnavailable, setCatchPoolUnavailable] = useState(false);
  const [catchPoolLoading, setCatchPoolLoading] = useState(false);
  const [assigningItemId, setAssigningItemId] = useState<string | null>(null);

  // AI Dailies Review state
  const [reviewBusy, setReviewBusy] = useState(false);

  // NotebookLM state
  const [nbQuestion, setNbQuestion] = useState('');
  const [nbBusy, setNbBusy] = useState(false);
  const [nbLoreBusy, setNbLoreBusy] = useState(false);
  const [nbLastReply, setNbLastReply] = useState('');

  // Workspace Links & Colab Queue state
  const [workspaceLinks, setWorkspaceLinks] = useState<WorkspaceLinksFile | null>(null);
  const [colabQueue, setColabQueue] = useState<ColabQueueFile | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Remote Drive Projects Clone Modal
  const [cloneModalOpen, setCloneModalOpen] = useState(false);
  const [remoteProjects, setRemoteProjects] = useState<DriveRemoteProjectSummary[]>([]);
  const [remoteSyncMode, setRemoteSyncMode] = useState<DriveSyncMode>('offline');
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [cloningId, setCloningId] = useState<string | null>(null);

  const loadCatchPool = useCallback(async () => {
    setCatchPoolLoading(true);
    try {
      const res = await fetchCatchPoolApi(projectId, isZh);
      setCatchPool(res.items);
      setCatchPoolUnavailable(Boolean(res.unavailable));
    } catch {
      // Quietly keep previous list on transient failures
    } finally {
      setCatchPoolLoading(false);
    }
  }, [projectId, isZh]);

  useEffect(() => {
    void loadCatchPool();
  }, [loadCatchPool, catchPoolRevision]);

  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    void fetchWorkspaceLinksApi(projectId, isZh)
      .then((res) => {
        if (!disposed) setWorkspaceLinks(res.links);
      })
      .catch(() => {
        if (!disposed) setWorkspaceLinks(null);
      });
    void fetchColabQueueApi(projectId, isZh)
      .then((res) => {
        if (!disposed) setColabQueue(res.queue);
      })
      .catch(() => {
        if (!disposed) setColabQueue(null);
      });
    return () => {
      disposed = true;
    };
  }, [projectId, isZh]);

  const effectiveLeaseLabel =
    activeLease?.label ||
    pendingLeaseDraft?.label ||
    (selectedShot
      ? `${formatShotCode(selectedShot.index)} · ${isZh ? '默认槽位' : 'Default slot'}`
      : isZh
        ? '未锁定槽位（新素材将进入捕手池）'
        : 'No slot locked (captures go to pool)');

  const assignTarget: ActiveSlotLeaseDraft | null = useMemo(() => {
    if (activeLease) {
      return {
        projectId: activeLease.projectId,
        episodeId: activeLease.episodeId,
        gate: activeLease.gate,
        targetRole: activeLease.targetRole,
        targetEntityId: activeLease.targetEntityId,
        variantId: activeLease.variantId,
        shotId: activeLease.shotId,
        actionId: activeLease.actionId,
        label: activeLease.label,
      };
    }
    if (pendingLeaseDraft) return pendingLeaseDraft;
    if (selectedShot) {
      return buildActiveSlotLeasePayload(projectId, episodeId, {
        kind: 'shot_keyframe_a',
        shot: selectedShot,
      });
    }
    return null;
  }, [activeLease, pendingLeaseDraft, selectedShot, projectId, episodeId]);

  const flowConnected = Boolean(bridgeStatus?.connected);
  const flowReady = Boolean(bridgeStatus?.flowReady);
  const catchStatusTone = flowConnected && flowReady ? 'live' : flowConnected ? 'warn' : 'idle';
  const catchStatusText =
    catchStatusTone === 'live'
      ? isZh
        ? 'Flow 无感捕手已联机 · 自动入箱'
        : 'Flow Auto-Catch Live'
      : catchStatusTone === 'warn'
        ? isZh
          ? '扩展已联机 · 打开 Flow 网页即捕获'
          : 'Extension connected · open Flow tab'
        : isZh
          ? '本地监听待命 · 连接扩展启用 Flow 捕手'
          : 'Connect browser bridge for Flow Auto-Catch';

  // Summarize AI Dailies Review for the selected shot
  const shotDailiesSummary = useMemo(() => {
    if (!selectedShot) return null;
    const { activeVideo, activeKeyframeA } = getActiveShotMedia(selectedShot);
    const picked =
      (selectedShot.videoCandidates.length > 0
        ? pickRecommendedCandidate(selectedShot.videoCandidates)
        : pickRecommendedCandidate(selectedShot.keyframeACandidates)) ??
      activeVideo ??
      activeKeyframeA;
    const badge = formatDailiesReviewBadge(picked);
    const reviews =
      selectedShot.videoCandidates.length > 0
        ? selectedShot.videoCandidates.map((c) => c.dailiesReview)
        : selectedShot.keyframeACandidates.map((c) => c.dailiesReview);
    const warnCount = reviews.filter(
      (r) => r && (!r.passed || r.warnings.length > 0),
    ).length;
    return {
      picked,
      badge,
      warnCount,
      total: reviews.length,
    };
  }, [selectedShot]);

  const handleRunDailiesReview = async (): Promise<void> => {
    const target = resolveDailiesReviewTargetFromLease(
      activeLease ?? pendingLeaseDraft,
      selectedShot?.id,
    );
    if (!target) {
      onNotify(isZh ? '请先选中一个角色、场景或分镜再启动 AI 审片。' : 'Select a slot or shot first.');
      return;
    }
    setReviewBusy(true);
    try {
      const res = await triggerDailiesReviewApi(
        projectId,
        {
          episodeId,
          targetRole: target.targetRole,
          targetEntityId: target.targetEntityId,
          shotId: target.shotId,
        },
        isZh,
      );
      onNotify(
        res.message ||
          (isZh
            ? res.via === 'antigravity'
              ? '✓ 已派发 Antigravity 多模态审片，评分将自动刷新'
              : `✓ 已完成本地快速审片（评估 ${res.reviewed} 项候选）`
            : `✓ Dailies review done (${res.reviewed} items)`),
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setReviewBusy(false);
    }
  };

  const handleAssignPoolItem = async (item: CatchPoolItem): Promise<void> => {
    if (!assignTarget) {
      onNotify(isZh ? '请先点选左侧角色/场地或中间某个镜头槽位。' : 'Focus a cast or shot slot first.');
      return;
    }
    const effectiveTarget: ActiveSlotLeaseDraft =
      item.kind === 'audio'
        ? {
            projectId,
            episodeId,
            gate: 'gate2_animatic',
            targetRole: 'episode_bgm',
            label: `${episodeId.toUpperCase()} · 配乐 BGM`,
          }
        : item.kind === 'video' && selectedShot && !assignTarget.shotId
          ? {
              projectId,
              episodeId,
              gate: 'gate3_dailies',
              targetRole: 'general',
              shotId: selectedShot.id,
              label: `${formatShotCode(selectedShot.index)} · 视频 Take`,
            }
          : assignTarget;

    setAssigningItemId(item.id);
    try {
      const res = await assignCatchPoolItemApi(item.id, effectiveTarget, isZh);
      onNotify(
        res.message ||
          (isZh
            ? `✓ 已归入 ${effectiveTarget.label ?? '当前槽位'}`
            : `✓ Assigned to ${effectiveTarget.label ?? 'slot'}`),
      );
      await Promise.all([loadCatchPool(), onRefreshAssets()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setAssigningItemId(null);
    }
  };

  const handleDeletePoolItem = async (itemId: string): Promise<void> => {
    try {
      await deleteCatchPoolItemApi(itemId, isZh);
      setCatchPool((prev) => prev.filter((item) => item.id !== itemId));
      onNotify(isZh ? '✓ 已移除该捕手池素材' : '✓ Removed from catch pool');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBuildLorePack = async (): Promise<void> => {
    if (nbLoreBusy) return;
    setNbLoreBusy(true);
    try {
      const res = await buildLorePackApi(projectId, isZh);
      setNbLastReply(
        isZh
          ? `考据包已编译：${res.relativePath}`
          : `Lore pack built: ${res.relativePath}`,
      );
      onNotify(isZh ? `✓ 已编译考据包：${res.relativePath}` : `✓ Lore pack built`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setNbLoreBusy(false);
    }
  };

  const handleAskNotebookLm = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const q = nbQuestion.trim();
    if (!q || nbBusy) return;
    setNbBusy(true);
    try {
      const res = await askNotebookLmApi(projectId, q, isZh);
      setNbLastReply(res.message);
      setNbQuestion('');
      onNotify(res.message);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setNbBusy(false);
    }
  };

  const handleWorkspaceAction = async (
    action: 'gdocs-pull' | 'gdocs-push' | 'gsheets-sync',
  ): Promise<void> => {
    if (busyAction) return;
    setBusyAction(action);
    try {
      const res = await syncWorkspaceActionApi(projectId, action, { episodeId }, isZh);
      onNotify(res.message);
      const linksRes = await fetchWorkspaceLinksApi(projectId, isZh).catch(() => null);
      if (linksRes) setWorkspaceLinks(linksRes.links);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleQueueColab = async (operator: ColabGpuOperator): Promise<void> => {
    if (busyAction) return;
    setBusyAction(`colab:${operator}`);
    try {
      const res = await enqueueColabOperatorApi(
        projectId,
        {
          operator,
          episodeId,
          shotIds: selectedShot ? [selectedShot.id] : undefined,
        },
        isZh,
      );
      setColabQueue(res.queue);
      onNotify(
        isZh
          ? `✓ 已加入 Colab GPU 队列（当前共 ${res.queue.tasks.length} 项任务）`
          : `✓ Queued Colab GPU job (${res.queue.tasks.length} total)`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenRemoteDriveModal = async (): Promise<void> => {
    setCloneModalOpen(true);
    setRemoteLoading(true);
    try {
      const res = await fetchDriveRemoteProjectsApi(isZh);
      setRemoteProjects(res.projects);
      setRemoteSyncMode(res.syncMode);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
      setRemoteProjects([]);
    } finally {
      setRemoteLoading(false);
    }
  };

  const handleCloneRemote = async (remoteId: string): Promise<void> => {
    setCloningId(remoteId);
    try {
      const res = await cloneDriveRemoteProjectApi(remoteId, isZh);
      setCloneModalOpen(false);
      await onClonedRemoteProject(res.projectId);
      onNotify(isZh ? `✓ 已从 G 盘克隆并打开剧集` : `✓ Cloned project from Drive`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setCloningId(null);
    }
  };

  const handleOpenFlow = async (): Promise<void> => {
    try {
      const res = await openConnectorTabApi('flow');
      if (!res.openedViaBridge) {
        openExternalUrl(res.tabUrl || 'https://labs.google/fx/tools/flow');
      }
    } catch {
      openExternalUrl('https://labs.google/fx/tools/flow');
    }
  };

  const pendingColabCount =
    colabQueue?.tasks.filter((t) => t.status === 'pending' || t.status === 'running').length ?? 0;

  return (
    <aside
      className="sc-v3-rail sc-v3-rail--right"
      aria-label={isZh ? 'AI 副导演与 Flow 捕手' : 'AI Co-Director & Flow Catcher'}
    >
      <div className="sc-v3-rail__head">
        <strong className="sc-v3-rail__title">
          {isZh ? 'AI 副导演 & Flow 捕手' : 'AI Co-Director & Flow'}
        </strong>
        <button
          type="button"
          className="sc-v3-mini-link"
          onClick={onOpenBridgeModal}
          title={isZh ? '检查浏览器桥接扩展状态' : 'Inspect browser bridge'}
        >
          <Plug size={12} strokeWidth={1.8} aria-hidden="true" />
          <span>{isZh ? '联机设置' : 'Bridge'}</span>
        </button>
      </div>

      <div className="sc-v3-rail__scroll">
        {/* 1. Live Auto-Catch Status + Active Slot Lease */}
        <section className="sc-v3-panel-card sc-v3-catch-card">
          <div className={`sc-v3-live-pill is-${catchStatusTone}`}>
            <span className="sc-v3-live-pill__dot" aria-hidden="true" />
            <span>{catchStatusText}</span>
          </div>

          <div className="sc-v3-lease-row">
            <div className="sc-v3-lease-row__label">
              <Radio size={12} strokeWidth={1.9} aria-hidden="true" />
              <span>{isZh ? '当前接片槽：' : 'Active slot: '}</span>
              <strong title={effectiveLeaseLabel}>{effectiveLeaseLabel}</strong>
            </div>
            {activeLease ? (
              <button
                type="button"
                className="sc-v3-icon-xs"
                onClick={() => void onClearLease()}
                title={isZh ? '释放接片槽（后续捕获暂存到捕手池）' : 'Clear active slot lease'}
                aria-label={isZh ? '释放接片槽' : 'Clear lease'}
              >
                <X size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="sc-v3-inline-actions">
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() => void handleOpenFlow()}
            >
              <ExternalLink size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '打开 Flow' : 'Open Flow'}</span>
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              onClick={onOpenStoryStudio}
            >
              <Sparkles size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '剧情共创台' : 'Coach Desk'}</span>
            </button>
          </div>
        </section>

        {/* 2. AI Script Supervisor / Dailies Review */}
        <section className="sc-v3-panel-card sc-v3-supervisor-card">
          <div className="sc-v3-card-head">
            <span className="sc-v3-card-title">
              <Sparkles size={13} strokeWidth={1.9} aria-hidden="true" />
              <span>{isZh ? 'AI 审片场记' : 'AI Script Supervisor'}</span>
            </span>
            <button
              type="button"
              className="sc-btn sc-btn--primary sc-btn--sm"
              disabled={reviewBusy}
              onClick={() => void handleRunDailiesReview()}
            >
              {reviewBusy ? (
                <RefreshCw size={12} className="sc-icon-spin" aria-hidden="true" />
              ) : (
                <Sparkles size={12} strokeWidth={1.9} aria-hidden="true" />
              )}
              <span>{isZh ? 'AI 审片' : 'Review'}</span>
            </button>
          </div>

          {selectedShot ? (
            <div className="sc-v3-supervisor-body">
              <div className="sc-v3-kv">
                <span>{isZh ? '当前镜头' : 'Focused shot'}</span>
                <strong className="sc-tabular">
                  {formatShotCode(selectedShot.index)} · {selectedShot.focalLengthMm}mm
                </strong>
              </div>
              {selectedShotSafety ? (
                <div className="sc-v3-kv">
                  <span>{isZh ? '180° 轴线评估' : '180° Safety'}</span>
                  <strong
                    className={
                      !selectedShotSafety.safe
                        ? 'sc-v3-txt-danger'
                        : selectedShotSafety.focalJumpWarning
                          ? 'sc-v3-txt-warn'
                          : 'sc-v3-txt-ok'
                    }
                    title={isZh ? selectedShotSafety.summaryZh : selectedShotSafety.summaryEn}
                  >
                    <ShieldCheck size={12} strokeWidth={2} aria-hidden="true" />{' '}
                    {!selectedShotSafety.safe
                      ? isZh
                        ? '越轴风险'
                        : 'Axis flip'
                      : selectedShotSafety.focalJumpWarning
                        ? isZh
                          ? '焦段跳切'
                          : 'Jump cut'
                        : isZh
                          ? '安全合规'
                          : 'Safe'}
                  </strong>
                </div>
              ) : null}
              {shotDailiesSummary?.badge ? (
                <div className="sc-v3-verdict-note">
                  <span
                    className={`sc-v3-cand-tile__badge sc-v3-cand-tile__badge--${shotDailiesSummary.badge.tone}`}
                  >
                    {isZh ? shotDailiesSummary.badge.textZh : shotDailiesSummary.badge.textEn}
                  </span>
                  {shotDailiesSummary.badge.detail ? (
                    <p>{shotDailiesSummary.badge.detail}</p>
                  ) : null}
                </div>
              ) : (
                <p className="sc-v3-muted-note">
                  {isZh
                    ? '点击「AI 审片」对比演员骨相与 3D 构图，自动标出首选 Take 与穿帮提示。'
                    : 'Run AI Review to score bone match & spot continuity warnings.'}
                </p>
              )}
            </div>
          ) : (
            <p className="sc-v3-muted-note">
              {isZh
                ? '选中角色定妆照或分镜镜头即可发起多模态审片。'
                : 'Select a character or shot to run dailies review.'}
            </p>
          )}
        </section>

        {/* 3. Unassigned Flow Catch Pool */}
        <section className="sc-v3-panel-card">
          <div className="sc-v3-card-head">
            <span className="sc-v3-card-title">
              <Inbox size={13} strokeWidth={1.9} aria-hidden="true" />
              <span>{isZh ? 'Flow 捕手池' : 'Catch Pool'}</span>
              <span className="sc-v3-count sc-tabular">{catchPool.length}</span>
            </span>
            <button
              type="button"
              className="sc-v3-icon-xs"
              disabled={catchPoolLoading}
              onClick={() => void loadCatchPool()}
              title={isZh ? '刷新捕手池' : 'Refresh catch pool'}
              aria-label={isZh ? '刷新捕手池' : 'Refresh catch pool'}
            >
              <RefreshCw
                size={12}
                strokeWidth={1.9}
                className={catchPoolLoading ? 'sc-icon-spin' : undefined}
                aria-hidden="true"
              />
            </button>
          </div>

          {catchPoolUnavailable ? (
            <p className="sc-v3-muted-note">
              {isZh
                ? '捕手池接口尚未上线，待 Flow 桥接服务就绪后将自动接收未归属素材。'
                : 'Catch pool endpoint not ready yet.'}
            </p>
          ) : catchPool.length === 0 ? (
            <p className="sc-v3-muted-note">
              {isZh
                ? '暂无待认领素材。未锁定槽位时，在 Flow 手动生成的图片/视频会先安全暂存在这里。'
                : 'No unassigned captures. Renders made without a locked slot appear here.'}
            </p>
          ) : (
            <div className="sc-v3-pool-list">
              {catchPool.map((item) => (
                <div key={item.id} className="sc-v3-pool-item">
                  <div className="sc-v3-pool-item__thumb">
                    {item.kind === 'video' ? (
                      <Film size={15} strokeWidth={1.7} aria-hidden="true" />
                    ) : item.kind === 'audio' ? (
                      <Radio size={15} strokeWidth={1.7} aria-hidden="true" />
                    ) : item.previewUrl ? (
                      <img src={item.previewUrl} alt={item.fileName} loading="lazy" />
                    ) : (
                      <Inbox size={14} aria-hidden="true" />
                    )}
                  </div>
                  <div className="sc-v3-pool-item__meta">
                    <strong title={item.fileName}>{item.fileName}</strong>
                    <span>{item.source}</span>
                  </div>
                  <div className="sc-v3-pool-item__ops">
                    <button
                      type="button"
                      className="sc-btn sc-btn--primary sc-btn--sm"
                      disabled={assigningItemId === item.id || !assignTarget}
                      onClick={() => void handleAssignPoolItem(item)}
                      title={
                        assignTarget?.label
                          ? `${isZh ? '归入：' : 'Assign to: '}${assignTarget.label}`
                          : isZh
                            ? '先选定目标槽位'
                            : 'Select a slot first'
                      }
                    >
                      {isZh ? '归入' : 'Assign'}
                    </button>
                    <ConfirmDangerButton
                      size="sm"
                      title={isZh ? '移除此条素材' : 'Discard item'}
                      confirmLabel={isZh ? '移除?' : 'Drop?'}
                      onConfirm={() => handleDeletePoolItem(item.id)}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 4. NotebookLM Canon Q&A */}
        <section className="sc-v3-panel-card">
          <div className="sc-v3-card-head">
            <span className="sc-v3-card-title">
              <BookOpen size={13} strokeWidth={1.9} aria-hidden="true" />
              <span>{isZh ? 'NotebookLM 考据' : 'NotebookLM Lore'}</span>
            </span>
            <button
              type="button"
              className="sc-v3-mini-link"
              disabled={nbLoreBusy}
              onClick={() => void handleBuildLorePack()}
              title={isZh ? '编译剧本+角色+场地连戏考据包 .md' : 'Build lore pack markdown'}
            >
              {nbLoreBusy ? (isZh ? '编译中…' : 'Building…') : isZh ? '编译考据包' : 'Build Pack'}
            </button>
          </div>

          <form className="sc-v3-nb-form" onSubmit={(e) => void handleAskNotebookLm(e)}>
            <input
              type="text"
              className="sc-input"
              value={nbQuestion}
              onChange={(e) => setNbQuestion(e.target.value)}
              placeholder={
                isZh
                  ? '核查原著细节或连戏道具（如：阿杰左手伤疤在哪集出现）…'
                  : 'Ask canon or continuity question…'
              }
            />
            <button
              type="submit"
              className="sc-btn sc-btn--primary sc-btn--sm"
              disabled={nbBusy || !nbQuestion.trim()}
              aria-label={isZh ? '发送考据提问' : 'Ask NotebookLM'}
            >
              {nbBusy ? (
                <RefreshCw size={13} className="sc-icon-spin" aria-hidden="true" />
              ) : (
                <Send size={13} strokeWidth={1.9} aria-hidden="true" />
              )}
            </button>
          </form>
          {nbLastReply ? <p className="sc-v3-muted-note">{nbLastReply}</p> : null}
        </section>

        {/* 5. Google Workspace & Free Colab GPU Quick Actions */}
        <section className="sc-v3-panel-card">
          <div className="sc-v3-card-head">
            <span className="sc-v3-card-title">
              <CloudUpload size={13} strokeWidth={1.9} aria-hidden="true" />
              <span>{isZh ? '云端协同 & Colab GPU' : 'Cloud & Colab GPU'}</span>
            </span>
            {pendingColabCount > 0 ? (
              <span className="sc-v3-pill sc-v3-pill--muted sc-tabular">
                Colab {pendingColabCount}
              </span>
            ) : null}
          </div>

          <div className="sc-v3-cloud-grid">
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={driveSyncBusy}
              onClick={() => void onSyncDrive()}
              title={driveSyncStatus?.projectTargetDir || (isZh ? '全目录双向同步至 G 盘' : 'Sync with Drive')}
            >
              {driveSyncBusy ? (
                <RefreshCw size={12} className="sc-icon-spin" aria-hidden="true" />
              ) : (
                <CloudUpload size={12} strokeWidth={1.8} aria-hidden="true" />
              )}
              <span>{isZh ? '同步 G 盘' : 'Sync Drive'}</span>
            </button>

            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() => void handleOpenRemoteDriveModal()}
            >
              <CloudDownload size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '克隆云端剧集' : 'Clone Drive'}</span>
            </button>

            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={busyAction !== null}
              onClick={() => void handleWorkspaceAction('gdocs-pull')}
            >
              <FileText size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '拉取 Docs' : 'Pull Docs'}</span>
            </button>

            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={busyAction !== null}
              onClick={() => void handleWorkspaceAction('gdocs-push')}
            >
              <FileText size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '同步 Docs' : 'Push Docs'}</span>
            </button>

            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={busyAction !== null}
              onClick={() => void handleWorkspaceAction('gsheets-sync')}
            >
              <Table2 size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '同步 Sheets' : 'Sync Sheets'}</span>
            </button>

            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() => {
                window.location.assign(getScheduleCsvUrl(projectId, episodeId));
              }}
            >
              <FileSpreadsheet size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? '离线 CSV' : 'Export CSV'}</span>
            </button>
          </div>

          {(workspaceLinks?.scriptDocUrl || workspaceLinks?.scheduleSheetUrl) ? (
            <div className="sc-v3-links-row">
              {workspaceLinks.scriptDocUrl ? (
                <button
                  type="button"
                  className="sc-v3-mini-link"
                  onClick={() => openExternalUrl(workspaceLinks.scriptDocUrl!)}
                >
                  <ExternalLink size={11} aria-hidden="true" />
                  <span>{isZh ? '打开剧本 Doc' : 'Open Script Doc'}</span>
                </button>
              ) : null}
              {workspaceLinks.scheduleSheetUrl ? (
                <button
                  type="button"
                  className="sc-v3-mini-link"
                  onClick={() => openExternalUrl(workspaceLinks.scheduleSheetUrl!)}
                >
                  <ExternalLink size={11} aria-hidden="true" />
                  <span>{isZh ? '打开统筹表' : 'Open Sheet'}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          <details className="sc-v3-colab-fold">
            <summary>
              <Cpu size={12} strokeWidth={1.8} aria-hidden="true" />
              <span>{isZh ? 'Colab 免费 GPU 算子（4 项）' : 'Colab Free GPU Operators'}</span>
            </summary>
            <div className="sc-v3-cloud-grid" style={{ marginTop: 8 }}>
              {COLAB_OPERATORS.map((op) => (
                <button
                  key={op.id}
                  type="button"
                  className="sc-btn sc-btn--sm"
                  disabled={busyAction !== null}
                  title={op.hintZh}
                  onClick={() => void handleQueueColab(op.id)}
                >
                  <span>{isZh ? op.labelZh : op.labelEn}</span>
                </button>
              ))}
            </div>
          </details>
        </section>
      </div>

      {/* Native <dialog> Modal for Cross-PC Remote Drive Project Discovery & Clone */}
      <ModalDialog
        open={cloneModalOpen}
        title={isZh ? 'Google Drive 云端剧集发现与克隆' : 'Google Drive Remote Projects'}
        onClose={() => setCloneModalOpen(false)}
        closeLabel={isZh ? '关闭' : 'Close'}
      >
        <div className="sc-v3-remote-modal">
          <p className="sc-v3-muted-note">
            {isZh
              ? `当前传输通道：${
                  remoteSyncMode === 'drivefs'
                    ? '本机 Google Drive 挂载盘 (DriveFS)'
                    : remoteSyncMode === 'gdrive_cli'
                      ? 'Antigravity OAuth (gdrive CLI)'
                      : '离线模式'
                }`
              : `Transport: ${remoteSyncMode}`}
          </p>
          {remoteLoading ? (
            <div className="sc-v3-muted-note">{isZh ? '正在扫描云端剧集目录…' : 'Scanning Drive…'}</div>
          ) : remoteProjects.length === 0 ? (
            <div className="sc-v3-muted-note">
              {isZh
                ? '未发现可克隆的云端剧集。请先在另一台电脑点击「同步 G 盘」，或检查 Google Drive 客户端是否已挂载。'
                : 'No remote Drive projects found.'}
            </div>
          ) : (
            <div className="sc-v3-remote-list">
              {remoteProjects.map((proj) => (
                <div key={proj.id} className="sc-v3-remote-row">
                  <div>
                    <strong>{proj.title}</strong>
                    <small>{proj.updatedAt}</small>
                  </div>
                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-btn--sm"
                    disabled={cloningId !== null}
                    onClick={() => void handleCloneRemote(proj.id)}
                  >
                    {cloningId === proj.id
                      ? isZh
                        ? '克隆中…'
                        : 'Cloning…'
                      : isZh
                        ? '克隆到本机'
                        : 'Clone'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </ModalDialog>
    </aside>
  );
};
