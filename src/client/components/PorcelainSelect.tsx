import { Check, ChevronDown } from 'lucide-react';
import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isImeComposing, usePresence } from '../motion';

export interface PorcelainSelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface PorcelainSelectProps {
  value: string;
  options: readonly PorcelainSelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  title?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  size?: 'sm' | 'md';
  variant?: 'default' | 'header';
  align?: 'left' | 'right';
  id?: string;
}

interface MenuCoords {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
  inDialog: boolean;
}

function isTriggerClippedOut(
  trigger: HTMLElement,
  dialogEl: HTMLDialogElement | null,
): boolean {
  const rect = trigger.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    return true;
  }
  if (
    rect.bottom <= 2 ||
    rect.top >= window.innerHeight - 2 ||
    rect.right <= 2 ||
    rect.left >= window.innerWidth - 2
  ) {
    return true;
  }

  let ancestor: HTMLElement | null = trigger.parentElement;
  while (ancestor && ancestor !== document.body && ancestor !== document.documentElement) {
    const style = window.getComputedStyle(ancestor);
    const clipsY = /(auto|scroll|hidden|clip)/.test(style.overflowY);
    const clipsX = /(auto|scroll|hidden|clip)/.test(style.overflowX);
    if (clipsY || clipsX) {
      const clipRect = ancestor.getBoundingClientRect();
      if (clipsY && (rect.bottom <= clipRect.top + 2 || rect.top >= clipRect.bottom - 2)) {
        return true;
      }
      if (clipsX && (rect.right <= clipRect.left + 2 || rect.left >= clipRect.right - 2)) {
        return true;
      }
    }
    if (dialogEl && ancestor === dialogEl) {
      break;
    }
    ancestor = ancestor.parentElement;
  }

  return false;
}

/**
 * Apple Porcelain UI Liquid Glass select-only combobox (zero native <select>):
 * - W3C APG select-only combobox: role="combobox" + aria-activedescendant + roving-free tabIndex={-1} options
 * - Two-pass measured geometry: clamps right edge against actual rendered menu width & caps maxHeight to available space
 * - Scroll-clipping awareness: auto-closes if trigger scrolls outside viewport or modal scroll body
 * - Smart portal targeting: renders inside <dialog> top-layer when nested in a modal, or document.body otherwise
 */
