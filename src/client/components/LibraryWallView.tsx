import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clapperboard,
  Cpu,
  Download,
  Film,
  FolderOpen,
  HardDrive,
  Mic,
  Plug,
  Plus,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import React from 'react';
import type {
  GeminiBridgeStatus,
  HardwareProfile,
  ProjectDiagnosticTargetTab,
  ProjectOverviewCard,
  RuntimeMode,
  SystemOverviewResponse,
} from '../../shared/types';
import { openSystemPathApi } from '../api';
import { useI18n } from '../i18n';
import { getDesktopBridge } from '../runtimeEnv';
import { ConfirmDangerButton } from './ConfirmDangerButton';
import './libraryWall.css';

export interface LibraryWallViewProps {
  overview: SystemOverviewResponse | null;
  loading: boolean;
  error: string;
  activeProjectId: string;
  hardware: HardwareProfile | null;
  bridgeStatus: GeminiBridgeStatus | null;
  onRefresh: () => Promise<void> | void;
  onOpenProject: (projectId: string, targetTab?: ProjectDiagnosticTargetTab, episodeId?: string) => void;
  onOpenNewProject: () => void;
  onOpenLaunchpad: () => void;
  onOpenBridgeModal: () => void;
  onOpenHardwareModal: () => void;
  onOpenSettingsModal: () => void;
  onDeleteProject: (projectId: string) => Promise<void> | void;
  onNotify: (msg: string) => void;
}

function formatRuntimeBadge(mode: RuntimeMode | undefined, isZh: boolean): string {
  switch (mode) {
    case 'desktop-portable':
      return isZh ? '独立便携版' : 'Portable Desktop';
    case 'desktop-installed':
      return isZh ? '独立桌面版' : 'Desktop App';
    case 'web-prod':
      return isZh ? '本地引擎' : 'Local Engine';
    default:
      return isZh ? '开发模式' : 'Dev Mode';
  }
}

function formatShortDir(fullPath: string | undefined): string {
  if (!fullPath) return 'projects';
  const parts = fullPath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length <= 2) return fullPath;
  return `…/${parts.slice(-2).join('/')}`;
}

