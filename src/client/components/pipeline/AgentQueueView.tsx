import {
  CheckCircle2,
  ClipboardCopy,
  Crosshair,
  FolderSearch,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

  const [localQueue, setLocalQueue] = useState<AgentQueueFile | null>(queue);
  const [localStoryboard, setLocalStoryboard] = useState<Storyboard | null>(storyboard ?? null);
  const [focusStatus, setFocusStatus] = useState<IngestFocusStatusDto | null>(null);
  const [selectedShotId, setSelectedShotId] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | AgentQueueStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
                ? `已从下载夹自动吸入 ${res.ingestedCount} 条视频并分离音轨`
                : `Auto-ingested ${res.ingestedCount} video(s) from Downloads`,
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
      ? `处理工单：请读取本地队列文件 projects/${projectId}/agent_queue.json 中所有 status 为 "pending" 的任务（共 ${counts.pending} 条）。严格遵循 GEMINI.md / AGENTS.md 零付费密钥规范，使用宿主内置生图或编剧审片技能依次生成产物并保存至每条任务的 outputRelativePath，同步回写 bible.json 或 episodes/${episodeId}/storyboard.json，并将已完成任务的 status 更新为 "completed"。`
      : `Process Queue: Read all "pending" tasks (${counts.pending}) in projects/${projectId}/agent_queue.json. Follow GEMINI.md / AGENTS.md zero-API-key rules to generate each asset to outputRelativePath, backfill bible.json or episodes/${episodeId}/storyboard.json, and mark completed tasks as "completed".`;

    await navigator.clipboard.writeText(cmdText);
    onNotify?.(
      isZh
        ? '已复制“处理工单”指令，可直接粘贴给 Antigravity / Claude Code 执行！'
        : 'Copied Agent dispatch command to clipboard!',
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
            resultPath: nextStatus === 'completed' ? t.resultPath ?? t.outputRelativePath : t.resultPath,
            errorMessage: nextStatus === 'pending' ? undefined : t.errorMessage,
            updatedAt: nowIso,
          }
        : t,
    );
    await persistQueue(updated);
    onNotify?.(
      isZh ? `工单状态已更新为 ${nextStatus}` : `Task marked as ${nextStatus}`,
    );
  };

  const handleDeleteTask = async (taskId: string): Promise<void> => {
    const remaining = effectiveQueue.tasks.filter((t) => t.id !== taskId);
    await persistQueue(remaining);
  };

  const handleRetryFailed = async (): Promise<void> => {
    const nowIso = new Date().toISOString();
    const updated = effectiveQueue.tasks.map((t) =>
      t.status === 'failed' || t.status === 'cancelled'
        ? { ...t, status: 'pending' as const, errorMessage: undefined, updatedAt: nowIso }
        : t,
    );
    await persistQueue(updated);
    onNotify?.(isZh ? '已将失败/取消工单重新入队' : 'Retried failed/cancelled tasks');
  };

  const handleClearFinished = async (): Promise<void> => {
    const remaining = effectiveQueue.tasks.filter(
      (t) => t.status !== 'completed' && t.status !== 'cancelled',
    );
    await persistQueue(remaining);
    onNotify?.(isZh ? '已清理已完成与已取消工单' : 'Cleared completed and cancelled tasks');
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
        outputRelativePath: `episodes/${episodeId}/keyframes/${s.id}_kfA_${Date.now()}.png`,
      }));

    if (drafts.length === 0) {
      onNotify?.(
        isZh ? '所有镜头首帧工单已在队列中' : 'All shot keyframe tasks are already queued',
      );
      return;
    }

    setBusyAction('enqueue');
    try {
      const saved = await enqueueTasksApi(projectId, drafts);
      setLocalQueue(saved);
      await onRefreshQueue?.();
      onNotify?.(
        isZh
          ? `已批量派发 ${drafts.length} 条镜头首帧工单`
          : `Enqueued ${drafts.length} shot keyframe tasks`,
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
          ? `已锁定下载夹吸片焦点 ➔ ${selectedShotId}`
          : `Downloads Focus Auto-Ingest armed for ${selectedShotId}`,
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
      onNotify?.(isZh ? '已解除下载夹吸片焦点' : 'Downloads Focus Auto-Ingest disarmed');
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
            ? `扫描完成：自动吸入 ${res.ingestedCount} 条新视频并完成快拆音轨`
            : `Scan complete: ingested ${res.ingestedCount} video(s)`,
        );
      } else {
        onNotify?.(
          isZh
            ? '扫描完成：未发现焦点锁定后新增的完整视频文件'
            : 'Scan complete: no new completed video files found',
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
          ? `已上传 ${uploadedCount} 条视频至 ${targetShotId} 并自动拆离人声/环境音`
          : `Uploaded ${uploadedCount} video(s) to ${targetShotId} with fast stem split`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onNotify?.(isZh ? `上传失败：${msg}` : `Upload failed: ${msg}`);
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
            <Sparkles size={18} color="var(--accent)" />
            <span>
              {isZh
                ? '多宿主零密钥 AI 工单中枢 & 下载夹收件箱'
                : 'Multi-Host Zero-Key Agent Queue & Downloads Inbox'}
            </span>
          </h2>
          <p className="sc-pipeline-hero__desc">
            {isZh
              ? `实时双向同步 projects/${projectId}/agent_queue.json。一键复制“处理工单”指令交给 Antigravity / Claude Code 接单生产，外部落盘瞬间热刷新。`
              : `Live Chokidar sync with projects/${projectId}/agent_queue.json. Copy the 1-click prompt for Antigravity / Claude Code and watch assets hot-reload automatically.`}
          </p>
          <div className="sc-pipeline-stats">
            <span className="sc-badge sc-badge--queued">
              {isZh ? `待处理 ${counts.pending}` : `Pending ${counts.pending}`}
            </span>
            <span className="sc-badge sc-badge--processing">
              {isZh ? `执行中 ${counts.processing}` : `Processing ${counts.processing}`}
            </span>
            <span className="sc-badge sc-badge--ready">
              {isZh ? `已完成 ${counts.completed}` : `Completed ${counts.completed}`}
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
            className="sc-btn sc-btn--primary"
            onClick={() => void handleCopyAgentCommand()}
          >
            <ClipboardCopy size={14} />
            <span>{isZh ? '复制“处理工单”指令' : 'Copy "Process Queue" Prompt'}</span>
          </button>

          <button
            type="button"
            className="sc-btn"
            disabled={busyAction === 'enqueue'}
            onClick={() => void handleBatchEnqueueMissingKeyframes()}
          >
            <Sparkles size={14} />
            <span>{isZh ? '批量补派本集首帧' : 'Queue Episode Keyframes'}</span>
          </button>

          <button
            type="button"
            className="sc-btn"
            onClick={() => {
              void fetchQueue(projectId).then(setLocalQueue);
              void loadAuxState();
            }}
          >
            <RefreshCw size={14} />
            <span>{isZh ? '刷新' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Downloads Focus Auto-Ingest Banner + Manual Dropzone */}
      <div className="sc-ingest-grid">
        <div
          className={`sc-focus-banner${activeFocus ? ' sc-focus-banner--armed' : ''}`}
        >
          <div className="sc-focus-banner__top">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {activeFocus ? <span className="sc-focus-pulse" /> : <Crosshair size={16} />}
              <strong>
                {activeFocus
                  ? isZh
                    ? `焦点自动吸片已锁定：${activeFocus.shotId}`
                    : `Downloads Auto-Ingest Armed: ${activeFocus.shotId}`
                  : isZh
                    ? 'Google Flow 下载夹焦点自动吸片（待命）'
                    : 'Google Flow Downloads Focus Auto-Ingest (Standby)'}
              </strong>
            </div>

            {onOpenSettings ? (
              <button
                type="button"
                className="sc-btn sc-btn--ghost sc-btn--sm"
                onClick={onOpenSettings}
              >
                {isZh ? '修改监听路径' : 'Configure Path'}
              </button>
            ) : null}
          </div>

          <div className="sc-prompt-box" style={{ fontSize: 11.5 }}>
            {isZh
              ? `监听目录：${watchDirDisplay}（严格过滤 .crdownload / .part / .tmp 未完成文件，新 MP4/WebM 落盘后自动归档至 episodes/${episodeId}/flow_inbox/ 并极速拆离人声/环境音轨）`
              : `Watching: ${watchDirDisplay} (ignores .crdownload / .part / .tmp; archives new MP4/WebM into episodes/${episodeId}/flow_inbox/ + runs instant stem split)`}
          </div>

          <div className="sc-focus-controls">
            <select
              className="sc-select"
              value={selectedShotId}
              onChange={(e) => setSelectedShotId(e.target.value)}
            >
              {(localStoryboard?.shots ?? []).map((shot) => (
                <option key={shot.id} value={shot.id}>
                  #{shot.index} · {shot.id} — {shot.title ?? shot.actionSummary.slice(0, 22)}
                </option>
              ))}
            </select>

            <button
              type="button"
              className="sc-btn sc-btn--primary"
              disabled={busyAction === 'focus' || !selectedShotId}
              onClick={() => void handleArmFocus()}
            >
              <Crosshair size={14} />
              <span>{isZh ? '设为吸片焦点' : 'Arm Focus'}</span>
            </button>

            {activeFocus ? (
              <button
                type="button"
                className="sc-btn"
                disabled={busyAction === 'focus'}
                onClick={() => void handleDisarmFocus()}
              >
                <XCircle size={14} />
                <span>{isZh ? '解除焦点' : 'Disarm'}</span>
              </button>
            ) : null}

            <button
              type="button"
              className="sc-btn"
              disabled={busyAction === 'scan'}
              onClick={() => void handleScanNow()}
            >
              <FolderSearch size={14} />
              <span>{isZh ? '立即扫描' : 'Scan Now'}</span>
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
          <Upload size={22} color="var(--accent)" />
          <div className="sc-dropzone__title">
            {busyAction === 'upload'
              ? isZh
                ? '正在归档视频并分离环境音轨...'
                : 'Uploading video & splitting audio stems...'
              : isZh
                ? `手动拖拽 MP4 / WebM 视频回填至 ${activeFocus?.shotId ?? (selectedShotId || '目标镜头')}`
                : `Drop MP4 / WebM video here to backfill ${activeFocus?.shotId ?? (selectedShotId || 'target shot')}`}
          </div>
          <div className="sc-dropzone__hint">
            {isZh
              ? '支持点击选择或直接拖入多条外部生成视频，入库后自动设为当前激活 Take 并生成纯净伴音轨'
              : 'Click or drag local video takes; automatically activates candidate & isolates vocals/ambience'}
          </div>
        </div>
      </div>

      {/* Filter & Batch Maintenance Bar */}
      <div className="sc-queue-toolbar">
        <div className="sc-filter-pills">
          {(
            [
              ['all', isZh ? `全部 (${counts.total})` : `All (${counts.total})`],
              ['pending', isZh ? `待处理 (${counts.pending})` : `Pending (${counts.pending})`],
              [
                'processing',
                isZh ? `处理中 (${counts.processing})` : `Running (${counts.processing})`,
              ],
              [
                'completed',
                isZh ? `已完成 (${counts.completed})` : `Done (${counts.completed})`,
              ],
              ['failed', isZh ? `失败 (${counts.failed})` : `Failed (${counts.failed})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`sc-pill-btn${statusFilter === key ? ' sc-pill-btn--active' : ''}`}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="sc-filter-pills">
          <select
            className="sc-select"
            style={{ width: 'auto', padding: '5px 10px', fontSize: 12 }}
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as CategoryFilter)}
          >
            <option value="all">{isZh ? '全部工单类型' : 'All Task Types'}</option>
            <option value="bible">{isZh ? '剧集圣经资产' : 'Series Bible'}</option>
            <option value="keyframes">{isZh ? '分镜首尾帧 (A/B)' : 'Shot Keyframes'}</option>
            <option value="media_audio">{isZh ? '视频 / 配音 / 分轨' : 'Video & Audio'}</option>
            <option value="script_audit">{isZh ? '剧本拆集 / 连续性审片' : 'Script & Audit'}</option>
          </select>

          {counts.failed > 0 || counts.cancelled > 0 ? (
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() => void handleRetryFailed()}
            >
              <RotateCcw size={13} />
              <span>{isZh ? '重试失败项' : 'Retry Failed'}</span>
            </button>
          ) : null}

          {counts.completed > 0 || counts.cancelled > 0 ? (
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() => void handleClearFinished()}
            >
              <Trash2 size={13} />
              <span>{isZh ? '清理已完结' : 'Clear Finished'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Queue Tasks List */}
      {filteredTasks.length === 0 ? (
        <div className="sc-card">
          <div className="sc-card__body" style={{ alignItems: 'center', padding: '32px 20px' }}>
            <span style={{ color: 'var(--text-secondary)', fontSize: 13.5 }}>
              {isZh
                ? '当前筛选条件下暂无工单。可在【剧集圣经】或【分镜看板】派发 AI 任务，或点击上方“批量补派本集首帧”。'
                : 'No tasks match the current filter. Dispatch tasks from Series Bible / Storyboard or click "Queue Episode Keyframes".'}
            </span>
          </div>
        </div>
      ) : (
        <div className="sc-queue-list">
          {filteredTasks.map((task) => {
            const previewPath = task.resultPath ?? (task.status === 'completed' ? task.outputRelativePath : undefined);
            const isImageOut = Boolean(previewPath && /\.(png|jpg|jpeg|webp|svg)$/i.test(previewPath));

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
                    <span className="sc-badge">{task.type}</span>
                    <strong>{task.title}</strong>
                    <span className="sc-badge">{task.aspectRatio}</span>
                    {task.shotId ? <span className="sc-badge">Shot: {task.shotId}</span> : null}
                  </div>
                  <span className={getStatusBadgeClass(task.status)}>{task.status}</span>
                </div>

                {task.prompt ? <div className="sc-prompt-box">{task.prompt}</div> : null}

                {task.errorMessage ? (
                  <div className="sc-ping-result sc-ping-result--err">{task.errorMessage}</div>
                ) : null}

                {isImageOut && previewPath ? (
                  <div style={{ width: 180 }}>
                    <div className="sc-media-frame">
                      <img src={toMediaUrl(projectId, previewPath)} alt={task.title} />
                    </div>
                  </div>
                ) : null}

                <div className="sc-task-card__meta">
                  <span>
                    {isZh ? '输出路径：' : 'Output: '}
                    <code>
                      projects/{projectId}/{task.outputRelativePath}
                    </code>
                    {task.referenceImages.length > 0
                      ? ` · ${isZh ? '参考图' : 'Refs'}: ${task.referenceImages.length}`
                      : ''}
                  </span>

                  <div className="sc-task-card__actions">
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm"
                      onClick={() => {
                        void navigator.clipboard.writeText(task.prompt);
                        onNotify?.(isZh ? '已复制该工单提示词' : 'Prompt copied');
                      }}
                    >
                      <ClipboardCopy size={12} />
                      <span>{isZh ? '复制词' : 'Copy'}</span>
                    </button>

                    {task.status === 'pending' ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => void handleUpdateTaskStatus(task.id, 'processing')}
                      >
                        <Play size={12} />
                        <span>{isZh ? '标记执行中' : 'Start'}</span>
                      </button>
                    ) : null}

                    {task.status !== 'completed' ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => void handleUpdateTaskStatus(task.id, 'completed')}
                      >
                        <CheckCircle2 size={12} />
                        <span>{isZh ? '标记完成' : 'Complete'}</span>
                      </button>
                    ) : null}

                    {task.status === 'failed' || task.status === 'cancelled' ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => void handleUpdateTaskStatus(task.id, 'pending')}
                      >
                        <RotateCcw size={12} />
                        <span>{isZh ? '重试' : 'Retry'}</span>
                      </button>
                    ) : null}

                    {task.status === 'pending' || task.status === 'processing' ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => void handleUpdateTaskStatus(task.id, 'cancelled')}
                      >
                        <XCircle size={12} />
                        <span>{isZh ? '取消' : 'Cancel'}</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className="sc-btn sc-btn--danger sc-btn--sm"
                      onClick={() => void handleDeleteTask(task.id)}
                    >
                      <Trash2 size={12} />
                    </button>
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
