import {
  Check,
  ChevronRight,
  Clapperboard,
  Box,
  CloudUpload,
  Cpu,
  Crosshair,
  Download,
  FolderOpen,
  Languages,
  LayoutGrid,
  ListChecks,
  MoreHorizontal,
  Moon,
  PanelRight,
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
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ASPECT_SPECS, STUDIO_DIRS } from '../../shared/presets';
import type {
  AspectRatio,
  GeminiBridgeStatus,
  GoogleDriveSyncStatus,
  HardwareProfile,
  ProducerGateId,
  ProjectMeta,
} from '../../shared/types';
import { useI18n } from '../i18n';
import { IconSwap, isImeComposing, usePresence } from '../motion';
import { ACCENT_PRESETS, useTheme } from '../theme';
import { PorcelainSelect, type PorcelainSelectOption } from './PorcelainSelect';
import type { ProducerGatesSummary } from './v3/v3Helpers';

export type WorkspaceTab = 'desk' | 'story' | 'bible' | 'storyboard' | 'stage3d' | 'queue';

const SECONDARY_WORKSPACES = [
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
  activeGate?: ProducerGateId;
  gatesSummary?: ProducerGatesSummary | null;
  rightPanelOpen?: boolean;
  showLibraryWall?: boolean;
  pendingQueueCount: number;
  focusedShotId?: string | null;
  hardware: HardwareProfile | null;
  bridgeStatus?: GeminiBridgeStatus | null;
  driveSyncStatus?: GoogleDriveSyncStatus | null;
  driveSyncBusy?: boolean;
  driveSyncedFlash?: boolean;
  onToggleLibraryWall?: () => void;
  onSelectProject: (projectId: string) => void;
  onSelectEpisode: (episodeId: string) => void;
  onChangeAspectRatio?: (aspectRatio: AspectRatio) => void;
  onSelectTab: (tab: WorkspaceTab) => void;
  onSelectGate?: (gate: ProducerGateId) => void;
  onToggleRightPanel?: () => void;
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
  activeGate = 'gate2_animatic',
  gatesSummary = null,
  rightPanelOpen = true,
  showLibraryWall = false,
  pendingQueueCount,
  focusedShotId = null,
  hardware,
  bridgeStatus = null,
  driveSyncStatus = null,
  driveSyncBusy = false,
  driveSyncedFlash = false,
  onToggleLibraryWall,
  onSelectProject,
  onSelectEpisode,
  onChangeAspectRatio,
  onSelectTab,
  onSelectGate,
  onToggleRightPanel,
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
  const { resolvedTheme, toggleTheme, accent, setAccent } = useTheme();
  const isZh = lang === 'zh';
  const [toolsOpen, setToolsOpen] = useState(false);
  const [viewsOpen, setViewsOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const toolsButtonRef = useRef<HTMLButtonElement>(null);
  const viewsRef = useRef<HTMLDivElement>(null);
  const viewsButtonRef = useRef<HTMLButtonElement>(null);
  const toolsId = useId();
  const viewsId = useId();
  const toolsPresence = usePresence(toolsOpen, 160);
  const viewsPresence = usePresence(viewsOpen, 160);
  const themeLabel = resolvedTheme === 'dark'
    ? (isZh ? '切换到瓷白浅色' : 'Switch to Porcelain Light')
    : (isZh ? '切换到深邃暗色' : 'Switch to Obsidian Dark');

  useEffect(() => {
    const syncScroll = (): void => {
      setScrolled(window.scrollY > 8);
    };
    syncScroll();
    window.addEventListener('scroll', syncScroll, { passive: true });
    return () => window.removeEventListener('scroll', syncScroll);
  }, []);

  useEffect(() => {
    if (!toolsOpen) return;
    const dismissOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !toolsRef.current?.contains(event.target)) setToolsOpen(false);
    };
    const dismissOnEscape = (event: KeyboardEvent): void => {
      if (isImeComposing(event) || event.key !== 'Escape') return;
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

  useEffect(() => {
    if (!viewsOpen) return;
    const dismissOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !viewsRef.current?.contains(event.target)) setViewsOpen(false);
    };
    const dismissOnEscape = (event: KeyboardEvent): void => {
      if (isImeComposing(event) || event.key !== 'Escape') return;
      setViewsOpen(false);
      viewsButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [viewsOpen]);

  const projectOptions = useMemo<PorcelainSelectOption[]>(
    () => projects.map((p) => ({ value: p.id, label: p.title })),
    [projects],
  );

  const episodeOptions = useMemo<PorcelainSelectOption[]>(
    () => (activeProject?.episodes ?? []).map((ep) => ({ value: ep.id, label: ep.title })),
    [activeProject],
  );

  const aspectOptions = useMemo<PorcelainSelectOption[]>(
    () =>
      (['9:16', '16:9', '2.39:1'] as const).map((ratio) => ({
        value: ratio,
        label: formatPlainAspect(ratio, lang),
      })),
    [lang],
  );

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
    <header
      className={`sc-header${activeProject && !showLibraryWall ? ' sc-header--project' : ''}`}
      data-scrolled={scrolled ? 'true' : undefined}
    >
      {/* Left: Cinema Film-Gate Brand + Library Wall Toggle + Active Project Context */}
      <div className="sc-header__left">
        {onToggleLibraryWall ? (
          <button
            type="button"
            className="sc-brand-btn"
            title={
              showLibraryWall
                ? isZh
                  ? '返回当前工作台'
                  : 'Back to workspace'
                : isZh
                  ? '查看全部剧集海报墙'
                  : 'View all series poster wall'
            }
            onClick={onToggleLibraryWall}
          >
            <span className="sc-brand">
              <span className="sc-brand__mark"><Clapperboard size={18} strokeWidth={1.85} aria-hidden="true" /></span>
              <span>StageCut</span>
            </span>
          </button>
        ) : (
          <div className="sc-brand" title={t('appSubtitle')}>
            <span className="sc-brand__mark"><Clapperboard size={18} strokeWidth={1.85} aria-hidden="true" /></span>
            <span>StageCut</span>
          </div>
        )}

        {onToggleLibraryWall && workspaceReady ? (
          <button
            type="button"
            className={`sc-library-nav-btn${showLibraryWall ? ' sc-library-nav-btn--active' : ''}`}
            aria-pressed={showLibraryWall}
            onClick={onToggleLibraryWall}
            title={isZh ? '切换剧集海报墙总览' : 'Toggle series poster wall'}
          >
            <LayoutGrid size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>{isZh ? '全部剧集' : 'All Series'}</span>
          </button>
        ) : null}

        {activeProject && !showLibraryWall ? (
          <>
            <PorcelainSelect
              variant="header"
              size="sm"
              className="sc-header-select--project"
              ariaLabel={isZh ? '切换剧集' : 'Active Project'}
              title={activeProject.title}
              value={activeProject.id}
              options={projectOptions}
              onChange={onSelectProject}
            />

            {activeProject.episodes.length > 1 ? (
              <PorcelainSelect
                variant="header"
                size="sm"
                className="sc-header-select--episode"
                ariaLabel={isZh ? '切换分集' : 'Active Episode'}
                value={activeEpisodeId}
                options={episodeOptions}
                onChange={onSelectEpisode}
              />
            ) : null}

            {aspectSpec ? (
              onChangeAspectRatio ? (
                <PorcelainSelect
                  variant="header"
                  size="sm"
                  className="sc-header-select--aspect"
                  ariaLabel={isZh ? '画面比例' : 'Aspect Ratio'}
                  title={isZh ? aspectSpec.labelZh : aspectSpec.labelEn}
                  value={activeProject.aspectRatio}
                  options={aspectOptions}
                  onChange={(val) => onChangeAspectRatio(val as AspectRatio)}
                />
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
          <span className="sc-header__context">
            {showLibraryWall
              ? isZh
                ? '剧集总览'
                : 'Library'
              : isZh
                ? '导演工作台'
                : 'Director workspace'}
          </span>
        )}
      </div>

      {/* Center: StageCut v3 3-Gate Producer Stepper + Secondary Views Switcher */}
      {activeProject && !showLibraryWall ? (
        <nav className="sc-header__nav sc-header__nav--v3" aria-label={isZh ? '三门禁制片导航' : '3-Gate Producer Stepper'}>
          <div className="sc-gate-stepper" role="tablist" aria-label={isZh ? '制片三门禁' : 'Producer Gates'}>
            {(gatesSummary?.gates ?? [
              { id: 'gate1_cast_sets' as const, index: 1 as const, done: false, readyCount: 0, totalCount: 0, labelZh: '定妆布景', labelEn: 'Cast & Sets', hintZh: '', hintEn: '' },
              { id: 'gate2_animatic' as const, index: 2 as const, done: false, readyCount: 0, totalCount: 0, labelZh: '有声故事板 Animatic', labelEn: 'Audio Animatic', hintZh: '', hintEn: '' },
              { id: 'gate3_dailies' as const, index: 3 as const, done: false, readyCount: 0, totalCount: 0, labelZh: 'Veo 3.1 样片终审', labelEn: 'Veo 3.1 Dailies', hintZh: '', hintEn: '' },
            ]).map((gate, idx) => {
              const isSelected = activeTab === 'desk' && activeGate === gate.id;
              return (
                <React.Fragment key={gate.id}>
                  {idx > 0 ? (
                    <ChevronRight size={13} strokeWidth={1.8} className="sc-gate-stepper__sep" aria-hidden="true" />
                  ) : null}
                  <button
                    type="button"
                    role="tab"
                    id={`sc-gate-${gate.id}`}
                    aria-selected={isSelected}
                    className={`sc-gate-step${isSelected ? ' is-active' : ''}${gate.done ? ' is-done' : ''}`}
                    title={isZh ? gate.hintZh : gate.hintEn}
                    onClick={() => {
                      if (onSelectGate) onSelectGate(gate.id);
                      else onSelectTab('desk');
                    }}
                  >
                    <span className="sc-gate-step__num" aria-hidden="true">
                      {gate.done ? <Check size={11} strokeWidth={2.5} /> : gate.index}
                    </span>
                    <span className="sc-gate-step__label sc-gate-step__label--full">
                      {isZh ? gate.labelZh : gate.labelEn}
                    </span>
                    <span className="sc-gate-step__label sc-gate-step__label--short" aria-hidden="true">
                      {gate.index === 1
                        ? isZh
                          ? '定妆布景'
                          : 'Cast'
                        : gate.index === 2
                          ? isZh
                            ? '有声故事板'
                            : 'Animatic'
                          : isZh
                            ? '样片终审'
                            : 'Dailies'}
                    </span>
                    {gate.done ? (
                      <Check size={12} strokeWidth={2.4} className="sc-gate-step__tick" aria-hidden="true" />
                    ) : null}
                  </button>
                </React.Fragment>
              );
            })}
          </div>

          <div
            className="sc-views-menu"
            ref={viewsRef}
            onBlur={(event) => {
              if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
                setViewsOpen(false);
              }
            }}
          >
            <button
              ref={viewsButtonRef}
              type="button"
              className={`sc-views-menu__trigger${activeTab !== 'desk' ? ' is-secondary-active' : ''}`}
              aria-expanded={viewsOpen}
              aria-controls={viewsId}
              onClick={() => setViewsOpen((open) => !open)}
              title={isZh ? '切换完整分模块视图（剧情导引、3D 机位全屏、任务箱等）' : 'Switch secondary views'}
            >
              <PanelsTopLeft size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>
                {activeTab === 'desk'
                  ? isZh
                    ? '专业视图'
                    : 'Views'
                  : t(
                      SECONDARY_WORKSPACES.find((w) => w.id === activeTab)?.label ?? 'tabStory',
                    )}
              </span>
              {pendingQueueCount > 0 ? (
                <span className="sc-segmented__count">{pendingQueueCount}</span>
              ) : null}
            </button>

            {viewsPresence.mounted ? (
              <div
                id={viewsId}
                className="sc-tools__panel sc-views-menu__panel pop-surface"
                data-leaving={viewsPresence.leaving ? 'true' : undefined}
                onClickCapture={(event) => {
                  if (event.target instanceof Element && event.target.closest('button')) {
                    viewsButtonRef.current?.focus();
                    setViewsOpen(false);
                  }
                }}
              >
                <button
                  type="button"
                  className={activeTab === 'desk' ? 'is-current-view' : undefined}
                  onClick={() => onSelectTab('desk')}
                >
                  <LayoutGrid aria-hidden="true" />
                  <span>{isZh ? '单屏三门禁工作台 (v3)' : 'Single-Screen Desk (v3)'}</span>
                </button>
                <hr />
                {SECONDARY_WORKSPACES.map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    className={activeTab === id ? 'is-current-view' : undefined}
                    onClick={() => onSelectTab(id)}
                  >
                    <Icon aria-hidden="true" />
                    <span>{t(label)}</span>
                    {id === 'queue' && pendingQueueCount > 0 ? (
                      <span className="sc-segmented__count" style={{ marginLeft: 'auto' }}>
                        {pendingQueueCount}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </nav>
      ) : null}

      {/* Right: Focused Project Actions + Quiet System Controls */}
      <div className="sc-header__right">
        {activeProject && focusedShotId && activeTab !== 'desk' ? (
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
        {activeProject && !showLibraryWall && activeTab === 'desk' && onToggleRightPanel ? (
          <button
            type="button"
            className={`sc-header-round${rightPanelOpen ? ' is-pressed' : ''}`}
            aria-pressed={rightPanelOpen}
            title={rightPanelOpen ? (isZh ? '收起右侧 AI 副导演栏' : 'Hide AI Co-Director panel') : (isZh ? '展开右侧 AI 副导演栏' : 'Show AI Co-Director panel')}
            aria-label={isZh ? '切换右侧 AI 副导演栏' : 'Toggle AI Co-Director panel'}
            onClick={onToggleRightPanel}
          >
            <PanelRight size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button" className="sc-header-round"
          title={themeLabel} aria-label={themeLabel} onClick={toggleTheme}
        >
          <IconSwap swapKey={resolvedTheme}>
            {resolvedTheme === 'dark' ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
          </IconSwap>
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
          {toolsPresence.mounted ? (
            <div
              id={toolsId}
              className="sc-tools__panel pop-surface"
              data-leaving={toolsPresence.leaving ? 'true' : undefined}
              onClickCapture={(event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest('button:not(:disabled):not([data-keep-open="true"])')
                ) {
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
              <div className="sc-tools__accent-row">
                <span className="sc-tools__accent-label">{isZh ? '光场主题色' : 'Accent'}</span>
                <div
                  className="sc-accent-bar"
                  role="radiogroup"
                  aria-label={isZh ? '光场主题色' : 'Accent color'}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    const curIdx = Math.max(
                      0,
                      ACCENT_PRESETS.findIndex((p) => p.id === accent),
                    );
                    let nextIdx = curIdx;
                    switch (event.key) {
                      case 'ArrowRight':
                      case 'ArrowDown':
                        nextIdx = (curIdx + 1) % ACCENT_PRESETS.length;
                        break;
                      case 'ArrowLeft':
                      case 'ArrowUp':
                        nextIdx = (curIdx - 1 + ACCENT_PRESETS.length) % ACCENT_PRESETS.length;
                        break;
                      case 'Home':
                        nextIdx = 0;
                        break;
                      case 'End':
                        nextIdx = ACCENT_PRESETS.length - 1;
                        break;
                      default:
                        return;
                    }
                    event.preventDefault();
                    const nextPreset = ACCENT_PRESETS[nextIdx];
                    if (nextPreset) {
                      setAccent(nextPreset.id);
                      event.currentTarget
                        .querySelectorAll<HTMLButtonElement>('[role="radio"]')
                        [nextIdx]?.focus();
                    }
                  }}
                >
                  {ACCENT_PRESETS.map((preset) => {
                    const isSelected = accent === preset.id;
                    const label = isZh ? preset.labelZh : preset.labelEn;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="radio"
                        tabIndex={isSelected ? 0 : -1}
                        aria-checked={isSelected}
                        aria-label={label}
                        title={label}
                        data-keep-open="true"
                        data-active={isSelected ? 'true' : undefined}
                        className="sc-accent-dot"
                        style={{ '--dot-color': preset.swatch } as React.CSSProperties}
                        onClick={() => setAccent(preset.id)}
                      />
                    );
                  })}
                </div>
              </div>
              <hr />
              <button type="button" onClick={toggleLang} aria-label={t('langSwitchTitle')}>
                <Languages aria-hidden="true" />{isZh ? 'English' : '简体中文'}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
};
