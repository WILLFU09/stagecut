import {
  BookOpen,
  Box,
  Clapperboard,
  Cpu,
  Crosshair,
  Download,
  FolderPlus,
  Globe,
  Inbox,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import React from 'react';
import { ASPECT_SPECS } from '../../shared/presets';
import type { AspectRatio, HardwareProfile, ProjectMeta } from '../../shared/types';
import { useI18n } from '../i18n';

export type WorkspaceTab = 'storyboard' | 'bible' | 'stage3d' | 'queue';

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

  const aspectSpec = activeProject ? ASPECT_SPECS[activeProject.aspectRatio] : null;
  const tierBadgeClass =
    hardware?.tier === 'tier2'
      ? 'sc-badge sc-badge--tier2'
      : hardware?.tier === 'tier1'
        ? 'sc-badge sc-badge--tier1'
        : 'sc-badge sc-badge--tier0';

  const tierShortLabel = hardware
    ? `${hardware.tier.toUpperCase()} · ${hardware.preferredEncoder}${
        hardware.isBlackwell ? ' · sm_120' : ''
      }`
    : 'GPU...';

  return (
    <header className="sc-header">
      <div className="sc-header__left">
        <div className="sc-brand" title={t('appSubtitle')}>
          <span className="sc-brand__dot" />
          <span>StageCut</span>
        </div>

        <select
          className="sc-select"
          style={{ width: 235 }}
          aria-label="Active Project"
          value={activeProject?.id ?? ''}
          onChange={(e) => onSelectProject(e.target.value)}
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>

        {activeProject && activeProject.episodes.length > 0 ? (
          <select
            className="sc-select"
            style={{ width: 145 }}
            aria-label="Active Episode"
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

        {activeProject && aspectSpec ? (
          onChangeAspectRatio ? (
            <select
              className="sc-select"
              style={{ width: 148 }}
              aria-label="Project Aspect Ratio"
              title={lang === 'zh' ? aspectSpec.labelZh : aspectSpec.labelEn}
              value={activeProject.aspectRatio}
              onChange={(e) => onChangeAspectRatio(e.target.value as AspectRatio)}
            >
              {Object.values(ASPECT_SPECS).map((spec) => (
                <option key={spec.ratio} value={spec.ratio}>
                  {spec.ratio} ({spec.width}×{spec.height})
                </option>
              ))}
            </select>
          ) : (
            <span
              className="sc-badge"
              title={lang === 'zh' ? aspectSpec.labelZh : aspectSpec.labelEn}
            >
              {aspectSpec.ratio} · {aspectSpec.width}×{aspectSpec.height}
            </span>
          )
        ) : null}

        <button type="button" className="sc-btn sc-btn--sm" onClick={onOpenNewProject}>
          <FolderPlus size={14} />
          <span>{t('btnNewProject')}</span>
        </button>
      </div>

      <nav className="sc-header__nav" aria-label="Studio Workspace">
        <button
          type="button"
          className={`sc-tab${activeTab === 'storyboard' ? ' sc-tab--active' : ''}`}
          onClick={() => onSelectTab('storyboard')}
        >
          <Clapperboard size={15} />
          <span>{t('tabStoryboard')}</span>
        </button>

        <button
          type="button"
          className={`sc-tab${activeTab === 'bible' ? ' sc-tab--active' : ''}`}
          onClick={() => onSelectTab('bible')}
        >
          <BookOpen size={15} />
          <span>{t('tabBible')}</span>
        </button>

        <button
          type="button"
          className={`sc-tab${activeTab === 'stage3d' ? ' sc-tab--active' : ''}`}
          onClick={() => onSelectTab('stage3d')}
        >
          <Box size={15} />
          <span>{t('tabStage3d')}</span>
        </button>

        <button
          type="button"
          className={`sc-tab${activeTab === 'queue' ? ' sc-tab--active' : ''}`}
          onClick={() => onSelectTab('queue')}
        >
          <Inbox size={15} />
          <span>{t('tabQueue')}</span>
          {pendingQueueCount > 0 ? (
            <span className="sc-badge sc-badge--queued">{pendingQueueCount}</span>
          ) : null}
        </button>
      </nav>

      <div className="sc-header__right">
        {focusedShotId ? (
          <span
            className="sc-badge sc-badge--ready"
            style={{ gap: 6, padding: '4px 9px' }}
            title={
              lang === 'zh'
                ? '下载夹焦点自动吸片已激活：新下载的 MP4 将自动入库至此镜头'
                : 'Downloads Focus Auto-Ingest armed for this shot'
            }
          >
            <Crosshair size={12} />
            <span>
              {lang === 'zh' ? `吸片: ${focusedShotId}` : `Focus: ${focusedShotId}`}
            </span>
            {onClearFocusShot ? (
              <button
                type="button"
                onClick={onClearFocusShot}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  color: 'inherit',
                }}
                aria-label="Clear Focus Auto-Ingest"
              >
                <X size={12} />
              </button>
            ) : null}
          </span>
        ) : null}

        <button
          type="button"
          className={tierBadgeClass}
          style={{ cursor: 'pointer', padding: '5px 10px' }}
          title={hardware ? (lang === 'zh' ? hardware.summaryZh : hardware.summaryEn) : ''}
          onClick={onOpenHardware}
        >
          <Cpu size={13} />
          <span>{tierShortLabel}</span>
        </button>

        <button type="button" className="sc-btn sc-btn--sm" onClick={onOpenWorkshop}>
          <Sparkles size={14} />
          <span>{t('btnScriptWorkshop')}</span>
        </button>

        <button type="button" className="sc-btn sc-btn--primary sc-btn--sm" onClick={onOpenExport}>
          <Download size={14} />
          <span>{t('btnExport')}</span>
        </button>

        <button
          type="button"
          className="sc-btn sc-btn--sm"
          onClick={onOpenSettings}
          title={t('btnSettings')}
        >
          <Settings size={14} />
          <span>{t('btnSettings')}</span>
        </button>

        <button
          type="button"
          className="sc-btn sc-btn--sm"
          onClick={toggleLang}
          title={t('langSwitchTitle')}
        >
          <Globe size={14} />
          <span>{t('langSwitchLabel')}</span>
        </button>
      </div>
    </header>
  );
};
