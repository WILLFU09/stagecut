import { useEffect, useState } from 'react';
import { prefersReducedMotion } from './viewTransition';

/**
 * Keeps floating surfaces (menus, popovers, action bars) mounted briefly while exiting
 * so exit transitions finish smoothly and re-opening mid-exit interrupts seamlessly.
 */
export function usePresence(
  open: boolean,
  exitMs = 160,
): { mounted: boolean; leaving: boolean } {
  const [rendered, setRendered] = useState(open);

  useEffect(() => {
    if (open) {
      setRendered(true);
      return;
    }
    const delay = prefersReducedMotion() ? 0 : exitMs;
    const timer = window.setTimeout(() => setRendered(false), delay);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);

  return {
    mounted: open || rendered,
    leaving: !open && rendered,
  };
}
