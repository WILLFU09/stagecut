import {
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  Copy,
  Layers,
  Mic,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Volume2,
  Wand2,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import {
  ASPECT_SPECS,
  EDGE_TTS_VOICE_OPTIONS,
  FOCAL_LENGTH_OPTIONS,
  ROOM_PRESETS,
} from '../../../shared/presets';
import type {
  AspectRatio,
  CameraPresetType,
  FocalLengthMm,
  InterpolationMode,
  MediaCandidate,
  SeriesBible,
  ShotItem,
  ShotSize,
  StageLayout,
  VideoCandidate,
} from '../../../shared/types';
import {
  fetchStageLayout,
  saveStageLayoutApi,
  toMediaUrl,
  uploadAssetApi,
} from '../../api';
import { useI18n } from '../../i18n';
import { useImageZoom } from '../ImageZoomLightbox';
import { ModalDialog } from '../ModalDialog';
import { CandidateSlotStrip, type CandidateSlotKind } from './CandidateSlotStrip';
import {
  splitShotStemsApi,
  synthesizeShotTtsApi,
  type StemSplitRequestMode,
} from './m2Api';
import {
  formatAuditCategoryLabel,
  formatCameraPresetLabel,
  formatShotSizeLabel,
  useM2I18n,
} from './m2I18n';
import {
  buildVeoPrompt,
  runLocalContinuityCheck,
  type BatchShotTaskType,
} from './promptBuilder';

export type CabinTab = 'params' | 'candidates' | 'stage3d' | 'audio_audit';

type ActiveCabinSection = 'stage3d' | 'candidates' | 'audio_prompt';

export interface Stage3DRenderContext {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  bible: SeriesBible;
  shot: ShotItem;
  stageLayout: StageLayout;
  onSaveStageLayout: (next: StageLayout) => Promise<void>;
  onUpdateShot: (next: ShotItem) => Promise<void>;
  onNotify?: (msg: string) => void;
}

export interface ShotRefinementCabinProps {
  open: boolean;
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  stylePrompt?: string;
  bible: SeriesBible;
  shot: ShotItem | null;
  stageLayout?: StageLayout | null;
  initialTab?: CabinTab;
  onClose: () => void;
  onUpdateShot: (next: ShotItem) => Promise<void>;
  onSaveStageLayout?: (next: StageLayout) => Promise<void>;
  onShootInFlow?: (shot: ShotItem) => Promise<void>;
  onQueueShotTask?: (shot: ShotItem, taskType: BatchShotTaskType) => Promise<void>;
  onJumpToWorkspaceStage3d?: (sceneId: string, shotId: string) => void;
  renderStage3D?: (ctx: Stage3DRenderContext) => React.ReactNode;
  onNotify?: (msg: string) => void;
}

const SHOT_SIZE_LIST: readonly ShotSize[] = ['EWS', 'WS', 'MS', 'MCU', 'CU', 'ECU'];

const CAMERA_PRESET_OPTIONS: readonly CameraPresetType[] = [
  'master',
  'ots_a',
  'ots_b',
  'closeup_a',
  'closeup_b',
  'low_angle',
  'high_angle',
  'tracking',
  'custom',
];

function resolveCabinSection(
  rawTab: CabinTab | undefined,
  hasStage3D: boolean,
): ActiveCabinSection {
  if (!rawTab) {
    return hasStage3D ? 'stage3d' : 'candidates';
  }
  if (rawTab === 'stage3d') return 'stage3d';
  if (rawTab === 'candidates') return 'candidates';
  return 'audio_prompt';
}

function makeCandidateId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

async function copyTextInline(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  document.execCommand('copy');
  document.body.removeChild(area);
}

async function probeVideoDurationBrowser(url: string): Promise<number> {
  return new Promise<number>((resolve) => {
    const vid = document.createElement('video');
    vid.preload = 'metadata';
    const cleanup = (dur: number): void => {
      vid.removeAttribute('src');
      vid.load();
      resolve(dur);
    };
    vid.onloadedmetadata = () => {
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 4.0;
      cleanup(Math.round(dur * 10) / 10);
    };
    vid.onerror = () => cleanup(4.0);
    vid.src = url;
  });
}

export const ShotRefinementCabin: React.FC<ShotRefinementCabinProps> = ({
  open,
  projectId,
  episodeId,
  aspectRatio,
  stylePrompt,
  bible,
  shot,
  stageLayout,
  initialTab,
  onClose,
  onUpdateShot,
  onSaveStageLayout,
  onShootInFlow,
  onQueueShotTask,
  onJumpToWorkspaceStage3d,
  renderStage3D,
  onNotify,
}) => {
  const { t } = useI18n();
  const { lang, m2t } = useM2I18n();
  const { openSingleImage } = useImageZoom();
  const aspectSpec = ASPECT_SPECS[aspectRatio];

  const hasStage3D = Boolean(renderStage3D);
  const [section, setSection] = useState<ActiveCabinSection>(() =>
    resolveCabinSection(initialTab, hasStage3D),
  );
  const [draft, setDraft] = useState<ShotItem | null>(shot);
  const draftRef = useRef<ShotItem | null>(shot);
  draftRef.current = draft;
  const [localLayout, setLocalLayout] = useState<StageLayout | null>(stageLayout ?? null);
  const [ttsVoice, setTtsVoice] = useState<string>('zh-CN-YunxiNeural');
  const [stemMode, setStemMode] = useState<StemSplitRequestMode>('auto');
  const [ttsBusy, setTtsBusy] = useState(false);
  const [stemsBusy, setStemsBusy] = useState(false);

  // Tactile inline `✓` confirmation states (Rule 5)
  const [feedbackKey, setFeedbackKey] = useState<
    'tts' | 'stems' | 'copy_prompt' | 'rebuild' | 'flow' | 'save' | 'audit' | 'agent_audit' | null
  >(null);
  const feedbackTimerRef = useRef<number | null>(null);

  const flashFeedback = (
    key: 'tts' | 'stems' | 'copy_prompt' | 'rebuild' | 'flow' | 'save' | 'audit' | 'agent_audit',
  ): void => {
    setFeedbackKey(key);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedbackKey(null);
    }, 2200);
  };

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (open) {
      setSection(resolveCabinSection(initialTab, hasStage3D));
      setFeedbackKey(null);
    }
  }, [open, initialTab, hasStage3D]);

  useEffect(() => {
    setDraft(shot);
    if (shot?.speakerCharacterId) {
      const speaker = bible.characters.find((c) => c.id === shot.speakerCharacterId);
      if (speaker?.defaultVoice) {
        setTtsVoice(speaker.defaultVoice);
      }
    }
  }, [shot, bible.characters]);

  // Ensure scene StageLayout is loaded when user views 3D stage or runs continuity check
  useEffect(() => {
    if (!open || !shot) return;
    if (stageLayout && stageLayout.sceneId === shot.sceneId) {
      setLocalLayout(stageLayout);
      return;
    }
    let cancelled = false;
    void fetchStageLayout(projectId, episodeId, shot.sceneId)
      .then((loaded) => {
        if (!cancelled) setLocalLayout(loaded);
      })
      .catch(() => {
        // Ignore fetch fallback errors
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId, episodeId, shot, stageLayout]);

  if (!shot || !draft) {
    return (
      <ModalDialog open={false} title="" onClose={onClose}>
        {null}
      </ModalDialog>
    );
  }

  const persistNext = async (next: ShotItem): Promise<void> => {
    const prev = draftRef.current;
    draftRef.current = next;
    setDraft(next);
    try {
      await onUpdateShot(next);
    } catch (err) {
      draftRef.current = prev;
      setDraft(prev);
      throw err;
    }
  };

  const handleSaveChanges = async (): Promise<void> => {
    await onUpdateShot(draft);
    flashFeedback('save');
    onNotify?.(m2t('toastStoryboardSaved'));
  };

  const handleSaveStageLayoutUnified = async (nextLayout: StageLayout): Promise<void> => {
    setLocalLayout(nextLayout);
    if (onSaveStageLayout) {
      await onSaveStageLayout(nextLayout);
    } else {
      await saveStageLayoutApi(projectId, episodeId, draft.sceneId, nextLayout);
    }
  };

  const activeVideo =
    draft.videoCandidates.find((v) => v.id === draft.activeVideoId) ?? draft.videoCandidates[0];

  const handleToggleCharacter = (charId: string): void => {
    const exists = draft.characterIds.includes(charId);
    const nextIds = exists
      ? draft.characterIds.filter((id) => id !== charId)
      : [...draft.characterIds, charId];
    const nextVariantMap = { ...draft.variantMap };
    if (!exists) {
      const ch = bible.characters.find((c) => c.id === charId);
      if (ch?.variants[0]) {
        nextVariantMap[charId] = ch.variants[0].id;
      }
    }
    setDraft({
      ...draft,
      characterIds: nextIds,
      variantMap: nextVariantMap,
    });
  };

  const handleToggleProp = (propId: string): void => {
    const exists = draft.propIds.includes(propId);
    const nextProps = exists
      ? draft.propIds.filter((id) => id !== propId)
      : [...draft.propIds, propId];
    setDraft({ ...draft, propIds: nextProps });
  };

  const handleRebuildPrompt = (): void => {
    const rebuilt = buildVeoPrompt(draft, bible, aspectRatio, stylePrompt);
    setDraft({ ...draft, veoPrompt: rebuilt });
    flashFeedback('rebuild');
  };

  const handleCopyPrompt = async (): Promise<void> => {
    const text = draft.veoPrompt.trim() || buildVeoPrompt(draft, bible, aspectRatio, stylePrompt);
    await copyTextInline(text);
    flashFeedback('copy_prompt');
  };

  const handleFooterShootInFlow = async (): Promise<void> => {
    if (!onShootInFlow) return;
    await onShootInFlow(draft);
    flashFeedback('flow');
  };

  const handleUploadCandidate = async (slot: CandidateSlotKind, file: File): Promise<void> => {
    const category = slot === 'video' ? 'videos' : 'keyframes';
    const uploaded = await uploadAssetApi(projectId, file, category, episodeId);
    const nowIso = new Date().toISOString();

    if (slot === 'video') {
      const dur = await probeVideoDurationBrowser(uploaded.mediaUrl);
      const newVid: VideoCandidate = {
        id: makeCandidateId('vid'),
        path: uploaded.relativePath,
        source: 'upload',
        durationSec: dur,
        createdAt: nowIso,
      };
      const next: ShotItem = {
        ...draft,
        videoCandidates: [...draft.videoCandidates, newVid],
        activeVideoId: newVid.id,
        status: 'video_ready',
      };
      await persistNext(next);
      onNotify?.(m2t('toastMediaUploadedVid'));
      return;
    }

    const newImg: MediaCandidate = {
      id: makeCandidateId(slot === 'keyframe_a' ? 'kfA' : 'kfB'),
      path: uploaded.relativePath,
      source: 'upload',
      createdAt: nowIso,
    };

    if (slot === 'keyframe_a') {
      const next: ShotItem = {
        ...draft,
        keyframeACandidates: [...draft.keyframeACandidates, newImg],
        activeKeyframeAId: newImg.id,
        status: draft.videoCandidates.length > 0 ? 'video_ready' : 'keyframe_ready',
      };
      await persistNext(next);
      onNotify?.(m2t('toastMediaUploadedImg'));
    } else {
      const next: ShotItem = {
        ...draft,
        interpolationMode: 'start_end',
        keyframeBCandidates: [...draft.keyframeBCandidates, newImg],
        activeKeyframeBId: newImg.id,
      };
      await persistNext(next);
      onNotify?.(m2t('toastMediaUploadedKfB'));
    }
  };

  const handleActivateCandidate = async (
    slot: CandidateSlotKind,
    candidateId: string,
  ): Promise<boolean> => {
    const current = draftRef.current ?? draft;
    if (slot === 'keyframe_a') {
      await persistNext({ ...current, activeKeyframeAId: candidateId });
    } else if (slot === 'keyframe_b') {
      await persistNext({ ...current, activeKeyframeBId: candidateId });
    } else {
      await persistNext({ ...current, activeVideoId: candidateId });
    }
    return true;
  };

  const handleRemoveCandidate = async (
    slot: CandidateSlotKind,
    candidateId: string,
  ): Promise<void> => {
    if (slot === 'keyframe_a') {
      const remaining = draft.keyframeACandidates.filter((c) => c.id !== candidateId);
      const nextActive =
        draft.activeKeyframeAId === candidateId
          ? remaining[remaining.length - 1]?.id
          : draft.activeKeyframeAId;
      await persistNext({
        ...draft,
        keyframeACandidates: remaining,
        activeKeyframeAId: nextActive,
      });
    } else if (slot === 'keyframe_b') {
      const remaining = draft.keyframeBCandidates.filter((c) => c.id !== candidateId);
      const nextActive =
        draft.activeKeyframeBId === candidateId
          ? remaining[remaining.length - 1]?.id
          : draft.activeKeyframeBId;
      await persistNext({
        ...draft,
        keyframeBCandidates: remaining,
        activeKeyframeBId: nextActive,
      });
    } else {
      const remaining = draft.videoCandidates.filter((c) => c.id !== candidateId);
      const nextActive =
        draft.activeVideoId === candidateId
          ? remaining[remaining.length - 1]?.id
          : draft.activeVideoId;
      await persistNext({
        ...draft,
        videoCandidates: remaining,
        activeVideoId: nextActive,
      });
    }
  };

  const handleTriggerTts = async (): Promise<void> => {
    setTtsBusy(true);
    try {
      if (draft.dialogue !== shot.dialogue || draft.speakerCharacterId !== shot.speakerCharacterId) {
        await onUpdateShot(draft);
      }
      const res = await synthesizeShotTtsApi(projectId, episodeId, draft.id, {
        text: draft.dialogue,
        voice: ttsVoice,
      });
      if (res.shot) {
        setDraft(res.shot);
      } else if (res.audioTracks) {
        const merged = { ...draft, audioTracks: { ...draft.audioTracks, ...res.audioTracks } };
        setDraft(merged);
      }
      flashFeedback('tts');
      onNotify?.(res.warning ?? m2t('toastTtsDone'));
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'TTS request failed');
    } finally {
      setTtsBusy(false);
    }
  };

  const handleTriggerStems = async (): Promise<void> => {
    setStemsBusy(true);
    try {
      const res = await splitShotStemsApi(projectId, episodeId, draft.id, stemMode);
      if (res.shot) {
        setDraft(res.shot);
      } else if (res.audioTracks) {
        const merged = { ...draft, audioTracks: { ...draft.audioTracks, ...res.audioTracks } };
        setDraft(merged);
      }
      flashFeedback('stems');
      onNotify?.(res.warning ?? m2t('toastStemsDone'));
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Stem split failed');
    } finally {
      setStemsBusy(false);
    }
  };

  const handleRunLocalAudit = async (): Promise<void> => {
    const report = runLocalContinuityCheck(draft, bible, localLayout?.sceneId === draft.sceneId ? localLayout : null, lang);
    await persistNext({
      ...draft,
      continuityAudit: report,
    });
    flashFeedback('audit');
  };

  const totalCandidatesCount =
    draft.keyframeACandidates.length +
    (draft.interpolationMode === 'start_end' ? draft.keyframeBCandidates.length : 0) +
    draft.videoCandidates.length;

  const blockoutAUrl = toMediaUrl(projectId, draft.blockoutAPath);
  const blockoutBUrl = toMediaUrl(projectId, draft.blockoutBPath);
  const ttsUrl = toMediaUrl(projectId, draft.audioTracks.dialogueTtsPath);
  const vocalsUrl = toMediaUrl(projectId, draft.audioTracks.vocalsStemPath);
  const ambienceUrl = toMediaUrl(projectId, draft.audioTracks.ambienceStemPath);

  return (
    <ModalDialog
      open={open}
      wide
      title={`${m2t('cabinTitlePrefix')} · #${String(draft.index).padStart(2, '0')} ${
        draft.title ?? draft.id
      }`}
      onClose={onClose}
      closeLabel={t('btnClose')}
      footer={
        <>
          {onShootInFlow ? (
            <button
              type="button"
              className={`sc-btn${feedbackKey === 'flow' ? ' sc-btn--feedback-ok' : ''}`}
              onClick={() => void handleFooterShootInFlow()}
            >
              {feedbackKey === 'flow' ? (
                <Check size={14} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Copy size={14} strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>
                {feedbackKey === 'flow' ? m2t('btnShootInFlowArmed') : m2t('btnShootInFlow')}
              </span>
            </button>
          ) : null}
          <button type="button" className="sc-btn" onClick={onClose}>
            {t('btnClose')}
          </button>
          <button
            type="button"
            className={`sc-btn sc-btn--primary${
              feedbackKey === 'save' ? ' sc-btn--feedback-ok' : ''
            }`}
            onClick={() => void handleSaveChanges()}
          >
            {feedbackKey === 'save' ? (
              <Check size={14} strokeWidth={1.75} aria-hidden="true" />
            ) : null}
            <span>{feedbackKey === 'save' ? m2t('btnSavedInline') : t('btnSave')}</span>
          </button>
        </>
      }
    >
      <div className="sc-cabin-root">
        {/* Top 3-Tab Segmented Switcher */}
        <div className="sc-segmented sc-cabin-segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={section === 'stage3d'}
            className={`sc-segmented__pill${
              section === 'stage3d' ? ' sc-segmented__pill--active' : ''
            }`}
            onClick={() => setSection('stage3d')}
          >
            <Box size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{m2t('cabinTabStage3d')}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={section === 'candidates'}
            className={`sc-segmented__pill${
              section === 'candidates' ? ' sc-segmented__pill--active' : ''
            }`}
            onClick={() => setSection('candidates')}
          >
            <Layers size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{m2t('cabinTabCandidates')}</span>
            <span className="sc-segmented__count sc-tabular-nums">{totalCandidatesCount}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={section === 'audio_prompt'}
            className={`sc-segmented__pill${
              section === 'audio_prompt' ? ' sc-segmented__pill--active' : ''
            }`}
            onClick={() => setSection('audio_prompt')}
          >
            <Volume2 size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{m2t('cabinTabAudioPrompt')}</span>
          </button>
        </div>

        {/* TAB 1: 3D Stage & Framing (Default landing tab when renderStage3D is provided) */}
        {section === 'stage3d' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {/* Quick Framing Strip right above the 3D Viewport */}
            <div className="sc-cabin-quick-framing">
              <label className="sc-cabin-quick-framing__item">
                <span>{m2t('fieldShotSize')}</span>
                <select
                  className="sc-select sc-select--compact"
                  value={draft.shotSize}
                  onChange={(e) =>
                    setDraft({ ...draft, shotSize: e.target.value as ShotSize })
                  }
                >
                  {SHOT_SIZE_LIST.map((sz) => (
                    <option key={sz} value={sz}>
                      {formatShotSizeLabel(sz, lang)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="sc-cabin-quick-framing__item">
                <span>{m2t('fieldFocalLength')}</span>
                <select
                  className="sc-select sc-select--compact"
                  value={draft.focalLengthMm}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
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
              </label>

              <label className="sc-cabin-quick-framing__item">
                <span>{m2t('fieldInterpMode')}</span>
                <select
                  className="sc-select sc-select--compact"
                  value={draft.interpolationMode}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      interpolationMode: e.target.value as InterpolationMode,
                    })
                  }
                >
                  <option value="single">{m2t('interpSingle')}</option>
                  <option value="start_end">{m2t('interpStartEnd')}</option>
                </select>
              </label>

              <label className="sc-cabin-quick-framing__item">
                <span>{m2t('fieldDurationSec')}</span>
                <input
                  type="number"
                  step={0.5}
                  min={0.5}
                  max={30}
                  className="sc-input sc-input--compact sc-tabular-nums"
                  style={{ width: 78 }}
                  value={draft.durationSec}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      durationSec: Math.max(0.5, Math.min(30, Number(e.target.value) || 4)),
                    })
                  }
                />
              </label>
            </div>

            {renderStage3D && draft.id === shot.id && localLayout?.sceneId === draft.sceneId ? (
              renderStage3D({
                projectId,
                episodeId,
                aspectRatio,
                bible,
                shot: draft,
                stageLayout: localLayout,
                onSaveStageLayout: handleSaveStageLayoutUnified,
                onUpdateShot: persistNext,
                onNotify,
              })
            ) : (
              <div className="sc-slot-panel">
                <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
                  {m2t('stage3dFallbackHint')}
                </p>
                {onJumpToWorkspaceStage3d ? (
                  <div>
                    <button
                      type="button"
                      className="sc-btn sc-btn--primary"
                      onClick={() => {
                        onClose();
                        onJumpToWorkspaceStage3d(draft.sceneId, draft.id);
                      }}
                    >
                      <Box size={14} strokeWidth={1.75} aria-hidden="true" />
                      <span>{m2t('btnJumpWorkspaceStage3d')}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {/* TAB 2: Multi-Version Candidate Comparison Slots */}
        {section === 'candidates' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <CandidateSlotStrip
              projectId={projectId}
              aspectRatio={aspectRatio}
              kind="video"
              candidates={draft.videoCandidates}
              activeId={draft.activeVideoId}
              onActivate={(id) => handleActivateCandidate('video', id)}
              onRemove={(id) => void handleRemoveCandidate('video', id)}
              onUploadFile={(f) => handleUploadCandidate('video', f)}
              onQueueRedraw={() => void onQueueShotTask?.(draft, 'shot_video_veo')}
              onErrorNotify={onNotify}
            />

            <CandidateSlotStrip
              projectId={projectId}
              aspectRatio={aspectRatio}
              kind="keyframe_a"
              candidates={draft.keyframeACandidates}
              activeId={draft.activeKeyframeAId}
              onActivate={(id) => handleActivateCandidate('keyframe_a', id)}
              onRemove={(id) => void handleRemoveCandidate('keyframe_a', id)}
              onUploadFile={(f) => handleUploadCandidate('keyframe_a', f)}
              onQueueRedraw={() => void onQueueShotTask?.(draft, 'shot_keyframe_a')}
              onErrorNotify={onNotify}
            />

            {draft.interpolationMode === 'start_end' ? (
              <CandidateSlotStrip
                projectId={projectId}
                aspectRatio={aspectRatio}
                kind="keyframe_b"
                candidates={draft.keyframeBCandidates}
                activeId={draft.activeKeyframeBId}
                onActivate={(id) => handleActivateCandidate('keyframe_b', id)}
                onRemove={(id) => void handleRemoveCandidate('keyframe_b', id)}
                onUploadFile={(f) => handleUploadCandidate('keyframe_b', f)}
                onQueueRedraw={() => void onQueueShotTask?.(draft, 'shot_keyframe_b')}
                onErrorNotify={onNotify}
              />
            ) : (
              <div className="sc-cabin-startend-banner">
                <span>{m2t('enableStartEndHint')}</span>
                <button
                  type="button"
                  className="sc-btn sc-btn--sm"
                  onClick={() => setDraft({ ...draft, interpolationMode: 'start_end' })}
                >
                  <Layers size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{m2t('btnEnableStartEnd')}</span>
                </button>
              </div>
            )}
          </div>
        ) : null}

        {/* TAB 3: Plain-Language Voiceover, Stem Split, Prompt & Continuity Check */}
        {section === 'audio_prompt' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* 1. Voiceover TTS & Stem Split Card */}
            <div className="sc-slot-strip">
              <strong>{m2t('audioSectionTitle')}</strong>

              <div className="sc-grid-2">
                <label className="sc-field">
                  <span className="sc-field__label">{m2t('labelSpeaker')}</span>
                  <select
                    className="sc-select"
                    value={draft.speakerCharacterId ?? ''}
                    onChange={(e) => {
                      const nextId = e.target.value || undefined;
                      const ch = bible.characters.find((c) => c.id === nextId);
                      if (ch?.defaultVoice) setTtsVoice(ch.defaultVoice);
                      setDraft({ ...draft, speakerCharacterId: nextId });
                    }}
                  >
                    <option value="">{m2t('speakerNone')}</option>
                    {bible.characters.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="sc-field">
                  <span className="sc-field__label">{m2t('fieldDialogue')}</span>
                  <input
                    className="sc-input"
                    placeholder={m2t('placeholderDialogue')}
                    value={draft.dialogue}
                    onChange={(e) => setDraft({ ...draft, dialogue: e.target.value })}
                  />
                </label>
              </div>

              <div className="sc-grid-2">
                <div className="sc-field">
                  <span className="sc-field__label">{m2t('labelTtsVoice')}</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <select
                      className="sc-select"
                      value={ttsVoice}
                      onChange={(e) => setTtsVoice(e.target.value)}
                    >
                      {EDGE_TTS_VOICE_OPTIONS.map((v) => (
                        <option key={v.id} value={v.id}>
                          {lang === 'zh' ? v.labelZh : v.labelEn}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={`sc-btn sc-btn--primary${
                        feedbackKey === 'tts' ? ' sc-btn--feedback-ok' : ''
                      }`}
                      disabled={ttsBusy}
                      onClick={() => void handleTriggerTts()}
                    >
                      {feedbackKey === 'tts' ? (
                        <Check size={14} strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <Mic size={14} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>
                        {ttsBusy
                          ? m2t('btnTtsBusy')
                          : feedbackKey === 'tts'
                            ? m2t('btnTtsDoneInline')
                            : m2t('btnRunTts')}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="sc-field">
                  <span className="sc-field__label">{m2t('labelStemMode')}</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <select
                      className="sc-select"
                      value={stemMode}
                      onChange={(e) => setStemMode(e.target.value as StemSplitRequestMode)}
                    >
                      <option value="auto">{m2t('stemModeAuto')}</option>
                      <option value="demucs_htdemucs">{m2t('stemModeDemucs')}</option>
                      <option value="ffmpeg_fast">{m2t('stemModeFfmpeg')}</option>
                    </select>
                    <button
                      type="button"
                      className={`sc-btn${
                        feedbackKey === 'stems' ? ' sc-btn--feedback-ok' : ''
                      }`}
                      disabled={stemsBusy}
                      onClick={() => void handleTriggerStems()}
                    >
                      {feedbackKey === 'stems' ? (
                        <Check size={14} strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>
                        {stemsBusy
                          ? m2t('btnStemsBusy')
                          : feedbackKey === 'stems'
                            ? m2t('btnStemsDoneInline')
                            : m2t('btnRunStems')}
                      </span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="sc-audio-stem-grid">
                <div className="sc-audio-stem-card">
                  <span className="sc-field__label">{m2t('labelTrackDialogueTts')}</span>
                  {ttsUrl ? (
                    <audio controls src={ttsUrl} preload="metadata" />
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {m2t('audioEmptyHint')}
                    </span>
                  )}
                </div>

                <div className="sc-audio-stem-card">
                  <span className="sc-field__label">{m2t('labelTrackVocalsStem')}</span>
                  {vocalsUrl ? (
                    <audio controls src={vocalsUrl} preload="metadata" />
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {m2t('audioEmptyHint')}
                    </span>
                  )}
                </div>

                <div className="sc-audio-stem-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="sc-field__label">{m2t('labelTrackAmbienceStem')}</span>
                    <span
                      className="sc-tabular-nums"
                      style={{ fontSize: 11, color: 'var(--text-muted)' }}
                    >
                      {draft.audioTracks.ambienceGainDb ?? -6} dB
                    </span>
                  </div>
                  {ambienceUrl ? (
                    <audio controls src={ambienceUrl} preload="metadata" />
                  ) : (
                    <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {m2t('audioEmptyHint')}
                    </span>
                  )}
                  <input
                    type="range"
                    min={-24}
                    max={6}
                    step={1}
                    aria-label={m2t('labelAmbienceGain')}
                    value={draft.audioTracks.ambienceGainDb ?? -6}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        audioTracks: {
                          ...draft.audioTracks,
                          ambienceGainDb: Number(e.target.value),
                        },
                      })
                    }
                  />
                </div>
              </div>
            </div>

            {/* 2. Shot Details, Cast Wardrobe & Veo 3.1 Prompt Card */}
            <div className="sc-slot-strip">
              <strong>{m2t('promptSectionTitle')}</strong>

              <div className="sc-cabin-grid-2">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="sc-grid-2">
                    <label className="sc-field">
                      <span className="sc-field__label">{m2t('fieldShotTitle')}</span>
                      <input
                        className="sc-input"
                        value={draft.title ?? ''}
                        onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      />
                    </label>

                    <div className="sc-field">
                      <span className="sc-field__label">{m2t('fieldDurationSec')}</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          type="number"
                          step={0.1}
                          min={0.5}
                          max={30}
                          className="sc-input sc-tabular-nums"
                          value={draft.durationSec}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              durationSec: Math.max(
                                0.5,
                                Math.min(30, Number(e.target.value) || 4),
                              ),
                            })
                          }
                        />
                        {activeVideo ? (
                          <button
                            type="button"
                            className="sc-btn sc-btn--sm sc-tabular-nums"
                            title={m2t('btnSyncVideoDuration')}
                            onClick={() =>
                              setDraft({
                                ...draft,
                                durationSec: activeVideo.durationSec,
                                trimInSec: undefined,
                                trimOutSec: undefined,
                              })
                            }
                          >
                            {activeVideo.durationSec.toFixed(1)}s
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div className="sc-grid-2">
                    <label className="sc-field">
                      <span className="sc-field__label">{m2t('fieldShotSize')}</span>
                      <select
                        className="sc-select"
                        value={draft.shotSize}
                        onChange={(e) =>
                          setDraft({ ...draft, shotSize: e.target.value as ShotSize })
                        }
                      >
                        {SHOT_SIZE_LIST.map((sz) => (
                          <option key={sz} value={sz}>
                            {formatShotSizeLabel(sz, lang)} ({sz})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="sc-field">
                      <span className="sc-field__label">{m2t('fieldCameraPreset')}</span>
                      <select
                        className="sc-select"
                        value={draft.cameraPreset}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            cameraPreset: e.target.value as CameraPresetType,
                          })
                        }
                      >
                        {CAMERA_PRESET_OPTIONS.map((preset) => (
                          <option key={preset} value={preset}>
                            {formatCameraPresetLabel(preset, lang)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="sc-field">
                    <span className="sc-field__label">{m2t('fieldActionSummary')}</span>
                    <textarea
                      className="sc-textarea"
                      value={draft.actionSummary}
                      onChange={(e) => setDraft({ ...draft, actionSummary: e.target.value })}
                    />
                  </label>

                  <label className="sc-field">
                    <span className="sc-field__label">{m2t('fieldMotionDesc')}</span>
                    <input
                      className="sc-input"
                      value={draft.motionDescription}
                      onChange={(e) => setDraft({ ...draft, motionDescription: e.target.value })}
                    />
                  </label>

                  <div className="sc-field">
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <span className="sc-field__label">{m2t('fieldVeoPrompt')}</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className={`sc-btn sc-btn--sm${
                            feedbackKey === 'rebuild' ? ' sc-btn--feedback-ok' : ''
                          }`}
                          onClick={handleRebuildPrompt}
                        >
                          {feedbackKey === 'rebuild' ? (
                            <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Wand2 size={13} strokeWidth={1.75} aria-hidden="true" />
                          )}
                          <span>
                            {feedbackKey === 'rebuild'
                              ? m2t('btnRebuiltInline')
                              : m2t('btnRebuildPrompt')}
                          </span>
                        </button>

                        <button
                          type="button"
                          className={`sc-btn sc-btn--sm${
                            feedbackKey === 'copy_prompt' ? ' sc-btn--feedback-ok' : ''
                          }`}
                          onClick={() => void handleCopyPrompt()}
                        >
                          {feedbackKey === 'copy_prompt' ? (
                            <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
                          )}
                          <span>
                            {feedbackKey === 'copy_prompt'
                              ? m2t('btnCopiedInline')
                              : m2t('btnCopyPromptInline')}
                          </span>
                        </button>
                      </div>
                    </div>
                    <textarea
                      className="sc-textarea"
                      style={{ minHeight: 108 }}
                      value={draft.veoPrompt}
                      onChange={(e) => setDraft({ ...draft, veoPrompt: e.target.value })}
                    />
                  </div>
                </div>

                {/* Right Column: Scene Location, Cast Wardrobe & 3D Blockouts */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <label className="sc-field">
                    <span className="sc-field__label">{m2t('fieldLocation')}</span>
                    <select
                      className="sc-select"
                      value={draft.locationId}
                      onChange={(e) => setDraft({ ...draft, locationId: e.target.value })}
                    >
                      {bible.locations.map((loc) => {
                        const roomSpec = ROOM_PRESETS[loc.roomPreset];
                        const roomName = roomSpec
                          ? lang === 'zh'
                            ? roomSpec.nameZh
                            : roomSpec.nameEn
                          : loc.roomPreset;
                        return (
                          <option key={loc.id} value={loc.id}>
                            {loc.name} · {roomName}
                          </option>
                        );
                      })}
                    </select>
                  </label>

                  <div className="sc-field">
                    <span className="sc-field__label">{m2t('fieldCharactersAndWardrobe')}</span>
                    <div className="sc-cabin-cast-list">
                      {bible.characters.map((ch) => {
                        const checked = draft.characterIds.includes(ch.id);
                        const selectedVar = draft.variantMap[ch.id] ?? ch.variants[0]?.id ?? '';
                        return (
                          <div key={ch.id} className="sc-cabin-cast-item">
                            <label style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => handleToggleCharacter(ch.id)}
                              />
                              <span style={{ fontWeight: 600 }}>{ch.name}</span>
                            </label>

                            {checked ? (
                              <select
                                className="sc-select"
                                style={{ width: 195, padding: '4px 8px', fontSize: 12 }}
                                value={selectedVar}
                                onChange={(e) =>
                                  setDraft({
                                    ...draft,
                                    variantMap: {
                                      ...draft.variantMap,
                                      [ch.id]: e.target.value,
                                    },
                                  })
                                }
                              >
                                {ch.variants.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.name}
                                  </option>
                                ))}
                              </select>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {bible.props.length > 0 ? (
                    <div className="sc-field">
                      <span className="sc-field__label">{m2t('fieldProps')}</span>
                      <div className="sc-cabin-cast-list">
                        {bible.props.map((prop) => (
                          <label
                            key={prop.id}
                            style={{ display: 'flex', alignItems: 'center', gap: 7 }}
                          >
                            <input
                              type="checkbox"
                              checked={draft.propIds.includes(prop.id)}
                              onChange={() => handleToggleProp(prop.id)}
                            />
                            <span>{prop.name}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  <div className="sc-grid-2">
                    <div className="sc-field">
                      <span className="sc-field__label">{m2t('labelBlockoutRefA')}</span>
                      <div
                        className="sc-aspect-viewport"
                        style={{
                          aspectRatio: String(aspectSpec.aspectNum),
                          maxHeight: 150,
                        }}
                      >
                        {blockoutAUrl ? (
                          <button
                            type="button"
                            aria-label={`${shot?.title ?? draft.id} · ${m2t('labelBlockoutRefA')}`}
                            style={{
                              cursor: 'zoom-in',
                              width: '100%',
                              height: '100%',
                              padding: 0,
                              border: 0,
                              background: 'transparent',
                              display: 'block',
                            }}
                            onClick={() =>
                              openSingleImage({
                                url: blockoutAUrl,
                                title: `${shot?.title ?? draft.id} · ${m2t('labelBlockoutRefA')}`,
                                downloadName: draft.blockoutAPath?.split('/').pop(),
                              })
                            }
                          >
                            <img src={blockoutAUrl} alt="Blockout A" />
                          </button>
                        ) : (
                          <div className="sc-media-empty">
                            <Box size={18} strokeWidth={1.75} aria-hidden="true" />
                            <span>{m2t('labelBlockoutRefA')}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {draft.interpolationMode === 'start_end' ? (
                      <div className="sc-field">
                        <span className="sc-field__label">{m2t('labelBlockoutRefB')}</span>
                        <div
                          className="sc-aspect-viewport"
                          style={{
                            aspectRatio: String(aspectSpec.aspectNum),
                            maxHeight: 150,
                          }}
                        >
                          {blockoutBUrl ? (
                            <button
                              type="button"
                              aria-label={`${shot?.title ?? draft.id} · ${m2t('labelBlockoutRefB')}`}
                              style={{
                                cursor: 'zoom-in',
                                width: '100%',
                                height: '100%',
                                padding: 0,
                                border: 0,
                                background: 'transparent',
                                display: 'block',
                              }}
                              onClick={() =>
                                openSingleImage({
                                  url: blockoutBUrl,
                                  title: `${shot?.title ?? draft.id} · ${m2t('labelBlockoutRefB')}`,
                                  downloadName: draft.blockoutBPath?.split('/').pop(),
                                })
                              }
                            >
                              <img src={blockoutBUrl} alt="Blockout B" />
                            </button>
                          ) : (
                            <div className="sc-media-empty">
                              <Box size={18} strokeWidth={1.75} aria-hidden="true" />
                              <span>{m2t('labelBlockoutRefB')}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>

            {/* 3. Continuity Check Card */}
            <div className="sc-slot-strip">
              <div className="sc-slot-strip__header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <strong>{m2t('continuitySectionTitle')}</strong>
                  {draft.continuityAudit ? (
                    <span
                      className={`sc-badge sc-tabular-nums ${
                        draft.continuityAudit.passed ? 'sc-badge--ready' : 'sc-badge--danger'
                      }`}
                    >
                      {draft.continuityAudit.passed ? (
                        <CheckCircle2 size={12} strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <AlertTriangle size={12} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>{draft.continuityAudit.score} / 100</span>
                    </span>
                  ) : null}
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm${
                      feedbackKey === 'audit' ? ' sc-btn--feedback-ok' : ''
                    }`}
                    onClick={() => void handleRunLocalAudit()}
                  >
                    {feedbackKey === 'audit' ? (
                      <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <ShieldCheck size={13} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span>
                      {feedbackKey === 'audit'
                        ? m2t('btnAuditDoneInline')
                        : m2t('btnRunLocalAudit')}
                    </span>
                  </button>
                  {onQueueShotTask ? (
                    <button
                      type="button"
                      className={`sc-btn sc-btn--sm${
                        feedbackKey === 'agent_audit' ? ' sc-btn--feedback-ok' : ''
                      }`}
                      onClick={() => {
                        flashFeedback('agent_audit');
                        void onQueueShotTask(draft, 'shot_continuity_audit');
                      }}
                    >
                      {feedbackKey === 'agent_audit' ? (
                        <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span>
                        {feedbackKey === 'agent_audit'
                          ? m2t('btnQueuedInline')
                          : m2t('btnQueueAgentAudit')}
                      </span>
                    </button>
                  ) : null}
                </div>
              </div>

              {!draft.continuityAudit ? (
                <div className="sc-empty-hint-box">{m2t('auditNotChecked')}</div>
              ) : draft.continuityAudit.issues.length === 0 ? (
                <div className="sc-empty-hint-box" style={{ color: 'var(--success)' }}>
                  {m2t('auditNoIssues')}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {draft.continuityAudit.issues.map((iss, idx) => (
                    <div
                      key={idx}
                      className={`sc-audit-issue sc-audit-issue--${iss.severity}`}
                    >
                      <span className="sc-badge">
                        {formatAuditCategoryLabel(iss.category, lang)}
                      </span>
                      <span>{iss.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </ModalDialog>
  );
};
