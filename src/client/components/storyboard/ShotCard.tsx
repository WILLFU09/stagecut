import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Box,
  Check,
  CheckCircle2,
  Clapperboard,
  Copy,
  MoreHorizontal,
  Plus,
  Trash2,
} from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import type { AspectRatio, SeriesBible, ShotItem } from '../../../shared/types';
import { toMediaUrl } from '../../api';
import { isImeComposing } from '../../motion';
import { PorcelainSelect } from '../PorcelainSelect';
import { formatShotSizeLabel, useM2I18n } from './m2I18n';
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
  const { lang, m2t } = useM2I18n();
  const aspectSpec = ASPECT_SPECS[aspectRatio];

  const [dragOver, setDragOver] = useState(false);
  const [dialogueDraft, setDialogueDraft] = useState(shot.dialogue);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [justCopied, setJustCopied] = useState(false);

  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const copyFeedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setDialogueDraft(shot.dialogue);
  }, [shot.dialogue]);

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current !== null) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
    };
  }, []);

  // Dismiss `⋯` menu on outside pointerdown or Escape key
  useEffect(() => {
    if (!menuOpen) {
      setConfirmingDelete(false);
      return;
    }

    const handlePointerDownOutside = (e: PointerEvent): void => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDownOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDownOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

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

  const handlePrimaryCopyAndCatch = async (): Promise<void> => {
    await onShootInFlow(shot);
    setJustCopied(true);
    if (copyFeedbackTimerRef.current !== null) {
      window.clearTimeout(copyFeedbackTimerRef.current);
    }
    copyFeedbackTimerRef.current = window.setTimeout(() => {
      setJustCopied(false);
    }, 2200);
  };

  const showArmedState = isFocusedForIngest || justCopied;
  const readableShotSize = formatShotSizeLabel(shot.shotSize, lang);

  const cardClassNames = [
    'sc-shot-card',
    isSelected || isTimelineActive ? 'sc-shot-card--selected' : '',
    isFocusedForIngest ? 'sc-shot-card--focused' : '',
    dragOver ? 'sc-shot-card--dragover' : '',
    menuOpen ? 'sc-shot-card--menu-open' : '',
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
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={handleDrop}
    >
      {/* Top Header: Checkbox + Index + Plain-Language Lens/Duration Pills + Compact `⋯` Menu */}
      <div className="sc-shot-card__top" onClick={(e) => e.stopPropagation()}>
        <label className="sc-shot-card__check-wrap">
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggleSelect(shot.id)}
          />
          <code className="sc-shot-card__index">#{String(shot.index).padStart(2, '0')}</code>
          <span title={shot.title ?? shot.id}>{shot.title ?? shot.id}</span>
        </label>

        <div className="sc-shot-card__pills">
          <span className="sc-badge sc-badge--lens">
            {readableShotSize} · {shot.focalLengthMm}mm
          </span>
          <span className="sc-badge sc-badge--mono sc-tabular-nums">
            {shot.durationSec.toFixed(1)}s
          </span>

          <div className="sc-shot-menu-wrap" ref={menuWrapRef}>
            <button
              type="button"
              className={`sc-shot-more-btn${menuOpen ? ' sc-shot-more-btn--open' : ''}`}
              aria-label={m2t('btnMoreActions')}
              aria-expanded={menuOpen}
              title={m2t('btnMoreActions')}
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              <MoreHorizontal size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>

            {menuOpen ? (
              <div className="sc-shot-popover" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="sc-shot-popover__item"
                  disabled={!canMoveUp}
                  onClick={() => {
                    setMenuOpen(false);
                    void onMoveShot(shot.id, -1);
                  }}
                >
                  <ArrowUp size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{m2t('btnMoveUp')}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="sc-shot-popover__item"
                  disabled={!canMoveDown}
                  onClick={() => {
                    setMenuOpen(false);
                    void onMoveShot(shot.id, 1);
                  }}
                >
                  <ArrowDown size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{m2t('btnMoveDown')}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="sc-shot-popover__item"
                  onClick={() => {
                    setMenuOpen(false);
                    void onDuplicateShot(shot);
                  }}
                >
                  <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{m2t('btnDuplicateShot')}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  className="sc-shot-popover__item"
                  onClick={() => {
                    setMenuOpen(false);
                    void onAddShotAfter(shot);
                  }}
                >
                  <Plus size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{m2t('btnInsertShotBelow')}</span>
                </button>

                <div className="sc-shot-popover__divider" />

                {!confirmingDelete ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="sc-shot-popover__item sc-shot-popover__item--danger"
                    onClick={() => setConfirmingDelete(true)}
                  >
                    <Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />
                    <span>{m2t('btnDeleteShot')}</span>
                  </button>
                ) : (
                  <div className="sc-shot-popover__confirm-row">
                    <button
                      type="button"
                      className="sc-btn sc-btn--sm sc-shot-popover__confirm-btn"
                      onClick={() => {
                        setMenuOpen(false);
                        setConfirmingDelete(false);
                        void onDeleteShot(shot.id);
                      }}
                    >
                      <Trash2 size={12} strokeWidth={1.75} aria-hidden="true" />
                      <span>{m2t('btnConfirmDeleteShot')}</span>
                    </button>
                    <button
                      type="button"
                      className="sc-btn sc-btn--ghost sc-btn--sm"
                      onClick={() => setConfirmingDelete(false)}
                    >
                      <span>{m2t('btnCancelDelete')}</span>
                    </button>
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {/* Aspect-Locked Optical Viewfinder Viewport */}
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
            <Clapperboard size={22} strokeWidth={1.75} aria-hidden="true" />
            <span>{m2t('placeholderNoMedia')}</span>
          </div>
        )}

        {/* Top-left & Top-right Optical HUD Telemetry Badges */}
        <div className="sc-aspect-viewport__overlays">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            <span className="sc-badge sc-badge--hud sc-badge--hud-lens">
              {shot.focalLengthMm}mm · {shot.shotSize}
            </span>
            {shot.interpolationMode === 'start_end' ? (
              <span className="sc-badge sc-badge--hud sc-badge--ab">{m2t('badgeStartEnd')}</span>
            ) : null}
            {isBlockoutOnly ? (
              <span className="sc-badge sc-badge--hud">{m2t('badgeBlockoutFallback')}</span>
            ) : null}
            {hasQueuedTask ? (
              <span className="sc-badge sc-badge--hud sc-badge--queued">
                {m2t('badgeQueuedTask')}
              </span>
            ) : null}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {shot.continuityAudit ? (
              shot.continuityAudit.passed ? (
                <span className="sc-badge sc-badge--hud sc-badge--ready">
                  <CheckCircle2 size={11} strokeWidth={1.75} aria-hidden="true" />
                  <span>{m2t('badgeAuditPassed')}</span>
                </span>
              ) : (
                <span className="sc-badge sc-badge--hud sc-badge--danger">
                  <AlertTriangle size={11} strokeWidth={1.75} aria-hidden="true" />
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

        <div
          className={`sc-drop-mask${dragOver ? ' sc-drop-mask--visible' : ''}`}
          aria-hidden={!dragOver}
        >
          {m2t('dropOverlayHint')}
        </div>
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
          <PorcelainSelect
            size="sm"
            ariaLabel={m2t('labelSpeaker')}
            value={shot.speakerCharacterId ?? ''}
            onChange={handleSpeakerChange}
            options={[
              { value: '', label: m2t('speakerNone') },
              ...bible.characters.map((ch) => ({
                value: ch.id,
                label: ch.name,
              })),
            ]}
          />

          <input
            className="sc-input"
            value={dialogueDraft}
            placeholder={m2t('placeholderDialogue')}
            onChange={(e) => setDialogueDraft(e.target.value)}
            onBlur={commitDialogueIfChanged}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
          />
        </div>
      </div>

      {/* Clean 2-Button Footer: Primary Copy & Auto-Catch + Secondary 3D Stage & Versions */}
      <div className="sc-shot-card__footer" onClick={(e) => e.stopPropagation()}>
        <div className="sc-shot-card__footer-ctas">
          <button
            type="button"
            className={`sc-btn sc-btn--sm sc-shot-cta-primary${
              showArmedState ? ' sc-shot-cta-primary--armed' : ' sc-btn--primary'
            }`}
            title={showArmedState ? m2t('btnShootInFlowArmed') : m2t('btnShootInFlow')}
            onClick={() => void handlePrimaryCopyAndCatch()}
          >
            <span className="sc-shot-cta-icon" key={showArmedState ? 'armed' : 'idle'} aria-hidden="true">
              {showArmedState ? (
                <Check size={13} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
              )}
            </span>
            <span className="sc-shot-cta-label">
              {showArmedState ? m2t('btnShootInFlowArmed') : m2t('btnShootInFlowShort')}
            </span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--sm sc-shot-cta-secondary"
            onClick={() => onOpenCabin(shot)}
          >
            <Box size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{m2t('btnOpenCabin')}</span>
          </button>
        </div>
      </div>
    </article>
  );
};
