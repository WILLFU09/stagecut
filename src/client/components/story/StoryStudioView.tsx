import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Crosshair,
  ExternalLink,
  FileText,
  Film,
  Flame,
  Globe,
  KeyRound,
  Layers,
  Lightbulb,
  MapPin,
  Mic,
  PenLine,
  Plus,
  RefreshCw,
  Sparkles,
  Users,
  Volume2,
  Zap,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ASPECT_SPECS,
  EDGE_TTS_VOICE_OPTIONS,
  FOCAL_LENGTH_OPTIONS,
  PROP_CATEGORY_OPTIONS,
  ROOM_PRESETS,
} from '../../../shared/presets';
import type {
  AgentQueueFile,
  AspectRatio,
  CameraPresetType,
  FocalLengthMm,
  InterpolationMode,
  MasterSopStep,
  ProjectMeta,
  PropCategory,
  RoomPresetId,
  SeriesBible,
  ShotItem,
  ShotSize,
  StageLayout,
  StoryBeatItem,
  StoryBeatKind,
  StoryBlueprint,
  Storyboard,
  StoryCastDraft,
  StoryLocationDraft,
  StoryPhaseId,
  StoryPhaseStatus,
  StoryPropDraft,
} from '../../../shared/types';
import { enqueueTasksApi, toMediaUrl, type EnqueueTaskDraft } from '../../api';
import { useI18n } from '../../i18n';
import { ConfirmDangerButton } from '../ConfirmDangerButton';
import type { WorkspaceTab } from '../HeaderBar';
import { ModalDialog } from '../ModalDialog';
import { setIngestFocusApi, synthesizeShotTtsApi } from '../pipeline/pipelineApi';
import {
  buildDeduplicatedShotQueueDrafts,
  buildFlowClipboardPackage,
} from '../storyboard/promptBuilder';
import type { CabinTab } from '../storyboard/ShotRefinementCabin';
import {
  advanceStoryPhaseApi,
  fetchOllamaStatusApi,
  generateStoryBlueprintApi,
  importGeminiBlueprintApi,
  saveStoryBlueprintApi,
  syncStoryBeatApi,
  type OllamaStatusResponse,
} from './storyApi';
import {
  buildAntigravityCoDirectorPrompt,
  buildGeminiWebMasterPrompt,
  extractTitleHintFromGeminiPaste,
  FILM_STOCK_PRESETS,
  formatBeatKindBadge,
  formatPlainCameraPreset,
  formatPlainLensBadge,
  formatPlainShotSize,
  getDisplayFilmStockLabel,
  getEffectiveSopSteps,
  getPhaseMeta,
  inferProjectTitleFromPremise,
  LAUNCHPAD_ASPECT_OPTIONS,
  ROOM_SHORT_LABELS,
  STORY_GENRE_OPTIONS,
  STORY_INSPIRATIONS,
  STORY_PACE_OPTIONS,
  type BeatKindIconName,
} from './storyHelpers';
import './storyStudio.css';

export interface StoryStudioViewProps {
  isLaunchpad?: boolean;
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  fps: number;
  stylePrompt: string;
  blueprint: StoryBlueprint | null;
  bible: SeriesBible;
  storyboard: Storyboard | null;
  stageLayout: StageLayout | null;
  queue: AgentQueueFile | null;
  focusedShotId: string | null;
  onCreateProjectFromLaunchpad?: (params: {
    title: string;
    synopsis: string;
    aspectRatio: AspectRatio;
    stylePrompt: string;
  }) => Promise<ProjectMeta>;
  onLaunchpadReady?: (project: ProjectMeta, blueprint: StoryBlueprint) => Promise<void>;
  onBlueprintChange: (next: StoryBlueprint) => void;
  onAdvanceCompleted: (res: {
    blueprint: StoryBlueprint;
    bible: SeriesBible;
    storyboard: Storyboard;
    stageLayout: StageLayout;
  }) => void;
  onSyncBeatCompleted: (res: { blueprint: StoryBlueprint; storyboard: Storyboard }) => void;
  onShotUpdated: (nextShot: ShotItem) => void;
  onQueueUpdated: (nextQueue: AgentQueueFile) => void;
  onFocusShotChange: (shotId: string | null) => void;
  onOpenShotCabin: (shot: ShotItem, initialTab?: CabinTab) => void;
  onJumpToTab: (tab: WorkspaceTab) => void;
  onOpenExportModal: () => void;
  onViewingPhaseChange?: (phase: StoryPhaseId) => void;
  onNotify: (msg: string) => void;
}

const PHASE_ORDER: readonly StoryPhaseId[] = [
  'outline',
  'cast_sets',
  'beats_blocking',
  'shoot_deliver',
] as const;

const BEAT_KIND_OPTIONS: readonly StoryBeatKind[] = [
  'opening_hook',
  'escalation',
  'turn',
  'climax',
  'cliffhanger',
] as const;

const SHOT_SIZE_LIST: readonly ShotSize[] = ['EWS', 'WS', 'MS', 'MCU', 'CU', 'ECU'] as const;

const CAMERA_PRESET_LIST: readonly CameraPresetType[] = [
  'master',
  'ots_a',
  'ots_b',
  'closeup_a',
  'closeup_b',
  'low_angle',
  'high_angle',
  'tracking',
] as const;

const ROOM_PRESET_LIST: readonly RoomPresetId[] = [
  'interrogation_room',
  'neon_cafe_booth',
  'executive_office',
  'rainy_bedroom',
  'alleyway_corner',
] as const;

function makeDraftId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function stripDuplicateStepPrefix(title: string): string {
  return title.replace(/^(?:Step\s*\d+|第\s*\d+\s*步)\s*[：:.\-—]\s*/i, '').trim();
}

function renderInlineCodeText(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="sc-sop-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const BeatKindIcon: React.FC<{ icon: BeatKindIconName }> = ({ icon }) => {
  switch (icon) {
    case 'flame':
      return <Flame size={12} strokeWidth={1.75} aria-hidden="true" />;
    case 'zap':
      return <Zap size={12} strokeWidth={1.75} aria-hidden="true" />;
    case 'refresh':
      return <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />;
    case 'sparkles':
      return <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" />;
    case 'crosshair':
      return <Crosshair size={12} strokeWidth={1.75} aria-hidden="true" />;
  }
};

const FilmGateMarkSvg: React.FC = () => (
  <svg
    className="sc-cinema-slate-bar__svg"
    width="20"
    height="14"
    viewBox="0 0 20 14"
    fill="none"
    aria-hidden="true"
  >
    <rect x="0.75" y="0.75" width="18.5" height="12.5" rx="2" stroke="currentColor" strokeWidth="1.25" />
    <path
      d="M4.5 3.25H2.75V5M15.5 3.25H17.25V5M4.5 10.75H2.75V9M15.5 10.75H17.25V9"
      stroke="var(--accent)"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <circle cx="10" cy="7" r="1.4" fill="var(--accent)" />
  </svg>
);

const FilmLutSwatch: React.FC<{ primary: string; secondary: string }> = ({
  primary,
  secondary,
}) => (
  <svg
    className="sc-film-swatch"
    width="12"
    height="12"
    viewBox="0 0 12 12"
    aria-hidden="true"
  >
    <path d="M 2.46 9.54 A 5 5 0 0 1 9.54 2.46 Z" fill={primary} />
    <path d="M 9.54 2.46 A 5 5 0 0 1 2.46 9.54 Z" fill={secondary} />
    <circle
      cx="6"
      cy="6"
      r="5"
      fill="none"
      stroke="currentColor"
      strokeOpacity="0.28"
      strokeWidth="1"
    />
  </svg>
);

