import { Film, RefreshCw } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ASPECT_SPECS } from '../shared/presets';
import {
  SCHEMA_VERSION,
  type AgentQueueFile,
  type AspectRatio,
  type HardwareProfile,
  type LocalComputeSettings,
  type ProjectMeta,
  type SeriesBible,
  type ShotItem,
  type StageLayout,
  type Storyboard,
  type WsMessage,
} from '../shared/types';
import {
  createProjectApi,
  enqueueTasksApi,
  fetchBible,
  fetchHardware,
  fetchProjects,
  fetchQueue,
  fetchSettings,
  fetchStageLayout,
  fetchStoryboard,
  saveBibleApi,
  saveQueueApi,
  saveStageLayoutApi,
  saveStoryboardApi,
  updateProjectApi,
  type EnqueueTaskDraft,
} from './api';
import { ExportModal } from './components/exporters/ExportModal';
import { ScriptWorkshopModal } from './components/exporters/ScriptWorkshopModal';
import { HeaderBar, type WorkspaceTab } from './components/HeaderBar';
import { ModalDialog } from './components/ModalDialog';
import { AgentQueueView } from './components/pipeline/AgentQueueView';
import {
  clearIngestFocusApi,
  fetchIngestFocusApi,
  setIngestFocusApi,
} from './components/pipeline/pipelineApi';
import { SettingsModal } from './components/pipeline/SettingsModal';
import { SeriesBibleView } from './components/SeriesBibleView';
import { DualScreenStage3D } from './components/stage3d/DualScreenStage3D';
import {
  buildDeduplicatedShotQueueDrafts,
  buildFlowClipboardPackage,
  type BatchShotTaskType,
} from './components/storyboard/promptBuilder';
import {
  ShotRefinementCabin,
  StoryboardView,
  type CabinTab,
} from './components/storyboard/StoryboardView';
import { TimelineDock } from './components/timeline/TimelineDock';
import { I18nProvider, useI18n } from './i18n';

const EMPTY_BIBLE: SeriesBible = {
  schemaVersion: SCHEMA_VERSION,
  characters: [],
  locations: [],
  props: [],
};

