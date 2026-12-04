import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampPanOffset,
  clampZoom,
  computeCursorAnchoredZoom,
  createLightboxSelectionState,
  MAX_ZOOM,
  MIN_ZOOM,
  runGuardedActiveSelection,
  type LightboxSelectionState,
} from '../src/client/components/imageZoomMath';

test('clampZoom bounds multipliers within [MIN_ZOOM, MAX_ZOOM] and handles non-finite inputs', () => {
  assert.equal(clampZoom(0.1), MIN_ZOOM);
  assert.equal(clampZoom(12), MAX_ZOOM);
  assert.equal(clampZoom(2.5), 2.5);
  assert.equal(clampZoom(Number.NaN), 1);
  assert.equal(clampZoom(Number.POSITIVE_INFINITY), 1);
});

test('clampPanOffset recenters axis fitting within stage and bounds overflowing axis', () => {
  const centered = clampPanOffset(
    { x: 180, y: -220 },
    { zoom: 1, baseWidth: 400, baseHeight: 700, stageWidth: 1000, stageHeight: 800 },
  );
  assert.deepEqual(centered, { x: 0, y: 0 });

  // At zoom 2, baseWidth=800 -> scaledW=1600, stageW=1000 => maxPanX = 300
  // baseHeight=600 -> scaledH=1200, stageH=800 => maxPanY = 200
  const bounded = clampPanOffset(
    { x: 500, y: -420 },
    { zoom: 2, baseWidth: 800, baseHeight: 600, stageWidth: 1000, stageHeight: 800 },
  );
  assert.deepEqual(bounded, { x: 300, y: -200 });
});

test('computeCursorAnchoredZoom keeps cursor point stationary and recenters on reset to 1x', () => {
  const res = computeCursorAnchoredZoom({
    currentZoom: 1,
    nextZoom: 2.5,
    currentPan: { x: 0, y: 0 },
    cursorOffsetFromCenter: { x: 100, y: -50 },
    baseWidth: 800,
    baseHeight: 800,
    stageWidth: 1000,
    stageHeight: 900,
  });

  assert.equal(res.zoom, 2.5);
  // 100 - 100 * 2.5 = -150; -50 - (-50) * 2.5 = 75
  assert.deepEqual(res.pan, { x: -150, y: 75 });

  const zoomedBackOut = computeCursorAnchoredZoom({
    currentZoom: res.zoom,
    nextZoom: 1,
    currentPan: res.pan,
    cursorOffsetFromCenter: { x: 100, y: -50 },
    baseWidth: 800,
    baseHeight: 800,
    stageWidth: 1000,
    stageHeight: 900,
  });

  assert.equal(zoomedBackOut.zoom, 1);
  assert.deepEqual(zoomedBackOut.pan, { x: 0, y: 0 });
});

