export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 6;
export const DEFAULT_DOUBLE_CLICK_ZOOM = 2.5;

export interface Point2D {
  x: number;
  y: number;
}

export interface PanClampParams {
  zoom: number;
  baseWidth: number;
  baseHeight: number;
  stageWidth: number;
  stageHeight: number;
}

export interface CursorAnchoredZoomParams extends Omit<PanClampParams, 'zoom'> {
  currentZoom: number;
  nextZoom: number;
  currentPan: Point2D;
  cursorOffsetFromCenter: Point2D;
}

/**
 * Clamps zoom multiplier into `[MIN_ZOOM, MAX_ZOOM]`.
 */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * Clamps pan offset so scaled image edges stay anchored cleanly within the stage bounds.
 * When the scaled axis fits inside the stage, centers it at `0`.
 */
export function clampPanOffset(pan: Point2D, params: PanClampParams): Point2D {
  const safeZoom = clampZoom(params.zoom);
  const scaledW = Math.max(0, params.baseWidth) * safeZoom;
  const scaledH = Math.max(0, params.baseHeight) * safeZoom;
  const stageW = Math.max(0, params.stageWidth);
  const stageH = Math.max(0, params.stageHeight);

  const maxPanX = scaledW > stageW ? (scaledW - stageW) / 2 : 0;
  const maxPanY = scaledH > stageH ? (scaledH - stageH) / 2 : 0;

  const clampAxis = (val: number, maxAbs: number): number => {
    if (!Number.isFinite(val) || maxAbs <= 0) return 0;
    return Math.min(maxAbs, Math.max(-maxAbs, val));
  };

  return {
    x: clampAxis(pan.x, maxPanX),
    y: clampAxis(pan.y, maxPanY),
  };
}

/**
 * Computes the next zoom and pan offset while preserving the visual point under the cursor.
 */
export function computeCursorAnchoredZoom(params: CursorAnchoredZoomParams): {
  zoom: number;
  pan: Point2D;
} {
  const prevZoom = Math.max(0.01, clampZoom(params.currentZoom));
  const nextZoom = clampZoom(params.nextZoom);

  if (nextZoom <= 1) {
    return {
      zoom: nextZoom,
      pan: { x: 0, y: 0 },
    };
  }

  const ratio = nextZoom / prevZoom;
  const rawPan: Point2D = {
    x: params.cursorOffsetFromCenter.x - (params.cursorOffsetFromCenter.x - params.currentPan.x) * ratio,
    y: params.cursorOffsetFromCenter.y - (params.cursorOffsetFromCenter.y - params.currentPan.y) * ratio,
  };

  return {
    zoom: nextZoom,
    pan: clampPanOffset(rawPan, {
      zoom: nextZoom,
      baseWidth: params.baseWidth,
      baseHeight: params.baseHeight,
      stageWidth: params.stageWidth,
      stageHeight: params.stageHeight,
    }),
  };
}

export interface LightboxSelectionState {
  sessionId: number;
  activeUrl: string | null;
  selecting: boolean;
  errorMessage: string | null;
}

export function createLightboxSelectionState(
  sessionId: number,
  initialActiveUrl: string | null,
): LightboxSelectionState {
  return {
    sessionId,
    activeUrl: initialActiveUrl,
    selecting: false,
    errorMessage: null,
  };
}

export interface SelectionInFlightRef {
  current: boolean;
}

/**
 * Coordinates an async active-take selection inside the zoom lightbox:
 * - Prevents duplicate concurrent saves synchronously via `inFlightRef` (safe under React 18 batched async `setState`)
 * - Ignores late resolutions if the lightbox closed or reopened (sessionId changed)
 * - Only promotes `activeUrl` on confirmed success (never on `false` or rejection)
 */
export async function runGuardedActiveSelection(params: {
  getSessionId: () => number;
  targetUrl: string;
  selectFn: () => Promise<boolean | void> | boolean | void;
  onStateChange: (updater: (prev: LightboxSelectionState) => LightboxSelectionState) => void;
  fallbackErrorText: string;
  inFlightRef?: SelectionInFlightRef;
}): Promise<boolean> {
  const capturedSessionId = params.getSessionId();
  const lock = params.inFlightRef;
  if (lock?.current) {
    return false;
  }
  if (lock) {
    lock.current = true;
  }

  // Never gate execution on a side effect inside React 18's `setState(prev => ...)` updater,
  // which is batched and deferred until the next render pass.
  params.onStateChange((prev) => {
    if (prev.sessionId !== capturedSessionId) {
      return prev;
    }
    return { ...prev, selecting: true, errorMessage: null };
  });

  try {
    const result = await params.selectFn();
    if (params.getSessionId() !== capturedSessionId) {
      return false;
    }
    if (result === false) {
      params.onStateChange((prev) =>
        prev.sessionId === capturedSessionId
          ? { ...prev, selecting: false, errorMessage: params.fallbackErrorText }
          : prev,
      );
      return false;
    }
    params.onStateChange((prev) =>
      prev.sessionId === capturedSessionId
        ? { ...prev, selecting: false, activeUrl: params.targetUrl, errorMessage: null }
        : prev,
    );
    return true;
  } catch (err) {
    if (params.getSessionId() === capturedSessionId) {
      const message =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : params.fallbackErrorText;
      params.onStateChange((prev) =>
        prev.sessionId === capturedSessionId
          ? { ...prev, selecting: false, errorMessage: message }
          : prev,
      );
    }
    return false;
  } finally {
    if (lock && params.getSessionId() === capturedSessionId) {
      lock.current = false;
    }
  }
}
