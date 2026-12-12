import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Columns,
  Sparkles,
  Star,
  Trash2,
  Upload,
  ZoomIn,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import type { AspectRatio, MediaCandidate, VideoCandidate } from '../../../shared/types';
import { toMediaUrl } from '../../api';
import { useImageZoom, type ZoomGalleryItem } from '../ImageZoomLightbox';
import { PorcelainSelect } from '../PorcelainSelect';
import { formatCandidateSourceLabel, useM2I18n } from './m2I18n';
import { validateDroppedMediaFile } from './promptBuilder';
import { formatDailiesReviewBadge } from '../v3/v3Helpers';

export type CandidateSlotKind = 'keyframe_a' | 'keyframe_b' | 'video';

export type UnifiedCandidateItem = MediaCandidate | VideoCandidate;

function isVideoCandidate(item: UnifiedCandidateItem): item is VideoCandidate {
  return 'durationSec' in item;
}

export interface CandidateSlotStripProps {
  projectId: string;
  aspectRatio: AspectRatio;
  kind: CandidateSlotKind;
  candidates: readonly UnifiedCandidateItem[];
  activeId?: string;
  onActivate: (candidateId: string) => Promise<boolean | void> | boolean | void;
  onRemove: (candidateId: string) => void;
  onUploadFile: (file: File) => Promise<void>;
  onQueueRedraw: () => void;
  onErrorNotify?: (msg: string) => void;
}

