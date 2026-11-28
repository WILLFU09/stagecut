import { Film, RefreshCw, Video } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ASPECT_SPECS, ROOM_PRESETS } from '../shared/presets';
import {
  SCHEMA_VERSION,
  type AgentQueueFile,
  type AspectRatio,
  type EncoderOverride,
  type HardwareProfile,
  type LocalComputeSettings,
  type ProjectMeta,
  type SeriesBible,
  type StageLayout,
  type Storyboard,
  type VoiceCloneEngine,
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
  toMediaUrl,
  updateSettings,
  type EnqueueTaskDraft,
} from './api';
import { HeaderBar, type WorkspaceTab } from './components/HeaderBar';
import { ModalDialog } from './components/ModalDialog';
import { SeriesBibleView } from './components/SeriesBibleView';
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
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('bible');

  const [bible, setBible] = useState<SeriesBible>(EMPTY_BIBLE);
  const [storyboard, setStoryboard] = useState<Storyboard | null>(null);
  const [stageLayout, setStageLayout] = useState<StageLayout | null>(null);
  const [queue, setQueue] = useState<AgentQueueFile | null>(null);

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

  const loadProjectBundle = useCallback(async (projectId: string, episodeId: string) => {
    if (!projectId) return;
    const [bibleData, sbData, queueData] = await Promise.all([
      fetchBible(projectId),
      fetchStoryboard(projectId, episodeId),
      fetchQueue(projectId),
    ]);
    setBible(bibleData);
    setStoryboard(sbData);
    setQueue(queueData);

    const firstSceneId = sbData.scenes[0]?.id ?? 'sc01';
    const layoutData = await fetchStageLayout(projectId, episodeId, firstSceneId);
    setStageLayout(layoutData);
  }, []);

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

  // WebSocket live sync
  const activeRef = useRef({ projectId: activeProjectId, episodeId: activeEpisodeId });
  activeRef.current = { projectId: activeProjectId, episodeId: activeEpisodeId };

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
          const { projectId, episodeId } = activeRef.current;

          if (msg.type === 'project:updated') {
            void fetchProjects().then(setProjects);
          } else if (msg.type === 'bible:updated' && (!msg.projectId || msg.projectId === projectId)) {
            if (projectId) void fetchBible(projectId).then(setBible);
          } else if (
            (msg.type === 'storyboard:updated' ||
              msg.type === 'media:ingested' ||
              msg.type === 'audio:processed') &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId) void fetchStoryboard(projectId, episodeId).then(setStoryboard);
          } else if (
            msg.type === 'stage_layout:updated' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId) {
              void fetchStageLayout(projectId, episodeId, msg.sceneId ?? 'sc01').then(
                setStageLayout,
              );
            }
          } else if (msg.type === 'queue:updated' && (!msg.projectId || msg.projectId === projectId)) {
            if (projectId) void fetchQueue(projectId).then(setQueue);
          } else if (msg.type === 'settings:updated') {
            void fetchSettings().then(setSettings);
          } else if (msg.type === 'hardware:updated') {
            void fetchHardware().then(setHardware);
          }
        } catch {
          // Ignore malformed message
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
  }, []);

  const handleSelectProject = async (nextProjectId: string): Promise<void> => {
    const found = projects.find((p) => p.id === nextProjectId);
    const epId = found?.defaultEpisodeId ?? 'ep01';
    setActiveProjectId(nextProjectId);
    setActiveEpisodeId(epId);
    await loadProjectBundle(nextProjectId, epId);
  };

  const handleSelectEpisode = async (nextEpId: string): Promise<void> => {
    setActiveEpisodeId(nextEpId);
    if (activeProjectId) {
      await loadProjectBundle(activeProjectId, nextEpId);
    }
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

  const handleEnqueueTask = async (draft: EnqueueTaskDraft): Promise<void> => {
    if (!activeProjectId) return;
    const updatedQueue = await enqueueTasksApi(activeProjectId, [draft]);
    setQueue(updatedQueue);
  };

  const handleRefreshHardware = async (): Promise<void> => {
    const refreshed = await fetchHardware(true);
    setHardware(refreshed);
  };

  const handleSaveSettings = async (): Promise<void> => {
    if (!settings) return;
    const saved = await updateSettings(settings);
    setSettings(saved);
    setSettingsModalOpen(false);
    showToast(lang === 'zh' ? '设置已保存' : 'Settings saved');
  };

  const pendingQueueCount =
    queue?.tasks.filter((task) => task.status === 'pending' || task.status === 'processing')
      .length ?? 0;

  return (
    <div className="sc-app">
      <HeaderBar
        projects={projects}
        activeProject={activeProject}
        activeEpisodeId={activeEpisodeId}
        activeTab={activeTab}
        pendingQueueCount={pendingQueueCount}
        hardware={hardware}
        onSelectProject={(id) => void handleSelectProject(id)}
        onSelectEpisode={(ep) => void handleSelectEpisode(ep)}
        onSelectTab={setActiveTab}
        onOpenNewProject={() => setNewProjOpen(true)}
        onOpenWorkshop={() => setWorkshopModalOpen(true)}
        onOpenExport={() => setExportModalOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onOpenHardware={() => setHwModalOpen(true)}
      />

      <main className="sc-main">
        {/* M1 Core View: Series Bible */}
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

        {/* Modular Slot: Storyboard & Multi-Track Timeline (M2) */}
        {activeTab === 'storyboard' && activeProject ? (
          <section className="sc-slot-panel" data-slot="m2-storyboard-timeline">
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>{t('slotStoryboardTitle')}</h2>
              <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)' }}>
                {t('slotStoryboardDesc')}
              </p>
            </div>

            <div className="sc-shots-preview-grid">
              {(storyboard?.shots ?? []).map((shot) => {
                const activeVid = shot.videoCandidates.find((v) => v.id === shot.activeVideoId);
                const activeKf = shot.keyframeACandidates.find(
                  (k) => k.id === shot.activeKeyframeAId,
                );
                const videoUrl = activeVid ? toMediaUrl(activeProject.id, activeVid.path) : '';
                const posterUrl = toMediaUrl(
                  activeProject.id,
                  activeKf?.path ?? shot.blockoutAPath,
                );
                return (
                  <article key={shot.id} className="sc-card">
                    <div className="sc-card__header">
                      <strong>
                        #{shot.index} · {shot.title ?? shot.id}
                      </strong>
                      <span className="sc-badge">
                        {shot.shotSize} · {shot.focalLengthMm}mm · {shot.durationSec}s
                      </span>
                    </div>
                    <div className="sc-card__body">
                      <div className="sc-media-frame">
                        {videoUrl ? (
                          <video src={videoUrl} poster={posterUrl} controls preload="metadata" />
                        ) : posterUrl ? (
                          <img src={posterUrl} alt={shot.id} />
                        ) : (
                          <div className="sc-media-empty">
                            <Video size={22} />
                            <span>{shot.id}</span>
                          </div>
                        )}
                      </div>
                      <div style={{ fontSize: 13 }}>{shot.actionSummary}</div>
                      {shot.dialogue ? (
                        <div className="sc-prompt-box">“{shot.dialogue}”</div>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* Modular Slot: Dual-Screen 3D Director Stage (M3) */}
        {activeTab === 'stage3d' && activeProject ? (
          <section className="sc-slot-panel" data-slot="m3-dual-3d-stage">
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>{t('slotStageTitle')}</h2>
              <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)' }}>
                {t('slotStageDesc')}
              </p>
            </div>

            {stageLayout ? (
              <div className="sc-grid-2">
                <div className="sc-card">
                  <div className="sc-card__header">
                    <strong>
                      {lang === 'zh'
                        ? ROOM_PRESETS[stageLayout.roomPreset].nameZh
                        : ROOM_PRESETS[stageLayout.roomPreset].nameEn}
                    </strong>
                    <span className="sc-badge">
                      180° Safe Side: {stageLayout.safeSideSign === 1 ? '+1' : '-1'}
                    </span>
                  </div>
                  <div className="sc-card__body">
                    {stageLayout.actors.map((actor) => (
                      <div key={actor.characterId} className="sc-prompt-box">
                        {actor.label} · Pose: {actor.pose} · Pos: [{actor.position.join(', ')}]
                      </div>
                    ))}
                  </div>
                </div>

                <div className="sc-card">
                  <div className="sc-card__header">
                    <strong>180° Cameras ({stageLayout.cameras.length})</strong>
                  </div>
                  <div className="sc-card__body">
                    {stageLayout.cameras.map((cam) => (
                      <div key={cam.id} className="sc-prompt-box">
                        {cam.name} ({cam.focalLengthMm}mm) · Pos: [{cam.position.join(', ')}] ➔ [
                        {cam.target.join(', ')}]
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Modular Slot: Agent Queue & Auto-Ingest (M4) */}
        {activeTab === 'queue' && activeProject ? (
          <section className="sc-slot-panel" data-slot="m4-agent-queue">
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>{t('slotQueueTitle')}</h2>
              <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)' }}>
                {t('slotQueueDesc')}
              </p>
            </div>

            {(queue?.tasks.length ?? 0) === 0 ? (
              <div className="sc-prompt-box">
                projects/{activeProject.id}/agent_queue.json — 0 tasks queued.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {queue?.tasks.map((task) => (
                  <div key={task.id} className="sc-variant-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <strong>
                        [{task.type}] {task.title}
                      </strong>
                      <span className="sc-badge sc-badge--queued">{task.status}</span>
                    </div>
                    <div className="sc-prompt-box">{task.prompt}</div>
                    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Output: projects/{activeProject.id}/{task.outputRelativePath}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : null}
      </main>

      {toast ? <div className="sc-toast">{toast}</div> : null}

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

      {/* Compute & Ingest Settings Modal Slot (M4) */}
      <ModalDialog
        open={settingsModalOpen}
        title={t('modalSettingsTitle')}
        onClose={() => setSettingsModalOpen(false)}
        closeLabel={t('btnClose')}
        footer={
          <>
            <button type="button" className="sc-btn" onClick={() => setSettingsModalOpen(false)}>
              {t('btnCancel')}
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              onClick={() => void handleSaveSettings()}
            >
              {t('btnSave')}
            </button>
          </>
        }
      >
        {settings ? (
          <>
            <label className="sc-field">
              <span className="sc-field__label">Downloads Watch Directory</span>
              <input
                className="sc-input"
                value={settings.downloadsWatchDir}
                onChange={(e) =>
                  setSettings({ ...settings, downloadsWatchDir: e.target.value })
                }
              />
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input
                type="checkbox"
                checked={settings.autoIngestDownloads}
                onChange={(e) =>
                  setSettings({ ...settings, autoIngestDownloads: e.target.checked })
                }
              />
              <span>Focus Auto-Ingest Google Flow MP4 Downloads</span>
            </label>

            <label className="sc-field">
              <span className="sc-field__label">JianYing / CapCut Draft Root</span>
              <input
                className="sc-input"
                value={settings.jianyingDraftRoot}
                onChange={(e) =>
                  setSettings({ ...settings, jianyingDraftRoot: e.target.value })
                }
              />
            </label>

            <label className="sc-field">
              <span className="sc-field__label">Preferred H.264 Encoder Override</span>
              <select
                className="sc-select"
                value={settings.preferredEncoderOverride}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    preferredEncoderOverride: e.target.value as EncoderOverride,
                  })
                }
              >
                <option value="auto">Auto ({hardware?.preferredEncoder ?? 'libx264'})</option>
                <option value="h264_nvenc">h264_nvenc</option>
                <option value="h264_videotoolbox">h264_videotoolbox</option>
                <option value="h264_amf">h264_amf</option>
                <option value="h264_qsv">h264_qsv</option>
                <option value="libx264">libx264</option>
              </select>
            </label>

            <div className="sc-grid-2">
              <label className="sc-field">
                <span className="sc-field__label">Local ComfyUI URL (Tier 2)</span>
                <input
                  className="sc-input"
                  value={settings.comfyuiUrl}
                  onChange={(e) => setSettings({ ...settings, comfyuiUrl: e.target.value })}
                />
              </label>
              <label className="sc-field">
                <span className="sc-field__label">Voice Clone Engine & URL (Tier 2)</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    className="sc-select"
                    style={{ width: 130 }}
                    value={settings.voiceCloneEngine}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        voiceCloneEngine: e.target.value as VoiceCloneEngine,
                      })
                    }
                  >
                    <option value="cosyvoice">CosyVoice</option>
                    <option value="gpt-sovits">GPT-SoVITS</option>
                  </select>
                  <input
                    className="sc-input"
                    value={settings.voiceCloneUrl}
                    onChange={(e) =>
                      setSettings({ ...settings, voiceCloneUrl: e.target.value })
                    }
                  />
                </div>
              </label>
            </div>
          </>
        ) : null}
      </ModalDialog>

      {/* Export Modal Slot (M5) */}
      <ModalDialog
        open={exportModalOpen}
        title={t('modalExportTitle')}
        onClose={() => setExportModalOpen(false)}
        closeLabel={t('btnClose')}
      >
        <div className="sc-prompt-box" data-slot="m5-export-modal">
          FCPXML v1.9 / JianYing 5.9 Plain-Text Draft / FFmpeg Hardware Subtitled Rough-Cut MP4
          exporters attach to this modular slot in M5.
        </div>
      </ModalDialog>

      {/* Script Workshop Modal Slot (M5) */}
      <ModalDialog
        open={workshopModalOpen}
        title={t('modalWorkshopTitle')}
        onClose={() => setWorkshopModalOpen(false)}
        closeLabel={t('btnClose')}
      >
        <div className="sc-prompt-box" data-slot="m5-script-workshop-modal">
          Idea2Drama (One-Sentence Original) &amp; Novel2Drama (Chapter Adaptation) dual-entry
          workshop attaches to this modular slot in M5.
        </div>
      </ModalDialog>
    </div>
  );
};

export const App: React.FC = () => (
  <I18nProvider>
    <StudioShell />
  </I18nProvider>
);

export default App;
