import type React from 'react';
import { flushSync } from 'react-dom';

export type ViewTransitionKind = 'reflow' | 'section' | 'rail' | 'theme';

type DocumentWithViewTransition = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void>; finished: Promise<void> };
};

let transitionSeq = 0;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Guards Enter / Escape keyboard shortcuts against Chinese/Japanese/Korean IME composition commits.
 */
export function isImeComposing(
  event: React.KeyboardEvent<HTMLElement> | KeyboardEvent,
): boolean {
  const native = 'nativeEvent' in event ? event.nativeEvent : event;
  return Boolean(native.isComposing || native.keyCode === 229);
}

/**
 * Runs a state update inside the native View Transitions API when supported,
 * gracefully degrading to synchronous update under reduced motion or background tabs.
 */
export function runViewTransition(kind: ViewTransitionKind, update: () => void): void {
  if (typeof document === 'undefined') {
    update();
    return;
  }
  const doc = document as DocumentWithViewTransition;
  if (!doc.startViewTransition || prefersReducedMotion() || document.visibilityState !== 'visible') {
    update();
    return;
  }
  const root = document.documentElement;
  const token = ++transitionSeq;
  root.dataset.vt = kind;

  try {
    const transition = doc.startViewTransition(() => {
      flushSync(update);
    });
    // Chromium rejects ready on a superseded animation, even when its DOM update succeeds.
    void transition.ready.catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        console.warn('[StageCut] View transition unavailable', error);
      }
    });
    void transition.finished
      .catch(() => {
        // Ignore aborted transition when interrupted by a rapid subsequent click
      })
      .finally(() => {
        if (token === transitionSeq) {
          delete root.dataset.vt;
        }
      });
  } catch {
    if (token === transitionSeq) {
      delete root.dataset.vt;
    }
    update();
  }
}
