import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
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
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ASPECT_SPECS } from '../../../shared/presets';
import {
  SCHEMA_VERSION,
  type AspectRatio,
  type BgmMuteWindow,
  type SeriesBible,
  type ShotItem,
  type Storyboard,
} from '../../../shared/types';
import { saveStoryboardApi, toMediaUrl } from '../../api';
import { isImeComposing } from '../../motion';
import { formatShotSizeLabel, useM2I18n } from '../storyboard/m2I18n';
import {
  applyShotDurationPreservingTrimIn,
  clampMuteWindowBounds,
  clampShotDuration,
  computeMovedMuteWindow,
  computeTimelineSlices,
  findSliceAtTime,
  formatSmpteTimecode,
  getEffectiveShotDuration,
  getTotalTimelineDuration,
  MIN_MUTE_WINDOW_SEC,
  reorderShotInList,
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
  const { lang, m2t } = useM2I18n();
  const aspectSpec = ASPECT_SPECS[aspectRatio];

  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [pxPerSec, setPxPerSec] = useState(64);
  const [isScrubbing, setIsScrubbing] = useState(false);

  const [muteA1, setMuteA1] = useState(false);
  const [muteA2, setMuteA2] = useState(false);
  const [muteA3, setMuteA3] = useState(false);
  const [showSubtitles, setShowSubtitles] = useState(true);

  // Live drag-to-trim override (`shotId` -> preview `durationSec`) before pointerup saves
  const [trimPreview, setTrimPreview] = useState<{ shotId: string; durationSec: number } | null>(
    null,
  );
  // Live drag override for A3 BGM silence-cut window move / left-edge / right-edge resize
  const [muteWindowPreview, setMuteWindowPreview] = useState<BgmMuteWindow | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioA1Ref = useRef<HTMLAudioElement | null>(null);
  const audioA2Ref = useRef<HTMLAudioElement | null>(null);
  const audioA3Ref = useRef<HTMLAudioElement | null>(null);
  const lastFrameTsRef = useRef<number | null>(null);
  const activeVideoSrcRef = useRef<string>('');
  const activeA1SrcRef = useRef<string>('');
  const activeA2SrcRef = useRef<string>('');
  const activeA3SrcRef = useRef<string>('');

  const activeBgmCandidate = useMemo(() => {
    const activeId = storyboard?.bgmSettings?.activeBgmId;
    if (!activeId || !storyboard?.bgmCandidates) return undefined;
    return storyboard.bgmCandidates.find((c) => c.id === activeId);
  }, [storyboard?.bgmCandidates, storyboard?.bgmSettings?.activeBgmId]);

  const bgmMuteWindows = useMemo(() => {
    const base = storyboard?.bgmSettings?.muteWindows ?? [];
    if (!muteWindowPreview) return base;
    return base.map((w) => (w.id === muteWindowPreview.id ? muteWindowPreview : w));
  }, [storyboard?.bgmSettings?.muteWindows, muteWindowPreview]);

  const effectiveShots = useMemo(() => {
    const raw = storyboard?.shots ?? [];
    if (!trimPreview) return raw;
    return raw.map((sh) =>
      sh.id === trimPreview.shotId
        ? applyShotDurationPreservingTrimIn(sh, trimPreview.durationSec)
        : sh,
    );
  }, [storyboard?.shots, trimPreview]);

  const slices = useMemo(
    () => computeTimelineSlices(effectiveShots, bible),
    [effectiveShots, bible],
  );
  const totalSec = useMemo(() => getTotalTimelineDuration(slices), [slices]);
  const currentSlice = useMemo(() => findSliceAtTime(slices, playheadSec), [slices, playheadSec]);

  const togglePlayPause = useCallback((): void => {
    if (slices.length === 0) return;
    setIsPlaying((prev) => {
      if (!prev && playheadSec >= totalSec - 0.05) {
        setPlayheadSec(0);
      }
      return !prev;
    });
  }, [slices.length, playheadSec, totalSec]);

  // Spacebar shortcut to Play / Pause when focus is not inside form fields or an open <dialog>
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (isImeComposing(e)) return;
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (slices.length === 0) return;
      if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return;

      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          tag === 'A' ||
          tag === 'VIDEO' ||
          tag === 'AUDIO' ||
          target.isContentEditable
        ) {
          return;
        }
      }

      e.preventDefault();
      togglePlayPause();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [slices.length, togglePlayPause]);

  const persistStoryboardChanges = useCallback(
    async (updated: Storyboard, toastMsg?: string): Promise<void> => {
      if (onSaveStoryboard) {
        await onSaveStoryboard(updated);
      } else {
        await saveStoryboardApi(projectId, episodeId, updated);
      }
      if (toastMsg) {
        onNotify?.(toastMsg);
      }
    },
    [onSaveStoryboard, projectId, episodeId, onNotify],
  );

  const persistShotDuration = useCallback(
    async (shotId: string, nextDurationRaw: number): Promise<void> => {
      if (!storyboard) return;
      const updated: Storyboard = {
        ...storyboard,
        schemaVersion: SCHEMA_VERSION,
        shots: storyboard.shots.map((sh) =>
          sh.id === shotId ? applyShotDurationPreservingTrimIn(sh, nextDurationRaw) : sh,
        ),
      };
      await persistStoryboardChanges(updated, m2t('toastStoryboardSaved'));
    },
    [storyboard, persistStoryboardChanges, m2t],
  );

  const handleReorderSelectedShot = useCallback(
    async (shotId: string, direction: -1 | 1): Promise<void> => {
      if (!storyboard) return;
      const reordered = reorderShotInList(storyboard.shots, shotId, direction);
      if (!reordered) return;
      const updated: Storyboard = {
        ...storyboard,
        schemaVersion: SCHEMA_VERSION,
        shots: reordered,
      };
      await persistStoryboardChanges(
        updated,
        lang === 'zh'
          ? direction < 0
            ? '✓ 镜头已前移并重新顺号'
            : '✓ 镜头已后移并重新顺号'
          : direction < 0
            ? '✓ Moved shot earlier'
            : '✓ Moved shot later',
      );
      onSelectShot?.(shotId);
    },
    [storyboard, persistStoryboardChanges, lang, onSelectShot],
  );

  const persistMuteWindows = useCallback(
    async (nextWindows: BgmMuteWindow[], toastMsg?: string): Promise<void> => {
      if (!storyboard) return;
      const updated: Storyboard = {
        ...storyboard,
        schemaVersion: SCHEMA_VERSION,
        bgmSettings: {
          volumeDb: storyboard.bgmSettings?.volumeDb ?? -10,
          duckUnderDialogue: storyboard.bgmSettings?.duckUnderDialogue ?? true,
          ...storyboard.bgmSettings,
          muteWindows: nextWindows,
        },
      };
      await persistStoryboardChanges(updated, toastMsg);
    },
    [storyboard, persistStoryboardChanges],
  );

  const handleAddMuteWindowAtPlayhead = useCallback(async (): Promise<void> => {
    if (!storyboard || totalSec < MIN_MUTE_WINDOW_SEC) return;
    const base = storyboard.bgmSettings?.muteWindows ?? [];
    const span = Math.min(1.2, Math.max(MIN_MUTE_WINDOW_SEC, totalSec * 0.15));
    const rawStart = Math.min(Math.max(0, playheadSec), Math.max(0, totalSec - MIN_MUTE_WINDOW_SEC));
    const draft = clampMuteWindowBounds(
      {
        id: `mute_${Date.now().toString(36)}`,
        label: lang === 'zh' ? '静音断崖' : 'Silence Cut',
        startSec: rawStart,
        endSec: rawStart + span,
      },
      rawStart,
      rawStart + span,
      totalSec,
    );
    await persistMuteWindows(
      [...base, draft],
      lang === 'zh'
        ? `✓ 已在 ${draft.startSec}s–${draft.endSec}s 添加 BGM 静音窗`
        : `✓ Added BGM silence window (${draft.startSec}s–${draft.endSec}s)`,
    );
  }, [storyboard, totalSec, playheadSec, lang, persistMuteWindows]);

  const handleDeleteMuteWindow = useCallback(
    async (windowId: string): Promise<void> => {
      if (!storyboard) return;
      const base = storyboard.bgmSettings?.muteWindows ?? [];
      await persistMuteWindows(
        base.filter((w) => w.id !== windowId),
        lang === 'zh' ? '已删除该 BGM 静音窗' : 'Removed BGM silence window',
      );
    },
    [storyboard, persistMuteWindows, lang],
  );

  const handleStartMuteWindowDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    mw: BgmMuteWindow,
    mode: 'move' | 'start' | 'end',
  ): void => {
    e.stopPropagation();
    e.preventDefault();
    setIsPlaying(false);
    const originX = e.clientX;
    const origStart = mw.startSec;
    const origEnd = mw.endSec;
    const origWidth = Math.max(MIN_MUTE_WINDOW_SEC, origEnd - origStart);
    let latest: BgmMuteWindow = mw;

    const onMove = (ev: PointerEvent): void => {
      const deltaSec = (ev.clientX - originX) / pxPerSec;
      if (mode === 'move') {
        latest = computeMovedMuteWindow(mw, deltaSec, totalSec);
      } else if (mode === 'start') {
        const nextStart = Math.min(origEnd - MIN_MUTE_WINDOW_SEC, origStart + deltaSec);
        latest = clampMuteWindowBounds(mw, nextStart, origEnd, totalSec);
      } else {
        const nextEnd = Math.max(origStart + MIN_MUTE_WINDOW_SEC, origEnd + deltaSec);
        latest = clampMuteWindowBounds(mw, origStart, nextEnd, totalSec);
      }
      setMuteWindowPreview(latest);
    };

    const onEnd = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      setMuteWindowPreview(null);
      if (
        Math.abs(latest.startSec - origStart) >= 0.05 ||
        Math.abs(latest.endSec - origEnd) >= 0.05
      ) {
        const base = storyboard?.bgmSettings?.muteWindows ?? [];
        void persistMuteWindows(
          base.map((w) => (w.id === mw.id ? latest : w)),
          lang === 'zh'
            ? `✓ 静音窗已调整至 ${latest.startSec}s–${latest.endSec}s`
            : `✓ Silence window updated (${latest.startSec}s–${latest.endSec}s)`,
        );
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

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
    const a3El = audioA3Ref.current;

    if (!currentSlice) {
      vidEl?.pause();
      a1El?.pause();
      a2El?.pause();
      a3El?.pause();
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

    // 4. Track A3 (Flow Music Episode BGM with Auto-Ducking + -∞ dB Silence Cut Windows)
    const a3Url = activeBgmCandidate?.path ? toMediaUrl(projectId, activeBgmCandidate.path) : '';
    if (a3El) {
      a3El.muted = muteA3;
      const inMuteWindow = bgmMuteWindows.some(
        (mw) => playheadSec >= mw.startSec && playheadSec <= mw.endSec,
      );
      const baseVolDb = storyboard?.bgmSettings?.volumeDb ?? -10;
      const baseLinear = Math.max(0, Math.min(1, Math.pow(10, baseVolDb / 20)));
      const duckEnabled = storyboard?.bgmSettings?.duckUnderDialogue !== false;
      const a3Vol = inMuteWindow
        ? 0
        : duckEnabled && a1ActivelySpeaking
          ? Math.min(1, baseLinear * 0.28)
          : baseLinear;
      a3El.volume = a3Vol;

      if (a3Url && !muteA3 && totalSec > 0) {
        if (activeA3SrcRef.current !== a3Url) {
          activeA3SrcRef.current = a3Url;
          a3El.src = a3Url;
        }
        const a3Dur = Number.isFinite(a3El.duration) && a3El.duration > 0.2 ? a3El.duration : 0;
        const targetTime = a3Dur > 0 ? playheadSec % a3Dur : playheadSec;
        if (Math.abs(a3El.currentTime - targetTime) > 0.3) {
          try {
            a3El.currentTime = targetTime;
          } catch {
            // Ignore seek before metadata ready
          }
        }
        if (isPlaying && a3El.paused) {
          void a3El.play().catch(() => {});
        } else if (!isPlaying && !a3El.paused) {
          a3El.pause();
        }
      } else {
        a3El.pause();
      }
    }
  }, [
    currentSlice,
    playheadSec,
    isPlaying,
    muteA1,
    muteA2,
    muteA3,
    projectId,
    activeBgmCandidate,
    bgmMuteWindows,
    storyboard?.bgmSettings?.volumeDb,
    storyboard?.bgmSettings?.duckUnderDialogue,
    totalSec,
  ]);

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect();
    setIsScrubbing(true);

    const updateFromClientX = (clientX: number): void => {
      const relX = Math.max(0, clientX - rect.left);
      const sec = Math.max(0, Math.min(totalSec, relX / pxPerSec));
      setPlayheadSec(sec);
      const hit = findSliceAtTime(slices, sec);
      if (hit) onSelectShot?.(hit.shot.id);
    };

    updateFromClientX(e.clientX);

    const onMove = (ev: PointerEvent): void => updateFromClientX(ev.clientX);
    const onEnd = (): void => {
      setIsScrubbing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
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

    const onEnd = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      setTrimPreview(null);
      if (Math.abs(latestDur - baseDur) >= 0.05) {
        void persistShotDuration(shot.id, latestDur);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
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
  const isDraggingTimeline = isScrubbing || trimPreview !== null || muteWindowPreview !== null;
  const activeShotOrderIndex = activeShotForTrim
    ? slices.findIndex((sl) => sl.shot.id === activeShotForTrim.id)
    : -1;

  const canvasWidthPx = Math.max(520, Math.ceil((totalSec + 1.5) * pxPerSec));
  const tickStepSec = pxPerSec >= 80 ? 1 : pxPerSec >= 42 ? 2 : 5;
  const rulerTicks: number[] = [];
  for (let s = 0; s <= Math.ceil(totalSec) + 1; s += tickStepSec) {
    rulerTicks.push(s);
  }

  return (
    <section
      className={`sc-tl-dock${collapsed ? ' sc-tl-dock--collapsed' : ''}`}
      data-slot="m2-timeline-dock"
    >
      {/* Hidden synchronized audio elements for A1, A2 & A3 */}
      <audio ref={audioA1Ref} preload="auto" style={{ display: 'none' }} />
      <audio ref={audioA2Ref} preload="auto" style={{ display: 'none' }} />
      <audio ref={audioA3Ref} loop preload="auto" style={{ display: 'none' }} />

      {/* Top Transport & Trim Control Bar */}
      <div className="sc-tl-header">
        <div className="sc-tl-header__left">
          <strong className="sc-tl-title">{m2t('timelineTitle')}</strong>

          <button
            type="button"
            className="sc-btn sc-btn--sm"
            disabled={slices.length === 0}
            aria-label={m2t('btnPrevShot')}
            title={m2t('btnPrevShot')}
            onClick={() => handleJumpShot(-1)}
          >
            <SkipBack size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--primary sc-btn--sm"
            disabled={slices.length === 0}
            title={m2t('shortcutSpaceHint')}
            onClick={togglePlayPause}
          >
            <span className="sc-tl-play-icon" key={isPlaying ? 'pause' : 'play'} aria-hidden="true">
              {isPlaying ? (
                <Pause size={13} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Play size={13} strokeWidth={1.75} aria-hidden="true" />
              )}
            </span>
            <span>{isPlaying ? m2t('btnPause') : m2t('btnPlay')}</span>
          </button>

          <button
            type="button"
            className="sc-btn sc-btn--sm"
            disabled={slices.length === 0}
            aria-label={m2t('btnNextShot')}
            title={m2t('btnNextShot')}
            onClick={() => handleJumpShot(1)}
          >
            <SkipForward size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <button
            type="button"
            className={`sc-btn sc-btn--sm${loop ? ' sc-btn--primary' : ' sc-btn--ghost'}`}
            aria-label={m2t('btnLoop')}
            aria-pressed={loop}
            title={m2t('btnLoop')}
            onClick={() => setLoop((prev) => !prev)}
          >
            <Repeat size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <span className="sc-tl-timecode sc-tabular-nums">
            {formatSmpteTimecode(playheadSec, fps)} / {formatSmpteTimecode(totalSec, fps)}
          </span>
        </div>

        {/* Selected Shot Reorder + Duration & Trim Controls (Preserves trimInSec) */}
        {activeShotForTrim ? (
          <div className="sc-tl-header__center">
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              #{String(activeShotForTrim.index).padStart(2, '0')}
            </span>

            {slices.length > 1 ? (
              <div className="sc-tl-reorder-group">
                <button
                  type="button"
                  className="sc-btn sc-btn--sm sc-btn--ghost"
                  disabled={activeShotOrderIndex <= 0}
                  title={lang === 'zh' ? '将当前镜头前移一位' : 'Move shot earlier'}
                  aria-label={lang === 'zh' ? '镜头前移' : 'Move shot earlier'}
                  onClick={() => void handleReorderSelectedShot(activeShotForTrim.id, -1)}
                >
                  <ArrowLeft size={12} strokeWidth={1.85} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn--sm sc-btn--ghost"
                  disabled={activeShotOrderIndex < 0 || activeShotOrderIndex >= slices.length - 1}
                  title={lang === 'zh' ? '将当前镜头后移一位' : 'Move shot later'}
                  aria-label={lang === 'zh' ? '镜头后移' : 'Move shot later'}
                  onClick={() => void handleReorderSelectedShot(activeShotForTrim.id, 1)}
                >
                  <ArrowRight size={12} strokeWidth={1.85} aria-hidden="true" />
                </button>
              </div>
            ) : null}

            <button
              type="button"
              className="sc-btn sc-btn--sm sc-tabular-nums"
              onClick={() =>
                void persistShotDuration(
                  activeShotForTrim.id,
                  getEffectiveShotDuration(activeShotForTrim) - 0.5,
                )
              }
            >
              <Minus size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>0.5s</span>
            </button>
            <span
              className="sc-badge sc-tabular-nums"
              title={
                typeof activeShotForTrim.trimInSec === 'number' && activeShotForTrim.trimInSec > 0
                  ? lang === 'zh'
                    ? `保留原片入点 In ${activeShotForTrim.trimInSec.toFixed(1)}s`
                    : `Preserving trim-in ${activeShotForTrim.trimInSec.toFixed(1)}s`
                  : undefined
              }
            >
              {typeof activeShotForTrim.trimInSec === 'number' && activeShotForTrim.trimInSec > 0
                ? `In ${activeShotForTrim.trimInSec.toFixed(1)}s · `
                : ''}
              {getEffectiveShotDuration(activeShotForTrim).toFixed(1)}s
            </span>
            <button
              type="button"
              className="sc-btn sc-btn--sm sc-tabular-nums"
              onClick={() =>
                void persistShotDuration(
                  activeShotForTrim.id,
                  getEffectiveShotDuration(activeShotForTrim) + 0.5,
                )
              }
            >
              <Plus size={12} strokeWidth={1.75} aria-hidden="true" />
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
              style={{ width: 84 }}
              value={pxPerSec}
              onChange={(e) => setPxPerSec(Number(e.target.value))}
            />
          </label>

          <button
            type="button"
            className="sc-btn sc-btn--ghost sc-btn--sm sc-tl-collapse-btn"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            <ChevronDown
              size={14}
              strokeWidth={1.75}
              aria-hidden="true"
              className={`sc-tl-chevron${collapsed ? ' sc-tl-chevron--collapsed' : ''}`}
            />
            <span>{collapsed ? m2t('btnExpandTimeline') : m2t('btnCollapseTimeline')}</span>
          </button>
        </div>
      </div>

      {/* Final Cut Pro-grade Smooth CSS Grid Collapse Wrapper (1fr <-> 0fr) */}
      <div
        className={`sc-tl-collapse-shell${collapsed ? ' sc-tl-collapse-shell--collapsed' : ''}`}
        aria-hidden={collapsed}
      >
        <div className="sc-tl-collapse-inner">
          {slices.length === 0 ? (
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
                      <Clapperboard size={20} strokeWidth={1.75} aria-hidden="true" />
                      <span>
                        {currentSlice
                          ? `#${currentSlice.shot.index} · ${
                              currentSlice.shot.title ?? currentSlice.shot.id
                            }`
                          : ''}
                      </span>
                    </div>
                  ) : null}

                  {/* Burned-style Subtitle Overlay */}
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
                  <div className="sc-tl-monitor__caption sc-tabular-nums">
                    #{String(currentSlice.shot.index).padStart(2, '0')} ·{' '}
                    {formatShotSizeLabel(currentSlice.shot.shotSize, lang)}{' '}
                    {currentSlice.shot.focalLengthMm}mm · {currentSlice.durationSec.toFixed(1)}s
                  </div>
                ) : null}
              </div>

              {/* Right Multi-Track Lanes: Ruler + Video + Dialogue + Ambience + Subtitles */}
              <div className="sc-tl-tracks-wrap">
                <div className="sc-tl-track-headers">
                  <div className="sc-tl-ruler-corner sc-tabular-nums">
                    {aspectSpec.ratio} · {fps}fps
                  </div>

                  <div className="sc-tl-track-label">
                    <span>{m2t('trackV1')}</span>
                  </div>

                  <div className="sc-tl-track-label">
                    <span>{m2t('trackA1')}</span>
                    <button
                      type="button"
                      className="sc-btn sc-btn--ghost sc-btn--sm"
                      style={{ padding: '2px 5px' }}
                      aria-label={muteA1 ? m2t('unmuteTrack') : m2t('muteTrack')}
                      aria-pressed={muteA1}
                      title={muteA1 ? m2t('unmuteTrack') : m2t('muteTrack')}
                      onClick={() => setMuteA1((m) => !m)}
                    >
                      {muteA1 ? (
                        <VolumeX size={13} strokeWidth={1.75} color="var(--danger)" aria-hidden="true" />
                      ) : (
                        <Volume2 size={13} strokeWidth={1.75} aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  <div className="sc-tl-track-label">
                    <span>{m2t('trackA2')}</span>
                    <button
                      type="button"
                      className="sc-btn sc-btn--ghost sc-btn--sm"
                      style={{ padding: '2px 5px' }}
                      aria-label={muteA2 ? m2t('unmuteTrack') : m2t('muteTrack')}
                      aria-pressed={muteA2}
                      title={muteA2 ? m2t('unmuteTrack') : m2t('muteTrack')}
                      onClick={() => setMuteA2((m) => !m)}
                    >
                      {muteA2 ? (
                        <VolumeX size={13} strokeWidth={1.75} color="var(--danger)" aria-hidden="true" />
                      ) : (
                        <Volume2 size={13} strokeWidth={1.75} aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  <div className="sc-tl-track-label">
                    <span style={{ whiteSpace: 'nowrap' }}>
                      {lang === 'zh' ? 'A3 配乐' : 'A3 BGM'}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="sc-btn sc-btn--ghost sc-btn--sm"
                        style={{ padding: '2px 5px', fontSize: 10.5, whiteSpace: 'nowrap' }}
                        disabled={totalSec < MIN_MUTE_WINDOW_SEC}
                        title={
                          lang === 'zh'
                            ? '在当前播放头位置添加一段 -∞ dB 静音窗（可拖动调卡点）'
                            : 'Insert -∞ dB silence cut window at playhead'
                        }
                        onClick={() => void handleAddMuteWindowAtPlayhead()}
                      >
                        <Plus size={11} strokeWidth={2} aria-hidden="true" />
                        <span>{lang === 'zh' ? '静音' : 'Cut'}</span>
                      </button>
                      <button
                        type="button"
                        className="sc-btn sc-btn--ghost sc-btn--sm"
                        style={{ padding: '2px 5px' }}
                        aria-label={muteA3 ? m2t('unmuteTrack') : m2t('muteTrack')}
                        aria-pressed={muteA3}
                        title={muteA3 ? m2t('unmuteTrack') : m2t('muteTrack')}
                        onClick={() => setMuteA3((m) => !m)}
                      >
                        {muteA3 ? (
                          <VolumeX size={13} strokeWidth={1.75} color="var(--danger)" aria-hidden="true" />
                        ) : (
                          <Volume2 size={13} strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="sc-tl-track-label">
                    <span>{m2t('trackS1')}</span>
                    <button
                      type="button"
                      className="sc-btn sc-btn--ghost sc-btn--sm"
                      style={{ padding: '2px 5px' }}
                      aria-label={showSubtitles ? m2t('toggleSubtitles') : m2t('toggleSubtitles')}
                      aria-pressed={showSubtitles}
                      title={m2t('toggleSubtitles')}
                      onClick={() => setShowSubtitles((s) => !s)}
                    >
                      {showSubtitles ? (
                        <Eye size={13} strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <EyeOff size={13} strokeWidth={1.75} color="var(--text-muted)" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="sc-tl-scroll">
                  <div
                    className={`sc-tl-canvas${
                      isDraggingTimeline ? ' sc-tl-canvas--dragging' : ''
                    }`}
                    style={{ width: canvasWidthPx }}
                  >
                    {/* Scrubbable Time Ruler */}
                    <div className="sc-tl-ruler" onPointerDown={handleRulerPointerDown}>
                      {rulerTicks.map((sec) => (
                        <div
                          key={sec}
                          className="sc-tl-ruler__tick sc-tabular-nums"
                          style={{ left: sec * pxPerSec }}
                        >
                          {sec}s
                        </div>
                      ))}
                    </div>

                    {/* Video Track */}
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
                            <span className="sc-tabular-nums">
                              #{sl.shot.index}{' '}
                              {sl.shot.title ?? formatShotSizeLabel(sl.shot.shotSize, lang)} ·{' '}
                              {sl.durationSec.toFixed(1)}s
                            </span>
                            <div
                              className="sc-tl-trim-handle"
                              onPointerDown={(e) => handleStartTrimDrag(e, sl.shot)}
                            />
                          </div>
                        );
                      })}
                    </div>

                    {/* Dialogue Voice Track */}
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
                                ? sl.speakerName
                                  ? `${sl.speakerName} · ${m2t('clipDialogueFallback')}`
                                  : m2t('clipDialogueFallback')
                                : '—'}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Room / Rain Ambience Track (Plain-Language, Never Raw `A2 · demo`!) */}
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
                            <span>{hasAmb ? m2t('clipAmbienceLabel') : '—'}</span>
                          </div>
                        );
                      })}
                    </div>

                    {/* A3 Flow Music Episode BGM & -∞ dB Silence Cut Windows */}
                    <div
                      className="sc-tl-lane"
                      onClick={(e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const sec = Math.max(0, Math.min(totalSec, (e.clientX - rect.left) / pxPerSec));
                        setPlayheadSec(sec);
                      }}
                    >
                      <div
                        className={`sc-tl-clip sc-tl-clip--a3${
                          activeBgmCandidate ? '' : ' sc-tl-clip--empty'
                        }`}
                        style={{
                          left: 0,
                          width: Math.max(24, totalSec * pxPerSec - 2),
                        }}
                      >
                        <span>
                          {activeBgmCandidate
                            ? `♪ ${activeBgmCandidate.title} (${storyboard?.bgmSettings?.volumeDb ?? -10} dB)`
                            : lang === 'zh'
                              ? '未挂载配乐（可在「剧情导引」使用 Flow Music 生成选曲）'
                              : 'No BGM mounted (Generate via Flow Music in Story Studio)'}
                        </span>
                      </div>
                      {bgmMuteWindows.map((mw) => {
                        const clampedStart = Math.max(0, Math.min(totalSec, mw.startSec));
                        const clampedEnd = Math.max(clampedStart, Math.min(totalSec, mw.endSec));
                        const mwLeft = clampedStart * pxPerSec;
                        const mwWidth = Math.max(36, (clampedEnd - clampedStart) * pxPerSec);
                        const isDraggingThis = muteWindowPreview?.id === mw.id;
                        return (
                          <div
                            key={mw.id}
                            className={`sc-tl-mute-window sc-tabular-nums${
                              isDraggingThis ? ' is-dragging' : ''
                            }`}
                            style={{ left: mwLeft, width: mwWidth }}
                            title={
                              lang === 'zh'
                                ? `${mw.label ?? '静音断崖'} (${mw.startSec.toFixed(1)}s–${mw.endSec.toFixed(1)}s -∞ dB) · 拖动可平移或拉动两侧调卡点`
                                : `${mw.label ?? 'Silence Cut'} (${mw.startSec.toFixed(1)}s–${mw.endSec.toFixed(1)}s) · Drag to move or resize`
                            }
                            onPointerDown={(e) => handleStartMuteWindowDrag(e, mw, 'move')}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div
                              className="sc-tl-mute-handle sc-tl-mute-handle--left"
                              onPointerDown={(e) => handleStartMuteWindowDrag(e, mw, 'start')}
                            />
                            <span className="sc-tl-mute-window__label">
                              -∞ dB · {mw.startSec.toFixed(1)}–{mw.endSec.toFixed(1)}s
                              {mw.label ? ` ${mw.label}` : ''}
                            </span>
                            <button
                              type="button"
                              className="sc-tl-mute-window__del"
                              aria-label={lang === 'zh' ? '删除静音窗' : 'Remove silence window'}
                              title={lang === 'zh' ? '删除静音窗' : 'Remove silence window'}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeleteMuteWindow(mw.id);
                              }}
                            >
                              <X size={10} strokeWidth={2.2} aria-hidden="true" />
                            </button>
                            <div
                              className="sc-tl-mute-handle sc-tl-mute-handle--right"
                              onPointerDown={(e) => handleStartMuteWindowDrag(e, mw, 'end')}
                            />
                          </div>
                        );
                      })}
                    </div>

                    {/* Subtitle Track */}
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
                                ? `${sl.speakerName ? `${sl.speakerName}：` : ''}${sl.subtitleText}`
                                : '—'}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* GPU Composited Playhead Cursor */}
                    <div
                      className="sc-tl-playhead"
                      style={{
                        transform: `translate3d(${playheadSec * pxPerSec}px, 0, 0)`,
                      }}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

export const MultiTrackTimeline = TimelineDock;
export default TimelineDock;
