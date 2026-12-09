import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { triggerGlobalError } from '@/lib/router';
import { Z_LAYERS } from '@/lib/zIndex';

interface ErrorBannerState {
  id: string;
  message: string;
  timestamp: number;
}

export { triggerGlobalError };

/**
 * Floating global error indicator matching MoonTVPlus `GlobalErrorIndicator`.
 * Listens for `globalError` CustomEvents as well as unhandled promise rejections.
 */
export const GlobalErrorIndicator: React.FC = () => {
  const [currentError, setCurrentError] = useState<ErrorBannerState | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [isReplacing, setIsReplacing] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [hovered, setHovered] = useState(false);

  const currentRef = useRef<ErrorBannerState | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);

  currentRef.current = currentError;

  const clearTimers = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
  }, []);

  const handleClose = useCallback(() => {
    clearTimers();
    setIsClosing(true);
    setIsReplacing(false);
    exitTimerRef.current = window.setTimeout(() => {
      setIsVisible(false);
      setCurrentError(null);
      setIsClosing(false);
      exitTimerRef.current = null;
    }, 260);
  }, [clearTimers]);

  useEffect(() => {
    const show = (message: string) => {
      const clean = message.trim();
      if (!clean) return;
      clearTimers();
      setIsClosing(false);
      setIsVisible(true);

      const next: ErrorBannerState = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        message: clean,
        timestamp: Date.now(),
      };

      if (currentRef.current) {
        setCurrentError(next);
        setIsReplacing(true);
        window.setTimeout(() => setIsReplacing(false), 200);
      } else {
        setCurrentError(next);
      }
    };

    const onCustomError = (event: Event) => {
      const msg = (event as CustomEvent<{ message?: string }>).detail?.message;
      if (msg) show(msg);
    };

    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      const msg =
        typeof reason === 'string'
          ? reason
          : reason instanceof Error
            ? reason.message
            : '';
      if (msg && !msg.includes('AbortError')) {
        show(msg);
      }
    };

    window.addEventListener('globalError', onCustomError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
      clearTimers();
      window.removeEventListener('globalError', onCustomError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, [clearTimers]);

  useEffect(() => {
    if (!currentError || isClosing || hovered) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      handleClose();
    }, 5500);
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [currentError, isClosing, hovered, handleClose]);

  if (!isVisible || !currentError) return null;

  return (
    <div
      role="alert"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`fixed top-4 right-4 ${Z_LAYERS.TOAST} max-w-[420px] min-w-[280px] px-2 sm:px-0`}
    >
      <div
        className={`flex items-start gap-2.5 px-4 py-3 rounded-xl text-white shadow-2xl border border-red-300/30 backdrop-blur-md transition-all duration-250 ${
          isClosing ? '-translate-y-3 opacity-0' : 'translate-y-0 opacity-100'
        } ${isReplacing ? 'scale-[1.03] bg-red-500/95' : 'scale-100 bg-red-600/95'} animate-fade-in`}
      >
        <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-red-100" />
        <span className="text-xs sm:text-sm font-medium flex-1 leading-snug break-words">
          {currentError.message}
        </span>
        <button
          type="button"
          onClick={handleClose}
          aria-label="关闭错误提示"
          className="p-0.5 rounded-md text-white/80 hover:text-white hover:bg-white/15 transition-colors flex-shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