export const StoryStudioView: React.FC<StoryStudioViewProps> = ({
  isLaunchpad = false,
  projectId,
  episodeId,
  aspectRatio,
  fps,
  stylePrompt,
  blueprint,
  bible,
  storyboard,
  queue,
  focusedShotId,
  onCreateProjectFromLaunchpad,
  onLaunchpadReady,
  onBlueprintChange,
  onAdvanceCompleted,
  onSyncBeatCompleted,
  onShotUpdated,
  onQueueUpdated,
  onFocusShotChange,
  onOpenShotCabin,
  onJumpToTab,
  onOpenExportModal,
  onViewingPhaseChange,
  onNotify,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';

  // Composer & Zero-Project Launchpad state
  const [launchpadTitle, setLaunchpadTitle] = useState<string>('');
  const [launchpadAspect, setLaunchpadAspect] = useState<AspectRatio>(aspectRatio || '9:16');
  const [premiseInput, setPremiseInput] = useState<string>('');
  const [selectedGenre, setSelectedGenre] = useState<string>(STORY_GENRE_OPTIONS[0].id);
  const [selectedShotCount, setSelectedShotCount] = useState<number>(6);
  const [selectedFilmStock, setSelectedFilmStock] = useState<string>(
    FILM_STOCK_PRESETS[0].prompt,
  );
  const [composerExpanded, setComposerExpanded] = useState<boolean>(true);
  const [generating, setGenerating] = useState<boolean>(false);
  const [advancing, setAdvancing] = useState<boolean>(false);
  const [savingDraft, setSavingDraft] = useState<boolean>(false);
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatusResponse | null>(null);

  const effectiveAspect: AspectRatio = isLaunchpad ? launchpadAspect : aspectRatio;

  // Local editable blueprint mirror
  const [draftBp, setDraftBp] = useState<StoryBlueprint | null>(blueprint);
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [viewingPhase, setViewingPhase] = useState<StoryPhaseId>(
    blueprint?.currentPhase ?? 'outline',
  );

  // Flash feedback keys (inline check morphs)
  const [flashKey, setFlashKey] = useState<string>('');
  const flashTimerRef = useRef<number | null>(null);

  // Stage 3 & Stage 4 beat sync / TTS busy state
  const [syncingBeatId, setSyncingBeatId] = useState<string | null>(null);
  const [ttsBusyShotId, setTtsBusyShotId] = useState<string | null>(null);
  const [editingShootBeatId, setEditingShootBeatId] = useState<string | null>(null);
  const [sopCollapsed, setSopCollapsed] = useState<boolean>(
    blueprint?.currentPhase === 'shoot_deliver',
  );

  // Gemini Web Bridge Modal
  const [geminiModalOpen, setGeminiModalOpen] = useState<boolean>(false);
  const [geminiPasteText, setGeminiPasteText] = useState<string>('');
  const [geminiImporting, setGeminiImporting] = useState<boolean>(false);

  const workspaceAnchorRef = useRef<HTMLDivElement | null>(null);

  const triggerFlash = (key: string, ms = 2200): void => {
    setFlashKey(key);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      setFlashKey((prev) => (prev === key ? '' : prev));
    }, ms);
  };

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  // Probe optional local Ollama once on mount
  useEffect(() => {
    let cancelled = false;
    void fetchOllamaStatusApi()
      .then((res) => {
        if (!cancelled) setOllamaStatus(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Sync incoming blueprint from server / WebSocket
  const lastBpSyncSignature = useRef<string>('');
  useEffect(() => {
    if (!blueprint) {
      setDraftBp(null);
      return;
    }
    const sig = `${blueprint.projectId}:${blueprint.episodeId}:${blueprint.updatedAt}:${blueprint.currentPhase}`;
    if (sig !== lastBpSyncSignature.current) {
      const prevProjEp = lastBpSyncSignature.current.split(':').slice(0, 2).join(':');
      const nextProjEp = `${blueprint.projectId}:${blueprint.episodeId}`;
      lastBpSyncSignature.current = sig;

      setDraftBp(blueprint);
      setIsDirty(false);
      setViewingPhase(blueprint.currentPhase);
      setSopCollapsed(blueprint.currentPhase === 'shoot_deliver');

      if (blueprint.filmStockPrompt?.trim()) {
        setSelectedFilmStock(blueprint.filmStockPrompt);
      }
      if (blueprint.genre?.trim()) {
        setSelectedGenre(blueprint.genre);
      }
      if (prevProjEp !== nextProjEp) {
        setPremiseInput(blueprint.generatedBy === 'seed' ? '' : blueprint.rawPremise);
        setComposerExpanded(blueprint.generatedBy === 'seed' || !blueprint.logline.trim());
      }
    }
  }, [blueprint]);

  // Reset cleanly when returning to Zero-Project Launchpad (e.g., last project deleted)
  useEffect(() => {
    if (isLaunchpad) {
      lastBpSyncSignature.current = '';
      setDraftBp(null);
      setIsDirty(false);
      setComposerExpanded(true);
      setViewingPhase('outline');
      setLaunchpadTitle('');
    }
  }, [isLaunchpad]);

  // Notify App.tsx when viewingPhase changes (controls docked TimelineDock visibility)
  useEffect(() => {
    onViewingPhaseChange?.(viewingPhase);
  }, [viewingPhase, onViewingPhaseChange]);

  const effectiveStylePrompt = useMemo(() => {
    const stock = (draftBp?.filmStockPrompt ?? selectedFilmStock).trim();
    const base = stylePrompt.trim();
    if (stock && base && !base.toLowerCase().includes(stock.toLowerCase())) {
      return `${stock}, ${base}`;
    }
    return stock || base;
  }, [draftBp?.filmStockPrompt, selectedFilmStock, stylePrompt]);

  const activePace =
    STORY_PACE_OPTIONS.find((p) => p.shotCount === selectedShotCount) ?? STORY_PACE_OPTIONS[1];
  const activeGenreSpec =
    STORY_GENRE_OPTIONS.find((g) => g.id === selectedGenre) ?? STORY_GENRE_OPTIONS[0];

  const updateDraft = (updater: (prev: StoryBlueprint) => StoryBlueprint): void => {
    setDraftBp((prev) => {
      if (!prev) return prev;
      setIsDirty(true);
      return updater(prev);
    });
  };

  // ==========================================================================
  // Section A Actions: Generate, Co-Create & Gemini Web Import
  // ==========================================================================

  const handleGenerateBlueprint = async (): Promise<void> => {
    const cleanPremise = premiseInput.trim() || draftBp?.rawPremise.trim() || '';
    if (!cleanPremise) {
      onNotify(
        isZh
          ? '请先输入一句话故事灵感，或点击下方灵感胶囊一键试玩'
          : 'Please enter a story idea or click an inspiration chip first',
      );
      return;
    }

    setGenerating(true);
    try {
      let targetProjectId = projectId;
      let targetEpisodeId = episodeId;
      let newlyCreatedProject: ProjectMeta | null = null;

      if ((isLaunchpad || !targetProjectId) && onCreateProjectFromLaunchpad) {
        const inferredTitle =
          launchpadTitle.trim() ||
          inferProjectTitleFromPremise(cleanPremise, selectedGenre, isZh);
        newlyCreatedProject = await onCreateProjectFromLaunchpad({
          title: inferredTitle,
          synopsis: cleanPremise.slice(0, 140),
          aspectRatio: launchpadAspect,
          stylePrompt: selectedFilmStock.trim(),
        });
        targetProjectId = newlyCreatedProject.id;
        targetEpisodeId = newlyCreatedProject.defaultEpisodeId;
      }

      const created = await generateStoryBlueprintApi(targetProjectId, {
        episodeId: targetEpisodeId,
        rawPremise: cleanPremise,
        genre: selectedGenre,
        tone: isZh ? activeGenreSpec.toneZh : activeGenreSpec.toneEn,
        filmStockPrompt: selectedFilmStock.trim(),
        targetDurationSec: activePace.targetDurationSec,
        shotCount: activePace.shotCount,
        preferOllama: true,
      });
      lastBpSyncSignature.current = `${created.projectId}:${created.episodeId}:${created.updatedAt}:${created.currentPhase}`;
      setDraftBp(created);
      setIsDirty(false);
      setViewingPhase('outline');
      setSopCollapsed(false);
      setComposerExpanded(false);
      if (newlyCreatedProject && onLaunchpadReady) {
        setLaunchpadTitle('');
        await onLaunchpadReady(newlyCreatedProject, created);
        onNotify(
          isZh
            ? `已为你建好《${newlyCreatedProject.title}》并铺开 12 步制片手册`
            : `Created "${newlyCreatedProject.title}" and mapped your 12-step production playbook`,
        );
      } else {
        onBlueprintChange(created);
        onNotify(
          isZh
            ? '已为你拆解 4 大阶段与 12 步制片流程，请从第 1 步开始对齐'
            : '4-stage & 12-step production blueprint ready — align Step 1 below',
        );
      }
    } catch (err) {
      onNotify(
        isZh
          ? `生成制片流程失败：${err instanceof Error ? err.message : String(err)}`
          : `Failed to generate blueprint: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyAntigravityPrompt = async (): Promise<void> => {
    const promptText = buildAntigravityCoDirectorPrompt(
      projectId,
      episodeId,
      premiseInput || draftBp?.rawPremise || '',
      selectedGenre,
      selectedFilmStock,
      selectedShotCount,
      effectiveAspect,
      isZh,
    );
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(promptText).catch(() => undefined);
    }
    triggerFlash('antigravity_copy');
    onNotify(
      isZh
        ? '已复制共创口令！粘贴发送给 Antigravity 后页面将实时自动刷新'
        : 'Prompt copied! Send to Antigravity for live WebSocket co-writing',
    );
  };

  const handleCopyGeminiPromptAndOpen = async (openTab: boolean): Promise<void> => {
    const promptText = buildGeminiWebMasterPrompt({
      premise: premiseInput || draftBp?.rawPremise || '',
      genre: selectedGenre,
      filmStockPrompt: selectedFilmStock,
      aspectRatio: effectiveAspect,
      shotCount: selectedShotCount,
      targetDurationSec: activePace.targetDurationSec,
      isZh,
    });
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(promptText).catch(() => undefined);
    }
    triggerFlash(openTab ? 'gemini_open' : 'gemini_copy', 2800);
    if (openTab) {
      window.open('https://gemini.google.com/app', '_blank', 'noopener,noreferrer');
    }
    onNotify(
      isZh
        ? '大师级提问词已复制！在 Gemini 发送后将回复粘贴回下方即可一键导入'
        : 'Master prompt copied! Paste Gemini’s response below to import',
    );
  };

  const handleImportFromGemini = async (): Promise<void> => {
    if (!geminiPasteText.trim()) return;
    setGeminiImporting(true);
    try {
      let targetProjectId = projectId;
      let targetEpisodeId = episodeId;
      let newlyCreatedProject: ProjectMeta | null = null;

      if ((isLaunchpad || !targetProjectId) && onCreateProjectFromLaunchpad) {
        const hintText =
          premiseInput.trim() || extractTitleHintFromGeminiPaste(geminiPasteText.trim());
        const inferredTitle =
          launchpadTitle.trim() ||
          inferProjectTitleFromPremise(hintText, selectedGenre, isZh);
        newlyCreatedProject = await onCreateProjectFromLaunchpad({
          title: inferredTitle,
          synopsis: hintText.slice(0, 140),
          aspectRatio: launchpadAspect,
          stylePrompt: selectedFilmStock.trim(),
        });
        targetProjectId = newlyCreatedProject.id;
        targetEpisodeId = newlyCreatedProject.defaultEpisodeId;
      }

      const imported = await importGeminiBlueprintApi(targetProjectId, {
        episodeId: targetEpisodeId,
        rawText: geminiPasteText.trim(),
        markdown: geminiPasteText.trim(),
        rawMarkdownOrJson: geminiPasteText.trim(),
        rawPremise: premiseInput.trim() || draftBp?.rawPremise,
        genre: selectedGenre,
        filmStockPrompt: selectedFilmStock.trim(),
      });
      lastBpSyncSignature.current = `${imported.projectId}:${imported.episodeId}:${imported.updatedAt}:${imported.currentPhase}`;
      setDraftBp(imported);
      setIsDirty(false);
      setViewingPhase(imported.currentPhase);
      setSopCollapsed(imported.currentPhase === 'shoot_deliver');
      setComposerExpanded(false);
      setGeminiModalOpen(false);
      setGeminiPasteText('');
      if (newlyCreatedProject && onLaunchpadReady) {
        setLaunchpadTitle('');
        await onLaunchpadReady(newlyCreatedProject, imported);
        onNotify(
          isZh
            ? `已为你建好《${newlyCreatedProject.title}》并导入 Gemini 定制方案`
            : `Created "${newlyCreatedProject.title}" and imported Gemini blueprint`,
        );
      } else {
        onBlueprintChange(imported);
        onNotify(
          isZh
            ? '已成功解析 Gemini 定制方案并生成可交互制片流程'
            : 'Imported Gemini blueprint into interactive Story Studio',
        );
      }
    } catch (err) {
      onNotify(
        isZh
          ? `导入解析失败：${err instanceof Error ? err.message : String(err)}`
          : `Import failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setGeminiImporting(false);
    }
  };

  const handleSaveDraftQuietly = async (): Promise<void> => {
    if (!draftBp) return;
    setSavingDraft(true);
    try {
      const saved = await saveStoryBlueprintApi(projectId, draftBp);
      lastBpSyncSignature.current = `${saved.projectId}:${saved.episodeId}:${saved.updatedAt}:${saved.currentPhase}`;
      setDraftBp(saved);
      setIsDirty(false);
      onBlueprintChange(saved);
      triggerFlash('draft_saved');
      onNotify(isZh ? '剧情蓝图修改已保存' : 'Story blueprint saved');
    } finally {
      setSavingDraft(false);
    }
  };

  // ==========================================================================
  // Phase Advancement & Single-Beat Sync
  // ==========================================================================

  const handleAdvancePhase = async (approvePhase: StoryPhaseId): Promise<void> => {
    if (!draftBp || advancing) return;
    setAdvancing(true);
    try {
      const res = await advanceStoryPhaseApi(projectId, {
        episodeId,
        approvePhase,
        blueprint: draftBp,
      });
      lastBpSyncSignature.current = `${res.blueprint.projectId}:${res.blueprint.episodeId}:${res.blueprint.updatedAt}:${res.blueprint.currentPhase}`;
      setDraftBp(res.blueprint);
      setIsDirty(false);
      setViewingPhase(res.blueprint.currentPhase);
      setSopCollapsed(res.blueprint.currentPhase === 'shoot_deliver');
      onAdvanceCompleted(res);

      const toastByPhase: Record<StoryPhaseId, string> = {
        outline: isZh
          ? '第 1 步故事核已拍板！现在对齐演员定妆与 3D 场地'
          : 'Step 1 Outline locked — now align Cast & 3D Sets',
        cast_sets: isZh
          ? '演员与场地已写入剧集圣经！现在对齐逐拍分镜与站位'
          : 'Cast & 3D Sets written to Series Bible — now align Story Beats',
        beats_blocking: isZh
          ? '已自动生成分镜看台与 180° 防跳轴 3D 舞台，进入逐拍出片！'
          : 'Storyboard & 180° 3D Stage generated — ready to shoot & deliver!',
        shoot_deliver: isZh
          ? '全集制片流程已确认完成'
          : 'All 4 production phases approved',
      };
      onNotify(toastByPhase[approvePhase]);
    } catch (err) {
      onNotify(
        isZh
          ? `推进阶段失败：${err instanceof Error ? err.message : String(err)}`
          : `Failed to advance stage: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setAdvancing(false);
    }
  };

  const handleSyncSingleBeat = async (beat: StoryBeatItem): Promise<void> => {
    if (syncingBeatId) return;
    setSyncingBeatId(beat.id);
    try {
      const res = await syncStoryBeatApi(projectId, {
        episodeId,
        beatId: beat.id,
        beatPatch: beat,
      });
      lastBpSyncSignature.current = `${res.blueprint.projectId}:${res.blueprint.episodeId}:${res.blueprint.updatedAt}:${res.blueprint.currentPhase}`;
      setDraftBp(res.blueprint);
      onSyncBeatCompleted(res);
      triggerFlash(`sync_beat_${beat.id}`);
      onNotify(
        isZh
          ? `第 #${String(beat.index).padStart(2, '0')} 拍已同步更新至分镜与提词`
          : `Beat #${String(beat.index).padStart(2, '0')} synced to Storyboard`,
      );
    } catch (err) {
      onNotify(
        isZh
          ? `同步分镜失败：${err instanceof Error ? err.message : String(err)}`
          : `Failed to sync beat: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSyncingBeatId(null);
    }
  };

  // ==========================================================================
  // Asset Queueing, Flow Prompt Copy & TTS Helpers (Stage 2, SOP & Stage 4)
  // ==========================================================================

  const handleQueueCharacterGrid = async (cast: StoryCastDraft): Promise<void> => {
    const firstVar = cast.wardrobeVariants[0] ?? {
      id: `${cast.id}_var_1`,
      name: isZh ? '默认造型' : 'Default Look',
      wardrobePrompt: 'tailored contemporary outfit',
    };
    const matchedBibleChar = bible.characters.find(
      (c) => c.id === cast.id || c.name === cast.name,
    );
    const refImgs = matchedBibleChar?.masterImage ? [matchedBibleChar.masterImage] : [];
    const draft: EnqueueTaskDraft = {
      type: 'bible_character_grid',
      targetAssetId: matchedBibleChar?.id ?? cast.id,
      variantId: firstVar.id,
      aspectRatio: '16:9',
      title: isZh
        ? `角色 2×2 四视图定妆卡 · ${cast.name}（${firstVar.name}）`
        : `2×2 Turnaround Sheet · ${cast.name} (${firstVar.name})`,
      prompt: [
        `Strict 2x2 character turnaround model sheet (Top-Left: 0-degree front full body; Top-Right: 45-degree 3/4 medium; Bottom-Left: 90-degree side profile; Bottom-Right: 180-degree back view) on neutral studio grey backdrop`,
        `Character: ${cast.name} (${cast.boneStructurePrompt})`,
        `Wardrobe: ${firstVar.wardrobePrompt}`,
        `Aesthetic & Film Stock: ${effectiveStylePrompt}`,
      ].join('. '),
      referenceImages: refImgs,
      outputRelativePath: `bible/characters/${cast.id}_${firstVar.id}_2x2.png`,
    };
    const updatedQueue = await enqueueTasksApi(projectId, [draft]);
    onQueueUpdated(updatedQueue);
    triggerFlash(`queue_cast_${cast.id}`);
    onNotify(isZh ? `已将「${cast.name}」2×2 定妆图加入任务箱` : `Queued 2×2 sheet for ${cast.name}`);
  };

  const handleQueueLocationConcept = async (loc: StoryLocationDraft): Promise<void> => {
    const matchedLoc = bible.locations.find((l) => l.id === loc.id || l.name === loc.name);
    const draft: EnqueueTaskDraft = {
      type: 'bible_location_concept',
      targetAssetId: matchedLoc?.id ?? loc.id,
      aspectRatio,
      title: isZh ? `场地方位概念母版 · ${loc.name}` : `Compass Set Master · ${loc.name}`,
      prompt: [
        `Empty architectural environment master plate, zero people`,
        `Location: ${loc.name} (${ROOM_PRESETS[loc.roomPreset]?.nameEn ?? loc.roomPreset})`,
        `Compass Layout: ${loc.compassNotes}`,
        `Lighting: ${loc.lightingMood}`,
        `Film Stock & Look: ${effectiveStylePrompt}`,
      ].join('. '),
      referenceImages: [],
      outputRelativePath: `bible/locations/${loc.id}_concept.png`,
    };
    const updatedQueue = await enqueueTasksApi(projectId, [draft]);
    onQueueUpdated(updatedQueue);
    triggerFlash(`queue_loc_${loc.id}`);
    onNotify(isZh ? `已将「${loc.name}」场景概念图加入任务箱` : `Queued concept art for ${loc.name}`);
  };

  const handleQueueShotKeyframe = async (shot: ShotItem): Promise<void> => {
    const taskTypes =
      shot.interpolationMode === 'start_end'
        ? (['shot_keyframe_a', 'shot_keyframe_b'] as const)
        : (['shot_keyframe_a'] as const);
    const allDrafts: EnqueueTaskDraft[] = [];
    for (const tType of taskTypes) {
      const built = buildDeduplicatedShotQueueDrafts({
        shots: [shot],
        taskType: tType,
        episodeId,
        aspectRatio,
        stylePrompt: effectiveStylePrompt,
        bible,
        existingQueue: queue,
      });
      allDrafts.push(...built);
    }
    if (allDrafts.length === 0) {
      onNotify(isZh ? '该拍生图工单已在任务箱排队中' : 'Keyframe task is already in AI Tasks');
      return;
    }
    const updatedQueue = await enqueueTasksApi(projectId, allDrafts);
    onQueueUpdated(updatedQueue);
    triggerFlash(`kf_${shot.id}`);
    onNotify(isZh ? `已派单生成镜头 ${shot.id} 首帧图` : `Queued keyframe for ${shot.id}`);
  };

  const handleCopyFlowPromptForShot = async (shot: ShotItem): Promise<void> => {
    const clipText = buildFlowClipboardPackage(shot, bible, aspectRatio, effectiveStylePrompt);
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(clipText).catch(() => undefined);
    }
    const status = await setIngestFocusApi({
      projectId,
      episodeId,
      shotId: shot.id,
    });
    onFocusShotChange(status.focus?.shotId ?? shot.id);
    triggerFlash(`flow_${shot.id}`, 3200);
    onNotify(
      isZh
        ? `已复制五层结构提示词！从 Google Flow 下载视频后将自动归入 ${shot.id}`
        : `Prompt copied! Next downloaded video will auto-import into ${shot.id}`,
    );
  };

  const handleSynthesizeShotVoice = async (shot: ShotItem): Promise<void> => {
    if (!shot.dialogue.trim() || ttsBusyShotId) return;
    setTtsBusyShotId(shot.id);
    try {
      const speakerChar = shot.speakerCharacterId
        ? bible.characters.find((c) => c.id === shot.speakerCharacterId)
        : bible.characters[0];
      const res = await synthesizeShotTtsApi(projectId, episodeId, shot.id, {
        text: shot.dialogue.trim(),
        voice: speakerChar?.defaultVoice,
      });
      onShotUpdated(res.shot);
      triggerFlash(`tts_${shot.id}`, 2600);
      onNotify(
        isZh
          ? `已生成台词配音（${res.durationSec.toFixed(1)}s）`
          : `Voiceover generated (${res.durationSec.toFixed(1)}s)`,
      );
    } catch (err) {
      onNotify(
        isZh
          ? `配音生成失败：${err instanceof Error ? err.message : String(err)}`
          : `Voiceover failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setTtsBusyShotId(null);
    }
  };

  // ==========================================================================
  // Interactive SOP Step Action Executor (One-Click Step Completion)
  // ==========================================================================

  const handleExecuteSopStep = async (step: MasterSopStep): Promise<void> => {
    if (!draftBp) return;

    // Run real contextual automation for key industrial steps
    if (step.stepNumber === 4 && draftBp.castDrafts.length > 0) {
      for (const cast of draftBp.castDrafts) {
        await handleQueueCharacterGrid(cast);
      }
    } else if (step.stepNumber === 9) {
      await handleAdvancePhase('beats_blocking');
      return;
    } else if (step.stepNumber === 10 && storyboard && storyboard.shots.length > 0) {
      const drafts = buildDeduplicatedShotQueueDrafts({
        shots: storyboard.shots.filter((s) => s.keyframeACandidates.length === 0),
        taskType: 'shot_keyframe_a',
        episodeId,
        aspectRatio,
        stylePrompt: effectiveStylePrompt,
        bible,
        existingQueue: queue,
      });
      if (drafts.length > 0) {
        const updated = await enqueueTasksApi(projectId, drafts);
        onQueueUpdated(updated);
        onNotify(
          isZh
            ? `已一键补齐 ${drafts.length} 个镜头的首帧图生图工单`
            : `Queued ${drafts.length} missing shot keyframes`,
        );
      }
    } else if (step.stepNumber === 11 && storyboard && storyboard.shots.length > 0) {
      const nextUnshot =
        storyboard.shots.find((s) => s.videoCandidates.length === 0) ?? storyboard.shots[0];
      if (nextUnshot) {
        await handleCopyFlowPromptForShot(nextUnshot);
      }
    } else if (step.stepNumber === 12) {
      onOpenExportModal();
    } else {
      workspaceAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    // Mark step completed in blueprint
    const baseSteps = getEffectiveSopSteps(draftBp, projectId, episodeId, isZh);
    const nextSteps = baseSteps.map((s) =>
      s.stepNumber === step.stepNumber ? { ...s, completed: true } : s,
    );
    const nextBp: StoryBlueprint = { ...draftBp, masterSopSteps: nextSteps };
    setDraftBp(nextBp);
    triggerFlash(`sop_${step.stepNumber}`);
    void saveStoryBlueprintApi(projectId, nextBp)
      .then((saved) => {
        lastBpSyncSignature.current = `${saved.projectId}:${saved.episodeId}:${saved.updatedAt}:${saved.currentPhase}`;
        onBlueprintChange(saved);
      })
      .catch(() => undefined);
  };

  // ==========================================================================
  // Derived SOP Steps & Stage 4 Completion Stats
  // ==========================================================================

  const allSopSteps = useMemo(
    () => getEffectiveSopSteps(draftBp, projectId, episodeId, isZh),
    [draftBp, projectId, episodeId, isZh],
  );

  const currentPhaseSopSteps = useMemo(
    () => allSopSteps.filter((s) => s.phase === viewingPhase),
    [allSopSteps, viewingPhase],
  );

  const phaseMeta = getPhaseMeta(viewingPhase, isZh);
  const aspectSpec = ASPECT_SPECS[aspectRatio];
  const launchpadAspectSpec = ASPECT_SPECS[launchpadAspect];
  const activeFilmLabel = getDisplayFilmStockLabel(
    draftBp?.filmStockPrompt ?? selectedFilmStock,
    isZh,
  );

  const resolveLinkedShot = (beat: StoryBeatItem, idx: number): ShotItem | null => {
    if (!storyboard) return null;
    if (beat.linkedShotId) {
      const exact = storyboard.shots.find((s) => s.id === beat.linkedShotId);
      if (exact) return exact;
    }
    return storyboard.shots[idx] ?? null;
  };

  const stage4Stats = useMemo(() => {
    const beats = draftBp?.beats ?? [];
    let completedBeats = 0;
    let kfReadyCount = 0;
    let videoReadyCount = 0;
    let audioReadyCount = 0;

    beats.forEach((beat, idx) => {
      const shot = resolveLinkedShot(beat, idx);
      const hasKf = (shot?.keyframeACandidates.length ?? 0) > 0;
      const hasVid = (shot?.videoCandidates.length ?? 0) > 0;
      const needsDialogue = Boolean((shot?.dialogue ?? beat.dialogue).trim());
      const hasAudio = !needsDialogue || Boolean(shot?.audioTracks.dialogueTtsPath);
      if (hasKf) kfReadyCount += 1;
      if (hasVid) videoReadyCount += 1;
      if (hasAudio) audioReadyCount += 1;
      if (hasKf && hasVid && hasAudio) completedBeats += 1;
    });

    return {
      total: beats.length,
      completedBeats,
      kfReadyCount,
      videoReadyCount,
      audioReadyCount,
    };
  }, [draftBp?.beats, storyboard]);

  // ==========================================================================
  // Render
  // ==========================================================================

  return (
    <div className={`sc-story-wrap${isLaunchpad ? ' sc-story-wrap--launchpad' : ''}`}>
      {/* ====================================================================
          Section A · Cinema Slate Story Launchpad / Story Input Composer
          ==================================================================== */}
      <section
        className={`sc-story-composer-shell${
          isLaunchpad ? ' sc-story-composer-shell--launchpad' : ''
        }`}
        aria-label={
          isLaunchpad
            ? isZh
              ? 'StageCut 剧情启动台'
              : 'StageCut Story Launchpad'
            : isZh
              ? '剧情灵感与制片规格输入舱'
              : 'Story Input Composer'
        }
      >
        {isLaunchpad ? (
          <div className="sc-cinema-slate-bar">
            <div className="sc-cinema-slate-bar__gate">
              <FilmGateMarkSvg />
              <span>
                GATE {launchpadAspect} · {launchpadAspectSpec.width}×{launchpadAspectSpec.height}
              </span>
            </div>

            <div className="sc-cinema-slate-bar__telemetry">
              <span className="sc-cinema-slate-pill sc-cinema-slate-pill--optical">
                <span className="sc-cinema-slate-pill__dot" aria-hidden="true" />
                <span>24 FPS</span>
              </span>
              <span className="sc-cinema-slate-pill">180° AXIS LOCK</span>
              <span className="sc-cinema-slate-pill">ZERO API KEY</span>
            </div>
          </div>
        ) : null}

        {!isLaunchpad && !composerExpanded && draftBp ? (
          <div className="sc-story-pill-summary">
            <div className="sc-story-pill-summary__left">
              <span className="sc-badge sc-badge--tier1">
                <BookOpen size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  {isZh ? `当前故事 · ${draftBp.genre}` : `Active Story · ${draftBp.genre}`}
                </span>
              </span>
              <span className="sc-story-pill-summary__premise" title={draftBp.rawPremise}>
                {draftBp.rawPremise || draftBp.logline}
              </span>
              <span className="sc-badge">{activeFilmLabel}</span>
            </div>

            <div className="sc-story-pill-summary__actions">
              <button
                type="button"
                className="sc-btn sc-btn--sm sc-btn--pill"
                onClick={() => setGeminiModalOpen(true)}
              >
                <Globe size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  {isZh ? '借助 Gemini 网页版深度定制并导入' : 'Customize via Gemini Web'}
                </span>
              </button>
              <button
                type="button"
                className="sc-btn sc-btn--sm sc-btn--pill"
                onClick={() => {
                  if (!premiseInput.trim() && draftBp.rawPremise) {
                    setPremiseInput(draftBp.rawPremise);
                  }
                  setComposerExpanded(true);
                }}
              >
                <PenLine size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>{isZh ? '换个新故事 / 修改质感' : 'Edit Story / New Idea'}</span>
                <ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null}

        <div
          className={`sc-story-collapse${
            !isLaunchpad && !composerExpanded && draftBp ? ' sc-story-collapse--closed' : ''
          }`}
        >
          <div className="sc-story-collapse__inner">
            <div className={`sc-story-composer${isLaunchpad ? ' sc-story-composer--launchpad' : ''}`}>
              <div className="sc-story-composer__top">
                <div style={{ flex: '1 1 420px', minWidth: 0 }}>
                  <h1
                    className={`sc-story-composer__headline${
                      isLaunchpad ? ' sc-story-composer__headline--launchpad' : ''
                    }`}
                  >
                    {isLaunchpad
                      ? isZh
                        ? '今天想拍一段什么故事？'
                        : 'What story do you want to tell today?'
                      : isZh
                        ? '想拍一段什么故事？直接说剧情，剩下的流程交给我。'
                        : 'Tell your story idea—StageCut maps out every step with you.'}
                  </h1>
                  <p className="sc-story-composer__sub">
                    {isLaunchpad
                      ? isZh
                        ? '直接输入一句话脑洞、粘贴小说片段，或从 Gemini 网页版导入方案——系统将自动为你建好工程并铺开 12 步制片手册。'
                        : 'Enter a one-line idea, paste a novel excerpt, or import a plan from Gemini Web—StageCut automatically creates your project and opens a 12-step production playbook.'
                      : isZh
                        ? '输入一句话冲突或小说段落，自动拆解「故事钩子 · 演员定妆与场地 · 180° 防跳轴分镜 · 逐拍成片」完整工业管线。'
                        : 'Enter a one-line premise or chapter excerpt to generate a step-by-step SOP driving Cast, 3D Stage, Storyboard, and Final Cut.'}
                  </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {ollamaStatus?.available && ollamaStatus.models.length > 0 ? (
                    <span className="sc-badge sc-badge--ready">
                      {isZh
                        ? `本地模型在线 · ${ollamaStatus.models[0]}`
                        : `Local LLM Ready · ${ollamaStatus.models[0]}`}
                    </span>
                  ) : (
                    <span className="sc-badge">
                      {isZh ? '本地戏剧引擎 · 秒级免联网' : 'Local Dramaturgy Engine · Instant'}
                    </span>
                  )}

                  {!isLaunchpad && draftBp && draftBp.logline.trim() ? (
                    <button
                      type="button"
                      className="sc-btn sc-btn--ghost sc-btn--sm"
                      onClick={() => setComposerExpanded(false)}
                    >
                      <span>{isZh ? '收起输入舱' : 'Collapse'}</span>
                      <ChevronUp size={13} strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              </div>

              <textarea
                className="sc-story-textarea"
                rows={3}
                value={premiseInput}
                onChange={(e) => setPremiseInput(e.target.value)}
                placeholder={
                  isZh
                    ? '例如：豪门真假千金在深夜街角咖啡馆摊牌，假千金失手打翻热咖啡露出手腕旧疤……（也可直接粘贴一整段小说剧情）'
                    : 'e.g., True and fake heiresses confront each other in a late-night corner cafe; spilled hot coffee exposes an old wrist scar...'
                }
              />

              {/* 3 One-Click Inspiration Capsules */}
              <div
                className="sc-story-chips"
                role="group"
                aria-label={isZh ? '一键试玩灵感胶囊' : 'Story Inspirations'}
              >
                {STORY_INSPIRATIONS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="sc-story-chip"
                    onClick={() => {
                      setPremiseInput(isZh ? item.premiseZh : item.premiseEn);
                      setSelectedGenre(item.genreId);
                      const presetStock = FILM_STOCK_PRESETS.find((f) => f.id === item.filmStockId);
                      if (presetStock) setSelectedFilmStock(presetStock.prompt);
                    }}
                  >
                    <Lightbulb
                      size={13}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="sc-story-chip__icon"
                    />
                    <span>{isZh ? item.chipZh : item.chipEn}</span>
                  </button>
                ))}
              </div>

              {/* Optional Project Title + Aspect Ratio (Zero-State Launchpad) + Genre, Pace & Film Stock */}
              <div className="sc-story-selectors-grid">
                {isLaunchpad ? (
                  <>
                    <div className="sc-story-selector-group">
                      <span className="sc-story-selector-label">
                        {isZh ? '剧集名称（选填）' : 'Project Title (Optional)'}
                      </span>
                      <input
                        className="sc-input"
                        value={launchpadTitle}
                        onChange={(e) => setLaunchpadTitle(e.target.value)}
                        placeholder={
                          isZh
                            ? '剧集名称（留空将根据剧情自动命名）'
                            : 'Project title (leave blank to auto-name from story)'
                        }
                      />
                    </div>

                    <div className="sc-story-selector-group">
                      <span className="sc-story-selector-label">
                        {isZh ? '画面比例' : 'Aspect Ratio'}
                      </span>
                      <div
                        className="sc-story-pills-wrap"
                        role="radiogroup"
                        aria-label={isZh ? '画面比例' : 'Aspect Ratio'}
                      >
                        {LAUNCHPAD_ASPECT_OPTIONS.map((opt) => (
                          <button
                            key={opt.ratio}
                            type="button"
                            role="radio"
                            aria-checked={launchpadAspect === opt.ratio}
                            className={`sc-story-option-pill sc-tabular${
                              launchpadAspect === opt.ratio ? ' sc-story-option-pill--active' : ''
                            }`}
                            onClick={() => setLaunchpadAspect(opt.ratio)}
                          >
                            {isZh ? opt.labelZh : opt.labelEn}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                ) : null}

                <div className="sc-story-selector-group">
                  <span className="sc-story-selector-label">
                    {isZh ? '题材氛围' : 'Genre & Atmosphere'}
                  </span>
                  <div className="sc-story-pills-wrap">
                    {STORY_GENRE_OPTIONS.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        className={`sc-story-option-pill${
                          selectedGenre === g.id ? ' sc-story-option-pill--active' : ''
                        }`}
                        onClick={() => setSelectedGenre(g.id)}
                      >
                        {isZh ? g.labelZh : g.labelEn}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sc-story-selector-group">
                  <span className="sc-story-selector-label">
                    {isZh ? '目标节奏与镜数' : 'Target Pacing'}
                  </span>
                  <div className="sc-story-pills-wrap">
                    {STORY_PACE_OPTIONS.map((p) => (
                      <button
                        key={p.shotCount}
                        type="button"
                        className={`sc-story-option-pill sc-tabular${
                          selectedShotCount === p.shotCount ? ' sc-story-option-pill--active' : ''
                        }`}
                        onClick={() => setSelectedShotCount(p.shotCount)}
                      >
                        {isZh ? p.labelZh : p.labelEn}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sc-story-selector-group" style={{ gridColumn: '1 / -1' }}>
                  <span className="sc-story-selector-label">
                    {isZh
                      ? '全片色彩与胶片质感锚点（自动注入全部母版与 Veo 3.1 提示词）'
                      : 'Film Stock & Color Texture Lock (Auto-injected into all prompts)'}
                  </span>
                  <div className="sc-story-pills-wrap">
                    {FILM_STOCK_PRESETS.map((stock) => {
                      const active = selectedFilmStock === stock.prompt;
                      return (
                        <button
                          key={stock.id}
                          type="button"
                          className={`sc-story-option-pill${
                            active ? ' sc-story-option-pill--active' : ''
                          }`}
                          onClick={() => {
                            setSelectedFilmStock(stock.prompt);
                            if (draftBp) {
                              updateDraft((prev) => ({ ...prev, filmStockPrompt: stock.prompt }));
                            }
                          }}
                        >
                          <FilmLutSwatch
                            primary={stock.swatchColor}
                            secondary={stock.swatchSecondary}
                          />
                          <span>{isZh ? stock.shortZh : stock.shortEn}</span>
                        </button>
                      );
                    })}
                  </div>
                  <input
                    className="sc-input"
                    style={{ marginTop: 4 }}
                    value={selectedFilmStock}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedFilmStock(val);
                      if (draftBp) {
                        updateDraft((prev) => ({ ...prev, filmStockPrompt: val }));
                      }
                    }}
                    placeholder={
                      isZh
                        ? '可自定义胶片型号或视觉质感描述，例如 Kodak Vision3 500T...'
                        : 'Custom film stock or visual texture prompt...'
                    }
                  />
                </div>
              </div>

              {/* Action Row */}
              <div className="sc-story-composer__actions">
                <div className="sc-story-composer__cta-group">
                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-story-generate-btn"
                    disabled={generating}
                    onClick={() => void handleGenerateBlueprint()}
                  >
                    {generating ? (
                      <RefreshCw
                        size={14}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="sc-icon-spin"
                      />
                    ) : (
                      <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>
                      {generating
                        ? isLaunchpad
                          ? isZh
                            ? '正在建剧并拆解制片流程…'
                            : 'Creating Project & Mapping Playbook…'
                          : isZh
                            ? '正在拆解制片流程…'
                            : 'Mapping Production Flow…'
                        : isLaunchpad
                          ? isZh
                            ? '一键建剧并生成超详细制片流程'
                            : 'Create Project & Generate 12-Step Playbook'
                          : isZh
                            ? '生成超详细制片流程'
                            : 'Generate Detailed Production Flow'}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="sc-btn sc-btn--pill"
                    onClick={() => setGeminiModalOpen(true)}
                  >
                    <Globe size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>
                      {isZh
                        ? '借助 Gemini 网页版深度定制并导入'
                        : 'Customize & Import via Gemini Web'}
                    </span>
                  </button>
                </div>

                {!isLaunchpad ? (
                  <button
                    type="button"
                    className={`sc-btn sc-btn--ghost sc-btn--sm${
                      flashKey === 'antigravity_copy' ? ' sc-btn--success' : ''
                    }`}
                    onClick={() => void handleCopyAntigravityPrompt()}
                  >
                    {flashKey === 'antigravity_copy' ? (
                      <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Clapperboard size={13} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>
                      {flashKey === 'antigravity_copy'
                        ? isZh
                          ? '已复制共创口令'
                          : 'Co-Director Prompt Copied'
                        : isZh
                          ? '复制口令由 Antigravity 深度共创'
                          : 'Copy Prompt for Antigravity Co-Creation'}
                    </span>
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      </section>

      {draftBp ? (
        <>
          {/* ================================================================
              Editorial Industrial Pipeline & Aesthetic Spec Lock Callout
              ================================================================ */}
          {viewingPhase !== 'shoot_deliver' ? (
            <section
              className="sc-sop-spec-banner"
              aria-label={isZh ? '全片工业化管线与技术规格锚定' : 'Pipeline & Technical Spec Lock'}
            >
              <p className="sc-sop-spec-banner__p">
                {isZh ? (
                  <>
                    全片制作采用「<strong>StageCut 本地母版中枢</strong> +{' '}
                    <strong>3D 防跳轴空间预演</strong> +{' '}
                    <strong>Google Flow (Veo 3.1) 动态表演与运镜</strong>
                    」的工业化管线，按顺序分为{' '}
                    <strong>{allSopSteps.length} 个标准执行步</strong>
                    （四大阶段逐步拍板对齐），零付费 API Key 即可独立完成电影节级成片。
                  </>
                ) : (
                  <>
                    Full production follows the{' '}
                    <strong>
                      StageCut Local Master Hub + 3D 180°-Safe Previz + Google Flow (Veo 3.1)
                    </strong>{' '}
                    industrial pipeline across <strong>{allSopSteps.length} standard steps</strong>{' '}
                    with zero paid API keys.
                  </>
                )}
              </p>
              <p className="sc-sop-spec-banner__p">
                {isZh ? (
                  <>
                    在生成任何画面前，先锁定全片统一技术规格：<strong>画幅</strong>{' '}
                    <code className="sc-sop-code">{aspectRatio}</code> 原生生成（分辨率{' '}
                    <code className="sc-sop-code">
                      {aspectSpec.width}×{aspectSpec.height}
                    </code>
                    ，顶部可随时切 <code className="sc-sop-code">9:16</code> /{' '}
                    <code className="sc-sop-code">16:9</code> /{' '}
                    <code className="sc-sop-code">2.39:1</code> 电影宽银幕）、<strong>帧率</strong>{' '}
                    <code className="sc-sop-code">{fps}fps</code>、<strong>色彩风格锚定</strong>{' '}
                    <code className="sc-sop-code">{activeFilmLabel}</code>。
                  </>
                ) : (
                  <>
                    Global Technical Spec Lock before rendering any frame: <strong>Aspect</strong>{' '}
                    <code className="sc-sop-code">{aspectRatio}</code> (
                    <code className="sc-sop-code">
                      {aspectSpec.width}×{aspectSpec.height}
                    </code>
                    ), <strong>Frame Rate</strong> <code className="sc-sop-code">{fps}fps</code>,{' '}
                    <strong>Color & Film Stock Anchor</strong>{' '}
                    <code className="sc-sop-code">{activeFilmLabel}</code>.
                  </>
                )}
              </p>
            </section>
          ) : null}

          {/* ================================================================
              Section B · 4-Stage Alignment Gate Bar
              ================================================================ */}
          <nav
            className="sc-stage-track"
            aria-label={isZh ? '四阶逐步对齐进度条' : '4-Stage Alignment Progress'}
          >
            {PHASE_ORDER.map((pId) => {
              const meta = getPhaseMeta(pId, isZh);
              const status: StoryPhaseStatus = draftBp.phaseStatuses[pId] ?? 'locked';
              const unlocked = status !== 'locked' || pId === draftBp.currentPhase;
              const isViewing = viewingPhase === pId;

              const isApproved = status === 'approved';
              const isActive = !isApproved && (status === 'active' || pId === draftBp.currentPhase);

              let stateClass = 'sc-stage-step__state';
              if (isApproved) {
                stateClass = 'sc-stage-step__state sc-stage-step__state--approved';
              } else if (isActive) {
                stateClass = 'sc-stage-step__state sc-stage-step__state--active';
              }

              return (
                <button
                  key={pId}
                  type="button"
                  disabled={!unlocked}
                  aria-current={isViewing ? 'step' : undefined}
                  className={`sc-stage-step${isViewing ? ' sc-stage-step--viewing' : ''}`}
                  onClick={() => {
                    setViewingPhase(pId);
                    setSopCollapsed(pId === 'shoot_deliver');
                  }}
                >
                  <div className="sc-stage-step__top">
                    <span className="sc-stage-step__title">{meta.shortTitle}</span>
                    <span className="sc-badge sc-stage-step__range">{meta.stepRangeLabel}</span>
                  </div>
                  <span className={stateClass}>
                    {isApproved ? (
                      <>
                        <CheckCircle2 size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '已确认锁定' : 'Approved & Locked'}</span>
                      </>
                    ) : isActive ? (
                      <>
                        <span className="sc-stage-dot" aria-hidden="true" />
                        <span>{isZh ? '当前正在对齐' : 'Aligning Now'}</span>
                      </>
                    ) : (
                      <span>{isZh ? '待上一步确认后解锁' : 'Unlocks after previous step'}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </nav>

          {/* ================================================================
              Editorial Master Producer SOP Guidebook for Current Phase
              ================================================================ */}
          <section className="sc-sop-guide" aria-label={phaseMeta.stageHeading}>
            <div className="sc-sop-guide__header">
              <h2 className="sc-sop-guide__title">{phaseMeta.stageHeading}</h2>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {isDirty ? (
                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm${
                      flashKey === 'draft_saved' ? ' sc-btn--success' : ''
                    }`}
                    disabled={savingDraft}
                    onClick={() => void handleSaveDraftQuietly()}
                  >
                    {flashKey === 'draft_saved' ? (
                      <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                    ) : null}
                    <span>
                      {flashKey === 'draft_saved'
                        ? isZh
                          ? '已保存修改'
                          : 'Saved'
                        : isZh
                          ? '保存草稿'
                          : 'Save Draft'}
                    </span>
                  </button>
                ) : null}

                <button
                  type="button"
                  className="sc-btn sc-btn--ghost sc-btn--sm"
                  onClick={() => setSopCollapsed((prev) => !prev)}
                >
                  <span>
                    {sopCollapsed
                      ? isZh
                        ? '展开本阶段制片原理解析'
                        : 'Show Producer SOP Guide'
                      : isZh
                        ? '收起原理解析'
                        : 'Hide SOP Guide'}
                  </span>
                  {sopCollapsed ? (
                    <ChevronDown size={13} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <ChevronUp size={13} strokeWidth={1.75} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            {!sopCollapsed ? (
              <div className="sc-sop-steps-list">
                {currentPhaseSopSteps.map((step) => {
                  const stepDone = Boolean(step.completed) || flashKey === `sop_${step.stepNumber}`;
                  const stepNumFormatted = String(step.stepNumber).padStart(2, '0');
                  return (
                    <div
                      key={step.stepNumber}
                      className={`sc-sop-step-item${stepDone ? ' sc-sop-step-item--done' : ''}`}
                    >
                      <div className="sc-sop-step-item__head">
                        <div className="sc-sop-step-item__title-group">
                          <span className="sc-sop-step-pill">Step {stepNumFormatted}</span>
                          <h3 className="sc-sop-step-item__heading">
                            {stripDuplicateStepPrefix(step.title)}
                          </h3>
                        </div>
                        <button
                          type="button"
                          className={`sc-btn sc-btn--sm sc-btn--pill${
                            stepDone ? ' sc-btn--success' : ''
                          }`}
                          onClick={() => void handleExecuteSopStep(step)}
                        >
                          {stepDone ? (
                            <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Zap size={12} strokeWidth={1.75} aria-hidden="true" />
                          )}
                          <span>{step.actionLabel}</span>
                        </button>
                      </div>

                      <p className="sc-sop-step-item__why">
                        {renderInlineCodeText(step.whyExplanation)}
                      </p>

                      {step.specRows && step.specRows.length > 0 ? (
                        <div className="sc-sop-table-wrap">
                          <table className="sc-sop-table">
                            <thead>
                              <tr>
                                <th>{isZh ? '文件夹名称' : 'Folder / Key'}</th>
                                <th>{isZh ? '用途说明' : 'Purpose'}</th>
                                <th>{isZh ? '文件命名规范示例' : 'Naming Convention Example'}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {step.specRows.map((row, rIdx) => (
                                <tr key={`${step.stepNumber}_row_${rIdx}`}>
                                  <td>
                                    <code className="sc-sop-code">{row.folderOrKey}</code>
                                  </td>
                                  <td>{row.purpose}</td>
                                  <td>
                                    {row.namingExample
                                      .split(/[、,，]/)
                                      .map((tok) => tok.trim())
                                      .filter(Boolean)
                                      .map((tok, tIdx, arr) => (
                                        <React.Fragment key={tIdx}>
                                          <code className="sc-sop-code">{tok}</code>
                                          {tIdx < arr.length - 1 ? ' 、 ' : ''}
                                        </React.Fragment>
                                      ))}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {draftBp.generatedBy === 'gemini_import' && draftBp.sopMarkdown ? (
                  <details className="sc-disclosure" style={{ marginTop: 10 }}>
                    <summary>
                      {isZh
                        ? '查看导入的完整 Gemini 制片总监原始笔记'
                        : 'View Full Imported Gemini Producer Notes'}
                    </summary>
                    <pre
                      className="sc-prompt-box"
                      style={{ marginTop: 10, whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}
                    >
                      {draftBp.sopMarkdown}
                    </pre>
                  </details>
                ) : null}
              </div>
            ) : null}
          </section>

          {/* ================================================================
              Section C · Focused Single-Stage Workspace
              ================================================================ */}
          <div ref={workspaceAnchorRef} key={viewingPhase} className="sc-story-stage-pane">
            {/* --------------------------------------------------------------
                STAGE 1: Outline & Hook Alignment ('outline')
                -------------------------------------------------------------- */}
            {viewingPhase === 'outline' ? (
              <>
                <div className="sc-outline-grid">
                  <div className="sc-outline-card sc-outline-card--wide">
                    <div className="sc-outline-card__label">
                      <span className="sc-outline-card__title">
                        <FileText
                          size={14}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="sc-outline-card__icon"
                        />
                        <span>{isZh ? '一句话故事核 (Logline)' : 'Core Logline'}</span>
                      </span>
                      <span className="sc-outline-card__hint">
                        {isZh ? '主角 · 困境 · 终极赌注' : 'Protagonist · Conflict · Stakes'}
                      </span>
                    </div>
                    <textarea
                      className="sc-textarea"
                      rows={2}
                      value={draftBp.logline}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, logline: e.target.value }))
                      }
                    />
                  </div>

                  <div className="sc-outline-card">
                    <div className="sc-outline-card__label">
                      <span className="sc-outline-card__title">
                        <Flame
                          size={14}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="sc-outline-card__icon"
                        />
                        <span>
                          {isZh
                            ? '黄金前 3 秒钩子 (0–3s Opening Hook)'
                            : '0–3s Opening Visual Hook'}
                        </span>
                      </span>
                      <span className="sc-outline-card__hint">
                        {isZh ? '第一眼抓人的动作细节' : 'Immediate physical hook'}
                      </span>
                    </div>
                    <textarea
                      className="sc-textarea"
                      rows={3}
                      value={draftBp.openingHook3s}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, openingHook3s: e.target.value }))
                      }
                    />
                  </div>

                  <div className="sc-outline-card">
                    <div className="sc-outline-card__label">
                      <span className="sc-outline-card__title">
                        <Zap
                          size={14}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="sc-outline-card__icon"
                        />
                        <span>
                          {isZh
                            ? '核心矛盾与压迫递进 (Escalation)'
                            : 'Core Conflict & Escalation'}
                        </span>
                      </span>
                      <span className="sc-outline-card__hint">
                        {isZh ? '双方筹码与对峙升级' : 'Rising dramatic pressure'}
                      </span>
                    </div>
                    <textarea
                      className="sc-textarea"
                      rows={3}
                      value={draftBp.coreConflict}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, coreConflict: e.target.value }))
                      }
                    />
                  </div>

                  <div className="sc-outline-card">
                    <div className="sc-outline-card__label">
                      <span className="sc-outline-card__title">
                        <RefreshCw
                          size={14}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="sc-outline-card__icon"
                        />
                        <span>
                          {isZh ? '中段反转点 (Midpoint Turn)' : 'Midpoint Power Turn'}
                        </span>
                      </span>
                      <span className="sc-outline-card__hint">
                        {isZh ? '打破预期的真相揭露' : 'Unexpected table-turning reveal'}
                      </span>
                    </div>
                    <textarea
                      className="sc-textarea"
                      rows={3}
                      value={draftBp.midpointReversal}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, midpointReversal: e.target.value }))
                      }
                    />
                  </div>

                  <div className="sc-outline-card">
                    <div className="sc-outline-card__label">
                      <span className="sc-outline-card__title">
                        <Crosshair
                          size={14}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="sc-outline-card__icon"
                        />
                        <span>{isZh ? '集尾悬念卡点 (Cliffhanger)' : 'Ending Cliffhanger'}</span>
                      </span>
                      <span className="sc-outline-card__hint">
                        {isZh ? '让人欲罢不能的收尾定格' : 'Final unresolved hook'}
                      </span>
                    </div>
                    <textarea
                      className="sc-textarea"
                      rows={3}
                      value={draftBp.endingCliffhanger}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, endingCliffhanger: e.target.value }))
                      }
                    />
                  </div>

                  <div className="sc-outline-card sc-outline-card--wide">
                    <div className="sc-outline-card__label">
                      <span className="sc-outline-card__title">
                        <Clapperboard
                          size={14}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="sc-outline-card__icon"
                        />
                        <span>{isZh ? '导演视听基调' : 'Director Visual & Acoustic Notes'}</span>
                      </span>
                      <span className="sc-outline-card__hint">
                        {isZh ? '光影冷暖 · 镜头呼吸 · 声音留白' : 'Lighting · Lens feel · Soundscape'}
                      </span>
                    </div>
                    <textarea
                      className="sc-textarea"
                      rows={2}
                      value={draftBp.directorNotes}
                      onChange={(e) =>
                        updateDraft((prev) => ({ ...prev, directorNotes: e.target.value }))
                      }
                    />
                  </div>
                </div>

                <div className="sc-story-gate-footer">
                  <span className="sc-story-gate-hint">
                    <Lightbulb
                      size={14}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      style={{ color: 'var(--accent)', flexShrink: 0 }}
                    />
                    <span>
                      {isZh
                        ? '随时可直接改上面的字，拍板后系统会自动推导演员造型与 3D 场地'
                        : 'Edit any card directly — approving automatically drives Cast & 3D Sets'}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-story-gate-btn"
                    disabled={advancing}
                    onClick={() => void handleAdvancePhase('outline')}
                  >
                    {advancing ? (
                      <RefreshCw
                        size={14}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="sc-icon-spin"
                      />
                    ) : (
                      <CheckCircle2 size={15} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>
                      {advancing
                        ? isZh
                          ? '正在锁定故事大纲…'
                          : 'Locking Story Outline…'
                        : isZh
                          ? '故事脉络满意，拍板进入第 2 步：对齐演员与场地'
                          : 'Approve Story Outline & Enter Step 2: Cast & Sets'}
                    </span>
                    {!advancing ? (
                      <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
                    ) : null}
                  </button>
                </div>
              </>
            ) : null}

            {/* --------------------------------------------------------------
                STAGE 2: Cast, 3D Sets & Props ('cast_sets')
                -------------------------------------------------------------- */}
            {viewingPhase === 'cast_sets' ? (
              <>
                {/* Cast Drafts */}
                <div className="sc-cast-block">
                  <div className="sc-cast-block__head">
                    <div>
                      <h3 className="sc-cast-block__title">
                        <Users size={16} strokeWidth={1.75} aria-hidden="true" />
                        <span>
                          {isZh
                            ? `出场演员与四态造型设定 (${draftBp.castDrafts.length})`
                            : `Cast & Wardrobe Turnarounds (${draftBp.castDrafts.length})`}
                        </span>
                      </h3>
                      <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                        {isZh
                          ? '确认后将自动写入「角色布景」库，所有镜头共用同一张脸与服装锚点'
                          : 'Automatically materializes into Series Bible to prevent face drift across cuts'}
                      </span>
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => onJumpToTab('bible')}
                      >
                        <span>{isZh ? '去定妆库细调' : 'Open Cast & Sets Library'}</span>
                      </button>
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm sc-btn--primary"
                        onClick={() => {
                          const newId = makeDraftId('cast');
                          const nextCast: StoryCastDraft = {
                            id: newId,
                            name: isZh
                              ? `新角色 ${draftBp.castDrafts.length + 1}`
                              : `Actor ${draftBp.castDrafts.length + 1}`,
                            role: isZh ? '关键配角' : 'Supporting Role',
                            personalityAndArc: isZh ? '外冷内热，手握关键线索' : 'Holds key secret',
                            boneStructurePrompt:
                              'distinctive East Asian facial bone structure, sharp expressive eyes, natural skin pores',
                            wardrobeVariants: [
                              {
                                id: `${newId}_var_1`,
                                name: isZh ? '主造型' : 'Primary Outfit',
                                wardrobePrompt: 'tailored dark trench coat, crisp collar',
                              },
                            ],
                            mannequinColor: '#30d158',
                            heightCm: 175,
                            defaultVoice: 'zh-CN-YunxiNeural',
                          };
                          updateDraft((prev) => ({
                            ...prev,
                            castDrafts: [...prev.castDrafts, nextCast],
                          }));
                        }}
                      >
                        <Plus size={13} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '新增演员' : 'Add Actor'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="sc-cast-cards-grid">
                    {draftBp.castDrafts.map((cast, cIdx) => {
                      const bibleChar = bible.characters.find(
                        (c) => c.id === cast.id || c.name === cast.name,
                      );
                      const previewRel =
                        bibleChar?.variants[0]?.gridImage2x2 ?? bibleChar?.masterImage;
                      const queuedFlash = flashKey === `queue_cast_${cast.id}`;

                      const patchCast = (patch: Partial<StoryCastDraft>): void => {
                        updateDraft((prev) => ({
                          ...prev,
                          castDrafts: prev.castDrafts.map((item, i) =>
                            i === cIdx ? { ...item, ...patch } : item,
                          ),
                        }));
                      };

                      return (
                        <div key={cast.id} className="sc-draft-card">
                          <div className="sc-draft-card__top">
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                minWidth: 0,
                                flex: '1 1 180px',
                              }}
                            >
                              <input
                                type="color"
                                aria-label={isZh ? '3D 代表色' : '3D Color'}
                                value={cast.mannequinColor}
                                onChange={(e) => patchCast({ mannequinColor: e.target.value })}
                                style={{
                                  width: 24,
                                  height: 24,
                                  padding: 0,
                                  border: 'none',
                                  borderRadius: 6,
                                  background: 'transparent',
                                  cursor: 'pointer',
                                  flexShrink: 0,
                                }}
                              />
                              <input
                                className="sc-input"
                                style={{ fontWeight: 700 }}
                                value={cast.name}
                                onChange={(e) => patchCast({ name: e.target.value })}
                                placeholder={isZh ? '角色姓名' : 'Character Name'}
                              />
                            </div>

                            <ConfirmDangerButton
                              confirmLabel={isZh ? '确认删除?' : 'Delete?'}
                              cancelLabel={isZh ? '取消' : 'Cancel'}
                              title={isZh ? '移除该角色' : 'Remove Actor'}
                              onConfirm={() => {
                                updateDraft((prev) => ({
                                  ...prev,
                                  castDrafts: prev.castDrafts.filter((_, i) => i !== cIdx),
                                }));
                              }}
                            />
                          </div>

                          <div className="sc-grid-2">
                            <label className="sc-field">
                              <span className="sc-field__label">
                                {isZh ? '角色身份' : 'Role'}
                              </span>
                              <input
                                className="sc-input"
                                value={cast.role}
                                onChange={(e) => patchCast({ role: e.target.value })}
                              />
                            </label>

                            <label className="sc-field">
                              <span className="sc-field__label">
                                {isZh ? '默认配音音色' : 'Dialogue Voice'}
                              </span>
                              <select
                                className="sc-select"
                                value={cast.defaultVoice}
                                onChange={(e) => patchCast({ defaultVoice: e.target.value })}
                              >
                                {EDGE_TTS_VOICE_OPTIONS.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {isZh ? v.labelZh : v.labelEn}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </div>

                          <label className="sc-field">
                            <span className="sc-field__label">
                              {isZh ? '骨相长相固定描述（防换脸核心）' : 'Facial Bone Structure Lock'}
                            </span>
                            <textarea
                              className="sc-textarea"
                              rows={2}
                              value={cast.boneStructurePrompt}
                              onChange={(e) => patchCast({ boneStructurePrompt: e.target.value })}
                            />
                          </label>

                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                              }}
                            >
                              <span className="sc-field__label">
                                {isZh ? '本集服装妆造' : 'Wardrobe Looks'}
                              </span>
                              <button
                                type="button"
                                className="sc-btn sc-btn--ghost sc-btn--sm"
                                onClick={() =>
                                  patchCast({
                                    wardrobeVariants: [
                                      ...cast.wardrobeVariants,
                                      {
                                        id: makeDraftId(`${cast.id}_var`),
                                        name: isZh
                                          ? `造型 ${cast.wardrobeVariants.length + 1}`
                                          : `Look ${cast.wardrobeVariants.length + 1}`,
                                        wardrobePrompt: 'dramatic weather-worn outfit',
                                      },
                                    ],
                                  })
                                }
                              >
                                <Plus size={12} strokeWidth={1.75} aria-hidden="true" />
                                <span>{isZh ? '加一套造型' : 'Add Outfit'}</span>
                              </button>
                            </div>

                            {cast.wardrobeVariants.map((v, vIdx) => (
                              <div key={v.id} className="sc-wardrobe-row">
                                <input
                                  className="sc-input"
                                  value={v.name}
                                  onChange={(e) => {
                                    const nextVars = cast.wardrobeVariants.map((item, idx) =>
                                      idx === vIdx ? { ...item, name: e.target.value } : item,
                                    );
                                    patchCast({ wardrobeVariants: nextVars });
                                  }}
                                />
                                <input
                                  className="sc-input sc-wardrobe-row__prompt"
                                  value={v.wardrobePrompt}
                                  onChange={(e) => {
                                    const nextVars = cast.wardrobeVariants.map((item, idx) =>
                                      idx === vIdx
                                        ? { ...item, wardrobePrompt: e.target.value }
                                        : item,
                                    );
                                    patchCast({ wardrobeVariants: nextVars });
                                  }}
                                />
                                {cast.wardrobeVariants.length > 1 ? (
                                  <ConfirmDangerButton
                                    confirmLabel={isZh ? '删?' : 'Del?'}
                                    cancelLabel={isZh ? '否' : 'No'}
                                    onConfirm={() => {
                                      patchCast({
                                        wardrobeVariants: cast.wardrobeVariants.filter(
                                          (_, idx) => idx !== vIdx,
                                        ),
                                      });
                                    }}
                                  />
                                ) : null}
                              </div>
                            ))}
                          </div>

                          <div className="sc-draft-thumb-row">
                            {previewRel ? (
                              <img
                                className="sc-draft-thumb"
                                src={toMediaUrl(projectId, previewRel)}
                                alt={cast.name}
                              />
                            ) : null}
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: 8,
                                flex: 1,
                                minWidth: 0,
                              }}
                            >
                              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                {previewRel
                                  ? isZh
                                    ? '已有定妆参考图'
                                    : 'Reference Ready'
                                  : isZh
                                    ? '拍板后自动建档，也可立即派单生图'
                                    : 'Auto-created on approve or queue sheet now'}
                              </span>
                              <button
                                type="button"
                                className={`sc-btn sc-btn--sm sc-btn--pill${
                                  queuedFlash ? ' sc-btn--success' : ''
                                }`}
                                onClick={() => void handleQueueCharacterGrid(cast)}
                              >
                                {queuedFlash ? (
                                  <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                                ) : (
                                  <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" />
                                )}
                                <span>
                                  {queuedFlash
                                    ? isZh
                                      ? '已派单 2×2 定妆图'
                                      : 'Queued 2×2 Sheet'
                                    : isZh
                                      ? '派单画 2×2 定妆图'
                                      : 'Queue 2×2 Look Sheet'}
                                </span>
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Location Drafts */}
                <div className="sc-cast-block">
                  <div className="sc-cast-block__head">
                    <div>
                      <h3 className="sc-cast-block__title">
                        <MapPin size={16} strokeWidth={1.75} aria-hidden="true" />
                        <span>
                          {isZh
                            ? `3D 拍摄场地与东西南北方位 (${draftBp.locationDrafts.length})`
                            : `3D Stage Sets & Compass Layout (${draftBp.locationDrafts.length})`}
                        </span>
                      </h3>
                      <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                        {isZh
                          ? '选择匹配的 3D 舞台白模模板，下一步将自动摆放演员与正反打机位'
                          : 'Binds directly to the 3D Stage whitebox room for automatic 180° camera blocking'}
                      </span>
                    </div>

                    <button
                      type="button"
                      className="sc-btn sc-btn--sm sc-btn--primary"
                      onClick={() => {
                        const preset = ROOM_PRESETS.neon_cafe_booth;
                        const nextLoc: StoryLocationDraft = {
                          id: makeDraftId('loc'),
                          name: isZh ? preset.nameZh : preset.nameEn,
                          roomPreset: 'neon_cafe_booth',
                          lightingMood: isZh ? preset.lightingDefaultZh : preset.lightingDefaultEn,
                          compassNotes: isZh ? preset.compassSummaryZh : preset.compassSummaryEn,
                          dramaticFunction: isZh ? '核心对手戏密闭空间' : 'Primary confrontation space',
                        };
                        updateDraft((prev) => ({
                          ...prev,
                          locationDrafts: [...prev.locationDrafts, nextLoc],
                        }));
                      }}
                    >
                      <Plus size={13} strokeWidth={1.75} aria-hidden="true" />
                      <span>{isZh ? '新增场地' : 'Add 3D Set'}</span>
                    </button>
                  </div>

                  <div className="sc-cast-cards-grid">
                    {draftBp.locationDrafts.map((loc, lIdx) => {
                      const bibleLoc = bible.locations.find(
                        (l) => l.id === loc.id || l.name === loc.name,
                      );
                      const locQueued = flashKey === `queue_loc_${loc.id}`;

                      const patchLoc = (patch: Partial<StoryLocationDraft>): void => {
                        updateDraft((prev) => ({
                          ...prev,
                          locationDrafts: prev.locationDrafts.map((item, i) =>
                            i === lIdx ? { ...item, ...patch } : item,
                          ),
                        }));
                      };

                      return (
                        <div key={loc.id} className="sc-draft-card">
                          <div className="sc-draft-card__top">
                            <input
                              className="sc-input"
                              style={{ fontWeight: 700, flex: '1 1 180px' }}
                              value={loc.name}
                              onChange={(e) => patchLoc({ name: e.target.value })}
                            />
                            <ConfirmDangerButton
                              confirmLabel={isZh ? '确认删除?' : 'Delete?'}
                              cancelLabel={isZh ? '取消' : 'Cancel'}
                              onConfirm={() => {
                                updateDraft((prev) => ({
                                  ...prev,
                                  locationDrafts: prev.locationDrafts.filter((_, i) => i !== lIdx),
                                }));
                              }}
                            />
                          </div>

                          <div className="sc-field">
                            <span className="sc-field__label">
                              {isZh ? '3D 房间模板（一键联动方位陈设）' : '3D Room Preset'}
                            </span>
                            <div className="sc-story-pills-wrap">
                              {ROOM_PRESET_LIST.map((rp) => {
                                const active = loc.roomPreset === rp;
                                return (
                                  <button
                                    key={rp}
                                    type="button"
                                    className={`sc-story-option-pill${
                                      active ? ' sc-story-option-pill--active' : ''
                                    }`}
                                    onClick={() => {
                                      const spec = ROOM_PRESETS[rp];
                                      patchLoc({
                                        roomPreset: rp,
                                        compassNotes: isZh
                                          ? spec.compassSummaryZh
                                          : spec.compassSummaryEn,
                                        lightingMood: isZh
                                          ? spec.lightingDefaultZh
                                          : spec.lightingDefaultEn,
                                      });
                                    }}
                                  >
                                    {isZh ? ROOM_SHORT_LABELS[rp].zh : ROOM_SHORT_LABELS[rp].en}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <label className="sc-field">
                            <span className="sc-field__label">
                              {isZh ? '现场光线氛围' : 'Lighting & Mood'}
                            </span>
                            <input
                              className="sc-input"
                              value={loc.lightingMood}
                              onChange={(e) => patchLoc({ lightingMood: e.target.value })}
                            />
                          </label>

                          <label className="sc-field">
                            <span className="sc-field__label">
                              {isZh ? '东西南北方位陈设（防跳轴场记）' : 'N/S/E/W Compass Notes'}
                            </span>
                            <textarea
                              className="sc-textarea"
                              rows={2}
                              value={loc.compassNotes}
                              onChange={(e) => patchLoc({ compassNotes: e.target.value })}
                            />
                          </label>

                          <div className="sc-draft-thumb-row">
                            {bibleLoc?.conceptImage ? (
                              <img
                                className="sc-draft-thumb"
                                src={toMediaUrl(projectId, bibleLoc.conceptImage)}
                                alt={loc.name}
                              />
                            ) : null}
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: 8,
                                flex: 1,
                              }}
                            >
                              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                {isZh
                                  ? `已绑定 3D 舞台：${ROOM_SHORT_LABELS[loc.roomPreset].zh}`
                                  : `3D Bound: ${ROOM_SHORT_LABELS[loc.roomPreset].en}`}
                              </span>
                              <button
                                type="button"
                                className={`sc-btn sc-btn--sm sc-btn--pill${
                                  locQueued ? ' sc-btn--success' : ''
                                }`}
                                onClick={() => void handleQueueLocationConcept(loc)}
                              >
                                {locQueued ? (
                                  <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                                ) : (
                                  <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" />
                                )}
                                <span>
                                  {locQueued
                                    ? isZh
                                      ? '已派单概念图'
                                      : 'Queued Concept'
                                    : isZh
                                      ? '派单画场景概念图'
                                      : 'Queue Set Concept'}
                                </span>
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Key Props Drafts */}
                <div className="sc-cast-block">
                  <div className="sc-cast-block__head">
                    <div>
                      <h3 className="sc-cast-block__title">
                        <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />
                        <span>
                          {isZh
                            ? `关键反转道具 (${draftBp.propDrafts.length})`
                            : `Signature Plot Props (${draftBp.propDrafts.length})`}
                        </span>
                      </h3>
                      <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                        {isZh
                          ? '固定信物或证物细节，特写切镜不穿帮'
                          : 'Keeps close-up insert props visually identical across shots'}
                      </span>
                    </div>

                    <button
                      type="button"
                      className="sc-btn sc-btn--sm"
                      onClick={() => {
                        const nextProp: StoryPropDraft = {
                          id: makeDraftId('prop'),
                          name: isZh ? '关键证物' : 'Key Evidence',
                          category: 'token',
                          anchorPrompt:
                            'hero prop closeup detail, realistic material patina, studio rim light',
                          storySignificance: isZh ? '推动反转的核心线索' : 'Triggers the midpoint reveal',
                        };
                        updateDraft((prev) => ({
                          ...prev,
                          propDrafts: [...prev.propDrafts, nextProp],
                        }));
                      }}
                    >
                      <Plus size={13} strokeWidth={1.75} aria-hidden="true" />
                      <span>{isZh ? '新增道具' : 'Add Prop'}</span>
                    </button>
                  </div>

                  {draftBp.propDrafts.length > 0 ? (
                    <div className="sc-cast-cards-grid">
                      {draftBp.propDrafts.map((prop, pIdx) => {
                        const patchProp = (patch: Partial<StoryPropDraft>): void => {
                          updateDraft((prev) => ({
                            ...prev,
                            propDrafts: prev.propDrafts.map((item, i) =>
                              i === pIdx ? { ...item, ...patch } : item,
                            ),
                          }));
                        };
                        return (
                          <div key={prop.id} className="sc-draft-card">
                            <div className="sc-draft-card__top">
                              <input
                                className="sc-input"
                                style={{ fontWeight: 700, flex: '1 1 140px' }}
                                value={prop.name}
                                onChange={(e) => patchProp({ name: e.target.value })}
                              />
                              <select
                                className="sc-select"
                                style={{ width: 120, flexShrink: 0 }}
                                value={prop.category}
                                onChange={(e) =>
                                  patchProp({ category: e.target.value as PropCategory })
                                }
                              >
                                {PROP_CATEGORY_OPTIONS.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {isZh ? opt.labelZh : opt.labelEn}
                                  </option>
                                ))}
                              </select>
                              <ConfirmDangerButton
                                confirmLabel={isZh ? '确认删除?' : 'Delete?'}
                                cancelLabel={isZh ? '取消' : 'Cancel'}
                                onConfirm={() => {
                                  updateDraft((prev) => ({
                                    ...prev,
                                    propDrafts: prev.propDrafts.filter((_, i) => i !== pIdx),
                                  }));
                                }}
                              />
                            </div>

                            <label className="sc-field">
                              <span className="sc-field__label">
                                {isZh ? '外观材质锚点' : 'Visual Anchor'}
                              </span>
                              <input
                                className="sc-input"
                                value={prop.anchorPrompt}
                                onChange={(e) => patchProp({ anchorPrompt: e.target.value })}
                              />
                            </label>

                            <label className="sc-field">
                              <span className="sc-field__label">
                                {isZh ? '剧情关键作用' : 'Dramatic Significance'}
                              </span>
                              <input
                                className="sc-input"
                                value={prop.storySignificance}
                                onChange={(e) => patchProp({ storySignificance: e.target.value })}
                              />
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                <div className="sc-story-gate-footer">
                  <button
                    type="button"
                    className="sc-btn sc-btn--pill"
                    onClick={() => setViewingPhase('outline')}
                  >
                    <ArrowLeft size={13} strokeWidth={1.75} aria-hidden="true" />
                    <span>{isZh ? '回改故事大纲' : 'Back to Story Outline'}</span>
                  </button>

                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-story-gate-btn"
                    disabled={advancing}
                    onClick={() => void handleAdvancePhase('cast_sets')}
                  >
                    {advancing ? (
                      <RefreshCw
                        size={14}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="sc-icon-spin"
                      />
                    ) : (
                      <CheckCircle2 size={15} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>
                      {advancing
                        ? isZh
                          ? '正在写入设定库并排布分镜…'
                          : 'Materializing Series Bible…'
                        : isZh
                          ? '演员与场地确认无误，自动铺开分镜与 3D 机位'
                          : 'Approve Cast & Sets — Auto-Layout Beats & 3D Stage'}
                    </span>
                    {!advancing ? (
                      <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
                    ) : null}
                  </button>
                </div>
              </>
            ) : null}

            {/* --------------------------------------------------------------
                STAGE 3: Beat-by-Beat Screenplay & 180° Blocking ('beats_blocking')
                -------------------------------------------------------------- */}
            {viewingPhase === 'beats_blocking' ? (
              <>
                <div className="sc-section-bar">
                  <div>
                    <strong
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 7,
                        fontSize: 15,
                      }}
                    >
                      <FileText size={16} strokeWidth={1.75} aria-hidden="true" />
                      <span>
                        {isZh
                          ? '逐拍剧情脚本流（用剧情直接驱动机位）'
                          : 'Beat-by-Beat Screenplay Stream'}
                      </span>
                    </strong>
                    <div
                      className="sc-tabular"
                      style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}
                    >
                      {isZh
                        ? `共 ${draftBp.beats.length} 拍 · 预计成片总时长 ${draftBp.beats
                            .reduce((acc, b) => acc + b.durationSec, 0)
                            .toFixed(1)}s`
                        : `${draftBp.beats.length} beats · Total ~${draftBp.beats
                            .reduce((acc, b) => acc + b.durationSec, 0)
                            .toFixed(1)}s`}
                    </div>
                  </div>

                  <button
                    type="button"
                    className="sc-btn sc-btn--sm sc-btn--primary"
                    onClick={() => {
                      const nextIdx = draftBp.beats.length + 1;
                      const newBeat: StoryBeatItem = {
                        id: makeDraftId('beat'),
                        index: nextIdx,
                        beatType: 'cliffhanger',
                        sceneTitle: draftBp.beats[0]?.sceneTitle ?? (isZh ? '第一场' : 'Scene 1'),
                        locationDraftId: draftBp.locationDrafts[0]?.id ?? 'loc_1',
                        characterDraftIds: draftBp.castDrafts.map((c) => c.id),
                        speakerName: draftBp.castDrafts[0]?.name ?? '',
                        narrativeText: isZh
                          ? '角色缓缓抬头看向镜头方向，手中的关键证物在霓虹余光下清晰可见。'
                          : 'The character slowly raises their gaze as neon light catches the key clue.',
                        dialogue: '',
                        subtextAndEmotion: isZh ? '克制而锋利的悬念收束' : 'Restrained tension',
                        shotSize: 'CU',
                        focalLengthMm: 85,
                        cameraPreset: 'closeup_a',
                        interpolationMode: 'single',
                        durationSec: 4,
                        blockingSuggestion: isZh
                          ? '保持 180° 安全侧正打 85mm 特写，视线朝画右延展'
                          : 'Stay on 180° safe side, 85mm close-up looking screen-right',
                        soundAndFoley: isZh ? '窗外雨声骤然收轻，只剩呼吸声' : 'Rain hushes to quiet breath',
                        needsSync: true,
                      };
                      updateDraft((prev) => ({ ...prev, beats: [...prev.beats, newBeat] }));
                    }}
                  >
                    <Plus size={13} strokeWidth={1.75} aria-hidden="true" />
                    <span>{isZh ? '新增一拍剧情' : 'Add Story Beat'}</span>
                  </button>
                </div>

                <div className="sc-beat-list">
                  {draftBp.beats.map((beat, bIdx) => {
                    const kindBadge = formatBeatKindBadge(beat.beatType, isZh);
                    const lensBadge = formatPlainLensBadge(
                      beat.shotSize,
                      beat.focalLengthMm,
                      isZh,
                    );
                    const syncedFlash = flashKey === `sync_beat_${beat.id}`;

                    const patchBeat = (patch: Partial<StoryBeatItem>): void => {
                      updateDraft((prev) => ({
                        ...prev,
                        beats: prev.beats.map((item, i) =>
                          i === bIdx
                            ? {
                                ...item,
                                ...patch,
                                needsSync: item.linkedShotId ? true : item.needsSync,
                              }
                            : item,
                        ),
                      }));
                    };

                    return (
                      <article key={beat.id} className="sc-beat-card">
                        <div className="sc-beat-card__header">
                          <div className="sc-beat-card__meta">
                            <span className="sc-beat-num">
                              #{String(bIdx + 1).padStart(2, '0')}
                            </span>

                            <span className={`sc-beat-badge ${kindBadge.toneClass}`}>
                              <BeatKindIcon icon={kindBadge.icon} />
                              <span>{kindBadge.label}</span>
                            </span>

                            <select
                              className="sc-select"
                              style={{ width: 'auto', height: 28, padding: '0 24px 0 8px', fontSize: 12 }}
                              aria-label={isZh ? '节拍戏剧功能' : 'Beat Function'}
                              value={beat.beatType}
                              onChange={(e) =>
                                patchBeat({ beatType: e.target.value as StoryBeatKind })
                              }
                            >
                              {BEAT_KIND_OPTIONS.map((k) => {
                                const b = formatBeatKindBadge(k, isZh);
                                return (
                                  <option key={k} value={k}>
                                    {b.label}
                                  </option>
                                );
                              })}
                            </select>

                            <span className="sc-badge sc-badge--tier1">{lensBadge}</span>
                            <span className="sc-badge">
                              {formatPlainCameraPreset(beat.cameraPreset, isZh)}
                            </span>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            {beat.linkedShotId && (beat.needsSync || syncedFlash) ? (
                              <button
                                type="button"
                                className={`sc-btn sc-btn--sm sc-btn--pill${
                                  syncedFlash ? ' sc-btn--success' : ' sc-btn--primary'
                                }`}
                                disabled={syncingBeatId === beat.id}
                                onClick={() => void handleSyncSingleBeat(beat)}
                              >
                                {syncedFlash ? (
                                  <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                                ) : (
                                  <RefreshCw
                                    size={12}
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                    className={syncingBeatId === beat.id ? 'sc-icon-spin' : undefined}
                                  />
                                )}
                                <span>
                                  {syncedFlash
                                    ? isZh
                                      ? '已同步'
                                      : 'Synced'
                                    : isZh
                                      ? '同步修改至分镜'
                                      : 'Sync to Shot'}
                                </span>
                              </button>
                            ) : null}

                            {draftBp.beats.length > 1 ? (
                              <ConfirmDangerButton
                                confirmLabel={isZh ? '确认删除?' : 'Delete?'}
                                cancelLabel={isZh ? '取消' : 'Cancel'}
                                onConfirm={() => {
                                  updateDraft((prev) => ({
                                    ...prev,
                                    beats: prev.beats
                                      .filter((_, i) => i !== bIdx)
                                      .map((item, idx) => ({ ...item, index: idx + 1 })),
                                  }));
                                }}
                              />
                            ) : null}
                          </div>
                        </div>

                        <div className="sc-beat-card__body">
                          {/* Left Column: Plot Action, Dialogue & Subtext */}
                          <div className="sc-beat-col">
                            <label className="sc-field">
                              <span className="sc-field__label">
                                {isZh ? '本拍剧情动作（画面里具体发生什么）' : 'Beat Action'}
                              </span>
                              <textarea
                                className="sc-textarea"
                                rows={2}
                                value={beat.narrativeText}
                                onChange={(e) => patchBeat({ narrativeText: e.target.value })}
                              />
                            </label>

                            <div className="sc-beat-dialogue-grid">
                              <label className="sc-field">
                                <span className="sc-field__label">
                                  {isZh ? '说话角色' : 'Speaker'}
                                </span>
                                <input
                                  className="sc-input"
                                  list={`cast-list-${beat.id}`}
                                  value={beat.speakerName ?? ''}
                                  onChange={(e) => patchBeat({ speakerName: e.target.value })}
                                  placeholder={isZh ? '无台词可留空' : 'Optional'}
                                />
                                <datalist id={`cast-list-${beat.id}`}>
                                  {draftBp.castDrafts.map((c) => (
                                    <option key={c.id} value={c.name} />
                                  ))}
                                </datalist>
                              </label>

                              <label className="sc-field">
                                <span className="sc-field__label">
                                  {isZh ? '角色台词（自动生成配音与字幕）' : 'Spoken Dialogue'}
                                </span>
                                <input
                                  className="sc-input"
                                  value={beat.dialogue}
                                  onChange={(e) => patchBeat({ dialogue: e.target.value })}
                                  placeholder={isZh ? '输入本拍对白…' : 'Spoken line...'}
                                />
                              </label>
                            </div>

                            <label className="sc-field">
                              <span className="sc-field__label">
                                {isZh ? '潜台词与眼神表演细节' : 'Subtext & Micro-Expression'}
                              </span>
                              <input
                                className="sc-input"
                                value={beat.subtextAndEmotion}
                                onChange={(e) => patchBeat({ subtextAndEmotion: e.target.value })}
                              />
                            </label>
                          </div>

                          {/* Right Column: System-Inferred Optics, 180° Blocking & Foley */}
                          <div className="sc-beat-col sc-beat-col--camera">
                            <div className="sc-grid-2">
                              <label className="sc-field">
                                <span className="sc-field__label">
                                  {isZh ? '景别与焦段' : 'Framing & Lens'}
                                </span>
                                <div style={{ display: 'flex', gap: 6 }}>
                                  <select
                                    className="sc-select"
                                    value={beat.shotSize}
                                    onChange={(e) =>
                                      patchBeat({ shotSize: e.target.value as ShotSize })
                                    }
                                  >
                                    {SHOT_SIZE_LIST.map((sz) => (
                                      <option key={sz} value={sz}>
                                        {formatPlainShotSize(sz, isZh)}
                                      </option>
                                    ))}
                                  </select>
                                  <select
                                    className="sc-select sc-tabular"
                                    style={{ width: 92, flexShrink: 0 }}
                                    value={beat.focalLengthMm}
                                    onChange={(e) =>
                                      patchBeat({
                                        focalLengthMm: Number(e.target.value) as FocalLengthMm,
                                      })
                                    }
                                  >
                                    {FOCAL_LENGTH_OPTIONS.map((mm) => (
                                      <option key={mm} value={mm}>
                                        {mm}mm
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              </label>

                              <label className="sc-field">
                                <span className="sc-field__label">
                                  {isZh ? '机位方案与时长' : 'Camera & Duration'}
                                </span>
                                <div style={{ display: 'flex', gap: 6 }}>
                                  <select
                                    className="sc-select"
                                    value={beat.cameraPreset}
                                    onChange={(e) =>
                                      patchBeat({
                                        cameraPreset: e.target.value as CameraPresetType,
                                      })
                                    }
                                  >
                                    {CAMERA_PRESET_LIST.map((cp) => (
                                      <option key={cp} value={cp}>
                                        {formatPlainCameraPreset(cp, isZh)}
                                      </option>
                                    ))}
                                  </select>
                                  <input
                                    type="number"
                                    min={2}
                                    max={12}
                                    step={0.5}
                                    className="sc-input sc-tabular"
                                    style={{ width: 70, flexShrink: 0 }}
                                    value={beat.durationSec}
                                    onChange={(e) =>
                                      patchBeat({
                                        durationSec: Math.max(1, Number(e.target.value) || 4),
                                      })
                                    }
                                  />
                                </div>
                              </label>
                            </div>

                            <div className="sc-story-pills-wrap">
                              {(
                                [
                                  {
                                    id: 'single',
                                    zh: '单张首帧驱动',
                                    en: 'Single Start Frame',
                                  },
                                  {
                                    id: 'start_end',
                                    zh: '起止运镜 (首帧 A 至 尾帧 B)',
                                    en: 'Start-to-End Interpolation',
                                  },
                                ] as const
                              ).map((m) => (
                                <button
                                  key={m.id}
                                  type="button"
                                  className={`sc-story-option-pill${
                                    beat.interpolationMode === m.id
                                      ? ' sc-story-option-pill--active'
                                      : ''
                                  }`}
                                  onClick={() =>
                                    patchBeat({ interpolationMode: m.id as InterpolationMode })
                                  }
                                >
                                  {isZh ? m.zh : m.en}
                                </button>
                              ))}
                            </div>

                            <label className="sc-field">
                              <span className="sc-field__label">
                                {isZh ? '180° 防跳轴走位说明' : '180° Safe Blocking'}
                              </span>
                              <input
                                className="sc-input"
                                value={beat.blockingSuggestion}
                                onChange={(e) => patchBeat({ blockingSuggestion: e.target.value })}
                              />
                            </label>

                            <label className="sc-field">
                              <span className="sc-field__label">
                                {isZh ? '环境音与动作拟音' : 'Sound & Foley'}
                              </span>
                              <input
                                className="sc-input"
                                value={beat.soundAndFoley}
                                onChange={(e) => patchBeat({ soundAndFoley: e.target.value })}
                              />
                            </label>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>

                <div className="sc-story-gate-footer">
                  <button
                    type="button"
                    className="sc-btn sc-btn--pill"
                    onClick={() => setViewingPhase('cast_sets')}
                  >
                    <ArrowLeft size={13} strokeWidth={1.75} aria-hidden="true" />
                    <span>{isZh ? '回改演员场地' : 'Back to Cast & Sets'}</span>
                  </button>

                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-story-gate-btn"
                    disabled={advancing}
                    onClick={() => void handleAdvancePhase('beats_blocking')}
                  >
                    {advancing ? (
                      <RefreshCw
                        size={14}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="sc-icon-spin"
                      />
                    ) : (
                      <CheckCircle2 size={15} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>
                      {advancing
                        ? isZh
                          ? '正在自动铺开分镜与 180° 3D 机位…'
                          : 'Generating Storyboard & 180° 3D Stage…'
                        : isZh
                          ? '逐拍流程全部拍板，生成分镜台与 180° 3D 舞台并进入出片'
                          : 'Approve All Beats — Build Storyboard & 180° 3D Stage'}
                    </span>
                    {!advancing ? (
                      <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
                    ) : null}
                  </button>
                </div>
              </>
            ) : null}

            {/* --------------------------------------------------------------
                STAGE 4: Shoot & Deliver ('shoot_deliver')
                -------------------------------------------------------------- */}
            {viewingPhase === 'shoot_deliver' ? (
              <>
                <div className="sc-deliver-progress-card">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: 10,
                    }}
                  >
                    <div>
                      <strong className="sc-tabular" style={{ fontSize: 15 }}>
                        {isZh
                          ? `已完成 ${stage4Stats.completedBeats} / ${stage4Stats.total} 拍 · 随时可回点上方步骤修改剧情自动同步`
                          : `Completed ${stage4Stats.completedBeats} / ${stage4Stats.total} beats · Click any step above anytime to revise & sync`}
                      </strong>
                      <div
                        className="sc-tabular"
                        style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 2 }}
                      >
                        {isZh
                          ? `首帧图 ${stage4Stats.kfReadyCount}/${stage4Stats.total} · 动态视频 ${stage4Stats.videoReadyCount}/${stage4Stats.total} · 台词音轨 ${stage4Stats.audioReadyCount}/${stage4Stats.total}`
                          : `Keyframes ${stage4Stats.kfReadyCount}/${stage4Stats.total} · Videos ${stage4Stats.videoReadyCount}/${stage4Stats.total} · Voiceovers ${stage4Stats.audioReadyCount}/${stage4Stats.total}`}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => onJumpToTab('stage3d')}
                      >
                        <Box size={13} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '打开全屏 3D 机位台' : 'Open Full 3D Stage'}</span>
                      </button>
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => onJumpToTab('storyboard')}
                      >
                        <Layers size={13} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '打开分镜看台' : 'Open Storyboard Kanban'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="sc-progress-bar-track">
                    <div
                      className={`sc-progress-bar-fill${
                        stage4Stats.total > 0 && stage4Stats.completedBeats === stage4Stats.total
                          ? ' sc-progress-bar-fill--complete'
                          : ''
                      }`}
                      style={{
                        transform: `scaleX(${
                          stage4Stats.total > 0
                            ? Math.max(0.04, stage4Stats.completedBeats / stage4Stats.total)
                            : 0.04
                        })`,
                      }}
                    />
                  </div>
                </div>

                <div className="sc-beat-list">
                  {draftBp.beats.map((beat, bIdx) => {
                    const shot = resolveLinkedShot(beat, bIdx);
                    const kindBadge = formatBeatKindBadge(beat.beatType, isZh);

                    const activeVid =
                      shot?.videoCandidates.find((v) => v.id === shot.activeVideoId) ??
                      shot?.videoCandidates[0];
                    const activeKfA =
                      shot?.keyframeACandidates.find((c) => c.id === shot.activeKeyframeAId) ??
                      shot?.keyframeACandidates[0];

                    const hasKf = Boolean(activeKfA?.path);
                    const hasVid = Boolean(activeVid?.path);
                    const spokenLine = (shot?.dialogue ?? beat.dialogue).trim();
                    const hasVoice = !spokenLine || Boolean(shot?.audioTracks.dialogueTtsPath);

                    const kfQueued = Boolean(
                      shot &&
                        queue?.tasks.some(
                          (t) =>
                            t.shotId === shot.id &&
                            t.type === 'shot_keyframe_a' &&
                            (t.status === 'pending' || t.status === 'processing'),
                        ),
                    );
                    const isFocused = Boolean(shot && focusedShotId === shot.id);
                    const flowCopied = Boolean(
                      shot && (isFocused || flashKey === `flow_${shot.id}`),
                    );
                    const ttsDoneFlash = Boolean(shot && flashKey === `tts_${shot.id}`);
                    const isEditingInline = editingShootBeatId === beat.id;

                    return (
                      <div key={beat.id} className="sc-shoot-row">
                        {/* Preview Box */}
                        <div className="sc-shoot-preview">
                          {activeVid?.path ? (
                            <video
                              src={toMediaUrl(projectId, activeVid.path)}
                              muted
                              loop
                              playsInline
                              onMouseEnter={(e) => void e.currentTarget.play().catch(() => undefined)}
                              onMouseLeave={(e) => e.currentTarget.pause()}
                            />
                          ) : activeKfA?.path ? (
                            <img
                              src={toMediaUrl(projectId, activeKfA.path)}
                              alt={beat.narrativeText}
                            />
                          ) : shot?.blockoutAPath ? (
                            <img
                              src={toMediaUrl(projectId, shot.blockoutAPath)}
                              alt={beat.narrativeText}
                            />
                          ) : (
                            <div className="sc-media-empty" style={{ padding: 8 }}>
                              <span className="sc-beat-num">
                                #{String(bIdx + 1).padStart(2, '0')}
                              </span>
                              <span>
                                {formatPlainLensBadge(beat.shotSize, beat.focalLengthMm, isZh)}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Middle: 5-Node Live Pipeline + Plot Summary & Inline Edit */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
                          <div className="sc-pipeline-nodes">
                            <span className="sc-pipeline-node sc-pipeline-node--done">
                              <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                              <span>{isZh ? '剧情' : 'Plot'}</span>
                            </span>
                            <ArrowRight
                              size={11}
                              strokeWidth={1.75}
                              aria-hidden="true"
                              className="sc-pipeline-arrow"
                            />
                            <span
                              className={`sc-pipeline-node${
                                shot ? ' sc-pipeline-node--done' : ''
                              }`}
                            >
                              {shot ? (
                                <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                              ) : null}
                              <span>{isZh ? '3D机位' : '3D Rig'}</span>
                            </span>
                            <ArrowRight
                              size={11}
                              strokeWidth={1.75}
                              aria-hidden="true"
                              className="sc-pipeline-arrow"
                            />
                            <span
                              className={`sc-pipeline-node${
                                hasKf
                                  ? ' sc-pipeline-node--done'
                                  : kfQueued
                                    ? ' sc-pipeline-node--busy'
                                    : ''
                              }`}
                            >
                              {hasKf ? (
                                <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                              ) : kfQueued ? (
                                <RefreshCw
                                  size={11}
                                  strokeWidth={1.75}
                                  aria-hidden="true"
                                  className="sc-icon-spin"
                                />
                              ) : null}
                              <span>
                                {hasKf
                                  ? isZh
                                    ? '首帧图'
                                    : 'Keyframe'
                                  : kfQueued
                                    ? isZh
                                      ? '生图中'
                                      : 'Queued'
                                    : isZh
                                      ? '首帧图'
                                      : 'Keyframe'}
                              </span>
                            </span>
                            <ArrowRight
                              size={11}
                              strokeWidth={1.75}
                              aria-hidden="true"
                              className="sc-pipeline-arrow"
                            />
                            <span
                              className={`sc-pipeline-node${
                                hasVid
                                  ? ' sc-pipeline-node--done'
                                  : isFocused
                                    ? ' sc-pipeline-node--busy'
                                    : ''
                              }`}
                            >
                              {hasVid ? (
                                <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                              ) : isFocused ? (
                                <Crosshair size={11} strokeWidth={1.75} aria-hidden="true" />
                              ) : null}
                              <span>
                                {hasVid
                                  ? isZh
                                    ? '动态视频'
                                    : 'Video'
                                  : isFocused
                                    ? isZh
                                      ? '等自动入库'
                                      : 'Auto-Catch'
                                    : isZh
                                      ? '动态视频'
                                      : 'Video'}
                              </span>
                            </span>
                            <ArrowRight
                              size={11}
                              strokeWidth={1.75}
                              aria-hidden="true"
                              className="sc-pipeline-arrow"
                            />
                            <span
                              className={`sc-pipeline-node${
                                hasVoice ? ' sc-pipeline-node--done' : ''
                              }`}
                            >
                              {hasVoice ? (
                                <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                              ) : null}
                              <span>
                                {hasVoice
                                  ? spokenLine
                                    ? isZh
                                      ? '台词配音'
                                      : 'Voiceover'
                                    : isZh
                                      ? '纯画面拍'
                                      : 'Action Only'
                                  : isZh
                                    ? '台词配音'
                                    : 'Voiceover'}
                              </span>
                            </span>
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: 6,
                              fontSize: 13.5,
                            }}
                          >
                            <span className="sc-beat-num">
                              #{String(bIdx + 1).padStart(2, '0')}
                            </span>
                            <span className={`sc-beat-badge ${kindBadge.toneClass}`}>
                              <BeatKindIcon icon={kindBadge.icon} />
                              <span>{kindBadge.label}</span>
                            </span>
                            <span className="sc-badge">
                              {formatPlainLensBadge(
                                shot?.shotSize ?? beat.shotSize,
                                shot?.focalLengthMm ?? beat.focalLengthMm,
                                isZh,
                              )}
                            </span>
                            <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                              {beat.narrativeText}
                            </span>
                          </div>

                          {spokenLine ? (
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                flexWrap: 'wrap',
                                gap: 8,
                                fontSize: 12.5,
                                color: 'var(--text-secondary)',
                              }}
                            >
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                <Volume2 size={12} strokeWidth={1.75} aria-hidden="true" />
                                <span>
                                  {beat.speakerName ? `${beat.speakerName}：` : ''}「{spokenLine}」
                                </span>
                              </span>
                              {shot?.audioTracks.dialogueTtsPath ? (
                                <audio
                                  controls
                                  preload="none"
                                  src={toMediaUrl(projectId, shot.audioTracks.dialogueTtsPath)}
                                  style={{ height: 24, maxWidth: 190 }}
                                />
                              ) : null}
                            </div>
                          ) : null}

                          {isEditingInline ? (
                            <div className="sc-shoot-inline-editor">
                              <input
                                className="sc-input"
                                value={beat.narrativeText}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  updateDraft((prev) => ({
                                    ...prev,
                                    beats: prev.beats.map((it, idx) =>
                                      idx === bIdx
                                        ? { ...it, narrativeText: val, needsSync: true }
                                        : it,
                                    ),
                                  }));
                                }}
                                placeholder={isZh ? '微调本拍动作…' : 'Edit beat action...'}
                              />
                              <input
                                className="sc-input"
                                value={beat.dialogue}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  updateDraft((prev) => ({
                                    ...prev,
                                    beats: prev.beats.map((it, idx) =>
                                      idx === bIdx
                                        ? { ...it, dialogue: val, needsSync: true }
                                        : it,
                                    ),
                                  }));
                                }}
                                placeholder={isZh ? '微调本拍台词…' : 'Edit dialogue...'}
                              />
                              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                                <button
                                  type="button"
                                  className="sc-btn sc-btn--sm"
                                  onClick={() => setEditingShootBeatId(null)}
                                >
                                  <span>{isZh ? '收起' : 'Done'}</span>
                                </button>
                                <button
                                  type="button"
                                  className="sc-btn sc-btn--sm sc-btn--primary"
                                  disabled={syncingBeatId === beat.id}
                                  onClick={async () => {
                                    await handleSyncSingleBeat(beat);
                                    setEditingShootBeatId(null);
                                  }}
                                >
                                  <RefreshCw
                                    size={12}
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                    className={syncingBeatId === beat.id ? 'sc-icon-spin' : undefined}
                                  />
                                  <span>{isZh ? '同步至分镜与提词' : 'Sync to Shot'}</span>
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>

                        {/* Right: Single Next Best Action CTA + Secondary Quick Buttons */}
                        <div className="sc-shoot-row__cta">
                          {!shot ? (
                            <button
                              type="button"
                              className="sc-btn sc-btn--primary sc-btn--pill"
                              onClick={() => void handleAdvancePhase('beats_blocking')}
                            >
                              <Zap size={13} strokeWidth={1.75} aria-hidden="true" />
                              <span>{isZh ? '先生成本拍分镜' : 'Materialize Shot'}</span>
                            </button>
                          ) : !hasKf ? (
                            <button
                              type="button"
                              className={`sc-btn sc-btn--pill${
                                kfQueued || flashKey === `kf_${shot.id}`
                                  ? ' sc-btn--success'
                                  : ' sc-btn--primary'
                              }`}
                              onClick={() => void handleQueueShotKeyframe(shot)}
                            >
                              {kfQueued || flashKey === `kf_${shot.id}` ? (
                                <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                              ) : (
                                <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                              )}
                              <span>
                                {kfQueued || flashKey === `kf_${shot.id}`
                                  ? isZh
                                    ? '已派单生成首帧'
                                    : 'Keyframe Queued'
                                  : isZh
                                    ? '派单生成首帧'
                                    : 'Queue Start Keyframe'}
                              </span>
                            </button>
                          ) : !hasVid ? (
                            <button
                              type="button"
                              className={`sc-btn sc-btn--pill${
                                flowCopied ? ' sc-btn--success' : ' sc-btn--primary'
                              }`}
                              onClick={() => void handleCopyFlowPromptForShot(shot)}
                            >
                              {flowCopied ? (
                                <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                              ) : (
                                <Crosshair size={13} strokeWidth={1.75} aria-hidden="true" />
                              )}
                              <span>
                                {flowCopied
                                  ? isZh
                                    ? '已复制·等待自动入库'
                                    : 'Copied · Watching Downloads'
                                  : isZh
                                    ? '复制提示词去 Flow 拍片（下载自动入库）'
                                    : 'Copy Prompt for Flow (Auto-Ingest)'}
                              </span>
                            </button>
                          ) : !hasVoice ? (
                            <button
                              type="button"
                              className={`sc-btn sc-btn--pill${
                                ttsDoneFlash ? ' sc-btn--success' : ' sc-btn--primary'
                              }`}
                              disabled={ttsBusyShotId === shot.id}
                              onClick={() => void handleSynthesizeShotVoice(shot)}
                            >
                              {ttsBusyShotId === shot.id ? (
                                <RefreshCw
                                  size={13}
                                  strokeWidth={1.75}
                                  aria-hidden="true"
                                  className="sc-icon-spin"
                                />
                              ) : ttsDoneFlash ? (
                                <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                              ) : (
                                <Mic size={13} strokeWidth={1.75} aria-hidden="true" />
                              )}
                              <span>
                                {ttsBusyShotId === shot.id
                                  ? isZh
                                    ? '配音生成中…'
                                    : 'Generating Voice…'
                                  : ttsDoneFlash
                                    ? isZh
                                      ? '已配音'
                                      : 'Voice Ready'
                                    : isZh
                                      ? '一键生成台词配音'
                                      : 'Generate Voiceover'}
                              </span>
                            </button>
                          ) : (
                            <span
                              className="sc-badge sc-badge--ready"
                              style={{ padding: '6px 12px', fontSize: 12.5 }}
                            >
                              <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                              <span>{isZh ? '本拍已就绪' : 'Beat Ready'}</span>
                            </span>
                          )}

                          <div
                            style={{
                              display: 'flex',
                              gap: 6,
                              flexWrap: 'wrap',
                              justifyContent: 'flex-end',
                            }}
                          >
                            {shot ? (
                              <>
                                <button
                                  type="button"
                                  className="sc-btn sc-btn--sm"
                                  onClick={() => onOpenShotCabin(shot, 'stage3d')}
                                >
                                  <span>{isZh ? '进 3D 调本拍机位' : '3D Camera'}</span>
                                </button>
                                <button
                                  type="button"
                                  className="sc-btn sc-btn--sm"
                                  onClick={() => onOpenShotCabin(shot, 'candidates')}
                                >
                                  <span>{isZh ? '换版本/拆音轨' : 'Versions & Audio'}</span>
                                </button>
                                {hasKf ? (
                                  <button
                                    type="button"
                                    className="sc-btn sc-btn--ghost sc-btn--sm"
                                    onClick={() => void handleCopyFlowPromptForShot(shot)}
                                    title={isZh ? '复制 Veo 3.1 提示词' : 'Copy Flow Prompt'}
                                  >
                                    <span>{isZh ? '复制拍片词' : 'Copy Prompt'}</span>
                                  </button>
                                ) : null}
                              </>
                            ) : null}

                            <button
                              type="button"
                              className="sc-btn sc-btn--ghost sc-btn--sm"
                              onClick={() =>
                                setEditingShootBeatId((prev) =>
                                  prev === beat.id ? null : beat.id,
                                )
                              }
                            >
                              <span>{isZh ? '改台词' : 'Edit Beat'}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Bottom Hero Delivery Card */}
                <div className="sc-story-hero-delivery">
                  <div>
                    <strong className="sc-story-hero-delivery__title">
                      <Film size={16} strokeWidth={1.75} aria-hidden="true" />
                      <span>
                        {isZh
                          ? '成片串联与多平台无损交付'
                          : 'Final Assembly & Lossless NLE Delivery'}
                      </span>
                    </strong>
                    <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>
                      {isZh
                        ? '下方时间轴已实时挂载全部节拍，可空格键直接预演，或一键导出硬字幕样片、剪映 5.9 草稿与达芬奇工程。'
                        : 'Preview all beats on the timeline dock below, or export subtitled MP4, CapCut draft, or DaVinci Resolve FCPXML.'}
                    </div>
                  </div>

                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-story-hero-btn"
                    onClick={() => {
                      if (draftBp.phaseStatuses.shoot_deliver !== 'approved') {
                        void handleAdvancePhase('shoot_deliver');
                      }
                      onOpenExportModal();
                    }}
                  >
                    <Clapperboard size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>
                      {isZh
                        ? '全流程对齐完毕 · 一键导出成片（MP4 样片 / 剪映草稿 / 达芬奇 FCPXML）'
                        : 'All Aligned · Export Final Cut (MP4 / CapCut / DaVinci FCPXML)'}
                    </span>
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </>
      ) : null}

      {/* ====================================================================
          Gemini Web (`gemini.google.com`) Interactive Customization Modal
          ==================================================================== */}
      <ModalDialog
        open={geminiModalOpen}
        wide
        title={
          isZh
            ? '借助 Gemini 网页版深度定制制片方案并一键导入'
            : 'Customize via Gemini Web & Import into Story Studio'
        }
        onClose={() => setGeminiModalOpen(false)}
        closeLabel={isZh ? '关闭' : 'Close'}
        footer={
          <>
            <button
              type="button"
              className="sc-btn"
              onClick={() => setGeminiModalOpen(false)}
            >
              <span>{isZh ? '取消' : 'Cancel'}</span>
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={!geminiPasteText.trim() || geminiImporting}
              onClick={() => void handleImportFromGemini()}
            >
              {geminiImporting ? (
                <RefreshCw
                  size={13}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="sc-icon-spin"
                />
              ) : (
                <Zap size={13} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {geminiImporting
                  ? isZh
                    ? '正在解析导入…'
                    : 'Importing…'
                  : isZh
                    ? '解析并导入为当前剧集制片流程'
                    : 'Parse & Import into Story Studio'}
              </span>
            </button>
          </>
        }
      >
        <div className="sc-gemini-step">
          <strong style={{ fontSize: 14 }}>
            {isZh
              ? '第一步：确认你想拍的类型与胶片质感，复制大师提问词发给 Gemini'
              : 'Step A: Copy the Master Producer Prompt & Send in Gemini Web'}
          </strong>

          <label className="sc-field">
            <span className="sc-field__label">
              {isZh ? '故事核心或想拍的场景类型' : 'Story Premise / Concept'}
            </span>
            <input
              className="sc-input"
              value={premiseInput}
              onChange={(e) => setPremiseInput(e.target.value)}
              placeholder={
                isZh
                  ? '例如：豪门真假千金在深夜街角咖啡馆摊牌，打翻热咖啡露出手腕旧疤'
                  : 'Enter your story concept...'
              }
            />
          </label>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`sc-btn sc-btn--primary sc-btn--pill${
                flashKey === 'gemini_open' ? ' sc-btn--success' : ''
              }`}
              onClick={() => void handleCopyGeminiPromptAndOpen(true)}
            >
              {flashKey === 'gemini_open' ? (
                <Check size={13} strokeWidth={1.75} aria-hidden="true" />
              ) : null}
              <span>
                {flashKey === 'gemini_open'
                  ? isZh
                    ? '已复制提问词，请在打开的 Gemini 页面粘贴发送'
                    : 'Copied! Paste in Gemini Web'
                  : isZh
                    ? '复制大师级提问词并打开 Gemini 网页版'
                    : 'Copy Master Prompt & Open Gemini Web'}
              </span>
              <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>

            <button
              type="button"
              className={`sc-btn sc-btn--pill${
                flashKey === 'gemini_copy' ? ' sc-btn--success' : ''
              }`}
              onClick={() => void handleCopyGeminiPromptAndOpen(false)}
            >
              {flashKey === 'gemini_copy' ? (
                <Check size={13} strokeWidth={1.75} aria-hidden="true" />
              ) : null}
              <span>
                {flashKey === 'gemini_copy'
                  ? isZh
                    ? '已仅复制提问词'
                    : 'Prompt Copied'
                  : isZh
                    ? '仅复制提问词'
                    : 'Copy Prompt Only'}
              </span>
            </button>
          </div>
        </div>

        <div className="sc-gemini-step">
          <strong style={{ fontSize: 14 }}>
            {isZh
              ? '第二步：把 Gemini 的完整回复直接粘贴到下方（支持 Markdown 步骤教程或 JSON）'
              : 'Step B: Paste Gemini’s Full Response Below (Markdown SOP or JSON)'}
          </strong>
          <textarea
            className="sc-textarea"
            rows={7}
            value={geminiPasteText}
            onChange={(e) => setGeminiPasteText(e.target.value)}
            placeholder={
              isZh
                ? '直接粘贴 Gemini 输出的「第一阶段… Step 1…」全文或包含 ```json 的完整回复，系统会自动提取步骤指南、角色、3D场地与分镜！'
                : 'Paste Gemini’s full reply (Step 1..12 Markdown guide and/or ```json block) here...'
            }
          />
        </div>
      </ModalDialog>
    </div>
  );
};

export default StoryStudioView;
