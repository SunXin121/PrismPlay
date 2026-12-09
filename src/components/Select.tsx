import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { Z_LAYERS } from '@/lib/zIndex';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<T extends string = string> {
  value: T;
  onChange: (value: T) => void;
  options: ReadonlyArray<SelectOption<T>>;
  placeholder?: string;
  disabled?: boolean;
  size?: 'xs' | 'sm' | 'md';
  variant?: 'default' | 'subtle' | 'backdrop';
  fullWidth?: boolean;
  align?: 'left' | 'right';
  className?: string;
  menuClassName?: string;
  title?: string;
  ariaLabel?: string;
}

interface MenuPosition {
  left: number;
  top?: number;
  bottom?: number;
  minWidth: number;
  width?: number;
  maxWidth: number;
  maxHeight: number;
  placement: 'bottom' | 'top';
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'px-2.5 py-1 rounded-lg text-xs gap-1.5 min-h-[28px]',
  sm: 'px-3 py-1.5 rounded-xl text-xs gap-2 min-h-[32px]',
  md: 'px-3.5 py-2 rounded-xl text-sm gap-2 min-h-[38px]',
};

const OPTION_SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'px-2.5 py-1.5 text-xs',
  sm: 'px-2.5 py-1.5 text-xs',
  md: 'px-3 py-2 text-[13px]',
};

