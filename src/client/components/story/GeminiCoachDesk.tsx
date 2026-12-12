import {
  AlertCircle,
  ArrowRight,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  Clapperboard,
  CloudUpload,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  Layers,
  MessageSquare,
  Music,
  PenLine,
  Plug,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Wand2,
} from 'lucide-react';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import type {
  AspectRatio,
  CoachStepActionCard,
  CoachStepNode,
  GeminiBridgeStatus,
  GeminiCoachSession,
  GoogleDriveSyncStatus,
  SeriesBible,
  StageLayout,
  StoryBlueprint,
  Storyboard,
} from '../../../shared/types';
import { toMediaUrl } from '../../api';
import { useImageZoom } from '../ImageZoomLightbox';
import { useI18n } from '../../i18n';
import { runViewTransition } from '../../motion';
import type { WorkspaceTab } from '../HeaderBar';
import { setIngestFocusApi } from '../pipeline/pipelineApi';
import { CoachActionCardItem } from './CoachActionCardItem';
import { CoachBatchRunnerBar } from './CoachBatchRunnerBar';
import { AccessibleCopyButton } from './GeminiBridgeModal';
import {
  ConnectorStatusDock,
  DramaticSpineEditorStation,
  FlowMusicStudioStation,
} from './InteractiveStationWidgets';
import { SafeMarkdownView } from './SafeMarkdownView';
import {
  adoptCoachPageReplyApi,
  advanceCoachStepApi,
  askCoachInStepApi,
  dispatchFlowImageApi,
  dispatchFlowVideoApi,
  dispatchInstructionToAgentHost,
  executeCoachImageApi,
  fetchCoachSessionApi,
  getAgentHostName,
  hasAgentChatHost,
  importManualStepReplyApi,
  openFlowWithPromptApi,
  pullConnectorPageApi,
  resetCoachActionApi,
  selectCoachStepApi,
} from './storyApi';
import {
  collectAvailableStageBlockouts,
  formatCoachActionArchivePath,
  getDisplayFilmStockLabel,
  isDefaultFilmStockFallback,
  resolveShotForCoachAction,
} from './storyHelpers';

// ============================================================================
// Main GeminiCoachDesk Component
// ============================================================================

function formatDriveSyncTimestamp(iso: string | undefined, isZh: boolean): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const d = new Date(ts);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const timePart = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return isZh ? `上次同步 ${timePart}` : `Synced ${timePart}`;
}

export interface GeminiCoachDeskProps {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  fps: number;
  session: GeminiCoachSession;
  isBootstrapping?: boolean;
  onRetryInit?: (preferGeminiWeb: boolean) => Promise<void> | void;
  blueprint?: StoryBlueprint | null;
  streaming: { stepNumber: number; markdown: string; conversationUrl?: string } | null;
  bridgeStatus: GeminiBridgeStatus | null;
  bible: SeriesBible;
  storyboard: Storyboard | null;
  driveSyncStatus?: GoogleDriveSyncStatus | null;
  driveSyncBusy?: boolean;
  driveSyncedFlash?: boolean;
  onSyncToGoogleDrive?: () => Promise<void> | void;
  onOpenGoogleDriveFolder?: () => Promise<void> | void;
  onSessionChange: (next: GeminiCoachSession) => void;
  onBlueprintSaved?: (res: {
    blueprint: StoryBlueprint;
    bible?: SeriesBible;
    storyboard?: Storyboard;
    stageLayout?: StageLayout;
    coachSession?: GeminiCoachSession;
  }) => void;
  onFocusShotChange: (shotId: string | null) => void;
  onOpenBridgeModal: () => void;
  onOpenGeminiTab: (conversationUrl?: string) => Promise<void> | void;
  onOpenComposer: () => void;
  onSwitchToClassic: () => void;
  onJumpToTab: (tab: WorkspaceTab) => void;
  onOpenExportModal: () => void;
  onNotify: (msg: string) => void;
}