function formatRelativeDate(iso: string, isZh: boolean): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 1) return isZh ? '刚刚更新' : 'Just now';
  if (diffMin < 60) return isZh ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return isZh ? `${diffHour} 小时前` : `${diffHour}h ago`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export const LibraryWallView: React.FC<LibraryWallViewProps> = ({
  overview,
  loading,
  error,
  activeProjectId,
  hardware,
  bridgeStatus,
  onRefresh,
  onOpenProject,
  onOpenNewProject,
  onOpenLaunchpad,
  onOpenBridgeModal,
  onOpenHardwareModal,
  onOpenSettingsModal,
  onDeleteProject,
  onNotify,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';

  const projects: readonly ProjectOverviewCard[] = overview?.projects ?? [];
  const env = overview?.environment;
  const paths = overview?.paths;

  const effectiveBridgeConnected = bridgeStatus?.connected ?? env?.bridgeConnected ?? false;
  const effectiveBridgeLoggedIn = bridgeStatus?.geminiLoggedIn ?? env?.bridgeLoggedIn ?? false;
  const readyConnectors = bridgeStatus?.connectors
    ? Object.values(bridgeStatus.connectors).filter((connector) => connector.ready).length
    : env?.bridgeConnectorsReadyCount ?? 0;
  const effectiveFfmpegOk = hardware?.ffmpegAvailable ?? env?.ffmpegAvailable ?? false;
  const effectiveEncoder = hardware?.preferredEncoder ?? env?.preferredEncoder ?? 'libx264';
  const effectiveGpu = hardware?.gpuName ?? env?.gpuName ?? '';
  const effectiveUvOk = hardware?.uvAvailable ?? env?.uvAvailable ?? false;

  const handleOpenProjectsFolder = async (): Promise<void> => {
    const desktop = getDesktopBridge();
    if (desktop && paths?.projectsRoot) {
      const res = await desktop.openPath(paths.projectsRoot);
      if (res.ok) {
        onNotify(isZh ? `已打开剧集库目录` : 'Opened projects directory');
        return;
      }
    }
    try {
      const res = await openSystemPathApi({ target: 'projectsRoot' });
      onNotify(
        isZh
          ? `已打开目录：${formatShortDir(res.targetPath)}`
          : `Opened ${formatShortDir(res.targetPath)}`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenSingleProjectFolder = async (projectId: string): Promise<void> => {
    try {
      await openSystemPathApi({ target: 'project', projectId });
      onNotify(isZh ? '已在文件管理器中打开剧集目录' : 'Opened project folder');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section
      className="sc-library-wall"
      aria-label={isZh ? '剧集海报墙与环境自检' : 'Series Poster Wall'}
    >
      {/* Top Header */}
      <div className="sc-library-wall__head">
        <div className="sc-library-wall__title-group">
          <div className="sc-library-wall__eyebrow">
            <span>{isZh ? 'STAGECUT 剧集总览' : 'STAGECUT LIBRARY'}</span>
            <span className="sc-badge">{formatRuntimeBadge(overview?.runtimeMode, isZh)}</span>
          </div>
          <h1 className="sc-library-wall__title">
            <span>{isZh ? '全部剧集' : 'All Series'}</span>
            <span className="sc-library-wall__count sc-tabular">
              {overview ? projects.length : '…'} {isZh ? '部' : projects.length === 1 ? 'project' : 'projects'}
            </span>
          </h1>
        </div>

        <div className="sc-library-wall__actions">
          <button
            type="button"
            className="sc-btn"
            disabled={loading}
            onClick={() => void onRefresh()}
            title={isZh ? '重新扫描剧集进度与环境状态' : 'Refresh projects & environment'}
          >
            <RefreshCw
              size={14}
              strokeWidth={1.75}
              className={loading ? 'sc-icon-spin' : undefined}
              aria-hidden="true"
            />
            <span>{isZh ? '刷新状态' : 'Refresh'}</span>
          </button>

          <button type="button" className="sc-btn" onClick={onOpenLaunchpad}>
            <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '灵感启动台' : 'Story Launchpad'}</span>
          </button>

          <button type="button" className="sc-btn sc-btn--primary" onClick={onOpenNewProject}>
            <Plus size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>{isZh ? '新建剧集' : 'New Series'}</span>
          </button>
        </div>
      </div>

      {/* 4-Item Restrained Environment Self-Check Strip */}
      <div
        className="sc-env-strip"
        role="region"
        aria-label={isZh ? '本地创作环境自检' : 'Environment Health'}
      >
        {/* 1. Engine & Data Directory */}
        <button
          type="button"
          className="sc-env-card"
          onClick={() => void handleOpenProjectsFolder()}
          title={paths?.projectsRoot || (isZh ? '打开本地剧集库目录' : 'Open projects directory')}
        >
          <div className="sc-env-card__top">
            <span className="sc-env-card__label">
              <span className="sc-env-dot sc-env-dot--ok" aria-hidden="true" />
              <HardDrive size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '本地引擎与剧集库' : 'Engine & Library'}</span>
            </span>
            <span className="sc-env-card__cta">{isZh ? '打开目录' : 'Open'}</span>
          </div>
          <span className="sc-env-card__detail">
            {formatShortDir(paths?.projectsRoot)}
          </span>
        </button>

        {/* 2. Chrome 4-Way Extension Bridge */}
        <button
          type="button"
          className="sc-env-card"
          onClick={onOpenBridgeModal}
          title={isZh ? '查看或连接 Chrome/Edge 四端外联扩展' : 'Configure browser bridge extension'}
        >
          <div className="sc-env-card__top">
            <span className="sc-env-card__label">
              <span
                className={`sc-env-dot ${
                  effectiveBridgeConnected
                    ? effectiveBridgeLoggedIn
                      ? 'sc-env-dot--ok'
                      : 'sc-env-dot--warn'
                    : 'sc-env-dot--warn'
                }`}
                aria-hidden="true"
              />
              <Plug size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? 'Chrome 四端扩展' : 'Browser Bridge'}</span>
            </span>
            <span className="sc-env-card__cta">
              {effectiveBridgeConnected
                ? isZh
                  ? '已联机'
                  : 'Live'
                : isZh
                  ? '10 秒连接'
                  : 'Connect'}
            </span>
          </div>
          <span className="sc-env-card__detail">
            {effectiveBridgeConnected
              ? isZh ? `${readyConnectors}/4 个网页端已就绪` : `${readyConnectors}/4 connectors ready`
              : isZh
                ? '未联机 · 启用后自动回传 Flow 生图与视频'
                : 'Offline · Enable for auto media capture'}
          </span>
        </button>

        {/* 3. FFmpeg Hardware Export Acceleration */}
        <button
          type="button"
          className="sc-env-card"
          onClick={onOpenHardwareModal}
          title={isZh ? '查看 FFmpeg 与显卡编码器详情' : 'Inspect FFmpeg & GPU encoder'}
        >
          <div className="sc-env-card__top">
            <span className="sc-env-card__label">
              <span
                className={`sc-env-dot ${effectiveFfmpegOk ? 'sc-env-dot--ok' : 'sc-env-dot--danger'}`}
                aria-hidden="true"
              />
              <Cpu size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? 'FFmpeg 导出加速' : 'FFmpeg Export'}</span>
            </span>
            <span className="sc-env-card__cta">
              {effectiveFfmpegOk ? effectiveEncoder : isZh ? '安装引导' : 'Setup'}
            </span>
          </div>
          <span className="sc-env-card__detail">
            {effectiveFfmpegOk
              ? effectiveGpu || (isZh ? '已检测到本机 FFmpeg 编码器' : 'FFmpeg ready')
              : isZh
                ? '未检测到 FFmpeg，请安装后启用 MP4 导出'
                : 'FFmpeg not found in PATH — install to export MP4'}
          </span>
        </button>

        {/* 4. Voice & Stem Separation Environment */}
        <button
          type="button"
          className="sc-env-card"
          onClick={onOpenSettingsModal}
          title={isZh ? '打开偏好与算力设置' : 'Open preferences & audio settings'}
        >
          <div className="sc-env-card__top">
            <span className="sc-env-card__label">
              <span
                className={`sc-env-dot ${effectiveUvOk ? 'sc-env-dot--ok' : 'sc-env-dot--warn'}`}
                aria-hidden="true"
              />
              <Mic size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '配音与分轨环境' : 'Voice & Stems'}</span>
            </span>
            <span className="sc-env-card__cta">{isZh ? '设置' : 'Settings'}</span>
          </div>
          <span className="sc-env-card__detail">
            {effectiveUvOk
              ? isZh
                ? 'uv 就绪 · 支持 Edge-TTS 与高精人声分轨'
                : 'uv ready · Edge-TTS & Demucs stems'
              : isZh
                ? '离线兼容模式 · 内置导引配音与快速分轨'
                : 'Offline mode · Guide WAV & fast stems'}
          </span>
        </button>
      </div>

      {/* Poster Wall Grid or Clean Empty State */}
      {error && <p role="alert">{isZh ? '暂时无法读取剧集进度，请刷新重试。' : 'Could not read production progress. Please refresh.'} {error}</p>}
      {!overview ? (
        loading && <p role="status">{isZh ? '正在读取剧集…' : 'Loading projects…'}</p>
      ) : projects.length === 0 ? (
        <div className="sc-library-empty">
          <div className="sc-library-empty__icon">
            <Clapperboard size={24} strokeWidth={1.75} aria-hidden="true" />
          </div>
          <h2 className="sc-library-empty__title">
            {isZh ? '还没有剧集工程，开始你的第一部作品' : 'No series yet — start your first project'}
          </h2>
          <p className="sc-library-empty__desc">
            {isZh
              ? '输入一句话故事灵感，StageCut 会帮你梳理角色、场景、180° 防跳轴机位与可导出的分镜工程，所有文件 100% 留在你本机硬盘。'
              : 'Pitch a one-line idea and StageCut helps structure cast, sets, 180° safe cameras, and exportable cuts — stored 100% locally.'}
          </p>
          <div className="sc-library-empty__actions">
            <button type="button" className="sc-btn sc-btn--primary" onClick={onOpenLaunchpad}>
              <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '打开灵感启动台' : 'Open Story Launchpad'}</span>
            </button>
            <button type="button" className="sc-btn" onClick={onOpenNewProject}>
              <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '新建空白剧集' : 'Create Blank Series'}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="sc-poster-grid">
          {projects.map((card) => {
            const isCurrent = card.id === activeProjectId;
            const visibleDiags = card.diagnostics;
            const initialChar = Array.from(card.title.trim())[0] ?? 'S';

            return (
              <article
                key={card.id}
                className={`sc-poster-card${isCurrent ? ' sc-poster-card--active' : ''}`}
              >
                {/* Clickable Poster Cover */}
                <button
                  type="button"
                  className="sc-poster-card__media"
                  onClick={() => onOpenProject(card.id, 'story')}
                  aria-label={isZh ? `打开剧集《${card.title}》` : `Open ${card.title}`}
                >
                  {card.coverUrl ? (
                    <img
                      src={card.coverUrl}
                      alt={card.title}
                      className="sc-poster-card__img"
                      loading="lazy"
                    />
                  ) : (
                    <div className="sc-poster-card__fallback">
                      <div className="sc-poster-card__frame-guide" aria-hidden="true">
                        {initialChar}
                      </div>
                      <span className="sc-poster-card__fallback-hint">
                        {isZh ? '生成关键帧或概念图后自动作为海报封面' : 'Auto-fills once artwork is ready'}
                      </span>
                    </div>
                  )}

                  <div className="sc-poster-card__scrim" aria-hidden="true" />

                  <div className="sc-poster-card__top-pills">
                    <div className="sc-poster-card__pill-group">
                      <span className="poster-scrim-pill">{card.aspectRatio}</span>
                      <span className="poster-scrim-pill">
                        {card.episodeCount} {isZh ? '集' : card.episodeCount === 1 ? 'Ep' : 'Eps'}
                      </span>
                    </div>
                    <span className="poster-scrim-pill">
                      {isZh ? card.stageLabelZh : card.stageLabelEn}
                    </span>
                  </div>
                </button>

                {/* Card Body */}
                <div className="sc-poster-card__body">
                  <div className="sc-poster-card__title-row">
                    <h2 className="sc-poster-card__title" title={card.title}>
                      {card.title}
                    </h2>
                    <span className="sc-poster-card__time">
                      {formatRelativeDate(card.updatedAt, isZh)}
                    </span>
                  </div>

                  <p className="sc-poster-card__synopsis">
                    {card.synopsis ||
                      (isZh
                        ? '尚未填写剧集梗概，进入剧情导引可自动生成故事脊椎与分镜。'
                        : 'No synopsis yet — open Story Studio to develop the outline.')}
                  </p>

                  {/* Progress Bar & Stats */}
                  <div className="sc-poster-progress">
                    <div className="sc-poster-progress__head">
                      <span className="sc-tabular">
                        {isZh
                          ? `角色 ${card.stats.characterReadyCount}/${card.stats.characterCount} · 分镜 ${card.stats.keyframeReadyCount}/${card.stats.shotCount} · 成片 ${card.stats.videoReadyCount}/${card.stats.shotCount}`
                          : `Cast ${card.stats.characterReadyCount}/${card.stats.characterCount} · Shots ${card.stats.keyframeReadyCount}/${card.stats.shotCount} · Video ${card.stats.videoReadyCount}/${card.stats.shotCount}`}
                      </span>
                      <strong className="sc-tabular">{card.progressPercent}%</strong>
                    </div>
                    <div
                      className="sc-poster-progress__track"
                      role="progressbar"
                      aria-valuenow={card.progressPercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className={`sc-poster-progress__fill${
                          card.progressPercent >= 100 ? ' sc-poster-progress__fill--done' : ''
                        }`}
                        style={{ width: `${card.progressPercent}%` }}
                      />
                    </div>
                  </div>

                  {/* Clickable Diagnostic Pills (One-Click Jump to Fix) */}
                  {visibleDiags.length > 0 ? (
                    <div className="sc-poster-diag-list">
                      {visibleDiags.map((diag) => (
                        <button
                          key={diag.code}
                          type="button"
                          className={`sc-poster-diag-chip sc-poster-diag-chip--${diag.severity}`}
                          title={isZh ? diag.detailZh : diag.detailEn}
                          onClick={() => onOpenProject(card.id, diag.targetTab, diag.episodeId)}
                        >
                          {diag.severity === 'ready' ? (
                            diag.targetTab === 'export' ? (
                              <Download size={11} strokeWidth={2} aria-hidden="true" />
                            ) : (
                              <CheckCircle2 size={11} strokeWidth={2} aria-hidden="true" />
                            )
                          ) : diag.severity === 'warning' ? (
                            <AlertTriangle size={11} strokeWidth={2} aria-hidden="true" />
                          ) : (
                            <Film size={11} strokeWidth={2} aria-hidden="true" />
                          )}
                          <span>{isZh ? diag.labelZh : diag.labelEn}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>

                {/* Card Footer */}
                <div className="sc-poster-card__footer">
                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm${isCurrent ? ' sc-btn--primary' : ''}`}
                    onClick={() => onOpenProject(card.id, 'story')}
                  >
                    <span>
                      {isCurrent
                        ? isZh
                          ? '回到工作台'
                          : 'Resume'
                        : isZh
                          ? '进入导演台'
                          : 'Open Studio'}
                    </span>
                    <ArrowRight size={13} strokeWidth={1.8} aria-hidden="true" />
                  </button>

                  <div className="sc-poster-card__footer-right">
                    <button
                      type="button"
                      className="sc-icon-btn"
                      title={isZh ? '打开本地剧集目录' : 'Open project folder'}
                      aria-label={isZh ? '打开本地剧集目录' : 'Open project folder'}
                      onClick={() => void handleOpenSingleProjectFolder(card.id)}
                    >
                      <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />
                    </button>

                    <ConfirmDangerButton
                      label={isZh ? '删除' : 'Delete'}
                      confirmLabel={isZh ? '确认删' : 'Confirm'}
                      cancelLabel={isZh ? '取消' : 'Cancel'}
                      title={isZh ? `删除剧集《${card.title}》` : `Delete ${card.title}`}
                      onConfirm={() => onDeleteProject(card.id)}
                    />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
