import {
  BookOpen,
  Box,
  Clapperboard,
  Cpu,
  Download,
  FolderPlus,
  Globe,
  Inbox,
  Settings,
  Sparkles,
} from 'lucide-react';
import React from 'react';
import { ASPECT_SPECS } from '../../shared/presets';
import type { HardwareProfile, ProjectMeta } from '../../shared/types';
import { useI18n } from '../i18n';

export type WorkspaceTab = 'bible' | 'storyboard' | 'stage3d' | 'queue';

export interface HeaderBarProps {
  projects: readonly ProjectMeta[];
  activeProject: ProjectMeta | null;
  activeEpisodeId: string;
  activeTab: WorkspaceTab;
  pendingQueueCount: number;
  hardware: HardwareProfile | null;
  onSelectProject: (projectId: string) => void;
  onSelectEpisode: (episodeId: string) => void;
  onSelectTab: (tab: WorkspaceTab) => void;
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
  hardware,
  onSelectProject,
  onSelectEpisode,
  onSelectTab,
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
          style={{ width: 250 }}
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
            style={{ width: 155 }}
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

        {aspectSpec ? (
          <span className="sc-badge" title={lang === 'zh' ? aspectSpec.labelZh : aspectSpec.labelEn}>
            {aspectSpec.ratio} · {aspectSpec.width}×{aspectSpec.height}
          </span>
        ) : null}

        <button type="button" className="sc-btn sc-btn--sm" onClick={onOpenNewProject}>
          <FolderPlus size={14} />
          <span>{t('btnNewProject')}</span>
        </button>
      </div>

      <nav className="sc-header__nav" aria-label="Studio Workspace">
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
          className={`sc-tab${activeTab === 'storyboard' ? ' sc-tab--active' : ''}`}
          onClick={() => onSelectTab('storyboard')}
        >
          <Clapperboard size={15} />
          <span>{t('tabStoryboard')}</span>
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
