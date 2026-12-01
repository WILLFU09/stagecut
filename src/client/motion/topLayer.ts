let lastPointer: { x: number; y: number; at: number } | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (event) => {
      lastPointer = {
        x: event.clientX,
        y: event.clientY,
        at: performance.now(),
      };
    },
    { capture: true, passive: true },
  );
}

/**
 * Opens a native <dialog> via `showModal()` and sets its CSS `transform-origin`
 * to the most recent pointer click so the modal causally blooms from the trigger.
 */
export function showDialogFromPointer(dialog: HTMLDialogElement): void {
  dialog.removeAttribute('data-panic-close');
  if (!dialog.open) {
    dialog.showModal();
  }
  const recent = lastPointer && performance.now() - lastPointer.at < 1200 ? lastPointer : null;
  if (!recent) {
    dialog.style.transformOrigin = '';
    return;
  }
  const rect = dialog.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    dialog.style.transformOrigin = '';
    return;
  }
  const ox = Math.max(0, Math.min(rect.width, recent.x - rect.left));
  const oy = Math.max(0, Math.min(rect.height, recent.y - rect.top));
  dialog.style.transformOrigin = `${ox.toFixed(0)}px ${oy.toFixed(0)}px`;
}

/**
 * Immediately closes a <dialog> with zero exit ghosting on both dialog and backdrop.
 */
export function forceCloseDialogImmediately(dialog: HTMLDialogElement | null): void {
  if (!dialog || !dialog.open) return;
  dialog.setAttribute('data-panic-close', 'true');
  dialog.close();
}
