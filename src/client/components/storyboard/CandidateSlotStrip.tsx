import { AlertTriangle, CheckCircle2, Columns, Sparkles, Star, Trash2, Upload } from 'lucide-react';
import React, { useRef, useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import type { AspectRatio, MediaCandidate, VideoCandidate } from '../../../shared/types';
import { toMediaUrl } from '../../api';
import { useM2I18n } from './m2I18n';
import { validateDroppedMediaFile } from './promptBuilder';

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
  onActivate: (candidateId: string) => void;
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
  const { m2t } = useM2I18n();
  const aspectSpec = ASPECT_SPECS[aspectRatio];
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareLeftId, setCompareLeftId] = useState<string>('');
  const [compareRightId, setCompareRightId] = useState<string>('');

  const slotTitle =
    kind === 'keyframe_a'
      ? m2t('slotKeyframeATitle')
      : kind === 'keyframe_b'
        ? m2t('slotKeyframeBTitle')
        : m2t('slotVideoTitle');

  const acceptMime =
    kind === 'video' ? 'video/mp4,video/webm,.mp4,.webm' : 'image/png,image/jpeg,image/webp,image/svg+xml';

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

  const renderPreviewMedia = (item: UnifiedCandidateItem): React.ReactNode => {
    const url = toMediaUrl(projectId, item.path);
    if (kind === 'video' || isVideoCandidate(item)) {
      return <video src={url} controls preload="metadata" />;
    }
    return <img src={url} alt={item.id} loading="lazy" />;
  };

  return (
    <div
      className={`sc-slot-strip${dragOver ? ' sc-slot-strip--dragover' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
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
          <span className="sc-badge">{candidates.length}</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          {candidates.length >= 2 ? (
            <button type="button" className="sc-btn sc-btn--sm" onClick={toggleCompare}>
              <Columns size={13} />
              <span>{compareOpen ? m2t('btnExitCompare') : m2t('btnCompareToggle')}</span>
            </button>
          ) : null}

          <button
            type="button"
            className="sc-btn sc-btn--sm"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={13} />
            <span>{m2t('btnUploadCandidate')}</span>
          </button>

          <button type="button" className="sc-btn sc-btn--sm" onClick={onQueueRedraw}>
            <Sparkles size={13} />
            <span>{m2t('btnQueueRedraw')}</span>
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
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span className="sc-field__label">{pane.label}</span>
                <select
                  className="sc-select"
                  style={{ width: 185, padding: '3px 7px', fontSize: 12 }}
                  value={pane.selected.id}
                  onChange={(e) => pane.onSelect(e.target.value)}
                >
                  {candidates.map((cand, cIdx) => (
                    <option key={cand.id} value={cand.id}>
                      v{cIdx + 1} · {cand.source} ({cand.id.slice(-6)})
                    </option>
                  ))}
                </select>
              </div>

              <div
                className={`sc-aspect-viewport${
                  aspectSpec.aspectNum < 1 ? ' sc-aspect-viewport--vertical' : ''
                }`}
                style={{ aspectRatio: String(aspectSpec.aspectNum) }}
              >
                {renderPreviewMedia(pane.selected)}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {pane.selected.source}
                  {isVideoCandidate(pane.selected)
                    ? ` · ${pane.selected.durationSec.toFixed(1)}s`
                    : ''}
                </span>
                {pane.selected.id === activeId ? (
                  <span className="sc-badge sc-badge--ready">
                    <CheckCircle2 size={11} />
                    <span>{m2t('badgeActiveTake')}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="sc-btn sc-btn--primary sc-btn--sm"
                    onClick={() => onActivate(pane.selected.id)}
                  >
                    <Star size={12} />
                    <span>{m2t('btnSetActiveTake')}</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {candidates.length === 0 ? (
        <div className="sc-prompt-box" style={{ textAlign: 'center', padding: '16px 12px' }}>
          {m2t('emptyCandidatesHint')}
        </div>
      ) : (
        <div className="sc-candidate-cards">
          {candidates.map((item, idx) => {
            const isActive = item.id === activeId;
            const mismatch = hasAspectMismatch(item);
            return (
              <div
                key={item.id}
                className={`sc-candidate-card${isActive ? ' sc-candidate-card--active' : ''}`}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>
                    v{idx + 1} · {item.source}
                  </span>
                  {isActive ? (
                    <span className="sc-badge sc-badge--ready">
                      <Star size={10} />
                      <span>{m2t('badgeActiveTake')}</span>
                    </span>
                  ) : null}
                </div>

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
                    <AlertTriangle size={12} />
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
                  }}
                >
                  <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    {isVideoCandidate(item) ? `${item.durationSec.toFixed(1)}s` : item.id.slice(-8)}
                  </span>

                  <div style={{ display: 'flex', gap: 5 }}>
                    {!isActive ? (
                      <button
                        type="button"
                        className="sc-btn sc-btn--sm"
                        onClick={() => onActivate(item.id)}
                      >
                        <Star size={12} />
                        <span>{m2t('btnSetActiveTake')}</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="sc-btn sc-btn--danger sc-btn--sm"
                      title={m2t('btnRemoveCandidate')}
                      onClick={() => onRemove(item.id)}
                    >
                      <Trash2 size={12} />
                    </button>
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
