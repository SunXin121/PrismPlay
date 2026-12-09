import React, { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { api, isTauriRuntime, setProxyAuthToken } from '@/lib/api';
import { DEFAULT_MPV_STATE, DEFAULT_PROXY_STATS } from '@/lib/settingsDefaults';
import { subscribeTauriEvent } from '@/lib/tauri';
import type { MpvState, MpvTrack, MpvVideoParams, ProxyStats } from '@/types';

export interface MpvTickPayload {
  timePos: number;
  duration: number;
  cacheDuration: number;
  fps?: number | null;
  videoBitrate?: number | null;
}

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

function isSameTracks(a: MpvTrack[], b: MpvTrack[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.trackType !== y.trackType ||
      x.selected !== y.selected ||
      x.title !== y.title ||
      x.lang !== y.lang ||
      x.codec !== y.codec ||
      x.external !== y.external ||
      x.externalFilename !== y.externalFilename
    ) {
      return false;
    }
  }
  return true;
}

function isSameDiscreteVideoParams(a: MpvVideoParams, b: MpvVideoParams): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.pixelformat === b.pixelformat &&
    a.hwPixelformat === b.hwPixelformat &&
    a.colormatrix === b.colormatrix &&
    a.primaries === b.primaries &&
    a.gamma === b.gamma &&
    a.dolbyVisionProfile === b.dolbyVisionProfile &&
    a.videoCodec === b.videoCodec &&
    a.hwdecCurrent === b.hwdecCurrent &&
    a.currentVo === b.currentVo
  );
}

function hasDiscreteMpvChange(a: MpvState, b: MpvState): boolean {
  return (
    a.running !== b.running ||
    a.connected !== b.connected ||
    a.embeddedActive !== b.embeddedActive ||
    a.paused !== b.paused ||
    a.eofReached !== b.eofReached ||
    Math.abs(a.volume - b.volume) > 0.01 ||
    a.muted !== b.muted ||
    Math.abs(a.speed - b.speed) > 0.001 ||
    a.danmakuVisible !== b.danmakuVisible ||
    a.activeShaderPreset !== b.activeShaderPreset ||
    Math.abs(a.activeShaderScale - b.activeShaderScale) > 0.001 ||
    Math.abs(a.subDelay - b.subDelay) > 0.001 ||
    Math.abs(a.subScale - b.subScale) > 0.001 ||
    Math.abs(a.subPos - b.subPos) > 0.001 ||
    a.sessionId !== b.sessionId ||
    a.episodeIndex !== b.episodeIndex ||
    a.mediaTitle !== b.mediaTitle ||
    a.lastError !== b.lastError ||
    (a.duration <= 0) !== (b.duration <= 0) ||
    !isSameDiscreteVideoParams(a.videoParams, b.videoParams) ||
    !isSameTracks(a.tracks, b.tracks)
  );
}

let liveMpvState: MpvState = DEFAULT_MPV_STATE;
let discreteMpvState: MpvState = DEFAULT_MPV_STATE;
let liveProxyStats: ProxyStats = DEFAULT_PROXY_STATS;

const allMpvListeners = new Set<() => void>();
const discreteMpvListeners = new Set<() => void>();
const directMpvSubscribers = new Set<(state: MpvState) => void>();
const proxyListeners = new Set<() => void>();

function emitSet(listeners: Set<() => void>): void {
  for (const fn of listeners) fn();
}

function applyFullMpvState(next: MpvState): void {
  const prev = liveMpvState;
  const discreteChanged = hasDiscreteMpvChange(discreteMpvState, next);
  const tickChanged =
    discreteChanged ||
    Math.abs(prev.timePos - next.timePos) > 0.0005 ||
    Math.abs(prev.duration - next.duration) > 0.01 ||
    Math.abs(prev.cacheDuration - next.cacheDuration) > 0.01 ||
    prev.videoParams.fps !== next.videoParams.fps ||
    prev.videoParams.videoBitrate !== next.videoParams.videoBitrate;

  liveMpvState = next;
  if (discreteChanged) {
    discreteMpvState = next;
  }
  for (const cb of directMpvSubscribers) cb(liveMpvState);
  if (discreteChanged) {
    emitSet(discreteMpvListeners);
  }
  if (tickChanged) {
    emitSet(allMpvListeners);
  }
}

function applyMpvTick(tick: MpvTickPayload): void {
  const prev = liveMpvState;
  const durationBecameKnown = (prev.duration <= 0) !== (tick.duration <= 0);
  const changed =
    durationBecameKnown ||
    Math.abs(prev.timePos - tick.timePos) > 0.0005 ||
    Math.abs(prev.duration - tick.duration) > 0.01 ||
    Math.abs(prev.cacheDuration - tick.cacheDuration) > 0.01 ||
    (tick.fps !== undefined && prev.videoParams.fps !== tick.fps) ||
    (tick.videoBitrate !== undefined && prev.videoParams.videoBitrate !== tick.videoBitrate);

  if (!changed) return;

  const nextVideoParams =
    (tick.fps !== undefined && prev.videoParams.fps !== tick.fps) ||
    (tick.videoBitrate !== undefined && prev.videoParams.videoBitrate !== tick.videoBitrate)
      ? {
          ...prev.videoParams,
          ...(tick.fps !== undefined ? { fps: tick.fps } : {}),
          ...(tick.videoBitrate !== undefined ? { videoBitrate: tick.videoBitrate } : {}),
        }
      : prev.videoParams;

  const next: MpvState = {
    ...prev,
    timePos: tick.timePos,
    duration: tick.duration,
    cacheDuration: tick.cacheDuration,
    videoParams: nextVideoParams,
  };

  liveMpvState = next;
  if (durationBecameKnown) {
    discreteMpvState = next;
  }
  for (const cb of directMpvSubscribers) cb(liveMpvState);
  if (durationBecameKnown) {
    emitSet(discreteMpvListeners);
  }
  emitSet(allMpvListeners);
}

