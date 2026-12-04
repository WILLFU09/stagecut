import {
  ChevronLeft,
  ChevronRight,
  Download,
  Maximize2,
  RotateCcw,
  Star,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useI18n } from '../i18n';
import { isImeComposing, showDialogFromPointer } from '../motion';
import {
  clampPanOffset,
  clampZoom,
  computeCursorAnchoredZoom,
  createLightboxSelectionState,
  DEFAULT_DOUBLE_CLICK_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  runGuardedActiveSelection,
  type LightboxSelectionState,
  type Point2D,
} from './imageZoomMath';

export interface ZoomGalleryItem {
  url: string;
  title: string;
  subtitle?: string;
  downloadName?: string;
  isActiveTake?: boolean;
  onSelectAsActive?: () => Promise<boolean | void> | boolean | void;
}

export interface OpenImageZoomOptions {
  items: readonly ZoomGalleryItem[];
  initialIndex?: number;
}

export interface ImageZoomContextValue {
  openImageZoom: (opts: OpenImageZoomOptions) => void;
  openSingleImage: (item: ZoomGalleryItem) => void;
  closeImageZoom: () => void;
}

const noopZoomContext: ImageZoomContextValue = {
  openImageZoom: () => undefined,
  openSingleImage: () => undefined,
  closeImageZoom: () => undefined,
};

const ImageZoomContext = createContext<ImageZoomContextValue>(noopZoomContext);

export function useImageZoom(): ImageZoomContextValue {
  return useContext(ImageZoomContext);
}

function isPointerOutsideDialog(
  event: React.PointerEvent<HTMLDialogElement>,
  dialog: HTMLDialogElement,
): boolean {
  if (event.target !== dialog) {
    return false;
  }
  const rect = dialog.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    return false;
  }
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

