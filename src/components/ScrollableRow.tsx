import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface ScrollableRowProps {
  title: string;
  subtitle?: string;
  actionLabel?: string;
  onAction?: () => void;
  rightSlot?: React.ReactNode;
  children: React.ReactNode;
}

export const ScrollableRow: React.FC<ScrollableRowProps> = ({
  title,
  subtitle,
  actionLabel,
  onAction,
  rightSlot,
  children,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);

  const checkScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setCanLeft(el.scrollLeft > 8);
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 8);
  }, []);

  useEffect(() => {
    checkScroll();
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(checkScroll);
    ro.observe(el);
    return () => ro.disconnect();
  }, [checkScroll, children]);

  const scrollBy = (dir: -1 | 1) => {
    const el = ref.current;
    if (!el) return;
    const amount = Math.max(320, el.clientWidth * 0.78);
    el.scrollBy({ left: dir * amount, behavior: 'smooth' });
  };

  const hasHeader = Boolean(title || subtitle || rightSlot || (actionLabel && onAction));

  return (
    <section className="relative">
      {hasHeader && (
        <div className="flex items-center justify-between mb-3.5 px-0.5">
          <div className="flex items-baseline gap-2.5 min-w-0">
            {title && (
              <h2 className="text-lg sm:text-xl font-bold tracking-tight text-gray-900 dark:text-gray-100 flex items-center gap-2">
                <span className="inline-block w-1 h-5 rounded-full bg-brand-500" />
                <span>{title}</span>
              </h2>
            )}
            {subtitle && (
              <span className="text-xs text-gray-500 dark:text-gray-400 truncate hidden sm:inline">
                {subtitle}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {rightSlot}
            {actionLabel && onAction && (
              <button
                type="button"
                onClick={onAction}
                className="inline-flex items-center gap-0.5 text-xs font-medium text-gray-500 hover:text-brand-600 dark:text-gray-400 dark:hover:text-brand-400 transition-colors"
              >
                <span>{actionLabel}</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="relative group/row">
        {canLeft && (
          <button
            type="button"
            onClick={() => scrollBy(-1)}
            aria-label="向左滚动"
            className="hidden sm:flex absolute left-1 top-[38%] -translate-y-1/2 z-20 w-9 h-9 rounded-full items-center justify-center bg-white/90 dark:bg-gray-900/90 text-gray-800 dark:text-gray-100 shadow-lg border border-gray-200/70 dark:border-gray-700/70 backdrop-blur-md opacity-0 group-hover/row:opacity-100 hover:bg-brand-500 hover:text-white hover:border-brand-500 transition-all"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        <div
          ref={ref}
          onScroll={checkScroll}
          className="flex gap-3.5 sm:gap-4 overflow-x-auto scrollbar-hide pb-2 pt-1 -mx-1 px-1"
        >
          {children}
        </div>

        {canRight && (
          <button
            type="button"
            onClick={() => scrollBy(1)}
            aria-label="向右滚动"
            className="hidden sm:flex absolute right-1 top-[38%] -translate-y-1/2 z-20 w-9 h-9 rounded-full items-center justify-center bg-white/90 dark:bg-gray-900/90 text-gray-800 dark:text-gray-100 shadow-lg border border-gray-200/70 dark:border-gray-700/70 backdrop-blur-md opacity-0 group-hover/row:opacity-100 hover:bg-brand-500 hover:text-white hover:border-brand-500 transition-all"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>
    </section>
  );
};
