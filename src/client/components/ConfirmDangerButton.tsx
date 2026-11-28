import { Trash2 } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';

export interface ConfirmDangerButtonProps {
  onConfirm: () => void | Promise<void>;
  label?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  title?: string;
  size?: 'sm' | 'md';
  icon?: React.ReactNode;
  disabled?: boolean;
  timeoutMs?: number;
}

/**
 * 2-step inline confirmation button for destructive actions (UX Rule 7):
 * - 1st click transforms into a crisp inline pill: "确认删除? / 取消"
 * - Auto-resets to idle after 3 seconds if untouched so nobody loses work by accident
 */
export const ConfirmDangerButton: React.FC<ConfirmDangerButtonProps> = ({
  onConfirm,
  label,
  confirmLabel = '确认删除?',
  cancelLabel = '取消',
  title = '删除',
  size = 'sm',
  icon,
  disabled = false,
  timeoutMs = 3000,
}) => {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = (): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearTimer();
  }, []);

  const handleArm = (e: React.MouseEvent<HTMLButtonElement>): void => {
    e.stopPropagation();
    if (disabled || busy) return;
    setArmed(true);
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      setArmed(false);
      timerRef.current = null;
    }, timeoutMs);
  };

  const handleCancel = (e: React.MouseEvent<HTMLButtonElement>): void => {
    e.stopPropagation();
    clearTimer();
    setArmed(false);
  };

  const handleConfirm = async (e: React.MouseEvent<HTMLButtonElement>): Promise<void> => {
    e.stopPropagation();
    if (busy) return;
    clearTimer();
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };

  if (armed) {
    return (
      <span className="sc-confirm-danger" role="group" aria-label={confirmLabel}>
        <button
          type="button"
          className="sc-confirm-danger__ok"
          disabled={busy}
          onClick={(e) => void handleConfirm(e)}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className="sc-confirm-danger__cancel"
          disabled={busy}
          onClick={handleCancel}
        >
          {cancelLabel}
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      className={`sc-btn sc-btn--danger${size === 'sm' ? ' sc-btn--sm' : ''}`}
      disabled={disabled || busy}
      title={title}
      aria-label={label ?? title}
      onClick={handleArm}
    >
      {icon ?? <Trash2 size={size === 'sm' ? 13 : 14} strokeWidth={1.75} aria-hidden="true" />}
      {label ? <span>{label}</span> : null}
    </button>
  );
};
