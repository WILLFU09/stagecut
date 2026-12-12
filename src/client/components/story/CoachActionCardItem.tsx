import {
  AlertCircle,
  Box,
  Check,
  Code2,
  Download,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
  Plug,
  Plus,
  RefreshCw,
  Sparkles,
  Video,
  Wand2,
  X,
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  CoachStepActionCard,
  GeminiBridgeStatus,
  GeminiCoachSession,
  SeriesBible,
  Storyboard,
} from '../../../shared/types';
import { toMediaUrl } from '../../api';
import { useI18n } from '../../i18n';
import type { WorkspaceTab } from '../HeaderBar';
import { useImageZoom } from '../ImageZoomLightbox';
import { AccessibleCopyButton } from './GeminiBridgeModal';
import { CandidatePickerStrip } from './InteractiveStationWidgets';
import {
  getAgentHostName,
  hasAgentChatHost,
  openLocalProjectFolderApi,
} from './storyApi';
import {
  collectAllProjectMasterReferences,
  formatCoachActionArchivePath,
  resolveAutoReferenceItems,
  resolveShotForCoachAction,
  type ResolvedReferenceItem,
  type StageBlockoutOption,
} from './storyHelpers';

export interface CoachActionCardItemProps {
  projectId: string;
  episodeId: string;
  stepNumber: number;
  action: CoachStepActionCard;
  bridgeStatus: GeminiBridgeStatus | null;
  bible: SeriesBible;
  storyboard: Storyboard | null;
  availableBlockouts: readonly StageBlockoutOption[];
  isRunning: boolean;
  isBatchHighlighted?: boolean;
  onExecuteFlowImage: (
    action: CoachStepActionCard,
    promptOverride: string,
    referencePaths: string[],
  ) => Promise<void>;
  onExecuteAntigravityImage: (
    action: CoachStepActionCard,
    promptOverride: string,
    referencePaths: string[],
  ) => void;
  onPullFlowImage: (action: CoachStepActionCard) => Promise<void>;
  onResetAction: (action: CoachStepActionCard) => Promise<void>;
  onExecuteImage: (
    action: CoachStepActionCard,
    promptOverride: string,
    referencePaths: string[],
  ) => Promise<void>;
  onExecuteFlow: (action: CoachStepActionCard) => Promise<void>;
  onCandidateSelected: (nextSession: GeminiCoachSession | null) => void;
  onOpenBridgeModal: () => void;
  onJumpToTab: (tab: WorkspaceTab) => void;
  onNotify: (msg: string) => void;
}