const StudioShell: React.FC = () => {
  const { lang, t } = useI18n();

  const [hardware, setHardware] = useState<HardwareProfile | null>(null);
  const [settings, setSettings] = useState<LocalComputeSettings | null>(null);
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('');
  const [activeEpisodeId, setActiveEpisodeId] = useState<string>('ep01');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('storyboard');

  const [bible, setBible] = useState<SeriesBible>(EMPTY_BIBLE);
  const [storyboard, setStoryboard] = useState<Storyboard | null>(null);
  const [stageLayout, setStageLayout] = useState<StageLayout | null>(null);
  const [activeSceneId, setActiveSceneId] = useState<string>('sc01');
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [focusedShotId, setFocusedShotId] = useState<string | null>(null);
  const [queue, setQueue] = useState<AgentQueueFile | null>(null);

  // Shot Refinement Cabin modal state
  const [cabinShotId, setCabinShotId] = useState<string | null>(null);
  const [cabinInitialTab, setCabinInitialTab] = useState<CabinTab>('candidates');

  const [toast, setToast] = useState<string>('');
  const toastTimerRef = useRef<number | null>(null);

  // Modals
  const [newProjOpen, setNewProjOpen] = useState(false);
  const [newProjTitle, setNewProjTitle] = useState('');
  const [newProjSynopsis, setNewProjSynopsis] = useState('');
  const [newProjAspect, setNewProjAspect] = useState<AspectRatio>('9:16');
  const [newProjStyle, setNewProjStyle] = useState(
    'cinematic short drama, high-contrast rim lighting, expressive eyes, realistic skin texture',
  );

  const [hwModalOpen, setHwModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [workshopModalOpen, setWorkshopModalOpen] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast('');
    }, 2800);
  }, []);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const refreshFocusStatus = useCallback(async (currentProjectId?: string) => {
    try {
      const status = await fetchIngestFocusApi();
      if (status.focus && (!currentProjectId || status.focus.projectId === currentProjectId)) {
        setFocusedShotId(status.focus.shotId);
      } else {
        setFocusedShotId(null);
      }
    } catch {
      // Ignore if server still warming up
    }
  }, []);

  const loadProjectBundle = useCallback(
    async (projectId: string, episodeId: string) => {
      if (!projectId) return;
      const [bibleData, sbData, queueData] = await Promise.all([
        fetchBible(projectId),
        fetchStoryboard(projectId, episodeId),
        fetchQueue(projectId),
      ]);
      setBible(bibleData);
      setStoryboard(sbData);
      setQueue(queueData);

      const firstShot = sbData.shots[0] ?? null;
      setSelectedShotId((prev) =>
        prev && sbData.shots.some((s) => s.id === prev) ? prev : (firstShot?.id ?? null),
      );

      const sceneId = firstShot?.sceneId ?? sbData.scenes[0]?.id ?? 'sc01';
      setActiveSceneId(sceneId);
      const layoutData = await fetchStageLayout(projectId, episodeId, sceneId);
      setStageLayout(layoutData);
      await refreshFocusStatus(projectId);
    },
    [refreshFocusStatus],
  );

  // Initial bootstrap
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [hw, cfg, projList] = await Promise.all([
          fetchHardware(),
          fetchSettings(),
          fetchProjects(),
        ]);
        if (cancelled) return;
        setHardware(hw);
        setSettings(cfg);
        setProjects(projList);

        const preferred =
          projList.find((p) => p.id === 'neon-rain-interrogation') ?? projList[0] ?? null;
        if (preferred) {
          setActiveProjectId(preferred.id);
          setActiveEpisodeId(preferred.defaultEpisodeId);
          await loadProjectBundle(preferred.id, preferred.defaultEpisodeId);
        }
      } catch (err) {
        console.error('[StageCut] Bootstrap failed:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadProjectBundle]);

  // Keep stageLayout synced when user selects a shot in another scene
  useEffect(() => {
    if (!activeProjectId || !storyboard || !selectedShotId) return;
    const shot = storyboard.shots.find((s) => s.id === selectedShotId);
    if (shot && shot.sceneId !== activeSceneId) {
      setActiveSceneId(shot.sceneId);
      void fetchStageLayout(activeProjectId, activeEpisodeId, shot.sceneId).then(setStageLayout);
    }
  }, [activeProjectId, activeEpisodeId, activeSceneId, selectedShotId, storyboard]);

  // WebSocket live sync
  const activeRef = useRef({
    projectId: activeProjectId,
    episodeId: activeEpisodeId,
    sceneId: activeSceneId,
  });
  activeRef.current = {
    projectId: activeProjectId,
    episodeId: activeEpisodeId,
    sceneId: activeSceneId,
  };

  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let disposed = false;

    const connect = (): void => {
      if (disposed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as WsMessage;
          const { projectId, episodeId, sceneId } = activeRef.current;

          if (msg.type === 'project:updated') {
            void fetchProjects().then(setProjects);
          } else if (
            msg.type === 'bible:updated' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId) void fetchBible(projectId).then(setBible);
          } else if (
            (msg.type === 'storyboard:updated' ||
              msg.type === 'media:ingested' ||
              msg.type === 'audio:processed') &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId) {
              void fetchStoryboard(projectId, episodeId).then(setStoryboard);
              void refreshFocusStatus(projectId);
            }
          } else if (
            msg.type === 'stage_layout:updated' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId) {
              void fetchStageLayout(projectId, episodeId, msg.sceneId ?? sceneId).then(
                setStageLayout,
              );
            }
          } else if (
            msg.type === 'queue:updated' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId) void fetchQueue(projectId).then(setQueue);
          } else if (msg.type === 'settings:updated') {
            void fetchSettings().then(setSettings);
          } else if (msg.type === 'hardware:updated') {
            void fetchHardware().then(setHardware);
          }
        } catch {
          // Ignore malformed WS message
        }
      };

      ws.onclose = () => {
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [refreshFocusStatus]);

  const handleSelectProject = async (nextProjectId: string): Promise<void> => {
    const found = projects.find((p) => p.id === nextProjectId);
    const epId = found?.defaultEpisodeId ?? 'ep01';
    setActiveProjectId(nextProjectId);
    setActiveEpisodeId(epId);
    setCabinShotId(null);
    await loadProjectBundle(nextProjectId, epId);
  };

  const handleSelectEpisode = async (nextEpId: string): Promise<void> => {
    setActiveEpisodeId(nextEpId);
    setCabinShotId(null);
    if (activeProjectId) {
      await loadProjectBundle(activeProjectId, nextEpId);
    }
  };

  const handleChangeAspectRatio = async (nextRatio: AspectRatio): Promise<void> => {
    if (!activeProject) return;
    const updated = await updateProjectApi(activeProject.id, { aspectRatio: nextRatio });
    setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    showToast(
      lang === 'zh'
        ? `画幅已切换为 ${ASPECT_SPECS[nextRatio].labelZh}`
        : `Aspect ratio switched to ${ASPECT_SPECS[nextRatio].labelEn}`,
    );
  };

  const handleCreateProject = async (): Promise<void> => {
    if (!newProjTitle.trim()) return;
    const created = await createProjectApi({
      title: newProjTitle.trim(),
      synopsis: newProjSynopsis.trim(),
      aspectRatio: newProjAspect,
      stylePrompt: newProjStyle.trim(),
    });
    const list = await fetchProjects();
    setProjects(list);
    setActiveProjectId(created.id);
    setActiveEpisodeId(created.defaultEpisodeId);
    await loadProjectBundle(created.id, created.defaultEpisodeId);
    setNewProjTitle('');
    setNewProjSynopsis('');
    setNewProjOpen(false);
    showToast(t('toastProjectCreated'));
  };

  const handleSaveBible = async (nextBible: SeriesBible): Promise<void> => {
    if (!activeProjectId) return;
    const saved = await saveBibleApi(activeProjectId, nextBible);
    setBible(saved);
  };

  const handleSaveStoryboard = async (nextSb: Storyboard): Promise<void> => {
    if (!activeProjectId) return;
    const saved = await saveStoryboardApi(activeProjectId, activeEpisodeId, nextSb);
    setStoryboard(saved);
  };

  const handleUpdateSingleShot = async (nextShot: ShotItem): Promise<void> => {
    if (!storyboard || !activeProjectId) return;
    const nextSb: Storyboard = {
      ...storyboard,
      shots: storyboard.shots.map((s) => (s.id === nextShot.id ? nextShot : s)),
    };
    await handleSaveStoryboard(nextSb);
  };

  const handleSaveStageLayout = async (nextLayout: StageLayout): Promise<void> => {
    if (!activeProjectId) return;
    const targetSceneId = nextLayout.sceneId || activeSceneId || 'sc01';
    const saved = await saveStageLayoutApi(
      activeProjectId,
      activeEpisodeId,
      targetSceneId,
      nextLayout,
    );
    setStageLayout(saved);
  };

  const handleEnqueueTask = async (draft: EnqueueTaskDraft): Promise<void> => {
    if (!activeProjectId) return;
    const updatedQueue = await enqueueTasksApi(activeProjectId, [draft]);
    setQueue(updatedQueue);
  };

  const handleSaveQueue = async (nextQueue: AgentQueueFile): Promise<void> => {
    if (!activeProjectId) return;
    const saved = await saveQueueApi(activeProjectId, nextQueue);
    setQueue(saved);
  };

  const handleQueueShotTaskFromCabin = async (
    shot: ShotItem,
    taskType: BatchShotTaskType,
  ): Promise<void> => {
    if (!activeProject) return;
    const drafts = buildDeduplicatedShotQueueDrafts({
      shots: [shot],
      taskType,
      episodeId: activeEpisodeId,
      aspectRatio: activeProject.aspectRatio,
      stylePrompt: activeProject.stylePrompt,
      bible,
      existingQueue: queue,
    });
    if (drafts.length > 0) {
      const updated = await enqueueTasksApi(activeProject.id, drafts);
      setQueue(updated);
      showToast(t('toastQueued'));
    }
  };

  const handleShootInFlowFromCabin = async (shot: ShotItem): Promise<void> => {
    if (!activeProject) return;
    const clipText = buildFlowClipboardPackage(
      shot,
      bible,
      activeProject.aspectRatio,
      activeProject.stylePrompt,
    );
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(clipText).catch(() => undefined);
    }
    const status = await setIngestFocusApi({
      projectId: activeProject.id,
      episodeId: activeEpisodeId,
      shotId: shot.id,
    });
    setFocusedShotId(status.focus?.shotId ?? shot.id);
    showToast(
      lang === 'zh'
        ? `已复制 Veo 3.1 提示词并锁定下载夹吸片至 ${shot.id}`
        : `Copied Veo 3.1 prompt & armed Downloads Auto-Ingest for ${shot.id}`,
    );
  };

  const handleClearFocusShot = async (): Promise<void> => {
    await clearIngestFocusApi().catch(() => undefined);
    setFocusedShotId(null);
  };

  const handleRefreshHardware = async (): Promise<void> => {
    const refreshed = await fetchHardware(true);
    setHardware(refreshed);
  };

  const pendingQueueCount =
    queue?.tasks.filter((task) => task.status === 'pending' || task.status === 'processing')
      .length ?? 0;

  const activeStageShot: ShotItem | null =
    storyboard?.shots.find((s) => s.id === selectedShotId) ?? storyboard?.shots[0] ?? null;

  const cabinShot: ShotItem | null =
    cabinShotId && storyboard ? (storyboard.shots.find((s) => s.id === cabinShotId) ?? null) : null;

  return (
    <div className="sc-app">
      <HeaderBar
        projects={projects}
        activeProject={activeProject}
        activeEpisodeId={activeEpisodeId}
        activeTab={activeTab}
        pendingQueueCount={pendingQueueCount}
        focusedShotId={focusedShotId}
        hardware={hardware}
        onSelectProject={(id) => void handleSelectProject(id)}
        onSelectEpisode={(ep) => void handleSelectEpisode(ep)}
        onChangeAspectRatio={(ratio) => void handleChangeAspectRatio(ratio)}
        onSelectTab={setActiveTab}
        onClearFocusShot={() => void handleClearFocusShot()}
        onOpenNewProject={() => setNewProjOpen(true)}
        onOpenWorkshop={() => setWorkshopModalOpen(true)}
        onOpenExport={() => setExportModalOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onOpenHardware={() => setHwModalOpen(true)}
      />

      <main className="sc-main">
        {/* M2 Default Flagship View: Storyboard Kanban + Bottom Multi-Track Timeline Dock */}
        {activeTab === 'storyboard' && activeProject ? (
          <>
            <StoryboardView
              projectId={activeProject.id}
              episodeId={activeEpisodeId}
              aspectRatio={activeProject.aspectRatio}
              stylePrompt={activeProject.stylePrompt}
              episodes={activeProject.episodes}
              bible={bible}
              storyboard={storyboard}
              queue={queue}
              stageLayout={stageLayout}
              selectedShotId={selectedShotId}
              focusedShotId={focusedShotId}
              onSelectEpisode={(ep) => void handleSelectEpisode(ep)}
              onSelectShot={setSelectedShotId}
              onSaveStoryboard={handleSaveStoryboard}
              onSaveStageLayout={handleSaveStageLayout}
              onQueueUpdated={setQueue}
              onFocusShotChange={setFocusedShotId}
              onOpenShotCabin={(shot, initialTab) => {
                setSelectedShotId(shot.id);
                setCabinInitialTab(initialTab ?? 'candidates');
                setCabinShotId(shot.id);
              }}
              onOpenStage3D={(sceneId, shotId) => {
                setActiveSceneId(sceneId);
                if (shotId) setSelectedShotId(shotId);
                setActiveTab('stage3d');
              }}
              renderStage3D={(ctx) => <DualScreenStage3D {...ctx} />}
              onNotify={showToast}
            />

            <TimelineDock
              projectId={activeProject.id}
              episodeId={activeEpisodeId}
              aspectRatio={activeProject.aspectRatio}
              fps={activeProject.fps}
              bible={bible}
              storyboard={storyboard}
              selectedShotId={selectedShotId}
              onSelectShot={setSelectedShotId}
              onOpenShotCabin={(shot) => {
                setSelectedShotId(shot.id);
                setCabinInitialTab('candidates');
                setCabinShotId(shot.id);
              }}
              onSaveStoryboard={handleSaveStoryboard}
              onNotify={showToast}
            />
          </>
        ) : null}

        {/* M1 Core View: Anti-Continuity Series Bible */}
        {activeTab === 'bible' && activeProject ? (
          <SeriesBibleView
            projectId={activeProject.id}
            aspectRatio={activeProject.aspectRatio}
            stylePrompt={activeProject.stylePrompt}
            bible={bible}
            onSaveBible={handleSaveBible}
            onEnqueueTask={handleEnqueueTask}
            onNotify={showToast}
          />
        ) : null}

        {/* M3 Core View: Dual-Screen React Three Fiber 3D Director Stage */}
        {activeTab === 'stage3d' && activeProject && activeStageShot && stageLayout ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {storyboard && storyboard.shots.length > 1 ? (
              <div className="sc-section-bar" style={{ padding: '10px 14px' }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>
                  {lang === 'zh' ? '当前排演镜头：' : 'Active Stage Shot:'}
                </span>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {storyboard.shots.map((sh) => (
                    <button
                      key={sh.id}
                      type="button"
                      className={`sc-btn sc-btn--sm${
                        sh.id === activeStageShot.id ? ' sc-btn--primary' : ''
                      }`}
                      onClick={() => setSelectedShotId(sh.id)}
                    >
                      #{sh.index} {sh.title ?? sh.id} ({sh.focalLengthMm}mm)
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <DualScreenStage3D
              projectId={activeProject.id}
              episodeId={activeEpisodeId}
              aspectRatio={activeProject.aspectRatio}
              bible={bible}
              shot={activeStageShot}
              stageLayout={stageLayout}
              onSaveStageLayout={handleSaveStageLayout}
              onUpdateShot={handleUpdateSingleShot}
              onNotify={showToast}
            />
          </div>
        ) : null}

        {/* M4 Core View: Multi-Host Agent Queue & Downloads Focus Auto-Ingest */}
        {activeTab === 'queue' && activeProject ? (
          <AgentQueueView
            projectId={activeProject.id}
            episodeId={activeEpisodeId}
            aspectRatio={activeProject.aspectRatio}
            queue={queue}
            storyboard={storyboard}
            settings={settings}
            onSaveQueue={handleSaveQueue}
            onRefreshQueue={() => fetchQueue(activeProject.id).then(setQueue)}
            onRefreshStoryboard={() =>
              fetchStoryboard(activeProject.id, activeEpisodeId).then(setStoryboard)
            }
            onOpenSettings={() => setSettingsModalOpen(true)}
            onNotify={showToast}
          />
        ) : null}
      </main>

      {toast ? <div className="sc-toast">{toast}</div> : null}

      {/* Shared Shot Refinement Cabin Modal (accessible from both StoryboardView & TimelineDock) */}
      {activeProject ? (
        <ShotRefinementCabin
          open={cabinShot !== null}
          projectId={activeProject.id}
          episodeId={activeEpisodeId}
          aspectRatio={activeProject.aspectRatio}
          stylePrompt={activeProject.stylePrompt}
          bible={bible}
          shot={cabinShot}
          stageLayout={stageLayout}
          initialTab={cabinInitialTab}
          onClose={() => setCabinShotId(null)}
          onUpdateShot={handleUpdateSingleShot}
          onSaveStageLayout={handleSaveStageLayout}
          onShootInFlow={handleShootInFlowFromCabin}
          onQueueShotTask={handleQueueShotTaskFromCabin}
          onJumpToWorkspaceStage3d={(sceneId, shotId) => {
            setCabinShotId(null);
            setActiveSceneId(sceneId);
            setSelectedShotId(shotId);
            setActiveTab('stage3d');
          }}
          renderStage3D={(ctx) => <DualScreenStage3D {...ctx} />}
          onNotify={showToast}
        />
      ) : null}

      {/* New Project Modal */}
      <ModalDialog
        open={newProjOpen}
        title={t('modalNewProjectTitle')}
        onClose={() => setNewProjOpen(false)}
        closeLabel={t('btnClose')}
        footer={
          <>
            <button type="button" className="sc-btn" onClick={() => setNewProjOpen(false)}>
              {t('btnCancel')}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              onClick={() => void handleCreateProject()}
            >
              <Film size={14} />
              <span>{t('btnCreate')}</span>
            </button>
          </>
        }
      >
        <label className="sc-field">
          <span className="sc-field__label">{t('fieldProjectTitle')} *</span>
          <input
            className="sc-input"
            value={newProjTitle}
            onChange={(e) => setNewProjTitle(e.target.value)}
            placeholder="如：《雾港追踪：第一季》"
          />
        </label>

        <label className="sc-field">
          <span className="sc-field__label">{t('fieldAspectRatio')}</span>
          <select
            className="sc-select"
            value={newProjAspect}
            onChange={(e) => setNewProjAspect(e.target.value as AspectRatio)}
          >
            {Object.values(ASPECT_SPECS).map((spec) => (
              <option key={spec.ratio} value={spec.ratio}>
                {lang === 'zh' ? spec.labelZh : spec.labelEn}
              </option>
            ))}
          </select>
        </label>

        <label className="sc-field">
          <span className="sc-field__label">{t('fieldProjectSynopsis')}</span>
          <textarea
            className="sc-textarea"
            value={newProjSynopsis}
            onChange={(e) => setNewProjSynopsis(e.target.value)}
          />
        </label>

        <label className="sc-field">
          <span className="sc-field__label">{t('fieldStylePrompt')}</span>
          <textarea
            className="sc-textarea"
            value={newProjStyle}
            onChange={(e) => setNewProjStyle(e.target.value)}
          />
        </label>
      </ModalDialog>

      {/* Hardware Profiler Modal */}
      <ModalDialog
        open={hwModalOpen}
        title={t('modalHardwareTitle')}
        onClose={() => setHwModalOpen(false)}
        closeLabel={t('btnClose')}
        footer={
          <>
            <button
              type="button"
              className="sc-btn"
              onClick={() => void handleRefreshHardware()}
            >
              <RefreshCw size={14} />
              <span>{t('btnRefreshHw')}</span>
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              onClick={() => setHwModalOpen(false)}
            >
              {t('btnClose')}
            </button>
          </>
        }
      >
        {hardware ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="sc-prompt-box">
              {lang === 'zh' ? hardware.summaryZh : hardware.summaryEn}
            </div>
            <div className="sc-grid-2">
              <div className="sc-variant-card">
                <span className="sc-field__label">GPU / Backend</span>
                <strong>
                  {hardware.gpuName} ({hardware.computeBackend.toUpperCase()})
                </strong>
                <span>
                  VRAM: {hardware.vramMb} MiB{' '}
                  {hardware.cudaArch ? `· Arch: ${hardware.cudaArch}` : ''}
                </span>
              </div>
              <div className="sc-variant-card">
                <span className="sc-field__label">FFmpeg & Encoders</span>
                <strong>Preferred: {hardware.preferredEncoder}</strong>
                <span>Available: {hardware.availableEncoders.join(', ') || 'none'}</span>
              </div>
            </div>
          </div>
        ) : null}
      </ModalDialog>

      {/* M4 Settings Modal (Hardware Tier + Downloads Ingest + Tier 2 Pluggable ComfyUI & Voice Clone) */}
      <SettingsModal
        open={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        hardware={hardware}
        settings={settings}
        onSaveSettings={(saved) => setSettings(saved)}
        onRefreshHardware={handleRefreshHardware}
        onNotify={showToast}
      />

      {/* M5 Exporters Modal (FCPXML v1.9 + JianYing 5.9 Draft + Hardware Rough-Cut MP4) */}
      <ExportModal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        project={activeProject}
        episodeId={activeEpisodeId}
        aspectRatio={activeProject?.aspectRatio}
        storyboard={storyboard}
        hardware={hardware}
        settings={settings}
        onNotify={showToast}
      />

      {/* M5 Dual-Entry Script Workshop Modal (Idea2Drama & Novel2Drama) */}
      <ScriptWorkshopModal
        open={workshopModalOpen}
        onClose={() => setWorkshopModalOpen(false)}
        project={activeProject}
        episodeId={activeEpisodeId}
        onNotify={showToast}
        onWorkshopCompleted={async (res) => {
          const updatedProjects = await fetchProjects();
          setProjects(updatedProjects);
          setActiveEpisodeId(res.episodeId);
          await loadProjectBundle(res.projectId, res.episodeId);
          setActiveTab('storyboard');
        }}
        onSelectEpisode={async (epId) => {
          setWorkshopModalOpen(false);
          await handleSelectEpisode(epId);
          setActiveTab('storyboard');
        }}
      />
    </div>
  );
};

export const App: React.FC = () => (
  <I18nProvider>
    <StudioShell />
  </I18nProvider>
);

export default App;
