import { X } from 'lucide-react';
import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { showDialogFromPointer } from '../motion';

// Scoped type augmentation for modern HTML <dialog closedby> attribute
declare module 'react' {
  interface DialogHTMLAttributes<T> {
    closedby?: 'any' | 'closerequest' | 'none';
  }
}

export interface ModalDialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  wide?: boolean;
  footer?: React.ReactNode;
  closeLabel?: string;
  children: React.ReactNode;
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

/**
 * Modern native HTML <dialog> modal wrapper:
 * - Opened strictly via `showModal()` (never overriding closed `display`, no redundant `role`/`aria-modal`, no body scroll lock)
 * - Uses declarative `closedby="any"` with a pointerdown + pointerup outside-rect fallback for older engines
 */
export const ModalDialog: React.FC<ModalDialogProps> = ({
  open,
  title,
  onClose,
  wide = false,
  footer,
  closeLabel = 'Close',
  children,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pointerDownOutsideRef = useRef<boolean>(false);
  const [present, setPresent] = useState(open);
  const titleId = useId();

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
    // Keep the native top layer and focus trap until the exit transition ends.
    // Reopening during the transition cancels this close.
    let cancelled = false;
    const transitions = dialog.getAnimations().map((animation) => animation.finished);
    void Promise.allSettled(transitions).then(() => {
      if (cancelled) return;
      dialog.close();
      setPresent(false);
    });
    return () => { cancelled = true; };
  }, [open]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDialogElement>): void => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    pointerDownOutsideRef.current = isPointerOutsideDialog(event, dialog);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDialogElement>): void => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const endedOutside = isPointerOutsideDialog(event, dialog);
    if (pointerDownOutsideRef.current && endedOutside && dialog.open) {
      onClose();
    }
    pointerDownOutsideRef.current = false;
  };

  const handleNativeClose = (): void => {
    pointerDownOutsideRef.current = false;
    if (open && !dialogRef.current?.open) onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby={titleId}
      data-closing={!open && present ? '' : undefined}
      className={`sc-dialog${wide ? ' sc-dialog--wide' : ''}`}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClose={handleNativeClose}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
    >
      {open || present ? (
        <>
          <div className="sc-dialog__header">
            <h2 id={titleId} className="sc-dialog__title">{title}</h2>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm sc-dialog__close"
              aria-label={closeLabel}
              onClick={onClose}
            >
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <div className="sc-dialog__body">{children}</div>
          {footer ? <div className="sc-dialog__footer">{footer}</div> : null}
        </>
      ) : null}
    </dialog>
  );
};
