import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Z_LAYERS } from '@/lib/zIndex';

/**
 * Global active modal stack so pressing `Escape` dismisses ONLY the topmost open modal/dialog
 * (e.g. a nested `ConfirmDialog` or `ImageViewer` without closing the parent modal underneath).
 */
const activeEscapeStack: Array<{ id: string; onEscape: () => void }> = [];
let globalKeyListenerAttached = false;

function handleGlobalModalKeyDown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || activeEscapeStack.length === 0) return;
  const top = activeEscapeStack[activeEscapeStack.length - 1];
  if (top) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    top.onEscape();
  }
}

/** Returns true whenever any modal, drawer, lightbox, dropdown, or context menu is open. */
export function hasActiveEscapeOverlay(): boolean {
  return activeEscapeStack.length > 0;
}

function syncGlobalEscapeListener(): void {
  if (typeof window === 'undefined') return;
  if (activeEscapeStack.length > 0 && !globalKeyListenerAttached) {
    window.addEventListener('keydown', handleGlobalModalKeyDown, true);
    globalKeyListenerAttached = true;
  } else if (activeEscapeStack.length === 0 && globalKeyListenerAttached) {
    window.removeEventListener('keydown', handleGlobalModalKeyDown, true);
    globalKeyListenerAttached = false;
  }
}

/** Register a stacked Escape-to-close handler while `active` is true. */
export function useStackedEscape(active: boolean, onEscape: () => void, disabled = false): void {
  const id = useId();
  const callbackRef = useRef(onEscape);
  callbackRef.current = onEscape;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useEffect(() => {
    if (!active) return;
    const entry = {
      id,
      onEscape: () => {
        if (!disabledRef.current) {
          callbackRef.current();
        }
      },
    };
    activeEscapeStack.push(entry);
    syncGlobalEscapeListener();
    return () => {
      const idx = activeEscapeStack.findIndex((item) => item.id === id);
      if (idx >= 0) activeEscapeStack.splice(idx, 1);
      syncGlobalEscapeListener();
    };
  }, [active, id]);
}

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  /** Layer tier (`'modal'` = 1400, `'confirm'` = 1500). Defaults to `'modal'`. */
  layer?: 'modal' | 'confirm';
  /** Maximum width & panel sizing classes (default `'max-w-lg'`). */
  panelClassName?: string;
  /** Backdrop alignment/padding overrides. */
  backdropClassName?: string;
  /** Prevent closing via Escape or backdrop click while an async operation is running. */
  disableDismiss?: boolean;
  ariaLabel?: string;
  ariaLabelledBy?: string;
}

/**
 * Canonical Modal primitive portaled to `document.body` with stacked Escape handling,
 * backdrop click dismissal, ARIA dialog semantics, and centralized Z-index layering.
 */
export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  children,
  layer = 'modal',
  panelClassName = 'max-w-lg p-6',
  backdropClassName = 'items-center justify-center p-4 bg-black/60',
  disableDismiss = false,
  ariaLabel,
  ariaLabelledBy,
}) => {
  useStackedEscape(open, onClose, disableDismiss);

  if (!open || typeof document === 'undefined') return null;

  const zCls = layer === 'confirm' ? Z_LAYERS.CONFIRM_DIALOG : Z_LAYERS.MODAL;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onClick={() => {
        if (!disableDismiss) onClose();
      }}
      className={`fixed inset-0 ${zCls} flex ${backdropClassName} backdrop-blur-sm animate-fade-in`}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 shadow-2xl text-gray-900 dark:text-gray-100 animate-slide-up ${panelClassName}`}
      >
        {children}
      </div>
    </div>,
    document.body
  );
};
