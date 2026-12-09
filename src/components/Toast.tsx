import React from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { Z_LAYERS } from '@/lib/zIndex';
import { useToastActions, useToasts } from '@/store/appStore';

export const ToastContainer: React.FC = () => {
  const toasts = useToasts();
  const { dismissToast } = useToastActions();
  if (toasts.length === 0 || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className={`fixed bottom-5 right-5 ${Z_LAYERS.TOAST} flex flex-col gap-2 max-w-sm pointer-events-none`}
    >
      {toasts.map((t) => {
        const icon =
          t.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
          ) : t.type === 'error' ? (
            <XCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
          ) : (
            <Info className="w-4 h-4 text-sky-500 flex-shrink-0" />
          );
        const border =
          t.type === 'success'
            ? 'border-emerald-500/30'
            : t.type === 'error'
              ? 'border-red-500/30'
              : 'border-gray-200/70 dark:border-gray-700/70';

        return (
          <div
            key={t.id}
            className={`pointer-events-auto animate-slide-up flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-white/95 dark:bg-gray-900/95 backdrop-blur-xl border ${border} shadow-xl text-sm text-gray-800 dark:text-gray-100`}
          >
            {icon}
            <span className="flex-1 leading-snug break-words">{t.message}</span>
            <button
              onClick={() => dismissToast(t.id)}
              className="p-0.5 rounded text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              aria-label="关闭提示"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>,
    document.body
  );
};
