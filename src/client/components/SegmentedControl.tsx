import React from 'react';
import { isImeComposing } from '../motion';

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
  title?: string;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
  fullWidth?: boolean;
  size?: 'sm' | 'md';
}

/**
 * Apple Porcelain UI Segmented Control with physical spring-sliding white thumb (`--ease-spring`).
 * Replaces 2-5 way native <select> controls and static tab strips.
 */
export function SegmentedControl<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  className = '',
  fullWidth = false,
  size = 'md',
}: SegmentedControlProps<T>): React.ReactElement {
  const activeIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (isImeComposing(event) || options.length === 0) return;

    const findEnabledFrom = (start: number, step: 1 | -1): number => {
      for (let count = 0; count < options.length; count += 1) {
        const idx = (start + step * count + options.length) % options.length;
        if (!options[idx]?.disabled) return idx;
      }
      return -1;
    };

    let nextIdx = -1;
    switch (event.key) {
      case 'ArrowRight':
        nextIdx = findEnabledFrom((activeIndex + 1) % options.length, 1);
        break;
      case 'ArrowLeft':
        nextIdx = findEnabledFrom((activeIndex - 1 + options.length) % options.length, -1);
        break;
      case 'Home':
        nextIdx = findEnabledFrom(0, 1);
        break;
      case 'End':
        nextIdx = findEnabledFrom(options.length - 1, -1);
        break;
      default:
        return;
    }

    const target = nextIdx >= 0 ? options[nextIdx] : undefined;
    if (!target || target.disabled) return;
    event.preventDefault();
    if (target.value !== value) {
      onChange(target.value);
    }
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIdx]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={[
        'sc-apple-seg',
        fullWidth ? 'sc-apple-seg--full' : '',
        size === 'sm' ? 'sc-apple-seg--sm' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        {
          '--seg-count': Math.max(1, options.length),
          '--seg-active': activeIndex,
        } as React.CSSProperties
      }
      onKeyDown={handleKeyDown}
    >
      <span className="sc-apple-seg__thumb" aria-hidden="true" />
      {options.map((opt) => {
        const isActive = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={isActive}
            tabIndex={isActive ? 0 : -1}
            disabled={opt.disabled}
            title={opt.title ?? opt.label}
            className={`sc-apple-seg__item${isActive ? ' sc-apple-seg__item--active' : ''}`}
            onClick={() => {
              if (!opt.disabled && opt.value !== value) {
                onChange(opt.value);
              }
            }}
          >
            {opt.icon ? <span className="sc-apple-seg__icon" aria-hidden="true">{opt.icon}</span> : null}
            <span className="sc-apple-seg__label">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}
