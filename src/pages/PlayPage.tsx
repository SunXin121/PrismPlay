import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  Film,
  Heart,
  Image as ImageIcon,
  Keyboard,
  ListOrdered,
  Loader2,
  RotateCcw,
  Sparkles,
  Tv,
  Wand2,
  X,
} from 'lucide-react';
import { CorrectDialog } from '@/components/CorrectDialog';
import { DoubanComments } from '@/components/DoubanComments';
import { DownloadEpisodeSelector } from '@/components/DownloadEpisodeSelector';
import { EmbeddedPlayerOverlay } from '@/components/EmbeddedPlayerOverlay';
import {
  EpisodeSelectorPanel,
  type RightPanelTab,
} from '@/components/EpisodeSelectorPanel';
import { EpisodeTitleCorrectDialog } from '@/components/EpisodeTitleCorrectDialog';
import { ImageViewer, type ViewerImage } from '@/components/ImageViewer';
import { Modal } from '@/components/Modal';
import { SmartRecommendations } from '@/components/SmartRecommendations';
import { TrailerPickerDialog } from '@/components/TrailerPickerDialog';
import {
  api,
  buildLocalStreamUrl,
  buildSmartPosterUrl,
  buildTmdbImageUrl,
  getErrorMessage,
  isTauriRuntime,
} from '@/lib/api';
import { autoMatchAndLoadDanmaku } from '@/lib/danmakuService';
import { resolveEpisodePlayTarget } from '@/lib/episodeResolver';
import { buildCorrectionKeys, parseEpisodeProgressMap } from '@/lib/episodeUtils';
import {
  extractYear,
  formatBytes,
  formatSpeed,
  stripDanmakuSource,
} from '@/lib/format';
import {
  buildSessionPlayRecord,
  buildSimplifiedTitleLookup,
  findEpisodeIndexInList,
  resolveSyncedResumeState,
} from '@/lib/playRecordService';
import {
  getActiveEpisodes,
  getActiveLine,
  getSourceBadgeLabel,
  isQuarkSession,
  unifiedSubtitlesToQuarkSubtitles,
} from '@/lib/session';
import { subscribeTauriEvent } from '@/lib/tauri';
import {
  getMpvStateSnapshot,
  subscribeMpvTelemetry,
  useApp,
  useMpvDiscreteState,
  useProxyStats,
} from '@/store/appStore';
import type {
  DanmakuHeatmapData,
  DanmakuLoadedInfo,
  DoubanDetail,
  EpisodeFilterConfig,
  EpisodeProgressEntry,
  EpisodeTitleCorrection,
  MediaSubtitleItem,
  MetadataCorrection,
  PlayContextMeta,
  QuarkPlayUrlItem,
  SkipConfig,
  TmdbDetail,
  TmdbVideoItem,
  UnifiedPlaySession,
} from '@/types';

interface PlayPageProps {
  sessionId: string;
  initialMeta?: PlayContextMeta;
  initialSession?: UnifiedPlaySession;
}

function buildShortcutItems(params: {
  seekStepSeconds: number;
  quickForwardSeconds: number;
  longPressSpeed: number;
}): Array<{ keys: string; desc: string }> {
  const seek = Math.max(1, Number(params.seekStepSeconds) || 5);
  const quick = Math.max(seek, Number(params.quickForwardSeconds) || 30);
  const boost = Math.max(1.25, Number(params.longPressSpeed) || 3);
  return [
    { keys: 'Space / K', desc: '播放 / 暂停' },
    { keys: '← / →', desc: `快退 / 快进 ${seek} 秒` },
    { keys: 'Shift + ← / →', desc: `快退 / 快进 ${quick} 秒` },
    { keys: '长按画面', desc: `临时 ${boost}x 倍速快进` },
    { keys: '↑ / ↓', desc: '音量 +5% / -5%' },
    { keys: 'M', desc: '静音切换' },
    { keys: 'D', desc: '显示 / 隐藏弹幕' },
    { keys: 'F / 双击画面', desc: '进入 / 退出系统全屏' },
    { keys: 'W', desc: '进入 / 退出网页全屏' },
    { keys: 'P / [', desc: '播放上一集' },
    { keys: 'N / ]', desc: '播放下一集' },
    { keys: 'Esc', desc: '退出全屏或关闭弹窗' },
  ];
}

