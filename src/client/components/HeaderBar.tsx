import {
  Check,
  Clapperboard,
  Box,
  CloudUpload,
  Cpu,
  Crosshair,
  Download,
  FolderOpen,
  Languages,
  ListChecks,
  MoreHorizontal,
  Moon,
  PanelsTopLeft,
  Plug,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
  Users,
  X,
} from 'lucide-react';
import React, { useEffect, useId, useRef, useState } from 'react';
import { ASPECT_SPECS, STUDIO_DIRS } from '../../shared/presets';
import type {
  AspectRatio,
  GeminiBridgeStatus,
  GoogleDriveSyncStatus,
  HardwareProfile,
  ProjectMeta,
} from '../../shared/types';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';

export type WorkspaceTab = 'story' | 'bible' | 'storyboard' | 'stage3d' | 'queue';

const WORKSPACES = [
  { id: 'story', label: 'tabStory', Icon: Clapperboard },
  { id: 'bible', label: 'tabBible', Icon: Users },
  { id: 'storyboard', label: 'tabStoryboard', Icon: PanelsTopLeft },
  { id: 'stage3d', label: 'tabStage3d', Icon: Box },
  { id: 'queue', label: 'tabQueue', Icon: ListChecks },
] as const;

export interface HeaderBarProps {
  projects: readonly ProjectMeta[];
  workspaceReady?: boolean;
  activeProject: ProjectMeta | null;
  activeEpisodeId: string;
  activeTab: WorkspaceTab;
  pendingQueueCount: number;
  focusedShotId?: string | null;
  hardware: HardwareProfile | null;
  bridgeStatus?: GeminiBridgeStatus | null;
  driveSyncStatus?: GoogleDriveSyncStatus | null;
  driveSyncBusy?: boolean;
  driveSyncedFlash?: boolean;
  onSelectProject: (projectId: string) => void;
  onSelectEpisode: (episodeId: string) => void;
  onChangeAspectRatio?: (aspectRatio: AspectRatio) => void;
  onSelectTab: (tab: WorkspaceTab) => void;
  onClearFocusShot?: () => void;
  onOpenNewProject: () => void;
  onOpenWorkshop: () => void;
  onSyncToGoogleDrive?: () => Promise<void> | void;
  onOpenGoogleDriveFolder?: () => Promise<void> | void;
  onOpenExport: () => void;
  onOpenSettings: () => void;
  onOpenHardware: () => void;
  onOpenBridgeModal?: () => void;
}

