import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { VideoCutoutRect } from '@/types';

type SetVideoCutoutFn = (rect: VideoCutoutRect | null) => void;

const VideoCutoutStateContext = createContext<VideoCutoutRect | null>(null);
const VideoCutoutDispatchContext = createContext<SetVideoCutoutFn>(() => {});

function isSameCutout(a: VideoCutoutRect | null, b: VideoCutoutRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.visible === b.visible &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.viewportWidth === b.viewportWidth &&
    a.viewportHeight === b.viewportHeight &&
    a.radius === b.radius
  );
}

/**
 * Isolated embedded libmpv viewport cutout provider.
 * ResizeObserver / scroll updates from `EmbeddedPlayerOverlay` re-render ONLY `PageLayout`
 * and `Sidebar` (the sole readers of `useVideoCutout()`), not the rest of the app tree.
 */
export const PlayerViewportProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [videoCutout, setVideoCutoutState] = useState<VideoCutoutRect | null>(null);

  const setVideoCutout = useCallback<SetVideoCutoutFn>((next) => {
    setVideoCutoutState((prev) => (isSameCutout(prev, next) ? prev : next));
  }, []);

  // Single canonical CSS root/body transparency contract while embedded libmpv cutout is visible
  useEffect(() => {
    const active = Boolean(videoCutout?.visible);
    document.documentElement.classList.toggle('prism-embedded-active', active);
    document.body.classList.toggle('mpv-cutout-active', active);
    return () => {
      document.documentElement.classList.remove('prism-embedded-active');
      document.body.classList.remove('mpv-cutout-active');
    };
  }, [videoCutout?.visible]);

  return (
    <VideoCutoutDispatchContext.Provider value={setVideoCutout}>
      <VideoCutoutStateContext.Provider value={videoCutout}>
        {children}
      </VideoCutoutStateContext.Provider>
    </VideoCutoutDispatchContext.Provider>
  );
};

export function useVideoCutout(): VideoCutoutRect | null {
  return useContext(VideoCutoutStateContext);
}

export function useSetVideoCutout(): SetVideoCutoutFn {
  return useContext(VideoCutoutDispatchContext);
}