const PlayProxyThroughputStrip: React.FC<{
  useLightText: boolean;
  onClearCache: () => void;
}> = React.memo(({ useLightText, onClearCache }) => {
  const proxyStats = useProxyStats();
  const total = proxyStats.cacheHits + proxyStats.cacheMisses;
  const cacheHitRate = total === 0 ? '0%' : `${Math.round((proxyStats.cacheHits / total) * 100)}%`;

  return (
    <div
      className={`flex items-center gap-2 text-[11px] font-mono whitespace-nowrap ${
        useLightText ? 'text-white/80' : 'text-gray-600 dark:text-gray-300'
      }`}
    >
      <span className="inline-flex items-center gap-1 text-green-500 dark:text-green-400 font-semibold">
        <Activity className="w-3.5 h-3.5" />
        {formatSpeed(proxyStats.speedBytesPerSec)}
      </span>
      <span className="opacity-35">|</span>
      <span>{proxyStats.activeChunkRequests} 并发</span>
      <span className="opacity-35 hidden sm:inline">|</span>
      <span className="hidden sm:inline">命中 {cacheHitRate}</span>
      <span className="opacity-35 hidden xl:inline">|</span>
      <span className="hidden xl:inline opacity-75">
        缓存 {formatBytes(proxyStats.cacheBytes)}
      </span>
      <button
        type="button"
        onClick={onClearCache}
        title="清空本地代理分片缓存"
        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] transition-colors ${
          useLightText
            ? 'bg-white/10 hover:bg-white/20 text-white/90'
            : 'bg-gray-200/70 hover:bg-gray-300/70 dark:bg-gray-700 dark:hover:bg-gray-600'
        }`}
      >
        <RotateCcw className="w-2.5 h-2.5" />
        <span>清缓存</span>
      </button>
    </div>
  );
});

const PlayProxyTechStats: React.FC = React.memo(() => {
  const proxyStats = useProxyStats();
  return (
    <>
      <div>代理: 127.0.0.1:{proxyStats.port || '—'}</div>
      <div>已传输: {formatBytes(proxyStats.totalBytesDownloaded)}</div>
      <div>403 续签: {proxyStats.urlRefreshes} 次</div>
    </>
  );
});

export const PlayPage: React.FC<PlayPageProps> = ({
  sessionId,
  initialMeta,
  initialSession,
}) => {
  const {
    settings,
    updateSettings,
    canGoBack,
    navigate,
    sidebarCollapsed,
    quickPlayOpen,
    getUnifiedSession,
    putUnifiedSession,
    getDanmakuCache,
    putDanmakuCache,
    favoriteKeys,
    toggleFavorite,
    playRecords,
    persistPlayRecord,
    setActivePlayMeta,
    setPlayBackdropUrl,
    setHideNavigation,
    setQuickPlayOpen,
    proxyPort,
    showToast,
  } = useApp();
  const mpvState = useMpvDiscreteState();

  const seedSession = useMemo<UnifiedPlaySession | null>(() => {
    if (initialSession && initialSession.id === sessionId) return initialSession;
    return getUnifiedSession(sessionId) ?? null;
  }, [initialSession, getUnifiedSession, sessionId]);

  const [session, setSession] = useState<UnifiedPlaySession | null>(seedSession);
  const [loadingSession, setLoadingSession] = useState(!seedSession);
  const [sessionError, setSessionError] = useState('');
  const [meta, setMeta] = useState<PlayContextMeta>(initialMeta || {});
  const [tmdbDetail, setTmdbDetail] = useState<TmdbDetail | null>(null);
  const [doubanDetail, setDoubanDetail] = useState<DoubanDetail | null>(null);
  const [correction, setCorrection] = useState<MetadataCorrection | null>(null);
  const [epCorrection, setEpCorrection] = useState<EpisodeTitleCorrection | null>(null);
  const [correctOpen, setCorrectOpen] = useState(false);
  const [epCorrectOpen, setEpCorrectOpen] = useState(false);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [trailerLoading, setTrailerLoading] = useState(false);
  const [trailerError, setTrailerError] = useState('');
  const [tmdbVideos, setTmdbVideos] = useState<TmdbVideoItem[]>([]);
  const [viewerImages, setViewerImages] = useState<ViewerImage[]>([]);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [stillsLoading, setStillsLoading] = useState(false);
  const [activeLineId, setActiveLineId] = useState<string>(
    initialMeta?.initialLineId || seedSession?.activeLineId || 'default'
  );

  const [episodeIndex, setEpisodeIndex] = useState<number>(
    initialMeta?.initialEpisodeIndex ??
      (mpvState.sessionId === sessionId && mpvState.episodeIndex != null
        ? mpvState.episodeIndex
        : 0)
  );
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [streamUrl, setStreamUrl] = useState<string>('');
  const [qualities, setQualities] = useState<QuarkPlayUrlItem[]>([]);
  const [activeQuality, setActiveQuality] = useState<string>(
    !seedSession || isQuarkSession(seedSession)
      ? settings.quark.playMode === 'direct_first'
        ? '原画'
        : ''
      : seedSession.origin === 'live'
        ? '直播'
        : '直链'
  );
  const [rightTab, setRightTab] = useState<RightPanelTab>('episodes');
  const [isEpisodeSelectorCollapsed, setIsEpisodeSelectorCollapsed] = useState(false);
  const [isWebFullscreen, setIsWebFullscreen] = useState(false);
  const [isSystemFullscreen, setIsSystemFullscreen] = useState(false);
  const [showShortcutDialog, setShowShortcutDialog] = useState(false);
  const [danmakuStatus, setDanmakuStatus] = useState<
    'idle' | 'matching' | 'loaded' | 'empty' | 'error'
  >('idle');
  const [danmakuNote, setDanmakuNote] = useState('');
  const [loadingSubId, setLoadingSubId] = useState<string | null>(null);
  const [scrapingTmdb, setScrapingTmdb] = useState(false);
  // ── Phase 3 states (T3.1~T3.8) ──
  const [skipConfig, setSkipConfig] = useState<SkipConfig | null>(null);
  const [epFilterConfig, setEpFilterConfig] = useState<EpisodeFilterConfig | null>(null);
  const [episodeProgress, setEpisodeProgress] = useState<Record<string, EpisodeProgressEntry>>(
    () => {
      if (initialMeta?.inheritedProgressJson) {
        return parseEpisodeProgressMap(initialMeta.inheritedProgressJson);
      }
      const existingRec = playRecords.find((r) => r.id === sessionId);
      return parseEpisodeProgressMap(existingRec?.episodeProgressJson);
    }
  );
  const [heatmapData, setHeatmapData] = useState<DanmakuHeatmapData | null>(null);
  // ── Phase 6 offline playback states (T6.3 ~ T6.4) ──
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [offlineMap, setOfflineMap] = useState<Record<number, string>>({});
  const offlineIndices = useMemo(
    () => new Set(Object.keys(offlineMap).map((k) => Number(k))),
    [offlineMap]
  );
  const introSkippedKeyRef = useRef<string>('');
  const outroSkippedKeyRef = useRef<string>('');
  const episodeProgressRef = useRef(episodeProgress);
  episodeProgressRef.current = episodeProgress;

  const autoStartedRef = useRef(false);
  const deferredSyncAppliedRef = useRef(
    Boolean(
      (initialMeta?.initialPositionSec ?? 0) >= 5 ||
        (initialMeta?.initialEpisodeIndex ?? 0) > 0 ||
        initialMeta?.syncedProgressLabel
    )
  );
  const lastDeferredSyncSigRef = useRef<string>('');
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const activeLineIdRef = useRef(activeLineId);
  activeLineIdRef.current = activeLineId;
  const episodeIndexRef = useRef(episodeIndex);
  episodeIndexRef.current = episodeIndex;
  const activeQualityRef = useRef(activeQuality);
  activeQualityRef.current = activeQuality;
  const danmakuMatchSeqRef = useRef(0);
  const [danmakuVersion, setDanmakuVersion] = useState(0);
  const lastMpvErrorRef = useRef<string | null>(null);
  const launchingRef = useRef(launching);
  launchingRef.current = launching;
  const isImmersive = isWebFullscreen || isSystemFullscreen;
  const isImmersiveRef = useRef(isImmersive);
  isImmersiveRef.current = isImmersive;
  const savedScrollYRef = useRef(0);
  const wasImmersiveRef = useRef(false);

  const danmakuKey = `${sessionId}:${activeLineId}:${episodeIndex}`;
  const danmakuInfo = useMemo(
    () => getDanmakuCache(danmakuKey),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [danmakuKey, danmakuVersion, getDanmakuCache]
  );

  const handleDanmakuLoaded = useCallback(
    (info: DanmakuLoadedInfo) => {
      putDanmakuCache(`${sessionId}:${activeLineIdRef.current}:${episodeIndexRef.current}`, info);
      setDanmakuVersion((v) => v + 1);
      setDanmakuStatus('loaded');
      setDanmakuNote('');
    },
    [putDanmakuCache, sessionId]
  );

  // Resolve unified session (supports in-memory unified cache & stateless Quark Base58 recovery)
  useEffect(() => {
    if (initialSession && initialSession.id === sessionId) {
      putUnifiedSession(initialSession);
      setSession(initialSession);
      setActiveLineId((prev) =>
        initialSession.lines.some((l) => l.id === prev) ? prev : initialSession.activeLineId
      );
      setLoadingSession(false);
      return;
    }
    const cached = getUnifiedSession(sessionId);
    if (cached) {
      setSession(cached);
      setActiveLineId((prev) =>
        cached.lines.some((l) => l.id === prev) ? prev : cached.activeLineId
      );
      setLoadingSession(false);
      return;
    }
    if (!isTauriRuntime()) {
      setLoadingSession(false);
      setSessionError('请在 Tauri 桌面客户端中打开播放会话');
      return;
    }
    const hintSource = initialMeta?.sourceKind;
    if (
      (hintSource === 'cms' || hintSource === 'tvbox' || hintSource === 'script') &&
      sessionId.includes('+')
    ) {
      const plusIdx = sessionId.indexOf('+');
      const sourceKey = initialMeta?.sourceKey || sessionId.slice(0, plusIdx);
      const itemId = sessionId.slice(plusIdx + 1);
      if (sourceKey && itemId) {
        let cancelled = false;
        setLoadingSession(true);
        setSessionError('');
        api
          .sourceGetDetailSession(sourceKey, itemId)
          .then((unified) => {
            if (cancelled) return;
            putUnifiedSession(unified);
            setSession(unified);
            setActiveLineId((prev) =>
              unified.lines.some((l) => l.id === prev) ? prev : unified.activeLineId
            );
          })
          .catch((e) => {
            if (!cancelled) setSessionError(getErrorMessage(e, '恢复视频源会话失败'));
          })
          .finally(() => {
            if (!cancelled) setLoadingSession(false);
          });
        return () => {
          cancelled = true;
        };
      }
    }
    if (
      sessionId.startsWith('nd_') ||
      (hintSource?.startsWith('netdisk:') && hintSource !== 'netdisk:quark')
    ) {
      let cancelled = false;
      setLoadingSession(true);
      setSessionError('');
      api
        .netdiskGetSession(sessionId)
        .then((unified) => {
          if (cancelled) return;
          putUnifiedSession(unified);
          setSession(unified);
          setActiveLineId((prev) =>
            unified.lines.some((l) => l.id === prev) ? prev : unified.activeLineId
          );
        })
        .catch((e) => {
          if (!cancelled) setSessionError(getErrorMessage(e, '恢复多网盘播放会话失败'));
        })
        .finally(() => {
          if (!cancelled) setLoadingSession(false);
        });
      return () => {
        cancelled = true;
      };
    }
    if (hintSource && hintSource !== 'netdisk:quark' && hintSource !== 'quark') {
      setLoadingSession(false);
      setSessionError('该临时播放会话已过期，请从观看历史或「链接播放」重新打开');
      return;
    }
    let cancelled = false;
    setLoadingSession(true);
    setSessionError('');
    api
      .quarkGetSessionUnified(sessionId)
      .then((unified) => {
        if (cancelled) return;
        putUnifiedSession(unified);
        setSession(unified);
        setActiveLineId(unified.activeLineId);
      })
      .catch((e) => {
        if (!cancelled) setSessionError(getErrorMessage(e, '恢复播放会话失败'));
      })
      .finally(() => {
        if (!cancelled) setLoadingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    sessionId,
    initialSession,
    initialMeta,
    getUnifiedSession,
    putUnifiedSession,
  ]);

  // Auto scrape TMDB metadata when opened without poster/overview (skip live streams)
  useEffect(() => {
    if (!session || session.origin === 'live' || !settings.tmdb.apiKey.trim()) return;
    if (meta.poster && meta.overview && meta.tmdbId) return;
    const rawTitle = (meta.title || session.title || '')
      .replace(/[\[\(【（].*?[\]\)】）]/g, ' ')
      .replace(
        /(2160p|4k|1080p|hdr|remux|dv|hevc|x265|web-dl|bluray|全\d+集|第\d+季|国粤双语|中字).*/i,
        ''
      )
      .trim();
    if (!rawTitle || rawTitle.startsWith('夸克分享 ') || rawTitle.includes('://')) return;

    let cancelled = false;
    setScrapingTmdb(true);
    api
      .tmdbSearch(rawTitle, 'multi', 1)
      .then((res) => {
        if (cancelled || res.results.length === 0) return;
        const best = res.results[0];
        setMeta((prev) => ({
          ...prev,
          title: prev.title || best.title,
          poster: prev.poster || best.posterPath || '',
          backdrop: prev.backdrop || best.backdropPath || '',
          year: prev.year || extractYear(best.releaseDate),
          overview: prev.overview || best.overview || '',
          tmdbId: prev.tmdbId ?? best.id,
          mediaType: prev.mediaType || best.mediaType,
          voteAverage: prev.voteAverage || best.voteAverage,
        }));
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setScrapingTmdb(false);
      });
    return () => {
      cancelled = true;
    };
  }, [session?.id, settings.tmdb.apiKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const inferredCorrectionMt = useMemo<'movie' | 'tv'>(() => {
    const epCount = session ? getActiveEpisodes(session, activeLineId).length : 0;
    if (epCount > 1) return 'tv';
    return meta.mediaType === 'tv' ? 'tv' : 'movie';
  }, [activeLineId, meta.mediaType, session]);

  const correctionKeys = useMemo(
    () =>
      buildCorrectionKeys({
        mediaType: inferredCorrectionMt,
        tmdbId: meta.tmdbId,
        title: meta.title || session?.title,
        sessionId,
      }),
    [inferredCorrectionMt, meta.title, meta.tmdbId, session?.title, sessionId]
  );

  const playCorrectionKey = correctionKeys.primaryKey;
  const activeSeasonNumber = correction?.seasonNumber ?? 1;
  const playEpCorrectionKey = `${playCorrectionKey}:S${activeSeasonNumber}`;

  // Reset per-session scraped details when switching play sessions
  useEffect(() => {
    setCorrection(null);
    setEpCorrection(null);
    setDoubanDetail(null);
    setTmdbVideos([]);
    setViewerImages([]);
    setViewerIndex(null);
  }, [sessionId]);

  // Load persisted SQLite metadata & episode-title corrections across primary + fallback keys (T2.7)
  useEffect(() => {
    if (!isTauriRuntime() || !sessionId) return;
    let cancelled = false;
    const allMetaKeys = [correctionKeys.primaryKey, ...correctionKeys.fallbackKeys];
    (async () => {
      let resolvedMeta: MetadataCorrection | null = null;
      for (const key of allMetaKeys) {
        const found = await api.getMetadataCorrection(key).catch(() => null);
        if (cancelled) return;
        if (found) {
          resolvedMeta = found;
          break;
        }
      }
      if (cancelled) return;
      setCorrection(resolvedMeta);

      const season = resolvedMeta?.seasonNumber ?? 1;
      const epCandidates = allMetaKeys.flatMap((k) => [`${k}:S${season}`, k]);
      let resolvedEp: EpisodeTitleCorrection | null = null;
      for (const key of epCandidates) {
        const found = await api.getEpisodeTitleCorrection(key).catch(() => null);
        if (cancelled) return;
        if (found) {
          resolvedEp = found;
          break;
        }
      }
      if (!cancelled) {
        setEpCorrection(resolvedEp);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [correctionKeys, sessionId]);

  // Load persisted SQLite skip config, episode filter config, and per-episode progress (T3.3 / T3.8)
  useEffect(() => {
    setSkipConfig(null);
    setEpFilterConfig(null);
    setHeatmapData(null);
    introSkippedKeyRef.current = '';
    outroSkippedKeyRef.current = '';
    const existingRec = playRecords.find((r) => r.id === sessionId);
    const resolvedMap = initialMeta?.inheritedProgressJson
      ? {
          ...parseEpisodeProgressMap(existingRec?.episodeProgressJson),
          ...parseEpisodeProgressMap(initialMeta.inheritedProgressJson),
        }
      : parseEpisodeProgressMap(existingRec?.episodeProgressJson);
    episodeProgressRef.current = resolvedMap;
    setEpisodeProgress(resolvedMap);
    if (!isTauriRuntime() || !sessionId) return;
    let cancelled = false;
    api
      .getSkipConfig(sessionId)
      .then((sc) => {
        if (!cancelled) setSkipConfig(sc);
      })
      .catch(() => {});
    api
      .getEpisodeFilterConfig(sessionId)
      .then((fc) => {
        if (!cancelled) setEpFilterConfig(fc);
      })
      .catch(() => {});
    api
      .downloadGetOfflineMap(sessionId)
      .then((list) => {
        if (cancelled) return;
        const m: Record<number, string> = {};
        for (const it of list) m[it.episodeIndex] = it.outputPath;
        setOfflineMap(m);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const handleUpdateSkipConfig = useCallback(
    (patch: Partial<SkipConfig>) => {
      const sess = sessionRef.current;
      setSkipConfig((prev) => {
        const next: SkipConfig = {
          key: sessionId,
          source: prev?.source || sess?.sourceKind || '',
          itemId: prev?.itemId || sessionId,
          enable: patch.enable ?? prev?.enable ?? true,
          introTime: patch.introTime ?? prev?.introTime ?? 0,
          outroTime: patch.outroTime ?? prev?.outroTime ?? 0,
          updatedAt: Math.floor(Date.now() / 1000),
        };
        if (isTauriRuntime()) {
          void api.saveSkipConfig(next).catch(() => {});
        }
        return next;
      });
    },
    [sessionId]
  );

  const handleSaveEpisodeFilterConfig = useCallback(
    (next: EpisodeFilterConfig) => {
      const normalized: EpisodeFilterConfig = { ...next, key: sessionId };
      setEpFilterConfig(normalized);
      if (isTauriRuntime()) {
        void api.saveEpisodeFilterConfig(normalized).catch(() => {});
      }
    },
    [sessionId]
  );

  // Clear heatmap immediately when switching episode/line, and recompute when video duration settles (T3.7)
  useEffect(() => {
    setHeatmapData(danmakuInfo?.heatmap ?? null);
    if (!isTauriRuntime() || !danmakuInfo?.episodeId || !settings.danmaku.heatmapEnabled) return;
    if (mpvState.sessionId !== sessionId || mpvState.duration <= 10) return;
    let cancelled = false;
    api
      .danmakuGetHeatmap(danmakuInfo.episodeId, mpvState.duration, 120)
      .then((hm) => {
        if (!cancelled && hm) setHeatmapData(hm);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    danmakuInfo?.episodeId,
    danmakuInfo?.heatmap,
    mpvState.duration,
    mpvState.sessionId,
    sessionId,
    episodeIndex,
    activeLineId,
    settings.danmaku.heatmapEnabled,
  ]);

  // Preload next episode danmaku in background when current danmaku is loaded (T3.7)
  useEffect(() => {
    if (!isTauriRuntime() || !settings.danmaku.preloadNext || !danmakuInfo?.animeId) return;
    if (!session || session.origin === 'live') return;
    const eps = getActiveEpisodes(session, activeLineId);
    if (episodeIndex + 1 >= eps.length) return;
    let cancelled = false;
    api
      .danmakuGetEpisodes(danmakuInfo.animeId)
      .then((res) => {
        if (cancelled) return;
        const curIdx = res.episodes.findIndex((e) => e.episodeId === danmakuInfo.episodeId);
        const nextDmEp = curIdx >= 0 ? res.episodes[curIdx + 1] : undefined;
        if (nextDmEp) {
          void api.danmakuPreloadEpisode(nextDmEp.episodeId).catch(() => {});
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [danmakuInfo?.animeId, danmakuInfo?.episodeId, session, activeLineId, episodeIndex, settings.danmaku.preloadNext]);

  // Live per-episode progress map update + Auto Skip Intro/Outro via zero-render telemetry subscription
  useEffect(() => {
    if (!session || session.origin === 'live') return;

    const handleLiveTick = (live: typeof mpvState) => {
      if (!live.running || live.sessionId !== sessionId) return;
      const epIdx = live.episodeIndex ?? episodeIndex;
      const pos = live.timePos;
      const dur = live.duration;
      if (dur <= 5) return;

      // Update per-episode progress map smoothly (every >= 10s change) so EpisodeSelectorPanel rarely re-renders
      setEpisodeProgress((prev) => {
        const key = String(epIdx);
        const old = prev[key];
        if (old && Math.abs(old.positionSec - pos) < 10 && Math.abs(old.durationSec - dur) < 2) {
          return prev;
        }
        const curEp = getActiveEpisodes(session, activeLineId)[epIdx];
        return {
          ...prev,
          [key]: {
            positionSec: pos,
            durationSec: dur,
            updatedAt: Math.floor(Date.now() / 1000),
            ...(curEp?.season != null && curEp.season > 0 ? { season: curEp.season } : {}),
            ...(curEp?.episode != null && curEp.episode >= 0 ? { episode: curEp.episode } : {}),
          },
        };
      });

      const epTag = `${sessionId}:${activeLineId}:${epIdx}`;

      // Skip Intro (once per episode)
      if (
        skipConfig?.enable &&
        skipConfig.introTime > 2 &&
        skipConfig.introTime < dur - 5 &&
        pos >= 0.3 &&
        pos < skipConfig.introTime - 1.5 &&
        introSkippedKeyRef.current !== epTag
      ) {
        introSkippedKeyRef.current = epTag;
        void api.mpvSeek(skipConfig.introTime, false).catch(() => {});
        void api.mpvShowOsd(`已跳过片头 (${Math.round(skipConfig.introTime)}s)`, 2000).catch(() => {});
        showToast(`已自动跳过片头 ${Math.round(skipConfig.introTime)} 秒`, 'info');
      }

      // Skip Outro -> auto next episode (once per episode)
      const eps = getActiveEpisodes(session, activeLineId);
      if (
        skipConfig?.enable &&
        skipConfig.outroTime > 2 &&
        dur > skipConfig.outroTime + 15 &&
        pos >= dur - skipConfig.outroTime &&
        epIdx + 1 < eps.length &&
        !launchingRef.current &&
        outroSkippedKeyRef.current !== epTag
      ) {
        outroSkippedKeyRef.current = epTag;
        showToast('已到达片尾阈值，即将自动连播下一集', 'info');
        window.dispatchEvent(
          new CustomEvent('prism:skip-outro-next', { detail: { sessionId, nextIdx: epIdx + 1 } })
        );
      }
    };

    handleLiveTick(getMpvStateSnapshot());
    return subscribeMpvTelemetry(handleLiveTick);
  }, [session, sessionId, activeLineId, episodeIndex, skipConfig, showToast]);

  // Handle skip-outro auto-advance event using latest startEpisode callback
  useEffect(() => {
    const onSkipNext = (ev: Event) => {
      const detail = (ev as CustomEvent<{ sessionId: string; nextIdx: number }>).detail;
      if (!detail || detail.sessionId !== sessionId) return;
      const sess = sessionRef.current;
      if (!sess) return;
      const isQ = isQuarkSession(sess);
      window.setTimeout(() => {
        setEpisodeIndex(detail.nextIdx);
        window.dispatchEvent(
          new CustomEvent('prism:trigger-episode', {
            detail: { sessionId, epIdx: detail.nextIdx, quality: isQ ? activeQualityRef.current : undefined },
          })
        );
      }, 600);
    };
    window.addEventListener('prism:skip-outro-next', onSkipNext);
    return () => window.removeEventListener('prism:skip-outro-next', onSkipNext);
  }, [sessionId]);

  const effectiveTmdbId = correction?.tmdbId ?? meta.tmdbId ?? null;
  const effectiveMediaType: 'movie' | 'tv' =
    (correction?.mediaType || meta.mediaType) === 'tv' ? 'tv' : 'movie';

  // Fetch full TMDB detail for genres, runtime, voteCount, and metadata enrichment
  useEffect(() => {
    if (!isTauriRuntime() || !settings.tmdb.apiKey.trim() || !effectiveTmdbId) {
      setTmdbDetail(null);
      return;
    }
    let cancelled = false;
    api
      .tmdbDetail(effectiveMediaType, effectiveTmdbId)
      .then((d) => {
        if (!cancelled) setTmdbDetail(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [effectiveTmdbId, effectiveMediaType, settings.tmdb.apiKey]);

  // Fetch Douban detail when user links a Douban ID via CorrectDialog
  useEffect(() => {
    const dbId = correction?.doubanId?.trim();
    if (!isTauriRuntime() || !dbId) {
      setDoubanDetail(null);
      return;
    }
    let cancelled = false;
    api
      .doubanDetail(dbId)
      .then((d) => {
        if (!cancelled) setDoubanDetail(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [correction?.doubanId]);

  // Blurred backdrop rendered with filter: blur(6px) — w300 looks identical when blurred with ~85% less decoded bitmap RAM/VRAM
  const backdropUrl = buildSmartPosterUrl(
    correction?.backdrop || meta.backdrop || tmdbDetail?.backdropPath,
    settings,
    proxyPort,
    'w300'
  );
  const posterUrl = buildSmartPosterUrl(
    correction?.poster || meta.poster || tmdbDetail?.posterPath || doubanDetail?.poster,
    settings,
    proxyPort,
    'w500'
  );

  // Hide app navigation chrome while in web fullscreen or OS fullscreen
  useEffect(() => {
    setHideNavigation(isImmersive);
  }, [isImmersive, setHideNavigation]);

  // Preserve scroll position when hiding sibling DOM during transparent punch-through fullscreen
  useEffect(() => {
    if (isImmersive) return;
    const onScroll = () => {
      if (!isImmersiveRef.current) {
        savedScrollYRef.current = window.scrollY;
      }
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [isImmersive]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (isImmersive) {
      root.classList.add('prism-immersive');
    } else {
      root.classList.remove('prism-immersive');
      if (wasImmersiveRef.current && savedScrollYRef.current > 0) {
        window.scrollTo({ top: savedScrollYRef.current, behavior: 'auto' });
      }
    }
    wasImmersiveRef.current = isImmersive;
  }, [isImmersive]);

  useEffect(() => {
    return () => {
      document.documentElement.classList.remove('prism-immersive');
    };
  }, []);

  // Share backdrop URL with PageLayout so the blurred backdrop is clipped around the embedded player hole
  useEffect(() => {
    setPlayBackdropUrl(backdropUrl);
    return () => {
      setPlayBackdropUrl('');
      setHideNavigation(false);
    };
  }, [backdropUrl, setPlayBackdropUrl, setHideNavigation]);

  // Save final progress and stop embedded libmpv when leaving PlayPage (external mpv window stays alive)
  useEffect(() => {
    return () => {
      if (!isTauriRuntime()) return;
      const st = getMpvStateSnapshot();
      const sess = sessionRef.current;
      if (st.running && st.sessionId === sessionId && sess && st.timePos >= 1) {
        const shouldSave =
          sess.origin !== 'live' || settings.site.saveLivePlayRecords;
        if (shouldSave) {
          const epIdx = st.episodeIndex ?? episodeIndexRef.current;
          void persistPlayRecord(
            buildSessionPlayRecord({
              session: sess,
              episodeIndex: epIdx,
              positionSec: st.timePos,
              durationSec: st.duration,
              lineId: activeLineIdRef.current,
              quality: activeQualityRef.current,
              meta: metaRef.current,
              existingProgressMap: episodeProgressRef.current,
            }),
            { refresh: true }
          ).catch(() => {});
        }
      }
      // Always stop embedded libmpv when leaving PlayPage so GPU/RAM buffers & proxy caches are released immediately
      if (!st.sessionId || st.sessionId === sessionId) {
        void api.mpvStop().catch(() => {});
      }
    };
  }, [sessionId, persistPlayRecord, settings.site.saveLivePlayRecords]);

  // Auto-match danmaku via canonical 3-stage pipeline (`danmakuService.ts`)
  const autoMatchDanmaku = useCallback(
    async (
      sess: UnifiedPlaySession,
      epIdx: number,
      opts?: { interactive?: boolean; lineId?: string }
    ) => {
      const interactive = Boolean(opts?.interactive);
      if (!interactive && sess.origin === 'live') return;
      if (
        !interactive &&
        (!settings.danmaku.enabled ||
          !settings.danmaku.autoMatch ||
          settings.danmaku.defaultAutoLoad === false)
      ) {
        return;
      }
      const lineId = opts?.lineId || activeLineIdRef.current;
      const episodes = getActiveEpisodes(sess, lineId);
      const ep = episodes[epIdx];
      if (!ep) return;

      const seq = ++danmakuMatchSeqRef.current;
      const isStale = () => danmakuMatchSeqRef.current !== seq;
      const cacheKey = `${sess.id}:${lineId}:${epIdx}`;

      setDanmakuStatus('matching');
      setDanmakuNote('正在匹配并拉取弹幕...');

      try {
        const outcome = await autoMatchAndLoadDanmaku({
          mediaKey: sess.id,
          fileName: ep.name,
          title: metaRef.current.title || sess.title || ep.displayTitle || ep.name,
          year: metaRef.current.year,
          season: ep.season,
          episode: ep.episode,
          episodeIndex: epIdx,
          totalFiles: episodes.length,
          isStale,
        });
        if (outcome.kind === 'stale' || isStale()) return;

        if (outcome.kind === 'loaded') {
          const loaded = outcome.loaded;
          putDanmakuCache(cacheKey, loaded);
          setDanmakuVersion((v) => v + 1);
          setDanmakuStatus('loaded');
          setDanmakuNote('');
          const shortTitle = stripDanmakuSource(loaded.animeTitle) || loaded.animeTitle;
          if (loaded.renderedCount > 0) {
            showToast(`已加载 ${loaded.renderedCount} 条弹幕（${shortTitle}）`, 'success');
          } else {
            showToast(`已匹配「${shortTitle}」，但当前暂无可显示弹幕`, 'info');
          }
          return;
        }

        if (outcome.kind === 'empty' && outcome.lastError) {
          const msg = getErrorMessage(outcome.lastError, '自动匹配弹幕失败');
          setDanmakuStatus('error');
          setDanmakuNote(msg);
          if (interactive) {
            setIsEpisodeSelectorCollapsed(false);
            setRightTab('danmaku');
            showToast(`弹幕加载失败: ${msg}`, 'error');
          }
          return;
        }

        setDanmakuStatus('empty');
        setDanmakuNote('未自动匹配到弹幕，请在弹幕面板手动搜索');
        if (interactive) {
          setIsEpisodeSelectorCollapsed(false);
          setRightTab('danmaku');
          showToast('未自动匹配到弹幕，请尝试手动搜索片名', 'info');
        }
      } catch (e) {
        if (isStale()) return;
        const msg = getErrorMessage(e, '自动匹配弹幕失败');
        setDanmakuStatus('error');
        setDanmakuNote(msg);
        if (interactive) {
          setIsEpisodeSelectorCollapsed(false);
          setRightTab('danmaku');
          showToast(`弹幕加载失败: ${msg}`, 'error');
        }
      }
    },
    [
      putDanmakuCache,
      settings.danmaku.autoMatch,
      settings.danmaku.defaultAutoLoad,
      settings.danmaku.enabled,
      showToast,
    ]
  );

  const startEpisode = useCallback(
    async (
      epIdx: number,
      opts?: {
        quality?: string;
        startSec?: number;
        lineId?: string;
      }
    ) => {
      const sess = sessionRef.current;
      if (!sess) return;
      const targetLineId = opts?.lineId || activeLineIdRef.current;
      const line = getActiveLine(sess, targetLineId);
      const episodes = line?.episodes || [];
      const ep = episodes[epIdx];
      if (!ep) return;

      const resolvedLineId = line?.id || sess.activeLineId;
      if (resolvedLineId !== activeLineIdRef.current) {
        setActiveLineId(resolvedLineId);
        activeLineIdRef.current = resolvedLineId;
      }

      const cachedDm = getDanmakuCache(`${sess.id}:${resolvedLineId}:${epIdx}`);
      setEpisodeIndex(epIdx);
      setLaunching(true);
      setLaunchError(null);
      if (cachedDm) {
        setDanmakuStatus('loaded');
        setDanmakuNote('');
      } else {
        setDanmakuStatus('idle');
        setDanmakuNote('');
      }

      try {
        const displayTitle =
          episodes.length > 1
            ? `${metaRef.current.title || sess.title} · ${ep.displayTitle}`
            : metaRef.current.title || sess.title;

        let launchedQuality = '';
        let fallbackNotice: string | null | undefined = null;
        let extraHint = '';

        // Phase 6 (T6.4): Seamless offline-first playback when a completed local file exists
        let offlineLocalPath: string | null = null;
        if (settings.download?.preferOfflinePlayback !== false && sess.origin !== 'live' && !opts?.quality) {
          offlineLocalPath =
            offlineMap[epIdx] ||
            (await api.downloadFindLocalFile(sess.id, epIdx).catch(() => null));
        }

        if (offlineLocalPath) {
          const res = await api.mpvPlayMedia({
            url: offlineLocalPath,
            title: displayTitle,
            sessionId: sess.id,
            episodeIndex: epIdx,
            startSec: opts?.startSec ?? 0,
            proxyMode: 'none',
            sourceKey: sess.sourceKey,
            isLive: false,
            qualityLabel: '离线本地',
          });
          setStreamUrl(res.streamUrl);
          setQualities([]);
          setActiveQuality('离线本地');
          launchedQuality = '离线本地';
          fallbackNotice = res.fallbackNotice;
          extraHint = ' · 离线本地无感播放';
        } else if (isQuarkSession(sess)) {
          // Existing Quark 4K pipeline (lazy-save -> multi-thread Range proxy -> embedded libmpv)
          const res = await api.playQuarkEpisode({
            sessionId: sess.id,
            episodeIndex: epIdx,
            fileFid: ep.rawFid ?? undefined,
            quality: opts?.quality,
            startSec: opts?.startSec ?? 0,
            autoLoadSubtitles: true,
            displayTitle,
          });
          setStreamUrl(res.streamUrl);
          setQualities(res.qualities);
          setActiveQuality(res.activeQuality);
          launchedQuality = res.activeQuality;
          fallbackNotice = res.fallbackNotice;
          const subHint =
            res.downloadedSubtitles.length > 0
              ? `，已挂载 ${res.downloadedSubtitles.length} 个外挂字幕`
              : '';
          const cleanHint =
            res.cleanedTempFiles > 0 ? `，清理 ${res.cleanedTempFiles} 个旧缓存` : '';
          extraHint = `${subHint}${cleanHint}`;
        } else if (sess.sourceKind.startsWith('netdisk:') || sess.id.startsWith('nd_')) {
          // Phase 4 multi-netdisk pipeline (UC / Baidu / Tianyi / 123 / CMCC / 115)
          const res = await api.netdiskPlayEpisode({
            sessionId: sess.id,
            episodeIndex: epIdx,
            fileFid: ep.rawFid ?? undefined,
            quality: opts?.quality,
            startSec: opts?.startSec ?? 0,
            displayTitle,
          });
          setStreamUrl(res.streamUrl);
          setActiveQuality(res.activeQuality);
          launchedQuality = res.activeQuality;
          fallbackNotice = res.fallbackNotice;
          if (res.proxied) extraHint += ' · 本地代理';
          // Best-effort refresh quality list in background without blocking playback
          void api
            .netdiskResolveEpisodeUrl(sess.id, epIdx, opts?.quality, ep.rawFid ?? undefined)
            .then((info) => {
              if (info.qualities.length > 1) {
                setQualities(
                  info.qualities.map((q) => ({
                    name: q.name,
                    resolution: q.name,
                    url: q.url,
                    isDirect: q.priority >= 100,
                    priority: q.priority,
                  }))
                );
              } else {
                setQualities([]);
              }
            })
            .catch(() => {});
        } else {
          // Unified generic media pipeline (CMS / Script / TVBox / Direct / M3U8 / Live / Local)
          const resolvedTarget = await resolveEpisodePlayTarget({
            session: sess,
            line,
            episode: ep,
            episodeIndex: epIdx,
          });
          extraHint += resolvedTarget.hintLabel;

          const matchedSubs = sess.subtitles
            .filter(
              (s) =>
                s.urlOrPath.trim() &&
                (!s.matchedEpisodeId || s.matchedEpisodeId === ep.id)
            )
            .map((s) => s.urlOrPath.trim())
            .slice(0, 4);

          const res = await api.mpvPlayMedia({
            url: resolvedTarget.url,
            title: displayTitle,
            sessionId: sess.id,
            episodeIndex: epIdx,
            headers: resolvedTarget.headers,
            startSec: resolvedTarget.isLive ? 0 : opts?.startSec ?? 0,
            subtitles: matchedSubs,
            proxyMode: resolvedTarget.proxyMode,
            sourceKey: line?.sourceKey || sess.sourceKey,
            isLive: resolvedTarget.isLive,
            allowPrivateProxy: resolvedTarget.allowPrivateProxy,
            qualityLabel: opts?.quality || null,
          });
          setStreamUrl(res.streamUrl);
          setQualities([]);
          setActiveQuality(res.activeQuality);
          launchedQuality = res.activeQuality;
          fallbackNotice = res.fallbackNotice;
          if (res.proxied) extraHint += ' · 本地代理';
          if (matchedSubs.length > 0) extraHint += `，已挂载 ${matchedSubs.length} 个字幕`;
        }

        setActivePlayMeta({
          sessionId: sess.id,
          meta: metaRef.current,
          quality: launchedQuality,
          lineId: resolvedLineId,
        });

        const shouldSaveRecord =
          sess.origin !== 'live' || settings.site.saveLivePlayRecords;
        if (shouldSaveRecord) {
          const knownDuration =
            episodeProgressRef.current[String(epIdx)]?.durationSec ??
            (epIdx === (metaRef.current.initialEpisodeIndex ?? 0)
              ? (metaRef.current.initialDurationSec ?? 0)
              : 0);
          await persistPlayRecord(
            buildSessionPlayRecord({
              session: sess,
              episodeIndex: epIdx,
              positionSec: sess.origin === 'live' ? 0 : opts?.startSec ?? 0,
              durationSec: sess.origin === 'live' ? 0 : knownDuration,
              lineId: resolvedLineId,
              quality: launchedQuality,
              meta: metaRef.current,
              existingProgressMap: episodeProgressRef.current,
            }),
            { refresh: true }
          );
        }

        if (fallbackNotice) {
          showToast(fallbackNotice, 'info');
        } else {
          showToast(`已开始播放 (${launchedQuality})${extraHint}`, 'success');
        }

        // Background auto danmaku match (skip live streams)
        if (!cachedDm && sess.origin !== 'live') {
          void autoMatchDanmaku(sess, epIdx, { lineId: resolvedLineId });
        }
      } catch (e) {
        const msg = getErrorMessage(e, '启动播放失败');
        lastMpvErrorRef.current = msg;
        setLaunchError(msg);
        showToast(msg, 'error');
      } finally {
        setLaunching(false);
      }
    },
    [
      autoMatchDanmaku,
      getDanmakuCache,
      offlineMap,
      persistPlayRecord,
      setActivePlayMeta,
      settings.download?.preferOfflinePlayback,
      settings.site.saveLivePlayRecords,
      showToast,
    ]
  );

  // Auto launch first/resumed episode on page entry
  useEffect(() => {
    if (!session || autoStartedRef.current) return;
    autoStartedRef.current = true;
    const alreadyPlayingSame = mpvState.running && mpvState.sessionId === session.id;
    if (alreadyPlayingSame) {
      const idx = mpvState.episodeIndex ?? episodeIndex;
      if (mpvState.episodeIndex != null) setEpisodeIndex(mpvState.episodeIndex);
      if (isQuarkSession(session)) {
        const eps = getActiveEpisodes(session, activeLineIdRef.current);
        const curFid = eps[idx]?.rawFid ?? undefined;
        if (proxyPort > 0) {
          setStreamUrl(buildLocalStreamUrl(proxyPort, session.id, idx, undefined, curFid));
        }
        void api
          .quarkGetEpisodeQualities(session.id, idx, curFid)
          .then(setQualities)
          .catch(() => {});
      } else {
        const eps = getActiveEpisodes(session, activeLineIdRef.current);
        if (eps[idx]?.url) setStreamUrl(eps[idx].url!);
      }
      return;
    }
    if (initialMeta?.autoStart !== false) {
      let startIdx = initialMeta?.initialEpisodeIndex ?? 0;
      let startSec = initialMeta?.initialPositionSec ?? 0;
      let startLineId = initialMeta?.initialLineId || session.activeLineId;
      let syncLabel = initialMeta?.syncedProgressLabel;

      // Also resolve persisted progress when PlayPage is opened directly via URL hash restore
      if (
        session.origin !== 'live' &&
        initialMeta?.initialPositionSec == null &&
        initialMeta?.initialEpisodeIndex == null &&
        playRecords.length > 0
      ) {
        const synced = resolveSyncedResumeState({
          session,
          meta: metaRef.current,
          records: playRecords,
          lineId: startLineId,
        });
        if (synced) {
          startIdx = synced.episodeIndex;
          startSec = synced.positionSec;
          startLineId = synced.lineId;
          if (Object.keys(synced.episodeProgressMap).length > 0) {
            episodeProgressRef.current = synced.episodeProgressMap;
            setEpisodeProgress(synced.episodeProgressMap);
          }
          if (synced.isCrossSource && synced.label) {
            syncLabel = synced.label;
          }
          deferredSyncAppliedRef.current = true;
        }
      }

      if (syncLabel) {
        showToast(`已同步上次观看进度（${syncLabel}）`, 'info');
      }
      void startEpisode(startIdx, {
        startSec,
        lineId: startLineId,
      });
    }
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stage-2 deferred cross-link progress sync: once auto TMDB scrape or manual metadata correction
  // identifies `tmdbId` (or after `playRecords` finish loading), sync progress if still near 0:00.
  useEffect(() => {
    if (deferredSyncAppliedRef.current) return;
    if (!session || session.origin === 'live' || playRecords.length === 0) return;
    if (launchingRef.current) return;
    const isPlayingThis = mpvState.running && mpvState.sessionId === session.id;
    if (!isPlayingThis) return;
    const liveNow = getMpvStateSnapshot();
    // Never interrupt once user has watched or seeked past the first 25 seconds
    if (liveNow.timePos >= 25 || (mpvState.episodeIndex ?? episodeIndex) > 0) {
      deferredSyncAppliedRef.current = true;
      return;
    }

    const syncSig = `${session.id}|${effectiveTmdbId ?? ''}|${correction?.title ?? ''}|${correction?.mediaType ?? ''}|${playRecords.length}`;
    if (lastDeferredSyncSigRef.current === syncSig) return;
    lastDeferredSyncSigRef.current = syncSig;

    const enrichedMeta: PlayContextMeta = {
      ...metaRef.current,
      title: correction?.title || metaRef.current.title,
      tmdbId: effectiveTmdbId ?? metaRef.current.tmdbId,
      mediaType: correction?.mediaType || metaRef.current.mediaType,
    };
    const candidates = playRecords.filter((r) => r.id !== session.id);
    if (candidates.length === 0) return;

    let cancelled = false;
    (async () => {
      let synced = resolveSyncedResumeState({
        session,
        meta: enrichedMeta,
        records: candidates,
        lineId: activeLineIdRef.current,
      });
      if (!synced) {
        const eps = getActiveEpisodes(session, activeLineIdRef.current);
        const texts: Array<string | null | undefined> = [
          enrichedMeta.title,
          enrichedMeta.searchTitle,
          session.title,
          session.searchTitle,
          ...(eps.length === 1 ? [eps[0]?.displayTitle, eps[0]?.name] : []),
          ...candidates.flatMap((r) => [r.title, r.searchTitle]),
        ];
        const lookup = await buildSimplifiedTitleLookup(texts);
        if (cancelled || deferredSyncAppliedRef.current || lookup.size === 0) return;
        synced = resolveSyncedResumeState({
          session,
          meta: enrichedMeta,
          records: candidates,
          lineId: activeLineIdRef.current,
          simplifiedLookup: lookup,
        });
      }
      if (cancelled || deferredSyncAppliedRef.current || !synced) return;
      const latest = getMpvStateSnapshot();
      if (!latest.running || latest.sessionId !== session.id || latest.timePos >= 25) {
        return;
      }

      deferredSyncAppliedRef.current = true;
      if (Object.keys(synced.episodeProgressMap).length > 0) {
        const merged = { ...episodeProgressRef.current, ...synced.episodeProgressMap };
        episodeProgressRef.current = merged;
        setEpisodeProgress(merged);
      }

      const curIdx = latest.episodeIndex ?? episodeIndexRef.current;
      if (synced.episodeIndex !== curIdx) {
        if (synced.label) {
          showToast(`已同步上次观看进度（${synced.label}）`, 'info');
        }
        void startEpisode(synced.episodeIndex, {
          startSec: synced.positionSec,
          lineId: synced.lineId,
          quality: isQuarkSession(session) ? activeQualityRef.current || undefined : undefined,
        });
      } else if (synced.positionSec >= 5) {
        const targetPos =
          latest.duration > 60 && synced.positionSec >= latest.duration - 15
            ? 0
            : synced.positionSec;
        if (targetPos >= 5) {
          void api.mpvSeek(targetPos, false).catch(() => {});
          void persistPlayRecord(
            buildSessionPlayRecord({
              session,
              episodeIndex: curIdx,
              positionSec: targetPos,
              durationSec:
                latest.duration > 1
                  ? latest.duration
                  : synced.durationSec > 1
                    ? synced.durationSec
                    : 0,
              lineId: activeLineIdRef.current,
              quality: activeQualityRef.current || undefined,
              meta: enrichedMeta,
              existingProgressMap: episodeProgressRef.current,
            }),
            { refresh: true }
          ).catch(() => {});
          if (synced.label) {
            void api.mpvShowOsd(`已同步上次观看进度 (${synced.label})`, 2500).catch(() => {});
            showToast(`已同步上次观看进度（${synced.label}）`, 'info');
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    correction?.mediaType,
    correction?.title,
    effectiveTmdbId,
    episodeIndex,
    mpvState.episodeIndex,
    mpvState.running,
    mpvState.sessionId,
    persistPlayRecord,
    playRecords,
    session,
    showToast,
    startEpisode,
  ]);

  // Trigger episode advance dispatched by skip-outro detector (T3.3)
  useEffect(() => {
    const onTrigger = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ sessionId: string; epIdx: number; quality?: string }>
      ).detail;
      if (!detail || detail.sessionId !== sessionId) return;
      void startEpisode(detail.epIdx, { quality: detail.quality });
    };
    window.addEventListener('prism:trigger-episode', onTrigger);
    return () => window.removeEventListener('prism:trigger-episode', onTrigger);
  }, [sessionId, startEpisode]);

  // Auto play next episode on mpv:eof
  useEffect(() => {
    return subscribeTauriEvent<{ sessionId?: string; episodeIndex?: number }>(
      'mpv:eof',
      (payload) => {
        if (!settings.mpv.autoNextEpisode) return;
        const sess = sessionRef.current;
        if (!sess || sess.origin === 'live' || payload.sessionId !== sess.id) return;
        const eps = getActiveEpisodes(sess, activeLineIdRef.current);
        const nextIdx = (payload.episodeIndex ?? episodeIndexRef.current) + 1;
        if (nextIdx < eps.length) {
          showToast(`即将自动连播下一集（${nextIdx + 1}/${eps.length}）`, 'info');
          void startEpisode(nextIdx, {
            quality: isQuarkSession(sess) ? activeQualityRef.current || undefined : undefined,
            startSec: 0,
            lineId: activeLineIdRef.current,
          });
        }
      }
    );
  }, [settings.mpv.autoNextEpisode, showToast, startEpisode]);

  const handleLoadExternalSub = useCallback(
    async (sub: MediaSubtitleItem) => {
      if (!session) return;
      setLoadingSubId(sub.id);
      try {
        if (isQuarkSession(session) && sub.shareFid) {
          const localPath = await api.quarkDownloadSubtitle(session.id, sub.shareFid);
          await api.mpvAddSubtitleFile(localPath, sub.name);
        } else if (sub.urlOrPath.trim()) {
          await api.mpvAddSubtitleFile(sub.urlOrPath.trim(), sub.name);
        } else {
          throw new Error('外挂字幕缺少有效路径或地址');
        }
        showToast(`已加载外挂字幕: ${sub.name}`, 'success');
      } catch (e) {
        showToast(getErrorMessage(e, '加载外挂字幕失败'), 'error');
      } finally {
        setLoadingSubId(null);
      }
    },
    [session, showToast]
  );

  const handleSelectLine = useCallback(
    (lineId: string) => {
      if (!session || lineId === activeLineId) return;
      const nextLine = session.lines.find((l) => l.id === lineId);
      if (!nextLine) return;
      const curEp = getActiveEpisodes(session, activeLineId)[episodeIndex];
      let nextIdx = -1;
      if (curEp?.episode != null) {
        nextIdx = nextLine.episodes.findIndex(
          (e) =>
            e.episode === curEp.episode &&
            e.isOva === curEp.isOva &&
            (curEp.season == null || e.season == null || e.season === curEp.season)
        );
      }
      if (nextIdx < 0) {
        nextIdx = Math.min(episodeIndex, Math.max(0, nextLine.episodes.length - 1));
      }
      const live = getMpvStateSnapshot();
      const keepPos =
        live.running && live.sessionId === session.id && session.origin !== 'live'
          ? live.timePos
          : 0;
      setActiveLineId(lineId);
      showToast(`已切换至「${nextLine.name}」`, 'info');
      void startEpisode(nextIdx, { lineId, startSec: keepPos });
    },
    [activeLineId, episodeIndex, session, showToast, startEpisode]
  );

  const isQuark = isQuarkSession(session);
  const activeLine = useMemo(() => getActiveLine(session, activeLineId), [session, activeLineId]);
  const activeEpisodes = useMemo(
    () => activeLine?.episodes || [],
    [activeLine]
  );
  const currentEpisode = activeEpisodes[episodeIndex];
  const overlaySubtitles = useMemo(
    () => (session ? unifiedSubtitlesToQuarkSubtitles(session) : []),
    [session]
  );
  const isCurrentMpv = mpvState.running && mpvState.sessionId === sessionId;
  const visibleMpvError =
    launchError ||
    (mpvState.lastError && (!mpvState.sessionId || mpvState.sessionId === sessionId)
      ? mpvState.lastError
      : null);

  useEffect(() => {
    if (!visibleMpvError) {
      lastMpvErrorRef.current = null;
      return;
    }
    if (!launchingRef.current && lastMpvErrorRef.current !== visibleMpvError) {
      lastMpvErrorRef.current = visibleMpvError;
      showToast(visibleMpvError, 'error');
    }
  }, [visibleMpvError, showToast]);

  const sourceLabel = getSourceBadgeLabel(session?.sourceKind, session?.sourceName);
  const displayTitle =
    correction?.title ||
    meta.title ||
    tmdbDetail?.title ||
    doubanDetail?.title ||
    session?.title ||
    'PrismPlay 播放';
  const totalEpisodes = activeEpisodes.length;
  const sessionForSelector = useMemo<UnifiedPlaySession | null>(() => {
    if (!session) return null;
    const titleMap = epCorrection?.titles;
    if (!titleMap || Object.keys(titleMap).length === 0) return session;
    return {
      ...session,
      lines: session.lines.map((line) => ({
        ...line,
        episodes: line.episodes.map((ep, idx) => {
          const epKey = String(ep.episode != null ? ep.episode : idx + 1);
          const customTitle = titleMap[epKey] || titleMap[String(idx + 1)];
          if (!customTitle) return ep;
          return {
            ...ep,
            displayTitle: customTitle,
          };
        }),
      })),
    };
  }, [session, epCorrection]);
  const activeCorrectedEpTitle = useMemo(() => {
    if (!currentEpisode || !epCorrection?.titles) return '';
    const epKey = String(
      currentEpisode.episode != null ? currentEpisode.episode : episodeIndex + 1
    );
    return epCorrection.titles[epKey] || epCorrection.titles[String(episodeIndex + 1)] || '';
  }, [currentEpisode, epCorrection, episodeIndex]);
  const episodeLabel = useMemo(() => {
    if (!currentEpisode || totalEpisodes <= 1) return '';
    if (activeCorrectedEpTitle) {
      const prefix =
        currentEpisode.episode != null
          ? `第 ${currentEpisode.episode} 集`
          : `第 ${episodeIndex + 1} 集`;
      return `${prefix} · ${activeCorrectedEpTitle}`;
    }
    if (currentEpisode.isOva) {
      return currentEpisode.displayTitle || `特典 ${episodeIndex + 1}`;
    }
    if (currentEpisode.episode != null) {
      return `第 ${currentEpisode.episode} 集`;
    }
    return currentEpisode.displayTitle || `第 ${episodeIndex + 1} 集`;
  }, [currentEpisode, episodeIndex, totalEpisodes, activeCorrectedEpTitle]);

  const openTrailers = useCallback(async () => {
    setTrailerOpen(true);
    setTrailerError('');
    if (!isTauriRuntime()) return;
    if (tmdbVideos.length > 0 || (doubanDetail?.trailers?.length ?? 0) > 0) return;
    if (!effectiveTmdbId || !settings.tmdb.apiKey.trim()) return;
    setTrailerLoading(true);
    try {
      const vids = await api.tmdbVideos(effectiveMediaType, effectiveTmdbId);
      setTmdbVideos(vids);
    } catch (err) {
      setTrailerError(getErrorMessage(err, '获取预告片失败'));
    } finally {
      setTrailerLoading(false);
    }
  }, [tmdbVideos.length, doubanDetail?.trailers?.length, effectiveTmdbId, effectiveMediaType, settings.tmdb.apiKey]);

  const openStillsGallery = useCallback(async () => {
    if (!isTauriRuntime()) return;
    if (viewerImages.length > 0) {
      setViewerIndex(0);
      return;
    }
    if (!effectiveTmdbId || !settings.tmdb.apiKey.trim()) {
      const fallback: ViewerImage[] = [];
      if (backdropUrl) fallback.push({ src: backdropUrl, caption: `${displayTitle} · 背景图` });
      if (posterUrl) fallback.push({ src: posterUrl, caption: `${displayTitle} · 海报` });
      if (fallback.length > 0) {
        setViewerImages(fallback);
        setViewerIndex(0);
      } else {
        showToast('请先配置 TMDB API Key 或关联剧目以查看高清剧照', 'info');
      }
      return;
    }
    setStillsLoading(true);
    try {
      const res = await api.tmdbImages(effectiveMediaType, effectiveTmdbId, 1, 24);
      const list: ViewerImage[] = res.list.map((img, i) => ({
        src: buildTmdbImageUrl(img.filePath, 'original', settings.tmdb.imageBaseUrl),
        thumb: buildTmdbImageUrl(img.filePath, 'w342', settings.tmdb.imageBaseUrl),
        caption: `${displayTitle} · ${img.imageType === 'poster' ? '海报' : '剧照'} #${i + 1}`,
        meta: img.width > 0 ? `${img.width}×${img.height}` : undefined,
      }));
      if (list.length === 0) {
        showToast('暂未找到更多高清剧照', 'info');
        return;
      }
      setViewerImages(list);
      setViewerIndex(0);
    } catch (err) {
      showToast(getErrorMessage(err, '加载剧照失败'), 'error');
    } finally {
      setStillsLoading(false);
    }
  }, [
    viewerImages.length,
    effectiveTmdbId,
    effectiveMediaType,
    settings.tmdb.apiKey,
    settings.tmdb.imageBaseUrl,
    backdropUrl,
    posterUrl,
    displayTitle,
    showToast,
  ]);

  const isPhase1SourceSession =
    (session?.sourceKind === 'cms' ||
      session?.sourceKind === 'tvbox' ||
      session?.sourceKind === 'script') &&
    sessionId.includes('+');
  const favKey = isQuark
    ? `quark:${sessionId}`
    : isPhase1SourceSession
      ? sessionId
      : `${session?.sourceKind || 'media'}:${sessionId}`;
  const isFav = favoriteKeys.has(favKey);
  const useLightText = Boolean(backdropUrl) && settings.theme !== 'light';
  const hasLightBackdrop = Boolean(backdropUrl) && settings.theme === 'light';
  const voteAverage =
    (correction?.rating && correction.rating > 0 ? correction.rating : 0) ||
    meta.voteAverage ||
    tmdbDetail?.voteAverage ||
    doubanDetail?.rating ||
    session?.voteAverage ||
    0;
  const voteCount = tmdbDetail?.voteCount || doubanDetail?.ratingCount || 0;
  const year =
    correction?.year ||
    meta.year ||
    session?.year ||
    extractYear(tmdbDetail?.releaseDate) ||
    doubanDetail?.year ||
    '';
  const overview =
    correction?.overview ||
    meta.overview ||
    session?.overview ||
    tmdbDetail?.overview ||
    doubanDetail?.intro ||
    '';
  const mediaLabel =
    session?.origin === 'live'
      ? '直播'
      : correction?.mediaType === 'movie' ||
          meta.mediaType === 'movie' ||
          tmdbDetail?.mediaType === 'movie'
        ? '电影'
        : correction?.mediaType === 'tv' ||
            meta.mediaType === 'tv' ||
            tmdbDetail?.mediaType === 'tv' ||
            totalEpisodes > 1
          ? '剧集'
          : '影视';

  const sourceBadgeCls = useMemo(() => {
    if (isQuark) {
      return useLightText
        ? 'bg-purple-500/30 text-purple-100 border-purple-300/40'
        : 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30';
    }
    if (session?.origin === 'live') {
      return useLightText
        ? 'bg-rose-500/35 text-rose-100 border-rose-300/40'
        : 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30';
    }
    if (session?.sourceKind === 'local') {
      return useLightText
        ? 'bg-amber-500/30 text-amber-100 border-amber-300/40'
        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
    }
    return useLightText
      ? 'bg-sky-500/30 text-sky-100 border-sky-300/40'
      : 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30';
  }, [isQuark, session?.origin, session?.sourceKind, useLightText]);

  const audioTracks = useMemo(
    () => mpvState.tracks.filter((t) => t.trackType === 'audio'),
    [mpvState.tracks]
  );
  const subtitleTracks = useMemo(
    () => mpvState.tracks.filter((t) => t.trackType === 'sub'),
    [mpvState.tracks]
  );

  const handleToggleDanmaku = useCallback(() => {
    if (!session) return;
    const hasDm = Boolean(danmakuInfo);
    if (danmakuStatus === 'matching') {
      setIsEpisodeSelectorCollapsed(false);
      setRightTab('danmaku');
      showToast('正在匹配并拉取弹幕，请稍候...', 'info');
      return;
    }
    if (!hasDm) {
      setIsEpisodeSelectorCollapsed(false);
      setRightTab('danmaku');
      void autoMatchDanmaku(session, episodeIndex, { interactive: true });
      return;
    }
    void api.mpvSetDanmakuVisible(!mpvState.danmakuVisible);
  }, [
    autoMatchDanmaku,
    danmakuInfo,
    danmakuStatus,
    episodeIndex,
    mpvState.danmakuVisible,
    session,
    showToast,
  ]);

  const handleCopyStreamUrl = useCallback(async () => {
    const url =
      streamUrl ||
      currentEpisode?.url ||
      (isQuark && proxyPort > 0
        ? buildLocalStreamUrl(
            proxyPort,
            sessionId,
            episodeIndex,
            activeQuality || undefined,
            currentEpisode?.rawFid
          )
        : '');
    if (!url) {
      showToast('播放流地址尚未就绪', 'info');
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast('播放流链接已复制到剪贴板', 'success');
    } catch {
      showToast('复制失败，请手动重试', 'error');
    }
  }, [
    activeQuality,
    currentEpisode?.rawFid,
    currentEpisode?.url,
    episodeIndex,
    isQuark,
    proxyPort,
    sessionId,
    showToast,
    streamUrl,
  ]);

  if (loadingSession) {
    return (
      <div className="py-36 flex flex-col items-center justify-center gap-3 text-gray-500 dark:text-gray-300">
        <Loader2 className="w-8 h-8 animate-spin text-brand-500" />
        <p className="text-sm">正在解析播放会话...</p>
      </div>
    );
  }

  if (sessionError || !session) {
    return (
      <div className="py-28 max-w-md mx-auto text-center space-y-4 px-4">
        <p className="text-base font-bold text-red-500">无法打开播放会话</p>
        <p className="text-xs text-gray-500 dark:text-gray-400">{sessionError || '会话不存在'}</p>
        <div className="flex items-center justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setQuickPlayOpen(true)}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
          >
            打开链接播放
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'library', tab: 'history' })}
            className="px-4 py-2 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
          >
            查看历史记录
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative z-10 ${
        isImmersive
          ? 'h-screen overflow-hidden'
          : 'flex flex-col gap-3 py-4 px-5 lg:px-[3rem] 2xl:px-20 pb-14'
      }`}
    >
      {/* Row 1: MoonTVPlus Title Line (`影片标题 > 第 X 集`) */}
      <div
        className={
          isImmersive
            ? 'hidden'
            : `py-1 pr-44 sm:pr-52 ${canGoBack ? 'pl-8 lg:pl-2' : ''}`
        }
      >
        <h1
          className={`text-xl font-semibold flex items-center gap-2 flex-wrap ${
            useLightText ? 'text-white drop-shadow-sm' : 'text-gray-900 dark:text-gray-100'
          }`}
        >
          <span className="min-w-0">
            {displayTitle}
            {episodeLabel && (
              <span
                className={
                  useLightText
                    ? 'text-white/80 font-normal'
                    : hasLightBackdrop
                      ? 'text-gray-700 font-normal'
                      : 'text-gray-500 dark:text-gray-400 font-normal'
                }
              >
                {` > ${episodeLabel}`}
              </span>
            )}
          </span>

          {tmdbDetail?.status && totalEpisodes > 1 && (
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                tmdbDetail.status === 'Ended'
                  ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
                  : 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300'
              }`}
            >
              {tmdbDetail.status === 'Ended' ? '已完结' : '连载中'}
            </span>
          )}

          <span
            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${sourceBadgeCls}`}
          >
            {sourceLabel}
          </span>

          {activeLine && session.lines.length > 1 && (
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${
                useLightText
                  ? 'bg-white/15 text-white border-white/25'
                  : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700'
              }`}
            >
              {activeLine.name}
            </span>
          )}

          {scrapingTmdb && (
            <span className="inline-flex items-center gap-1 text-xs font-normal text-brand-600 dark:text-brand-400">
              <Sparkles className="w-3.5 h-3.5 animate-pulse" />
              <span>刮削信息中...</span>
            </span>
          )}
        </h1>
      </div>

      {/* Row 2: Collapse Toggle + Main 4-Column Grid (Player 3/4 + EpisodeSelector 1/4) */}
      <div className={isImmersive ? '' : 'space-y-2'}>
        {/* Right-aligned Episode Panel Collapse Control (MoonTVPlus style) */}
        <div className={isImmersive ? 'hidden' : 'hidden lg:flex justify-end'}>
          <button
            type="button"
            onClick={() => setIsEpisodeSelectorCollapsed((v) => !v)}
            className={`group relative flex items-center space-x-1.5 px-3 py-1.5 rounded-full border shadow-sm hover:shadow-md transition-all duration-200 ${
              useLightText
                ? 'bg-black/55 hover:bg-black/70 border-white/20 text-white/90'
                : 'bg-white/90 hover:bg-white dark:bg-gray-800/90 dark:hover:bg-gray-800 border-gray-200/60 dark:border-gray-700/50 text-gray-600 dark:text-gray-300'
            }`}
            title={isEpisodeSelectorCollapsed ? '显示选集面板' : '隐藏选集面板'}
          >
            <ChevronRight
              className={`w-3.5 h-3.5 transition-transform duration-200 ${
                useLightText ? 'text-white/75' : 'text-gray-500 dark:text-gray-400'
              } ${
                isEpisodeSelectorCollapsed ? 'rotate-180' : 'rotate-0'
              }`}
            />
            <span className="text-xs font-medium">
              {isEpisodeSelectorCollapsed ? '显示' : '隐藏'}
            </span>
            <div
              className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full transition-all duration-200 ${
                isEpisodeSelectorCollapsed ? 'bg-orange-400' : 'bg-green-400'
              }`}
            />
          </button>
        </div>

        {/* Main 3:1 Grid */}
        <div
          className={
            isImmersive
              ? ''
              : `grid gap-4 lg:h-[500px] xl:h-[650px] 2xl:h-[750px] transition-all duration-300 ease-in-out ${
                  isEpisodeSelectorCollapsed ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-4'
                }`
          }
        >
          {/* LEFT: Embedded 4K Player + Compact MoonTVPlus Action Toolbar */}
          <div
            className={
              isImmersive
                ? ''
                : `transition-all duration-300 ease-in-out rounded-xl flex flex-col min-w-0 ${
                    isEpisodeSelectorCollapsed ? 'col-span-1' : 'md:col-span-3'
                  }`
            }
          >
            {/* Video Player Container (transparent punch-through when libmpv is active) */}
            <div
              className={
                isImmersive
                  ? ''
                  : 'relative w-full h-[320px] sm:h-[400px] lg:flex-1 lg:min-h-0'
              }
            >
              <EmbeddedPlayerOverlay
                title={displayTitle}
                episodeLabel={episodeLabel}
                posterUrl={posterUrl}
                backdropUrl={backdropUrl}
                isCurrentMpv={isCurrentMpv}
                launching={launching}
                errorMessage={visibleMpvError}
                qualities={qualities}
                activeQuality={activeQuality}
                audioTracks={audioTracks}
                subtitleTracks={subtitleTracks}
                shareSubtitles={overlaySubtitles}
                currentFileFid={currentEpisode?.id}
                loadingSubFid={loadingSubId}
                danmakuInfo={danmakuInfo}
                danmakuStatus={danmakuStatus}
                hasPrev={episodeIndex > 0}
                hasNext={episodeIndex < totalEpisodes - 1}
                shortcutsDisabled={quickPlayOpen || (showShortcutDialog && !isImmersive)}
                layoutSignal={`${sidebarCollapsed}:${isEpisodeSelectorCollapsed}`}
                isFullscreen={isSystemFullscreen}
                onFullscreenChange={setIsSystemFullscreen}
                isWebFullscreen={isWebFullscreen}
                onToggleWebFullscreen={() => setIsWebFullscreen((v) => !v)}
                onStartPlay={() =>
                  void startEpisode(episodeIndex, {
                    quality: isQuark ? activeQuality || undefined : undefined,
                    startSec: isCurrentMpv
                      ? getMpvStateSnapshot().timePos
                      : initialMeta?.initialPositionSec ?? 0,
                  })
                }
                onSelectQuality={(qName) =>
                  void startEpisode(episodeIndex, {
                    quality: qName,
                    startSec: isCurrentMpv ? getMpvStateSnapshot().timePos : 0,
                  })
                }
                onPrevEpisode={() =>
                  void startEpisode(episodeIndex - 1, {
                    quality: isQuark ? activeQuality || undefined : undefined,
                  })
                }
                onNextEpisode={() =>
                  void startEpisode(episodeIndex + 1, {
                    quality: isQuark ? activeQuality || undefined : undefined,
                  })
                }
                onToggleDanmaku={handleToggleDanmaku}
                onDanmakuLoaded={handleDanmakuLoaded}
                onLoadShareSubtitle={(sub) => {
                  const found = session.subtitles.find(
                    (s) => s.shareFid === sub.fid || s.id === sub.fid
                  );
                  if (found) void handleLoadExternalSub(found);
                }}
                streamUrl={streamUrl}
                isLive={session.origin === 'live'}
                skipConfig={skipConfig}
                onUpdateSkipConfig={handleUpdateSkipConfig}
                heatmap={heatmapData}
              />
            </div>

            {/* Compact MoonTVPlus-style Bottom Action Toolbar */}
            <div className={isImmersive ? 'hidden' : 'mt-3 lg:flex-shrink-0'}>
              <div
                className={`rounded-lg px-2.5 py-2 border overflow-x-auto scrollbar-hide ${
                  useLightText
                    ? 'bg-black/60 border-white/20 text-white'
                    : 'bg-white/90 dark:bg-gray-800/90 border-gray-200/60 dark:border-gray-700/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-nowrap lg:flex-wrap">
                  {/* Left: Compact Local Multi-Thread Proxy Telemetry */}
                  <PlayProxyThroughputStrip
                    useLightText={useLightText}
                    onClearCache={() => {
                      void api.clearProxyCache().then(() => {
                        showToast('已清空本地代理分片缓存', 'info');
                      });
                    }}
                  />

                  {/* Right: Compact action buttons (embedded playback only) */}
                  <div className="flex items-center gap-1.5 flex-nowrap flex-shrink-0">
                    {/* Copy Stream URL */}
                    <button
                      type="button"
                      onClick={() => void handleCopyStreamUrl()}
                      title="复制本地代理流链接"
                      className="group flex items-center justify-center gap-1 h-8 px-2 bg-blue-500 hover:bg-blue-600 text-white text-xs font-medium rounded-md transition-all duration-200 shadow-sm border border-blue-400"
                    >
                      <Copy className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="hidden lg:inline max-w-0 group-hover:max-w-[90px] overflow-hidden whitespace-nowrap transition-all duration-200">
                        复制链接
                      </span>
                    </button>

                    {/* Keyboard Shortcuts Dialog */}
                    <button
                      type="button"
                      onClick={() => setShowShortcutDialog(true)}
                      title="快捷键说明"
                      className={`group flex items-center justify-center gap-1 h-8 px-2 text-xs font-medium rounded-md transition-all duration-200 shadow-sm border ${
                        useLightText
                          ? 'bg-white/12 hover:bg-white/22 text-white border-white/20'
                          : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-gray-100 border-gray-200/90 dark:border-gray-600'
                      }`}
                    >
                      <Keyboard className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="hidden lg:inline max-w-0 group-hover:max-w-[72px] overflow-hidden whitespace-nowrap transition-all duration-200">
                        快捷键
                      </span>
                    </button>

                    {session.origin !== 'live' && (
                      <button
                        type="button"
                        onClick={() => setDownloadModalOpen(true)}
                        title="批量离线缓存剧集（支持断网无感播放）"
                        className={`flex items-center gap-1 h-8 px-2 bg-brand-600/15 hover:bg-brand-600/25 text-xs font-medium rounded-md transition-colors shadow-sm border border-brand-500/35 ${
                          useLightText ? 'text-brand-300' : 'text-brand-700 dark:text-brand-300'
                        }`}
                      >
                        <Download className="w-3 h-3" />
                        <span className="hidden xl:inline">离线下载</span>
                      </button>
                    )}

                    {/* Auto Next Episode Toggle Pill (matching MoonTVPlus active pill style) */}
                    {totalEpisodes > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          void updateSettings(
                            {
                              ...settings,
                              mpv: {
                                ...settings.mpv,
                                autoNextEpisode: !settings.mpv.autoNextEpisode,
                              },
                            },
                            true
                          )
                        }
                        title={
                          settings.mpv.autoNextEpisode
                            ? '自动连播已开启'
                            : '自动连播已关闭'
                        }
                        className={`flex items-center gap-1 h-8 px-2.5 rounded-md text-xs font-medium transition-all duration-200 shadow-sm border ${
                          settings.mpv.autoNextEpisode
                            ? 'bg-gradient-to-r from-brand-500 to-brand2-500 hover:from-brand-600 hover:to-brand2-600 text-white border-brand-400/80'
                            : useLightText
                              ? 'bg-white/12 hover:bg-white/22 text-white/90 border-white/20'
                              : 'bg-white hover:bg-gray-100 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 border-gray-300 dark:border-gray-600'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span className="whitespace-nowrap">自动连播</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT: MoonTVPlus EpisodeSelector Panel (选集 | 换源 | 弹幕) */}
          <div
            className={
              isImmersive
                ? 'hidden'
                : `relative z-10 h-[380px] lg:h-full md:overflow-hidden transition-all duration-300 ease-in-out ${
                    isEpisodeSelectorCollapsed
                      ? 'md:col-span-1 lg:hidden lg:opacity-0 lg:scale-95'
                      : 'md:col-span-1 lg:opacity-100 lg:scale-100'
                  }`
            }
          >
            <EpisodeSelectorPanel
              session={sessionForSelector || session}
              activeLineId={activeLineId}
              onSelectLine={handleSelectLine}
              episodeIndex={episodeIndex}
              activeTab={rightTab}
              onTabChange={setRightTab}
              onSelectEpisode={(idx) =>
                void startEpisode(idx, {
                  quality: isQuark ? activeQuality || undefined : undefined,
                })
              }
              displayTitle={displayTitle}
              meta={meta}
              isCurrentMpv={isCurrentMpv}
              useLightTextOnBackdrop={useLightText}
              danmakuStatus={danmakuStatus}
              danmakuNote={danmakuNote}
              danmakuInfo={danmakuInfo}
              onDanmakuLoaded={handleDanmakuLoaded}
              loadingSubId={loadingSubId}
              onLoadExternalSub={(sub) => void handleLoadExternalSub(sub)}
              filterConfig={epFilterConfig}
              onSaveFilterConfig={handleSaveEpisodeFilterConfig}
              episodeProgress={episodeProgress}
              episodeTitleCorrection={epCorrection}
              offlineEpisodeIndices={offlineIndices}
              onSwitchSession={(nextSess, preservePosSec, lineId) => {
                putUnifiedSession(nextSess);
                const nextLineId = lineId || nextSess.activeLineId;
                const nextEps = getActiveEpisodes(nextSess, nextLineId);
                const mappedIdx = findEpisodeIndexInList(nextEps, {
                  episodeNumber: currentEpisode?.episode,
                  seasonNumber: currentEpisode?.season,
                  fallbackIndex: episodeIndex,
                });
                const livePos = isCurrentMpv ? getMpvStateSnapshot().timePos : 0;
                const candidatePos = preservePosSec > 3 ? preservePosSec : livePos;
                const savedPos =
                  episodeProgress[String(episodeIndex)]?.positionSec ??
                  meta.initialPositionSec ??
                  0;
                const effectivePos = candidatePos > 3 ? candidatePos : savedPos;
                navigate({
                  name: 'play',
                  sessionId: nextSess.id,
                  session: nextSess,
                  meta: {
                    ...meta,
                    title: displayTitle,
                    sourceKind: nextSess.sourceKind,
                    sourceKey: nextSess.sourceKey,
                    initialLineId: nextLineId,
                    initialEpisodeIndex: mappedIdx,
                    initialPositionSec: effectivePos > 3 ? effectivePos : 0,
                    inheritedProgressJson:
                      Object.keys(episodeProgress).length > 0
                        ? JSON.stringify(episodeProgress)
                        : meta.inheritedProgressJson,
                    autoStart: true,
                  },
                });
              }}
            />
          </div>
        </div>
      </div>

      {/* Row 3: MoonTVPlus Detail Showcase (Poster Left 1/6 + Info Right 5/6) */}
      <div
        className={
          isImmersive ? 'hidden' : 'grid grid-cols-1 md:grid-cols-5 lg:grid-cols-6 gap-4 mt-2'
        }
      >
        {/* Text & Metadata Column */}
        <div className="md:col-span-4 lg:col-span-5">
          <div className="py-4 px-1 md:p-6 flex flex-col min-h-0">
            {/* Big Title + Action Icons + 5-Star Rating */}
            <h2
              className={`text-2xl sm:text-3xl font-bold mb-2.5 tracking-wide flex items-center flex-wrap gap-3 ${
                useLightText ? 'text-white' : 'text-gray-900 dark:text-gray-100'
              }`}
            >
              <span>{displayTitle}</span>

              {/* Favorite Heart Icon */}
              <button
                type="button"
                onClick={() =>
                  void toggleFavorite({
                    key: favKey,
                    itemType: isQuark ? 'quark' : session.sourceKind,
                    title: displayTitle,
                    poster: meta.poster || session.poster || tmdbDetail?.posterPath || '',
                    year,
                    voteAverage,
                    mediaType: meta.mediaType || session.mediaType || tmdbDetail?.mediaType || null,
                    tmdbId: meta.tmdbId ?? session.tmdbId ?? tmdbDetail?.id ?? null,
                    shareUrl: session.shareUrl || currentEpisode?.url || null,
                    passcode: session.passcode || null,
                    totalEpisodes,
                    source: session.sourceKind,
                    sourceName: session.sourceName,
                    origin: session.origin,
                    searchTitle: meta.searchTitle || session.searchTitle || displayTitle,
                    vodRemarks: session.vodRemarks || '',
                  })
                }
                title={isFav ? '取消收藏' : '收藏此资源'}
                className="flex-shrink-0 hover:scale-110 transition-transform"
              >
                <Heart
                  className={`w-6 h-6 ${
                    isFav
                      ? 'fill-rose-500 text-rose-500'
                      : useLightText
                        ? 'text-white/80 hover:text-rose-400'
                        : hasLightBackdrop
                          ? 'text-gray-700 hover:text-rose-500'
                          : 'text-gray-500 dark:text-gray-300 hover:text-rose-500'
                  }`}
                />
              </button>

              {/* Quick PanSou Switch Source Icon */}
              <button
                type="button"
                onClick={() => {
                  setIsEpisodeSelectorCollapsed(false);
                  setRightTab('sources');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                title="搜索更多夸克网盘资源（换源）"
                className="flex-shrink-0 hover:opacity-80 transition-opacity"
              >
                <Cloud
                  className={`w-6 h-6 ${
                    useLightText
                      ? 'text-white/80'
                      : hasLightBackdrop
                        ? 'text-gray-700'
                        : 'text-gray-600 dark:text-gray-300'
                  }`}
                />
              </button>

              {/* 5-Star TMDB Rating (MoonTVPlus style) */}
              {voteAverage > 0 && (
                <div className="flex items-center gap-2 text-base font-normal">
                  <div className="flex items-center gap-0.5">
                    {[1, 2, 3, 4, 5].map((star) => {
                      const starValue = voteAverage / 2;
                      const isFull = star <= Math.floor(starValue);
                      const isHalf =
                        !isFull && star <= Math.ceil(starValue) && starValue % 1 >= 0.25;
                      return (
                        <div key={star} className="relative w-5 h-5">
                          <svg
                            className={`w-5 h-5 ${
                              isFull
                                ? 'text-yellow-400 fill-yellow-400'
                                : 'text-gray-300/60 dark:text-gray-600 fill-gray-300/60 dark:fill-gray-600'
                            }`}
                            viewBox="0 0 24 24"
                          >
                            <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
                          </svg>
                          {isHalf && (
                            <svg
                              className="absolute inset-0 w-5 h-5 text-yellow-400 fill-yellow-400"
                              viewBox="0 0 24 24"
                              style={{ clipPath: 'inset(0 50% 0 0)' }}
                            >
                              <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
                            </svg>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <span
                    className={`font-semibold ${
                      useLightText ? 'text-white' : 'text-gray-700 dark:text-gray-200'
                    }`}
                  >
                    {voteAverage.toFixed(1)}
                  </span>
                  {voteCount > 0 && (
                    <span
                      className={`text-sm ${
                        useLightText
                          ? 'text-white/75'
                          : hasLightBackdrop
                            ? 'text-gray-700'
                            : 'text-gray-500 dark:text-gray-400'
                      }`}
                    >
                      ({voteCount.toLocaleString()}人评价)
                    </span>
                  )}
                </div>
              )}
            </h2>

            {/* Key Info Row */}
            <div
              className={`flex flex-wrap items-center gap-3 text-sm sm:text-base mb-3 opacity-90 ${
                useLightText
                  ? 'text-white'
                  : hasLightBackdrop
                    ? 'text-gray-800'
                    : 'text-gray-700 dark:text-gray-300'
              }`}
            >
              <span className="text-brand-500 dark:text-brand-400 font-semibold">{mediaLabel}</span>
              {year && <span>{year}</span>}
              {tmdbDetail?.runtime ? <span>{tmdbDetail.runtime} 分钟</span> : null}

              {/* Source pill with MoonTVPlus-style hover technical tooltip */}
              <span className="relative group cursor-help border border-brand-500/70 px-2 py-[1px] rounded text-sm">
                {sourceLabel} · {activeQuality || (isQuark ? '原画' : '直链')}
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 px-3 py-2 bg-gray-900/95 text-white text-xs rounded-lg shadow-xl border border-white/15 opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 whitespace-nowrap z-50 pointer-events-none space-y-0.5 font-mono">
                  {mpvState.videoParams.width && mpvState.videoParams.height && isCurrentMpv && (
                    <div>
                      分辨率: {mpvState.videoParams.width}×{mpvState.videoParams.height}
                    </div>
                  )}
                  {mpvState.videoParams.videoCodec && isCurrentMpv && (
                    <div>编码: {mpvState.videoParams.videoCodec}</div>
                  )}
                  {mpvState.videoParams.hwdecCurrent && isCurrentMpv && (
                    <div>硬解: {mpvState.videoParams.hwdecCurrent}</div>
                  )}
                  <div>渲染: 内嵌播放</div>
                  <PlayProxyTechStats />
                </div>
              </span>

              {tmdbDetail?.genres?.slice(0, 4).map((g) => (
                <span
                  key={g.id}
                  className={`text-xs px-2 py-0.5 rounded-full ${
                    useLightText
                      ? 'bg-white/15 text-white/90'
                      : 'bg-gray-200/70 dark:bg-gray-800 text-gray-700 dark:text-gray-300'
                  }`}
                >
                  {g.name}
                </span>
              ))}
              {!tmdbDetail?.genres?.length &&
                doubanDetail?.genres?.slice(0, 4).map((g) => (
                  <span
                    key={g}
                    className={`text-xs px-2 py-0.5 rounded-full ${
                      useLightText
                        ? 'bg-white/15 text-white/90'
                        : 'bg-gray-200/70 dark:bg-gray-800 text-gray-700 dark:text-gray-300'
                    }`}
                  >
                    {g}
                  </span>
                ))}
              {correction && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-brand-500/15 text-brand-700 dark:text-brand-300 border border-brand-500/35">
                  已手动纠错
                </span>
              )}
            </div>

            {/* Phase 2 Metadata Quick Actions (T2.7) */}
            {session.origin !== 'live' && (
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <button
                  type="button"
                  onClick={() => void openTrailers()}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                    useLightText
                      ? 'bg-white/10 hover:bg-white/20 text-white border-white/20'
                      : 'bg-white/85 hover:bg-white dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border-gray-200/80 dark:border-gray-700 shadow-sm'
                  }`}
                >
                  <Film className="w-3.5 h-3.5 text-brand-600 dark:text-brand-400" />
                  <span>预告片</span>
                </button>
                <button
                  type="button"
                  onClick={() => void openStillsGallery()}
                  disabled={stillsLoading}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors disabled:opacity-60 ${
                    useLightText
                      ? 'bg-white/10 hover:bg-white/20 text-white border-white/20'
                      : 'bg-white/85 hover:bg-white dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border-gray-200/80 dark:border-gray-700 shadow-sm'
                  }`}
                >
                  {stillsLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ImageIcon className="w-3.5 h-3.5 text-brand-600 dark:text-brand-400" />
                  )}
                  <span>剧照画廊</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCorrectOpen(true)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                    useLightText
                      ? 'bg-white/10 hover:bg-white/20 text-white border-white/20'
                      : 'bg-white/85 hover:bg-white dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border-gray-200/80 dark:border-gray-700 shadow-sm'
                  }`}
                >
                  <Wand2 className="w-3.5 h-3.5 text-brand-600 dark:text-brand-400" />
                  <span>{correction ? '修改刮削纠错' : '元数据纠错'}</span>
                </button>
                {totalEpisodes > 1 && (
                  <button
                    type="button"
                    onClick={() => setEpCorrectOpen(true)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                      useLightText
                        ? 'bg-white/10 hover:bg-white/20 text-white border-white/20'
                        : 'bg-white/85 hover:bg-white dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border-gray-200/80 dark:border-gray-700 shadow-sm'
                    }`}
                  >
                    <ListOrdered className="w-3.5 h-3.5 text-brand-600 dark:text-brand-400" />
                    <span>
                      {epCorrection && Object.keys(epCorrection.titles).length > 0
                        ? `分集标题 (${Object.keys(epCorrection.titles).length})`
                        : '集数标题纠错'}
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Active Filename / URL & Quality Tags */}
            {currentEpisode && (
              <div
                className={`flex items-center gap-2 flex-wrap text-xs mb-3 ${
                  useLightText
                    ? 'text-white/75'
                    : hasLightBackdrop
                      ? 'text-gray-700'
                      : 'text-gray-500 dark:text-gray-400'
                }`}
              >
                <span className="font-mono break-all">
                  {currentEpisode.name}
                  {currentEpisode.size != null && currentEpisode.size > 0
                    ? ` · ${formatBytes(currentEpisode.size)}`
                    : ''}
                </span>
                {currentEpisode.qualityTags.map((tag) => (
                  <span
                    key={tag}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                      useLightText
                        ? 'bg-green-500/25 text-green-200 border-green-400/35'
                        : 'bg-green-500/15 text-green-700 dark:text-green-300 border-green-500/30'
                    }`}
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}

            {/* Overview / Synopsis */}
            {overview && (
              <div
                className={`text-sm sm:text-base leading-relaxed opacity-90 max-w-4xl ${
                  useLightText
                    ? 'text-white/95'
                    : hasLightBackdrop
                      ? 'text-gray-800'
                      : 'text-gray-700 dark:text-gray-300'
                }`}
                style={{ whiteSpace: 'pre-line' }}
              >
                {overview}
              </div>
            )}
          </div>
        </div>

        {/* Cover Poster Column (left on md+, matching MoonTVPlus `md:order-first`) */}
        <div className="hidden md:block md:col-span-1 md:order-first">
          <div className="pl-0 py-4 pr-2 lg:pr-4 max-w-sm mx-auto">
            <div className="relative bg-gray-300/60 dark:bg-gray-700/60 aspect-[2/3] flex items-center justify-center rounded-xl overflow-hidden shadow-xl ring-1 ring-white/15">
              {posterUrl ? (
                <img
                  src={posterUrl}
                  alt={displayTitle}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="flex flex-col items-center justify-center text-gray-400 gap-2">
                  {isQuark ? (
                    <Cloud className="w-12 h-12 opacity-75" />
                  ) : (
                    <Tv className="w-12 h-12 opacity-75" />
                  )}
                  <span className="text-xs">{sourceLabel}</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Row 4: Douban Short Comments (T2.8 - auto-hidden & zero requests when disabled) */}
      {!isImmersive && session.origin !== 'live' && displayTitle && displayTitle !== 'PrismPlay 播放' && (
        <div className="mt-6">
          <DoubanComments
            doubanId={correction?.doubanId || undefined}
            mediaType={totalEpisodes > 1 ? 'tv' : effectiveMediaType}
            titleHint={displayTitle}
            lightText={useLightText}
          />
        </div>
      )}

      {/* Row 5: Multi-Source Smart Recommendations (T2.7 - Douban / TMDB / Mixed) */}
      {!isImmersive && session.origin !== 'live' && displayTitle && displayTitle !== 'PrismPlay 播放' && (
        <div className={`mt-6 ${useLightText ? 'text-white' : ''}`}>
          <SmartRecommendations
            title={displayTitle}
            doubanId={correction?.doubanId || undefined}
            tmdbId={effectiveTmdbId}
            mediaType={totalEpisodes > 1 ? 'tv' : effectiveMediaType}
            year={year}
            lightText={useLightText}
          />
        </div>
      )}

      {/* Phase 2 Detail Modals (T2.7) */}
      <ImageViewer
        images={viewerImages}
        index={viewerIndex}
        onClose={() => setViewerIndex(null)}
        onIndexChange={setViewerIndex}
      />

      <TrailerPickerDialog
        open={trailerOpen}
        title={displayTitle}
        tmdbVideos={tmdbVideos}
        doubanTrailers={doubanDetail?.trailers || []}
        loading={trailerLoading}
        error={trailerError}
        onRetry={() => {
          setTmdbVideos([]);
          void openTrailers();
        }}
        onClose={() => setTrailerOpen(false)}
      />

      <CorrectDialog
        open={correctOpen}
        correctionKey={playCorrectionKey}
        currentTitle={displayTitle}
        currentYear={year}
        currentEpisodeCount={totalEpisodes > 1 ? totalEpisodes : undefined}
        currentMediaType={totalEpisodes > 1 ? 'tv' : effectiveMediaType}
        existing={correction}
        onSaved={(next) => {
          setCorrection(next);
          setTmdbVideos([]);
          setViewerImages([]);
        }}
        onClose={() => setCorrectOpen(false)}
      />

      <EpisodeTitleCorrectDialog
        open={epCorrectOpen}
        correctionKey={playEpCorrectionKey}
        videoTitle={displayTitle}
        episodes={activeEpisodes.map((ep, idx) => ({
          index: ep.episode != null ? ep.episode : idx + 1,
          label: ep.displayTitle || ep.name || `第 ${idx + 1} 集`,
        }))}
        defaultTmdbId={effectiveTmdbId}
        defaultSeason={correction?.seasonNumber ?? 1}
        existing={epCorrection}
        onSaved={setEpCorrection}
        onClose={() => setEpCorrectOpen(false)}
      />

      {session && (
        <DownloadEpisodeSelector
          open={downloadModalOpen}
          onClose={() => setDownloadModalOpen(false)}
          session={session}
          activeLineId={activeLineId}
          displayTitle={displayTitle}
          poster={posterUrl}
          currentEpisodeIndex={episodeIndex}
          offlineIndices={offlineIndices}
          onEnqueued={() => {
            void api
              .downloadGetOfflineMap(sessionId)
              .then((list) => {
                const m: Record<number, string> = {};
                for (const it of list) m[it.episodeIndex] = it.outputPath;
                setOfflineMap(m);
              })
              .catch(() => {});
          }}
        />
      )}

      {/* Keyboard Shortcuts Modal (MoonTVPlus style) */}
      <Modal
        open={showShortcutDialog && !isImmersive}
        onClose={() => setShowShortcutDialog(false)}
        panelClassName="max-w-md overflow-hidden"
        ariaLabel="播放器快捷键"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-gray-200 dark:border-gray-800 bg-gradient-to-r from-brand-500/10 to-brand-500/10">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Keyboard className="w-4 h-4 text-brand-500" />
            <span>播放器快捷键</span>
          </div>
          <button
            type="button"
            onClick={() => setShowShortcutDialog(false)}
            className="p-1 rounded-lg text-gray-500 hover:bg-gray-200/70 dark:hover:bg-gray-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 divide-y divide-gray-100 dark:divide-gray-800 text-xs">
          {buildShortcutItems({
            seekStepSeconds: settings.mpv.seekStepSeconds,
            quickForwardSeconds: settings.mpv.quickForwardSeconds,
            longPressSpeed: settings.mpv.longPressSpeed,
          }).map((item) => (
            <div key={item.keys} className="py-2 flex items-center justify-between gap-3">
              <span className="text-gray-600 dark:text-gray-300">{item.desc}</span>
              <kbd className="px-2 py-0.5 rounded bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 font-mono text-[11px] text-gray-800 dark:text-gray-200">
                {item.keys}
              </kbd>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
};
