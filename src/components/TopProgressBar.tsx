import React, { useEffect, useRef, useState } from 'react';
import { Z_LAYERS } from '@/lib/zIndex';

/**
 * Slim top emerald loading bar (inspired by MoonTVPlus TopProgressBar).
 * Responds to `prism:progress` CustomEvents (`start` / `done`) triggered by
 * route transitions or long-running async actions.
 */
export const TopProgressBar: React.FC = () => {
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState(0);
  const trickleRef = useRef<number | null>(null);
  const hideRef = useRef<number | null>(null);
  const activeCountRef = useRef(0);

  useEffect(() => {
    const clearTimers = () => {
      if (trickleRef.current !== null) {
        window.clearInterval(trickleRef.current);
        trickleRef.current = null;
      }
      if (hideRef.current !== null) {
        window.clearTimeout(hideRef.current);
        hideRef.current = null;
      }
    };

    const start = () => {
      activeCountRef.current += 1;
      if (hideRef.current !== null) {
        window.clearTimeout(hideRef.current);
        hideRef.current = null;
      }
      setVisible(true);
      setProgress((prev) => (prev > 12 && prev < 90 ? prev : 18));

      if (trickleRef.current === null) {
        trickleRef.current = window.setInterval(() => {
          setProgress((prev) => {
            if (prev >= 90) return prev;
            const step = prev < 50 ? 12 : prev < 75 ? 5 : 2;
            return Math.min(90, prev + step);
          });
        }, 160);
      }
    };

    const done = () => {
      activeCountRef.current = Math.max(0, activeCountRef.current - 1);
      if (activeCountRef.current > 0) return;

      if (trickleRef.current !== null) {
        window.clearInterval(trickleRef.current);
        trickleRef.current = null;
      }
      setProgress(100);
      hideRef.current = window.setTimeout(() => {
        setVisible(false);
        setProgress(0);
        hideRef.current = null;
      }, 240);
    };

    const onProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<{ action?: 'start' | 'done' }>).detail;
      if (detail?.action === 'start') start();
      else if (detail?.action === 'done') done();
    };

    window.addEventListener('prism:progress', onProgress);
    return () => {
      clearTimers();
      window.removeEventListener('prism:progress', onProgress);
    };
  }, []);

  if (!visible) return null;

  return (
    <div
      aria-hidden="true"
      className={`fixed top-0 left-0 right-0 ${Z_LAYERS.TOP_PROGRESS} h-[2.5px] pointer-events-none bg-transparent`}
    >
      <div
        className="h-full bg-gradient-to-r from-brand-400 via-brand-500 to-brand2-400 shadow-[0_0_10px_rgb(var(--brand-500)/0.75)] transition-all duration-200 ease-out"
        style={{ width: `${progress}%` }}
      />
    </div>
  );
};
