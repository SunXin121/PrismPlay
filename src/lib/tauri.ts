import { useEffect, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as tauriOpenDialog, save as tauriSaveDialog } from '@tauri-apps/plugin-dialog';
import { openUrl as tauriOpenUrl } from '@tauri-apps/plugin-opener';
import { isTauriRuntime } from './api';

export interface FileDialogFilter {
  name: string;
  extensions: string[];
}

/**
 * Race-safe Tauri event subscription adapter.
 * Prevents listener leaks under `<React.StrictMode>` and rapid unmount-before-promise-resolution,
 * and suppresses callbacks once the returned disposer has been invoked.
 */
export function subscribeTauriEvent<T = unknown>(
  eventName: string,
  handler: (payload: T) => void
): () => void {
  if (!isTauriRuntime()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;

  listen<T>(eventName, (ev) => {
    if (!disposed) {
      handler(ev.payload);
    }
  })
    .then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    if (unlisten) {
      const fn = unlisten;
      unlisten = null;
      fn();
    }
  };
}

/** React hook wrapping `subscribeTauriEvent` with a stable latest-handler ref. */
export function useTauriEvent<T = unknown>(
  eventName: string,
  handler: (payload: T) => void,
  enabled = true
): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!enabled) return;
    return subscribeTauriEvent<T>(eventName, (payload) => {
      handlerRef.current(payload);
    });
  }, [enabled, eventName]);
}

/** Toggle OS window fullscreen state, returning the new fullscreen state (or `null` if unavailable). */
export async function toggleWindowFullscreen(): Promise<boolean | null> {
  if (!isTauriRuntime()) return null;
  const win = getCurrentWindow();
  const current = await win.isFullscreen();
  const next = !current;
  await win.setFullscreen(next);
  return next;
}

/** Ensure the OS window exits fullscreen mode if currently fullscreen. */
export async function exitWindowFullscreen(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const win = getCurrentWindow();
    const isFs = await win.isFullscreen();
    if (isFs) {
      await win.setFullscreen(false);
    }
  } catch {
    // ignore window teardown errors
  }
}

/** Subscribe to window resize events and report fullscreen state transitions race-safely. */
export function subscribeWindowFullscreen(onChange: (isFullscreen: boolean) => void): () => void {
  if (!isTauriRuntime()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;
  const win = getCurrentWindow();

  const syncFs = () => {
    if (disposed) return;
    void win
      .isFullscreen()
      .then((fs) => {
        if (!disposed) onChange(fs);
      })
      .catch(() => {});
  };

  win
    .onResized(syncFs)
    .then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    })
    .catch(() => {});

  return () => {
    disposed = true;
    if (unlisten) {
      const fn = unlisten;
      unlisten = null;
      fn();
    }
  };
}

/** Pick a single file path via native Tauri file open dialog. */
export async function pickOpenFile(options: {
  title?: string;
  filters?: FileDialogFilter[];
}): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await tauriOpenDialog({
    multiple: false,
    title: options.title,
    filters: options.filters,
  });
  return typeof selected === 'string' && selected.trim() ? selected.trim() : null;
}

/** Pick a single directory path via native Tauri directory dialog. */
export async function pickOpenDirectory(options?: { title?: string }): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await tauriOpenDialog({
    directory: true,
    multiple: false,
    title: options?.title,
  });
  return typeof selected === 'string' && selected.trim() ? selected.trim() : null;
}

/** Pick a destination file path via native Tauri file save dialog. */
export async function pickSaveFile(options: {
  title?: string;
  defaultPath?: string;
  filters?: FileDialogFilter[];
}): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await tauriSaveDialog({
    title: options.title,
    defaultPath: options.defaultPath,
    filters: options.filters,
  });
  return typeof selected === 'string' && selected.trim() ? selected.trim() : null;
}

/** Open an external HTTP(S) URL in the OS default browser, falling back to `window.open`. */
export async function openExternalUrl(url: string): Promise<void> {
  const clean = (url || '').trim();
  if (!clean) return;
  if (isTauriRuntime()) {
    try {
      await tauriOpenUrl(clean);
      return;
    } catch {
      // fall through
    }
  }
  if (typeof window !== 'undefined') {
    window.open(clean, '_blank', 'noopener,noreferrer');
  }
}