export function Select<T extends string = string>({
  value,
  onChange,
  options,
  placeholder = '请选择',
  disabled = false,
  size = 'md',
  variant = 'default',
  fullWidth = true,
  align = 'left',
  className = '',
  menuClassName = '',
  title,
  ariaLabel,
}: SelectProps<T>) {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [pos, setPos] = useState<MenuPosition | null>(null);

  const selectedIndex = useMemo(
    () => options.findIndex((o) => o.value === value),
    [options, value]
  );
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const findNextEnabled = useCallback(
    (start: number, delta: 1 | -1) => {
      const len = options.length;
      if (len === 0) return -1;
      for (let step = 0; step < len; step++) {
        const idx = (start + delta * step + len) % len;
        if (!options[idx]?.disabled) return idx;
      }
      return -1;
    },
    [options]
  );

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 10;
    const gap = 6;

    // Close if trigger scrolled completely outside viewport
    if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) {
      setOpen(false);
      return;
    }

    const rowHeight = size === 'md' ? 36 : 30;
    const estimatedHeight = Math.min(options.length * rowHeight + 12, 268);
    const spaceBelow = Math.max(0, vh - rect.bottom - margin - gap);
    const spaceAbove = Math.max(0, rect.top - margin - gap);
    const openTop = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
    const maxHeight = Math.max(110, Math.min(268, openTop ? spaceAbove : spaceBelow));

    const minWidth = Math.min(Math.max(rect.width, fullWidth ? rect.width : 120), vw - margin * 2);
    const maxWidth = Math.min(Math.max(rect.width, 280), vw - margin * 2);
    const targetWidth = fullWidth ? Math.min(rect.width, vw - margin * 2) : undefined;
    const menuWidthEstimate = targetWidth ?? minWidth;

    let left = align === 'right' ? rect.right - menuWidthEstimate : rect.left;
    if (left + menuWidthEstimate > vw - margin) {
      left = vw - margin - menuWidthEstimate;
    }
    if (left < margin) {
      left = margin;
    }

    setPos({
      left,
      top: openTop ? undefined : rect.bottom + gap,
      bottom: openTop ? vh - rect.top + gap : undefined,
      minWidth,
      width: targetWidth,
      maxWidth,
      maxHeight,
      placement: openTop ? 'top' : 'bottom',
    });
  }, [align, fullWidth, options.length, size]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const initialIdx =
      selectedIndex >= 0 && !options[selectedIndex]?.disabled
        ? selectedIndex
        : findNextEnabled(0, 1);
    setHighlightedIndex(initialIdx);

    requestAnimationFrame(() => {
      if (initialIdx >= 0) {
        optionRefs.current[initialIdx]?.scrollIntoView({ block: 'nearest' });
      }
      // Adjust right-edge overflow once actual menu width is known (for auto-width menus)
      if (!fullWidth && menuRef.current && triggerRef.current) {
        const mRect = menuRef.current.getBoundingClientRect();
        const vw = window.innerWidth;
        if (mRect.right > vw - 10) {
          setPos((prev) =>
            prev ? { ...prev, left: Math.max(10, vw - 10 - mRect.width) } : prev
          );
        }
      }
    });
  }, [open, selectedIndex, options, findNextEnabled, fullWidth]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      updatePosition();
    };

    const handleResize = () => updatePosition();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          const next = findNextEnabled(prev < 0 ? 0 : prev + 1, 1);
          if (next >= 0) optionRefs.current[next]?.scrollIntoView({ block: 'nearest' });
          return next;
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          const next = findNextEnabled(prev < 0 ? options.length - 1 : prev - 1, -1);
          if (next >= 0) optionRefs.current[next]?.scrollIntoView({ block: 'nearest' });
          return next;
        });
      } else if (e.key === 'Home') {
        e.preventDefault();
        const next = findNextEnabled(0, 1);
        setHighlightedIndex(next);
        if (next >= 0) optionRefs.current[next]?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'End') {
        e.preventDefault();
        const next = findNextEnabled(options.length - 1, -1);
        setHighlightedIndex(next);
        if (next >= 0) optionRefs.current[next]?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (highlightedIndex >= 0 && options[highlightedIndex] && !options[highlightedIndex].disabled) {
          onChange(options[highlightedIndex].value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      } else if (e.key === 'Tab') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown, true);
    document.addEventListener('touchstart', handlePointerDown, true);
    window.addEventListener('scroll', handleScroll, true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown, true);
      document.removeEventListener('touchstart', handlePointerDown, true);
      window.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, updatePosition, findNextEnabled, options, highlightedIndex, onChange]);

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      if (!open) {
        e.preventDefault();
        setOpen(true);
      }
    }
  };

  const triggerVariantCls =
    variant === 'backdrop'
      ? open
        ? 'bg-black/55 border-brand-400/70 text-white ring-2 ring-brand-500/25'
        : 'bg-black/40 border-white/20 text-white hover:bg-black/50 hover:border-white/35'
      : variant === 'subtle'
        ? open
          ? 'bg-white dark:bg-gray-900 border-brand-500/70 text-gray-900 dark:text-gray-100 ring-2 ring-brand-500/20'
          : 'bg-white/90 dark:bg-gray-900/80 border-gray-200/80 dark:border-gray-700/80 text-gray-800 dark:text-gray-100 hover:border-gray-300 dark:hover:border-gray-600 hover:bg-white dark:hover:bg-gray-900'
        : open
          ? 'bg-white dark:bg-gray-800 border-brand-500/70 text-gray-900 dark:text-gray-100 ring-2 ring-brand-500/20 shadow-sm'
          : 'bg-gray-50/95 dark:bg-gray-800/80 border-gray-200 dark:border-gray-700 text-gray-900 dark:text-gray-100 hover:border-gray-300 dark:hover:border-gray-600 hover:bg-gray-100/70 dark:hover:bg-gray-800';

  const isDarkMenu = variant === 'backdrop';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel || title}
        title={title}
        disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen((v) => !v);
        }}
        onKeyDown={handleTriggerKeyDown}
        className={`inline-flex items-center justify-between border font-normal text-left transition-all duration-150 focus:outline-none select-none cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
          fullWidth ? 'w-full' : 'w-auto'
        } ${SIZE_CLASSES[size]} ${triggerVariantCls} ${className}`}
      >
        <span
          className={`truncate ${
            selectedOption
              ? ''
              : variant === 'backdrop'
                ? 'text-white/55'
                : 'text-gray-400 dark:text-gray-500'
          }`}
        >
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          className={`flex-shrink-0 transition-transform duration-200 ${
            size === 'md' ? 'w-4 h-4' : 'w-3.5 h-3.5'
          } ${
            variant === 'backdrop'
              ? 'text-white/70'
              : open
                ? 'text-brand-600 dark:text-brand-400'
                : 'text-gray-400 dark:text-gray-500'
          } ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open &&
        pos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            style={{
              left: pos.left,
              top: pos.top,
              bottom: pos.bottom,
              minWidth: pos.minWidth,
              width: pos.width,
              maxWidth: pos.maxWidth,
              maxHeight: pos.maxHeight,
              backdropFilter: 'blur(18px)',
              WebkitBackdropFilter: 'blur(18px)',
            }}
            className={`fixed ${Z_LAYERS.POPOVER} overflow-y-auto overscroll-contain rounded-xl border p-1.5 space-y-0.5 focus:outline-none ${
              pos.placement === 'top' ? 'moon-select-pop-up' : 'moon-select-pop-down'
            } ${
              isDarkMenu
                ? 'bg-gray-900/95 border-white/15 text-gray-100 shadow-[0_16px_40px_-8px_rgba(0,0,0,0.65)]'
                : 'bg-white/95 dark:bg-gray-900/95 border-gray-200/90 dark:border-gray-700/85 text-gray-800 dark:text-gray-100 shadow-[0_12px_36px_-8px_rgba(15,23,42,0.16),0_2px_8px_-2px_rgba(15,23,42,0.06)] dark:shadow-[0_18px_42px_-8px_rgba(0,0,0,0.65)]'
            } ${menuClassName}`}
          >
            {options.length === 0 ? (
              <div className="px-3 py-2 text-xs text-gray-400 text-center">暂无选项</div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightedIndex;
                return (
                  <button
                    key={opt.value}
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={opt.disabled}
                    onMouseEnter={() => {
                      if (!opt.disabled) setHighlightedIndex(idx);
                    }}
                    onMouseDown={(e) => {
                      // Prevent trigger blur flicker before click runs
                      e.preventDefault();
                    }}
                    onClick={() => {
                      if (opt.disabled) return;
                      onChange(opt.value);
                      setOpen(false);
                      triggerRef.current?.focus();
                    }}
                    className={`w-full flex items-center justify-between gap-2.5 rounded-lg text-left transition-colors duration-100 focus:outline-none disabled:opacity-40 disabled:cursor-not-allowed ${
                      OPTION_SIZE_CLASSES[size]
                    } ${
                      isSelected
                        ? isDarkMenu
                          ? 'bg-brand-500/25 text-brand-300 font-semibold'
                          : 'bg-brand-500/12 dark:bg-brand-500/20 text-brand-600 dark:text-brand-400 font-semibold'
                        : isHighlighted
                          ? isDarkMenu
                            ? 'bg-white/10 text-white'
                            : 'bg-gray-100 dark:bg-gray-800/90 text-gray-900 dark:text-white'
                          : isDarkMenu
                            ? 'text-gray-200 hover:bg-white/10'
                            : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800/90'
                    }`}
                  >
                    <span className="truncate leading-snug">{opt.label}</span>
                    {isSelected && (
                      <Check
                        className={`w-3.5 h-3.5 flex-shrink-0 ${
                          isDarkMenu ? 'text-brand-300' : 'text-brand-600 dark:text-brand-400'
                        }`}
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>,
          document.body
        )}
    </>
  );
}
