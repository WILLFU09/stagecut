import { AlertTriangle } from 'lucide-react';
import React from 'react';
import { ASPECT_SPECS, type AspectRatio } from '../../../shared/presets';
import type { InterpolationMode, StageCameraRig } from '../../../shared/types';
import type { Locale } from '../../i18n';
import { getStage3DText } from './stage3dI18n';

export interface SafeFrameHudProps {
  visible: boolean;
  isDraft: boolean;
  aspectRatio: AspectRatio;
  activeRig: StageCameraRig;
  interpolationMode: InterpolationMode;
  activeSlot: 'A' | 'B';
  isPreviewingMotion: boolean;
  crossedAxis: boolean;
  lang: Locale;
}

export const SafeFrameHud: React.FC<SafeFrameHudProps> = ({
  visible,
  isDraft,
  aspectRatio,
  activeRig,
  interpolationMode,
  activeSlot,
  isPreviewingMotion,
  crossedAxis,
  lang,
}) => {
  if (!visible && !crossedAxis) {
    return null;
  }

  const spec = ASPECT_SPECS[aspectRatio] ?? ASPECT_SPECS['16:9'];
  const txt = getStage3DText(lang);
  const lensInfo = txt.lensLabels[activeRig.focalLengthMm] ?? txt.lensLabels[35];

  return (
    <div className="sc-stage3d-hud" aria-hidden="true">
      {visible ? (
        <>
          {/* 90% Action Safe Box */}
          <div className="sc-stage3d-hud__action-safe">
            {/* Rule-of-Thirds 3×3 Grid */}
            <div className="sc-stage3d-hud__third-v sc-stage3d-hud__third-v--1" />
            <div className="sc-stage3d-hud__third-v sc-stage3d-hud__third-v--2" />
            <div className="sc-stage3d-hud__third-h sc-stage3d-hud__third-h--1" />
            <div className="sc-stage3d-hud__third-h sc-stage3d-hud__third-h--2" />

            {/* Center Optical Crosshair */}
            <div className="sc-stage3d-hud__crosshair" />
          </div>

          {/* 80% Title / Subtitle Safe Inner Zone */}
          <div className="sc-stage3d-hud__title-safe" />

          {/* Clean Plain-Language Telemetry Pills (Zero raw vFOV math!) */}
          <div className="sc-stage3d-hud__topbar">
            <span className="sc-stage3d-hud__pill">
              <strong>{lensInfo.short}</strong> · {spec.ratio}
            </span>

            <span
              className={`sc-stage3d-hud__pill ${
                isPreviewingMotion
                  ? 'sc-stage3d-hud__pill--preview'
                  : interpolationMode === 'start_end' && activeSlot === 'B'
                    ? 'sc-stage3d-hud__pill--b'
                    : 'sc-stage3d-hud__pill--a'
              }`}
            >
              {isPreviewingMotion
                ? txt.hudMotionPreview
                : interpolationMode === 'start_end'
                  ? activeSlot === 'B'
                    ? txt.slotFrameB
                    : txt.slotFrameA
                  : isDraft ? (lang === 'zh' ? '草稿' : 'Draft') : txt.hudLiveFrame}
              {isDraft && interpolationMode === 'start_end' && !isPreviewingMotion && (lang === 'zh' ? ' · 草稿' : ' · Draft')}
            </span>
          </div>
        </>
      ) : null}

      {/* Non-Blocking 180° Safe Line Banner */}
      {crossedAxis ? (
        <div className="sc-stage3d-hud__axis-alert">
          <AlertTriangle size={14} strokeWidth={1.75} aria-hidden="true" />
          <span>{txt.axisViolationWarning}</span>
        </div>
      ) : null}
    </div>
  );
};

export default SafeFrameHud;
