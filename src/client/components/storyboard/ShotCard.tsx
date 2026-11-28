import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clapperboard,
  Copy,
  Crosshair,
  Plus,
  Sliders,
  Trash2,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import type { AspectRatio, SeriesBible, ShotItem } from '../../../shared/types';
import { toMediaUrl } from '../../api';
import { useM2I18n } from './m2I18n';
import { validateDroppedMediaFile } from './promptBuilder';

export interface ShotCardProps {
  projectId: string;
  aspectRatio: AspectRatio;
  shot: ShotItem;
  bible: SeriesBible;
  isSelected: boolean;
  isTimelineActive: boolean;
  isFocusedForIngest: boolean;
  hasQueuedTask: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onToggleSelect: (shotId: string) => void;
  onClickCard: (shotId: string) => void;
  onOpenCabin: (shot: ShotItem) => void;
  onShootInFlow: (shot: ShotItem) => Promise<void>;
  onDropMediaFile: (shot: ShotItem, file: File) => Promise<void>;
  onInlineUpdateShot: (nextShot: ShotItem) => Promise<void>;
  onMoveShot: (shotId: string, direction: -1 | 1) => Promise<void>;
  onDuplicateShot: (shot: ShotItem) => Promise<void>;
  onAddShotAfter: (shot: ShotItem) => Promise<void>;
  onDeleteShot: (shotId: string) => Promise<void>;
  onErrorNotify?: (msg: string) => void;
}

