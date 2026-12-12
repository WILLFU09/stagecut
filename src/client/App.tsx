import { ArrowLeft, Check, Film, RefreshCw } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ASPECT_SPECS } from '../shared/presets';
import {
  SCHEMA_VERSION,
  type ActiveSlotLease,
  type AgentQueueFile,
  type AspectRatio,
  type GeminiBridgeStatus,
  type GeminiCoachSession,
  type GoogleDriveSyncStatus,
  type HardwareProfile,
  type LocalComputeSettings,
  type ProducerGateId,
  type ProjectDiagnosticTargetTab,
  type ProjectMeta,
  type SeriesBible,
  type ShotItem,
  type StageLayout,
  type StoryBlueprint,
  type Storyboard,
  type StoryPhaseId,
  type SystemOverviewResponse,
  type WsMessage,
} from '../shared/types';
import {
  createProjectApi,
  deleteProjectApi,
  enqueueTasksApi,
  fetchBible,
  fetchHardware,
  fetchProjects,
  fetchQueue,
  fetchSettings,
  fetchStageLayout,
  fetchStoryboard,
  fetchSystemOverview,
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
import { ImageZoomProvider } from './components/ImageZoomLightbox';
import { LibraryWallView } from './components/LibraryWallView';
import { ModalDialog } from './components/ModalDialog';
import { SegmentedControl } from './components/SegmentedControl';
import { runViewTransition } from './motion';
import { AgentQueueView } from './components/pipeline/AgentQueueView';
import {
  clearIngestFocusApi,
  fetchIngestFocusApi,
  setIngestFocusApi,
} from './components/pipeline/pipelineApi';
import { SettingsModal } from './components/pipeline/SettingsModal';
import { SeriesBibleView } from './components/SeriesBibleView';
import { StageViewport } from './components/stage3d/StageViewport';
import { ShotLensLabel } from './components/stage3d/shotCameraDraft';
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
import {
  fetchBridgeStatusApi,
  fetchCoachSessionApi,
  fetchDriveSyncStatusApi,
  fetchStoryBlueprintApi,
  GeminiBridgeModal,
  getPhaseMeta,
  normalizeBridgeStatus,
  openGeminiWebTabApi,
  openProjectDriveFolderApi,
  StoryStudioView,
  syncProjectToDriveApi,
} from './components/story';
import { TimelineDock } from './components/timeline/TimelineDock';
import {
  DirectorDeskV3,
  areLeasePayloadsEqual,
  buildActiveSlotLeasePayload,
  clearActiveSlotLeaseApi,
  deriveProducerGates,
  putActiveSlotLeaseApi,
  type ActiveSlotFocusTarget,
  type ActiveSlotLeaseDraft,
} from './components/v3';
import { I18nProvider, useI18n } from './i18n';
import { hasAgentChatHost, openExternalUrl } from './runtimeEnv';
import { ThemeProvider, useTheme } from './theme';

const EMPTY_BIBLE: SeriesBible = {
  schemaVersion: SCHEMA_VERSION,
  characters: [],
  locations: [],
  props: [],
};

const StudioShell: React.FC = () => {
  const { lang, t } = useI18n();
  const { setTheme } = useTheme();
  const isZh = lang === 'zh';
  const [bootstrap, setBootstrap] = useState<
    { status: 'loading' | 'ready' } | { status: 'failed'; message: string }
  >({ status: 'loading' });
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);

  const [hardware, setHardware] = useState<HardwareProfile | null>(null);
  const [settings, setSettings] = useState<LocalComputeSettings | null>(null);
  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('');
  const [activeEpisodeId, setActiveEpisodeId] = useState<string>('ep01');
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('desk');
  const [activeGate, setActiveGate] = useState<ProducerGateId>('gate2_animatic');
  const [rightPanelOpen, setRightPanelOpen] = useState<boolean>(true);
  const rightPanelUserOverrideRef = useRef<boolean | null>(null);
  const [activeSlotLease, setActiveSlotLease] = useState<ActiveSlotLease | null>(null);
  const [pendingLeaseDraft, setPendingLeaseDraft] = useState<ActiveSlotLeaseDraft | null>(null);
  const [catchPoolRevision, setCatchPoolRevision] = useState<number>(0);
  const leaseTimerRef = useRef<number | null>(null);
  const lastSentLeaseRef = useRef<ActiveSlotLeaseDraft | null>(null);
  const [showLibraryWall, setShowLibraryWall] = useState<boolean>(() => {
    try {
      return new URLSearchParams(window.location.search).get('view') === 'library';
    } catch {
      return false;
    }
  });
  const [systemOverview, setSystemOverview] = useState<SystemOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState<boolean>(false);
  const [overviewError, setOverviewError] = useState('');
  const overviewRequest = useRef(0);

  const [storyBlueprint, setStoryBlueprint] = useState<StoryBlueprint | null>(null);
  const [, setStoryViewingPhase] = useState<StoryPhaseId>('outline');
  const [, setStoryStudioMode] = useState<'coach' | 'classic'>('coach');
  const [bridgeStatus, setBridgeStatus] = useState<GeminiBridgeStatus | null>(null);
  const [coachSession, setCoachSession] = useState<GeminiCoachSession | null>(null);
  const [streamingCoach, setStreamingCoach] = useState<{
    stepNumber: number;
    markdown: string;
    conversationUrl?: string;
  } | null>(null);
  const [bridgeModalOpen, setBridgeModalOpen] = useState(false);

  const [bible, setBible] = useState<SeriesBible>(EMPTY_BIBLE);
  const [storyboard, setStoryboard] = useState<Storyboard | null>(null);
  const storyboardRef = useRef<Storyboard | null>(storyboard);
  storyboardRef.current = storyboard;
  const [fallbackSceneId, setFallbackSceneId] = useState('sc01');
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const activeStageShot = storyboard?.shots.find((shot) => shot.id === selectedShotId)
    ?? (selectedShotId ? storyboard?.shots[0] : storyboard?.shots.find((shot) => shot.sceneId === fallbackSceneId))
    ?? null;
  const activeSceneId = activeStageShot?.sceneId ?? fallbackSceneId;
  const activeScene = storyboard?.scenes.find((scene) => scene.id === activeSceneId);
  const stageKey = JSON.stringify([activeProjectId, activeEpisodeId, activeSceneId]);
  const [loadedStage, setLoadedStage] = useState<{ key: string; layout?: StageLayout; error?: string } | null>(null);
  const stageLayout = loadedStage?.key === stageKey ? loadedStage.layout ?? null : null;
  const stageError = loadedStage?.key === stageKey ? loadedStage.error : undefined;
  const [layoutRevision, setLayoutRevision] = useState(0);
  const refreshStage = useCallback(() => setLayoutRevision((version) => version + 1), []);
  const bundleRequest = useRef(0);
  const [focusedShotId, setFocusedShotId] = useState<string | null>(null);
  const [queue, setQueue] = useState<AgentQueueFile | null>(null);

  // Shot Refinement Cabin modal state
  const [cabinShotId, setCabinShotId] = useState<string | null>(null);
  const [cabinInitialTab, setCabinInitialTab] = useState<CabinTab | undefined>(undefined);

  const [toast, setToast] = useState<string>('');
  const [toastVisible, setToastVisible] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  const [driveSyncStatus, setDriveSyncStatus] = useState<GoogleDriveSyncStatus | null>(null);
  const [driveSyncBusy, setDriveSyncBusy] = useState<boolean>(false);
  const [driveSyncedFlash, setDriveSyncedFlash] = useState<boolean>(false);
  const driveFlashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (driveFlashTimerRef.current !== null) {
        window.clearTimeout(driveFlashTimerRef.current);
      }
      if (leaseTimerRef.current !== null) {
        window.clearTimeout(leaseTimerRef.current);
      }
    };
  }, []);

  // Modals
  const [newProjOpen, setNewProjOpen] = useState(false);
  const [newProjTitle, setNewProjTitle] = useState('');
  const [newProjSynopsis, setNewProjSynopsis] = useState('');
  const [newProjAspect, setNewProjAspect] = useState<AspectRatio>('9:16');
  const [newProjStyle, setNewProjStyle] = useState(
    'cinematic short drama, high-contrast rim lighting, expressive eyes, realistic skin texture',
  );

  const [hwModalOpen, setHwModalOpen] = useState(false);
  const [hwRefreshedOk, setHwRefreshedOk] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [workshopModalOpen, setWorkshopModalOpen] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setToastVisible(true);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastVisible(false);
    }, 2800);
  }, []);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const gatesSummary = useMemo(
    () => deriveProducerGates(bible, storyboard),
    [bible, storyboard],
  );

  // Sync activeSlotLease whenever bridgeStatus updates from WebSocket or initial fetch
  useEffect(() => {
    if (bridgeStatus && 'activeSlotLease' in bridgeStatus) {
      setActiveSlotLease(bridgeStatus.activeSlotLease ?? null);
    }
  }, [bridgeStatus]);

  const clearSlotLease = useCallback(async (): Promise<void> => {
    if (leaseTimerRef.current !== null) {
      window.clearTimeout(leaseTimerRef.current);
      leaseTimerRef.current = null;
    }
    lastSentLeaseRef.current = null;
    setPendingLeaseDraft(null);
    setActiveSlotLease(null);
    await clearActiveSlotLeaseApi(isZh).catch(() => undefined);
  }, [isZh]);

  const handleFocusSlot = useCallback(
    (target: ActiveSlotFocusTarget): void => {
      const pid = activeRef.current.projectId;
      const epId = activeRef.current.episodeId;
      const draft = buildActiveSlotLeasePayload(pid, epId, target);
      if (!draft) return;
      if (areLeasePayloadsEqual(lastSentLeaseRef.current, draft)) {
        return;
      }
      setPendingLeaseDraft(draft);
      if (leaseTimerRef.current !== null) {
        window.clearTimeout(leaseTimerRef.current);
      }
      leaseTimerRef.current = window.setTimeout(() => {
        leaseTimerRef.current = null;
        if (activeRef.current.projectId !== draft.projectId) return;
        lastSentLeaseRef.current = draft;
        void putActiveSlotLeaseApi(draft, isZh)
          .then((res) => {
            if (activeRef.current.projectId !== draft.projectId) return;
            if (res.lease) {
              setActiveSlotLease(res.lease);
            }
          })
          .catch(() => {
            // Gracefully tolerate 404/501 when flow-bridge server track hasn't landed yet
          });
      }, 240);
    },
    [isZh],
  );

  const resetToZeroState = useCallback(() => {
    void clearSlotLease();
    setActiveProjectId('');
    setActiveEpisodeId('ep01');
    setActiveTab('desk');
    setActiveGate('gate1_cast_sets');
    setStoryBlueprint(null);
    setStoryViewingPhase('outline');
    setCoachSession(null);
    setStreamingCoach(null);
    setBible(EMPTY_BIBLE);
    setStoryboard(null);
    bundleRequest.current++;
    setLoadedStage(null);
    setFallbackSceneId('sc01');
    setSelectedShotId(null);
    setFocusedShotId(null);
    setQueue(null);
    setCabinShotId(null);
    setDriveSyncStatus(null);
    setDriveSyncBusy(false);
    setDriveSyncedFlash(false);
  }, [clearSlotLease]);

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
      const request = ++bundleRequest.current;
      setStoryboard(null);
      const [bibleData, sbData, queueData, bpData, coachData, driveData] = await Promise.all([
        fetchBible(projectId),
        fetchStoryboard(projectId, episodeId),
        fetchQueue(projectId),
        fetchStoryBlueprintApi(projectId, episodeId).catch(() => null),
        fetchCoachSessionApi(projectId, episodeId).catch(() => null),
        fetchDriveSyncStatusApi(projectId).catch(() => null),
      ]);
      if (request !== bundleRequest.current) return;
      setBible(bibleData);
      setStoryboard(sbData);
      setQueue(queueData);
      setCoachSession(coachData);
      setDriveSyncStatus(driveData);
      if (coachData && typeof coachData.streamingStepNumber === 'number') {
        setStreamingCoach({
          stepNumber: coachData.streamingStepNumber,
          markdown: coachData.streamingMarkdown ?? '',
          conversationUrl: coachData.conversationUrl,
        });
      } else {
        setStreamingCoach(null);
      }
      if (bpData) {
        setStoryBlueprint(bpData);
        setStoryViewingPhase(bpData.currentPhase);
      }

      const firstShot = sbData.shots[0] ?? null;
      setSelectedShotId((prev) =>
        prev && sbData.shots.some((s) => s.id === prev) ? prev : (firstShot?.id ?? null),
      );

      const sceneId = firstShot?.sceneId ?? sbData.scenes[0]?.id ?? 'sc01';
      setFallbackSceneId(sceneId);
      const nextGate = deriveProducerGates(bibleData, sbData).recommendedGate;
      setActiveGate(nextGate);
      if (
        nextGate === 'gate3_dailies' &&
        rightPanelUserOverrideRef.current === null &&
        typeof window !== 'undefined' &&
        window.innerWidth <= 1560
      ) {
        setRightPanelOpen(false);
      }
      await refreshFocusStatus(projectId);
    },
    [refreshFocusStatus],
  );

  const refreshSystemOverview = useCallback(async () => {
    const request = ++overviewRequest.current;
    setOverviewLoading(true);
    setOverviewError('');
    try {
      const ov = await fetchSystemOverview();
      if (request === overviewRequest.current) setSystemOverview(ov);
    } catch (error) {
      if (request === overviewRequest.current) setOverviewError(String(error));
    } finally {
      if (request === overviewRequest.current) setOverviewLoading(false);
    }
  }, []);

  useEffect(() => {
    if (showLibraryWall) void refreshSystemOverview();
  }, [showLibraryWall, refreshSystemOverview]);

  // Initial bootstrap
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [hw, cfg, projList, bridge] = await Promise.all([
          fetchHardware(),
          fetchSettings(),
          fetchProjects(),
          fetchBridgeStatusApi().catch(() => null),
        ]);
        if (cancelled) return;
        setHardware(hw);
        setSettings(cfg);
        setProjects(projList);
        if (bridge) {
          setBridgeStatus(bridge);
        }

        let requestedProjectId = '';
        try {
          requestedProjectId = new URLSearchParams(window.location.search).get('project')?.trim() ?? '';
        } catch {
          requestedProjectId = '';
        }
        const preferred =
          (requestedProjectId ? projList.find((p) => p.id === requestedProjectId) : null) ??
          projList[0] ??
          null;
        if (preferred) {
          setActiveProjectId(preferred.id);
          setActiveEpisodeId(preferred.defaultEpisodeId);
          await loadProjectBundle(preferred.id, preferred.defaultEpisodeId);
        } else {
          resetToZeroState();
        }
        if (!cancelled) setBootstrap({ status: 'ready' });
      } catch (err) {
        console.error('[StageCut] Bootstrap failed:', err);
        if (!cancelled) setBootstrap({
          status: 'failed', message: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bootstrapAttempt, loadProjectBundle, resetToZeroState]);

  const hasStoryboard = storyboard !== null;
  useEffect(() => {
    if (!activeProjectId || !hasStoryboard) return;
    let current = true;
    void fetchStageLayout(activeProjectId, activeEpisodeId, activeSceneId).then(
      (layout) => {
        if (current) setLoadedStage({ key: stageKey, layout });
      },
      (reason: unknown) => {
        if (current) setLoadedStage({ key: stageKey, error: reason instanceof Error ? reason.message : String(reason) });
      },
    );
    return () => { current = false; };
  }, [activeProjectId, activeEpisodeId, activeSceneId, hasStoryboard, layoutRevision, stageKey]);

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
      const socketUrl = new URL(`${proto}//${window.location.host}/ws`);
      const linkedRoot = new URLSearchParams(window.location.search).get('studioRoot');
      if (linkedRoot) socketUrl.searchParams.set('studioRoot', linkedRoot);
      ws = new WebSocket(socketUrl);

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as WsMessage;
          const { projectId, episodeId, sceneId } = activeRef.current;

          if (msg.type === 'project:updated') {
            void refreshSystemOverview();
            void fetchProjects().then((nextList) => {
              setProjects(nextList);
              if (nextList.length === 0) {
                resetToZeroState();
              } else if (projectId && !nextList.some((p) => p.id === projectId)) {
                const nextProj = nextList[0]!;
                setActiveProjectId(nextProj.id);
                setActiveEpisodeId(nextProj.defaultEpisodeId);
                void loadProjectBundle(nextProj.id, nextProj.defaultEpisodeId);
              }
            });
          } else if (
            msg.type === 'bible:updated' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId) {
              void fetchBible(projectId)
                .then((nextBible) => {
                  if (activeRef.current.projectId !== projectId) return;
                  setBible(nextBible);
                })
                .catch(() => undefined);
            }
          } else if (
            (msg.type === 'storyboard:updated' ||
              msg.type === 'media:ingested' ||
              msg.type === 'audio:processed' ||
              msg.type === 'bgm:updated') &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId && (!msg.episodeId || msg.episodeId === episodeId)) {
              void fetchStoryboard(projectId, episodeId).then((updated) => {
                const current = activeRef.current;
                if (current.projectId === projectId && current.episodeId === episodeId) setStoryboard(updated);
              });
              void refreshFocusStatus(projectId);
              if ((msg.type === 'media:ingested' || msg.type === 'bgm:updated') && msg.message) {
                showToast(msg.message);
              }
              if (msg.type === 'media:ingested') {
                setCatchPoolRevision((n) => n + 1);
              }
            }
          } else if (
            msg.type === 'connector:job_updated' ||
            (msg as { type: string }).type === 'catch_pool:updated'
          ) {
            setCatchPoolRevision((n) => n + 1);
            void fetchBridgeStatusApi().then(setBridgeStatus).catch(() => undefined);
          } else if (
            msg.type === 'stage_layout:updated' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId && (!msg.episodeId || msg.episodeId === episodeId) && (!msg.sceneId || msg.sceneId === sceneId)) {
              refreshStage();
            }
          } else if (
            msg.type === 'blueprint:updated' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId && (!msg.episodeId || msg.episodeId === episodeId)) {
              const targetEp = msg.episodeId ?? episodeId;
              void fetchStoryBlueprintApi(projectId, targetEp)
                .then((bp) => {
                  const cur = activeRef.current;
                  if (cur.projectId !== projectId || cur.episodeId !== targetEp) return;
                  setStoryBlueprint(bp);
                  setStoryViewingPhase(bp.currentPhase);
                })
                .catch(() => undefined);
            }
          } else if (
            msg.type === 'queue:updated' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId) {
              void fetchQueue(projectId)
                .then((q) => {
                  if (activeRef.current.projectId !== projectId) return;
                  setQueue(q);
                })
                .catch(() => undefined);
            }
          } else if (msg.type === 'settings:updated') {
            void fetchSettings().then(setSettings);
            if (projectId) {
              void fetchDriveSyncStatusApi(projectId)
                .then((ds) => {
                  if (activeRef.current.projectId !== projectId) return;
                  setDriveSyncStatus(ds);
                })
                .catch(() => undefined);
            }
          } else if (msg.type === 'hardware:updated') {
            void fetchHardware().then(setHardware);
          } else if (msg.type === 'gemini:bridge_status') {
            if (msg.payload) {
              setBridgeStatus(normalizeBridgeStatus(msg.payload));
            } else {
              void fetchBridgeStatusApi().then(setBridgeStatus).catch(() => undefined);
            }
          } else if (msg.type === 'gemini:stream_chunk') {
            if (
              projectId &&
              (!msg.projectId || msg.projectId === projectId) &&
              (!msg.episodeId || msg.episodeId === episodeId)
            ) {
              const payload = msg.payload ?? {};
              const stepNumber =
                typeof payload.stepNumber === 'number' && Number.isFinite(payload.stepNumber)
                  ? payload.stepNumber
                  : 1;
              const markdown = typeof payload.markdown === 'string' ? payload.markdown : '';
              const conversationUrl =
                typeof payload.conversationUrl === 'string' && payload.conversationUrl.trim()
                  ? payload.conversationUrl.trim()
                  : undefined;
              setStreamingCoach({ stepNumber, markdown, conversationUrl });
            }
          } else if (
            msg.type === 'coach:updated' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (projectId && (!msg.episodeId || msg.episodeId === episodeId)) {
              const targetEp = msg.episodeId ?? episodeId;
              void fetchCoachSessionApi(projectId, targetEp)
                .then((nextSession) => {
                  const cur = activeRef.current;
                  if (cur.projectId !== projectId || cur.episodeId !== targetEp) return;
                  setCoachSession(nextSession);
                  if (
                    !nextSession ||
                    (nextSession.initStatus !== 'planning' &&
                      typeof nextSession.streamingStepNumber !== 'number')
                  ) {
                    setStreamingCoach(null);
                  }
                })
                .catch(() => undefined);
            }
          } else if (
            msg.type === 'gemini:turn_done' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (!msg.episodeId || msg.episodeId === episodeId) {
              setStreamingCoach(null);
              if (projectId) {
                const targetEp = msg.episodeId ?? episodeId;
                void fetchCoachSessionApi(projectId, targetEp)
                  .then((nextSession) => {
                    const cur = activeRef.current;
                    if (cur.projectId !== projectId || cur.episodeId !== targetEp) return;
                    setCoachSession(nextSession);
                  })
                  .catch(() => undefined);
              }
            }
          } else if (
            msg.type === 'gemini:turn_error' &&
            (!msg.projectId || msg.projectId === projectId)
          ) {
            if (!msg.episodeId || msg.episodeId === episodeId) {
              setStreamingCoach(null);
              if (projectId) {
                const targetEp = msg.episodeId ?? episodeId;
                void fetchCoachSessionApi(projectId, targetEp)
                  .then((nextSession) => {
                    const cur = activeRef.current;
                    if (cur.projectId !== projectId || cur.episodeId !== targetEp) return;
                    setCoachSession(nextSession);
                  })
                  .catch(() => undefined);
              }
              const errPayload = msg.payload?.error;
              const errMsg =
                typeof errPayload === 'string' && errPayload.trim()
                  ? errPayload.trim()
                  : msg.message?.trim() || '网页 Gemini 响应遇到异常，请重试';
              showToast(errMsg);
            }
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
  }, [loadProjectBundle, refreshFocusStatus, refreshStage, refreshSystemOverview, resetToZeroState, showToast]);

  const handleSelectProject = async (nextProjectId: string): Promise<void> => {
    const found = projects.find((p) => p.id === nextProjectId);
    const epId = found?.defaultEpisodeId ?? 'ep01';
    if (nextProjectId !== activeProjectId) {
      await clearSlotLease();
    }
    setShowLibraryWall(false);
    setActiveProjectId(nextProjectId);
    setActiveEpisodeId(epId);
    setCabinShotId(null);
    await loadProjectBundle(nextProjectId, epId);
  };

  const handleToggleLibraryWall = useCallback(() => {
    runViewTransition('section', () => {
      setShowLibraryWall((prev) => {
        if (!prev) void clearSlotLease();
        return !prev;
      });
    });
  }, [clearSlotLease]);

  const handleOpenProjectFromLibrary = useCallback(
    async (projectId: string, targetTab?: ProjectDiagnosticTargetTab, episodeId?: string): Promise<void> => {
      const found = projects.find((p) => p.id === projectId);
      const epId = episodeId ?? (projectId === activeProjectId ? activeEpisodeId : found?.defaultEpisodeId) ?? 'ep01';
      if (projectId !== activeProjectId) {
        await clearSlotLease();
      }
      runViewTransition('section', () => {
        setShowLibraryWall(false);
        if (targetTab && targetTab !== 'export') {
          setActiveTab(targetTab);
        } else if (!targetTab) {
          setActiveTab('desk');
        }
      });
      if (projectId !== activeProjectId || epId !== activeEpisodeId || !storyboard) {
        setActiveProjectId(projectId);
        setActiveEpisodeId(epId);
        setCabinShotId(null);
        await loadProjectBundle(projectId, epId);
      }
      if (targetTab === 'export') {
        setExportModalOpen(true);
      }
    },
    [activeProjectId, activeEpisodeId, clearSlotLease, loadProjectBundle, projects, storyboard],
  );

  // Bidirectional postMessage sync for embedded Cindy / Antigravity hosts
  useEffect(() => {
    if (!hasAgentChatHost() || window.parent === window) return;

    const onHostMessage = (event: MessageEvent): void => {
      if (event.source !== window.parent) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'stagecut:host_theme') {
        if (data.theme === 'light' || data.theme === 'dark') {
          setTheme(data.theme);
        }
        return;
      }

      if (data.type === 'stagecut:host_navigate') {
        if (data.view === 'library') {
          setShowLibraryWall(true);
          void refreshSystemOverview();
          return;
        }
        const targetProj = typeof data.projectId === 'string' ? data.projectId.trim() : '';
        const targetTabRaw = typeof data.tab === 'string' ? data.tab.trim() : '';
        const validTabs: readonly ProjectDiagnosticTargetTab[] = [
          'story',
          'bible',
          'storyboard',
          'stage3d',
          'queue',
          'export',
        ];
        const targetTab = validTabs.includes(targetTabRaw as ProjectDiagnosticTargetTab)
          ? (targetTabRaw as ProjectDiagnosticTargetTab)
          : undefined;
        if (targetProj) {
          void handleOpenProjectFromLibrary(targetProj, targetTab);
        } else if (targetTab) {
          setShowLibraryWall(false);
          if (targetTab === 'export') {
            setExportModalOpen(true);
          } else {
            setActiveTab(targetTab);
          }
        }
      }
    };

    window.addEventListener('message', onHostMessage);
    return () => window.removeEventListener('message', onHostMessage);
  }, [handleOpenProjectFromLibrary, refreshSystemOverview, setTheme]);

  useEffect(() => {
    if (!hasAgentChatHost() || window.parent === window) return;
    try {
      window.parent.postMessage(
        {
          type: 'stagecut:studio_state_changed',
          projectId: activeProject?.id ?? '',
          projectTitle: activeProject?.title ?? '',
          episodeId: activeEpisodeId,
          shotId: selectedShotId,
          activeTab: showLibraryWall ? 'library' : activeTab,
        },
        '*',
      );
    } catch {
      // Ignore postMessage restriction
    }
  }, [selectedShotId, activeEpisodeId, activeProject?.id, activeProject?.title, activeTab, showLibraryWall]);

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
      isZh
        ? `✓ 画面比例已切换为 ${ASPECT_SPECS[nextRatio].labelZh}`
        : `✓ Aspect ratio switched to ${ASPECT_SPECS[nextRatio].labelEn}`,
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
    setShowLibraryWall(false);
    setActiveTab('story');
    void refreshSystemOverview();
    showToast(t('toastProjectCreated'));
  };

  const handleDeleteProject = async (targetProjectId: string): Promise<void> => {
    const target = projects.find((p) => p.id === targetProjectId);
    await deleteProjectApi(targetProjectId);
    const nextList = await fetchProjects();
    setProjects(nextList);
    if (nextList.length === 0) {
      resetToZeroState();
    } else if (targetProjectId === activeProjectId) {
      await clearSlotLease();
      const nextProj = nextList[0]!;
      setActiveProjectId(nextProj.id);
      setActiveEpisodeId(nextProj.defaultEpisodeId);
      await loadProjectBundle(nextProj.id, nextProj.defaultEpisodeId);
    }
    void refreshSystemOverview();
    showToast(
      isZh
        ? `✓ 已删除剧集《${target?.title ?? targetProjectId}》`
        : `✓ Deleted project "${target?.title ?? targetProjectId}"`,
    );
  };

  const handleSaveBible = async (nextBible: SeriesBible): Promise<void> => {
    const targetProjectId = activeProjectId;
    if (!targetProjectId) return;
    const saved = await saveBibleApi(targetProjectId, nextBible);
    if (activeRef.current.projectId !== targetProjectId) return;
    setBible(saved);
  };

  const handleSaveStoryboard = async (nextSb: Storyboard): Promise<void> => {
    const targetProjectId = activeProjectId;
    const targetEpisodeId = activeEpisodeId;
    if (!targetProjectId) return;
    const saved = await saveStoryboardApi(targetProjectId, targetEpisodeId, nextSb);
    if (
      activeRef.current.projectId !== targetProjectId ||
      activeRef.current.episodeId !== targetEpisodeId
    ) {
      return;
    }
    setStoryboard(saved);
  };

  const handleUpdateSingleShot = async (nextShot: ShotItem): Promise<void> => {
    const latestStoryboard = storyboardRef.current;
    if (!latestStoryboard || !activeProjectId) return;
    const nextSb: Storyboard = {
      ...latestStoryboard,
      shots: latestStoryboard.shots.map((s) => (s.id === nextShot.id ? nextShot : s)),
    };
    await handleSaveStoryboard(nextSb);
  };

  const handleBatchUpdateShots = async (updatedShots: readonly ShotItem[]): Promise<void> => {
    const latestStoryboard = storyboardRef.current;
    if (!latestStoryboard || !activeProjectId || updatedShots.length === 0) return;
    const byId = new Map(updatedShots.map((s) => [s.id, s]));
    const nextSb: Storyboard = {
      ...latestStoryboard,
      // Merge ONLY 3D blockout & camera fields onto the freshest shot objects so concurrent
      // WS-ingested keyframes, videos, and audio tracks on any shot are never overwritten.
      shots: latestStoryboard.shots.map((current) => {
        const patch = byId.get(current.id);
        if (!patch) return current;
        const nextStatus =
          !current.status || current.status === 'planned' ? patch.status : current.status;
        return {
          ...current,
          interpolationMode: patch.interpolationMode,
          focalLengthMm: patch.focalLengthMm,
          cameraPreset: patch.cameraPreset,
          cameraRigA: patch.cameraRigA,
          cameraRigB: patch.cameraRigB ?? current.cameraRigB,
          blockoutAPath: patch.blockoutAPath ?? current.blockoutAPath,
          blockoutBPath: patch.blockoutBPath ?? current.blockoutBPath,
          status: nextStatus,
        };
      }),
    };
    await handleSaveStoryboard(nextSb);
  };

  const handleSaveStageLayout = async (nextLayout: StageLayout): Promise<void> => {
    if (!activeProjectId) return;
    const targetSceneId = nextLayout.sceneId || activeSceneId || 'sc01';
    await saveStageLayoutApi(
      activeProjectId,
      activeEpisodeId,
      targetSceneId,
      nextLayout,
    );
    const current = activeRef.current;
    if (current.projectId === activeProjectId && current.episodeId === activeEpisodeId && current.sceneId === targetSceneId) refreshStage();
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

  const effectiveStylePrompt = (() => {
    const stock = storyBlueprint?.filmStockPrompt?.trim() ?? '';
    const base = activeProject?.stylePrompt?.trim() ?? '';
    if (stock && base && !base.toLowerCase().includes(stock.toLowerCase())) {
      return `${stock}, ${base}`;
    }
    return stock || base;
  })();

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
      stylePrompt: effectiveStylePrompt,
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
      effectiveStylePrompt,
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
      isZh
        ? `✓ 已复制拍片提示词，下载视频后将自动归入镜头 ${shot.id}`
        : `✓ Prompt copied! Next downloaded video will auto-import into ${shot.id}`,
    );
  };

  const handleClearFocusShot = async (): Promise<void> => {
    await clearIngestFocusApi().catch(() => undefined);
    setFocusedShotId(null);
  };

  const handleRefreshHardware = async (): Promise<void> => {
    const refreshed = await fetchHardware(true);
    setHardware(refreshed);
    setHwRefreshedOk(true);
    window.setTimeout(() => setHwRefreshedOk(false), 1800);
  };

  const handleRefreshBridgeStatus = async (): Promise<void> => {
    try {
      const next = await fetchBridgeStatusApi();
      setBridgeStatus(next);
    } catch {
      // Ignore transient poll errors
    }
  };

  const handleOpenGeminiTab = async (conversationUrl?: string): Promise<void> => {
    try {
      const res = await openGeminiWebTabApi(conversationUrl);
      if (!res.ok) {
        window.open(
          res.tabUrl || conversationUrl || 'https://gemini.google.com/app',
          '_blank',
          'noopener,noreferrer',
        );
      }
      await handleRefreshBridgeStatus();
    } catch {
      window.open(
        conversationUrl || 'https://gemini.google.com/app',
        '_blank',
        'noopener,noreferrer',
      );
    }
  };

  const handleSyncToGoogleDrive = async (): Promise<void> => {
    if (!activeProject || driveSyncBusy) return;
    setDriveSyncBusy(true);
    try {
      const res = await syncProjectToDriveApi(activeProject.id);
      const nextStatus = await fetchDriveSyncStatusApi(activeProject.id).catch(() => null);
      if (nextStatus) {
        setDriveSyncStatus(nextStatus);
      } else {
        setDriveSyncStatus((prev) => ({
          available: true,
          driveRootDir: prev?.driveRootDir ?? '',
          projectTargetDir: res.targetDir,
          colabDrivePath: res.colabDrivePath ?? prev?.colabDrivePath,
          existsOnDrive: true,
          lastSyncedAt: res.syncedAt,
        }));
      }

      if (res.pulledCount > 0 || res.registeredCount > 0) {
        const [nextBible, nextSb] = await Promise.all([
          fetchBible(activeProject.id).catch(() => null),
          fetchStoryboard(activeProject.id, activeEpisodeId).catch(() => null),
        ]);
        if (nextBible) setBible(nextBible);
        if (nextSb) setStoryboard(nextSb);
      }

      setDriveSyncedFlash(true);
      if (driveFlashTimerRef.current !== null) {
        window.clearTimeout(driveFlashTimerRef.current);
      }
      driveFlashTimerRef.current = window.setTimeout(() => {
        setDriveSyncedFlash(false);
      }, 3000);

      const summary = isZh
        ? `已同步至 G 盘（推送 ${res.pushedCount} 个、拉回 ${res.pulledCount} 个文件）`
        : `Synced to Google Drive (pushed ${res.pushedCount}, pulled ${res.pulledCount} files)`;
      const registered = res.registeredCount ? (isZh ? `，${res.registeredCount} 个素材已归入镜头` : `, ${res.registeredCount} assets assigned to shots`) : '';
      const issue = res.receiptErrors?.[0];
      showToast(summary + registered + (issue ? (isZh ? `。有回执未登记：${issue}` : `. Unregistered delivery: ${issue}`) : ''));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(isZh ? `同步到 G 盘失败：${msg}` : `Google Drive sync failed: ${msg}`);
    } finally {
      setDriveSyncBusy(false);
    }
  };

  const handleOpenGoogleDriveFolder = async (): Promise<void> => {
    if (!activeProject) return;
    try {
      const res = await openProjectDriveFolderApi(activeProject.id);
      void fetchDriveSyncStatusApi(activeProject.id)
        .then(setDriveSyncStatus)
        .catch(() => undefined);
      showToast(isZh ? `已打开文件夹：${res.targetDir}` : `Opened folder: ${res.targetDir}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(isZh ? `打开 G 盘目录失败：${msg}` : `Failed to open Drive folder: ${msg}`);
    }
  };

  const pendingQueueCount =
    queue?.tasks.filter((task) => task.status === 'pending' || task.status === 'processing')
      .length ?? 0;

  const cabinShot: ShotItem | null =
    cabinShotId && storyboard ? (storyboard.shots.find((s) => s.id === cabinShotId) ?? null) : null;

  const handleSelectWorkspaceTab = useCallback(
    (nextTab: WorkspaceTab) => {
      if (nextTab === activeTab) return;
      runViewTransition('section', () => {
        setActiveTab(nextTab);
      });
    },
    [activeTab],
  );

  const handleSelectGate = useCallback(
    (nextGate: ProducerGateId) => {
      runViewTransition('section', () => {
        setShowLibraryWall(false);
        setActiveTab('desk');
        setActiveGate(nextGate);
      });
      if (typeof window !== 'undefined' && window.innerWidth <= 1560) {
        if (nextGate === 'gate3_dailies') {
          setRightPanelOpen(false);
        } else if (rightPanelUserOverrideRef.current !== false) {
          setRightPanelOpen(true);
        }
      }
    },
    [],
  );

  const handleDeskCenterModeChange = useCallback((mode: 'overview' | 'monitor') => {
    if (typeof window === 'undefined' || window.innerWidth > 1560) return;
    if (mode === 'monitor') {
      setRightPanelOpen(false);
    } else if (rightPanelUserOverrideRef.current !== false) {
      setRightPanelOpen(true);
    }
  }, []);

  const isV3DeskActive = Boolean(
    bootstrap.status === 'ready' && activeProject && !showLibraryWall && activeTab === 'desk',
  );

  return (
    <div className={`sc-app${isV3DeskActive ? ' sc-app--v3-desk' : ''}`}>
      <HeaderBar
        projects={projects}
        activeProject={bootstrap.status === 'ready' ? activeProject : null}
        workspaceReady={bootstrap.status === 'ready'}
        activeEpisodeId={activeEpisodeId}
        activeTab={activeTab}
        activeGate={activeGate}
        gatesSummary={gatesSummary}
        rightPanelOpen={rightPanelOpen}
        showLibraryWall={showLibraryWall}
        pendingQueueCount={pendingQueueCount}
        focusedShotId={focusedShotId}
        hardware={hardware}
        bridgeStatus={bridgeStatus}
        driveSyncStatus={driveSyncStatus}
        driveSyncBusy={driveSyncBusy}
        driveSyncedFlash={driveSyncedFlash}
        onToggleLibraryWall={handleToggleLibraryWall}
        onSelectProject={(id) => void handleSelectProject(id)}
        onSelectEpisode={(ep) => void handleSelectEpisode(ep)}
        onChangeAspectRatio={(ratio) => void handleChangeAspectRatio(ratio)}
        onSelectTab={handleSelectWorkspaceTab}
        onSelectGate={handleSelectGate}
        onToggleRightPanel={() => {
          setRightPanelOpen((open) => {
            const next = !open;
            rightPanelUserOverrideRef.current = next;
            return next;
          });
        }}
        onClearFocusShot={() => void handleClearFocusShot()}
        onOpenNewProject={() => setNewProjOpen(true)}
        onOpenWorkshop={() => setWorkshopModalOpen(true)}
        onSyncToGoogleDrive={() => handleSyncToGoogleDrive()}
        onOpenGoogleDriveFolder={() => handleOpenGoogleDriveFolder()}
        onOpenExport={() => setExportModalOpen(true)}
        onOpenSettings={() => setSettingsModalOpen(true)}
        onOpenHardware={() => setHwModalOpen(true)}
        onOpenBridgeModal={() => setBridgeModalOpen(true)}
      />

      <main
        key={showLibraryWall ? 'library' : 'workspace'}
        className={`sc-main${activeProject && !showLibraryWall ? ' sc-main--workspace' : ''}${
          isV3DeskActive ? ' sc-main--v3-desk' : ''
        }`}
      >
        {bootstrap.status !== 'ready' ? (
          <section className="sc-workspace-notice" role="status">
            {bootstrap.status === 'failed' ? (
              <>
                <strong>{isZh ? '工作台暂时无法打开' : 'The workspace could not load'}</strong>
                <small>{bootstrap.message}</small>
                <button
                  type="button" className="sc-btn" onClick={() => {
                    setBootstrap({ status: 'loading' });
                    setBootstrapAttempt((attempt) => attempt + 1);
                  }}
                >
                  {isZh ? '重新加载工作台' : 'Reload workspace'}
                </button>
              </>
            ) : (isZh ? '正在打开工作台…' : 'Opening workspace…')}
          </section>
        ) : showLibraryWall ? (
          <LibraryWallView
            overview={systemOverview}
            loading={overviewLoading}
            error={overviewError}
            activeProjectId={activeProjectId}
            hardware={hardware}
            bridgeStatus={bridgeStatus}
            onRefresh={refreshSystemOverview}
            onOpenProject={(projectId, targetTab, episodeId) => {
              void handleOpenProjectFromLibrary(projectId, targetTab, episodeId).catch((error) => showToast(String(error)));
            }}
            onOpenNewProject={() => setNewProjOpen(true)}
            onOpenLaunchpad={() => {
              runViewTransition('section', () => {
                setShowLibraryWall(false);
                resetToZeroState();
              });
            }}
            onOpenBridgeModal={() => setBridgeModalOpen(true)}
            onOpenHardwareModal={() => setHwModalOpen(true)}
            onOpenSettingsModal={() => setSettingsModalOpen(true)}
            onDeleteProject={(id) => handleDeleteProject(id)}
            onNotify={showToast}
          />
        ) : (
        <div
          className={`sc-workspace-panel${isV3DeskActive ? ' sc-workspace-panel--v3' : ''}`}
          role={activeProject ? 'tabpanel' : undefined}
          id="sc-workspace-panel"
          aria-labelledby={activeProject ? `sc-workspace-${activeTab}` : undefined}
        >
        {/* Contextual Return Breadcrumb on Secondary Tabs (UX Rule 2 & 8: never get lost) */}
        {activeProject && activeTab !== 'desk' ? (
          <section
            className="sc-context-crumb"
            aria-label={isZh ? '主工作台导航提示' : 'Workspace Breadcrumb'}
          >
            <button
              type="button"
              className="sc-context-crumb__back"
              onClick={() => handleSelectWorkspaceTab('desk')}
            >
              <ArrowLeft size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>
                {isZh ? '返回三门禁主工作台' : 'Back to 3-Gate Desk'}
              </span>
            </button>

            <div className="sc-context-crumb__meta">
              {storyBlueprint ? (
                <>
                  <span className="sc-badge sc-badge--tier1">
                    {getPhaseMeta(storyBlueprint.currentPhase, isZh).shortTitle}
                  </span>
                </>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* StageCut v3 Default Centerpiece: A+C Single-Screen 3-Gate Director Desk */}
        {activeProject && activeTab === 'desk' ? (
          <DirectorDeskV3
            projectId={activeProject.id}
            episodeId={activeEpisodeId}
            aspectRatio={activeProject.aspectRatio}
            stylePrompt={effectiveStylePrompt}
            activeGate={activeGate}
            gatesSummary={gatesSummary}
            bible={bible}
            storyboard={storyboard}
            stageLayout={stageLayout}
            stageError={stageError}
            selectedShotId={selectedShotId}
            bridgeStatus={bridgeStatus}
            activeLease={activeSlotLease}
            pendingLeaseDraft={pendingLeaseDraft}
            catchPoolRevision={catchPoolRevision}
            driveSyncStatus={driveSyncStatus}
            driveSyncBusy={driveSyncBusy}
            rightPanelOpen={rightPanelOpen}
            onCenterModeChange={handleDeskCenterModeChange}
            onSelectGate={handleSelectGate}
            onSelectShot={setSelectedShotId}
            onFocusSlot={handleFocusSlot}
            onClearLease={clearSlotLease}
            onSaveBible={handleSaveBible}
            onEnqueueTask={handleEnqueueTask}
            onSaveStageLayout={handleSaveStageLayout}
            onRetryStage={refreshStage}
            onUpdateShot={handleUpdateSingleShot}
            onBatchUpdateShots={handleBatchUpdateShots}
            onStoryboardReplaced={setStoryboard}
            onOpenShotCabin={(shot, initialTab) => {
              setSelectedShotId(shot.id);
              setCabinInitialTab(initialTab);
              setCabinShotId(shot.id);
            }}
            onOpenStoryStudio={() => handleSelectWorkspaceTab('story')}
            onOpenStoryboardFull={() => handleSelectWorkspaceTab('storyboard')}
            onOpenStage3DFullscreen={() => handleSelectWorkspaceTab('stage3d')}
            onOpenWorkshop={() => setWorkshopModalOpen(true)}
            onOpenBridgeModal={() => setBridgeModalOpen(true)}
            onSyncDrive={() => handleSyncToGoogleDrive()}
            onClonedRemoteProject={async (clonedId) => {
              const list = await fetchProjects();
              setProjects(list);
              const found = list.find((p) => p.id === clonedId);
              const epId = found?.defaultEpisodeId ?? 'ep01';
              await clearSlotLease();
              setActiveProjectId(clonedId);
              setActiveEpisodeId(epId);
              await loadProjectBundle(clonedId, epId);
            }}
            onRefreshAssets={async () => {
              const [nextBible, nextSb] = await Promise.all([
                fetchBible(activeProject.id).catch(() => null),
                fetchStoryboard(activeProject.id, activeEpisodeId).catch(() => null),
              ]);
              if (nextBible) setBible(nextBible);
              if (nextSb) setStoryboard(nextSb);
            }}
            onNotify={showToast}
          />
        ) : null}

        {/* Zero-Project Apple Story Launchpad OR Full Story Studio Secondary View */}
        {activeTab === 'story' || !activeProject ? (
          <>
            <StoryStudioView
              isLaunchpad={!activeProject}
              projectId={activeProject?.id ?? ''}
              episodeId={activeEpisodeId}
              aspectRatio={activeProject?.aspectRatio ?? '9:16'}
              fps={activeProject?.fps ?? 24}
              stylePrompt={activeProject?.stylePrompt ?? ''}
              blueprint={activeProject ? storyBlueprint : null}
              bible={bible}
              storyboard={storyboard}
              stageLayout={stageLayout}
              queue={queue}
              focusedShotId={focusedShotId}
              bridgeStatus={bridgeStatus}
              coachSession={coachSession}
              streamingCoach={streamingCoach}
              driveSyncStatus={driveSyncStatus}
              driveSyncBusy={driveSyncBusy}
              driveSyncedFlash={driveSyncedFlash}
              onSyncToGoogleDrive={() => handleSyncToGoogleDrive()}
              onOpenGoogleDriveFolder={() => handleOpenGoogleDriveFolder()}
              onCoachSessionChange={(next) => {
                if (
                  next &&
                  (next.projectId !== activeRef.current.projectId ||
                    next.episodeId !== activeRef.current.episodeId)
                ) {
                  return;
                }
                setCoachSession(next);
                if (!next || typeof next.streamingStepNumber !== 'number') {
                  setStreamingCoach(null);
                }
              }}
              onOpenBridgeModal={() => setBridgeModalOpen(true)}
              onOpenGeminiTab={handleOpenGeminiTab}
              onStudioModeChange={setStoryStudioMode}
              onCreateProjectFromLaunchpad={async (params) => createProjectApi(params)}
              onLaunchpadCoachStarted={(createdProj, stepNumber) => {
                setProjects((prev) =>
                  prev.some((p) => p.id === createdProj.id) ? prev : [createdProj, ...prev],
                );
                setActiveProjectId(createdProj.id);
                setActiveEpisodeId(createdProj.defaultEpisodeId);
                setActiveTab('story');
                setCoachSession(null);
                setStreamingCoach({ stepNumber, markdown: '' });
              }}
              onLaunchpadCoachRollback={async (orphanProjectId) => {
                setStreamingCoach(null);
                setCoachSession(null);
                setActiveProjectId('');
                setActiveEpisodeId('ep01');
                try {
                  await deleteProjectApi(orphanProjectId, { onlyIfEmpty: true });
                  setProjects((prev) => prev.filter((p) => p.id !== orphanProjectId));
                } catch {
                  // Project already has committed data (409) or already removed — never drop it from UI list
                  const refreshed = await fetchProjects().catch(() => null);
                  if (refreshed) setProjects(refreshed);
                }
              }}
              onLaunchpadCoachReady={async (createdProj, createdCoach) => {
                const epId = createdProj.defaultEpisodeId;
                const [projList, bibleData, sbData, queueData, bpData, driveData] = await Promise.all([
                  fetchProjects().catch(() => null),
                  fetchBible(createdProj.id).catch(() => null),
                  fetchStoryboard(createdProj.id, epId).catch(() => null),
                  fetchQueue(createdProj.id).catch(() => null),
                  fetchStoryBlueprintApi(createdProj.id, epId).catch(() => null),
                  fetchDriveSyncStatusApi(createdProj.id).catch(() => null),
                ]);

                if (projList) {
                  setProjects(projList);
                } else {
                  setProjects((prev) =>
                    prev.some((p) => p.id === createdProj.id) ? prev : [createdProj, ...prev],
                  );
                }
                setActiveProjectId(createdProj.id);
                setActiveEpisodeId(epId);
                setActiveTab('story');
                if (bibleData) setBible(bibleData);
                if (sbData) {
                  const firstShot = sbData.shots[0] ?? null;
                  const scId = firstShot?.sceneId ?? sbData.scenes[0]?.id ?? 'sc01';
                  setStoryboard(sbData);
                  setFallbackSceneId(scId);
                  setSelectedShotId(firstShot?.id ?? null);
                }
                if (queueData) setQueue(queueData);
                setCoachSession(createdCoach);
                if (createdCoach.initStatus === 'planning') {
                  setStreamingCoach((prev) =>
                    prev ?? {
                      stepNumber: createdCoach.streamingStepNumber ?? 1,
                      markdown: createdCoach.streamingMarkdown ?? '',
                      conversationUrl: createdCoach.conversationUrl,
                    },
                  );
                } else {
                  setStreamingCoach(null);
                }
                setDriveSyncStatus(driveData);
                if (bpData) {
                  setStoryBlueprint(bpData);
                  setStoryViewingPhase(bpData.currentPhase);
                }
              }}
              onLaunchpadReady={async (createdProj, createdBp) => {
                const epId = createdProj.defaultEpisodeId;
                const [projList, bibleData, sbData, queueData, driveData] = await Promise.all([
                  fetchProjects().catch(() => null),
                  fetchBible(createdProj.id).catch(() => null),
                  fetchStoryboard(createdProj.id, epId).catch(() => null),
                  fetchQueue(createdProj.id).catch(() => null),
                  fetchDriveSyncStatusApi(createdProj.id).catch(() => null),
                ]);

                if (projList) {
                  setProjects(projList);
                } else {
                  setProjects((prev) =>
                    prev.some((p) => p.id === createdProj.id) ? prev : [createdProj, ...prev],
                  );
                }
                setActiveProjectId(createdProj.id);
                setActiveEpisodeId(epId);
                setActiveTab('story');
                if (bibleData) setBible(bibleData);
                if (sbData) {
                  const firstShot = sbData.shots[0] ?? null;
                  const scId = firstShot?.sceneId ?? sbData.scenes[0]?.id ?? 'sc01';
                  setStoryboard(sbData);
                  setFallbackSceneId(scId);
                  setSelectedShotId(firstShot?.id ?? null);
                }
                if (queueData) setQueue(queueData);
                setStoryBlueprint(createdBp);
                setStoryViewingPhase(createdBp.currentPhase);
                setDriveSyncStatus(driveData);
              }}
              onBlueprintChange={setStoryBlueprint}
              onAdvanceCompleted={(res) => {
                setStoryBlueprint(res.blueprint);
                setStoryViewingPhase(res.blueprint.currentPhase);
                setBible(res.bible);
                setStoryboard(res.storyboard);
                refreshStage();
                const firstShot = res.storyboard.shots[0] ?? null;
                if (firstShot) {
                  setSelectedShotId(firstShot.id);
                  setFallbackSceneId(firstShot.sceneId);
                }
              }}
              onSyncBeatCompleted={(res) => {
                setStoryBlueprint(res.blueprint);
                setStoryboard(res.storyboard);
              }}
              onShotUpdated={(nextShot) => {
                setStoryboard((prev) =>
                  prev
                    ? {
                        ...prev,
                        shots: prev.shots.map((s) => (s.id === nextShot.id ? nextShot : s)),
                      }
                    : prev,
                );
              }}
              onQueueUpdated={setQueue}
              onFocusShotChange={setFocusedShotId}
              onOpenShotCabin={(shot, initialTab) => {
                setSelectedShotId(shot.id);
                setCabinInitialTab(initialTab);
                setCabinShotId(shot.id);
              }}
              onJumpToTab={setActiveTab}
              onOpenExportModal={() => setExportModalOpen(true)}
              onViewingPhaseChange={setStoryViewingPhase}
              onNotify={showToast}
            />
          </>
        ) : null}

        {/* Secondary View: Full Storyboard Kanban */}
        {activeTab === 'storyboard' && activeProject ? (
          <StoryboardView
            projectId={activeProject.id}
            episodeId={activeEpisodeId}
            aspectRatio={activeProject.aspectRatio}
            stylePrompt={effectiveStylePrompt}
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
              setCabinInitialTab(initialTab);
              setCabinShotId(shot.id);
            }}
            onOpenStage3D={(sceneId, shotId) => {
              setFallbackSceneId(sceneId);
              setSelectedShotId(shotId ?? null);
              setActiveTab('stage3d');
            }}
            renderStage3D={(ctx) => <StageViewport {...ctx} />}
            onNotify={showToast}
          />
        ) : null}

        {/* M1 Core View: Anti-Continuity Series Bible */}
        {activeTab === 'bible' && activeProject ? (
          <SeriesBibleView
            projectId={activeProject.id}
            aspectRatio={activeProject.aspectRatio}
            stylePrompt={effectiveStylePrompt}
            bible={bible}
            onSaveBible={handleSaveBible}
            onEnqueueTask={handleEnqueueTask}
            onNotify={showToast}
          />
        ) : null}

        {/* M3 Core View: Dual-Screen React Three Fiber 3D Director Stage */}
        {activeTab === 'stage3d' && activeProject ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {storyboard ? (
              <div className="sc-section-bar" style={{ padding: '10px 14px' }}>
                <span style={{ fontWeight: 600, fontSize: 13 }}>
                  {activeScene?.title ?? activeSceneId}{activeStageShot ? ` / #${activeStageShot.index} ${activeStageShot.title || activeStageShot.id}` : ''}
                </span>
                <div className="sc-segmented" style={{ flexWrap: 'wrap' }}>
                  {storyboard.shots.map((sh) => {
                    const cleanShotTitle =
                      (sh.title ?? sh.id).replace(/\s*\d+\s*mm$/i, '').trim() || sh.id;
                    return (
                      <button
                        key={sh.id}
                        type="button"
                        className={`sc-segmented__btn${
                          sh.id === activeStageShot?.id ? ' sc-segmented__btn--active' : ''
                        }`}
                        aria-pressed={sh.id === activeStageShot?.id}
                        onClick={() => setSelectedShotId(sh.id)}
                      >
                        <span>
                          #{sh.index} {cleanShotTitle} ·
                        </span>
                        <ShotLensLabel projectId={activeProject.id} episodeId={activeEpisodeId} shot={sh} isZh={isZh} />
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {activeStageShot && stageLayout ? <StageViewport
              key={stageKey}
              projectId={activeProject.id}
              episodeId={activeEpisodeId}
              aspectRatio={activeProject.aspectRatio}
              bible={bible}
              shot={activeStageShot}
              sceneShots={storyboard?.shots.filter((s) => s.sceneId === activeSceneId)}
              stageLayout={stageLayout}
              onSaveStageLayout={handleSaveStageLayout}
              onUpdateShot={handleUpdateSingleShot}
              onBatchUpdateShots={handleBatchUpdateShots}
              onNotify={showToast}
            /> : (
              <div className="sc-workspace-notice" role="status">
                {stageError ? <>
                  <strong>{isZh ? '场景布景加载失败' : 'Scene layout could not load'}</strong>
                  <small>{stageError}</small>
                  <button className="sc-btn" type="button" onClick={refreshStage}>{isZh ? '重试' : 'Retry'}</button>
                </> : storyboard && !activeStageShot ? (
                  isZh ? '本场还没有镜头，请在分镜看台添加镜头。' : 'Add a shot to this scene in the storyboard.'
                ) : (isZh ? '正在加载本场布景…' : 'Loading scene layout…')}
              </div>
            )}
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

        {/* Persistent V1/A1/A2/A3 Multi-Track Timeline Dock (always mounted, cleanly in-flow below v3 stage) */}
        {activeProject ? (
          <div className={isV3DeskActive ? 'sc-v3-timeline-slot' : undefined}>
            <TimelineDock
              projectId={activeProject.id}
              episodeId={activeEpisodeId}
              aspectRatio={activeProject.aspectRatio}
              fps={activeProject.fps}
              bible={bible}
              storyboard={storyboard}
              selectedShotId={selectedShotId}
              onSelectShot={(shotId) => {
                setSelectedShotId(shotId);
                const target = storyboard?.shots.find((s) => s.id === shotId);
                if (target) {
                  handleFocusSlot(
                    activeGate === 'gate3_dailies'
                      ? { kind: 'shot_video', shot: target }
                      : { kind: 'shot_keyframe_a', shot: target, gate: 'gate2_animatic' },
                  );
                }
              }}
              onOpenShotCabin={(shot) => {
                setSelectedShotId(shot.id);
                setCabinInitialTab('candidates');
                setCabinShotId(shot.id);
              }}
              onSaveStoryboard={handleSaveStoryboard}
              onNotify={showToast}
            />
          </div>
        ) : null}
        </div>
        )}
      </main>

      <div
        className="sc-toast" role="status" aria-live="polite" aria-atomic="true"
        data-visible={toastVisible}
        onTransitionEnd={(event) => {
          if (!toastVisible && event.propertyName === 'opacity') setToast('');
        }}
      >
        {toast}
      </div>

      {/* Shared Shot Refinement Cabin Modal (accessible from both StoryboardView & TimelineDock) */}
      {activeProject ? (
        <ShotRefinementCabin
          open={cabinShot !== null}
          projectId={activeProject.id}
          episodeId={activeEpisodeId}
          aspectRatio={activeProject.aspectRatio}
          stylePrompt={effectiveStylePrompt}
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
            setFallbackSceneId(sceneId);
            setSelectedShotId(shotId);
            setActiveTab('stage3d');
          }}
          renderStage3D={(ctx) => <StageViewport {...ctx} />}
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
              disabled={!newProjTitle.trim()}
              onClick={() => void handleCreateProject()}
            >
              <Film size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{t('btnCreate')}</span>
            </button>
          </>
        }
      >
        <label className="sc-field">
          <span className="sc-field__label">{t('fieldProjectTitle')} *</span>
          <input
            className="sc-input"
            autoFocus
            value={newProjTitle}
            onChange={(e) => setNewProjTitle(e.target.value)}
            placeholder={isZh ? '例如：《雾港追踪：第一季》' : 'e.g., Harbor Fog: Season 1'}
          />
        </label>

        <div className="sc-field">
          <span className="sc-field__label">{t('fieldAspectRatio')}</span>
          <SegmentedControl
            fullWidth
            ariaLabel={t('fieldAspectRatio')}
            value={newProjAspect}
            onChange={(val) => setNewProjAspect(val)}
            options={[
              {
                value: '9:16',
                label: isZh ? '9:16 竖屏短剧' : '9:16 Vertical',
                title: isZh ? '9:16 竖屏短剧（手机全屏）' : '9:16 Vertical Short Drama',
              },
              {
                value: '16:9',
                label: isZh ? '16:9 横屏高清' : '16:9 Wide HD',
                title: isZh ? '16:9 横屏短片（标准高清）' : '16:9 Widescreen HD',
              },
              {
                value: '2.39:1',
                label: isZh ? '2.39:1 宽银幕' : '2.39:1 Scope',
                title: isZh ? '2.39:1 电影宽银幕' : '2.39:1 Cinema Scope',
              },
            ]}
          />
        </div>

        <label className="sc-field">
          <span className="sc-field__label">{t('fieldProjectSynopsis')}</span>
          <textarea
            className="sc-textarea"
            value={newProjSynopsis}
            onChange={(e) => setNewProjSynopsis(e.target.value)}
            placeholder={
              isZh
                ? '用一两句话记下本剧的核心人物与冲突，方便后续 AI 写剧本时自动对齐……'
                : 'Briefly describe the core premise and conflict...'
            }
          />
        </label>

        <details className="sc-disclosure">
          <summary>
            {isZh ? '自定义视觉风格（选填）' : 'Customize Visual Style (Optional)'}
          </summary>
          <label className="sc-field" style={{ marginTop: 10 }}>
            <span className="sc-field__label">{t('fieldStylePrompt')}</span>
            <textarea
              className="sc-textarea"
              value={newProjStyle}
              onChange={(e) => setNewProjStyle(e.target.value)}
            />
          </label>
        </details>
      </ModalDialog>

      {/* Hardware Details Modal (Power-User Inspection behind Clean Header Pill) */}
      <ModalDialog
        open={hwModalOpen}
        title={t('modalHardwareTitle')}
        onClose={() => setHwModalOpen(false)}
        closeLabel={t('btnClose')}
        footer={
          <>
            <button
              type="button"
              className={`sc-btn${hwRefreshedOk ? ' sc-btn--success' : ''}`}
              onClick={() => void handleRefreshHardware()}
            >
              {hwRefreshedOk ? (
                <Check size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {hwRefreshedOk
                  ? isZh
                    ? '已刷新状态'
                    : 'Refreshed'
                  : t('btnRefreshHw')}
              </span>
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="sc-prompt-box">
              {isZh ? hardware.summaryZh : hardware.summaryEn}
            </div>
            <div className="sc-grid-2">
              <div className="sc-variant-card">
                <span className="sc-field__label">
                  {isZh ? '本机显卡型号' : 'Graphics Card'}
                </span>
                <strong>
                  {hardware.gpuName} ({hardware.computeBackend.toUpperCase()})
                </strong>
                <span className="sc-tabular" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {hardware.vramMb > 0
                    ? `${isZh ? '显存' : 'VRAM'}: ${(hardware.vramMb / 1024).toFixed(1)} GB (${hardware.vramMb} MiB)`
                    : isZh
                      ? '系统共享显存'
                      : 'Unified / Shared Memory'}
                  {hardware.cudaArch ? ` · ${hardware.cudaArch}` : ''}
                </span>
              </div>
              <div className="sc-variant-card">
                <span className="sc-field__label">
                  {isZh ? '视频导出硬件编码' : 'Video Export Acceleration'}
                </span>
                <strong>
                  {hardware.ffmpegAvailable
                    ? `${hardware.gpuName} · ${hardware.preferredEncoder}`
                    : isZh
                      ? '未检测到系统 FFmpeg'
                      : 'System FFmpeg Not Found'}
                </strong>
                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {hardware.ffmpegAvailable
                    ? `${isZh ? '可用编码器：' : 'Available: '}${hardware.availableEncoders.join(', ') || 'libx264'}`
                    : isZh
                      ? '剪映草稿与 FCPXML 导出无需 FFmpeg；如需合成粗剪 MP4，请在终端运行 winget install Gyan.FFmpeg 后点击刷新。'
                      : 'JianYing & FCPXML exports work without FFmpeg; install FFmpeg (winget install Gyan.FFmpeg) to enable MP4 rough-cut rendering.'}
                </span>
                {!hardware.ffmpegAvailable ? (
                  <div style={{ marginTop: 8, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm"
                      onClick={() => {
                        void navigator.clipboard?.writeText('winget install Gyan.FFmpeg');
                        showToast(isZh ? '已复制命令：winget install Gyan.FFmpeg' : 'Copied winget install Gyan.FFmpeg');
                      }}
                    >
                      <span>{isZh ? '复制 Windows 一键安装命令' : 'Copy winget install'}</span>
                    </button>
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm sc-btn--ghost"
                      onClick={() => openExternalUrl('https://www.gyan.dev/ffmpeg/builds/')}
                    >
                      <span>{isZh ? '打开 FFmpeg 官方下载页' : 'Open FFmpeg Download'}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
      </ModalDialog>

      {/* M4 Settings Modal */}
      <SettingsModal
        open={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        hardware={hardware}
        settings={settings}
        activeProject={activeProject}
        onDeleteProject={(id) => handleDeleteProject(id)}
        onSaveSettings={(saved) => {
          setSettings(saved);
          if (activeProjectId) {
            void fetchDriveSyncStatusApi(activeProjectId)
              .then(setDriveSyncStatus)
              .catch(() => undefined);
          }
        }}
        onRefreshHardware={handleRefreshHardware}
        onNotify={showToast}
      />

      {/* M5 Exporters Modal */}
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

      {/* M5 Dual-Entry Script Workshop Modal */}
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

      {/* Web Gemini Browser Bridge 10-Second Setup & Status Modal */}
      <GeminiBridgeModal
        open={bridgeModalOpen}
        bridgeStatus={bridgeStatus}
        onClose={() => setBridgeModalOpen(false)}
        onRefreshStatus={handleRefreshBridgeStatus}
        onOpenGeminiTab={handleOpenGeminiTab}
        onNotify={showToast}
      />
    </div>
  );
};

export const App: React.FC = () => (
  <ThemeProvider>
    <I18nProvider>
      <ImageZoomProvider>
        <StudioShell />
      </ImageZoomProvider>
    </I18nProvider>
  </ThemeProvider>
);

export default App;
