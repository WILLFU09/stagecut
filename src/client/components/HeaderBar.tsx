import {
  Clapperboard,
  Crosshair,
  Download,
  Moon,
  Plus,
  Settings,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import React from 'react';
import { ASPECT_SPECS } from '../../shared/presets';
import type { AspectRatio, HardwareProfile, ProjectMeta } from '../../shared/types';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';

export type WorkspaceTab = 'story' | 'bible' | 'storyboard' | 'stage3d' | 'queue';

export interface HeaderBarProps {
  projects: readonly ProjectMeta[];
  activeProject: ProjectMeta | null;
  activeEpisodeId: string;
  activeTab: WorkspaceTab;
  pendingQueueCount: number;
  focusedShotId?: string | null;
  hardware: HardwareProfile | null;
  onSelectProject: (projectId: string) => void;
  onSelectEpisode: (episodeId: string) => void;
  onChangeAspectRatio?: (aspectRatio: AspectRatio) => void;
  onSelectTab: (tab: WorkspaceTab) => void;
  onClearFocusShot?: () => void;
  onOpenNewProject: () => void;
  onOpenWorkshop: () => void;
  onOpenExport: () => void;
  onOpenSettings: () => void;
  onOpenHardware: () => void;
}

function formatPlainAspect(ratio: AspectRatio, lang: 'zh' | 'en'): string {
  if (ratio === '9:16') return lang === 'zh' ? '9:16 竖屏' : '9:16 Vertical';
  if (ratio === '2.39:1') return lang === 'zh' ? '2.39:1 宽银幕' : '2.39:1 Scope';
  return lang === 'zh' ? '16:9 横屏' : '16:9 Wide';
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  projects,
  activeProject,
  activeEpisodeId,
  activeTab,
  pendingQueueCount,
  focusedShotId = null,
  hardware,
  onSelectProject,
  onSelectEpisode,
  onChangeAspectRatio,
  onSelectTab,
  onClearFocusShot,
  onOpenNewProject,
  onOpenWorkshop,
  onOpenExport,
  onOpenSettings,
  onOpenHardware,
}) => {
  const { lang, toggleLang, t } = useI18n();
  const { resolvedTheme, toggleTheme } = useTheme();
  const isZh = lang === 'zh';

  const aspectSpec = activeProject ? ASPECT_SPECS[activeProject.aspectRatio] : null;
  const gpuTooltip = hardware
    ? `${hardware.gpuName} · ${hardware.preferredEncoder} (${isZh ? '点击查看显卡加速详情' : 'Click to inspect GPU details'})`
    : isZh
      ? '正在检测显卡与编码加速状态'
      : 'Checking GPU & video acceleration';

  return (
    <header className="sc-header">
      {/* Left: Cinema Film-Gate Brand + Active Project Context */}
      <div className="sc-header__left">
        <div className="sc-brand" title={t('appSubtitle')}>
          <svg
            className="sc-brand__mark"
            width="18"
            height="18"
            viewBox="0 0 18 18"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="1.5"
              y="2.5"
              width="15"
              height="13"
              rx="2.5"
              stroke="currentColor"
              strokeWidth="1.5"
            />
            <path
              d="M4.75 2.5V15.5M13.25 2.5V15.5"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeOpacity="0.42"
            />
            <polygon points="7.25,6 12.1,9 7.25,12" fill="var(--accent)" />
          </svg>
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
          <button
            type="button"
            className="sc-btn sc-btn--ghost sc-btn--sm sc-btn--pill"
            onClick={onOpenNewProject}
          >
            <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '新建空白剧集' : 'New Blank Project'}</span>
          </button>
        )}
      </div>

      {/* Center: Story-Driven Segmented Workflow Bar (Hidden in Zero-Project Launchpad) */}
      {activeProject ? (
        <nav className="sc-header__nav" aria-label={isZh ? '创作流程导航' : 'Studio Workflow'}>
          <div className="sc-segmented" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'story'}
              className={`sc-segmented__btn sc-segmented__btn--story${
                activeTab === 'story' ? ' sc-segmented__btn--active' : ''
              }`}
              onClick={() => onSelectTab('story')}
            >
              <Clapperboard size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('tabStory')}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'bible'}
              className={`sc-segmented__btn${activeTab === 'bible' ? ' sc-segmented__btn--active' : ''}`}
              onClick={() => onSelectTab('bible')}
            >
              <span>{t('tabBible')}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'storyboard'}
              className={`sc-segmented__btn${activeTab === 'storyboard' ? ' sc-segmented__btn--active' : ''}`}
              onClick={() => onSelectTab('storyboard')}
            >
              <span>{t('tabStoryboard')}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'stage3d'}
              className={`sc-segmented__btn${activeTab === 'stage3d' ? ' sc-segmented__btn--active' : ''}`}
              onClick={() => onSelectTab('stage3d')}
            >
              <span>{t('tabStage3d')}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'queue'}
              className={`sc-segmented__btn${activeTab === 'queue' ? ' sc-segmented__btn--active' : ''}`}
              onClick={() => onSelectTab('queue')}
            >
              <span>{t('tabQueue')}</span>
              {pendingQueueCount > 0 ? (
                <span className="sc-segmented__count">{pendingQueueCount}</span>
              ) : null}
            </button>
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
          <>
            <button
              type="button"
              className="sc-btn sc-btn--sm sc-btn--pill"
              onClick={onOpenWorkshop}
            >
              <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
              <span className="sc-btn-label-hide-sm">
                {isZh ? '写剧本 / 拆小说' : 'Script & Adapt'}
              </span>
            </button>

            <button
              type="button"
              className="sc-btn sc-btn--primary sc-btn--sm sc-btn--pill"
              onClick={onOpenExport}
            >
              <Download size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('btnExport')}</span>
            </button>
          </>
        ) : null}

        <div
          className="sc-header__capsule"
          role="group"
          aria-label={isZh ? '系统状态与外观' : 'System Controls'}
        >
          <button
            type="button"
            className="sc-capsule-btn"
            title={gpuTooltip}
            onClick={onOpenHardware}
          >
            <span className="sc-gpu-dot" aria-hidden="true" />
            <span className="sc-gpu-label">{isZh ? '显卡加速就绪' : 'GPU Ready'}</span>
          </button>

          <button
            type="button"
            className="sc-capsule-btn sc-capsule-btn--icon"
            title={
              resolvedTheme === 'dark'
                ? isZh
                  ? '切换为浅色底片接触印相模式'
                  : 'Switch to Archival Light Mode'
                : isZh
                  ? '切换为深色电影调色台模式'
                  : 'Switch to Cinema Dark Mode'
            }
            aria-label={
              resolvedTheme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'
            }
            onClick={toggleTheme}
          >
            {resolvedTheme === 'dark' ? (
              <Sun size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Moon size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            className="sc-capsule-btn sc-capsule-btn--icon"
            onClick={onOpenSettings}
            title={t('btnSettings')}
            aria-label={t('btnSettings')}
          >
            <Settings size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="sc-capsule-btn"
            style={{ padding: '0 8px', fontWeight: 700 }}
            onClick={toggleLang}
            title={t('langSwitchTitle')}
            aria-label={t('langSwitchTitle')}
          >
            <span>{t('langSwitchLabel')}</span>
          </button>
        </div>
      </div>
    </header>
  );
};
