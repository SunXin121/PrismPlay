import React, { createContext, useContext, useEffect, useState } from 'react';
import { api, isTauriRuntime, setProxyAuthToken } from '@/lib/api';
import { DEFAULT_MPV_STATE, DEFAULT_PROXY_STATS } from '@/lib/settingsDefaults';
import { subscribeTauriEvent } from '@/lib/tauri';
import type { MpvState, ProxyStats } from '@/types';

const MpvStateContext = createContext<MpvState>(DEFAULT_MPV_STATE);
const ProxyStatsContext = createContext<ProxyStats>(DEFAULT_PROXY_STATS);

function isSameProxyStats(a: ProxyStats, b: ProxyStats): boolean {
  return (
    a.port === b.port &&
    a.authToken === b.authToken &&
    a.speedBytesPerSec === b.speedBytesPerSec &&
    a.totalBytesDownloaded === b.totalBytesDownloaded &&
    a.activeStreams === b.activeStreams &&
    a.activeChunkRequests === b.activeChunkRequests &&
    a.cacheHits === b.cacheHits &&
    a.cacheMisses === b.cacheMisses &&
    a.cacheBytes === b.cacheBytes &&
    a.urlRefreshes === b.urlRefreshes
  );
}

interface PlayerTelemetryProviderProps {
  mpvStateRef: React.MutableRefObject<MpvState>;
  onProxyPortChange: (port: number) => void;
  children: React.ReactNode;
}

/**
 * Isolates high-frequency `mpv:state` (multi-Hz) and `proxy:stats` (1 Hz) streams
 * in a leaf provider so `AppProvider` and the 50+ non-player pages/components
 * never re-render during playback or proxy transfers.
 */
export const PlayerTelemetryProvider: React.FC<PlayerTelemetryProviderProps> = ({
  mpvStateRef,
  onProxyPortChange,
  children,
}) => {
  const [mpvState, setMpvState] = useState<MpvState>(DEFAULT_MPV_STATE);
  const [proxyStats, setProxyStats] = useState<ProxyStats>(DEFAULT_PROXY_STATS);
  mpvStateRef.current = mpvState;

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;

    Promise.all([api.mpvGetState(), api.getProxyStats()])
      .then(([st, ps]) => {
        if (!active) return;
        mpvStateRef.current = st;
        setMpvState(st);
        setProxyAuthToken(ps.authToken);
        setProxyStats(ps);
        if (ps.port > 0) onProxyPortChange(ps.port);
      })
      .catch(() => {});

    const unsubMpv = subscribeTauriEvent<MpvState>('mpv:state', (payload) => {
      mpvStateRef.current = payload;
      setMpvState(payload);
    });
    const unsubProxy = subscribeTauriEvent<ProxyStats>('proxy:stats', (payload) => {
      setProxyAuthToken(payload.authToken);
      if (payload.port > 0) onProxyPortChange(payload.port);
      setProxyStats((prev) => (isSameProxyStats(prev, payload) ? prev : payload));
    });

    return () => {
      active = false;
      unsubMpv();
      unsubProxy();
    };
  }, [mpvStateRef, onProxyPortChange]);

  return (
    <ProxyStatsContext.Provider value={proxyStats}>
      <MpvStateContext.Provider value={mpvState}>{children}</MpvStateContext.Provider>
    </ProxyStatsContext.Provider>
  );
};

export function useMpvState(): MpvState {
  return useContext(MpvStateContext);
}

export function useProxyStats(): ProxyStats {
  return useContext(ProxyStatsContext);
}