export const CandidateSlotStrip: React.FC<CandidateSlotStripProps> = ({
  projectId,
  aspectRatio,
  kind,
  candidates,
  activeId,
  onActivate,
  onRemove,
  onUploadFile,
  onQueueRedraw,
  onErrorNotify,
}) => {
  const { lang, m2t } = useM2I18n();
  const { openImageZoom } = useImageZoom();
  const aspectSpec = ASPECT_SPECS[aspectRatio];
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const redrawTimerRef = useRef<number | null>(null);

  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareLeftId, setCompareLeftId] = useState<string>('');
  const [compareRightId, setCompareRightId] = useState<string>('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [queuedFeedback, setQueuedFeedback] = useState(false);

  useEffect(() => {
    return () => {
      if (redrawTimerRef.current !== null) {
        window.clearTimeout(redrawTimerRef.current);
      }
    };
  }, []);

  const slotTitle =
    kind === 'keyframe_a'
      ? m2t('slotKeyframeATitle')
      : kind === 'keyframe_b'
        ? m2t('slotKeyframeBTitle')
        : m2t('slotVideoTitle');

  const acceptMime =
    kind === 'video'
      ? 'video/mp4,video/webm,.mp4,.webm'
      : 'image/png,image/jpeg,image/webp,image/svg+xml';

  const handleIncomingFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    const check = validateDroppedMediaFile(file);
    if (!check.ok) {
      onErrorNotify?.(m2t(check.errorKey));
      return;
    }
    if (kind === 'video' && check.kind !== 'video') {
      onErrorNotify?.(m2t('errDropInvalidExt'));
      return;
    }
    if (kind !== 'video' && check.kind !== 'image') {
      onErrorNotify?.(m2t('errDropInvalidExt'));
      return;
    }
    setUploading(true);
    try {
      await onUploadFile(file);
    } finally {
      setUploading(false);
    }
  };

  const handleQueueWithFeedback = (): void => {
    onQueueRedraw();
    setQueuedFeedback(true);
    if (redrawTimerRef.current !== null) {
      window.clearTimeout(redrawTimerRef.current);
    }
    redrawTimerRef.current = window.setTimeout(() => {
      setQueuedFeedback(false);
    }, 2000);
  };

  const toggleCompare = (): void => {
    if (!compareOpen && candidates.length >= 2) {
      const first = candidates.find((c) => c.id === activeId) ?? candidates[0];
      const second = candidates.find((c) => c.id !== first?.id) ?? candidates[1];
      setCompareLeftId(first?.id ?? '');
      setCompareRightId(second?.id ?? '');
    }
    setCompareOpen((prev) => !prev);
  };

  const leftCandidate =
    candidates.find((c) => c.id === compareLeftId) ?? candidates[0] ?? undefined;
  const rightCandidate =
    candidates.find((c) => c.id === compareRightId) ?? candidates[1] ?? candidates[0] ?? undefined;

  const hasAspectMismatch = (item: UnifiedCandidateItem): boolean => {
    if (!item.width || !item.height || item.height <= 0) return false;
    const ratio = item.width / item.height;
    return Math.abs(ratio - aspectSpec.aspectNum) > 0.08;
  };

  const openCandidateZoom = (targetId: string): void => {
    const imageCandidates = candidates.filter((c) => kind !== 'video' && !isVideoCandidate(c));
    if (imageCandidates.length === 0) return;
    const gallery: ZoomGalleryItem[] = imageCandidates.map((cand, idx) => ({
      url: toMediaUrl(projectId, cand.path),
      title: `${slotTitle} · v${idx + 1}`,
      subtitle: formatCandidateSourceLabel(cand.source, lang),
      downloadName: cand.path.split('/').pop(),
      isActiveTake: cand.id === activeId,
      onSelectAsActive: () => onActivate(cand.id),
    }));
    const initialIndex = Math.max(
      0,
      imageCandidates.findIndex((c) => c.id === targetId),
    );
    openImageZoom({ items: gallery, initialIndex });
  };

  const renderPreviewMedia = (item: UnifiedCandidateItem): React.ReactNode => {
    const url = toMediaUrl(projectId, item.path);
    if (kind === 'video' || isVideoCandidate(item)) {
      return <video src={url} controls preload="metadata" />;
    }
    return (
      <img
        src={url}
        alt={item.id}
        loading="lazy"
        style={{ cursor: 'zoom-in' }}
        onClick={() => openCandidateZoom(item.id)}
      />
    );
  };

  return (
    <div
      className={`sc-slot-strip${dragOver ? ' sc-slot-strip--dragover' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        void handleIncomingFile(file);
      }}
    >
      <div className="sc-slot-strip__header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong>{slotTitle}</strong>
          <span className="sc-badge sc-tabular-nums">{candidates.length}</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          {candidates.length >= 2 ? (
            <button type="button" className="sc-btn sc-btn--sm" onClick={toggleCompare}>
              <Columns size={13} strokeWidth={1.75} aria-hidden="true" />
              <span>{compareOpen ? m2t('btnExitCompare') : m2t('btnCompareToggle')}</span>
            </button>
          ) : null}

          <button
            type="button"
            className="sc-btn sc-btn--sm"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{m2t('btnUploadCandidate')}</span>
          </button>

          <button
            type="button"
            className={`sc-btn sc-btn--sm${queuedFeedback ? ' sc-btn--feedback-ok' : ''}`}
            onClick={handleQueueWithFeedback}
          >
            {queuedFeedback ? (
              <Check size={13} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Sparkles size={13} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{queuedFeedback ? m2t('btnQueuedInline') : m2t('btnQueueRedraw')}</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept={acceptMime}
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              void handleIncomingFile(f);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Side-by-Side Dual Candidate Compare Panel */}
      {compareOpen && candidates.length >= 2 && leftCandidate && rightCandidate ? (
        <div className="sc-slot-compare-grid">
          {[
            {
              label: m2t('compareSelectSlotA'),
              selected: leftCandidate,
              onSelect: setCompareLeftId,
            },
            {
              label: m2t('compareSelectSlotB'),
              selected: rightCandidate,
              onSelect: setCompareRightId,
            },
          ].map((pane, idx) => (
            <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span className="sc-field__label">{pane.label}</span>
                <div style={{ width: 195 }}>
                  <PorcelainSelect
                    size="sm"
                    ariaLabel={pane.label}
                    value={pane.selected.id}
                    onChange={(val) => pane.onSelect(val)}
                    options={candidates.map((cand, cIdx) => ({
                      value: cand.id,
                      label: `v${cIdx + 1} · ${formatCandidateSourceLabel(cand.source, lang)}`,
                    }))}
                  />
                </div>
              </div>

              <div
                className={`sc-aspect-viewport${
                  aspectSpec.aspectNum < 1 ? ' sc-aspect-viewport--vertical' : ''
                }`}
                style={{ aspectRatio: String(aspectSpec.aspectNum) }}
              >
                {renderPreviewMedia(pane.selected)}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                  {formatCandidateSourceLabel(pane.selected.source, lang)}
                  {isVideoCandidate(pane.selected)
                    ? ` · ${pane.selected.durationSec.toFixed(1)}s`
                    : ''}
                </span>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {kind !== 'video' && !isVideoCandidate(pane.selected) ? (
                    <button
                      type="button"
                      className="sc-btn sc-btn--ghost sc-btn--sm"
                      onClick={() => openCandidateZoom(pane.selected.id)}
                    >
                      <ZoomIn size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>{lang === 'zh' ? '看原图' : 'Zoom'}</span>
                    </button>
                  ) : null}
                  {pane.selected.id === activeId ? (
                    <span className="sc-badge sc-badge--ready">
                      <CheckCircle2 size={11} strokeWidth={1.75} aria-hidden="true" />
                      <span>{m2t('badgeActiveTake')}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="sc-btn sc-btn--primary sc-btn--sm"
                      onClick={() => onActivate(pane.selected.id)}
                    >
                      <Star size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>{m2t('btnSetActiveTake')}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {candidates.length === 0 ? (
        <div className="sc-empty-hint-box">{m2t('emptyCandidatesHint')}</div>
      ) : (
        <div className="sc-candidate-cards">
          {candidates.map((item, idx) => {
            const isActive = item.id === activeId;
            const mismatch = hasAspectMismatch(item);
            const isConfirming = confirmRemoveId === item.id;
            const dailiesBadge = formatDailiesReviewBadge(item);
            return (
              <div
                key={item.id}
                className={`sc-candidate-card${isActive ? ' sc-candidate-card--active' : ''}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>
                    v{idx + 1} · {formatCandidateSourceLabel(item.source, lang)}
                  </span>
                  {isActive ? (
                    <span className="sc-badge sc-badge--ready">
                      <Star size={10} strokeWidth={1.75} aria-hidden="true" />
                      <span>{m2t('badgeActiveTake')}</span>
                    </span>
                  ) : null}
                </div>

                {dailiesBadge ? (
                  <div
                    className={`sc-dailies-pill sc-dailies-pill--${dailiesBadge.tone}`}
                    title={dailiesBadge.detail}
                  >
                    <span>{lang === 'zh' ? dailiesBadge.textZh : dailiesBadge.textEn}</span>
                  </div>
                ) : null}

                <div
                  className={`sc-aspect-viewport${
                    aspectSpec.aspectNum < 1 ? ' sc-aspect-viewport--vertical' : ''
                  }`}
                  style={{ aspectRatio: String(aspectSpec.aspectNum), maxHeight: 190 }}
                >
                  {renderPreviewMedia(item)}
                </div>

                {mismatch ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11,
                      color: 'var(--warning)',
                    }}
                  >
                    <AlertTriangle size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>
                      {item.width}×{item.height} · {m2t('aspectMismatchWarn')}
                    </span>
                  </div>
                ) : null}

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 6,
                    flexWrap: 'wrap',
                  }}
                >
                  <span
                    className="sc-tabular-nums"
                    style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                  >
                    {isVideoCandidate(item) ? `${item.durationSec.toFixed(1)}s` : `v${idx + 1}`}
                  </span>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    {kind !== 'video' && !isVideoCandidate(item) ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--ghost sc-btn--sm"
                        title={lang === 'zh' ? '全屏放大查看原图' : 'Zoom full-resolution image'}
                        onClick={() => openCandidateZoom(item.id)}
                      >
                        <ZoomIn size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{lang === 'zh' ? '看原图' : 'Zoom'}</span>
                      </button>
                    ) : null}

                    {!isActive && !isConfirming ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => onActivate(item.id)}
                      >
                        <Star size={12} strokeWidth={1.75} aria-hidden="true" />
                        <span>{m2t('btnSetActiveTake')}</span>
                      </button>
                    ) : null}

                    {!isConfirming ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--ghost sc-btn--danger sc-btn--sm"
                        aria-label={m2t('btnRemoveCandidate')}
                        title={m2t('btnRemoveCandidate')}
                        onClick={() => setConfirmRemoveId(item.id)}
                      >
                        <Trash2 size={12} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    ) : (
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <button
                          type="button"
                          className="sc-btn sc-btn--sm sc-shot-popover__confirm-btn"
                          onClick={() => {
                            setConfirmRemoveId(null);
                            onRemove(item.id);
                          }}
                        >
                          <span>{m2t('btnConfirmRemoveCandidate')}</span>
                        </button>
                        <button
                          type="button"
                          className="sc-btn sc-btn--ghost sc-btn--sm"
                          onClick={() => setConfirmRemoveId(null)}
                        >
                          <span>{m2t('btnCancelDelete')}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
