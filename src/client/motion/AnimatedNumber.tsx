import React, { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from './viewTransition';

/**
 * Smoothly interpolates numeric metric changes using a quartic ease-out curve.
 * Renders the true initial value immediately on mount (never runs a fake 0 -> N count-up).
 */
export function useAnimatedNumber(target: number, durationMs = 460): number {
  const [display, setDisplay] = useState(target);
  const currentRef = useRef(target);
  const frameRef = useRef(0);

  useEffect(() => {
    cancelAnimationFrame(frameRef.current);
    const from = currentRef.current;
    if (!Number.isFinite(target) || from === target || prefersReducedMotion()) {
      currentRef.current = target;
      setDisplay(target);
      return;
    }
    const start = performance.now();
    const tick = (now: number): void => {
      const t = Math.min(1, (now - start) / durationMs);
      const value = from + (target - from) * (1 - Math.pow(1 - t, 4));
      currentRef.current = value;
      setDisplay(value);
      if (t < 1) {
        frameRef.current = requestAnimationFrame(tick);
      } else {
        currentRef.current = target;
        setDisplay(target);
      }
    };
    frameRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameRef.current);
  }, [target, durationMs]);

  return display;
}

export const AnimatedNumber: React.FC<{
  value: number;
  decimals?: number;
  className?: string;
}> = ({ value, decimals = 0, className }) => {
  const animated = useAnimatedNumber(value);
  const formatted =
    decimals > 0 ? animated.toFixed(decimals) : String(Math.round(animated));
  return <span className={className ? `sc-tabular ${className}` : 'sc-tabular'}>{formatted}</span>;
};

/**
 * Subtle blur-scale icon swap for binary/stateful controls (theme, play/pause, lock/unlock).
 * Does not animate on initial mount.
 */
export const IconSwap: React.FC<{
  swapKey: string;
  children: React.ReactNode;
}> = ({ swapKey, children }) => {
  const initialKeyRef = useRef(swapKey);
  const hasSwappedRef = useRef(false);
  if (swapKey !== initialKeyRef.current) {
    hasSwappedRef.current = true;
  }
  return (
    <span
      key={swapKey}
      className={hasSwappedRef.current ? 'sc-icon-swap is-swapping' : 'sc-icon-swap'}
    >
      {children}
    </span>
  );
};