export const ImageZoomProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { lang } = useI18n();
  const isZh = lang === 'zh';

  const [items, setItems] = useState<ZoomGalleryItem[]>([]);
  const [index, setIndex] = useState<number>(0);
  const [open, setOpen] = useState<boolean>(false);
  const [present, setPresent] = useState<boolean>(false);

  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<Point2D>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<boolean>(false);
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [selectionState, setSelectionState] = useState<LightboxSelectionState>(() =>
    createLightboxSelectionState(0, null),
  );

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const openSessionIdRef = useRef<number>(0);
  const selectingInFlightRef = useRef<boolean>(false);
  const pointerDownOutsideRef = useRef<boolean>(false);
  const dragSessionRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
  } | null>(null);

  const titleId = useId();

  const zoomStateRef = useRef<{ zoom: number; pan: Point2D }>({ zoom: 1, pan: { x: 0, y: 0 } });
  zoomStateRef.current = { zoom, pan };

  const currentItem: ZoomGalleryItem | null =
    (open || present) && items.length > 0 ? (items[index] ?? items[0] ?? null) : null;

  const resetTransform = useCallback((): void => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDragging(false);
    dragSessionRef.current = null;
  }, []);

  const openImageZoom = useCallback((opts: OpenImageZoomOptions): void => {
    const cleanItems = opts.items.filter((it) => Boolean(it.url && it.url.trim()));
    if (cleanItems.length === 0) return;
    const rawIdx = opts.initialIndex ?? 0;
    const boundedIdx = Math.max(0, Math.min(cleanItems.length - 1, rawIdx));
    const nextSessionId = openSessionIdRef.current + 1;
    openSessionIdRef.current = nextSessionId;
    selectingInFlightRef.current = false;
    const initialActiveUrl = cleanItems.find((it) => it.isActiveTake)?.url ?? null;
    setItems(cleanItems);
    setIndex(boundedIdx);
    setNaturalSize(null);
    setSelectionState(createLightboxSelectionState(nextSessionId, initialActiveUrl));
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDragging(false);
    dragSessionRef.current = null;
    setOpen(true);
  }, []);

  const openSingleImage = useCallback(
    (item: ZoomGalleryItem): void => {
      openImageZoom({ items: [item], initialIndex: 0 });
    },
    [openImageZoom],
  );

  const closeImageZoom = useCallback((): void => {
    openSessionIdRef.current += 1;
    selectingInFlightRef.current = false;
    setSelectionState((prev) => ({
      ...prev,
      sessionId: openSessionIdRef.current,
      selecting: false,
      errorMessage: null,
    }));
    setOpen(false);
    dragSessionRef.current = null;
    setDragging(false);
  }, []);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setPresent(true);
      if (!dialog.open) showDialogFromPointer(dialog);
      return;
    }
    if (!dialog.open) {
      setPresent(false);
      return;
    }
    let cancelled = false;
    const transitions = dialog.getAnimations().map((animation) => animation.finished);
    void Promise.allSettled(transitions).then(() => {
      if (cancelled) return;
      dialog.close();
      setPresent(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const measureStageMetrics = useCallback((): {
    baseWidth: number;
    baseHeight: number;
    stageWidth: number;
    stageHeight: number;
  } => {
    const stageEl = stageRef.current;
    const imgEl = imgRef.current;
    const stageWidth = stageEl?.clientWidth ?? 0;
    const stageHeight = stageEl?.clientHeight ?? 0;
    const baseWidth = imgEl?.offsetWidth ?? stageWidth;
    const baseHeight = imgEl?.offsetHeight ?? stageHeight;
    return { baseWidth, baseHeight, stageWidth, stageHeight };
  }, []);

  const applyZoom = useCallback(
    (nextZoomRaw: number, clientPoint?: Point2D): void => {
      const stageEl = stageRef.current;
      const metrics = measureStageMetrics();
      const { zoom: curZoom, pan: curPan } = zoomStateRef.current;
      const nextZoom = clampZoom(nextZoomRaw);

      let cursorOffsetFromCenter: Point2D = { x: 0, y: 0 };
      if (clientPoint && stageEl) {
        const rect = stageEl.getBoundingClientRect();
        cursorOffsetFromCenter = {
          x: clientPoint.x - (rect.left + rect.width / 2),
          y: clientPoint.y - (rect.top + rect.height / 2),
        };
      }

      const computed = computeCursorAnchoredZoom({
        currentZoom: curZoom,
        nextZoom,
        currentPan: curPan,
        cursorOffsetFromCenter,
        ...metrics,
      });
      setZoom(computed.zoom);
      setPan(computed.pan);
    },
    [measureStageMetrics],
  );

  // Non-passive wheel/trackpad pinch zoom inside lightbox stage
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!open || !stageEl) return;

    const handleWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const deltaScale = Math.exp(-event.deltaY * 0.0018);
      const targetZoom = clampZoom(zoomStateRef.current.zoom * deltaScale);
      applyZoom(targetZoom, { x: event.clientX, y: event.clientY });
    };

    stageEl.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      stageEl.removeEventListener('wheel', handleWheel);
    };
  }, [applyZoom, open]);

  const stepIndex = useCallback(
    (delta: number): void => {
      if (items.length <= 1) return;
      setNaturalSize(null);
      resetTransform();
      setIndex((prev) => (prev + delta + items.length) % items.length);
    },
    [items.length, resetTransform],
  );

  // Keyboard shortcuts while lightbox is open
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent): void => {
      if (isImeComposing(event)) return;
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        applyZoom(zoomStateRef.current.zoom * 1.28);
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        applyZoom(zoomStateRef.current.zoom / 1.28);
      } else if (event.key === '0') {
        event.preventDefault();
        resetTransform();
      } else if (event.key === '2') {
        event.preventDefault();
        applyZoom(zoomStateRef.current.zoom >= 1.8 ? 1 : 2);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        stepIndex(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        stepIndex(1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [applyZoom, open, resetTransform, stepIndex]);

  const handleStagePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || zoomStateRef.current.zoom <= 1) return;
    if ((event.target as HTMLElement | null)?.closest('button, a')) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragSessionRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPanX: zoomStateRef.current.pan.x,
      startPanY: zoomStateRef.current.pan.y,
      moved: false,
    };
    setDragging(true);
  };

  const handleStagePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragSessionRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startClientX;
    const dy = event.clientY - drag.startClientY;
    if (Math.hypot(dx, dy) > 3) {
      drag.moved = true;
    }
    const metrics = measureStageMetrics();
    const clamped = clampPanOffset(
      { x: drag.startPanX + dx, y: drag.startPanY + dy },
      { zoom: zoomStateRef.current.zoom, ...metrics },
    );
    setPan(clamped);
  };

  const handleStagePointerEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragSessionRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragSessionRef.current = null;
    setDragging(false);
  };

  const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement | null)?.closest('button, a')) return;
    const nextZoom = zoomStateRef.current.zoom > 1.08 ? 1 : DEFAULT_DOUBLE_CLICK_ZOOM;
    applyZoom(nextZoom, { x: event.clientX, y: event.clientY });
  };

  const handleDialogPointerDown = (event: React.PointerEvent<HTMLDialogElement>): void => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    pointerDownOutsideRef.current = isPointerOutsideDialog(event, dialog);
  };

  const handleDialogPointerUp = (event: React.PointerEvent<HTMLDialogElement>): void => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const endedOutside = isPointerOutsideDialog(event, dialog);
    if (pointerDownOutsideRef.current && endedOutside && dialog.open) {
      closeImageZoom();
    }
    pointerDownOutsideRef.current = false;
  };

  const handleSelectActiveClick = async (): Promise<void> => {
    if (!currentItem?.onSelectAsActive) return;
    await runGuardedActiveSelection({
      getSessionId: () => openSessionIdRef.current,
      targetUrl: currentItem.url,
      selectFn: currentItem.onSelectAsActive,
      onStateChange: setSelectionState,
      fallbackErrorText: isZh ? '定稿保存失败，请重试' : 'Failed to save active take',
      inFlightRef: selectingInFlightRef,
    });
  };

  const isCurrentActive = Boolean(
    currentItem &&
      selectionState.activeUrl !== null &&
      selectionState.activeUrl === currentItem.url,
  );
  const selectingActive = selectionState.selecting;

  const zoomPercent = Math.round(zoom * 100);
  const ctxValue = useMemo<ImageZoomContextValue>(
    () => ({ openImageZoom, openSingleImage, closeImageZoom }),
    [closeImageZoom, openImageZoom, openSingleImage],
  );

  return (
    <ImageZoomContext.Provider value={ctxValue}>
      {children}

      <dialog
        ref={dialogRef}
        closedby="any"
        aria-labelledby={titleId}
        data-closing={!open && present ? '' : undefined}
        className="sc-dialog sc-zoom-dialog"
        onCancel={(event) => {
          event.preventDefault();
          closeImageZoom();
        }}
        onClose={() => {
          pointerDownOutsideRef.current = false;
          if (open && !dialogRef.current?.open) {
            closeImageZoom();
          }
        }}
        onPointerDown={handleDialogPointerDown}
        onPointerUp={handleDialogPointerUp}
      >
        {(open || present) && currentItem ? (
          <>
            <header className="sc-zoom-toolbar">
              <div className="sc-zoom-toolbar__meta">
                <h2 id={titleId} className="sc-zoom-toolbar__title">
                  {currentItem.title}
                </h2>
                {naturalSize ? (
                  <span className="sc-badge sc-tabular-nums">
                    {naturalSize.width} × {naturalSize.height} px
                  </span>
                ) : null}
                {items.length > 1 ? (
                  <span className="sc-badge sc-tabular-nums">
                    {index + 1} / {items.length}
                  </span>
                ) : null}
                {currentItem.subtitle ? (
                  <span className="sc-zoom-toolbar__sub">{currentItem.subtitle}</span>
                ) : null}
              </div>

              <div className="sc-zoom-toolbar__controls">
                <div className="sc-zoom-pill" role="group" aria-label={isZh ? '图片缩放控制' : 'Zoom controls'}>
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm"
                    disabled={zoom <= MIN_ZOOM}
                    onClick={() => applyZoom(zoom / 1.3)}
                    aria-label={isZh ? '缩小图片' : 'Zoom out'}
                    title={isZh ? '缩小 (-)' : 'Zoom out (-)'}
                  >
                    <ZoomOut size={14} strokeWidth={1.75} aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm sc-tabular-nums"
                    onClick={resetTransform}
                    title={isZh ? '还原 100% 适配视口 (快捷键 0)' : 'Reset 100% fit (0)'}
                  >
                    <RotateCcw size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>{zoomPercent}%</span>
                  </button>

                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm"
                    disabled={zoom >= MAX_ZOOM}
                    onClick={() => applyZoom(zoom * 1.3)}
                    aria-label={isZh ? '放大图片' : 'Zoom in'}
                    title={isZh ? '放大 (+)' : 'Zoom in (+)'}
                  >
                    <ZoomIn size={14} strokeWidth={1.75} aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm${zoom >= 1.8 ? ' sc-btn--primary' : ' sc-btn--ghost'}`}
                    onClick={() => applyZoom(zoom >= 1.8 ? 1 : 2)}
                    title={isZh ? '一键切换 2× 局部细节检验 (快捷键 2)' : 'Toggle 2x detail inspection (2)'}
                  >
                    <Maximize2 size={12} strokeWidth={1.75} aria-hidden="true" />
                    <span>{isZh ? '2× 细节' : '2× Detail'}</span>
                  </button>
                </div>

                {selectionState.errorMessage ? (
                  <span className="sc-badge sc-badge--danger" role="alert">
                    {selectionState.errorMessage}
                  </span>
                ) : null}

                {currentItem.onSelectAsActive ? (
                  <button
                    type="button"
                    className={`sc-btn sc-btn--sm${isCurrentActive ? ' sc-btn--success' : ' sc-btn--primary'}`}
                    disabled={isCurrentActive || selectingActive}
                    onClick={() => void handleSelectActiveClick()}
                  >
                    <Star size={13} strokeWidth={1.75} aria-hidden="true" />
                    <span>
                      {selectingActive
                        ? isZh
                          ? '保存中…'
                          : 'Saving…'
                        : isCurrentActive
                          ? isZh
                            ? '当前定稿'
                            : 'Active'
                          : isZh
                            ? '设为定稿'
                            : 'Set Active'}
                    </span>
                  </button>
                ) : null}

                <a
                  href={currentItem.url}
                  download={currentItem.downloadName || true}
                  className="sc-btn sc-btn--ghost sc-btn--sm"
                  title={isZh ? '保存高清原图文件到本机' : 'Download full-resolution image'}
                >
                  <Download size={13} strokeWidth={1.75} aria-hidden="true" />
                  <span>{isZh ? '下载原图' : 'Download'}</span>
                </a>

                <button
                  type="button"
                  className="sc-btn sc-btn--ghost sc-btn--sm sc-dialog__close"
                  aria-label={isZh ? '关闭放大预览' : 'Close zoom preview'}
                  onClick={closeImageZoom}
                >
                  <X size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            </header>

            <div
              ref={stageRef}
              className="sc-zoom-stage"
              data-zoomed={zoom > 1 ? 'true' : 'false'}
              data-dragging={dragging ? 'true' : 'false'}
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerEnd}
              onPointerCancel={handleStagePointerEnd}
              onDoubleClick={handleDoubleClick}
            >
              <img
                ref={imgRef}
                key={currentItem.url}
                src={currentItem.url}
                alt={currentItem.title}
                draggable={false}
                className="sc-zoom-stage__img"
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                }}
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
                  }
                }}
              />

              {items.length > 1 ? (
                <>
                  <button
                    type="button"
                    className="sc-zoom-nav sc-zoom-nav--prev"
                    aria-label={isZh ? '上一张图片' : 'Previous image'}
                    onClick={() => stepIndex(-1)}
                  >
                    <ChevronLeft size={20} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sc-zoom-nav sc-zoom-nav--next"
                    aria-label={isZh ? '下一张图片' : 'Next image'}
                    onClick={() => stepIndex(1)}
                  >
                    <ChevronRight size={20} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </>
              ) : null}

              <div className="sc-zoom-hint" aria-hidden="true">
                {zoom > 1
                  ? isZh
                    ? '按住拖动查看局部细节 · 滚轮无极缩放 · 双击还原 100%'
                    : 'Drag to pan · Wheel to zoom · Double-click to reset'
                  : isZh
                    ? '滚轮缩放 · 双击放大 2.5× · Esc 关闭'
                    : 'Scroll to zoom · Double-click 2.5× · Esc to close'}
              </div>
            </div>
          </>
        ) : null}
      </dialog>
    </ImageZoomContext.Provider>
  );
};