function formatPlainAspect(ratio: AspectRatio, lang: 'zh' | 'en'): string {
  if (ratio === '9:16') return lang === 'zh' ? '9:16 竖屏' : '9:16 Vertical';
  if (ratio === '2.39:1') return lang === 'zh' ? '2.39:1 宽银幕' : '2.39:1 Scope';
  return lang === 'zh' ? '16:9 横屏' : '16:9 Wide';
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  projects,
  workspaceReady = true,
  activeProject,
  activeEpisodeId,
  activeTab,
  pendingQueueCount,
  focusedShotId = null,
  hardware,
  bridgeStatus = null,
  driveSyncStatus = null,
  driveSyncBusy = false,
  driveSyncedFlash = false,
  onSelectProject,
  onSelectEpisode,
  onChangeAspectRatio,
  onSelectTab,
  onClearFocusShot,
  onOpenNewProject,
  onOpenWorkshop,
  onSyncToGoogleDrive,
  onOpenGoogleDriveFolder,
  onOpenExport,
  onOpenSettings,
  onOpenHardware,
  onOpenBridgeModal,
}) => {
  const { lang, toggleLang, t } = useI18n();
  const { resolvedTheme, toggleTheme } = useTheme();
  const isZh = lang === 'zh';
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const toolsButtonRef = useRef<HTMLButtonElement>(null);
  const toolsId = useId();
  const activeIndex = WORKSPACES.findIndex((tab) => tab.id === activeTab);
  const themeLabel = resolvedTheme === 'dark'
    ? (isZh ? '切换到浅色外观' : 'Switch to light appearance')
    : (isZh ? '切换到深色外观' : 'Switch to dark appearance');

  useEffect(() => {
    if (!toolsOpen) return;
    const dismissOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !toolsRef.current?.contains(event.target)) setToolsOpen(false);
    };
    const dismissOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setToolsOpen(false);
      toolsButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [toolsOpen]);

  const bridgeConnected = Boolean(bridgeStatus?.connected);
  const bridgeLoggedIn = Boolean(bridgeStatus?.geminiLoggedIn);
  const bridgeDotClass = bridgeConnected
    ? bridgeLoggedIn
      ? 'sc-bridge-dot sc-bridge-dot--live'
      : 'sc-bridge-dot sc-bridge-dot--warn'
    : 'sc-bridge-dot sc-bridge-dot--idle';
  const bridgeLabel = bridgeConnected
    ? bridgeLoggedIn
      ? isZh
        ? 'Gemini 已联机'
        : 'Gemini Live'
      : isZh
        ? 'Gemini 连接设置'
        : 'Gemini connection'
    : isZh
      ? '连接 Gemini'
      : 'Connect Gemini';
  const bridgeTooltip = bridgeConnected
    ? bridgeLoggedIn
      ? isZh
        ? '网页 Gemini 已实时联机，点击查看或打开原对话'
        : 'Gemini Web bridge connected — click to inspect'
      : isZh
        ? '查看浏览器扩展状态并打开 Gemini 网页'
        : 'Check the browser connection or open Gemini'
    : isZh
      ? '设置 Chrome 或 Edge 的 Gemini 连接'
      : 'Set up Gemini in Chrome or Edge';

  const aspectSpec = activeProject ? ASPECT_SPECS[activeProject.aspectRatio] : null;
  const gpuTooltip = hardware
    ? `${hardware.gpuName} · ${hardware.preferredEncoder} (${isZh ? '点击查看显卡加速详情' : 'Click to inspect GPU details'})`
    : isZh
      ? '正在检测显卡与编码加速状态'
      : 'Checking GPU & video acceleration';

  const fallbackDriveTarget = activeProject
    ? `G:\\我的云端硬盘\\${STUDIO_DIRS.rootFolderName}\\${activeProject.title}`
    : `G:\\我的云端硬盘\\${STUDIO_DIRS.rootFolderName}`;
  const resolvedDriveTarget = driveSyncStatus?.projectTargetDir || fallbackDriveTarget;
  const driveSyncTooltip = isZh
    ? `同步全片至 ${resolvedDriveTarget}${driveSyncStatus?.lastSyncedAt ? '（支持增量推送与 Colab 新素材拉回）' : ''}`
    : `Sync entire project to ${resolvedDriveTarget}`;

  return (
    <header className={`sc-header${activeProject ? ' sc-header--project' : ''}`}>
      {/* Left: Cinema Film-Gate Brand + Active Project Context */}
      <div className="sc-header__left">
        <div className="sc-brand" title={t('appSubtitle')}>
          <span className="sc-brand__mark"><Clapperboard size={20} strokeWidth={1.8} aria-hidden="true" /></span>
          <span>StageCut</span>
        </div>

        {activeProject ? (
          <>
            <select
              className="sc-header-select sc-header-select--project"
              aria-label={isZh ? '切换剧集' : 'Active Project'}
              title={activeProject.title}
              value={activeProject.id}
              onChange={(e) => onSelectProject(e.target.value)}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>

            {activeProject.episodes.length > 1 ? (
              <select
                className="sc-header-select sc-header-select--episode"
                aria-label={isZh ? '切换分集' : 'Active Episode'}
                value={activeEpisodeId}
                onChange={(e) => onSelectEpisode(e.target.value)}
              >
                {activeProject.episodes.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    {ep.title}
                  </option>
                ))}
              </select>
            ) : null}

            {aspectSpec ? (
              onChangeAspectRatio ? (
                <select
                  className="sc-header-select sc-header-select--aspect"
                  aria-label={isZh ? '画面比例' : 'Aspect Ratio'}
                  title={isZh ? aspectSpec.labelZh : aspectSpec.labelEn}
                  value={activeProject.aspectRatio}
                  onChange={(e) => onChangeAspectRatio(e.target.value as AspectRatio)}
                >
                  {(['9:16', '16:9', '2.39:1'] as const).map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {formatPlainAspect(ratio, lang)}
                    </option>
                  ))}
                </select>
              ) : (
                <span
                  className="sc-badge"
                  title={isZh ? aspectSpec.labelZh : aspectSpec.labelEn}
                >
                  {formatPlainAspect(activeProject.aspectRatio, lang)}
                </span>
              )
            ) : null}

            <button
              type="button"
              className="sc-icon-btn"
              title={t('btnNewProject')}
              aria-label={t('btnNewProject')}
              onClick={onOpenNewProject}
            >
              <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </>
        ) : (
          <span className="sc-header__context">{isZh ? '导演工作台' : 'Director workspace'}</span>
        )}
      </div>

      {/* Center: Story-Driven Segmented Workflow Bar (Hidden in Zero-Project Launchpad) */}
      {activeProject ? (
        <nav className="sc-header__nav" aria-label={isZh ? '创作流程导航' : 'Studio Workflow'}>
          <div
            className="sc-workspaces"
            role="tablist"
            aria-label={isZh ? '工作区' : 'Workspaces'}
            style={{ '--active-workspace': activeIndex } as React.CSSProperties}
            onKeyDown={(event) => {
              let index = activeIndex;
              switch (event.key) {
                case 'ArrowRight': index = (index + 1) % WORKSPACES.length; break;
                case 'ArrowLeft': index = (index + WORKSPACES.length - 1) % WORKSPACES.length; break;
                case 'Home': index = 0; break;
                case 'End': index = WORKSPACES.length - 1; break;
                default: return;
              }
              event.preventDefault();
              const tab = WORKSPACES[index];
              if (tab) {
                onSelectTab(tab.id);
                event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
              }
            }}
          >
            {WORKSPACES.map(({ id, label, Icon }) => (
              <button
                key={id}
                id={`sc-workspace-${id}`}
                type="button"
                role="tab"
                aria-selected={activeTab === id}
                aria-controls="sc-workspace-panel"
                tabIndex={activeTab === id ? 0 : -1}
                onClick={() => onSelectTab(id)}
              >
                <Icon size={15} strokeWidth={1.7} aria-hidden="true" />
                <span>{t(label)}</span>
                {id === 'queue' && pendingQueueCount > 0 ? <span className="sc-segmented__count">{pendingQueueCount}</span> : null}
              </button>
            ))}
          </div>
        </nav>
      ) : null}

      {/* Right: Focused Project Actions + Quiet System Controls */}
      <div className="sc-header__right">
        {activeProject && focusedShotId ? (
          <span
            className="sc-focus-pill"
            title={
              isZh
                ? `正在监听下载文件夹：新下载的视频将自动归入镜头 ${focusedShotId}`
                : `Watching Downloads folder: next video will auto-import into ${focusedShotId}`
            }
          >
            <Crosshair size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '自动入库中' : 'Auto-Ingest'}</span>
            {onClearFocusShot ? (
              <button
                type="button"
                className="sc-focus-pill__close"
                onClick={onClearFocusShot}
                title={isZh ? '停止自动入库' : 'Stop Auto-Ingest'}
                aria-label={isZh ? '停止自动入库' : 'Stop Auto-Ingest'}
              >
                <X size={12} strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}
          </span>
        ) : null}

        {activeProject ? (
          <button type="button" className="sc-btn sc-btn--primary sc-header-command" onClick={onOpenExport}>
            <Download size={15} aria-hidden="true" /><span>{t('btnExport')}</span>
          </button>
        ) : workspaceReady ? (
          <button type="button" className="sc-btn sc-header-command" onClick={onOpenNewProject}>
            <Plus size={16} aria-hidden="true" /><span>{isZh ? '新建空白剧集' : 'New blank project'}</span>
          </button>
        ) : null}
        <button
          type="button" className="sc-header-round"
          title={themeLabel} aria-label={themeLabel} onClick={toggleTheme}
        >
          {resolvedTheme === 'dark' ? <Sun key="sun" size={17} aria-hidden="true" /> : <Moon key="moon" size={17} aria-hidden="true" />}
        </button>
        <div
          className="sc-tools" ref={toolsRef}
          onBlur={(event) => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
              setToolsOpen(false);
            }
          }}
        >
          <button
            ref={toolsButtonRef}
            type="button" className="sc-header-round"
            aria-expanded={toolsOpen} aria-controls={toolsId}
            aria-label={isZh ? '更多工具' : 'More tools'} title={isZh ? '更多工具' : 'More tools'}
            onClick={() => setToolsOpen((open) => !open)}
          >
            <MoreHorizontal size={19} aria-hidden="true" />
          </button>
          <div
            id={toolsId} className="sc-tools__panel" hidden={!toolsOpen}
            onClickCapture={(event) => {
              if (event.target instanceof Element && event.target.closest('button:not(:disabled)')) {
                toolsButtonRef.current?.focus();
                setToolsOpen(false);
              }
            }}
          >
            {activeProject ? (
              <>
                <button type="button" onClick={onOpenWorkshop}>
                  <Sparkles aria-hidden="true" />{t('btnScriptWorkshop')}
                </button>
                {onSyncToGoogleDrive ? (
                  <button type="button" disabled={driveSyncBusy} title={driveSyncTooltip} onClick={() => void onSyncToGoogleDrive()}>
                    {driveSyncBusy ? <RefreshCw className="sc-icon-spin" aria-hidden="true" />
                      : driveSyncedFlash ? <Check aria-hidden="true" /> : <CloudUpload aria-hidden="true" />}
                    {driveSyncBusy ? (isZh ? '同步中…' : 'Syncing…') : driveSyncedFlash ? (isZh ? '已同步到 G 盘' : 'Synced to Drive') : (isZh ? '同步到 G 盘' : 'Sync to Drive')}
                  </button>
                ) : null}
                {onOpenGoogleDriveFolder ? (
                  <button type="button" title={resolvedDriveTarget} onClick={() => void onOpenGoogleDriveFolder()}>
                    <FolderOpen aria-hidden="true" />{isZh ? '打开 G 盘剧集目录' : 'Open Drive folder'}
                  </button>
                ) : null}
                <button type="button" onClick={() => {
                  window.location.assign(`/api/projects/${encodeURIComponent(activeProject.id)}/episodes/${encodeURIComponent(activeEpisodeId)}/colab-color-match.ipynb`);
                }}>
                  <Download aria-hidden="true" />{isZh ? '下载 Colab 校色笔记本' : 'Download Colab color matching notebook'}
                </button>
                <hr />
              </>
            ) : null}
            {onOpenBridgeModal ? (
              <button type="button" title={bridgeTooltip} onClick={onOpenBridgeModal}>
                <Plug aria-hidden="true" />{bridgeLabel}<span className={bridgeDotClass} aria-hidden="true" />
              </button>
            ) : null}
            <button type="button" title={gpuTooltip} onClick={onOpenHardware}>
              <Cpu aria-hidden="true" />{isZh ? '视频加速详情' : 'Video acceleration'}
            </button>
            <button type="button" onClick={onOpenSettings}>
              <Settings aria-hidden="true" />{t('btnSettings')}
            </button>
            <hr />
            <button type="button" onClick={toggleLang} aria-label={t('langSwitchTitle')}>
              <Languages aria-hidden="true" />{isZh ? 'English' : '简体中文'}
            </button>
          </div>
        </div>
      </div>
    </header>
  );
};
