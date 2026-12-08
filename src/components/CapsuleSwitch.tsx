import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface CapsuleOption {
  label: string;
  value: string;
  badge?: string | number;
}

interface CapsuleSwitchProps {
  options: CapsuleOption[];
  active: string;
  onChange: (value: string) => void;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Replicates MoonTVPlus's signature sliding-pill CapsuleSwitch control.
 */
export const CapsuleSwitch: React.FC<CapsuleSwitchProps> = ({
  options,
  active,
  onChange,
  size = 'md',
  className = '',
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [indicator, setIndicator] = useState({ left: 0, width: 0 });

  const activeIndex = options.findIndex((o) => o.value === active);
  const sig = options.map((o) => `${o.value}:${o.label}:${o.badge ?? ''}`).join('|');

  const updateIndicator = useCallback(() => {
    const btn = btnRefs.current[activeIndex];
    if (!btn) {
      setIndicator({ left: 0, width: 0 });
      return;
    }
    setIndicator({
      left: btn.offsetLeft,
      width: btn.offsetWidth,
    });
  }, [activeIndex]);

  useLayoutEffect(() => {
    updateIndicator();
  }, [updateIndicator, sig]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateIndicator);
    ro.observe(el);
    return () => ro.disconnect();
  }, [updateIndicator]);

  const padClass = size === 'sm' ? 'px-3 py-1 text-xs' : 'px-4 py-1.5 text-sm';

  return (
    <div
      className={`relative inline-flex bg-gray-200/85 dark:bg-gray-800/90 rounded-full p-1 max-w-full border border-gray-300/40 dark:border-gray-700/60 ${className}`}
    >
      <div
        ref={scrollRef}
        className="relative flex items-center overflow-x-auto scrollbar-hide"
      >
        {indicator.width > 0 && (
          <div
            className="absolute top-0 bottom-0 bg-white dark:bg-gray-600/90 rounded-full shadow-sm transition-all duration-300 ease-out pointer-events-none"
            style={{ left: `${indicator.left}px`, width: `${indicator.width}px` }}
          />
        )}
        {options.map((opt, idx) => {
          const isActive = opt.value === active;
          return (
            <button
              key={opt.value}
              ref={(el) => {
                btnRefs.current[idx] = el;
              }}
              type="button"
              onClick={() => onChange(opt.value)}
              className={`relative z-10 inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors duration-200 select-none ${padClass} ${
                isActive
                  ? 'text-gray-900 dark:text-white'
                  : 'text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-200'
              }`}
            >
              <span>{opt.label}</span>
              {opt.badge !== undefined && opt.badge !== '' && (
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] leading-4 ${
                    isActive
                      ? 'bg-brand-500/15 text-brand-600 dark:bg-brand-400/20 dark:text-brand-300'
                      : 'bg-gray-300/70 text-gray-600 dark:bg-gray-700 dark:text-gray-400'
                  }`}
                >
                  {opt.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
