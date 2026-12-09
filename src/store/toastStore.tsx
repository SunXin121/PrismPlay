import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

export interface ToastItem {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info';
}

export interface ToastDispatchValue {
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  dismissToast: (id: number) => void;
}

const ToastStateContext = createContext<ToastItem[]>([]);
const ToastDispatchContext = createContext<ToastDispatchValue>({
  showToast: () => {},
  dismissToast: () => {},
});

/**
 * Isolated Toast provider.
 * Enqueuing or auto-dismissing a toast re-renders ONLY `ToastContainer`,
 * keeping `showToast` referentially constant across the entire application.
 */
export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeqRef = useRef(1);
  const timersRef = useRef<Map<number, number>>(new Map());

  const dismissToast = useCallback((id: number) => {
    const timer = timersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, type: 'success' | 'error' | 'info' = 'info') => {
      const id = toastSeqRef.current++;
      setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3400);
      timersRef.current.set(id, timer);
    },
    []
  );

  const dispatchValue = useMemo<ToastDispatchValue>(
    () => ({ showToast, dismissToast }),
    [dismissToast, showToast]
  );

  return (
    <ToastDispatchContext.Provider value={dispatchValue}>
      <ToastStateContext.Provider value={toasts}>{children}</ToastStateContext.Provider>
    </ToastDispatchContext.Provider>
  );
};

export function useToasts(): ToastItem[] {
  return useContext(ToastStateContext);
}

export function useToastActions(): ToastDispatchValue {
  return useContext(ToastDispatchContext);
}
