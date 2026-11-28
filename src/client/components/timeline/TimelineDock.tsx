import {
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Eye,
  EyeOff,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import {
  SCHEMA_VERSION,
  type AspectRatio,
  type SeriesBible,
  type ShotItem,
  type Storyboard,
} from '../../../shared/types';
import { saveStoryboardApi, toMediaUrl } from '../../api';
import { useM2I18n } from '../storyboard/m2I18n';
import {
  clampShotDuration,
  computeTimelineSlices,
  findSliceAtTime,
  formatSmpteTimecode,
  getEffectiveShotDuration,
  getTotalTimelineDuration,
} from './timelineMath';
import './timeline.css';

export interface TimelineDockProps {
  projectId: string;
  episodeId: string;
  aspectRatio: AspectRatio;
  fps?: number;
  bible: SeriesBible;
  storyboard: Storyboard | null;
  selectedShotId?: string | null;
  defaultCollapsed?: boolean;
  onSelectShot?: (shotId: string) => void;
  onOpenShotCabin?: (shot: ShotItem) => void;
  onSaveStoryboard?: (next: Storyboard) => Promise<void>;
  onNotify?: (msg: string) => void;
}

export const TimelineDock: React.FC<TimelineDockProps> = ({
  projectId,
  episodeId,
  aspectRatio,
  fps = 24,
  bible,
  storyboard,
  selectedShotId = null,
  defaultCollapsed = false,
  onSelectShot,
  onOpenShotCabin,
  onSaveStoryboard,
  onNotify,
}) => {
  const { m2t } = useM2I18n();
  const aspectSpec = ASPECT_SPECS[aspectRatio];

  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [pxPerSec, setPxPerSec] = useState(64);

  const [muteA1, setMuteA1] = useState(false);
  const [muteA2, setMuteA2] = useState(false);
  const [showSubtitles, setShowSubtitles] = useState(true);

  // Live drag-to-trim override (`shotId` -> preview `durationSec`) before pointerup saves
  const [trimPreview, setTrimPreview] = useState<{ shotId: string; durationSec: number } | null>(
    null,
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioA1Ref = useRef<HTMLAudioElement | null>(null);
  const audioA2Ref = useRef<HTMLAudioElement | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);
  const activeVideoSrcRef = useRef<string>('');
  const activeA1SrcRef = useRef<string>('');
  const activeA2SrcRef = useRef<string>('');

  const effectiveShots = useMemo(() => {
    const raw = storyboard?.shots ?? [];
    if (!trimPreview) return raw;
    return raw.map((sh) =>
      sh.id === trimPreview.shotId
        ? {
            ...sh,
            durationSec: trimPreview.durationSec,
            trimOutSec: undefined,
          }
        : sh,
    );
  }, [storyboard?.shots, trimPreview]);

  const slices = useMemo(
    () => computeTimelineSlices(effectiveShots, bible),
    [effectiveShots, bible],
  );
  const totalSec = useMemo(() => getTotalTimelineDuration(slices), [slices]);
  const currentSlice = useMemo(() => findSliceAtTime(slices, playheadSec), [slices, playheadSec]);

  const persistShotDuration = useCallback(
    async (shotId: string, nextDurationRaw: number): Promise<void> => {
      if (!storyboard) return;
      const nextDuration = clampShotDuration(nextDurationRaw);
      const updated: Storyboard = {
        ...storyboard,
        schemaVersion: SCHEMA_VERSION,
        shots: storyboard.shots.map((sh) =>
          sh.id === shotId
            ? {
                ...sh,
                durationSec: nextDuration,
                trimInSec: undefined,
                trimOutSec: undefined,
              }
            : sh,
        ),
      };
      if (onSaveStoryboard) {
        await onSaveStoryboard(updated);
      } else {
        await saveStoryboardApi(projectId, episodeId, updated);
      }
      onNotify?.(m2t('toastStoryboardSaved'));
    },
    [storyboard, onSaveStoryboard, projectId, episodeId, onNotify, m2t],
  );

  // Clamp playhead when total duration shrinks
  useEffect(() => {
    if (playheadSec > totalSec) {
      setPlayheadSec(Math.max(0, totalSec));
    }
  }, [totalSec, playheadSec]);

  // Jump playhead when user selects a different shot on Kanban while paused
  useEffect(() => {
    if (isPlaying || !selectedShotId) return;
    const targetSlice = slices.find((sl) => sl.shot.id === selectedShotId);
    if (targetSlice) {
      if (playheadSec < targetSlice.startSec || playheadSec >= targetSlice.endSec) {
        setPlayheadSec(targetSlice.startSec);
      }
    }
  }, [selectedShotId, isPlaying, slices, playheadSec]);

  // Master rAF clock advancing playheadSec smoothly
  useEffect(() => {
    if (!isPlaying || totalSec <= 0) {
      lastFrameTsRef.current = null;
      return;
    }

    let rafId = 0;
    const tick = (now: number): void => {
      const prev = lastFrameTsRef.current ?? now;
      const dt = Math.min(0.1, Math.max(0, (now - prev) / 1000));
      lastFrameTsRef.current = now;

      setPlayheadSec((cur) => {
        const next = cur + dt;
        if (next >= totalSec) {
          if (loop) {
            return 0;
          }
          setIsPlaying(false);
          return totalSec;
        }
        return next;
      });

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      lastFrameTsRef.current = null;
    };
  }, [isPlaying, totalSec, loop]);

  // Synchronize HTML5 <video>, <audio> A1 (Dialogue), and <audio> A2 (Ambience w/ Auto-Ducking)
  useEffect(() => {
    const vidEl = videoRef.current;
    const a1El = audioA1Ref.current;
    const a2El = audioA2Ref.current;

    if (!currentSlice) {
      vidEl?.pause();
      a1El?.pause();
      a2El?.pause();
      return;
    }

    const offsetInShot = Math.max(0, playheadSec - currentSlice.startSec);
    const mediaTime = currentSlice.trimInSec + offsetInShot;

    // 1. Video element sync (with hold-last-frame when shot duration > video natural duration)
    if (vidEl) {
      const vidUrl = currentSlice.activeVideo
        ? toMediaUrl(projectId, currentSlice.activeVideo.path)
        : '';
      if (vidUrl) {
        if (activeVideoSrcRef.current !== vidUrl) {
          activeVideoSrcRef.current = vidUrl;
          vidEl.src = vidUrl;
        }
        const naturalDur =
          Number.isFinite(vidEl.duration) && vidEl.duration > 0
            ? vidEl.duration
            : currentSlice.activeVideo?.durationSec ?? currentSlice.durationSec;

        if (mediaTime >= naturalDur - 0.04) {
          // Hold final frame cleanly until slice.endSec
          if (!vidEl.paused) vidEl.pause();
          if (Math.abs(vidEl.currentTime - Math.max(0, naturalDur - 0.05)) > 0.15) {
            try {
              vidEl.currentTime = Math.max(0, naturalDur - 0.05);
            } catch {
              // Ignore seek before metadata ready
            }
          }
        } else {
          if (Math.abs(vidEl.currentTime - mediaTime) > 0.22) {
            try {
              vidEl.currentTime = mediaTime;
            } catch {
              // Ignore seek before metadata ready
            }
          }
          if (isPlaying && vidEl.paused) {
            void vidEl.play().catch(() => {});
          } else if (!isPlaying && !vidEl.paused) {
            vidEl.pause();
          }
        }
      } else {
        activeVideoSrcRef.current = '';
        vidEl.pause();
      }
    }

    // 2. Track A1 (Dialogue TTS / Vocals Stem)
    const a1Url = currentSlice.dialogueAudioPath
      ? toMediaUrl(projectId, currentSlice.dialogueAudioPath)
      : '';
    let a1ActivelySpeaking = false;
    if (a1El) {
      a1El.muted = muteA1;
      if (a1Url && !muteA1) {
        if (activeA1SrcRef.current !== a1Url) {
          activeA1SrcRef.current = a1Url;
          a1El.src = a1Url;
        }
        const a1Dur = Number.isFinite(a1El.duration) && a1El.duration > 0 ? a1El.duration : 999;
        if (offsetInShot < a1Dur - 0.04) {
          a1ActivelySpeaking = Boolean(currentSlice.subtitleText || currentSlice.dialogueAudioPath);
          if (Math.abs(a1El.currentTime - offsetInShot) > 0.25) {
            try {
              a1El.currentTime = offsetInShot;
            } catch {
              // Ignore
            }
          }
          if (isPlaying && a1El.paused) {
            void a1El.play().catch(() => {});
          } else if (!isPlaying && !a1El.paused) {
            a1El.pause();
          }
        } else if (!a1El.paused) {
          a1El.pause();
        }
      } else {
        a1El.pause();
      }
    }

    // 3. Track A2 (Ambience Stem with automatic ducking when A1 speaks!)
    const a2Url = currentSlice.ambienceAudioPath
      ? toMediaUrl(projectId, currentSlice.ambienceAudioPath)
      : '';
    if (a2El) {
      a2El.muted = muteA2;
      const targetVol = a1ActivelySpeaking
        ? Math.min(1, currentSlice.ambienceGainLinear * 0.3)
        : Math.min(1, currentSlice.ambienceGainLinear);
      a2El.volume = Math.max(0, Math.min(1, targetVol));

      if (a2Url && !muteA2) {
        if (activeA2SrcRef.current !== a2Url) {
          activeA2SrcRef.current = a2Url;
          a2El.src = a2Url;
        }
        const a2Dur = Number.isFinite(a2El.duration) && a2El.duration > 0 ? a2El.duration : 999;
        if (offsetInShot < a2Dur - 0.04) {
          if (Math.abs(a2El.currentTime - offsetInShot) > 0.25) {
            try {
              a2El.currentTime = offsetInShot;
            } catch {
              // Ignore
            }
          }
          if (isPlaying && a2El.paused) {
            void a2El.play().catch(() => {});
          } else if (!isPlaying && !a2El.paused) {
            a2El.pause();
          }
        } else if (!a2El.paused) {
          a2El.pause();
        }
      } else {
        a2El.pause();
      }
    }
  }, [currentSlice, playheadSec, isPlaying, muteA1, muteA2, projectId]);

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    const updateFromClientX = (clientX: number): void => {
      const relX = Math.max(0, clientX - rect.left);
      const sec = Math.max(0, Math.min(totalSec, relX / pxPerSec));
      setPlayheadSec(sec);
      const hit = findSliceAtTime(slices, sec);
      if (hit) onSelectShot?.(hit.shot.id);
    };

    updateFromClientX(e.clientX);

    const onMove = (ev: PointerEvent): void => updateFromClientX(ev.clientX);
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleStartTrimDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    shot: ShotItem,
  ): void => {
    e.stopPropagation();
    e.preventDefault();
    setIsPlaying(false);
    const startX = e.clientX;
    const baseDur = getEffectiveShotDuration(shot);
    let latestDur = baseDur;

    const onMove = (ev: PointerEvent): void => {
      const deltaSec = (ev.clientX - startX) / pxPerSec;
      latestDur = clampShotDuration(baseDur + deltaSec);
      setTrimPreview({ shotId: shot.id, durationSec: latestDur });
    };

    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setTrimPreview(null);
      if (Math.abs(latestDur - baseDur) >= 0.05) {
        void persistShotDuration(shot.id, latestDur);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleJumpShot = (delta: -1 | 1): void => {
    if (slices.length === 0) return;
    const curIdx = currentSlice?.orderIndex ?? 0;
    const targetIdx = Math.max(0, Math.min(slices.length - 1, curIdx + delta));
    const target = slices[targetIdx];
    if (target) {
      setPlayheadSec(target.startSec);
      onSelectShot?.(target.shot.id);
    }
  };

  const activeShotForTrim =
    (selectedShotId
      ? storyboard?.shots.find((s) => s.id === selectedShotId)
      : undefined) ?? currentSlice?.shot;

  const hasSeparateStems = Boolean(
    currentSlice?.dialogueAudioPath || currentSlice?.ambienceAudioPath,
  );
  const currentStillUrl = currentSlice?.stillImagePath
    ? toMediaUrl(projectId, currentSlice.stillImagePath)
    : '';
  const hasCurrentVideo = Boolean(currentSlice?.activeVideo);

  const canvasWidthPx = Math.max(520, Math.ceil((totalSec + 1.5) * pxPerSec));
  const tickStepSec = pxPerSec >= 80 ? 1 : pxPerSec >= 42 ? 2 : 5;
  const rulerTicks: number[] = [];
  for (let s = 0; s <= Math.ceil(totalSec) + 1; s += tickStepSec) {
    rulerTicks.push(s);
  }

  return (
    <section className="sc-tl-dock" data-slot="m2-timeline-dock">
      {/* Hidden synchronized audio elements for A1 & A2 */}
      <audio ref={audioA1Ref} preload="auto" style={{ display: 'none' }} />
      <audio ref={audioA2Ref} preload="auto" style={{ display: 'none' }} />

      {/* Top Transport & Trim Control Bar */}
      <div className="sc-tl-header">
        <div className="sc-tl-header__left">
          <strong>{m2t('timelineTitle')}</strong>

          <button
            type="button"
            className="sc-btn sc-btn--sm"
            disabled={slices.length === 0}
            title={m2t('btnPrevShot')}
            onClick={() => handleJumpShot(-1)}
          >
            <SkipBack size={13} />
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--primary sc-btn--sm"
            disabled={slices.length === 0}
            onClick={() => {
              if (!isPlaying && playheadSec >= totalSec - 0.05) {
                setPlayheadSec(0);
              }
              setIsPlaying((prev) => !prev);
            }}
          >
            {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            <span>{isPlaying ? m2t('btnPause') : m2t('btnPlay')}</span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--sm"
            disabled={slices.length === 0}
            title={m2t('btnNextShot')}
            onClick={() => handleJumpShot(1)}
          >
            <SkipForward size={13} />
          </button>

          <button
            type="button"
            className={`sc-btn sc-btn--sm${loop ? ' sc-btn--primary' : ' sc-btn--ghost'}`}
            title={m2t('btnLoop')}
            onClick={() => setLoop((prev) => !prev)}
          >
            <Repeat size={13} />
          </button>

          <span className="sc-tl-timecode">
            {formatSmpteTimecode(playheadSec, fps)} / {formatSmpteTimecode(totalSec, fps)}
          </span>
        </div>

        {/* Selected Shot +/- Duration & Trim Controls */}
        {activeShotForTrim ? (
          <div className="sc-tl-header__center">
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              #{String(activeShotForTrim.index).padStart(2, '0')} {m2t('labelShotDurationAdjust')}:
            </span>
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() =>
                void persistShotDuration(
                  activeShotForTrim.id,
                  getEffectiveShotDuration(activeShotForTrim) - 0.5,
                )
              }
            >
              <Minus size={12} />
              <span>0.5s</span>
            </button>
            <span className="sc-badge">
              {getEffectiveShotDuration(activeShotForTrim).toFixed(1)}s
            </span>
            <button
              type="button"
              className="sc-btn sc-btn--sm"
              onClick={() =>
                void persistShotDuration(
                  activeShotForTrim.id,
                  getEffectiveShotDuration(activeShotForTrim) + 0.5,
                )
              }
            >
              <Plus size={12} />
              <span>0.5s</span>
            </button>
          </div>
        ) : null}

        <div className="sc-tl-header__right">
          <span className="sc-badge">{m2t('duckingBadge')}</span>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <span style={{ color: 'var(--text-secondary)' }}>{m2t('labelZoom')}</span>
            <input
              type="range"
              min={24}
              max={140}
              step={4}
              style={{ width: 88 }}
              value={pxPerSec}
              onChange={(e) => setPxPerSec(Number(e.target.value))}
            />
          </label>

          <button
            type="button"
            className="sc-btn sc-btn--ghost sc-btn--sm"
            onClick={() => setCollapsed((prev) => !prev)}
          >
            {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span>{collapsed ? m2t('btnExpandTimeline') : m2t('btnCollapseTimeline')}</span>
          </button>
        </div>
      </div>

      {!collapsed ? (
        slices.length === 0 ? (
          <div className="sc-media-empty" style={{ padding: '26px 16px' }}>
            <span>{m2t('timelineEmptyHint')}</span>
          </div>
        ) : (
          <div className="sc-tl-body">
            {/* Left Aspect-Locked Episode Preview Monitor */}
            <div className="sc-tl-monitor">
              <div
                className={`sc-tl-monitor__screen${
                  aspectSpec.aspectNum < 1 ? ' sc-tl-monitor__screen--vertical' : ''
                }`}
                style={{ aspectRatio: String(aspectSpec.aspectNum) }}
              >
                <video
                  ref={videoRef}
                  playsInline
                  muted={hasSeparateStems || muteA1}
                  style={{ display: hasCurrentVideo ? 'block' : 'none' }}
                />

                {!hasCurrentVideo && currentStillUrl ? (
                  <img src={currentStillUrl} alt={currentSlice?.shot.id ?? 'still'} />
                ) : null}

                {!hasCurrentVideo && !currentStillUrl ? (
                  <div className="sc-media-empty">
                    <Clapperboard size={20} />
                    <span>
                      {currentSlice
                        ? `#${currentSlice.shot.index} · ${
                            currentSlice.shot.title ?? currentSlice.shot.id
                          }`
                        : ''}
                    </span>
                  </div>
                ) : null}

                {/* Burned-style S1 Subtitle Overlay */}
                {showSubtitles && currentSlice?.subtitleText ? (
                  <div className="sc-tl-subtitle-overlay">
                    {currentSlice.speakerName ? (
                      <strong>{currentSlice.speakerName}:</strong>
                    ) : null}
                    <span>{currentSlice.subtitleText}</span>
                  </div>
                ) : null}
              </div>

              {currentSlice ? (
                <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  #{String(currentSlice.shot.index).padStart(2, '0')} ·{' '}
                  {currentSlice.shot.shotSize} {currentSlice.shot.focalLengthMm}mm ·{' '}
                  {currentSlice.durationSec.toFixed(1)}s
                </div>
              ) : null}
            </div>

            {/* Right Multi-Track Lanes: Ruler + V1 + A1 + A2 + S1 */}
            <div className="sc-tl-tracks-wrap">
              <div className="sc-tl-track-headers">
                <div className="sc-tl-ruler-corner">{aspectSpec.ratio} · {fps}fps</div>

                <div className="sc-tl-track-label">
                  <span>{m2t('trackV1')}</span>
                </div>

                <div className="sc-tl-track-label">
                  <span>{m2t('trackA1')}</span>
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm"
                    style={{ padding: '2px 5px' }}
                    title={muteA1 ? m2t('unmuteTrack') : m2t('muteTrack')}
                    onClick={() => setMuteA1((m) => !m)}
                  >
                    {muteA1 ? <VolumeX size={13} color="var(--danger)" /> : <Volume2 size={13} />}
                  </button>
                </div>

                <div className="sc-tl-track-label">
                  <span>{m2t('trackA2')}</span>
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm"
                    style={{ padding: '2px 5px' }}
                    title={muteA2 ? m2t('unmuteTrack') : m2t('muteTrack')}
                    onClick={() => setMuteA2((m) => !m)}
                  >
                    {muteA2 ? <VolumeX size={13} color="var(--danger)" /> : <Volume2 size={13} />}
                  </button>
                </div>

                <div className="sc-tl-track-label">
                  <span>{m2t('trackS1')}</span>
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm"
                    style={{ padding: '2px 5px' }}
                    title={m2t('toggleSubtitles')}
                    onClick={() => setShowSubtitles((s) => !s)}
                  >
                    {showSubtitles ? <Eye size={13} /> : <EyeOff size={13} color="var(--text-muted)" />}
                  </button>
                </div>
              </div>

              <div className="sc-tl-scroll">
                <div className="sc-tl-canvas" style={{ width: canvasWidthPx }}>
                  {/* Scrubbable Time Ruler */}
                  <div className="sc-tl-ruler" onPointerDown={handleRulerPointerDown}>
                    {rulerTicks.map((sec) => (
                      <div
                        key={sec}
                        className="sc-tl-ruler__tick"
                        style={{ left: sec * pxPerSec }}
                      >
                        {sec}s
                      </div>
                    ))}
                  </div>

                  {/* V1 Video / Keyframe Track */}
                  <div className="sc-tl-lane">
                    {slices.map((sl) => {
                      const left = sl.startSec * pxPerSec;
                      const width = Math.max(24, sl.durationSec * pxPerSec - 2);
                      const isSelected =
                        selectedShotId === sl.shot.id || currentSlice?.shot.id === sl.shot.id;
                      return (
                        <div
                          key={sl.shot.id}
                          className={`sc-tl-clip sc-tl-clip--v1${
                            isSelected ? ' sc-tl-clip--v1-active' : ''
                          }`}
                          style={{ left, width }}
                          onClick={() => {
                            setPlayheadSec(sl.startSec + 0.001);
                            onSelectShot?.(sl.shot.id);
                          }}
                          onDoubleClick={() => onOpenShotCabin?.(sl.shot)}
                        >
                          <span>
                            #{sl.shot.index} {sl.shot.title ?? sl.shot.shotSize} (
                            {sl.durationSec.toFixed(1)}s)
                          </span>
                          <div
                            className="sc-tl-trim-handle"
                            onPointerDown={(e) => handleStartTrimDrag(e, sl.shot)}
                          />
                        </div>
                      );
                    })}
                  </div>

                  {/* A1 Dialogue Track */}
                  <div className="sc-tl-lane">
                    {slices.map((sl) => {
                      const left = sl.startSec * pxPerSec;
                      const width = Math.max(24, sl.durationSec * pxPerSec - 2);
                      const hasAudio = Boolean(sl.dialogueAudioPath);
                      return (
                        <div
                          key={sl.shot.id}
                          className={`sc-tl-clip sc-tl-clip--a1${
                            hasAudio ? '' : ' sc-tl-clip--empty'
                          }`}
                          style={{ left, width }}
                          onClick={() => {
                            setPlayheadSec(sl.startSec + 0.001);
                            onSelectShot?.(sl.shot.id);
                          }}
                        >
                          <span>
                            {hasAudio
                              ? `A1 · ${sl.speakerName ?? sl.shot.audioTracks.dialogueEngine ?? 'TTS'}`
                              : '—'}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* A2 Ambience Stem Track */}
                  <div className="sc-tl-lane">
                    {slices.map((sl) => {
                      const left = sl.startSec * pxPerSec;
                      const width = Math.max(24, sl.durationSec * pxPerSec - 2);
                      const hasAmb = Boolean(sl.ambienceAudioPath);
                      return (
                        <div
                          key={sl.shot.id}
                          className={`sc-tl-clip sc-tl-clip--a2${
                            hasAmb ? '' : ' sc-tl-clip--empty'
                          }`}
                          style={{ left, width }}
                          onClick={() => {
                            setPlayheadSec(sl.startSec + 0.001);
                            onSelectShot?.(sl.shot.id);
                          }}
                        >
                          <span>
                            {hasAmb
                              ? `A2 · ${sl.shot.audioTracks.stemMode ?? 'Ambience'}`
                              : '—'}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* S1 Subtitle Track */}
                  <div className="sc-tl-lane">
                    {slices.map((sl) => {
                      const left = sl.startSec * pxPerSec;
                      const width = Math.max(24, sl.durationSec * pxPerSec - 2);
                      const hasSub = Boolean(sl.subtitleText);
                      return (
                        <div
                          key={sl.shot.id}
                          className={`sc-tl-clip sc-tl-clip--s1${
                            hasSub ? '' : ' sc-tl-clip--empty'
                          }`}
                          style={{ left, width }}
                          onClick={() => {
                            setPlayheadSec(sl.startSec + 0.001);
                            onSelectShot?.(sl.shot.id);
                          }}
                        >
                          <span>
                            {hasSub
                              ? `${sl.speakerName ? `${sl.speakerName}: ` : ''}${sl.subtitleText}`
                              : '—'}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Spanning Playhead Cursor */}
                  <div
                    className="sc-tl-playhead"
                    style={{ left: playheadSec * pxPerSec }}
                  />
                </div>
              </div>
            </div>
          </div>
        )
      ) : null}
    </section>
  );
};

export const MultiTrackTimeline = TimelineDock;
export default TimelineDock;