export const CoachActionCardItem: React.FC<CoachActionCardItemProps> = ({
  projectId,
  episodeId,
  stepNumber,
  action,
  bridgeStatus,
  bible,
  storyboard,
  availableBlockouts,
  isRunning,
  isBatchHighlighted = false,
  onExecuteFlowImage,
  onExecuteAntigravityImage,
  onPullFlowImage,
  onResetAction,
  onExecuteImage,
  onExecuteFlow,
  onCandidateSelected,
  onOpenBridgeModal,
  onJumpToTab,
  onNotify,
}) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';
  const { openImageZoom } = useImageZoom();

  const [promptDraft, setPromptDraft] = useState<string>(action.promptOrCode);
  const [promptOpen, setPromptOpen] = useState<boolean>(false);
  const [customRefPaths, setCustomRefPaths] = useState<string[] | null>(null);
  const [refPickerOpen, setRefPickerOpen] = useState<boolean>(false);

  useEffect(() => {
    setPromptDraft(action.promptOrCode);
  }, [projectId, episodeId, action.id, action.promptOrCode]);

  useEffect(() => {
    setCustomRefPaths(null);
    setRefPickerOpen(false);
  }, [projectId, episodeId, action.id]);

  const archivePath = formatCoachActionArchivePath(action);
  const defaultAutoRefItems = useMemo(
    () => resolveAutoReferenceItems({ action, bible, storyboard, maxCount: 6 }),
    [action, bible, storyboard],
  );
  const allProjectMasters = useMemo(
    () => collectAllProjectMasterReferences({ bible, storyboard, action }),
    [action, bible, storyboard],
  );
  const masterLabelByPath = useMemo(() => {
    const map = new Map<string, ResolvedReferenceItem>();
    for (const item of allProjectMasters) map.set(item.path, item);
    for (const item of defaultAutoRefItems) {
      if (!map.has(item.path)) map.set(item.path, item);
    }
    return map;
  }, [allProjectMasters, defaultAutoRefItems]);

  const activeRefItems = useMemo<ResolvedReferenceItem[]>(() => {
    if (customRefPaths === null) return defaultAutoRefItems;
    return customRefPaths.map((p) => {
      const known = masterLabelByPath.get(p);
      if (known) return known;
      const name = p.split('/').pop() ?? p;
      return { path: p, kind: 'custom', labelZh: name, labelEn: name };
    });
  }, [customRefPaths, defaultAutoRefItems, masterLabelByPath]);

  const activeRefPaths = useMemo(
    () => activeRefItems.map((item) => item.path),
    [activeRefItems],
  );

  const availableAddableMasters = useMemo(
    () => allProjectMasters.filter((m) => !activeRefPaths.includes(m.path)),
    [allProjectMasters, activeRefPaths],
  );

  const handleRemoveRefPath = (targetPath: string): void => {
    setCustomRefPaths((prev) => {
      const base = prev ?? defaultAutoRefItems.map((i) => i.path);
      return base.filter((p) => p !== targetPath);
    });
  };

  const handleAddRefPath = (targetPath: string): void => {
    setCustomRefPaths((prev) => {
      const base = prev ?? defaultAutoRefItems.map((i) => i.path);
      if (base.includes(targetPath) || base.length >= 6) return base;
      return [...base, targetPath];
    });
  };

  const isKeyframeRole =
    action.targetRole === 'shot_keyframe_a' || action.targetRole === 'shot_keyframe_b';

  const matchedShot = useMemo(
    () => (isKeyframeRole || action.kind === 'flow_video' ? resolveShotForCoachAction(action, storyboard) : null),
    [action, isKeyframeRole, storyboard],
  );

  // Shot-specific 3D blockout matching this exact frame slot (A or B)
  const shotSpecificBlockoutPath = useMemo(() => {
    if (!isKeyframeRole || !matchedShot) return undefined;
    const wantSlotB = action.targetRole === 'shot_keyframe_b';
    return wantSlotB
      ? matchedShot.blockoutBPath ?? matchedShot.blockoutAPath
      : matchedShot.blockoutAPath ?? matchedShot.blockoutBPath;
  }, [action.targetRole, isKeyframeRole, matchedShot]);

  const defaultBlockoutPaths = useMemo(() => {
    if (shotSpecificBlockoutPath) return [shotSpecificBlockoutPath];
    return availableBlockouts[0] ? [availableBlockouts[0].path] : [];
  }, [availableBlockouts, shotSpecificBlockoutPath]);

  const userToggledBlockoutRef = useRef<boolean>(false);
  const prevShotBlockoutRef = useRef<string | undefined>(shotSpecificBlockoutPath);
  const prevDefaultFirstBlockoutRef = useRef<string | undefined>(defaultBlockoutPaths[0]);
  const latestShotBlockoutRef = useRef<string | undefined>(shotSpecificBlockoutPath);
  const latestDefaultBlockoutsRef = useRef<string[]>(defaultBlockoutPaths);
  latestShotBlockoutRef.current = shotSpecificBlockoutPath;
  latestDefaultBlockoutsRef.current = defaultBlockoutPaths;
  const [attach3dBlockout, setAttach3dBlockout] = useState<boolean>(() =>
    Boolean(shotSpecificBlockoutPath),
  );
  const [selectedBlockouts, setSelectedBlockouts] = useState<string[]>(defaultBlockoutPaths);

  useEffect(() => {
    const initialShotPath = latestShotBlockoutRef.current;
    const initialDefaults = latestDefaultBlockoutsRef.current;
    userToggledBlockoutRef.current = false;
    prevShotBlockoutRef.current = initialShotPath;
    prevDefaultFirstBlockoutRef.current = initialDefaults[0];
    setAttach3dBlockout(Boolean(initialShotPath));
    setSelectedBlockouts(initialDefaults);
  }, [projectId, episodeId, action.id]);

  // Auto-enable and mount this shot's 3D blockout ONLY when a new shot blockout arrives or changes.
  useEffect(() => {
    const prevShotPath = prevShotBlockoutRef.current;
    prevShotBlockoutRef.current = shotSpecificBlockoutPath;
    if (shotSpecificBlockoutPath && shotSpecificBlockoutPath !== prevShotPath) {
      setSelectedBlockouts((prev) =>
        prev.includes(shotSpecificBlockoutPath) ? prev : [shotSpecificBlockoutPath, ...prev],
      );
      if (!userToggledBlockoutRef.current) {
        setAttach3dBlockout(true);
      }
      return;
    }

    const prevDefaultFirst = prevDefaultFirstBlockoutRef.current;
    prevDefaultFirstBlockoutRef.current = defaultBlockoutPaths[0];
    if (!shotSpecificBlockoutPath && !prevDefaultFirst && defaultBlockoutPaths.length > 0) {
      setSelectedBlockouts((prev) => (prev.length > 0 ? prev : defaultBlockoutPaths));
    }
  }, [shotSpecificBlockoutPath, defaultBlockoutPaths]);

  const isDone = action.status === 'done' && Boolean(action.resultRelativePath);
  const isBusy = isRunning || action.status === 'running';
  const connected = Boolean(bridgeStatus?.connected);
  const loggedIn = Boolean(bridgeStatus?.geminiLoggedIn);

  const handleToggleBlockoutItem = (pathValue: string): void => {
    setSelectedBlockouts((prev) =>
      prev.includes(pathValue) ? prev.filter((p) => p !== pathValue) : [...prev, pathValue],
    );
  };

  if (action.kind === 'gemini_image' || action.kind === 'flow_image') {
    const uniqueSelectedBlockouts = attach3dBlockout
      ? Array.from(new Set(selectedBlockouts)).slice(0, 6)
      : [];
    const remainingAutoBudget = Math.max(0, 6 - uniqueSelectedBlockouts.length);
    const trimmedAutoRefs = activeRefPaths
      .filter((p) => !uniqueSelectedBlockouts.includes(p))
      .slice(0, remainingAutoBudget);
    const effectiveRefs =
      uniqueSelectedBlockouts.length > 0
        ? [...trimmedAutoRefs, ...uniqueSelectedBlockouts]
        : activeRefPaths.slice(0, 6);
    const supportsMasterRefs = isKeyframeRole || action.targetRole === 'character_grid';
    const refGallery = activeRefItems.map((item) => ({
      url: toMediaUrl(projectId, item.path),
      title: isZh ? item.labelZh : item.labelEn,
      subtitle: item.path.split('/').pop() ?? item.path,
    }));

    return (
      <article
        className={`sc-coach-action-card${isDone ? ' sc-coach-action-card--done' : ''}${
          isBatchHighlighted ? ' sc-coach-action-card--batch-active' : ''
        }`}
      >
        <div className="sc-coach-action-card__head">
          <div className="sc-coach-action-card__title-group">
            <ImageIcon
              size={15}
              strokeWidth={1.75}
              aria-hidden="true"
              className="sc-coach-action-card__icon"
            />
            <div style={{ minWidth: 0 }}>
              <h4 className="sc-coach-action-card__title">{action.title}</h4>
              {archivePath ? (
                <code className="sc-coach-action-card__path">{archivePath}</code>
              ) : null}
            </div>
          </div>

          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span
              className={`sc-badge${
                isDone ? ' sc-badge--ready' : isBusy ? ' sc-badge--queued' : ''
              }`}
            >
              {isDone ? (
                <>
                  <Check size={11} strokeWidth={1.75} aria-hidden="true" />
                  <span>{isZh ? '已归档同步' : 'Archived & Synced'}</span>
                </>
              ) : isBusy ? (
                <>
                  <RefreshCw
                    size={11}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="sc-icon-spin"
                  />
                  <span>{isZh ? '外联生图中…' : 'Generating…'}</span>
                </>
              ) : (
                <span>{isZh ? `Step ${stepNumber} 待出图` : 'Ready to Generate'}</span>
              )}
            </span>
            {isBusy ? (
              <button
                type="button"
                className="sc-btn sc-btn--ghost sc-btn--sm"
                onClick={() => void onResetAction(action)}
                title={isZh ? '立即重置该卡片的等待状态' : 'Reset busy state'}
              >
                <span>{isZh ? '取消重置' : 'Reset'}</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Auto-mounted Reference Assets (Visual Thumbnail Tray with Zoom & Per-Shot Override) */}
        {activeRefItems.length > 0 || (supportsMasterRefs && allProjectMasters.length > 0) ? (
          <div className="sc-coach-ref-tray">
            <div className="sc-coach-ref-row__head">
              <span className="sc-coach-ref-row__label">
                {isZh
                  ? `挂载母版参考（${activeRefItems.length} 张，点缩略图可放大核验）：`
                  : `Attached Masters (${activeRefItems.length}, click to inspect):`}
              </span>
              <div className="sc-coach-ref-row__controls">
                {customRefPaths !== null ? (
                  <button
                    type="button"
                    className="sc-coach-inline-link"
                    onClick={() => {
                      setCustomRefPaths(null);
                      setRefPickerOpen(false);
                    }}
                  >
                    {isZh ? '恢复本镜默认' : 'Reset Default'}
                  </button>
                ) : null}
                {supportsMasterRefs && availableAddableMasters.length > 0 && activeRefItems.length < 6 ? (
                  <button
                    type="button"
                    className="sc-coach-ref-add-btn"
                    onClick={() => setRefPickerOpen((v) => !v)}
                    aria-expanded={refPickerOpen}
                  >
                    <Plus size={12} strokeWidth={2} aria-hidden="true" />
                    <span>{isZh ? '增补母版' : 'Add Master'}</span>
                  </button>
                ) : null}
                {supportsMasterRefs ? (
                  <button
                    type="button"
                    className="sc-coach-ref-add-btn"
                    onClick={() => {
                      void openLocalProjectFolderApi(projectId, '02_角色与场景母版').catch((err) => {
                        onNotify(err instanceof Error ? err.message : String(err));
                      });
                    }}
                    title={
                      isZh
                        ? '打开本地 02_角色与场景母版 文件夹，方便随时手动拖图进 Flow'
                        : 'Open local masters folder for manual drag-and-drop into Flow'
                    }
                  >
                    <FolderOpen size={12} strokeWidth={1.85} aria-hidden="true" />
                    <span>{isZh ? '打开母版夹' : 'Open Folder'}</span>
                  </button>
                ) : null}
              </div>
            </div>

            {activeRefItems.length > 0 ? (
              <div className="sc-coach-ref-row__chips">
                {activeRefItems.map((item, refIdx) => {
                  const label = isZh ? item.labelZh : item.labelEn;
                  const fileName = item.path.split('/').pop() ?? item.path;
                  return (
                    <div key={item.path} className="sc-coach-ref-chip">
                      <button
                        type="button"
                        className="sc-coach-ref-chip__preview"
                        onClick={() =>
                          openImageZoom({
                            items: refGallery,
                            initialIndex: refIdx,
                          })
                        }
                        title={
                          isZh
                            ? `点击放大核验：${label}（${fileName}）`
                            : `Click to inspect: ${label} (${fileName})`
                        }
                      >
                        <img
                          src={toMediaUrl(projectId, item.path)}
                          alt={label}
                          className="sc-coach-ref-chip__thumb"
                          loading="lazy"
                        />
                        <span className="sc-coach-ref-chip__label">{label}</span>
                      </button>
                      <button
                        type="button"
                        className="sc-coach-ref-chip__remove"
                        onClick={() => handleRemoveRefPath(item.path)}
                        aria-label={isZh ? `从本镜移除 ${label}` : `Remove ${label}`}
                        title={isZh ? `从本镜移除 ${label}` : `Remove ${label}`}
                      >
                        <X size={11} strokeWidth={2} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="sc-coach-ref-empty">
                {isZh
                  ? '本镜已清空参考图，将纯文本直出（可点右上角「增补母版」或「恢复本镜默认」）。'
                  : 'No reference images attached for this shot (click Add Master or Reset Default).'}
              </div>
            )}

            {refPickerOpen && availableAddableMasters.length > 0 ? (
              <div className="sc-coach-ref-picker">
                <span className="sc-coach-ref-picker__hint">
                  {isZh ? '点击追加到本镜参考（最多 6 张）：' : 'Click to attach (max 6):'}
                </span>
                <div className="sc-coach-ref-row__chips">
                  {availableAddableMasters.map((item) => {
                    const label = isZh ? item.labelZh : item.labelEn;
                    return (
                      <button
                        key={item.path}
                        type="button"
                        className="sc-coach-ref-chip sc-coach-ref-chip--addable"
                        onClick={() => handleAddRefPath(item.path)}
                      >
                        <img
                          src={toMediaUrl(projectId, item.path)}
                          alt={label}
                          className="sc-coach-ref-chip__thumb"
                          loading="lazy"
                        />
                        <span className="sc-coach-ref-chip__label">+ {label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Smart 3D Stage Blockout Switch: auto-attached when this shot's blockout exists */}
        {availableBlockouts.length > 0 ? (
          <div className="sc-coach-blockout-opt">
            <label className="sc-coach-checkbox">
              <input
                type="checkbox"
                checked={attach3dBlockout}
                onChange={(e) => {
                  userToggledBlockoutRef.current = true;
                  setAttach3dBlockout(e.target.checked);
                }}
              />
              <span>
                {shotSpecificBlockoutPath
                  ? isZh
                    ? '已自动挂载本镜 3D 防跳轴构图草图（可随时取消）'
                    : 'Auto-attached this shot’s 3D 180°-safe blockout PNG (uncheck to skip)'
                  : isZh
                    ? '可选：附带 3D 导演台防跳轴草图一起生图'
                    : 'Optional: Attach 3D Stage 180°-safe blockout PNG'}
              </span>
            </label>

            {attach3dBlockout ? (
              <div className="sc-coach-blockout-choices">
                {availableBlockouts.map((blk) => {
                  const checked = selectedBlockouts.includes(blk.path);
                  return (
                    <label key={blk.path} className="sc-coach-blockout-pill">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggleBlockoutItem(blk.path)}
                      />
                      <span>
                        {blk.shotLabel} · Frame {blk.slot}
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : isKeyframeRole ? (
          <div className="sc-coach-blockout-quiet">
            <Box size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {isZh ? '想严格锁住 180° 轴线与景别？' : 'Want strict 180° axis & framing lock?'}
            </span>
            <button
              type="button"
              className="sc-coach-inline-link"
              onClick={() => onJumpToTab('stage3d')}
            >
              {isZh ? '去 3D 导演台一键批量出草图' : 'Batch export blockouts in 3D Stage'}
            </button>
          </div>
        ) : null}

        {/* Expandable Editable Prompt */}
        <details
          className="sc-disclosure"
          open={promptOpen}
          onToggle={(e) => setPromptOpen(e.currentTarget.open)}
        >
          <summary>
            {isZh ? '查看 / 微调英文生图提示词' : 'Inspect / Fine-Tune Image Prompt'}
          </summary>
          <div className="sc-coach-prompt-edit">
            <textarea
              className="sc-textarea"
              rows={3}
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
            />
            <div className="sc-coach-prompt-edit__bar">
              <AccessibleCopyButton
                text={promptDraft}
                label={isZh ? '复制生图 Prompt' : 'Copy Prompt'}
                copiedLabel={isZh ? '已复制' : 'Copied'}
                statusPosition="right"
                onCopied={() =>
                  onNotify(isZh ? '已复制英文生图提示词' : 'Image prompt copied')
                }
              />
            </div>
          </div>
        </details>

        {/* Disconnected helper strip */}
        {!connected ? (
          <div className="sc-coach-offline-hint">
            <AlertCircle size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {isZh
                ? '网页 Gemini 扩展尚未联机，可点击右侧 10 秒连接扩展直出，或复制提示词手动生图。'
                : 'Gemini bridge extension offline — connect in 10s or copy prompt manually.'}
            </span>
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={onOpenBridgeModal}
            >
              <Plug size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>{isZh ? '10 秒连接扩展' : 'Connect Extension'}</span>
            </button>
          </div>
        ) : null}

        {/* Action CTA Row */}
        <div className="sc-coach-action-card__footer">
          <button
            type="button"
            className="sc-btn sc-btn--primary"
            disabled={isBusy}
            onClick={() => void onExecuteFlowImage(action, promptDraft, effectiveRefs)}
          >
            {isBusy ? (
              <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" className="sc-icon-spin" />
            ) : (
              <Sparkles size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {isBusy
                ? isZh
                  ? '后台生成候选中…'
                  : 'Generating Candidates…'
                : isZh
                  ? '🎨 让 Google Flow 生图供我选'
                  : 'Generate Candidates in Flow'}
            </span>
          </button>

          {hasAgentChatHost() ? (
            <button
              type="button"
              className="sc-btn"
              disabled={isBusy}
              onClick={() => onExecuteAntigravityImage(action, promptDraft, effectiveRefs)}
              title={(() => {
                const hostLabel = getAgentHostName() ?? 'AI';
                return isZh
                  ? `无需外部浏览器，直接派发给 ${hostLabel} 生图工具生成落盘`
                  : `Generate directly via ${hostLabel} built-in image tool`;
              })()}
            >
              <Wand2 size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>
                {(() => {
                  const hostLabel = getAgentHostName() ?? 'AI';
                  return isZh ? `⚡ ${hostLabel} 直出` : `${hostLabel} Gen`;
                })()}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            className="sc-btn"
            onClick={() => void onPullFlowImage(action)}
            title={
              isZh
                ? '从已打开的 flow.google.com 标签页一键吸取新生成的多张候选图片'
                : 'Pull newly rendered candidate images from open Flow tab'
            }
          >
            <Download size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{isZh ? '⚡ 吸取 Flow 新图' : 'Pull from Flow'}</span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--ghost"
            disabled={isBusy}
            onClick={() => void onExecuteImage(action, promptDraft, effectiveRefs)}
          >
            <span>
              {connected && !loggedIn
                ? isZh
                  ? '登录 Gemini 生图'
                  : 'Gemini Sign-In'
                : isZh
                  ? 'Gemini 生图'
                  : 'Via Gemini'}
            </span>
          </button>

          <AccessibleCopyButton
            text={promptDraft}
            label={isZh ? '复制 Prompt' : 'Copy Prompt'}
            copiedLabel={isZh ? '已复制' : 'Copied'}
            statusPosition="right"
            onCopied={() => onNotify(isZh ? '已复制 Prompt' : 'Prompt copied')}
          />
        </div>

        {/* Multi-Candidate Contact Sheet Lightbox */}
        <CandidatePickerStrip
          projectId={projectId}
          episodeId={episodeId}
          stepNumber={stepNumber}
          action={action}
          bible={bible}
          storyboard={storyboard}
          isZh={isZh}
          onSelected={onCandidateSelected}
          onNotify={onNotify}
        />
      </article>
    );
  }

  if (action.kind === 'flow_video') {
    const hasVideo = Boolean(matchedShot && matchedShot.videoCandidates.length > 0);
    const hasKfA = Boolean(matchedShot && matchedShot.keyframeACandidates.length > 0);
    const hasKfB = Boolean(matchedShot && matchedShot.keyframeBCandidates.length > 0);
    const needsKfB = matchedShot?.interpolationMode === 'start_end';
    const framesReady = hasKfA && (!needsKfB || hasKfB);

    return (
      <article
        className={`sc-coach-action-card${hasVideo ? ' sc-coach-action-card--done' : ''}${
          isBatchHighlighted ? ' sc-coach-action-card--batch-active' : ''
        }`}
      >
        <div className="sc-coach-action-card__head">
          <div className="sc-coach-action-card__title-group">
            <Video
              size={15}
              strokeWidth={1.75}
              aria-hidden="true"
              className="sc-coach-action-card__icon"
            />
            <div style={{ minWidth: 0 }}>
              <h4 className="sc-coach-action-card__title">{action.title}</h4>
              {archivePath ? (
                <code className="sc-coach-action-card__path">{archivePath}</code>
              ) : null}
            </div>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {matchedShot ? (
              <span className="sc-badge sc-badge--optical">
                #{String(matchedShot.index).padStart(2, '0')} · {matchedShot.shotSize}{' '}
                {matchedShot.focalLengthMm}mm
              </span>
            ) : null}
            <span
              className={`sc-badge${
                hasVideo ? ' sc-badge--ready' : framesReady ? ' sc-badge--queued' : ''
              }`}
            >
              {hasVideo
                ? isZh
                  ? `✓ 已有 ${matchedShot!.videoCandidates.length} 条原片`
                  : `✓ ${matchedShot!.videoCandidates.length} take(s)`
                : framesReady
                  ? isZh
                    ? '首尾帧已备齐'
                    : 'Frames Ready'
                  : hasKfA
                    ? isZh
                      ? '仅首帧 A 就绪'
                      : 'Frame A Ready'
                    : isZh
                      ? '待补关键帧'
                      : 'Needs Keyframes'}
            </span>
          </div>
        </div>

        <pre className="sc-coach-code-snippet">{action.promptOrCode}</pre>

        <div className="sc-coach-action-card__footer">
          <button
            type="button"
            className="sc-btn sc-btn--primary"
            disabled={isBusy}
            onClick={() => void onExecuteFlow(action)}
          >
            {isBusy ? (
              <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" className="sc-icon-spin" />
            ) : (
              <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {isBusy
                ? isZh
                  ? '正在派发 Veo 3.1 实拍…'
                  : 'Dispatching to Veo 3.1…'
                : isZh
                  ? '🎬 送 Google Flow (flow.google.com) 挂载首尾帧生视频'
                  : 'Send to Google Flow (flow.google.com) & Auto-Ingest'}
            </span>
          </button>

          <AccessibleCopyButton
            text={action.promptOrCode}
            label={isZh ? '仅复制运镜词' : 'Copy Veo Prompt'}
            copiedLabel={isZh ? '已复制' : 'Copied'}
            statusPosition="right"
            onCopied={() =>
              onNotify(isZh ? '已复制 Veo 3.1 五层运镜词' : 'Veo 3.1 prompt copied')
            }
          />
        </div>
      </article>
    );
  }

  // colab_code | copy_prompt
  return (
    <article className="sc-coach-action-card">
      <div className="sc-coach-action-card__head">
        <div className="sc-coach-action-card__title-group">
          <Code2
            size={15}
            strokeWidth={1.75}
            aria-hidden="true"
            className="sc-coach-action-card__icon"
          />
          <h4 className="sc-coach-action-card__title">{action.title}</h4>
        </div>
        <AccessibleCopyButton
          text={action.promptOrCode}
          label={
            action.kind === 'colab_code'
              ? isZh
                ? '复制脚本'
                : 'Copy Script'
              : isZh
                ? '一键复制'
                : 'Copy'
          }
          copiedLabel={isZh ? '已复制' : 'Copied'}
          statusPosition="left"
          onCopied={() => onNotify(isZh ? '已复制到剪贴板' : 'Copied to clipboard')}
        />
      </div>

      {action.kind === 'colab_code' ? (
        <details>
          <summary>{isZh ? '查看 Colab 脚本' : 'View Colab script'}</summary>
          <pre className="sc-coach-code-snippet">{action.promptOrCode}</pre>
        </details>
      ) : (
        <pre className="sc-coach-code-snippet">{action.promptOrCode}</pre>
      )}
    </article>
  );
};