test('runGuardedActiveSelection supports A -> B -> A, blocks failed saves, and ignores late callbacks after close', async () => {
  let sessionId = 1;
  let state: LightboxSelectionState = createLightboxSelectionState(sessionId, '/media/A.png');
  const setState = (updater: (prev: LightboxSelectionState) => LightboxSelectionState) => {
    state = updater(state);
  };

  let serverActive = '/media/A.png';
  let saveCalls = 0;

  // Open on A, select B
  const pickB = await runGuardedActiveSelection({
    getSessionId: () => sessionId,
    targetUrl: '/media/B.png',
    selectFn: async () => {
      saveCalls += 1;
      serverActive = '/media/B.png';
      return true;
    },
    onStateChange: setState,
    fallbackErrorText: 'save failed',
  });
  assert.equal(pickB, true);
  assert.equal(state.activeUrl, '/media/B.png');
  assert.equal(serverActive, '/media/B.png');

  // Switch back to A (must actually persist back to server, not short-circuit on stale initial active)
  const pickABack = await runGuardedActiveSelection({
    getSessionId: () => sessionId,
    targetUrl: '/media/A.png',
    selectFn: async () => {
      saveCalls += 1;
      serverActive = '/media/A.png';
      return true;
    },
    onStateChange: setState,
    fallbackErrorText: 'save failed',
  });
  assert.equal(pickABack, true);
  assert.equal(state.activeUrl, '/media/A.png');
  assert.equal(serverActive, '/media/A.png');
  assert.equal(saveCalls, 2);

  // Select C when backend fails -> activeUrl must stay A and errorMessage must be set
  const pickCFail = await runGuardedActiveSelection({
    getSessionId: () => sessionId,
    targetUrl: '/media/C.png',
    selectFn: async () => {
      throw new Error('HTTP 500 write failed');
    },
    onStateChange: setState,
    fallbackErrorText: 'save failed',
  });
  assert.equal(pickCFail, false);
  assert.equal(state.activeUrl, '/media/A.png');
  assert.equal(state.errorMessage, 'HTTP 500 write failed');
  assert.equal(state.selecting, false);

  // Slow save that finishes AFTER closing lightbox (sessionId incremented) must be ignored
  let resolveSlow!: (v: boolean) => void;
  const slowPromise = runGuardedActiveSelection({
    getSessionId: () => sessionId,
    targetUrl: '/media/B.png',
    selectFn: () =>
      new Promise<boolean>((resolve) => {
        resolveSlow = resolve;
      }),
    onStateChange: setState,
    fallbackErrorText: 'save failed',
  });
  assert.equal(state.selecting, true);
  sessionId += 1;
  state = createLightboxSelectionState(sessionId, '/media/D.png');
  resolveSlow(true);
  const slowResult = await slowPromise;
  assert.equal(slowResult, false);
  assert.equal(state.activeUrl, '/media/D.png');
  assert.equal(state.selecting, false);
});

test('runGuardedActiveSelection works with React 18 deferred/batched setState updaters without getting stuck on saving', async () => {
  const sessionId = 1;
  const inFlightRef = { current: false };
  let state: LightboxSelectionState = createLightboxSelectionState(sessionId, '/media/A.png');
  const pendingUpdaters: Array<(prev: LightboxSelectionState) => LightboxSelectionState> = [];
  let flushScheduled = false;

  // Mimic React 18 automatic batching: functional updaters NEVER run synchronously during setState()!
  const deferredSetState = (updater: (prev: LightboxSelectionState) => LightboxSelectionState) => {
    pendingUpdaters.push(updater);
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(() => {
        flushScheduled = false;
        while (pendingUpdaters.length > 0) {
          const fn = pendingUpdaters.shift()!;
          state = fn(state);
        }
      });
    }
  };

  let saveCalls = 0;
  let resolveSave!: (ok: boolean) => void;

  const firstAttempt = runGuardedActiveSelection({
    getSessionId: () => sessionId,
    targetUrl: '/media/B.png',
    selectFn: () => {
      saveCalls += 1;
      return new Promise<boolean>((resolve) => {
        resolveSave = resolve;
      });
    },
    onStateChange: deferredSetState,
    fallbackErrorText: 'save failed',
    inFlightRef,
  });

  // Duplicate concurrent click before React flushes must be blocked synchronously via inFlightRef
  const duplicateAttempt = await runGuardedActiveSelection({
    getSessionId: () => sessionId,
    targetUrl: '/media/C.png',
    selectFn: async () => {
      saveCalls += 1;
      return true;
    },
    onStateChange: deferredSetState,
    fallbackErrorText: 'save failed',
    inFlightRef,
  });
  assert.equal(duplicateAttempt, false);
  assert.equal(saveCalls, 1, 'must invoke selectFn immediately even when setState is deferred, and block duplicates');

  // Let React microtask flush -> should show selecting=true while in-flight
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(state.selecting, true);

  resolveSave(true);
  const ok = await firstAttempt;
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(ok, true);
  assert.equal(state.selecting, false, 'must clear selecting=false after save resolves');
  assert.equal(state.activeUrl, '/media/B.png');
  assert.equal(inFlightRef.current, false);
});
