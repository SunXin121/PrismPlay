import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Gauge,
  Heart,
  List,
  Loader2,
  Maximize2,
  Monitor,
} from 'lucide-react';
import { Drawer } from '@/components/Drawer';
import { EmbeddedPlayerOverlay } from '@/components/EmbeddedPlayerOverlay';
import { hasActiveEscapeOverlay } from '@/components/Modal';
import { useImmersivePlayer } from '@/hooks/useImmersivePlayer';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { buildSessionPlayRecord } from '@/lib/playRecordService';
import { getActiveEpisodes } from '@/lib/session';
import { useApp, useMpvState, useProxyStats } from '@/store/appStore';
import type { UnifiedPlaySession } from '@/types';

interface DuanjuPlayPageProps {
  sourceKey: string;
  itemId: string;
  initialTitle?: string;
  initialPoster?: string;
  initialEpisodeIndex?: number;
  initialSession?: UnifiedPlaySession;
}

const SPEEDS = [1, 1.25, 1.5, 2, 2.5, 3];

/** Phase 5 (T5.7): Vertical 9:16 short-drama immersive player with wheel/swipe/keyboard Up+Down auto-advance. */
export const DuanjuPlayPage: React.FC<DuanjuPlayPageProps> = ({
  sourceKey,
  itemId,
  initialTitle,
  initialPoster,
  initialEpisodeIndex = 0,
  initialSession,
}) => {
  const {
    settings,
    favoriteKeys,
    toggleFavorite,
    playRecords,
    refreshPlayRecords,
    putUnifiedSession,
    openUnifiedAndPlay,
    goBack,
    setHideNavigation,
    showToast,
  } = useApp();
  const mpvState = useMpvState();
  const proxyStats = useProxyStats();

  const [session, setSession] = useState<UnifiedPlaySession | null>(initialSession || null);
  const [loadingSession, setLoadingSession] = useState(!initialSession);
  const [activeLineId, setActiveLineId] = useState(initialSession?.activeLineId || 'default');
  const [episodeIndex, setEpisodeIndex] = useState(initialEpisodeIndex);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [streamUrl, setStreamUrl] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [portraitMode, setPortraitMode] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isWebFullscreen, setIsWebFullscreen] = useState(false);

  const wheelLockRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);
  const autoAdvancedEpRef = useRef<number>(-1);
  const startedRef = useRef(false);
  const sessionRef = useRef<UnifiedPlaySession | null>(session);
  sessionRef.current = session;
  const activeLineIdRef = useRef(activeLineId);
  activeLineIdRef.current = activeLineId;
  const episodeIndexRef = useRef(episodeIndex);
  episodeIndexRef.current = episodeIndex;
  const mpvStateRef = useRef(mpvState);
  mpvStateRef.current = mpvState;
  const playRecordsRef = useRef(playRecords);
  playRecordsRef.current = playRecords;

  const flushCurrentProgress = useCallback(() => {
    if (!isTauriRuntime()) return;
    const sess = sessionRef.current;
    const st = mpvStateRef.current;
    if (!sess || !st.running || st.sessionId !== sess.id || st.timePos < 1) return;
    const existing = playRecordsRef.current.find((r) => r.id === sess.id);
    const rec = buildSessionPlayRecord({
      session: { ...sess, isDuanju: true },
      episodeIndex: st.episodeIndex ?? episodeIndexRef.current,
      positionSec: st.timePos,
      durationSec: st.duration,
      lineId: activeLineIdRef.current,
      meta: { poster: sess.poster || initialPoster },
      existingRecord: existing,
    });
    void api
      .savePlayRecord(rec)
      .then(() => refreshPlayRecords())
      .catch(() => {});
  }, [initialPoster, refreshPlayRecords]);

  useImmersivePlayer({
    immersive: true,
    ownedSessionId: session?.id || `${sourceKey}+${itemId}`,
    activeMpvSessionId: mpvState.sessionId,
    setHideNavigation,
    onUnmountFlush: flushCurrentProgress,
  });

  useEffect(() => {
    if (initialSession) {
      putUnifiedSession(initialSession);
      setSession(initialSession);
      setActiveLineId(initialSession.activeLineId);
      setLoadingSession(false);
      return;
    }
    if (!isTauriRuntime()) return;
    let cancelled = false;
    setLoadingSession(true);
    api
      .duanjuGetSession(sourceKey, itemId)
      .then((s) => {
        if (cancelled) return;
        putUnifiedSession(s);
        setSession(s);
        setActiveLineId(s.activeLineId);
      })
      .catch((e) => {
        if (!cancelled) showToast(getErrorMessage(e, '加载短剧详情失败'), 'error');
      })
      .finally(() => {
        if (!cancelled) setLoadingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialSession, itemId, putUnifiedSession, showToast, sourceKey]);

  const episodes = useMemo(
    () => (session ? getActiveEpisodes(session, activeLineId) : []),
    [session, activeLineId]
  );

  const currentEp = episodes[episodeIndex];
  const title = session?.title || initialTitle || '短剧播放';
  const poster = session?.poster || initialPoster || '';
  const favKey = `${sourceKey}+${itemId}`;
  const isFav = favoriteKeys.has(favKey);

  const playEpisode = useCallback(
    async (idx: number) => {
      if (!session || !isTauriRuntime()) return;
      const eps = getActiveEpisodes(session, activeLineId);
      const ep = eps[idx];
      const epUrl = ep?.url?.trim() || '';
      if (!ep || !epUrl) return;
      flushCurrentProgress();
      setEpisodeIndex(idx);
      setLaunching(true);
      setLaunchError(null);
      autoAdvancedEpRef.current = -1;
      try {
        const res = await api.mpvPlayMedia({
          url: epUrl,
          title: `${session.title} · ${ep.displayTitle || ep.name || `第 ${idx + 1} 集`}`,
          sessionId: session.id,
          episodeIndex: idx,
          startSec: 0,
          proxyMode: ep.proxyMode || session.proxyMode || 'auto',
          sourceKey: session.sourceKey,
          isLive: false,
        });
        setStreamUrl(res.streamUrl);
        if (res.fallbackNotice) {
          showToast(res.fallbackNotice, 'info');
        }

        // Prefetch next episode manifest in background
        const nextEp = eps[idx + 1];
        if (nextEp?.url) {
          void api.playerPrefetchStream(nextEp.url, nextEp.headers ?? null).catch(() => {});
        }

        // Persist as isDuanju = true play record preserving existing episode progress map
        const existing = playRecordsRef.current.find((r) => r.id === session.id);
        void api
          .savePlayRecord(
            buildSessionPlayRecord({
              session: { ...session, isDuanju: true },
              episodeIndex: idx,
              positionSec: 0,
              durationSec: 0,
              lineId: activeLineId,
              quality: res.activeQuality || '直链',
              meta: { poster: session.poster || poster },
              existingRecord: existing,
            })
          )
          .then(() => refreshPlayRecords())
          .catch(() => {});
      } catch (e) {
        const msg = getErrorMessage(e, '短剧起播失败');
        setLaunchError(msg);
        showToast(msg, 'error');
      } finally {
        setLaunching(false);
      }
    },
    [activeLineId, flushCurrentProgress, poster, refreshPlayRecords, session, showToast]
  );

  useEffect(() => {
    if (session && episodes.length > 0 && !startedRef.current) {
      startedRef.current = true;
      const safe = Math.max(0, Math.min(initialEpisodeIndex, episodes.length - 1));
      void playEpisode(safe);
    }
  }, [episodes.length, initialEpisodeIndex, playEpisode, session]);

  // Auto-advance when current episode reaches EOF (honors settings.mpv.autoNextEpisode)
  useEffect(() => {
    if (
      settings.mpv.autoNextEpisode &&
      session &&
      mpvState.sessionId === session.id &&
      mpvState.eofReached &&
      autoAdvancedEpRef.current !== episodeIndex &&
      episodeIndex + 1 < episodes.length
    ) {
      autoAdvancedEpRef.current = episodeIndex;
      void playEpisode(episodeIndex + 1);
    }
  }, [
    episodeIndex,
    episodes.length,
    mpvState.eofReached,
    mpvState.sessionId,
    playEpisode,
    session,
    settings.mpv.autoNextEpisode,
  ]);

  // Keyboard PageUp / PageDown (plus ArrowUp / ArrowDown fallback while session loads) & Escape back navigation
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (drawerOpen || e.defaultPrevented || hasActiveEscapeOverlay()) return;
      if (e.key === 'PageDown' || (loadingSession && e.key === 'ArrowDown')) {
        if (episodeIndex + 1 < episodes.length) {
          e.preventDefault();
          void playEpisode(episodeIndex + 1);
        }
      } else if (e.key === 'PageUp' || (loadingSession && e.key === 'ArrowUp')) {
        if (episodeIndex > 0) {
          e.preventDefault();
          void playEpisode(episodeIndex - 1);
        }
      } else if (e.key === 'Escape' && !isFullscreen && !isWebFullscreen) {
        goBack();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    drawerOpen,
    episodeIndex,
    episodes.length,
    goBack,
    isFullscreen,
    isWebFullscreen,
    loadingSession,
    playEpisode,
  ]);

  const handleWheel = (e: React.WheelEvent) => {
    if (drawerOpen || Math.abs(e.deltaY) < 40) return;
    const now = Date.now();
    if (now - wheelLockRef.current < 650) return;
    if (e.deltaY > 0 && episodeIndex + 1 < episodes.length) {
      wheelLockRef.current = now;
      void playEpisode(episodeIndex + 1);
    } else if (e.deltaY < 0 && episodeIndex > 0) {
      wheelLockRef.current = now;
      void playEpisode(episodeIndex - 1);
    }
  };

  const cycleSpeed = async () => {
    const cur = mpvState.speed || 1;
    const idx = SPEEDS.findIndex((s) => Math.abs(s - cur) < 0.05);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    await api.mpvSetSpeed(next).catch(() => {});
    showToast(`倍速：${next}x`, 'info');
  };

  const isImmersive = isFullscreen || isWebFullscreen;
  const isCurrentMpv = Boolean(session && mpvState.running && mpvState.sessionId === session.id);
  const visibleMpvError =
    launchError ||
    (mpvState.lastError && session && (!mpvState.sessionId || mpvState.sessionId === session.id)
      ? mpvState.lastError
      : null);

  return (
    <div
      onWheel={handleWheel}
      onTouchStart={(e) => {
        touchStartYRef.current = e.touches[0]?.clientY ?? null;
      }}
      onTouchEnd={(e) => {
        const start = touchStartYRef.current;
        touchStartYRef.current = null;
        if (start == null) return;
        const dy = (e.changedTouches[0]?.clientY ?? start) - start;
        if (dy < -60 && episodeIndex + 1 < episodes.length) {
          void playEpisode(episodeIndex + 1);
        } else if (dy > 60 && episodeIndex > 0) {
          void playEpisode(episodeIndex - 1);
        }
      }}
      className="fixed inset-0 z-40 bg-transparent text-white flex items-center justify-center overflow-hidden select-none"
    >
      {/* Top Floating Header */}
      {!isImmersive && (
        <div className="absolute top-4 left-4 right-4 z-20 flex items-center justify-between pointer-events-none">
        <button
          type="button"
          onClick={goBack}
          className="pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/55 hover:bg-black/75 border border-white/15 backdrop-blur-md text-xs font-medium"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>返回</span>
        </button>

        <div className="pointer-events-auto flex items-center gap-2">
          {session && (
            <button
              type="button"
              onClick={() =>
                openUnifiedAndPlay(session, {
                  title,
                  poster,
                  initialEpisodeIndex: episodeIndex,
                  autoStart: true,
                })
              }
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-black/55 hover:bg-black/75 border border-white/15 backdrop-blur-md text-xs"
              title="切换到标准横屏播放页（支持弹幕/换源/下载）"
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>标准页</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setPortraitMode((v) => !v)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-black/55 hover:bg-black/75 border border-white/15 backdrop-blur-md text-xs"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>{portraitMode ? '9:16 竖屏' : '铺满宽屏'}</span>
          </button>
        </div>
        </div>
      )}

      {/* Player Stage */}
      {loadingSession ? (
        <div className="flex items-center gap-2 text-sm text-gray-300">
          <Loader2 className="w-5 h-5 animate-spin text-brand-400" />
          <span>正在加载短剧剧集...</span>
        </div>
      ) : (
        <div
          className={
            isImmersive
              ? ''
              : portraitMode
                ? 'relative h-[calc(100vh-2rem)] max-h-[980px] aspect-[9/16] max-w-full'
                : 'relative w-full h-full'
          }
        >
          <EmbeddedPlayerOverlay
            title={title}
            episodeLabel={
              currentEp
                ? `${currentEp.displayTitle || currentEp.name} (${episodeIndex + 1}/${episodes.length})`
                : undefined
            }
            posterUrl={poster}
            mpvState={mpvState}
            proxyStats={proxyStats}
            isCurrentMpv={isCurrentMpv}
            launching={launching}
            errorMessage={visibleMpvError}
            qualities={[]}
            activeQuality="直链"
            audioTracks={[]}
            subtitleTracks={[]}
            shareSubtitles={[]}
            loadingSubFid={null}
            danmakuInfo={null}
            danmakuStatus="idle"
            hasPrev={episodeIndex > 0}
            hasNext={episodeIndex + 1 < episodes.length}
            shortcutsDisabled={drawerOpen}
            layoutSignal={`duanju-${portraitMode}-${isFullscreen}-${isWebFullscreen}-${drawerOpen}`}
            isFullscreen={isFullscreen}
            onFullscreenChange={setIsFullscreen}
            isWebFullscreen={isWebFullscreen}
            onToggleWebFullscreen={() => setIsWebFullscreen((v) => !v)}
            onStartPlay={() => void playEpisode(episodeIndex)}
            onSelectQuality={() => {}}
            onPrevEpisode={() => {
              if (episodeIndex > 0) void playEpisode(episodeIndex - 1);
            }}
            onNextEpisode={() => {
              if (episodeIndex + 1 < episodes.length) void playEpisode(episodeIndex + 1);
            }}
            onToggleDanmaku={() => {}}
            onLoadShareSubtitle={() => {}}
            streamUrl={streamUrl}
            verticalArrowMode="episode"
          />
        </div>
      )}

      {/* Right-Side TikTok-Style Quick Action Rail */}
      {!isImmersive && (
        <>
          <div className="absolute right-4 sm:right-8 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center gap-3">
        <button
          type="button"
          disabled={episodeIndex <= 0}
          onClick={() => void playEpisode(episodeIndex - 1)}
          className="w-11 h-11 rounded-full bg-white/12 hover:bg-white/25 backdrop-blur-md border border-white/15 flex items-center justify-center disabled:opacity-30"
          title="上一集 (↑ / 上滚)"
        >
          <ChevronUp className="w-5 h-5" />
        </button>

        <button
          type="button"
          disabled={episodeIndex + 1 >= episodes.length}
          onClick={() => void playEpisode(episodeIndex + 1)}
          className="w-11 h-11 rounded-full bg-white/12 hover:bg-white/25 backdrop-blur-md border border-white/15 flex items-center justify-center disabled:opacity-30"
          title="下一集 (↓ / 下滚)"
        >
          <ChevronDown className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() =>
            void toggleFavorite({
              key: favKey,
              itemType: 'cms',
              title,
              poster,
              year: session?.year || '',
              voteAverage: 0,
              totalEpisodes: episodes.length || 1,
              source: 'cms',
              sourceName: session?.sourceName || '短剧',
              origin: 'vod',
              searchTitle: title,
            })
          }
          className="flex flex-col items-center gap-0.5"
        >
          <span
            className={`w-11 h-11 rounded-full backdrop-blur-md border flex items-center justify-center ${
              isFav
                ? 'bg-rose-500 border-rose-400 text-white'
                : 'bg-white/12 hover:bg-white/25 border-white/15'
            }`}
          >
            <Heart className={`w-5 h-5 ${isFav ? 'fill-white' : ''}`} />
          </span>
          <span className="text-[10px] text-white/80">{isFav ? '已收藏' : '收藏'}</span>
        </button>

        <button
          type="button"
          onClick={() => void cycleSpeed()}
          className="flex flex-col items-center gap-0.5"
        >
          <span className="w-11 h-11 rounded-full bg-white/12 hover:bg-white/25 backdrop-blur-md border border-white/15 flex items-center justify-center">
            <Gauge className="w-5 h-5" />
          </span>
          <span className="text-[10px] text-white/80 font-mono">{mpvState.speed || 1}x</span>
        </button>

        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          className="flex flex-col items-center gap-0.5"
        >
          <span className="w-11 h-11 rounded-full bg-brand-500/80 hover:bg-brand-500 backdrop-blur-md border border-brand-400/50 flex items-center justify-center">
            <List className="w-5 h-5" />
          </span>
          <span className="text-[10px] text-white/80 font-mono">
            {episodeIndex + 1}/{episodes.length}
          </span>
        </button>
      </div>

      {/* Bottom-left hint */}
      <div className="hidden sm:block absolute bottom-4 left-4 z-20 text-[11px] text-white/55 pointer-events-none">
        滚轮 / ↑↓ 键切换上下集 · 播完自动连播
      </div>
        </>
      )}

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={`${title} · 选集`}
        subtitle={`共 ${episodes.length} 集`}
        placement="right"
        widthClass="w-80 sm:w-96"
      >
        <div className="space-y-3">
          {session && session.lines.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {session.lines.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  onClick={() => setActiveLineId(l.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium ${
                    l.id === activeLineId
                      ? 'bg-brand-600 text-white'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                  }`}
                >
                  {l.name}
                </button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-4 gap-2">
            {episodes.map((ep, idx) => (
              <button
                key={ep.id}
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  void playEpisode(idx);
                }}
                className={`px-2 py-2 rounded-xl text-xs font-medium truncate border transition-colors ${
                  idx === episodeIndex
                    ? 'bg-brand-600 text-white border-brand-600'
                    : 'bg-gray-50 dark:bg-gray-800 border-gray-200 dark:border-gray-700 hover:border-brand-500/50'
                }`}
                title={ep.displayTitle || ep.name}
              >
                {ep.displayTitle || ep.name || `${idx + 1}`}
              </button>
            ))}
          </div>
        </div>
      </Drawer>
    </div>
  );
};