export const ShotCard: React.FC<ShotCardProps> = ({
  projectId,
  aspectRatio,
  shot,
  bible,
  isSelected,
  isTimelineActive,
  isFocusedForIngest,
  hasQueuedTask,
  canMoveUp,
  canMoveDown,
  onToggleSelect,
  onClickCard,
  onOpenCabin,
  onShootInFlow,
  onDropMediaFile,
  onInlineUpdateShot,
  onMoveShot,
  onDuplicateShot,
  onAddShotAfter,
  onDeleteShot,
  onErrorNotify,
}) => {
  const { m2t } = useM2I18n();
  const aspectSpec = ASPECT_SPECS[aspectRatio];

  const [dragOver, setDragOver] = useState(false);
  const [dialogueDraft, setDialogueDraft] = useState(shot.dialogue);

  useEffect(() => {
    setDialogueDraft(shot.dialogue);
  }, [shot.dialogue]);

  const activeVideo =
    shot.videoCandidates.find((v) => v.id === shot.activeVideoId) ?? shot.videoCandidates[0];
  const activeKfA =
    shot.keyframeACandidates.find((k) => k.id === shot.activeKeyframeAId) ??
    shot.keyframeACandidates[0];
  const activeKfB =
    shot.keyframeBCandidates.find((k) => k.id === shot.activeKeyframeBId) ??
    shot.keyframeBCandidates[0];

  const videoUrl = activeVideo ? toMediaUrl(projectId, activeVideo.path) : '';
  const imageAUrl = toMediaUrl(projectId, activeKfA?.path ?? shot.blockoutAPath);
  const imageBUrl =
    shot.interpolationMode === 'start_end'
      ? toMediaUrl(projectId, activeKfB?.path ?? shot.blockoutBPath)
      : '';
  const isBlockoutOnly = !activeVideo && !activeKfA && Boolean(shot.blockoutAPath);

  const commitDialogueIfChanged = (): void => {
    if (dialogueDraft !== shot.dialogue) {
      void onInlineUpdateShot({
        ...shot,
        dialogue: dialogueDraft,
      });
    }
  };

  const handleSpeakerChange = (nextSpeakerId: string): void => {
    void onInlineUpdateShot({
      ...shot,
      speakerCharacterId: nextSpeakerId || undefined,
    });
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>): void => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const validation = validateDroppedMediaFile(file);
    if (!validation.ok) {
      onErrorNotify?.(m2t(validation.errorKey));
      return;
    }
    void onDropMediaFile(shot, file);
  };

  const cardClassNames = [
    'sc-shot-card',
    isSelected || isTimelineActive ? 'sc-shot-card--selected' : '',
    isFocusedForIngest ? 'sc-shot-card--focused' : '',
    dragOver ? 'sc-shot-card--dragover' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const boundLoc = bible.locations.find((l) => l.id === shot.locationId);

  return (
    <article
      className={cardClassNames}
      onClick={() => onClickCard(shot.id)}
      onDoubleClick={() => onOpenCabin(shot)}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
    >
      {/* Top Header: Checkbox + Index + Size/FocalLength/Duration Pills */}
      <div className="sc-shot-card__top" onClick={(e) => e.stopPropagation()}>
        <label className="sc-shot-card__check-wrap">
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggleSelect(shot.id)}
          />
          <span title={shot.title ?? shot.id}>
            #{String(shot.index).padStart(2, '0')} · {shot.title ?? shot.id}
          </span>
        </label>

        <div className="sc-shot-card__pills">
          <span className="sc-badge sc-badge--lens">
            {shot.shotSize} · {shot.focalLengthMm}mm
          </span>
          <span className="sc-badge">{shot.durationSec.toFixed(1)}s</span>
        </div>
      </div>

      {/* Aspect-Locked Preview Viewport */}
      <div
        className={`sc-aspect-viewport${
          aspectSpec.aspectNum < 1 ? ' sc-aspect-viewport--vertical' : ''
        }`}
        style={{ aspectRatio: String(aspectSpec.aspectNum) }}
      >
        {videoUrl ? (
          <video
            src={videoUrl}
            poster={imageAUrl || undefined}
            controls
            preload="metadata"
            onClick={(e) => e.stopPropagation()}
          />
        ) : imageAUrl ? (
          <img src={imageAUrl} alt={shot.title ?? shot.id} loading="lazy" />
        ) : (
          <div className="sc-media-empty">
            <Clapperboard size={22} />
            <span>{m2t('placeholderNoMedia')}</span>
          </div>
        )}

        {/* Top-left & Top-right HUD Badges */}
        <div className="sc-aspect-viewport__overlays">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {shot.interpolationMode === 'start_end' ? (
              <span className="sc-badge sc-badge--ab">{m2t('badgeStartEnd')}</span>
            ) : null}
            {isBlockoutOnly ? (
              <span className="sc-badge">{m2t('badgeBlockoutFallback')}</span>
            ) : null}
            {hasQueuedTask ? (
              <span className="sc-badge sc-badge--queued">{m2t('badgeQueuedTask')}</span>
            ) : null}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {shot.continuityAudit ? (
              shot.continuityAudit.passed ? (
                <span className="sc-badge sc-badge--ready">
                  <CheckCircle2 size={11} />
                  <span>{m2t('badgeAuditPassed')}</span>
                </span>
              ) : (
                <span className="sc-badge sc-badge--danger">
                  <AlertTriangle size={11} />
                  <span>
                    {m2t('badgeAuditIssues')} ({shot.continuityAudit.issues.length})
                  </span>
                </span>
              )
            ) : null}
          </div>
        </div>

        {/* Mini End-Frame B PiP when A -> B mode has Frame B */}
        {shot.interpolationMode === 'start_end' && imageBUrl ? (
          <div
            className="sc-aspect-viewport__pip-b"
            style={{ aspectRatio: String(aspectSpec.aspectNum) }}
          >
            <img src={imageBUrl} alt="Frame B" />
            <span>B</span>
          </div>
        ) : null}

        {dragOver ? <div className="sc-drop-mask">{m2t('dropOverlayHint')}</div> : null}
      </div>

      {/* Body: Action Summary, Cast/Location Tags, Inline Editable Speaker & Dialogue */}
      <div className="sc-shot-card__body" onClick={(e) => e.stopPropagation()}>
        <div className="sc-shot-card__action-text">
          {shot.actionSummary || shot.motionDescription || '—'}
        </div>

        <div className="sc-shot-card__cast-row">
          {boundLoc ? (
            <span className="sc-badge">{boundLoc.name}</span>
          ) : (
            <span className="sc-badge sc-badge--queued">{m2t('badgeUnboundAsset')}</span>
          )}

          {shot.characterIds.map((charId) => {
            const ch = bible.characters.find((c) => c.id === charId);
            if (!ch) {
              return (
                <span key={charId} className="sc-badge sc-badge--queued">
                  {m2t('badgeUnboundAsset')}
                </span>
              );
            }
            const variant =
              ch.variants.find((v) => v.id === shot.variantMap[charId]) ?? ch.variants[0];
            return (
              <span
                key={charId}
                className="sc-badge"
                style={{ borderColor: ch.mannequinColor }}
              >
                {ch.name}
                {variant ? ` · ${variant.name}` : ''}
              </span>
            );
          })}
        </div>

        {/* Inline Editable Speaker + Dialogue */}
        <div className="sc-shot-card__dialogue-row">
          <select
            className="sc-select"
            aria-label={m2t('labelSpeaker')}
            value={shot.speakerCharacterId ?? ''}
            onChange={(e) => handleSpeakerChange(e.target.value)}
          >
            <option value="">{m2t('speakerNone')}</option>
            {bible.characters.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
          </select>

          <input
            className="sc-input"
            value={dialogueDraft}
            placeholder={m2t('placeholderDialogue')}
            onChange={(e) => setDialogueDraft(e.target.value)}
            onBlur={commitDialogueIfChanged}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
          />
        </div>
      </div>

      {/* Footer: Shoot in Flow, Refinement Cabin / 3D Stage, Reorder / Add / Delete */}
      <div className="sc-shot-card__footer" onClick={(e) => e.stopPropagation()}>
        <div className="sc-shot-card__footer-row">
          <button
            type="button"
            className={`sc-btn sc-btn--sm${isFocusedForIngest ? ' sc-btn--primary' : ''}`}
            style={{ flex: 1 }}
            title={m2t('btnShootInFlow')}
            onClick={() => void onShootInFlow(shot)}
          >
            <Crosshair size={13} />
            <span>{m2t('btnShootInFlowShort')}</span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--primary sc-btn--sm"
            onClick={() => onOpenCabin(shot)}
          >
            <Sliders size={13} />
            <span>{m2t('btnOpenCabin')}</span>
          </button>
        </div>

        <div className="sc-shot-card__footer-row">
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              disabled={!canMoveUp}
              title={m2t('btnMoveUp')}
              onClick={() => void onMoveShot(shot.id, -1)}
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              disabled={!canMoveDown}
              title={m2t('btnMoveDown')}
              onClick={() => void onMoveShot(shot.id, 1)}
            >
              <ArrowDown size={13} />
            </button>
          </div>

          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              title={m2t('btnAddShot')}
              onClick={() => void onAddShotAfter(shot)}
            >
              <Plus size={13} />
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              title={m2t('btnDuplicateShot')}
              onClick={() => void onDuplicateShot(shot)}
            >
              <Copy size={13} />
            </button>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--danger sc-btn--sm"
              title={m2t('btnDeleteShot')}
              onClick={() => void onDeleteShot(shot.id)}
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
};
