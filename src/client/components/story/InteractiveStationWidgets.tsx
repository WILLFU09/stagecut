import {
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Music,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Star,
  Trash2,
  Volume2,
  VolumeX,
  Wand2,
  Zap,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import {
  resolveCharacterTarget,
  resolveLocationTarget,
  resolvePropTarget,
  resolveShotTarget,
} from '../../../shared/entityMatcher';
import type {
  BgmMuteWindow,
  CoachStepActionCard,
  CoachTargetRole,
  ExternalConnectorId,
  GeminiBridgeStatus,
  GeminiCoachSession,
  MediaCandidate,
  SeriesBible,
  StageLayout,
  StoryBlueprint,
  Storyboard,
} from '../../../shared/types';
import { toMediaUrl } from '../../api';
import { useImageZoom, type ZoomGalleryItem } from '../ImageZoomLightbox';
import {
  advanceStoryPhaseApi,
  deleteAssetCandidateApi,
  dispatchInstructionToAgentHost,
  dispatchFlowMusicApi,
  getAgentHostName,
  hasAgentChatHost,
  openConnectorTabApi,
  pullConnectorPageApi,
  refreshCoachStepsApi,
  saveStoryBlueprintApi,
  selectAssetCandidateApi,
  updateEpisodeBgmSettingsApi,
} from './storyApi';

// ============================================================================
// 1. Four-Connector Live Status Dock (flow.google.com / flowmusic.app / gemini / colab)
// ============================================================================

export interface ConnectorStatusDockProps {
  projectId: string;
  episodeId: string;
  stepNumber: number;
  bridgeStatus: GeminiBridgeStatus | null;
  isZh: boolean;
  onOpenBridgeModal: () => void;
  onPullCompleted: () => Promise<void> | void;
  onNotify: (msg: string) => void;
}

const CONNECTOR_DEFAULT_ITEMS: ReadonlyArray<{
  id: ExternalConnectorId;
  shortZh: string;
  shortEn: string;
  url: string;
}> = [
  {
    id: 'flow',
    shortZh: 'Flow 生图/视频',
    shortEn: 'Flow Studio',
    url: 'https://flow.google.com/',
  },
  {
    id: 'flow_music',
    shortZh: 'Flow Music 配乐',
    shortEn: 'Flow Music',
    url: 'https://www.flowmusic.app/?utm_source=flow',
  },
  {
    id: 'gemini',
    shortZh: 'Gemini 副驾驶',
    shortEn: 'Gemini Web',
    url: 'https://gemini.google.com/app',
  },
  {
    id: 'colab',
    shortZh: 'Colab 精修',
    shortEn: 'Colab GPU',
    url: 'https://colab.research.google.com/',
  },
];

export const ConnectorStatusDock: React.FC<ConnectorStatusDockProps> = ({
  projectId,
  episodeId,
  stepNumber,
  bridgeStatus,
  isZh,
  onOpenBridgeModal,
  onPullCompleted,
  onNotify,
}) => {
  const [pullingId, setPullingId] = useState<ExternalConnectorId | null>(null);
  const connected = Boolean(bridgeStatus?.connected);
  const embeddedHostName = getAgentHostName();

  const runningJobs = useMemo(
    () =>
      (bridgeStatus?.activeJobs ?? []).filter(
        (j) =>
          j.projectId === projectId &&
          (j.status === 'queued' || j.status === 'running' || j.status === 'thinking'),
      ),
    [bridgeStatus?.activeJobs, projectId],
  );

  const handleOpenConnector = async (id: ExternalConnectorId, fallbackUrl: string): Promise<void> => {
    try {
      const res = await openConnectorTabApi(id);
      if (!res.openedViaBridge) {
        window.open(res.tabUrl || fallbackUrl, '_blank', 'noopener,noreferrer');
      }
      onNotify(
        isZh
          ? `已在浏览器唤醒 ${res.tabUrl || fallbackUrl}`
          : `Opened ${res.tabUrl || fallbackUrl}`,
      );
    } catch {
      window.open(fallbackUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleQuickPull = async (id: ExternalConnectorId): Promise<void> => {
    if (!connected) {
      onOpenBridgeModal();
      return;
    }
    setPullingId(id);
    try {
      const defaultRole: CoachTargetRole =
        stepNumber === 3
          ? 'character_master'
          : stepNumber === 4
            ? 'character_grid'
            : stepNumber === 5
              ? 'location_master'
              : stepNumber === 6
                ? 'prop_master'
                : 'shot_keyframe_a';
      const res = await pullConnectorPageApi(projectId, {
        episodeId,
        connector: id,
        targetRole: defaultRole,
        stepNumber,
      });
      onNotify(res.message);
      await onPullCompleted();
    } catch (err) {
      onNotify(
        isZh
          ? `吸取失败：${err instanceof Error ? err.message : String(err)}`
          : `Pull failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setPullingId(null);
    }
  };

  return (
    <div
      className="sc-connector-dock"
      role="region"
      aria-label={isZh ? '四路外部创作工具连接状态坞' : 'External Creative Connectors'}
    >
      <div className="sc-connector-dock__pills">
        {embeddedHostName ? (
          <span className="sc-connector-pill sc-connector-pill--ready">
            <span className="sc-connector-dot sc-connector-dot--ready" aria-hidden="true" />
            <span>
              {isZh
                ? `${embeddedHostName} 原生工作台直连`
                : `${embeddedHostName} Host Live`}
            </span>
          </span>
        ) : null}

        {CONNECTOR_DEFAULT_ITEMS.map((item) => {
          const info = bridgeStatus?.connectors?.[item.id];
          const isBusy = Boolean(info?.busy) || pullingId === item.id;
          const isReady = connected && Boolean(info?.ready || info?.tabOpen);

          return (
            <div
              key={item.id}
              className={`sc-connector-pill${
                isBusy
                  ? ' sc-connector-pill--busy'
                  : isReady
                    ? ' sc-connector-pill--ready'
                    : ''
              }`}
            >
              <button
                type="button"
                className="sc-connector-pill__open"
                title={info?.statusText || item.url}
                onClick={() => void handleOpenConnector(item.id, item.url)}
              >
                <span
                  className={`sc-connector-dot${
                    isBusy
                      ? ' sc-connector-dot--busy'
                      : isReady
                        ? ' sc-connector-dot--ready'
                        : ''
                  }`}
                  aria-hidden="true"
                />
                <span>{isZh ? item.shortZh : item.shortEn}</span>
                <ExternalLink size={11} strokeWidth={1.75} aria-hidden="true" />
              </button>

              {connected ? (
                <button
                  type="button"
                  className="sc-connector-pill__pull"
                  disabled={pullingId !== null}
                  title={
                    isZh
                      ? `一键从已打开的 ${item.shortZh} 页面吸取最新图片/视频/配乐/回复`
                      : `Pull latest output from ${item.shortEn}`
                  }
                  onClick={() => void handleQuickPull(item.id)}
                >
                  {pullingId === item.id ? (
                    <RefreshCw size={11} strokeWidth={1.75} className="sc-icon-spin" />
                  ) : (
                    <Download size={11} strokeWidth={1.75} />
                  )}
                  <span>{isZh ? '吸取' : 'Pull'}</span>
                </button>
              ) : null}
            </div>
          );
        })}

        {!connected ? (
          <button
            type="button"
            className="sc-btn sc-btn--sm sc-btn--ghost"
            onClick={onOpenBridgeModal}
          >
            <Zap size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '启用浏览器四端外联扩展' : 'Connect Browser Extension'}</span>
          </button>
        ) : null}
      </div>

      {runningJobs.length > 0 ? (
        <div className="sc-connector-dock__jobs" role="status" aria-live="polite">
          <RefreshCw size={12} strokeWidth={1.75} className="sc-icon-spin" aria-hidden="true" />
          <span>
            {runningJobs[0]!.title}：{runningJobs[0]!.progressText || '后台执行中（不阻塞当前操作）…'}
            {runningJobs.length > 1 ? ` (+${runningJobs.length - 1})` : ''}
          </span>
        </div>
      ) : null}
    </div>
  );
};

// ============================================================================
// 2. Unified Candidate Lightbox Strip ("给我生图然后我选")
// ============================================================================

export interface CandidatePickerStripProps {
  projectId: string;
  episodeId: string;
  stepNumber: number;
  action: CoachStepActionCard;
  bible: SeriesBible;
  storyboard: Storyboard | null;
  isZh: boolean;
  onSelected: (nextSession: GeminiCoachSession | null) => void;
  onNotify: (msg: string) => void;
}

export const CandidatePickerStrip: React.FC<CandidatePickerStripProps> = ({
  projectId,
  episodeId,
  stepNumber,
  action,
  bible,
  storyboard,
  isZh,
  onSelected,
  onNotify,
}) => {
  const { openImageZoom } = useImageZoom();
  const [selectingPath, setSelectingPath] = useState<string | null>(null);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const role = action.targetRole ?? 'general';

  const { items, activePath } = useMemo(() => {
    const map = new Map<string, { id?: string; path: string; source: string }>();
    const isRealRaster = (p: string | undefined): p is string =>
      Boolean(p && !p.toLowerCase().endsWith('.svg'));
    const pushItem = (c: MediaCandidate): void => {
      if (isRealRaster(c.path) && !map.has(c.path)) {
        map.set(c.path, { id: c.id, path: c.path, source: c.source });
      }
    };

    let currentActive = isRealRaster(action.resultRelativePath) ? action.resultRelativePath : '';

    if (role === 'character_master') {
      const ch = resolveCharacterTarget(bible.characters, {
        targetEntityId: action.targetEntityId,
        actionId: action.id,
        targetFileName: action.targetFileName,
        title: action.title,
        allowFallbackWhenUnspecified: !action.targetEntityId,
      });
      if (ch) {
        if (isRealRaster(ch.masterImage)) {
          currentActive = ch.masterImage;
          map.set(ch.masterImage, { path: ch.masterImage, source: 'active' });
        }
        (ch.masterCandidates ?? []).forEach(pushItem);
      }
    } else if (role === 'character_grid') {
      const ch = resolveCharacterTarget(bible.characters, {
        targetEntityId: action.targetEntityId,
        actionId: action.id,
        targetFileName: action.targetFileName,
        title: action.title,
        allowFallbackWhenUnspecified: !action.targetEntityId,
      });
      const v = ch?.variants[0];
      if (v) {
        if (isRealRaster(v.gridImage2x2)) {
          currentActive = v.gridImage2x2;
          map.set(v.gridImage2x2, { path: v.gridImage2x2, source: 'active' });
        }
        (v.gridCandidates ?? []).forEach(pushItem);
      }
    } else if (role === 'location_master') {
      const loc = resolveLocationTarget(bible.locations, {
        targetEntityId: action.targetEntityId,
        actionId: action.id,
        targetFileName: action.targetFileName,
        title: action.title,
        allowFallbackWhenUnspecified: !action.targetEntityId,
      });
      if (loc) {
        if (isRealRaster(loc.conceptImage)) {
          currentActive = loc.conceptImage;
          map.set(loc.conceptImage, { path: loc.conceptImage, source: 'active' });
        }
        (loc.conceptCandidates ?? []).forEach(pushItem);
      }
    } else if (role === 'prop_master') {
      const prop = resolvePropTarget(bible.props, {
        targetEntityId: action.targetEntityId,
        actionId: action.id,
        targetFileName: action.targetFileName,
        title: action.title,
        allowFallbackWhenUnspecified: !action.targetEntityId,
      });
      if (prop) {
        if (isRealRaster(prop.referenceImage)) {
          currentActive = prop.referenceImage;
          map.set(prop.referenceImage, { path: prop.referenceImage, source: 'active' });
        }
        (prop.refCandidates ?? []).forEach(pushItem);
      }
    } else if ((role === 'shot_keyframe_a' || role === 'shot_keyframe_b') && storyboard) {
      const shot = resolveShotTarget(storyboard.shots, {
        targetEntityId: action.targetEntityId,
        actionId: action.id,
        targetFileName: action.targetFileName,
        title: action.title,
        allowFallbackWhenUnspecified: !action.targetEntityId,
      });
      if (shot) {
        const list =
          role === 'shot_keyframe_a' ? shot.keyframeACandidates : shot.keyframeBCandidates;
        const activeId =
          role === 'shot_keyframe_a' ? shot.activeKeyframeAId : shot.activeKeyframeBId;
        const activeCand = list.find((c) => c.id === activeId) ?? list[0];
        if (isRealRaster(activeCand?.path)) {
          currentActive = activeCand.path;
        }
        list.forEach(pushItem);
      }
    }

    for (const p of action.candidatePaths ?? []) {
      if (isRealRaster(p) && !map.has(p)) {
        map.set(p, { path: p, source: 'flow' });
      }
    }
    if (isRealRaster(action.resultRelativePath) && !map.has(action.resultRelativePath)) {
      map.set(action.resultRelativePath, { path: action.resultRelativePath, source: 'agent' });
    }

    return {
      items: Array.from(map.values()),
      activePath: currentActive,
    };
  }, [action, bible, role, storyboard]);

  const activePathRef = React.useRef<string>(activePath);
  activePathRef.current = activePath;
  const selectingPathRef = React.useRef<string | null>(selectingPath);
  selectingPathRef.current = selectingPath;

  if (items.length === 0) {
    return null;
  }

  const handlePick = async (item: { id?: string; path: string }): Promise<boolean> => {
    if (item.path === activePathRef.current) return true;
    if (selectingPathRef.current !== null) return false;
    selectingPathRef.current = item.path;
    setSelectingPath(item.path);
    try {
      const res = await selectAssetCandidateApi(projectId, {
        episodeId,
        role,
        targetEntityId: action.targetEntityId,
        shotId:
          role === 'shot_keyframe_a' || role === 'shot_keyframe_b'
            ? action.targetEntityId
            : undefined,
        stepNumber,
        actionId: action.id,
        candidateId: item.id,
        candidatePath: item.path,
      });
      activePathRef.current = item.path;
      onSelected(res.coachSession);
      onNotify(isZh ? '★ 已切换为当前定稿资产，下游镜头已自动同步' : '★ Selected active take');
      return true;
    } catch (err) {
      onNotify(
        isZh
          ? `选片切换失败：${err instanceof Error ? err.message : String(err)}`
          : `Selection failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    } finally {
      selectingPathRef.current = null;
      setSelectingPath(null);
    }
  };

  const handleDeleteCandidate = async (
    item: { id?: string; path: string },
    isCurrentlyActive: boolean,
  ): Promise<void> => {
    if (deletingPath !== null) return;
    if (isCurrentlyActive && items.length > 1 && confirmDeletePath !== item.path) {
      setConfirmDeletePath(item.path);
      return;
    }
    setConfirmDeletePath(null);
    setDeletingPath(item.path);
    try {
      const res = await deleteAssetCandidateApi(projectId, {
        episodeId,
        role,
        targetEntityId: action.targetEntityId,
        shotId:
          role === 'shot_keyframe_a' || role === 'shot_keyframe_b'
            ? action.targetEntityId
            : undefined,
        stepNumber,
        actionId: action.id,
        candidateId: item.id,
        candidatePath: item.path,
      });
      onSelected(res.coachSession);
      onNotify(isZh ? '已删除该候选图' : 'Candidate deleted');
    } catch (err) {
      onNotify(
        isZh
          ? `删除失败：${err instanceof Error ? err.message : String(err)}`
          : `Delete failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setDeletingPath(null);
    }
  };

  const buildZoomGallery = (): ZoomGalleryItem[] =>
    items.map((item, idx) => ({
      url: toMediaUrl(projectId, item.path),
      title: `${action.title} · #${idx + 1}`,
      subtitle: item.source.toUpperCase(),
      downloadName: item.path.split('/').pop(),
      isActiveTake: item.path === activePath,
      onSelectAsActive: () => handlePick(item),
    }));

  return (
    <div className="sc-cand-lightbox">
      <div className="sc-cand-lightbox__head">
        <span className="sc-cand-lightbox__title">
          <ImageIcon size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>
            {isZh
              ? `候选选片灯箱（共 ${items.length} 张，点击候选项切换定稿，点「看原图」或已定稿图可放大）`
              : `Candidate Contact Sheet (${items.length} — click to set active, or zoom active/full view)`}
          </span>
        </span>
      </div>

      <div className="sc-cand-lightbox__grid">
        {items.map((item, idx) => {
          const isPicked = item.path === activePath;
          const isSwitching = selectingPath === item.path;
          return (
            <div
              key={item.path}
              className={`sc-cand-tile${isPicked ? ' sc-cand-tile--active' : ''}`}
            >
              <button
                type="button"
                className="sc-cand-tile__img-btn"
                disabled={isSwitching}
                onClick={() => {
                  if (isPicked) {
                    openImageZoom({ items: buildZoomGallery(), initialIndex: idx });
                  } else {
                    void handlePick(item);
                  }
                }}
                title={
                  isPicked
                    ? isZh
                      ? '点击全屏放大查看原图与局部细节'
                      : 'Click to zoom full-resolution preview'
                    : isZh
                      ? '点击设为当前定稿'
                      : 'Set as active'
                }
              >
                <img
                  src={toMediaUrl(projectId, item.path)}
                  alt={`Candidate ${idx + 1}`}
                  loading="lazy"
                />
                <span className="sc-cand-tile__badge">
                  {isPicked ? (
                    <>
                      <Star size={10} strokeWidth={2.2} />
                      <span>{isZh ? '当前定稿' : 'Active'}</span>
                    </>
                  ) : (
                    <span>#{idx + 1}</span>
                  )}
                </span>
              </button>
              <div className="sc-cand-tile__meta">
                <span className="sc-cand-tile__src">{item.source.toUpperCase()}</span>
                <div className="sc-cand-tile__actions">
                  <button
                    type="button"
                    className="sc-cand-tile__zoom"
                    onClick={() =>
                      openImageZoom({ items: buildZoomGallery(), initialIndex: idx })
                    }
                  >
                    {isZh ? '看原图' : 'Zoom'}
                  </button>
                  <button
                    type="button"
                    className={`sc-cand-tile__del${
                      confirmDeletePath === item.path ? ' sc-cand-tile__del--confirm' : ''
                    }`}
                    disabled={deletingPath === item.path}
                    onClick={() => void handleDeleteCandidate(item, isPicked)}
                    onBlur={() => {
                      if (confirmDeletePath === item.path) setConfirmDeletePath(null);
                    }}
                    title={isZh ? '从候选箱及本地磁盘移除该废片' : 'Delete candidate'}
                  >
                    <Trash2 size={11} strokeWidth={1.9} aria-hidden="true" />
                    <span>
                      {confirmDeletePath === item.path
                        ? isZh
                          ? '确认删?'
                          : 'Sure?'
                        : isZh
                          ? '删除'
                          : 'Del'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ============================================================================
// 3. Station 1: Inline Editable Story Spine + Optical & Sound Counterpoint Board
// ============================================================================

export interface DramaticSpineEditorStationProps {
  projectId: string;
  episodeId: string;
  blueprint: StoryBlueprint | null;
  isZh: boolean;
  onBlueprintSaved: (res: {
    blueprint: StoryBlueprint;
    bible?: SeriesBible;
    storyboard?: Storyboard;
    stageLayout?: StageLayout;
    coachSession?: GeminiCoachSession;
  }) => void;
  onNotify: (msg: string) => void;
}

export const DramaticSpineEditorStation: React.FC<DramaticSpineEditorStationProps> = ({
  projectId,
  episodeId,
  blueprint,
  isZh,
  onBlueprintSaved,
  onNotify,
}) => {
  const [logline, setLogline] = useState(blueprint?.logline ?? '');
  const [openingHook3s, setOpeningHook3s] = useState(blueprint?.openingHook3s ?? '');
  const [coreConflict, setCoreConflict] = useState(blueprint?.coreConflict ?? '');
  const [midpointReversal, setMidpointReversal] = useState(blueprint?.midpointReversal ?? '');
  const [endingCliffhanger, setEndingCliffhanger] = useState(blueprint?.endingCliffhanger ?? '');
  const [lightingArcNotes, setLightingArcNotes] = useState(blueprint?.lightingArcNotes ?? '');
  const [soundDesignNotes, setSoundDesignNotes] = useState(blueprint?.soundDesignNotes ?? '');
  const [filmStockPrompt, setFilmStockPrompt] = useState(blueprint?.filmStockPrompt ?? '');
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    if (!blueprint) return;
    setLogline(blueprint.logline ?? '');
    setOpeningHook3s(blueprint.openingHook3s ?? '');
    setCoreConflict(blueprint.coreConflict ?? '');
    setMidpointReversal(blueprint.midpointReversal ?? '');
    setEndingCliffhanger(blueprint.endingCliffhanger ?? '');
    setLightingArcNotes(blueprint.lightingArcNotes ?? '');
    setSoundDesignNotes(blueprint.soundDesignNotes ?? '');
    setFilmStockPrompt(blueprint.filmStockPrompt ?? '');
  }, [
    blueprint?.projectId,
    blueprint?.episodeId,
    blueprint?.updatedAt,
  ]);

  if (!blueprint) return null;

  const handleSaveAndSync = async (): Promise<void> => {
    setSaving(true);
    try {
      const nextBp: StoryBlueprint = {
        ...blueprint,
        logline: logline.trim(),
        openingHook3s: openingHook3s.trim(),
        coreConflict: coreConflict.trim(),
        midpointReversal: midpointReversal.trim(),
        endingCliffhanger: endingCliffhanger.trim(),
        lightingArcNotes: lightingArcNotes.trim() || undefined,
        soundDesignNotes: soundDesignNotes.trim() || undefined,
        filmStockPrompt: filmStockPrompt.trim() || blueprint.filmStockPrompt,
        updatedAt: new Date().toISOString(),
      };
      await saveStoryBlueprintApi(projectId, nextBp);
      const advanced = await advanceStoryPhaseApi(projectId, {
        episodeId,
        approvePhase: 'beats_blocking',
        blueprint: nextBp,
      });
      const refreshedCoach = await refreshCoachStepsApi(projectId, episodeId);
      onBlueprintSaved({
        blueprint: advanced.blueprint,
        bible: advanced.bible,
        storyboard: advanced.storyboard,
        stageLayout: advanced.stageLayout,
        coachSession: refreshedCoach,
      });
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2000);
      onNotify(
        isZh
          ? '✓ 已保存故事脊椎、物理光影与声画对位总纲，并自动刷新全片动作卡！'
          : '✓ Saved story spine & synced all step cards!',
      );
    } catch (err) {
      onNotify(
        isZh
          ? `保存失败：${err instanceof Error ? err.message : String(err)}`
          : `Save failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSaving(false);
    }
  };

  const hostAgentName = getAgentHostName();
  const showHostRefine = hasAgentChatHost();
  const [refiningWithHost, setRefiningWithHost] = useState(false);

  const handleAskAntigravityRefine = async (): Promise<void> => {
    if (!showHostRefine || refiningWithHost) return;
    const hostLabel = hostAgentName ?? 'AI';
    const taskTitle = `StageCut · 润色《${projectId}》`;
    const prompt = `请帮我深度精修《${projectId}》（${episodeId}）的故事核、四幕冲突反转、物理光影闭环与声画对位设计，并直接写入 99_系统工程档案/episodes/${episodeId}/story_blueprint.json、bible.json 与 storyboard.json 后刷新教练步骤。当前故事核：${logline}`;
    setRefiningWithHost(true);
    try {
      const result = await dispatchInstructionToAgentHost(prompt, { title: taskTitle });
      if (result.ok) {
        onNotify(
          result.via === 'background_conversation'
            ? isZh
              ? `✓ 已唤醒 ${hostLabel} 后台会话「${result.title || taskTitle}」执行（可在左侧项目栏查看实时进度，落盘后页面自动刷新）`
              : `✓ Started ${hostLabel} background task "${result.title || taskTitle}" — UI auto-refreshes on save!`
            : isZh
              ? `✓ 已发送至当前 ${hostLabel} 对话立即执行！`
              : `✓ Sent to ${hostLabel} chat!`,
        );
        return;
      }
      await navigator.clipboard?.writeText(prompt).catch(() => undefined);
      onNotify(
        isZh
          ? `暂未连上 ${hostLabel} 后台会话服务，已将润色指令复制到剪贴板，请直接粘贴发给 ${hostLabel}`
          : `Copied prompt—paste directly into ${hostLabel} chat`,
      );
    } finally {
      setRefiningWithHost(false);
    }
  };

  return (
    <section className="sc-station-panel" aria-label={isZh ? '原位可编辑故事脊椎与声画总纲台' : 'Editable Story Spine'}>
      <div className="sc-station-panel__head">
        <div>
          <h3 className="sc-station-panel__title">
            {isZh ? '原位制片工位 · 戏剧脊椎、物理光影与声画对位板' : 'Interactive Story Spine & Audio-Visual Spec'}
          </h3>
          <p className="sc-station-panel__sub">
            {isZh
              ? '直接在下方修改故事核、反转节点、光影闭环与声画反差，点击保存即刻同步至设定集、分镜表与后续全部生图/配乐提示词。'
              : 'Edit story spine, optical lighting arc, and sound counterpoint directly in place.'}
          </p>
        </div>

        <div className="sc-station-panel__actions">
          {showHostRefine ? (
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              disabled={refiningWithHost}
              onClick={() => void handleAskAntigravityRefine()}
            >
              {refiningWithHost ? (
                <RefreshCw size={12} strokeWidth={1.75} className="sc-icon-spin" aria-hidden="true" />
              ) : (
                <Wand2 size={12} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {refiningWithHost
                  ? isZh
                    ? `正在唤醒 ${hostAgentName ?? 'AI'}…`
                    : `Dispatching to ${hostAgentName ?? 'AI'}…`
                  : isZh
                    ? `交由 ${hostAgentName ?? 'AI'} 深度润色`
                    : `Refine with ${hostAgentName ?? 'AI'}`}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            className={`sc-btn sc-btn--sm ${savedFlash ? 'sc-btn--success' : 'sc-btn--primary'}`}
            disabled={saving}
            onClick={() => void handleSaveAndSync()}
          >
            {saving ? (
              <RefreshCw size={12} strokeWidth={1.75} className="sc-icon-spin" />
            ) : savedFlash ? (
              <Check size={12} strokeWidth={1.75} />
            ) : (
              <Save size={12} strokeWidth={1.75} />
            )}
            <span>
              {saving
                ? isZh
                  ? '同步落盘中…'
                  : 'Saving…'
                : savedFlash
                  ? isZh
                    ? '已同步全片'
                    : 'Saved'
                  : isZh
                    ? '保存并同步全片卡片'
                    : 'Save & Sync All'}
            </span>
          </button>
        </div>
      </div>

      <div className="sc-station-grid">
        <label className="sc-field sc-station-grid__full">
          <span className="sc-field__label">
            {isZh ? '一句话故事核 (Logline)' : 'Logline'}
          </span>
          <textarea
            className="sc-textarea"
            rows={2}
            value={logline}
            onChange={(e) => setLogline(e.target.value)}
          />
        </label>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh ? '黄金前 3 秒奇观 / 视觉钩子' : '0–3s Visual Hook'}
          </span>
          <textarea
            className="sc-textarea"
            rows={3}
            value={openingHook3s}
            onChange={(e) => setOpeningHook3s(e.target.value)}
          />
        </label>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh ? '核心危机递进 (Core Conflict)' : 'Core Conflict'}
          </span>
          <textarea
            className="sc-textarea"
            rows={3}
            value={coreConflict}
            onChange={(e) => setCoreConflict(e.target.value)}
          />
        </label>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh ? '中段硬核物理反转 (Midpoint Reversal)' : 'Midpoint Physical Reversal'}
          </span>
          <textarea
            className="sc-textarea"
            rows={3}
            value={midpointReversal}
            onChange={(e) => setMidpointReversal(e.target.value)}
          />
        </label>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh ? '终幕高潮与悬念留白 (Ending Climax)' : 'Ending Climax / Cliffhanger'}
          </span>
          <textarea
            className="sc-textarea"
            rows={3}
            value={endingCliffhanger}
            onChange={(e) => setEndingCliffhanger(e.target.value)}
          />
        </label>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh ? '物理光影闭环与胶片母版 (Lighting & Film Stock)' : 'Lighting Arc & Film Stock'}
          </span>
          <input
            className="sc-input"
            style={{ marginBottom: 6 }}
            value={filmStockPrompt}
            onChange={(e) => setFilmStockPrompt(e.target.value)}
            placeholder={isZh ? '胶片色彩锚点，如 Kodak Vision3 500T / 冷峻纪实霓虹高反差…' : 'Film stock anchor...'}
          />
          <textarea
            className="sc-textarea"
            rows={2}
            value={lightingArcNotes}
            onChange={(e) => setLightingArcNotes(e.target.value)}
            placeholder={
              isZh
                ? '例如：前半程红蓝双向工业频闪 41°C ➔ 拔电十秒清冷月光 ➔ 结局十万流明过曝纯白灯箱剪影'
                : 'Describe optical/lighting transitions across acts...'
            }
          />
        </label>

        <label className="sc-field">
          <span className="sc-field__label">
            {isZh ? '声画对位总纲 (透传至 Flow Music 配乐台)' : 'Sound-Visual Counterpoint'}
          </span>
          <textarea
            className="sc-textarea"
            rows={4}
            value={soundDesignNotes}
            onChange={(e) => setSoundDesignNotes(e.target.value)}
            placeholder={
              isZh
                ? '例如：室内 60Hz 电流高频啸叫 ➔ 00:42 拔插头瞬间 -∞ dB 十秒绝对静音呼吸留白 ➔ 隔窗低通女声 vs 对岸盛世交响乐'
                : 'Describe soundscape, silence cuts, and music counterpoint...'
            }
          />
        </label>
      </div>
    </section>
  );
};

// ============================================================================
// 4. Station 4: Flow Music (www.flowmusic.app) BGM & Silence Cut Studio
// ============================================================================

export interface FlowMusicStudioStationProps {
  projectId: string;
  episodeId: string;
  blueprint: StoryBlueprint | null;
  storyboard: Storyboard | null;
  bridgeStatus: GeminiBridgeStatus | null;
  isZh: boolean;
  onOpenBridgeModal: () => void;
  onNotify: (msg: string) => void;
}

export const FlowMusicStudioStation: React.FC<FlowMusicStudioStationProps> = ({
  projectId,
  episodeId,
  blueprint,
  storyboard,
  bridgeStatus,
  isZh,
  onOpenBridgeModal,
  onNotify,
}) => {
  const defaultMusicPrompt = useMemo(() => {
    if (blueprint?.soundDesignNotes) {
      return `Cinematic film score for "${blueprint.genre}": ${blueprint.soundDesignNotes}. High dynamic range, emotional tension, clean studio mix.`;
    }
    return `Cinematic atmospheric film score matching "${blueprint?.genre || 'thriller short film'}", subtle pulsing low-end tension building toward dramatic climax, instrumental.`;
  }, [blueprint?.genre, blueprint?.soundDesignNotes]);

  const [musicPrompt, setMusicPrompt] = useState(defaultMusicPrompt);
  const [dispatching, setDispatching] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [muteLabel, setMuteLabel] = useState('拔电绝对静音留白 (-∞ dB)');
  const [muteStart, setMuteStart] = useState('42');
  const [muteEnd, setMuteEnd] = useState('52');

  useEffect(() => {
    setMusicPrompt(defaultMusicPrompt);
  }, [defaultMusicPrompt]);

  const candidates = storyboard?.bgmCandidates ?? [];
  const bgmSettings = storyboard?.bgmSettings ?? {
    activeBgmId: candidates[0]?.id,
    volumeDb: -8,
    duckUnderDialogue: true,
    muteWindows: [],
  };

  const handleGenerateFlowMusic = async (): Promise<void> => {
    if (!bridgeStatus?.connected) {
      window.open('https://www.flowmusic.app/?utm_source=flow', '_blank', 'noopener,noreferrer');
      await navigator.clipboard?.writeText(musicPrompt).catch(() => undefined);
      onNotify(
        isZh
          ? '已复制配乐提示词并打开 www.flowmusic.app（启用扩展后可一键后台自动回传音轨）'
          : 'Copied prompt & opened flowmusic.app',
      );
      return;
    }
    setDispatching(true);
    try {
      const res = await dispatchFlowMusicApi(projectId, {
        episodeId,
        prompt: musicPrompt,
        durationSec: Math.max(20, blueprint?.targetDurationSec ?? 45),
        async: true,
      });
      onNotify(res.message);
    } catch (err) {
      onNotify(
        isZh
          ? `发送 Flow Music 失败：${err instanceof Error ? err.message : String(err)}`
          : `Flow Music dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setDispatching(false);
    }
  };

  const handlePullFlowMusic = async (): Promise<void> => {
    if (!bridgeStatus?.connected) {
      onOpenBridgeModal();
      return;
    }
    setPulling(true);
    try {
      const res = await pullConnectorPageApi(projectId, {
        episodeId,
        connector: 'flow_music',
        targetRole: 'episode_bgm',
      });
      onNotify(res.message);
    } catch (err) {
      onNotify(
        isZh
          ? `吸取音轨失败：${err instanceof Error ? err.message : String(err)}`
          : `Audio pull failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setPulling(false);
    }
  };

  const handleSelectBgm = async (bgmId: string): Promise<void> => {
    try {
      await selectAssetCandidateApi(projectId, {
        episodeId,
        role: 'episode_bgm',
        candidateId: bgmId,
      });
      onNotify(isZh ? '★ 已选定配乐并挂载至底部时间线 A3 配乐轨' : '★ Mounted BGM to Track A3');
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleSaveBgmMix = async (patch: {
    volumeDb?: number;
    duckUnderDialogue?: boolean;
    muteWindows?: BgmMuteWindow[];
  }): Promise<void> => {
    try {
      await updateEpisodeBgmSettingsApi(projectId, episodeId, patch);
    } catch (err) {
      onNotify(String(err));
    }
  };

  const handleAddMuteWindow = async (): Promise<void> => {
    const s = Number.parseFloat(muteStart);
    const e = Number.parseFloat(muteEnd);
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
      onNotify(isZh ? '请填写有效的起止秒数（结束秒数需大于起始秒数）' : 'Invalid mute window');
      return;
    }
    const nextList: BgmMuteWindow[] = [
      ...(bgmSettings.muteWindows ?? []),
      {
        id: `mute_${Date.now().toString(36)}`,
        label: muteLabel.trim() || `${s}s-${e}s 静音卡点`,
        startSec: s,
        endSec: e,
      },
    ];
    await handleSaveBgmMix({ muteWindows: nextList });
    onNotify(isZh ? `✓ 已添加 ${s}s–${e}s 精准静音留白卡点` : `Added mute window ${s}s-${e}s`);
  };

  const handleRemoveMuteWindow = async (id: string): Promise<void> => {
    const nextList = (bgmSettings.muteWindows ?? []).filter((m) => m.id !== id);
    await handleSaveBgmMix({ muteWindows: nextList });
  };

  return (
    <section className="sc-station-panel" aria-label={isZh ? 'Flow Music 配乐与声景工位' : 'Flow Music Studio'}>
      <div className="sc-station-panel__head">
        <div>
          <h3 className="sc-station-panel__title">
            <Music size={15} strokeWidth={1.75} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />
            <span>{isZh ? 'Flow Music 配乐声景与静音卡点工位 (www.flowmusic.app)' : 'Flow Music & Soundscape Studio'}</span>
          </h3>
          <p className="sc-station-panel__sub">
            {isZh
              ? '一键送 Flow Music 生成多条候选配乐回传试听，选定后自动铺入底部时间线 A3 轨，支持对白自动压低与帧级静音留白。'
              : 'Generate candidate tracks on flowmusic.app, audition inline, and mount onto Timeline Track A3.'}
          </p>
        </div>
      </div>

      <label className="sc-field">
        <span className="sc-field__label">
          {isZh ? '配乐情绪、器乐编制与声景提示词' : 'Music & Soundscape Prompt'}
        </span>
        <textarea
          className="sc-textarea"
          rows={2}
          value={musicPrompt}
          onChange={(e) => setMusicPrompt(e.target.value)}
        />
      </label>

      <div className="sc-station-btn-row">
        <button
          type="button"
          className="sc-btn sc-btn--primary"
          disabled={dispatching}
          onClick={() => void handleGenerateFlowMusic()}
        >
          {dispatching ? (
            <RefreshCw size={13} strokeWidth={1.75} className="sc-icon-spin" />
          ) : (
            <Sparkles size={13} strokeWidth={1.75} />
          )}
          <span>
            {isZh ? '送 Flow Music 生成候选配乐' : 'Generate on Flow Music'}
          </span>
        </button>

        <button
          type="button"
          className="sc-btn"
          disabled={pulling}
          onClick={() => void handlePullFlowMusic()}
        >
          {pulling ? (
            <RefreshCw size={13} strokeWidth={1.75} className="sc-icon-spin" />
          ) : (
            <Download size={13} strokeWidth={1.75} />
          )}
          <span>{isZh ? '⚡ 吸取 Flow Music 页面音轨' : 'Pull Tracks from Page'}</span>
        </button>
      </div>

      {candidates.length > 0 ? (
        <div className="sc-bgm-list">
          {candidates.map((cand) => {
            const isActive = cand.id === bgmSettings.activeBgmId;
            return (
              <div
                key={cand.id}
                className={`sc-bgm-item${isActive ? ' sc-bgm-item--active' : ''}`}
              >
                <div className="sc-bgm-item__info">
                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm ${isActive ? 'sc-btn--success' : ''}`}
                    onClick={() => void handleSelectBgm(cand.id)}
                  >
                    {isActive ? <CheckCircle2 size={12} /> : <Star size={12} />}
                    <span>{isActive ? (isZh ? '★ 已入轨 A3' : 'Active A3') : isZh ? '选用此曲' : 'Select'}</span>
                  </button>
                  <strong>{cand.title}</strong>
                  <span className="sc-badge sc-tabular">{Math.round(cand.durationSec)}s</span>
                </div>
                <audio
                  controls
                  preload="metadata"
                  src={toMediaUrl(projectId, cand.path)}
                  className="sc-bgm-item__audio"
                />
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="sc-bgm-mix-bar">
        <label className="sc-bgm-mix-bar__item">
          <Volume2 size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>{isZh ? `配乐基准音量 (${bgmSettings.volumeDb} dB)` : `BGM Gain (${bgmSettings.volumeDb} dB)`}</span>
          <input
            type="range"
            min={-28}
            max={3}
            step={1}
            value={bgmSettings.volumeDb}
            onChange={(e) => void handleSaveBgmMix({ volumeDb: Number(e.target.value) })}
          />
        </label>

        <label className="sc-coach-checkbox">
          <input
            type="checkbox"
            checked={bgmSettings.duckUnderDialogue}
            onChange={(e) => void handleSaveBgmMix({ duckUnderDialogue: e.target.checked })}
          />
          <span>{isZh ? '人物对白时自动压低配乐 (Auto-Ducking)' : 'Auto-duck under dialogue'}</span>
        </label>
      </div>

      {/* Precision Silence Cut Windows (e.g. 00:42-00:52 -∞ dB unplug silence!) */}
      <div className="sc-bgm-mute-box">
        <div className="sc-bgm-mute-box__head">
          <VolumeX size={13} strokeWidth={1.75} aria-hidden="true" />
          <span>
            {isZh
              ? '声画留白 / 绝对静音卡点区间（如拔断电源瞬间 -∞ dB 呼吸留白）'
              : 'Silence Cut Windows (-∞ dB Dramatic Pause)'}
          </span>
        </div>

        <div className="sc-bgm-mute-box__form">
          <input
            className="sc-input"
            style={{ flex: '1 1 160px' }}
            value={muteLabel}
            onChange={(e) => setMuteLabel(e.target.value)}
            placeholder={isZh ? '卡点备注（如：十秒月光静音）' : 'Label'}
          />
          <input
            className="sc-input sc-tabular"
            style={{ width: 76 }}
            type="number"
            min={0}
            step={0.5}
            value={muteStart}
            onChange={(e) => setMuteStart(e.target.value)}
            aria-label={isZh ? '起始秒数' : 'Start sec'}
          />
          <span>s ➔</span>
          <input
            className="sc-input sc-tabular"
            style={{ width: 76 }}
            type="number"
            min={0}
            step={0.5}
            value={muteEnd}
            onChange={(e) => setMuteEnd(e.target.value)}
            aria-label={isZh ? '结束秒数' : 'End sec'}
          />
          <span>s</span>
          <button
            type="button"
            className="sc-btn sc-btn--sm"
            onClick={() => void handleAddMuteWindow()}
          >
            <Plus size={12} strokeWidth={1.75} />
            <span>{isZh ? '添加静音区间' : 'Add Cut'}</span>
          </button>
        </div>

        {(bgmSettings.muteWindows ?? []).length > 0 ? (
          <div className="sc-bgm-mute-tags">
            {(bgmSettings.muteWindows ?? []).map((mw) => (
              <span key={mw.id} className="sc-badge sc-tabular">
                <Film size={11} aria-hidden="true" />
                <span>
                  {mw.label} ({mw.startSec}s – {mw.endSec}s)
                </span>
                <button
                  type="button"
                  className="sc-bgm-mute-del"
                  onClick={() => void handleRemoveMuteWindow(mw.id)}
                  aria-label={isZh ? '移除静音区间' : 'Remove'}
                >
                  <Trash2 size={11} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
};
