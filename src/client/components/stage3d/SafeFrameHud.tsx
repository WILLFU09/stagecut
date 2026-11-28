import { AlertTriangle } from 'lucide-react';
import React from 'react';
import { ASPECT_SPECS, computeVerticalFovDeg, type AspectRatio } from '../../../shared/presets';
import type { InterpolationMode, StageCameraRig } from '../../../shared/types';
import type { Locale } from '../../i18n';
import { getStage3DText } from './stage3dI18n';

export interface SafeFrameHudProps {
  visible: boolean;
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
  const vFov = computeVerticalFovDeg(activeRig.focalLengthMm, spec.aspectNum);
  const txt = getStage3DText(lang);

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

          {/* 80% Title / Subtitle Safe Bottom Zone Tick */}
          <div className="sc-stage3d-hud__title-safe" />

          {/* Top Telemetry Pills */}
          <div className="sc-stage3d-hud__topbar">
            <span className="sc-stage3d-hud__pill">
              <strong>{activeRig.focalLengthMm}mm</strong> · vFOV {vFov}° · {spec.ratio} (
              {spec.previewWidth}×{spec.previewHeight})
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
                ? 'A ➔ B MOTION'
                : interpolationMode === 'start_end'
                  ? activeSlot === 'B'
                    ? txt.slotFrameB
                    : txt.slotFrameA
                  : txt.slotFrameA}
            </span>
          </div>
        </>
      ) : null}

      {/* Non-Blocking 180° Axis Violation Banner */}
      {crossedAxis ? (
        <div className="sc-stage3d-hud__axis-alert">
          <AlertTriangle size={14} />
          <span>{txt.axisViolationWarning}</span>
        </div>
      ) : null}
    </div>
  );
};

export default SafeFrameHud;
