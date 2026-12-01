import {
  Check,
  CheckCircle2,
  ClipboardCopy,
  Crosshair,
  FolderSearch,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Upload,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { STUDIO_DIRS } from '../../../shared/presets';
import {
  SCHEMA_VERSION,
  type AgentQueueFile,
  type AgentQueueStatus,
  type AgentQueueTask,
  type AgentQueueTaskType,
  type AspectRatio,
  type LocalComputeSettings,
  type Storyboard,
  type VideoCandidate,
} from '../../../shared/types';
import {
  enqueueTasksApi,
  fetchQueue,
  fetchStoryboard,
  saveQueueApi,
  saveStoryboardApi,
  toMediaUrl,
  uploadAssetApi,
  type EnqueueTaskDraft,
} from '../../api';
import { useI18n } from '../../i18n';
import { ConfirmDangerButton } from '../ConfirmDangerButton';
import { useImageZoom } from '../ImageZoomLightbox';
import { PorcelainSelect } from '../PorcelainSelect';
import './pipeline.css';
import {
  clearIngestFocusApi,
  fetchIngestFocusApi,
  scanDownloadsNowApi,
  setIngestFocusApi,
  splitShotStemsApi,
  type IngestFocusStatusDto,
} from './pipelineApi';

export interface AgentQueueViewProps {
  projectId: string;
  episodeId?: string;
  aspectRatio?: AspectRatio;
  queue: AgentQueueFile | null;
  storyboard?: Storyboard | null;
  settings?: LocalComputeSettings | null;
  onSaveQueue?: (nextQueue: AgentQueueFile) => Promise<void> | void;
  onRefreshQueue?: () => Promise<void> | void;
  onRefreshStoryboard?: () => Promise<void> | void;
  onOpenSettings?: () => void;
  onNotify?: (msg: string) => void;
}

type CategoryFilter = 'all' | 'bible' | 'keyframes' | 'media_audio' | 'script_audit';

function classifyTaskCategory(type: AgentQueueTaskType): Exclude<CategoryFilter, 'all'> {
  if (
    type === 'bible_character_master' ||
    type === 'bible_character_grid' ||
    type === 'bible_location_concept' ||
    type === 'bible_prop_ref'
  ) {
    return 'bible';
  }
  if (type === 'shot_keyframe_a' || type === 'shot_keyframe_b') {
    return 'keyframes';
  }
  if (type === 'shot_video_veo' || type === 'shot_audio_tts' || type === 'shot_stem_split') {
    return 'media_audio';
  }
  return 'script_audit';
}

function formatTaskTypeLabel(type: AgentQueueTaskType, isZh: boolean): string {
  const mapZh: Record<AgentQueueTaskType, string> = {
    bible_character_master: '角色正脸主图',
    bible_character_grid: '服装四视图',
    bible_location_concept: '拍摄场地概念图',
    bible_prop_ref: '关键道具图',
    shot_keyframe_a: '镜头首帧 A',
    shot_keyframe_b: '镜头尾帧 B',
    shot_video_veo: '拍片提示词精修',
    shot_audio_tts: '台词配音生成',
    shot_stem_split: '人声与环境音分离',
    shot_continuity_audit: 'AI 防穿帮检查',
    script_idea2drama: '原创剧本拆镜',
    script_novel2drama: '小说改编拆镜',
  };
  const mapEn: Record<AgentQueueTaskType, string> = {
    bible_character_master: 'Master Portrait',
    bible_character_grid: '4-Angle Look Sheet',
    bible_location_concept: 'Set Concept Art',
    bible_prop_ref: 'Prop Reference',
    shot_keyframe_a: 'Start Frame A',
    shot_keyframe_b: 'End Frame B',
    shot_video_veo: 'Video Prompt',
    shot_audio_tts: 'Dialogue Voice',
    shot_stem_split: 'Audio Stem Split',
    shot_continuity_audit: 'Continuity Check',
    script_idea2drama: 'Idea Breakdown',
    script_novel2drama: 'Novel Adaptation',
  };
  return isZh ? mapZh[type] : mapEn[type];
}

function formatStatusLabel(status: AgentQueueStatus, isZh: boolean): string {
  const mapZh: Record<AgentQueueStatus, string> = {
    pending: '待生成',
    processing: '生成中',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消',
  };
  const mapEn: Record<AgentQueueStatus, string> = {
    pending: 'Pending',
    processing: 'Running',
    completed: 'Done',
    failed: 'Failed',
    cancelled: 'Cancelled',
  };
  return isZh ? mapZh[status] : mapEn[status];
}

function getStatusBadgeClass(status: AgentQueueStatus): string {
  if (status === 'completed') return 'sc-badge sc-badge--ready';
  if (status === 'failed') return 'sc-badge sc-badge--failed';
  if (status === 'processing') return 'sc-badge sc-badge--processing';
  if (status === 'pending') return 'sc-badge sc-badge--queued';
  return 'sc-badge';
}

export const AgentQueueView: React.FC<AgentQueueViewProps> = ({
  projectId,
  episodeId = 'ep01',
  aspectRatio = '16:9',
  queue,
  storyboard,
  settings,
  onSaveQueue,
  onRefreshQueue,
  onRefreshStoryboard,
  onOpenSettings,
  onNotify,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';
  const { openSingleImage } = useImageZoom();

  const [localQueue, setLocalQueue] = useState<AgentQueueFile | null>(queue);
  const [localStoryboard, setLocalStoryboard] = useState<Storyboard | null>(storyboard ?? null);
  const [focusStatus, setFocusStatus] = useState<IngestFocusStatusDto | null>(null);
  const [selectedShotId, setSelectedShotId] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | AgentQueueStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<string>('');
  const [copiedId, setCopiedId] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const flashCopy = (id: string): void => {
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === id ? '' : prev));
    }, 2000);
  };

  useEffect(() => {
    setLocalQueue(queue);
  }, [queue]);

  useEffect(() => {
    if (storyboard) {
      setLocalStoryboard(storyboard);
    }
  }, [storyboard]);

  const loadAuxState = useCallback(async () => {
    if (!projectId) return;
    try {
      const [focusRes, sbRes] = await Promise.all([
        fetchIngestFocusApi(),
        storyboard ? Promise.resolve(storyboard) : fetchStoryboard(projectId, episodeId),
      ]);
      setFocusStatus(focusRes);
      setLocalStoryboard(sbRes);
      setSelectedShotId((prev) => {
        if (focusRes.focus && focusRes.focus.projectId === projectId) {
          return focusRes.focus.shotId;
        }
        if (prev && sbRes.shots.some((s) => s.id === prev)) {
          return prev;
        }
        const firstMissing = sbRes.shots.find((s) => !s.activeVideoId) ?? sbRes.shots[0];
        return firstMissing?.id ?? 'shot_01';
      });
    } catch {
      // Keep UI interactive even if background fetch fails transiently
    }
  }, [projectId, episodeId, storyboard]);

  useEffect(() => {
    void loadAuxState();
  }, [loadAuxState]);

  // Trigger instant Downloads scan when window regains focus and Focus Auto-Ingest is armed
  useEffect(() => {
    const onWindowFocus = (): void => {
      if (!projectId || !focusStatus?.focus || !focusStatus.autoIngestDownloads) return;
      void scanDownloadsNowApi(projectId, {
        episodeId: focusStatus.focus.episodeId,
        shotId: focusStatus.focus.shotId,
      })
        .then((res) => {
          if (res.ingestedCount > 0) {
            onNotify?.(
              isZh
                ? `✓ 已自动从下载文件夹导入 ${res.ingestedCount} 条视频并分离人声与环境音`
                : `✓ Auto-imported ${res.ingestedCount} video(s) from Downloads`,
            );
            void onRefreshStoryboard?.();
            void loadAuxState();
          }
        })
        .catch(() => undefined);
    };

    window.addEventListener('focus', onWindowFocus);
    return () => window.removeEventListener('focus', onWindowFocus);
  }, [projectId, focusStatus, isZh, onNotify, onRefreshStoryboard, loadAuxState]);

  const effectiveQueue: AgentQueueFile = useMemo(
    () =>
      localQueue ?? {
        schemaVersion: SCHEMA_VERSION,
        projectId,
        updatedAt: new Date().toISOString(),
        tasks: [],
      },
    [localQueue, projectId],
  );

  const persistQueue = async (nextTasks: AgentQueueTask[]): Promise<void> => {
    const nextFile: AgentQueueFile = {
      schemaVersion: SCHEMA_VERSION,
      projectId,
      updatedAt: new Date().toISOString(),
      tasks: nextTasks,
    };
    setLocalQueue(nextFile);
    if (onSaveQueue) {
      await onSaveQueue(nextFile);
    } else {
      const saved = await saveQueueApi(projectId, nextFile);
      setLocalQueue(saved);
    }
    await onRefreshQueue?.();
  };

  const counts = useMemo(() => {
    const res = {
      total: effectiveQueue.tasks.length,
      pending: 0,
      processing: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
    };
    for (const task of effectiveQueue.tasks) {
      res[task.status] += 1;
    }
    return res;
  }, [effectiveQueue.tasks]);

  const filteredTasks = useMemo(() => {
    return effectiveQueue.tasks.filter((task) => {
      if (statusFilter !== 'all' && task.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && classifyTaskCategory(task.type) !== categoryFilter) {
        return false;
      }
      return true;
    });
  }, [effectiveQueue.tasks, statusFilter, categoryFilter]);

  const handleCopyAgentCommand = async (): Promise<void> => {
    const cmdText = isZh
      ? `处理任务：请读取本地队列文件 ${projectId}/${STUDIO_DIRS.system}/agent_queue.json 中所有 status 为 "pending" 的任务（共 ${counts.pending} 条）。严格遵循 GEMINI.md / AGENTS.md 零付费密钥规范，使用宿主内置生图或编剧审片技能依次生成产物并保存至每条任务的 outputRelativePath，同步回写 ${STUDIO_DIRS.system}/bible.json 或 ${STUDIO_DIRS.system}/episodes/${episodeId}/storyboard.json，并将已完成任务的 status 更新为 "completed"。`
      : `Process Queue: Read all "pending" tasks (${counts.pending}) in ${projectId}/${STUDIO_DIRS.system}/agent_queue.json. Follow GEMINI.md / AGENTS.md zero-API-key rules to generate each asset to outputRelativePath, backfill ${STUDIO_DIRS.system}/bible.json or ${STUDIO_DIRS.system}/episodes/${episodeId}/storyboard.json, and mark completed tasks as "completed".`;

    await navigator.clipboard.writeText(cmdText);
    flashCopy('hero_dispatch');
    onNotify?.(
      isZh
        ? '✓ 已复制 AI 执行指令，粘贴给 AI 助手即可开始批量出图！'
        : '✓ Copied AI execution command to clipboard!',
    );
  };

  const handleUpdateTaskStatus = async (
    taskId: string,
    nextStatus: AgentQueueStatus,
  ): Promise<void> => {
    const nowIso = new Date().toISOString();
    const updated = effectiveQueue.tasks.map((t) =>
      t.id === taskId
        ? {
            ...t,
            status: nextStatus,
            resultPath:
              nextStatus === 'completed' ? (t.resultPath ?? t.outputRelativePath) : t.resultPath,
            errorMessage: nextStatus === 'pending' ? undefined : t.errorMessage,
            updatedAt: nowIso,
          }
        : t,
    );
    await persistQueue(updated);
    onNotify?.(
      isZh
        ? `✓ 任务状态已更新为「${formatStatusLabel(nextStatus, true)}」`
        : `✓ Task marked as ${formatStatusLabel(nextStatus, false)}`,
    );
  };

  const handleDeleteTask = async (taskId: string): Promise<void> => {
    const remaining = effectiveQueue.tasks.filter((t) => t.id !== taskId);
    await persistQueue(remaining);
    onNotify?.(isZh ? '✓ 已移除该任务' : '✓ Task removed');
  };

  const handleRetryFailed = async (): Promise<void> => {
    const nowIso = new Date().toISOString();
    const updated = effectiveQueue.tasks.map((t) =>
      t.status === 'failed' || t.status === 'cancelled'
        ? { ...t, status: 'pending' as const, errorMessage: undefined, updatedAt: nowIso }
        : t,
    );
    await persistQueue(updated);
    onNotify?.(isZh ? '✓ 失败与已取消的任务已重新排队' : '✓ Retried failed/cancelled tasks');
  };

  const handleClearFinished = async (): Promise<void> => {
    const remaining = effectiveQueue.tasks.filter(
      (t) => t.status !== 'completed' && t.status !== 'cancelled',
    );
    await persistQueue(remaining);
    onNotify?.(isZh ? '✓ 已清理已完成与已取消的任务' : '✓ Cleared finished tasks');
  };

  const handleBatchEnqueueMissingKeyframes = async (): Promise<void> => {
    const shots = localStoryboard?.shots ?? [];
    if (shots.length === 0) return;

    const existingPendingShotIds = new Set(
      effectiveQueue.tasks
        .filter((t) => t.status === 'pending' && t.type === 'shot_keyframe_a' && t.shotId)
        .map((t) => t.shotId!),
    );

    const drafts: EnqueueTaskDraft[] = shots
      .filter((s) => !existingPendingShotIds.has(s.id))
      .map((s) => ({
        type: 'shot_keyframe_a',
        episodeId,
        sceneId: s.sceneId,
        shotId: s.id,
        aspectRatio,
        title: `${s.id} · ${s.title ?? s.actionSummary.slice(0, 24)}`,
        prompt: s.veoPrompt || s.actionSummary,
        referenceImages: s.blockoutAPath ? [s.blockoutAPath] : [],
        outputRelativePath: `${STUDIO_DIRS.keyframes}/${s.id}_kfA_${Date.now()}.png`,
      }));

    if (drafts.length === 0) {
      onNotify?.(
        isZh ? '本集所有镜头的首帧任务都已在任务箱中' : 'All shot start-frame tasks are already queued',
      );
      return;
    }

    setBusyAction('enqueue');
    try {
      const saved = await enqueueTasksApi(projectId, drafts);
      setLocalQueue(saved);
      await onRefreshQueue?.();
      flashCopy('batch_kf');
      onNotify?.(
        isZh
          ? `✓ 已添加 ${drafts.length} 个镜头的首帧生图任务`
          : `✓ Added ${drafts.length} shot start-frame tasks`,
      );
    } finally {
      setBusyAction('');
    }
  };

  const handleArmFocus = async (): Promise<void> => {
    if (!projectId || !selectedShotId) return;
    setBusyAction('focus');
    try {
      const status = await setIngestFocusApi({
        projectId,
        episodeId,
        shotId: selectedShotId,
      });
      setFocusStatus(status);
      onNotify?.(
        isZh
          ? `✓ 已开启自动入库：接下来下载的视频将自动归入 ${selectedShotId}`
          : `✓ Auto-Ingest armed for ${selectedShotId}`,
      );
    } finally {
      setBusyAction('');
    }
  };

  const handleDisarmFocus = async (): Promise<void> => {
    setBusyAction('focus');
    try {
      const status = await clearIngestFocusApi();
      setFocusStatus(status);
      onNotify?.(isZh ? '已停止下载自动入库' : 'Auto-Ingest stopped');
    } finally {
      setBusyAction('');
    }
  };

  const handleScanNow = async (): Promise<void> => {
    if (!projectId) return;
    setBusyAction('scan');
    try {
      const res = await scanDownloadsNowApi(projectId, {
        episodeId,
        shotId: selectedShotId || undefined,
      });
      await loadAuxState();
      if (res.ingestedCount > 0) {
        const freshSb = await fetchStoryboard(projectId, episodeId);
        setLocalStoryboard(freshSb);
        await onRefreshStoryboard?.();
        onNotify?.(
          isZh
            ? `✓ 已发现并自动导入 ${res.ingestedCount} 条新视频`
            : `✓ Found and imported ${res.ingestedCount} video(s)`,
        );
      } else {
        onNotify?.(
          isZh
            ? '暂未在下载文件夹发现新完成的视频文件'
            : 'No newly downloaded video files found yet',
        );
      }
    } finally {
      setBusyAction('');
    }
  };

  const handleManualVideoFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0 || !projectId) return;
    const targetShotId =
      focusStatus?.focus?.shotId ||
      selectedShotId ||
      localStoryboard?.shots[0]?.id ||
      'shot_01';

    setBusyAction('upload');
    try {
      let currentSb = await fetchStoryboard(projectId, episodeId);
      let uploadedCount = 0;

      for (const file of Array.from(files)) {
        const uploaded = await uploadAssetApi(projectId, file, 'videos', episodeId);
        const shot =
          currentSb.shots.find((s) => s.id === targetShotId) ?? currentSb.shots[0];
        if (!shot) continue;

        const candidate: VideoCandidate = {
          id: `vid_drop_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          path: uploaded.relativePath,
          source: 'upload',
          durationSec: shot.durationSec,
          createdAt: new Date().toISOString(),
          hasEmbeddedAudio: true,
          notes: `Dropped ${file.name}`,
        };

        shot.videoCandidates.push(candidate);
        shot.activeVideoId = candidate.id;
        if (shot.status !== 'approved') {
          shot.status = 'video_ready';
        }
        currentSb = await saveStoryboardApi(projectId, episodeId, currentSb);

        await splitShotStemsApi(projectId, episodeId, shot.id, {
          mode: 'ffmpeg_fast',
          inputRelativePath: uploaded.relativePath,
        });
        currentSb = await fetchStoryboard(projectId, episodeId);
        uploadedCount += 1;
      }

      setLocalStoryboard(currentSb);
      await onRefreshStoryboard?.();
      onNotify?.(
        isZh
          ? `✓ 已导入 ${uploadedCount} 条视频至 ${targetShotId}，并自动分离人声与环境音`
          : `✓ Imported ${uploadedCount} video(s) into ${targetShotId} with audio stems`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotify?.(isZh ? `导入失败：${msg}` : `Upload failed: ${msg}`);
    } finally {
      setBusyAction('');
    }
  };

  const activeFocus =
    focusStatus?.focus && focusStatus.focus.projectId === projectId
      ? focusStatus.focus
      : null;

  const watchDirDisplay =
    focusStatus?.downloadsWatchDir || settings?.downloadsWatchDir || '~/Downloads';

  return (
    <section className="sc-pipeline-wrap" data-slot="m4-agent-queue">
      {/* Top Hero Dispatch Panel */}
      <div className="sc-pipeline-hero">
        <div className="sc-pipeline-hero__info">
          <h2 className="sc-pipeline-hero__title">
            <Sparkles size={18} strokeWidth={1.75} color="var(--accent)" aria-hidden="true" />
            <span>
              {isZh ? 'AI 任务箱与视频自动入库' : 'AI Task Inbox & Video Auto-Ingest'}
            </span>
          </h2>
          <p className="sc-pipeline-hero__desc">
            {isZh
              ? '无需配置任何付费 API 密钥：点击右侧「复制 AI 执行指令」发给当前 AI 助手即可批量生成图片并自动回填到界面。'
              : 'Zero paid API keys needed: copy the 1-click AI command below to let your AI assistant generate assets and live-sync back here.'}
          </p>
          <div className="sc-pipeline-stats">
            <span className="sc-badge sc-badge--queued">
              {isZh ? `待生成 ${counts.pending}` : `Pending ${counts.pending}`}
            </span>
            {counts.processing > 0 ? (
              <span className="sc-badge sc-badge--processing">
                {isZh ? `生成中 ${counts.processing}` : `Running ${counts.processing}`}
              </span>
            ) : null}
            <span className="sc-badge sc-badge--ready">
              {isZh ? `已完成 ${counts.completed}` : `Done ${counts.completed}`}
            </span>
            {counts.failed > 0 ? (
              <span className="sc-badge sc-badge--failed">
                {isZh ? `失败 ${counts.failed}` : `Failed ${counts.failed}`}
              </span>
            ) : null}
          </div>
        </div>

        <div className="sc-pipeline-hero__actions">
          <button
            type="button"
            className={`sc-btn sc-btn--pill${
              copiedId === 'hero_dispatch' ? ' sc-btn--success' : ' sc-btn--primary'
            }`}
            onClick={() => void handleCopyAgentCommand()}
          >
            {copiedId === 'hero_dispatch' ? (
              <Check size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <ClipboardCopy size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {copiedId === 'hero_dispatch'
                ? isZh
                  ? '已复制指令'
                  : 'Command Copied'
                : isZh
                  ? '复制 AI 执行指令'
                  : 'Copy AI Run Command'}
            </span>
          </button>

          <button
            type="button"
            className={`sc-btn sc-btn--pill${copiedId === 'batch_kf' ? ' sc-btn--success' : ''}`}
            disabled={busyAction === 'enqueue'}
            onClick={() => void handleBatchEnqueueMissingKeyframes()}
          >
            {copiedId === 'batch_kf' ? (
              <Check size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {copiedId === 'batch_kf'
                ? isZh
                  ? '已添加首帧任务'
                  : 'Added Keyframes'
                : isZh
                  ? '补齐本集首帧图'
                  : 'Queue Episode Start Frames'}
            </span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--pill"
            onClick={() => {
              void fetchQueue(projectId).then(setLocalQueue);
              void loadAuxState();
            }}
          >
            <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '刷新' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Downloads Focus Auto-Ingest Banner + Manual Dropzone */}
      <div className="sc-ingest-grid">
        <div className={`sc-focus-banner${activeFocus ? ' sc-focus-banner--armed' : ''}`}>
          <div className="sc-focus-banner__top">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {activeFocus ? (
                <>
                  <span className="sc-focus-pulse" aria-hidden="true" />
                  <Crosshair size={15} strokeWidth={1.75} aria-hidden="true" />
                </>
              ) : (
                <Crosshair size={16} strokeWidth={1.75} aria-hidden="true" />
              )}
              <strong>
                {activeFocus
                  ? isZh
                    ? `正在等待下载视频自动入库：${activeFocus.shotId}`
                    : `Auto-Ingest Armed for ${activeFocus.shotId}`
                  : isZh
                    ? 'Google Flow 下载视频自动入库'
                    : 'Google Flow Video Auto-Ingest'}
              </strong>
            </div>

            {onOpenSettings ? (
              <button
                type="button"
                className="sc-btn sc-btn--ghost sc-btn--sm"
                onClick={onOpenSettings}
              >
                {isZh ? '更改下载目录' : 'Change Folder'}
              </button>
            ) : null}
          </div>

          <div className="sc-prompt-box" style={{ fontSize: 12 }}>
            {isZh
              ? `当前监听文件夹：${watchDirDisplay} — 在浏览器下载拍好的 MP4 视频后，系统会自动收进目标镜头并拆好台词与背景环境音。`
              : `Watching folder: ${watchDirDisplay} — Newly downloaded MP4 videos automatically attach to the target shot and split dialogue/ambience audio.`}
          </div>

          <div className="sc-focus-controls">
            <PorcelainSelect
              ariaLabel={isZh ? '自动入库目标镜头' : 'Target Shot'}
              placeholder={isZh ? '选择目标镜头' : 'Select shot'}
              value={selectedShotId}
              onChange={setSelectedShotId}
              options={(localStoryboard?.shots ?? []).map((shot) => ({
                value: shot.id,
                label: `#${shot.index} · ${shot.title ?? shot.actionSummary.slice(0, 22)} (${shot.id})`,
              }))}
            />

            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={busyAction === 'focus' || !selectedShotId}
              onClick={() => void handleArmFocus()}
            >
              <Crosshair size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '开启自动入库' : 'Arm Auto-Ingest'}</span>
            </button>

            {activeFocus ? (
              <button
                type="button"
                className="sc-btn"
                disabled={busyAction === 'focus'}
                onClick={() => void handleDisarmFocus()}
              >
                <XCircle size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{isZh ? '停止监听' : 'Stop'}</span>
              </button>
            ) : null}

            <button
              type="button"
              className="sc-btn"
              disabled={busyAction === 'scan'}
              onClick={() => void handleScanNow()}
            >
              <FolderSearch size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '检查新视频' : 'Check Now'}</span>
            </button>
          </div>
        </div>

        {/* Manual MP4 / WebM Dropzone */}
        <div
          className={`sc-dropzone${isDragOver ? ' sc-dropzone--dragover' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            void handleManualVideoFiles(e.dataTransfer.files);
          }}
          onClick={() => fileInputRef.current?.click()}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
            multiple
            hidden
            onChange={(e) => {
              void handleManualVideoFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <Upload size={22} strokeWidth={1.75} color="var(--accent)" aria-hidden="true" />
          <div className="sc-dropzone__title">
            {busyAction === 'upload'
              ? isZh
                ? '正在导入视频并分离人声与环境音…'
                : 'Importing video & separating audio tracks...'
              : isZh
                ? `拖拽或点击上传拍好的视频至 ${activeFocus?.shotId ?? (selectedShotId || '当前镜头')}`
                : `Drop or select MP4 / WebM video for ${activeFocus?.shotId ?? (selectedShotId || 'target shot')}`}
          </div>
          <div className="sc-dropzone__hint">
            {isZh
              ? '支持同时拖入多条备选视频，导入后自动设为当前采用镜头并分离环境背景音'
              : 'Supports multiple video takes; automatically activates take and splits dialogue/ambience'}
          </div>
        </div>
      </div>

      {/* Filter & Batch Maintenance Bar */}
      <div className="sc-queue-toolbar">
        <div className="sc-segmented" style={{ flexWrap: 'wrap' }}>
          {(
            [
              ['all', isZh ? `全部 (${counts.total})` : `All (${counts.total})`],
              ['pending', isZh ? `待生成 (${counts.pending})` : `Pending (${counts.pending})`],
              [
                'processing',
                isZh ? `生成中 (${counts.processing})` : `Running (${counts.processing})`,
              ],
              ['completed', isZh ? `已完成 (${counts.completed})` : `Done (${counts.completed})`],
              ['failed', isZh ? `失败 (${counts.failed})` : `Failed (${counts.failed})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`sc-segmented__btn${
                statusFilter === key ? ' sc-segmented__btn--active' : ''
              }`}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="sc-filter-pills">
          <PorcelainSelect
            size="sm"
            ariaLabel={isZh ? '筛选任务类型' : 'Filter Task Type'}
            value={categoryFilter}
            onChange={(val) => setCategoryFilter(val as CategoryFilter)}
            options={[
              { value: 'all', label: isZh ? '全部任务类型' : 'All Task Types' },
              { value: 'bible', label: isZh ? '角色与布景图' : 'Cast & Set Images' },
              { value: 'keyframes', label: isZh ? '分镜首尾帧' : 'Shot Frames' },
              { value: 'media_audio', label: isZh ? '视频与配音' : 'Video & Voice' },
              { value: 'script_audit', label: isZh ? '写剧本与防穿帮' : 'Script & Continuity' },
            ]}
          />

          {counts.failed > 0 || counts.cancelled > 0 ? (
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() => void handleRetryFailed()}
            >
              <RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '重试失败项' : 'Retry Failed'}</span>
            </button>
          ) : null}

          {counts.completed > 0 || counts.cancelled > 0 ? (
            <ConfirmDangerButton
              label={isZh ? '清理已完结' : 'Clear Finished'}
              confirmLabel={isZh ? '确认清理?' : 'Clear all?'}
              cancelLabel={isZh ? '取消' : 'Cancel'}
              title={isZh ? '清理已完成与已取消的任务' : 'Clear completed and cancelled tasks'}
              onConfirm={handleClearFinished}
            />
          ) : null}
        </div>
      </div>

      {/* Queue Tasks List */}
      {filteredTasks.length === 0 ? (
        <div className="sc-card">
          <div className="sc-card__body" style={{ alignItems: 'center', padding: '32px 20px' }}>
            <span style={{ color: 'var(--text-secondary)', fontSize: 13.5, textAlign: 'center' }}>
              {isZh
                ? '当前没有匹配的任务。你可以在「角色布景」或「分镜看台」点击生成按钮添加任务，或点上方「补齐本集首帧图」。'
                : 'No tasks match this filter. Queue tasks from "Cast & Sets" or "Storyboard", or click "Queue Episode Start Frames" above.'}
            </span>
          </div>
        </div>
      ) : (
        <div className="sc-queue-list">
          {filteredTasks.map((task) => {
            const previewPath =
              task.resultPath ?? (task.status === 'completed' ? task.outputRelativePath : undefined);
            const isImageOut = Boolean(previewPath && /\.(png|jpg|jpeg|webp|svg)$/i.test(previewPath));
            const isPromptCopied = copiedId === `task_${task.id}`;

            return (
              <article
                key={task.id}
                className={`sc-task-card${
                  task.status === 'completed'
                    ? ' sc-task-card--completed'
                    : task.status === 'failed'
                      ? ' sc-task-card--failed'
                      : ''
                }`}
              >
                <div className="sc-task-card__header">
                  <div className="sc-task-card__title-group">
                    <span className="sc-badge">{formatTaskTypeLabel(task.type, isZh)}</span>
                    <strong>{task.title}</strong>
                    <span className="sc-badge sc-mono">{task.aspectRatio}</span>
                    {task.shotId ? (
                      <span className="sc-badge sc-mono">
                        {isZh ? `镜头 ${task.shotId}` : `Shot ${task.shotId}`}
                      </span>
                    ) : null}
                  </div>
                  <span className={getStatusBadgeClass(task.status)}>
                    {formatStatusLabel(task.status, isZh)}
                  </span>
                </div>

                {task.prompt ? <div className="sc-prompt-box">{task.prompt}</div> : null}

                {task.errorMessage ? (
                  <div className="sc-ping-result sc-ping-result--err">{task.errorMessage}</div>
                ) : null}

                {isImageOut && previewPath ? (
                  <div style={{ width: 180 }}>
                    <button
                      type="button"
                      className="sc-media-frame"
                      style={{
                        cursor: 'zoom-in',
                        width: '100%',
                        padding: 0,
                        border: 0,
                        background: 'transparent',
                        display: 'block',
                      }}
                      aria-label={task.title}
                      onClick={() =>
                        openSingleImage({
                          url: toMediaUrl(projectId, previewPath),
                          title: task.title,
                          downloadName: previewPath.split('/').pop(),
                        })
                      }
                    >
                      <img src={toMediaUrl(projectId, previewPath)} alt={task.title} />
                    </button>
                  </div>
                ) : null}

                <div className="sc-task-card__meta">
                  <span>
                    {isZh ? '保存位置：' : 'Saved to: '}
                    <code>
                      {projectId}/{task.outputRelativePath}
                    </code>
                    {task.referenceImages.length > 0
                      ? ` · ${isZh ? '关联参考图' : 'Refs'}: ${task.referenceImages.length}`
                      : ''}
                  </span>

                  <div className="sc-task-card__actions">
                    <button
                      type="button"
                      className={`sc-btn sc-btn--sm${isPromptCopied ? ' sc-btn--success' : ''}`}
                      onClick={() => {
                        void navigator.clipboard.writeText(task.prompt);
                        flashCopy(`task_${task.id}`);
                        onNotify?.(isZh ? '✓ 已复制该任务的画面描述词' : '✓ Prompt copied');
                      }}
                    >
                      {isPromptCopied ? (
                        <Check size={12} strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <ClipboardCopy size={12} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>
                        {isPromptCopied
                          ? isZh
                            ? '已复制'
                            : 'Copied'
                          : isZh
                            ? '复制提示词'
                            : 'Copy Prompt'}
                      </span>
                    </button>

                    {task.status === 'pending' ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => void handleUpdateTaskStatus(task.id, 'processing')}
                      >
                        <Play size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '标记生成中' : 'Mark Running'}</span>
                      </button>
                    ) : null}

                    {task.status !== 'completed' ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => void handleUpdateTaskStatus(task.id, 'completed')}
                      >
                        <CheckCircle2 size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '标记已完成' : 'Mark Done'}</span>
                      </button>
                    ) : null}

                    {task.status === 'failed' || task.status === 'cancelled' ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => void handleUpdateTaskStatus(task.id, 'pending')}
                      >
                        <RotateCcw size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '重新排队' : 'Retry'}</span>
                      </button>
                    ) : null}

                    {task.status === 'pending' || task.status === 'processing' ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => void handleUpdateTaskStatus(task.id, 'cancelled')}
                      >
                        <XCircle size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{isZh ? '暂停取消' : 'Cancel'}</span>
                      </button>
                    ) : null}

                    <ConfirmDangerButton
                      title={isZh ? '删除该任务记录' : 'Remove task'}
                      confirmLabel={isZh ? '确认删除?' : 'Confirm?'}
                      cancelLabel={isZh ? '取消' : 'Cancel'}
                      onConfirm={() => handleDeleteTask(task.id)}
                    />
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};

export default AgentQueueView;