export const GeminiCoachDesk: React.FC<GeminiCoachDeskProps> = ({
  projectId,
  episodeId,
  aspectRatio,
  fps,
  session,
  isBootstrapping = false,
  onRetryInit,
  blueprint = null,
  streaming,
  bridgeStatus,
  bible,
  storyboard,
  driveSyncStatus = null,
  driveSyncBusy = false,
  driveSyncedFlash = false,
  onSyncToGoogleDrive,
  onOpenGoogleDriveFolder,
  onSessionChange,
  onBlueprintSaved,
  onFocusShotChange,
  onOpenBridgeModal,
  onOpenGeminiTab,
  onOpenComposer,
  onSwitchToClassic,
  onJumpToTab,
  onOpenExportModal,
  onNotify,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';
  const { openImageZoom } = useImageZoom();

  const [selectingStepNum, setSelectingStepNum] = useState<number | null>(null);
  const [askingBusy, setAskingBusy] = useState(false);
  const [advancingBusy, setAdvancingBusy] = useState(false);
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const [batchActiveActionId, setBatchActiveActionId] = useState<string | null>(null);
  const [askInput, setAskInput] = useState('');
  const [manualPaste, setManualPaste] = useState('');
  const [importingManual, setImportingManual] = useState(false);
  const [adoptingPageBusy, setAdoptingPageBusy] = useState(false);
  const [retryingInitMode, setRetryingInitMode] = useState<'gemini' | 'local' | null>(null);
  const [showStepList, setShowStepList] = useState(false);
  const [showMusicPanelOverride, setShowMusicPanelOverride] = useState(false);
  const stepListId = useId();
  const stepListToggle = useRef<HTMLButtonElement>(null);

  const isInitFailed = session.initStatus === 'failed';
  const isInitPlanning = !isInitFailed && (isBootstrapping || session.initStatus === 'planning');
  const isInitBlocked = isInitPlanning || isInitFailed;
  const activeConversationLink =
    streaming?.conversationUrl || session.conversationUrl || 'https://gemini.google.com/app';

  const steps = session.steps;
  const activeStep: CoachStepNode | null =
    steps.find((s) => s.stepNumber === session.activeStepNumber) ??
    steps.find((s) => s.status === 'active') ??
    steps[0] ??
    null;

  const latestActiveStep: CoachStepNode | null =
    steps.find((s) => s.status === 'active') ?? null;
  const isReviewingPastCompleted = Boolean(
    activeStep &&
      activeStep.status === 'completed' &&
      latestActiveStep &&
      activeStep.stepNumber < latestActiveStep.stepNumber,
  );
  const allStepsCompleted = steps.length > 0 && steps.every((s) => s.status === 'completed');

  const activeIdx = activeStep
    ? steps.findIndex((s) => s.stepNumber === activeStep.stepNumber)
    : -1;
  const hasNextStep = activeIdx >= 0 && activeIdx < steps.length - 1;
  const completedCount = steps.filter((s) => s.status === 'completed').length;

  const groupedSteps = useMemo(() => {
    const groups: Array<{ groupName: string; items: CoachStepNode[] }> = [];
    for (const step of steps) {
      const groupName =
        step.stageGroup?.trim() || (isZh ? '分步导演讲义' : 'Step-by-Step Guide');
      const existing = groups.find((g) => g.groupName === groupName);
      if (existing) {
        existing.items.push(step);
      } else {
        groups.push({ groupName, items: [step] });
      }
    }
    return groups;
  }, [steps, isZh]);

  const availableBlockouts = useMemo(
    () => collectAvailableStageBlockouts(storyboard),
    [storyboard],
  );

  const activeSpec = ASPECT_SPECS[session.aspectRatio ?? aspectRatio];
  const filmStockLabel = getDisplayFilmStockLabel(session.filmStockPrompt, isZh);

  const isBridgeLiveNow = Boolean(bridgeStatus?.connected && bridgeStatus.geminiLoggedIn);
  const isBridgeConnectedOnly = Boolean(bridgeStatus?.connected && !bridgeStatus.geminiLoggedIn);

  const isStreamingCurrentStep = Boolean(
    !isInitFailed &&
      ((activeStep && streaming && streaming.stepNumber === activeStep.stepNumber) || isInitPlanning),
  );

  const driveTargetDir = driveSyncStatus?.projectTargetDir || '';
  const colabPath = driveSyncStatus?.colabDrivePath ?? session.colabDrivePath ?? '';
  const showLocalDiskRow = Boolean(
    session.projectDiskPath && session.projectDiskPath !== driveTargetDir,
  );
  const lastSyncLabel = formatDriveSyncTimestamp(driveSyncStatus?.lastSyncedAt, isZh);
  const showDirPanel = Boolean(
    session.directorySpec.length > 0 ||
      session.projectDiskPath ||
      colabPath ||
      driveTargetDir ||
      onSyncToGoogleDrive ||
      onOpenGoogleDriveFolder,
  );

  // Filter follow-up turns so we don't duplicate the initial lecture markdown
  const followUpTurns = useMemo(() => {
    if (!activeStep) return [];
    const lessonTrimmed = activeStep.lessonMarkdown.trim();
    return activeStep.turns.filter((turn) => {
      if (turn.role === 'director') return true;
      if (turn.images && turn.images.length > 0) return true;
      if (isStreamingCurrentStep) return true;
      return turn.content.trim() !== lessonTrimmed;
    });
  }, [activeStep, isStreamingCurrentStep]);

  const handleSelectStep = async (step: CoachStepNode): Promise<void> => {
    if (isInitBlocked || selectingStepNum !== null) return;
    if (stepListToggle.current?.offsetParent) {
      stepListToggle.current.focus({ preventScroll: true });
      setShowStepList(false);
    }
    if (step.stepNumber === activeStep?.stepNumber) return;
    setSelectingStepNum(step.stepNumber);
    try {
      const updated = await selectCoachStepApi(projectId, {
        episodeId,
        stepNumber: step.stepNumber,
      });
      runViewTransition('section', () => {
        onSessionChange(updated);
      });
    } catch (err) {
      onNotify(
        isZh
          ? `切换步骤失败：${err instanceof Error ? err.message : String(err)}`
          : `Failed to switch step: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setSelectingStepNum(null);
    }
  };

  const handleAsk = async (e?: React.FormEvent): Promise<void> => {
    if (e) e.preventDefault();
    if (isInitBlocked || !activeStep || !askInput.trim() || askingBusy) return;
    const question = askInput.trim();
    setAskingBusy(true);
    setAskInput('');
    try {
      const updated = await askCoachInStepApi(projectId, {
        episodeId,
        stepNumber: activeStep.stepNumber,
        question,
        async: true,
      });
      onSessionChange(updated);
      onNotify(
        isZh
          ? '已派发至后台异步推演（不锁屏，您可继续编辑或自由切换工位）'
          : 'Dispatched asynchronously in background',
      );
    } catch (err) {
      setAskInput(question);
      onNotify(
        isZh
          ? `发送追问失败：${err instanceof Error ? err.message : String(err)}`
          : `Failed to ask coach: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setAskingBusy(false);
    }
  };

  const agentHostName = getAgentHostName();
  const hasHostAgent = hasAgentChatHost();

  const handleSendToAntigravity = (): void => {
    if (!activeStep || !hasHostAgent) return;
    const hostLabel = agentHostName ?? 'AI';
    const text = askInput.trim()
      ? `【StageCut 导演台 · Step ${activeStep.stepNumber}（${activeStep.title}）】项目：${projectId}（${episodeId}）。修改指令：${askInput.trim()}`
      : `请检查并完善 StageCut 项目《${projectId}》（${episodeId}）当前 Step ${activeStep.stepNumber}（${activeStep.title}）的设定与资产配置。`;
    const taskTitle = `StageCut · ${projectId} Step ${activeStep.stepNumber}`;
    void dispatchInstructionToAgentHost(text, { title: taskTitle }).then(async (result) => {
      if (result.ok) {
        if (askInput.trim()) setAskInput('');
        onNotify(
          result.via === 'background_conversation'
            ? isZh
              ? `✓ 已唤醒 ${hostLabel} 后台会话「${result.title || taskTitle}」执行（左侧项目栏可见进度，落盘后自动刷新）`
              : `✓ Started ${hostLabel} background task "${result.title || taskTitle}"!`
            : isZh
              ? `✓ 已直发至当前 ${hostLabel} 对话立即执行！`
              : `✓ Sent to ${hostLabel}!`,
        );
        return;
      }
      await navigator.clipboard?.writeText(text).catch(() => undefined);
      onNotify(
        isZh
          ? `暂未连上 ${hostLabel} 后台会话服务，已复制指令到剪贴板，请直接粘贴给 ${hostLabel} 执行`
          : '✓ Prompt copied!',
      );
    });
  };

  const handleAdvanceStep = async (): Promise<void> => {
    if (isInitBlocked || !activeStep || advancingBusy) return;
    if (isReviewingPastCompleted && latestActiveStep) {
      await handleSelectStep(latestActiveStep);
      return;
    }
    if (allStepsCompleted) {
      onOpenExportModal();
      return;
    }
    setAdvancingBusy(true);
    try {
      const note = askInput.trim() || undefined;
      // Zero-wait local unlock: never block step transition on Gemini Web DOM!
      const updated = await advanceCoachStepApi(projectId, {
        episodeId,
        currentStepNumber: activeStep.stepNumber,
        userNote: note,
        skipGemini: true,
      });
      if (note) setAskInput('');
      onSessionChange(updated);
      if (!hasNextStep) {
        onNotify(
          isZh
            ? '全片导演步骤已收官确认，正在打开导出面板！'
            : 'All director steps completed — opening export modal!',
        );
        onOpenExportModal();
      } else {
        onNotify(
          isZh
            ? `✓ 已拍板本步并秒进 Step ${updated.activeStepNumber}`
            : `✓ Unlocked Step ${updated.activeStepNumber}`,
        );
      }
    } catch (err) {
      onNotify(
        isZh
          ? `推进下一步失败：${err instanceof Error ? err.message : String(err)}`
          : `Failed to advance step: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setAdvancingBusy(false);
    }
  };

  const handleExecuteFlowImage = async (
    action: CoachStepActionCard,
    promptOverride: string,
    referencePaths: string[],
  ): Promise<void> => {
    if (!activeStep) return;
    const finalPrompt = (promptOverride.trim() || action.promptOrCode).trim();
    if (!bridgeStatus?.connected) {
      await navigator.clipboard?.writeText(finalPrompt).catch(() => undefined);
      window.open('https://flow.google.com/', '_blank', 'noopener,noreferrer');
      onNotify(
        isZh
          ? '已复制生图 Prompt 并打开 flow.google.com（加载浏览器扩展后可后台自动生 4 张图回传选片灯箱）'
          : 'Copied prompt & opened flow.google.com',
      );
      return;
    }

    setRunningActionId(action.id);
    try {
      const isShotRole =
        action.targetRole === 'shot_keyframe_a' ||
        action.targetRole === 'shot_keyframe_b' ||
        action.kind === 'flow_video';
      const matchedShot = isShotRole ? resolveShotForCoachAction(action, storyboard) : null;
      const res = await dispatchFlowImageApi(projectId, {
        episodeId,
        stepNumber: activeStep.stepNumber,
        actionId: action.id,
        targetRole: action.targetRole ?? 'shot_keyframe_a',
        targetEntityId: action.targetEntityId,
        shotId: matchedShot?.id,
        targetFileNameHint: action.targetFileName,
        title: action.title,
        prompt: finalPrompt,
        referencePaths,
        candidateCount: 4,
        async: true,
      });
      onNotify(
        res.message ||
          (isZh
            ? '已送往后台 flow.google.com 生成候选大图，出图后自动出现在下方选片灯箱！'
            : 'Dispatched to flow.google.com!'),
      );
    } catch (err) {
      onNotify(
        isZh
          ? `Flow 生图派发失败：${err instanceof Error ? err.message : String(err)}`
          : `Flow image dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setRunningActionId(null);
    }
  };

  const handleResetAction = async (action: CoachStepActionCard): Promise<void> => {
    setRunningActionId(null);
    const updated = await resetCoachActionApi(projectId, {
      episodeId,
      actionId: action.id,
    }).catch(() => null);
    if (updated) {
      onSessionChange(updated);
    }
    onNotify(isZh ? '已重置卡片状态，可随时重新发起生成' : 'Card state reset');
  };

  const handleExecuteAntigravityImage = (
    action: CoachStepActionCard,
    promptOverride: string,
    referencePaths: string[],
  ): void => {
    if (!hasHostAgent) return;
    const hostLabel = agentHostName ?? 'AI';
    const finalPrompt = (promptOverride.trim() || action.promptOrCode).trim();
    const outRel = formatCoachActionArchivePath(action) || action.targetFileName || 'output.png';
    const refNote =
      referencePaths.length > 0 ? `\n参考图路径：${referencePaths.join(', ')}` : '';
    const imageToolHint =
      agentHostName === 'Cindy'
        ? '请使用 Cindy 媒体生图能力（media）或本机已连接的四端工具'
        : '请使用内置 image-generator';
    const agyText = `${imageToolHint}为项目《${projectId}》（${episodeId}）生成「${action.title}」，保存至 \`projects/${projectId}/${outRel}\` 并同步回填 bible.json / storyboard.json / gemini_coach.json。${refNote}\nPrompt:\n${finalPrompt}`;
    const taskTitle = `StageCut · 生图 ${action.title}`.slice(0, 64);
    void dispatchInstructionToAgentHost(agyText, { title: taskTitle }).then(async (result) => {
      if (result.ok) {
        onNotify(
          result.via === 'background_conversation'
            ? isZh
              ? `✓ 已唤醒 ${hostLabel} 后台会话生图「${action.title}」（左侧项目栏可见进度，出图后自动回填灯箱）`
              : `✓ Started ${hostLabel} background image task!`
            : isZh
              ? `✓ 已直发至当前 ${hostLabel} 对话生图`
              : `✓ Sent to ${hostLabel} image tool!`,
        );
        return;
      }
      await navigator.clipboard?.writeText(agyText).catch(() => undefined);
      onNotify(
        isZh ? `暂未连上 ${hostLabel} 后台会话服务，已复制生图指令到剪贴板，发给 ${hostLabel} 即可出图落盘` : '✓ Copied!',
      );
    });
  };

  const handlePullFlowImage = async (action: CoachStepActionCard): Promise<void> => {
    if (!activeStep) return;
    if (!bridgeStatus?.connected) {
      onOpenBridgeModal();
      return;
    }
    setRunningActionId(action.id);
    try {
      const isShotRole =
        action.targetRole === 'shot_keyframe_a' ||
        action.targetRole === 'shot_keyframe_b' ||
        action.kind === 'flow_video';
      const matchedShot = isShotRole ? resolveShotForCoachAction(action, storyboard) : null;
      const res = await pullConnectorPageApi(projectId, {
        episodeId,
        connector: 'flow',
        targetRole: action.targetRole ?? 'shot_keyframe_a',
        targetEntityId: action.targetEntityId,
        shotId: matchedShot?.id,
        stepNumber: activeStep.stepNumber,
        actionId: action.id,
      });
      const refreshed = await fetchCoachSessionApi(projectId, episodeId).catch(() => null);
      if (refreshed) onSessionChange(refreshed);
      onNotify(res.message);
    } catch (err) {
      onNotify(
        isZh
          ? `吸取 Flow 图片失败：${err instanceof Error ? err.message : String(err)}`
          : `Failed to pull from Flow: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setRunningActionId(null);
    }
  };

  const handleExecuteImage = async (
    action: CoachStepActionCard,
    promptOverride: string,
    referencePaths: string[],
  ): Promise<void> => {
    if (!activeStep) return;
    if (!bridgeStatus?.connected) {
      onNotify(
        isZh
          ? '请先在弹窗完成 10 秒扩展联机，或展开提示词复制给网页 Gemini'
          : 'Connect the browser extension first, or copy the prompt manually.',
      );
      onOpenBridgeModal();
      return;
    }
    if (!bridgeStatus.geminiLoggedIn) {
      onNotify(
        isZh
          ? '请在打开的 Gemini 网页登录 Google 账号后，再次点击出图'
          : 'Please sign in to Gemini Web first, then click generate again.',
      );
      await onOpenGeminiTab(session.conversationUrl);
      return;
    }

    setRunningActionId(action.id);
    try {
      const res = await executeCoachImageApi(projectId, {
        episodeId,
        stepNumber: activeStep.stepNumber,
        actionId: action.id,
        promptOverride: promptOverride.trim() || undefined,
        referencePaths,
      });
      onSessionChange(res.session);
      onNotify(
        isZh
          ? `已生成并归档至 ${res.savedRelativePath}（同步写入设定集/分镜台）`
          : `Generated & archived to ${res.savedRelativePath}`,
      );
    } catch (err) {
      onNotify(
        isZh
          ? `Gemini 出图失败：${err instanceof Error ? err.message : String(err)}`
          : `Image generation failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setRunningActionId(null);
    }
  };

  const handleExecuteFlow = async (action: CoachStepActionCard): Promise<void> => {
    const matchedShot = resolveShotForCoachAction(action, storyboard);
    if (navigator.clipboard?.writeText && action.promptOrCode) {
      await navigator.clipboard.writeText(action.promptOrCode).catch(() => undefined);
    }

    if (matchedShot) {
      try {
        const focusRes = await setIngestFocusApi({
          projectId,
          episodeId,
          shotId: matchedShot.id,
        });
        onFocusShotChange(focusRes.focus?.shotId ?? matchedShot.id);
      } catch {
        // Ignore ingest focus warning if Downloads folder is unavailable
      }
    }

    try {
      if (bridgeStatus?.connected && matchedShot) {
        const res = await dispatchFlowVideoApi(projectId, {
          episodeId,
          shotId: matchedShot.id,
          prompt: action.promptOrCode,
          async: true,
        });
        onNotify(res.message);
        return;
      }
      const flowRes = await openFlowWithPromptApi({
        projectId,
        episodeId,
        shotId: matchedShot?.id,
        prompt: action.promptOrCode,
      });
      if (!flowRes.openedViaBridge) {
        window.open('https://flow.google.com/', '_blank', 'noopener,noreferrer');
      }
      onNotify(
        flowRes.message ||
          (matchedShot
            ? isZh
              ? `已复制 Veo 3.1 提示词并锁定镜头 ${matchedShot.id} 自动入库`
              : `Prompt copied & auto-ingest armed for ${matchedShot.id}`
            : isZh
              ? '已打开 https://flow.google.com/ 并复制运镜提示词'
              : 'Opened flow.google.com & copied prompt'),
      );
    } catch (err) {
      onNotify(
        isZh
          ? `拉起 Google Flow 失败：${err instanceof Error ? err.message : String(err)}`
          : `Failed to open Flow: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handleImportManualReply = async (): Promise<void> => {
    if (isInitBlocked || !activeStep || !manualPaste.trim() || importingManual) return;
    setImportingManual(true);
    try {
      const updated = await importManualStepReplyApi(projectId, {
        episodeId,
        stepNumber: activeStep.stepNumber,
        rawMarkdown: manualPaste.trim(),
      });
      onSessionChange(updated);
      setManualPaste('');
      onNotify(
        isZh
          ? `已将手动粘贴的回复同步至 Step ${activeStep.stepNumber}`
          : `Imported reply into Step ${activeStep.stepNumber}`,
      );
    } catch (err) {
      onNotify(
        isZh
          ? `导入回复失败：${err instanceof Error ? err.message : String(err)}`
          : `Import failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setImportingManual(false);
    }
  };

  const handleAdoptPageReply = async (manualMarkdown?: string): Promise<void> => {
    if (adoptingPageBusy) return;
    const trimmedManual = manualMarkdown?.trim();
    if (!trimmedManual && !bridgeStatus?.connected) {
      onOpenBridgeModal();
      return;
    }
    setAdoptingPageBusy(true);
    try {
      const adopted = await adoptCoachPageReplyApi(projectId, {
        episodeId,
        conversationUrl: streaming?.conversationUrl || session.conversationUrl,
        rawMarkdown: trimmedManual || undefined,
      });
      if (trimmedManual) setManualPaste('');
      onSessionChange(adopted);
      onNotify(
        isZh
          ? `✓ 已吸取网页 Gemini 方案并铺开 ${adopted.steps.length} 步制作流程！`
          : `✓ Adopted Gemini Web plan (${adopted.steps.length} steps ready)!`,
      );
    } catch (err) {
      onNotify(
        isZh
          ? `吸取方案失败：${err instanceof Error ? err.message : String(err)}`
          : `Failed to adopt plan: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setAdoptingPageBusy(false);
    }
  };

  const handleRetryInitAction = async (preferGeminiWeb: boolean): Promise<void> => {
    if (!onRetryInit || retryingInitMode !== null) return;
    setRetryingInitMode(preferGeminiWeb ? 'gemini' : 'local');
    try {
      await onRetryInit(preferGeminiWeb);
    } finally {
      setRetryingInitMode(null);
    }
  };

  if (!activeStep) {
    return null;
  }

  return (
    <section
      className="sc-coach-shell"
      aria-label={isZh ? '总导演逐步讲义工作台' : 'Director Step-by-Step Coach Desk'}
    >
      {/* Top Compact Slate Strip */}
      <header className="sc-coach-slate">
        <div className="sc-coach-slate__left">
          <span className="sc-badge sc-badge--optical sc-tabular">
            <Clapperboard size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {session.aspectRatio} · {activeSpec.width}×{activeSpec.height} ·{' '}
              {session.fps || fps}fps
            </span>
          </span>

          {!isDefaultFilmStockFallback(session.filmStockPrompt) ? (
            <span className="sc-badge">{filmStockLabel}</span>
          ) : null}

          <span
            className={`sc-badge${isBridgeLiveNow ? ' sc-badge--ready' : ' sc-badge--tier1'}`}
          >
            {isBridgeLiveNow
              ? isZh
                ? '网页 Gemini 实时带练'
                : 'Gemini Web Live Coach'
              : session.sourceMode === 'gemini_web'
                ? isBridgeConnectedOnly
                  ? isZh
                    ? 'Gemini 方案 · 网页未登录'
                    : 'Gemini Plan · Sign-in Needed'
                  : isZh
                    ? 'Gemini 方案 · 当前离线'
                    : 'Gemini Plan · Offline'
                : session.sourceMode === 'local_ollama'
                  ? isZh
                    ? '本地 Ollama 推演'
                    : 'Local Ollama Engine'
                  : isZh
                    ? '本地推演引擎'
                    : 'Local Studio Guide'}
          </span>

          {session.conversationUrl ? (
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              onClick={() => void onOpenGeminiTab(session.conversationUrl)}
            >
              <ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '打开 Gemini 原对话' : 'Open Gemini Chat'}</span>
            </button>
          ) : !bridgeStatus?.connected ? (
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              onClick={onOpenBridgeModal}
            >
              <Plug size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '连接网页 Gemini' : 'Connect Gemini'}</span>
            </button>
          ) : null}
        </div>

        <div className="sc-coach-slate__right">
          {onSyncToGoogleDrive || onOpenGoogleDriveFolder ? (
            <div
              className="sc-coach-slate-drive"
              role="group"
              aria-label={isZh ? 'Google Drive 同步操作' : 'Google Drive Sync Actions'}
            >
              {onSyncToGoogleDrive ? (
                <button
                  type="button"
                  className={`sc-btn sc-btn--sm${driveSyncedFlash ? ' sc-btn--success' : ''}`}
                  disabled={driveSyncBusy}
                  title={
                    driveTargetDir
                      ? isZh
                        ? `同步全片至 ${driveTargetDir}`
                        : `Sync to ${driveTargetDir}`
                      : undefined
                  }
                  onClick={() => void onSyncToGoogleDrive()}
                >
                  {driveSyncBusy ? (
                    <RefreshCw
                      size={12}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="sc-icon-spin"
                    />
                  ) : driveSyncedFlash ? (
                    <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <CloudUpload size={12} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>
                    {driveSyncBusy
                      ? isZh
                        ? '同步中…'
                        : 'Syncing…'
                      : driveSyncedFlash
                        ? isZh
                          ? '已同步 G 盘'
                          : 'Synced'
                        : isZh
                          ? '一键同步到 G 盘'
                          : 'Sync to Drive'}
                  </span>
                </button>
              ) : null}

              {onOpenGoogleDriveFolder ? (
                <button
                  type="button"
                  className="sc-btn sc-btn--ghost sc-btn--sm"
                  title={
                    driveTargetDir
                      ? isZh
                        ? `打开目录：${driveTargetDir}`
                        : `Open folder: ${driveTargetDir}`
                      : isZh
                        ? '打开 G 盘目录'
                        : 'Open Drive Folder'
                  }
                  onClick={() => void onOpenGoogleDriveFolder()}
                >
                  <FolderOpen size={12} strokeWidth={1.75} aria-hidden="true" />
                  <span>{isZh ? '打开 G 盘目录' : 'Open Drive'}</span>
                </button>
              ) : null}
            </div>
          ) : null}

          <button
            type="button"
            className="sc-btn sc-btn--ghost sc-btn--sm"
            onClick={onOpenComposer}
          >
            <PenLine size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '编辑故事' : 'Edit story'}</span>
          </button>

          <button
            type="button"
            className={`sc-btn sc-btn--ghost sc-btn--sm${showMusicPanelOverride ? ' sc-btn--success' : ''}`}
            onClick={() => setShowMusicPanelOverride((v) => !v)}
          >
            <Music size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? 'Flow Music 配乐台' : 'Flow Music'}</span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--ghost sc-btn--sm"
            onClick={onSwitchToClassic}
          >
            <SlidersHorizontal size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '经典四阶段' : 'Classic four-stage view'}</span>
          </button>
        </div>
      </header>

      {/* Four-Connector Live Status & One-Click Pull Dock */}
      <ConnectorStatusDock
        projectId={projectId}
        episodeId={episodeId}
        stepNumber={activeStep.stepNumber}
        bridgeStatus={bridgeStatus}
        isZh={isZh}
        onOpenBridgeModal={onOpenBridgeModal}
        onPullCompleted={async () => {
          const next = await fetchCoachSessionApi(projectId, episodeId).catch(() => null);
          if (next) onSessionChange(next);
        }}
        onNotify={onNotify}
      />

      {/* Main Two-Column Ledger + Streaming Desk */}
      <div className="sc-coach-body">
        {/* Left Sidebar: Step 01 .. Step N Unlock Ledger */}
        <aside className="sc-coach-rail" aria-label={isZh ? '制作步骤' : 'Production steps'}>
          <div className="sc-coach-rail__head">
            <span className="sc-coach-rail__heading">
              {isZh ? '制作步骤' : 'Production steps'}
            </span>
            <span className="sc-badge sc-tabular">
              {isInitFailed
                ? isZh
                  ? '待恢复'
                  : 'Paused'
                : isInitPlanning
                  ? isZh
                    ? '规划中'
                    : 'Planning'
                  : `${completedCount}/${steps.length}`}
            </span>
          </div>

          <button
            type="button" className="sc-coach-rail__toggle" ref={stepListToggle}
            aria-expanded={showStepList} aria-controls={stepListId}
            onClick={() => setShowStepList((expanded) => !expanded)}
          >
            <span>{isZh ? '制作步骤' : 'Production steps'}</span>
            <span className="sc-tabular">
              {isInitFailed
                ? isZh
                  ? '规划待恢复'
                  : 'Needs recovery'
                : isInitPlanning
                  ? isZh
                    ? '正在规划全片步骤…'
                    : 'Planning steps…'
                  : `${isZh ? '已完成' : 'Completed'} ${completedCount} / ${steps.length}`}
            </span>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          <div id={stepListId} className="sc-coach-rail__body" data-expanded={showStepList}>
          <div className="sc-coach-rail__inner">
          <div className="sc-coach-rail__groups">
            {groupedSteps.map((grp) => (
              <div key={grp.groupName} className="sc-coach-group">
                <div className="sc-coach-group__label">{grp.groupName}</div>
                <div className="sc-coach-group__list">
                  {grp.items.map((step) => {
                    const isCurrentView = step.stepNumber === activeStep.stepNumber;
                    const isCompleted = step.status === 'completed';
                    const isStepStreaming = Boolean(
                      streaming && streaming.stepNumber === step.stepNumber,
                    );
                    const stepCode = String(step.stepNumber).padStart(2, '0');

                    return (
                      <button
                        key={step.stepNumber}
                        type="button"
                        disabled={isInitBlocked}
                        aria-current={isCurrentView ? 'step' : undefined}
                        className={`sc-coach-step-item${
                          isCurrentView ? ' sc-coach-step-item--viewing' : ''
                        }${isCompleted ? ' sc-coach-step-item--completed' : ''}${
                          step.status === 'active' ? ' sc-coach-step-item--active' : ''
                        }`}
                        onClick={() => void handleSelectStep(step)}
                      >
                        <span className="sc-coach-step-item__marker" aria-hidden="true">
                          {isCompleted ? (
                            <CheckCircle2 size={14} strokeWidth={1.75} />
                          ) : isStepStreaming ? (
                            <RefreshCw size={13} strokeWidth={1.75} className="sc-icon-spin" />
                          ) : (
                            <span className="sc-coach-step-item__dot" />
                          )}
                        </span>

                        <span className="sc-coach-step-item__content">
                          <span className="sc-coach-step-item__num sc-tabular">
                            {isZh ? `第 ${stepCode} 步` : `Step ${stepCode}`}
                          </span>
                          <span className="sc-coach-step-item__title">{step.title}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          {/* Collapsible 7 Chinese Studio Folders & One-Click Drive Sync */}
          {showDirPanel ? (
            <details className="sc-disclosure sc-coach-dir-disclosure">
              <summary>
                <FolderOpen size={13} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  {isZh
                    ? '项目目录与云盘同步'
                    : 'Project folders and Drive sync'}
                </span>
              </summary>

              {onSyncToGoogleDrive || onOpenGoogleDriveFolder ? (
                <div className="sc-coach-drive-actions">
                  <div className="sc-coach-drive-actions__status">
                    <span>
                      {driveSyncedFlash
                        ? isZh
                          ? '已同步最新全片档案至 Google 云端硬盘'
                          : 'Synced latest project files to Google Drive'
                        : lastSyncLabel
                          ? lastSyncLabel
                          : isZh
                            ? '当前在本地极速运行，可随时镜像备份至 G 盘'
                            : 'Running fast locally — sync anytime to Google Drive'}
                    </span>
                    {driveSyncStatus && !driveSyncStatus.available ? (
                      <span className="sc-coach-drive-actions__warn">
                        {isZh ? '（未检测到 G: 盘挂载，请在设置检查同步目录）' : '(Drive root not mounted)'}
                      </span>
                    ) : null}
                  </div>

                  <div className="sc-coach-drive-actions__btns">
                    {onSyncToGoogleDrive ? (
                      <button
                        type="button"
                        className={`sc-btn sc-coach-drive-btn${
                          driveSyncedFlash ? ' sc-btn--success' : ' sc-btn--primary'
                        }`}
                        disabled={driveSyncBusy}
                        onClick={() => void onSyncToGoogleDrive()}
                      >
                        {driveSyncBusy ? (
                          <RefreshCw
                            size={13}
                            strokeWidth={1.75}
                            aria-hidden="true"
                            className="sc-icon-spin"
                          />
                        ) : driveSyncedFlash ? (
                          <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <CloudUpload size={13} strokeWidth={1.75} aria-hidden="true" />
                        )}
                        <span>
                          {driveSyncBusy
                            ? isZh
                              ? '正在同步至 G 盘…'
                              : 'Syncing…'
                            : driveSyncedFlash
                              ? isZh
                                ? '已同步 G 盘'
                                : 'Synced to Drive'
                              : isZh
                                ? '一键同步到 G 盘'
                                : 'Sync to Google Drive'}
                        </span>
                      </button>
                    ) : null}

                    {onOpenGoogleDriveFolder ? (
                      <button
                        type="button"
                        className="sc-btn sc-coach-drive-btn"
                        onClick={() => void onOpenGoogleDriveFolder()}
                      >
                        <FolderOpen size={13} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '打开 G 盘目录' : 'Open Drive Folder'}</span>
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {driveTargetDir || colabPath || showLocalDiskRow ? (
                <div className="sc-coach-path-box">
                  {driveTargetDir ? (
                    <div className="sc-coach-path-row">
                      <div className="sc-coach-path-row__head">
                        <span className="sc-coach-path-row__label">
                          {isZh ? '目标 G 盘目录' : 'Target Drive Folder'}
                        </span>
                        <AccessibleCopyButton
                          text={driveTargetDir}
                          label={isZh ? '复制路径' : 'Copy Path'}
                          copiedLabel={isZh ? '已复制' : 'Copied'}
                          ariaLabel={isZh ? '复制目标 G 盘目录路径' : 'Copy target Google Drive path'}
                          statusPosition="left"
                          onCopied={() =>
                            onNotify(isZh ? '已复制目标 G 盘目录路径' : 'Target Drive path copied')
                          }
                        />
                      </div>
                      <code className="sc-coach-path-row__code">{driveTargetDir}</code>
                    </div>
                  ) : null}

                  {colabPath ? (
                    <div className="sc-coach-path-row">
                      <div className="sc-coach-path-row__head">
                        <span className="sc-coach-path-row__label">
                          {isZh ? 'Colab 云端直读路径' : 'Colab Drive Path'}
                        </span>
                        <AccessibleCopyButton
                          text={colabPath}
                          label={isZh ? '复制路径' : 'Copy Path'}
                          copiedLabel={isZh ? '已复制' : 'Copied'}
                          ariaLabel={isZh ? '复制 Colab 云端直读路径' : 'Copy Colab Drive path'}
                          statusPosition="left"
                          onCopied={() =>
                            onNotify(isZh ? '已复制 Colab 路径' : 'Colab Drive path copied')
                          }
                        />
                      </div>
                      <code className="sc-coach-path-row__code">{colabPath}</code>
                    </div>
                  ) : null}

                  {showLocalDiskRow && session.projectDiskPath ? (
                    <div className="sc-coach-path-row">
                      <div className="sc-coach-path-row__head">
                        <span className="sc-coach-path-row__label">
                          {isZh ? '本地极速工作区路径' : 'Local Workspace Path'}
                        </span>
                        <AccessibleCopyButton
                          text={session.projectDiskPath}
                          label={isZh ? '复制路径' : 'Copy Path'}
                          copiedLabel={isZh ? '已复制' : 'Copied'}
                          ariaLabel={isZh ? '复制本地工作区路径' : 'Copy local workspace path'}
                          statusPosition="left"
                          onCopied={() =>
                            onNotify(isZh ? '已复制本地工作区路径' : 'Local workspace path copied')
                          }
                        />
                      </div>
                      <code className="sc-coach-path-row__code">{session.projectDiskPath}</code>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {session.directorySpec.length > 0 ? (
                <ul className="sc-coach-dir-list">
                  {session.directorySpec.map((row) => (
                    <li key={row.folderOrKey} className="sc-coach-dir-list__item">
                      <code className="sc-sop-code">
                        {row.folderOrKey.split('/').pop() ?? row.folderOrKey}
                      </code>
                      <span className="sc-coach-dir-list__purpose">{row.purpose}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </details>
          ) : null}
          </div>
          </div>
        </aside>

        {/* Center Main Stage: Streaming Lesson + Action Cards + Co-Pilot Bar */}
        <div className="sc-coach-stage">
          <div className="sc-coach-stage__paper">
            {/* Step Header */}
            <div className="sc-coach-stage__head">
              <div className="sc-coach-stage__badges">
                {activeStep.stageGroup ? (
                  <span className="sc-badge">{activeStep.stageGroup}</span>
                ) : null}
                <span className="sc-badge sc-badge--tier1 sc-tabular">
                  {isInitFailed
                    ? isZh
                      ? '方案待恢复'
                      : 'Needs Recovery'
                    : isInitPlanning
                      ? isZh
                        ? '初始化方案'
                        : 'Initializing Plan'
                      : `Step ${String(activeStep.stepNumber).padStart(2, '0')} / ${String(steps.length).padStart(2, '0')}`}
                </span>
                {activeStep.status === 'completed' ? (
                  <span className="sc-badge sc-badge--ready">
                    <CheckCircle2 size={11} strokeWidth={1.75} aria-hidden="true" />
                    <span>{isZh ? '已验收' : 'Completed'}</span>
                  </span>
                ) : isStreamingCurrentStep ? (
                  <span className="sc-badge sc-badge--optical">
                    <RefreshCw
                      size={11}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="sc-icon-spin"
                    />
                    <span>{isZh ? 'Gemini 正在实时推演…' : 'Gemini Streaming…'}</span>
                  </span>
                ) : null}
              </div>

              <h2 className="sc-coach-stage__title">{activeStep.title}</h2>
              {activeStep.summary ? (
                <p className="sc-coach-stage__summary">{activeStep.summary}</p>
              ) : null}
            </div>

            {/* Global Overview Banner on Step 1 when distinct from Step 1 body */}
            {activeStep.stepNumber === 1 &&
            session.overviewMarkdown.trim() &&
            session.overviewMarkdown.trim() !== activeStep.lessonMarkdown.trim() ? (
              <details
                className="sc-disclosure sc-coach-overview-disclosure"
                open={session.sourceMode === 'gemini_web'}
              >
                <summary>
                  {isZh ? '全片制片总览与规格锁死说明' : 'Series Overview & Spec Lock'}
                </summary>
                <div className="sc-coach-overview-disclosure__body">
                  <SafeMarkdownView markdown={session.overviewMarkdown} isZh={isZh} />
                </div>
              </details>
            ) : null}

            {/* Streaming Banner, Failed Recovery Card, or Static Lesson Body */}
            <div className="sc-coach-lesson">
              {isInitFailed ? (
                <div className="sc-coach-init-recovery" role="alert">
                  <div className="sc-coach-init-recovery__head">
                    <AlertCircle size={16} strokeWidth={1.75} aria-hidden="true" />
                    <strong>
                      {isZh
                        ? '网页 Gemini 首轮规划中断，项目与原始创意已完整保留'
                        : 'Gemini Web planning paused — your project and premise are safely preserved'}
                    </strong>
                  </div>
                  <p className="sc-coach-init-recovery__msg">
                    {session.initError ||
                      (isZh
                        ? '网页 Gemini 暂未自动回传结果。如果浏览器中的 Gemini 页面已经生成完毕，直接点下方「从 Gemini 页面吸取方案」即可 1 秒接管，无需重来。'
                        : 'Gemini Web did not return automatically. If the Gemini tab already finished generating, click Adopt from Gemini Tab below.')}
                  </p>
                </div>
              ) : isStreamingCurrentStep ? (
                <>
                  <div className="sc-coach-stream-banner" role="status" aria-live="polite">
                    <span className="sc-coach-stream-banner__dot" aria-hidden="true" />
                    <span>
                      {isZh
                        ? '正在接收网页 Gemini 实时总导演讲义流…'
                        : 'Receiving live stream from Gemini Web Co-Director…'}
                    </span>
                  </div>
                  <SafeMarkdownView
                    markdown={
                      streaming?.markdown.trim()
                        ? streaming.markdown
                        : isZh
                          ? '正在唤醒网页 Gemini 新对话并撰写精简首步方案（已轻量化，通常 20~45 秒完成），请稍候…'
                          : 'Waking a fresh Gemini Web chat and composing your lean Step 1 plan…'
                    }
                    isZh={isZh}
                  />
                </>
              ) : (
                <SafeMarkdownView markdown={activeStep.lessonMarkdown} isZh={isZh} />
              )}
            </div>

            {/* Follow-up Conversation Timeline */}
            {followUpTurns.length > 0 ? (
              <div className="sc-coach-turns">
                <div className="sc-coach-section-label">
                  <MessageSquare size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{isZh ? '本步追问与实操记录' : 'Step Dialogue & Outputs'}</span>
                </div>
                <div className="sc-coach-turns__list">
                  {followUpTurns.map((turn) => (
                    <div
                      key={turn.id}
                      className={`sc-coach-turn sc-coach-turn--${turn.role}`}
                    >
                      <div className="sc-coach-turn__meta">
                        <span className="sc-coach-turn__role">
                          {turn.role === 'director'
                            ? isZh
                              ? '导演追问'
                              : 'Director'
                            : isZh
                              ? 'Gemini 总导演回复'
                              : 'Gemini Coach'}
                        </span>
                      </div>
                      <div className="sc-coach-turn__body">
                        <SafeMarkdownView markdown={turn.content} isZh={isZh} />
                        {turn.images && turn.images.length > 0
                          ? (() => {
                              const turnGallery = turn.images.map((rel) => ({
                                url: toMediaUrl(projectId, rel),
                                title: rel.split('/').pop() ?? rel,
                                subtitle: `Step ${activeStep.stepNumber}`,
                                downloadName: rel.split('/').pop(),
                              }));
                              return (
                                <div className="sc-coach-turn__thumbs">
                                  {turn.images.map((imgRel, imgIdx) => (
                                    <button
                                      key={imgRel}
                                      type="button"
                                      className="sc-coach-turn__thumb-link"
                                      title={isZh ? '点击全屏放大查看原图' : 'Click to zoom'}
                                      onClick={() =>
                                        openImageZoom({ items: turnGallery, initialIndex: imgIdx })
                                      }
                                    >
                                      <img
                                        src={toMediaUrl(projectId, imgRel)}
                                        alt={imgRel}
                                        loading="lazy"
                                      />
                                      <code>{imgRel.split('/').pop() ?? imgRel}</code>
                                    </button>
                                  ))}
                                </div>
                              );
                            })()
                          : null}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Step Acceptance Criteria */}
            {activeStep.acceptanceCriteria.length > 0 ? (
              <div className="sc-coach-criteria">
                <div className="sc-coach-section-label">
                  <CheckCircle2 size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{isZh ? '本步验收标准' : 'Step Acceptance Criteria'}</span>
                </div>
                <ul className="sc-coach-criteria__list">
                  {activeStep.acceptanceCriteria.map((criterion, cIdx) => (
                    <li key={cIdx} className="sc-coach-criteria__item">
                      <CheckCircle2
                        size={14}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="sc-coach-criteria__icon"
                      />
                      <span>{criterion}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* Inline Interactive Studio Stations (No more passive read-only steps!) */}
            {activeStep.stepNumber <= 2 && blueprint ? (
              <DramaticSpineEditorStation
                projectId={projectId}
                episodeId={episodeId}
                blueprint={blueprint}
                isZh={isZh}
                onBlueprintSaved={(res) => {
                  if (res.coachSession) onSessionChange(res.coachSession);
                  onBlueprintSaved?.(res);
                }}
                onNotify={onNotify}
              />
            ) : null}

            {(activeStep.stepNumber >= 10 || showMusicPanelOverride) ? (
              <FlowMusicStudioStation
                projectId={projectId}
                episodeId={episodeId}
                blueprint={blueprint}
                storyboard={storyboard}
                bridgeStatus={bridgeStatus}
                isZh={isZh}
                onOpenBridgeModal={onOpenBridgeModal}
                onNotify={onNotify}
              />
            ) : null}

            {/* Step 7 3D Blockout Readiness & Multi-Card Serial Batch Runner (Steps 3-6, 8, 10) */}
            <CoachBatchRunnerBar
              key={`${projectId}:${episodeId}:${activeStep.stepNumber}`}
              projectId={projectId}
              episodeId={episodeId}
              activeStep={activeStep}
              bridgeStatus={bridgeStatus}
              bible={bible}
              storyboard={storyboard}
              isZh={isZh}
              onActiveBatchActionChange={setBatchActiveActionId}
              onSessionChange={onSessionChange}
              onOpenBridgeModal={onOpenBridgeModal}
              onJumpToTab={onJumpToTab}
              onNotify={onNotify}
            />

            {/* Step One-Click Execution Action Cards */}
            {activeStep.actions.length > 0 ? (
              <div className="sc-coach-actions-section">
                <div className="sc-coach-section-label">
                  <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>
                    {isZh
                      ? `本步可执行动作卡与选片灯箱 (${activeStep.actions.length})`
                      : `Step Action Cards & Candidate Lightbox (${activeStep.actions.length})`}
                  </span>
                </div>

                <div className="sc-coach-actions-grid">
                  {activeStep.actions.map((action) => (
                    <CoachActionCardItem
                      key={`${projectId}:${episodeId}:${action.id}`}
                      projectId={projectId}
                      episodeId={episodeId}
                      stepNumber={activeStep.stepNumber}
                      action={action}
                      bridgeStatus={bridgeStatus}
                      bible={bible}
                      storyboard={storyboard}
                      availableBlockouts={availableBlockouts}
                      isRunning={runningActionId === action.id || batchActiveActionId === action.id}
                      isBatchHighlighted={batchActiveActionId === action.id}
                      onExecuteFlowImage={handleExecuteFlowImage}
                      onExecuteAntigravityImage={handleExecuteAntigravityImage}
                      onPullFlowImage={handlePullFlowImage}
                      onResetAction={handleResetAction}
                      onExecuteImage={handleExecuteImage}
                      onExecuteFlow={handleExecuteFlow}
                      onCandidateSelected={(nextCoach) => {
                        if (nextCoach) onSessionChange(nextCoach);
                      }}
                      onOpenBridgeModal={onOpenBridgeModal}
                      onJumpToTab={onJumpToTab}
                      onNotify={onNotify}
                    />
                  ))}
                </div>
              </div>
            ) : null}

            {/* Offline / Manual Reply Paste Fallback */}
            {!isInitPlanning ? (
              <details
                className="sc-disclosure sc-coach-manual-fallback"
                open={isInitFailed}
              >
                <summary>
                  {isInitFailed
                    ? isZh
                      ? '手动兜底：粘贴网页 Gemini 回复，一键建立全片制作方案'
                      : 'Manual Recovery: Paste Gemini Web Reply to Build Full Plan'
                    : isZh
                      ? '离线 / 手动兜底：粘贴网页 Gemini 本步回复同步到讲义台'
                      : 'Offline Fallback: Paste Gemini Web Step Reply Manually'}
                </summary>
                <div className="sc-coach-manual-fallback__body">
                  <textarea
                    className="sc-textarea"
                    rows={4}
                    value={manualPaste}
                    onChange={(e) => setManualPaste(e.target.value)}
                    placeholder={
                      isInitFailed
                        ? isZh
                          ? '如果浏览器里 Gemini 已经写好回复，直接整段复制粘贴到这里，点击下方按钮立即解析建好设定集与全部步骤…'
                          : 'Paste the completed Gemini Web reply here to build the full Bible, Storyboard, and Coach steps…'
                        : isZh
                          ? `将网页 Gemini 对 Step ${activeStep.stepNumber} 的完整回复粘贴到这里，点击下方按钮自动提取讲义与动作卡…`
                          : `Paste Gemini Web's reply for Step ${activeStep.stepNumber} here...`
                    }
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm"
                      disabled={!manualPaste.trim() || importingManual || adoptingPageBusy}
                      onClick={() =>
                        void (isInitFailed
                          ? handleAdoptPageReply(manualPaste)
                          : handleImportManualReply())
                      }
                    >
                      {importingManual || adoptingPageBusy ? (
                        <RefreshCw
                          size={12}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="sc-icon-spin"
                        />
                      ) : (
                        <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>
                        {isInitFailed
                          ? isZh
                            ? '解析粘贴回复并建好全片步骤'
                            : 'Adopt Reply & Build Full Plan'
                          : isZh
                            ? '导入并更新本步讲义与动作卡'
                            : 'Import into This Step'}
                      </span>
                    </button>
                  </div>
                </div>
              </details>
            ) : null}
          </div>

          {/* Bottom Co-Pilot Interaction Bar (Guarded while initial coach session is planning or awaiting recovery) */}
          {isInitPlanning ? (
            <div
              className="sc-coach-copilot-bar sc-coach-copilot-bar--bootstrapping"
              role="status"
              aria-live="polite"
            >
              <div className="sc-coach-bootstrap-status">
                <RefreshCw
                  size={14}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="sc-icon-spin"
                />
                <span>
                  {isZh
                    ? '后台正实时接收网页 Gemini 规划（可随时切换页面，绝不丢失工程）；若网页已生成完毕可直接点右侧吸取…'
                    : 'Receiving Gemini Web plan in background (safe to switch tabs); if already done on Gemini Web, adopt directly…'}
                </span>
              </div>
              <div className="sc-coach-advance-group">
                {bridgeStatus?.connected ? (
                  <button
                    type="button"
                    className="sc-btn sc-btn--pill"
                    disabled={adoptingPageBusy}
                    onClick={() => void handleAdoptPageReply()}
                  >
                    {adoptingPageBusy ? (
                      <RefreshCw
                        size={13}
                        strokeWidth={1.75}
                        aria-hidden="true"
                        className="sc-icon-spin"
                      />
                    ) : (
                      <Download size={13} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>{isZh ? '吸取当前页结果' : 'Adopt Gemini Page'}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="sc-btn sc-btn--pill"
                  onClick={() => void onOpenGeminiTab(activeConversationLink)}
                >
                  <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{isZh ? '打开 Gemini 页面查看' : 'Open Gemini Tab'}</span>
                </button>
              </div>
            </div>
          ) : isInitFailed ? (
            <div
              className="sc-coach-copilot-bar sc-coach-copilot-bar--bootstrapping"
              role="region"
              aria-label={isZh ? '恢复导演规划' : 'Recover director plan'}
            >
              <div className="sc-coach-bootstrap-status">
                <AlertCircle size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>
                  {isZh
                    ? '可直接从网页 Gemini 吸取已生成内容，或重试 / 切换本机秒速生成'
                    : 'Adopt existing output from Gemini Web, retry, or generate locally'}
                </span>
              </div>
              <div className="sc-coach-advance-group">
                <button
                  type="button"
                  className="sc-btn sc-btn--primary sc-btn--pill"
                  disabled={adoptingPageBusy || retryingInitMode !== null}
                  onClick={() => void handleAdoptPageReply()}
                >
                  {adoptingPageBusy ? (
                    <RefreshCw
                      size={13}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="sc-icon-spin"
                    />
                  ) : (
                    <Download size={13} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>{isZh ? '从 Gemini 页面一键吸取' : 'Adopt from Gemini Tab'}</span>
                </button>

                {onRetryInit ? (
                  <>
                    <button
                      type="button"
                      className="sc-btn sc-btn--pill"
                      disabled={adoptingPageBusy || retryingInitMode !== null}
                      onClick={() => void handleRetryInitAction(true)}
                    >
                      {retryingInitMode === 'gemini' ? (
                        <RefreshCw
                          size={13}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="sc-icon-spin"
                        />
                      ) : (
                        <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>{isZh ? '重试网页 Gemini' : 'Retry Gemini'}</span>
                    </button>

                    <button
                      type="button"
                      className="sc-btn sc-btn--ghost sc-btn--pill"
                      disabled={adoptingPageBusy || retryingInitMode !== null}
                      onClick={() => void handleRetryInitAction(false)}
                    >
                      {retryingInitMode === 'local' ? (
                        <RefreshCw
                          size={13}
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="sc-icon-spin"
                        />
                      ) : (
                        <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>{isZh ? '本机秒速生成' : 'Generate Locally'}</span>
                    </button>
                  </>
                ) : null}

                <button
                  type="button"
                  className="sc-btn sc-btn--ghost sc-btn--pill"
                  onClick={() => void onOpenGeminiTab(activeConversationLink)}
                >
                  <ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{isZh ? '打开 Gemini' : 'Open Gemini'}</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="sc-coach-copilot-bar">
              <form className="sc-coach-ask-form" onSubmit={(e) => void handleAsk(e)}>
                <input
                  className="sc-input sc-coach-ask-input"
                  value={askInput}
                  onChange={(e) => setAskInput(e.target.value)}
                  placeholder={
                    hasHostAgent
                      ? isZh
                        ? `输入本步修改想法，一键直发 ${agentHostName ?? 'AI'} 或异步发给 Gemini…`
                        : `Type instructions for ${agentHostName ?? 'AI'} or async Gemini…`
                      : isZh
                        ? '输入本步修改想法，按回车异步发给网页 Gemini 推演…'
                        : 'Type revisions for this step to send to Gemini Web…'
                  }
                />
                {hasHostAgent ? (
                  <button
                    type="button"
                    className="sc-btn"
                    onClick={handleSendToAntigravity}
                    title={
                      isZh
                        ? `零超时直接发往 ${agentHostName ?? 'AI'} 总导演会话修改本地工程`
                        : `Send directly to ${agentHostName ?? 'AI'} host conversation`
                    }
                  >
                    <Wand2 size={13} strokeWidth={1.75} aria-hidden="true" />
                    <span>{isZh ? `发给 ${agentHostName ?? 'AI'}` : `Ask ${agentHostName ?? 'AI'}`}</span>
                  </button>
                ) : null}
                <button
                  type="submit"
                  className={`sc-btn${hasHostAgent ? ' sc-btn--ghost' : ''}`}
                  disabled={!askInput.trim() || askingBusy || advancingBusy}
                >
                  {askingBusy ? (
                    <RefreshCw
                      size={13}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="sc-icon-spin"
                    />
                  ) : (
                    <Send size={13} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>{isZh ? '异步发 Gemini' : 'Async Gemini'}</span>
                </button>
              </form>

              <div className="sc-coach-advance-group">
                {!hasNextStep ? (
                  <button
                    type="button"
                    className="sc-btn"
                    onClick={() => onJumpToTab('storyboard')}
                  >
                    <Layers size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>{isZh ? '去分镜看台' : 'Open Storyboard'}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  className="sc-btn sc-btn--primary sc-coach-advance-btn"
                  disabled={advancingBusy}
                  onClick={() => void handleAdvanceStep()}
                >
                  {advancingBusy ? (
                    <RefreshCw
                      size={14}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="sc-icon-spin"
                    />
                  ) : isReviewingPastCompleted || hasNextStep ? (
                    <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <Film size={14} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>
                    {isReviewingPastCompleted && latestActiveStep
                      ? isZh
                        ? `返回当前工位 Step ${latestActiveStep.stepNumber}`
                        : `Return to Step ${latestActiveStep.stepNumber}`
                      : allStepsCompleted
                        ? isZh
                          ? '全流程已完成 · 去导出成片'
                          : 'All Done · Export Final Cut'
                        : hasNextStep
                          ? isZh
                            ? `✓ 拍板本步 → 秒进第 ${activeStep.stepNumber + 1} 步`
                            : `✓ Approve → Step ${activeStep.stepNumber + 1}`
                          : isZh
                            ? '收官确认 → 去分镜 / 导出成片'
                            : 'Complete & Export Final Cut'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
