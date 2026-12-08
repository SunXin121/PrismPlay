import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  placement?: 'right' | 'left' | 'bottom';
  widthClass?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export const Drawer: React.FC<DrawerProps> = ({
  open,
  onClose,
  title,
  subtitle,
  placement = 'right',
  widthClass = 'w-full max-w-md',
  footer,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const containerAlign =
    placement === 'left'
      ? 'justify-start items-stretch'
      : placement === 'bottom'
        ? 'justify-center items-end'
        : 'justify-end items-stretch';

  const panelShape =
    placement === 'left'
      ? `${widthClass} h-full border-r rounded-r-2xl`
      : placement === 'bottom'
        ? 'w-full max-h-[82vh] border-t rounded-t-2xl'
        : `${widthClass} h-full border-l rounded-l-2xl`;

  const drawer = (
    <div
      role="dialog"
      aria-modal="true"
      className={`fixed inset-0 z-[1400] flex ${containerAlign} bg-black/55 backdrop-blur-sm animate-fade-in`}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex flex-col bg-white/95 dark:bg-gray-900/95 backdrop-blur-xl border-gray-200/80 dark:border-gray-800 shadow-2xl text-gray-900 dark:text-gray-100 ${panelShape}`}
      >
        {(title || subtitle) && (
          <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-gray-200/70 dark:border-gray-800 flex-shrink-0">
            <div className="min-w-0">
              {title && <h3 className="text-base font-bold truncate">{title}</h3>}
              {subtitle && (
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 truncate">
                  {subtitle}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭抽屉"
              className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-5 py-4 min-h-0">{children}</div>

        {footer && (
          <div className="px-5 py-3.5 border-t border-gray-200/70 dark:border-gray-800 flex-shrink-0 bg-gray-50/70 dark:bg-gray-950/50">
            {footer}
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer;
};
