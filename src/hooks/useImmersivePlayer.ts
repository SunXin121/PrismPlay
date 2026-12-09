import { useEffect, useRef } from 'react';
import { api, isTauriRuntime } from '@/lib/api';

interface UseImmersivePlayerOptions {
  /** Whether the page should hide global navigation chrome (`true` always for DuanjuPlayPage, `isFullscreen || isWebFullscreen` for LivePage/WebLivePage/PlayPage). */
  immersive: boolean;
  /** Session ID currently owned by this player page. */
  ownedSessionId: string;
  /** Current session ID reported by `mpvState.sessionId` (used to avoid stopping a newly launched session on route transition). */
  activeMpvSessionId?: string | null;
  setHideNavigation: (hide: boolean) => void;
  /** Optional unmount callback to flush final playback progress before stopping mpv. */
  onUnmountFlush?: () => void;
}

/**
 * Canonical lifecycle hook for embedded player pages (`PlayPage`, `DuanjuPlayPage`, `LivePage`, `WebLivePage`).
 * Manages `html.prism-immersive` + `setHideNavigation`, flushes progress on unmount,
 * and stops embedded libmpv ONLY if mpv still belongs to this page's `ownedSessionId`.
 */
export function useImmersivePlayer({
  immersive,
  ownedSessionId,
  activeMpvSessionId,
  setHideNavigation,
  onUnmountFlush,
}: UseImmersivePlayerOptions): void {
  const ownedSessionIdRef = useRef(ownedSessionId);
  ownedSessionIdRef.current = ownedSessionId;

  const activeMpvSessionIdRef = useRef(activeMpvSessionId);
  activeMpvSessionIdRef.current = activeMpvSessionId;

  const flushRef = useRef(onUnmountFlush);
  flushRef.current = onUnmountFlush;

  useEffect(() => {
    setHideNavigation(immersive);
    document.documentElement.classList.toggle('prism-immersive', immersive);
    return () => {
      setHideNavigation(false);
      document.documentElement.classList.remove('prism-immersive');
    };
  }, [immersive, setHideNavigation]);

  useEffect(() => {
    return () => {
      flushRef.current?.();
      if (!isTauriRuntime()) return;
      const owned = ownedSessionIdRef.current;
      const currentMpv = activeMpvSessionIdRef.current;
      if (!currentMpv || !owned || currentMpv === owned) {
        void api.mpvStop().catch(() => {});
      }
    };
  }, []);
}
