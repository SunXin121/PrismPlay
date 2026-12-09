import React from 'react';
import { AlertTriangle, Info, Loader2, X } from 'lucide-react';
import { Modal } from '@/components/Modal';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'warning' | 'info';
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  confirmLabel = '确认',
  cancelLabel = '取消',
  variant = 'danger',
  loading = false,
  onConfirm,
  onCancel,
}) => {
  const iconBoxCls =
    variant === 'danger'
      ? 'bg-red-500/15 text-red-500 border-red-500/25'
      : variant === 'warning'
        ? 'bg-amber-500/15 text-amber-500 border-amber-500/25'
        : 'bg-brand-500/15 text-brand-500 border-brand-500/25';

  const confirmBtnCls =
    variant === 'danger'
      ? 'bg-red-600 hover:bg-red-500 text-white shadow-red-600/25'
      : variant === 'warning'
        ? 'bg-amber-600 hover:bg-amber-500 text-white shadow-amber-600/25'
        : 'bg-brand-600 hover:bg-brand-500 text-white shadow-brand-600/25';

  return (
    <Modal
      open={open}
      onClose={onCancel}
      layer="confirm"
      disableDismiss={loading}
      ariaLabelledBy="prismplay-confirm-title"
      panelClassName="max-w-md overflow-hidden"
    >
      <div className="p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3.5">
          <div
            className={`w-10 h-10 rounded-xl border flex items-center justify-center flex-shrink-0 ${iconBoxCls}`}
          >
            {variant === 'info' ? (
              <Info className="w-5 h-5" />
            ) : (
              <AlertTriangle className="w-5 h-5" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <h3
              id="prismplay-confirm-title"
              className="text-base font-bold text-gray-900 dark:text-gray-100"
            >
              {title}
            </h3>
            {description && (
              <div className="mt-1.5 text-xs sm:text-sm text-gray-600 dark:text-gray-400 leading-relaxed">
                {description}
              </div>
            )}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            aria-label="关闭"
            className="p-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="px-4 py-2 rounded-xl text-xs sm:text-sm font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 disabled:opacity-50 transition-colors"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void onConfirm()}
            className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold shadow-sm disabled:opacity-50 transition-colors ${confirmBtnCls}`}
          >
            {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
};
