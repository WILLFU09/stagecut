import { X } from 'lucide-react';
import React, { useEffect, useRef } from 'react';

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

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDialogElement>): void => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    pointerDownOutsideRef.current = isPointerOutsideDialog(event, dialog);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDialogElement>): void => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const endedOutside = isPointerOutsideDialog(event, dialog);
    if (pointerDownOutsideRef.current && endedOutside && dialog.open) {
      dialog.close();
    }
    pointerDownOutsideRef.current = false;
  };

  const handleNativeClose = (): void => {
    pointerDownOutsideRef.current = false;
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      className={`sc-dialog${wide ? ' sc-dialog--wide' : ''}`}
      onClose={handleNativeClose}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
    >
      {open ? (
        <>
          <div className="sc-dialog__header">
            <h2 className="sc-dialog__title">{title}</h2>
            <button
              type="button"
              className="sc-btn sc-btn--ghost sc-btn--sm"
              aria-label={closeLabel}
              onClick={() => dialogRef.current?.close()}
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