export const PorcelainSelect: React.FC<PorcelainSelectProps> = ({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  placeholder = '',
  disabled = false,
  className = '',
  size = 'md',
  variant = 'default',
  align = 'left',
  id,
}) => {
  const [open, setOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState<number>(-1);
  const [coords, setCoords] = useState<MenuCoords | null>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();
  const { mounted, leaving } = usePresence(open, 160);

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const computeMenuPosition = useCallback(
    (closeIfClipped = false) => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const dialogEl = trigger.closest('dialog');
      const inDialog = Boolean(dialogEl && dialogEl.open);

      if (closeIfClipped && isTriggerClippedOut(trigger, inDialog ? dialogEl : null)) {
        setOpen(false);
        return;
      }

      const rect = trigger.getBoundingClientRect();
      const target = (inDialog && dialogEl ? dialogEl : document.body) as HTMLElement;
      setPortalTarget(target);

      const estimatedMenuHeight = Math.min(280, Math.max(48, options.length * 36 + 12));
      const measuredW = menuRef.current?.offsetWidth ?? 0;

      if (inDialog && dialogEl) {
        const dRect = dialogEl.getBoundingClientRect();
        const pad = 8;
        const maxW = Math.max(120, Math.min(340, dRect.width - pad * 2));
        const minW = Math.min(maxW, Math.max(rect.width, variant === 'header' ? 148 : 132));
        const effectiveW = measuredW > 0 ? Math.min(maxW, Math.max(minW, measuredW)) : minW;

        const spaceBelow = Math.max(0, dRect.bottom - rect.bottom - 6 - pad);
        const spaceAbove = Math.max(0, rect.top - dRect.top - 6 - pad);
        const placeTop = spaceBelow < estimatedMenuHeight && spaceAbove > spaceBelow;
        const availH = placeTop ? spaceAbove : spaceBelow;
        const maxHeight = Math.max(0, Math.min(280, Math.floor(availH)));

        const rawLeft =
          align === 'right'
            ? rect.right - dRect.left - effectiveW
            : rect.left - dRect.left;
        const clampedLeft = Math.max(pad, Math.min(rawLeft, dRect.width - effectiveW - pad));

        setCoords({
          top: placeTop ? undefined : Math.max(pad, rect.bottom - dRect.top + 6),
          bottom: placeTop ? Math.max(pad, dRect.bottom - rect.top + 6) : undefined,
          left: clampedLeft,
          minWidth: minW,
          maxWidth: maxW,
          maxHeight,
          placement: placeTop ? 'top' : 'bottom',
          inDialog: true,
        });
        return;
      }

      const pad = 10;
      const maxW = Math.max(120, Math.min(340, window.innerWidth - pad * 2));
      const minW = Math.min(maxW, Math.max(rect.width, variant === 'header' ? 148 : 132));
      const effectiveW = measuredW > 0 ? Math.min(maxW, Math.max(minW, measuredW)) : minW;

      const spaceBelow = Math.max(0, window.innerHeight - rect.bottom - 6 - pad);
      const spaceAbove = Math.max(0, rect.top - 6 - pad);
      const placeTop = spaceBelow < estimatedMenuHeight && spaceAbove > spaceBelow;
      const availH = placeTop ? spaceAbove : spaceBelow;
      const maxHeight = Math.max(0, Math.min(280, Math.floor(availH)));

      const rawLeft = align === 'right' ? rect.right - effectiveW : rect.left;
      const clampedLeft = Math.max(pad, Math.min(rawLeft, window.innerWidth - effectiveW - pad));

      setCoords({
        top: placeTop ? undefined : Math.max(pad, rect.bottom + 6),
        bottom: placeTop ? Math.max(pad, window.innerHeight - rect.top + 6) : undefined,
        left: clampedLeft,
        minWidth: minW,
        maxWidth: maxW,
        maxHeight,
        placement: placeTop ? 'top' : 'bottom',
        inDialog: false,
      });
    },
    [align, options.length, variant],
  );

  // Initial geometry + highlight index when opening
  useLayoutEffect(() => {
    if (!open) return;
    computeMenuPosition(false);
    setHighlightIndex(selectedIndex >= 0 ? selectedIndex : options.findIndex((o) => !o.disabled));
  }, [open, computeMenuPosition, selectedIndex, options]);

  // Second pass once the menu portal is mounted so right-edge clamp reflects actual rendered width
  useLayoutEffect(() => {
    if (!open || !mounted || !menuRef.current) return;
    computeMenuPosition(false);
  }, [open, mounted, portalTarget, computeMenuPosition]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent): void => {
      const targetNode = event.target as Node | null;
      if (
        targetNode &&
        (triggerRef.current?.contains(targetNode) || menuRef.current?.contains(targetNode))
      ) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (isImeComposing(event)) return;
      if (event.key === 'Escape') {
        const activeEl = document.activeElement;
        const focusInside = Boolean(
          activeEl &&
            (triggerRef.current?.contains(activeEl) || menuRef.current?.contains(activeEl)),
        );
        setOpen(false);
        // Only intercept Escape & restore focus when focus belongs to this combobox/listbox;
        // if focus moved to an external control (e.g. modal close button), let Escape propagate naturally.
        if (focusInside || activeEl === document.body) {
          event.preventDefault();
          event.stopPropagation();
          if (focusInside) {
            triggerRef.current?.focus();
          }
        }
      }
    };

    const handleScrollOrResize = (event: Event): void => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) {
        return;
      }
      computeMenuPosition(true);
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleScrollOrResize, { passive: true });
    window.addEventListener('scroll', handleScrollOrResize, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open, computeMenuPosition]);

  useEffect(() => {
    if (!open || highlightIndex < 0) return;
    const itemEl = menuRef.current?.querySelector<HTMLElement>(
      `[data-option-index="${highlightIndex}"]`,
    );
    itemEl?.scrollIntoView({ block: 'nearest' });
  }, [open, highlightIndex]);

  const moveHighlight = (delta: number): void => {
    if (options.length === 0) return;
    let idx = highlightIndex;
    for (let step = 0; step < options.length; step += 1) {
      idx = (idx + delta + options.length) % options.length;
      if (!options[idx]?.disabled) {
        setHighlightIndex(idx);
        return;
      }
    }
  };

  const commitSelection = (opt: PorcelainSelectOption): void => {
    if (opt.disabled || leaving || !open) return;
    if (opt.value !== value) {
      onChange(opt.value);
    }
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (disabled || isImeComposing(event)) return;
    if (event.key === 'Tab') {
      if (open) {
        // Per W3C APG Select-Only Combobox: Tab commits the highlighted option, closes popup, and moves focus.
        const highlightedOpt = options[highlightIndex];
        if (highlightedOpt && !highlightedOpt.disabled && highlightedOpt.value !== value) {
          onChange(highlightedOpt.value);
        }
        setOpen(false);
      }
      return;
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        moveHighlight(event.key === 'ArrowDown' ? 1 : -1);
      }
      return;
    }
    if (event.key === 'Home' && open) {
      event.preventDefault();
      const first = options.findIndex((o) => !o.disabled);
      if (first >= 0) setHighlightIndex(first);
      return;
    }
    if (event.key === 'End' && open) {
      event.preventDefault();
      for (let i = options.length - 1; i >= 0; i -= 1) {
        if (!options[i]?.disabled) {
          setHighlightIndex(i);
          break;
        }
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (open) {
        event.preventDefault();
        const targetOpt = options[highlightIndex];
        if (targetOpt && !targetOpt.disabled) {
          commitSelection(targetOpt);
        }
      }
    }
  };

  const handleTriggerBlur = (event: React.FocusEvent<HTMLButtonElement>): void => {
    if (!open) return;
    const nextFocus = event.relatedTarget as Node | null;
    if (
      nextFocus &&
      (triggerRef.current?.contains(nextFocus) || menuRef.current?.contains(nextFocus))
    ) {
      return;
    }
    setOpen(false);
  };

  const activeDescendantId =
    open && highlightIndex >= 0 && options[highlightIndex]
      ? `${listboxId}-opt-${highlightIndex}`
      : undefined;

  const triggerClasses = [
    'sc-porcelain-select',
    variant === 'header' ? 'sc-porcelain-select--header' : '',
    size === 'sm' ? 'sc-porcelain-select--sm' : '',
    open ? 'sc-porcelain-select--open' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const menuPortal =
    mounted && coords && portalTarget
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            aria-hidden={leaving ? 'true' : undefined}
            className="sc-porcelain-menu pop-surface liquid-glass-elevated"
            data-leaving={leaving ? 'true' : undefined}
            data-placement={coords.placement}
            style={{
              position: coords.inDialog ? 'absolute' : 'fixed',
              top: coords.top !== undefined ? `${coords.top}px` : undefined,
              bottom: coords.bottom !== undefined ? `${coords.bottom}px` : undefined,
              left: `${coords.left}px`,
              minWidth: `${coords.minWidth}px`,
              maxWidth: `${coords.maxWidth}px`,
              maxHeight: `${coords.maxHeight}px`,
              pointerEvents: leaving ? 'none' : undefined,
            }}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === highlightIndex;
              return (
                <button
                  key={`${opt.value}-${idx}`}
                  id={`${listboxId}-opt-${idx}`}
                  type="button"
                  role="option"
                  tabIndex={-1}
                  aria-selected={isSelected}
                  aria-disabled={opt.disabled || undefined}
                  disabled={opt.disabled || leaving}
                  data-option-index={idx}
                  data-highlighted={isHighlighted ? 'true' : undefined}
                  className={`sc-porcelain-menu__item${
                    isSelected ? ' sc-porcelain-menu__item--active' : ''
                  }`}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => {
                    if (!opt.disabled && !leaving) setHighlightIndex(idx);
                  }}
                  onClick={() => commitSelection(opt)}
                >
                  <span className="sc-porcelain-menu__text">
                    <span className="sc-porcelain-menu__label">{opt.label}</span>
                    {opt.description ? (
                      <span className="sc-porcelain-menu__desc">{opt.description}</span>
                    ) : null}
                  </span>
                  <span className="sc-porcelain-menu__check" aria-hidden="true">
                    {isSelected ? <Check size={14} strokeWidth={2.2} /> : null}
                  </span>
                </button>
              );
            })}
          </div>,
          portalTarget,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        disabled={disabled}
        className={triggerClasses}
        aria-label={ariaLabel}
        title={title ?? selectedOption?.label ?? placeholder}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={activeDescendantId}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={handleTriggerKeyDown}
        onBlur={handleTriggerBlur}
      >
        <span className="sc-porcelain-select__value">
          {selectedOption?.label ?? placeholder}
        </span>
        <ChevronDown
          size={14}
          strokeWidth={1.9}
          className="sc-porcelain-select__chevron"
          aria-hidden="true"
        />
      </button>
      {menuPortal}
    </>
  );
};