function applyProxyStats(next: ProxyStats): void {
  if (isSameProxyStats(liveProxyStats, next)) return;
  liveProxyStats = next;
  emitSet(proxyListeners);
}

function subscribeAllMpv(listener: () => void): () => void {
  allMpvListeners.add(listener);
  return () => {
    allMpvListeners.delete(listener);
  };
}

function subscribeDiscreteMpv(listener: () => void): () => void {
  discreteMpvListeners.add(listener);
  return () => {
    discreteMpvListeners.delete(listener);
  };
}

function subscribeProxy(listener: () => void): () => void {
  proxyListeners.add(listener);
  return () => {
    proxyListeners.delete(listener);
  };
}

export function getMpvStateSnapshot(): MpvState {
  return liveMpvState;
}

export function getDiscreteMpvStateSnapshot(): MpvState {
  return discreteMpvState;
}

export function getProxyStatsSnapshot(): ProxyStats {
  return liveProxyStats;
}

/** Subscribe to raw high-frequency `MpvState` ticks inside `useEffect` without triggering React renders. */
export function subscribeMpvTelemetry(cb: (state: MpvState) => void): () => void {
  directMpvSubscribers.add(cb);
  return () => {
    directMpvSubscribers.delete(cb);
  };
}

interface PlayerTelemetryProviderProps {
  mpvStateRef: React.MutableRefObject<MpvState>;
  onProxyPortChange: (port: number) => void;
  children: React.ReactNode;
}

/**
 * Bridges backend `mpv:state`, lightweight `mpv:tick` (2.5 Hz), and `proxy:stats` (1 Hz)
 * into a fine-grained external store so page-level components (`PlayPage`, `LivePage`,
 * `DanmakuPanel`, `WebLivePage`, `DuanjuPlayPage`) suffer zero re-renders during steady playback.
 */
export const PlayerTelemetryProvider: React.FC<PlayerTelemetryProviderProps> = ({
  mpvStateRef,
  onProxyPortChange,
  children,
}) => {
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;

    Promise.all([api.mpvGetState(), api.getProxyStats()])
      .then(([st, ps]) => {
        if (!active) return;
        mpvStateRef.current = st;
        applyFullMpvState(st);
        setProxyAuthToken(ps.authToken);
        if (ps.port > 0) onProxyPortChange(ps.port);
        applyProxyStats(ps);
      })
      .catch(() => {});

    const unsubMpv = subscribeTauriEvent<MpvState>('mpv:state', (payload) => {
      mpvStateRef.current = payload;
      applyFullMpvState(payload);
    });
    const unsubTick = subscribeTauriEvent<MpvTickPayload>('mpv:tick', (tick) => {
      applyMpvTick(tick);
      mpvStateRef.current = liveMpvState;
    });
    const unsubProxy = subscribeTauriEvent<ProxyStats>('proxy:stats', (payload) => {
      setProxyAuthToken(payload.authToken);
      if (payload.port > 0) onProxyPortChange(payload.port);
      applyProxyStats(payload);
    });

    return () => {
      active = false;
      unsubMpv();
      unsubTick();
      unsubProxy();
    };
  }, [mpvStateRef, onProxyPortChange]);

  return <>{children}</>;
};

/** Full playback telemetry including 400ms `timePos` ticks (use ONLY in leaf player overlay/progress UI). */
export function useMpvState(): MpvState {
  return useSyncExternalStore(subscribeAllMpv, getMpvStateSnapshot, getMpvStateSnapshot);
}

/** Discrete playback state (`paused`, `tracks`, `sessionId`, `lastError`, etc.) — zero re-renders on `timePos` ticks. */
export function useMpvDiscreteState(): MpvState {
  return useSyncExternalStore(
    subscribeDiscreteMpv,
    getDiscreteMpvStateSnapshot,
    getDiscreteMpvStateSnapshot
  );
}

/** Fine-grained selector over `MpvState` — re-renders ONLY when `Object.is(prev, next)` changes. */
export function useMpvSelector<T>(selector: (state: MpvState) => T): T {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const getSelected = useCallback(() => selectorRef.current(liveMpvState), []);
  return useSyncExternalStore(subscribeAllMpv, getSelected, getSelected);
}

export function useProxyStats(): ProxyStats {
  return useSyncExternalStore(subscribeProxy, getProxyStatsSnapshot, getProxyStatsSnapshot);
}
