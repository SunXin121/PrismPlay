import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Calendar,
  Heart,
  Loader2,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Tv,
} from 'lucide-react';
import { EmbeddedPlayerOverlay } from '@/components/EmbeddedPlayerOverlay';
import { Select } from '@/components/Select';
import { useImmersivePlayer } from '@/hooks/useImmersivePlayer';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatSpeed } from '@/lib/format';
import { buildLivePlayRecord } from '@/lib/playRecordService';
import { useApp, useMpvDiscreteState } from '@/store/appStore';
import type {
  EpgChannelSchedule,
  IptvAggregatedChannel,
  IptvChannelsPayload,
  IptvLineProbeResult,
  IptvSourceRecord,
} from '@/types';

interface LivePageProps {
  initialSourceKey?: string;
  initialChannelKey?: string;
}

const CHANNEL_ROW_HEIGHT = 48;
const CHANNEL_OVERSCAN = 8;

const VirtualChannelList: React.FC<{
  channels: IptvAggregatedChannel[];
  activeKey: string | undefined;
  favoriteKeys: Set<string>;
  onSelect: (ch: IptvAggregatedChannel) => void;
}> = React.memo(({ channels, activeKey, favoriteKeys, onSelect }) => {
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [scrollState, setScrollState] = useState({ scrollTop: 0, viewportH: 640 });

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const sync = () => {
      const st = el.scrollTop;
      const vh = el.clientHeight || 640;
      setScrollState((prev) =>
        Math.abs(prev.scrollTop - st) < 16 && prev.viewportH === vh
          ? prev
          : { scrollTop: st, viewportH: vh }
      );
    };
    sync();
    el.addEventListener('scroll', sync, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(sync);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', sync);
      ro?.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (el) {
      el.scrollTop = 0;
      setScrollState((prev) => (prev.scrollTop === 0 ? prev : { ...prev, scrollTop: 0 }));
    }
  }, [channels]);

  const total = channels.length;
  const shouldVirtualize = total > 60;
  const startIdx = shouldVirtualize
    ? Math.max(0, Math.floor(scrollState.scrollTop / CHANNEL_ROW_HEIGHT) - CHANNEL_OVERSCAN)
    : 0;
  const endIdx = shouldVirtualize
    ? Math.min(
        total,
        Math.ceil((scrollState.scrollTop + scrollState.viewportH) / CHANNEL_ROW_HEIGHT) +
          CHANNEL_OVERSCAN
      )
    : total;
  const topPad = startIdx * CHANNEL_ROW_HEIGHT;
  const bottomPad = Math.max(0, (total - endIdx) * CHANNEL_ROW_HEIGHT);
  const slice = shouldVirtualize ? channels.slice(startIdx, endIdx) : channels;

  return (
    <div ref={scrollerRef} className="flex-1 overflow-y-auto pr-0.5 min-h-[260px]">
      {topPad > 0 && <div style={{ height: topPad }} />}
      <div className="space-y-1">
        {slice.map((ch) => {
          const isCurrent = activeKey === ch.key;
          const faved = favoriteKeys.has(`live:${ch.key}`);
          return (
            <button
              key={ch.key}
              type="button"
              onClick={() => onSelect(ch)}
              className={`w-full h-11 flex items-center gap-2.5 px-2.5 rounded-xl text-left text-xs transition-colors ${
                isCurrent
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 ring-1 ring-brand-500/35 font-semibold'
                  : 'hover:bg-gray-100 dark:hover:bg-gray-800/80 text-gray-700 dark:text-gray-200'
              }`}
            >
              {ch.logo ? (
                <img
                  src={ch.logo}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="w-7 h-7 rounded-md object-contain bg-gray-100 dark:bg-gray-800 flex-shrink-0"
                />
              ) : (
                <span className="w-7 h-7 rounded-md bg-gray-100 dark:bg-gray-800 flex items-center justify-center text-[10px] font-bold text-gray-400 flex-shrink-0">
                  TV
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate">{ch.name}</div>
                <div className="text-[10px] text-gray-400 truncate">
                  {ch.group}
                  {ch.lines.length > 1 ? ` · ${ch.lines.length} 线路` : ''}
                </div>
              </div>
              {faved && <Heart className="w-3 h-3 text-rose-500 fill-rose-500 flex-shrink-0" />}
            </button>
          );
        })}
      </div>
      {bottomPad > 0 && <div style={{ height: bottomPad }} />}
    </div>
  );
});

/** Phase 5 (T5.4): IPTV Live TV player page with multi-line aggregation, probe recommendation & EPG timeline. */
export const LivePage: React.FC<LivePageProps> = ({ initialSourceKey, initialChannelKey }) => {
  const {
    settings,
    favoriteKeys,
    toggleFavorite,
    refreshPlayRecords,
    navigate,
    sidebarCollapsed,
    setHideNavigation,
    showToast,
  } = useApp();
  const mpvState = useMpvDiscreteState();

  const [sources, setSources] = useState<IptvSourceRecord[]>([]);
  const [activeSourceKey, setActiveSourceKey] = useState<string>(initialSourceKey || '');
  const [payload, setPayload] = useState<IptvChannelsPayload | null>(null);
  const [loadingSources, setLoadingSources] = useState(true);
  const [loadingChannels, setLoadingChannels] = useState(false);
  const [activeGroup, setActiveGroup] = useState<string>('全部');
  const [search, setSearch] = useState('');
  const [activeChannel, setActiveChannel] = useState<IptvAggregatedChannel | null>(null);
  const [activeLineIdx, setActiveLineIdx] = useState(0);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [streamUrl, setStreamUrl] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isWebFullscreen, setIsWebFullscreen] = useState(false);
  const [probeMap, setProbeMap] = useState<Record<string, IptvLineProbeResult>>({});
  const [probing, setProbing] = useState(false);
  const [epg, setEpg] = useState<EpgChannelSchedule | null>(null);
  const [epgLoading, setEpgLoading] = useState(false);
  const [epgDate, setEpgDate] = useState(() => new Date().toISOString().slice(0, 10));
  const epgNowRef = useRef<HTMLDivElement | null>(null);

  const sessionId = activeChannel
    ? `live:${activeSourceKey}:${activeChannel.key}`
    : `live:${activeSourceKey}`;

  useImmersivePlayer({
    immersive: isFullscreen || isWebFullscreen,
    ownedSessionId: sessionId,
    activeMpvSessionId: mpvState.sessionId,
    setHideNavigation,
  });

  const loadSources = useCallback(async () => {
    if (!isTauriRuntime()) {
      setLoadingSources(false);
      return;
    }
    setLoadingSources(true);
    try {
      const list = (await api.iptvListSources()).filter((s) => s.enabled);
      setSources(list);
      if (list.length > 0) {
        setActiveSourceKey((prev) => {
          if (prev && list.some((s) => s.key === prev)) return prev;
          if (initialSourceKey && list.some((s) => s.key === initialSourceKey)) {
            return initialSourceKey;
          }
          return list[0].key;
        });
      }
    } catch (e) {
      showToast(getErrorMessage(e, '加载 IPTV 源失败'), 'error');
    } finally {
      setLoadingSources(false);
    }
  }, [initialSourceKey, showToast]);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  const loadChannels = useCallback(
    async (sourceKey: string, force = false) => {
      if (!sourceKey || !isTauriRuntime()) return;
      setLoadingChannels(true);
      try {
        const res = await api.iptvGetChannels(sourceKey, force);
        setPayload(res);
        setActiveGroup('全部');
        if (res.aggregated.length > 0) {
          const picked =
            (initialChannelKey && res.aggregated.find((c) => c.key === initialChannelKey)) ||
            res.aggregated[0];
          setActiveChannel(picked);
          setActiveLineIdx(0);
        } else {
          setActiveChannel(null);
        }
      } catch (e) {
        showToast(getErrorMessage(e, '加载频道列表失败'), 'error');
      } finally {
        setLoadingChannels(false);
      }
    },
    [initialChannelKey, showToast]
  );

  useEffect(() => {
    if (activeSourceKey) void loadChannels(activeSourceKey, false);
  }, [activeSourceKey, loadChannels]);

  const activeSource = useMemo(
    () => sources.find((s) => s.key === activeSourceKey) || null,
    [sources, activeSourceKey]
  );

  const playChannelLine = useCallback(
    async (ch: IptvAggregatedChannel, lineIdx: number) => {
      const line = ch.lines[lineIdx] || ch.lines[0];
      if (!line || !isTauriRuntime()) return;
      setActiveChannel(ch);
      setActiveLineIdx(lineIdx);
      setLaunching(true);
      setLaunchError(null);
      const sid = `live:${activeSourceKey}:${ch.key}`;
      try {
        const res = await api.iptvPlayChannel({
          url: line.url,
          channelName: ch.name,
          sourceKey: activeSourceKey,
          sessionId: sid,
          ua: activeSource?.ua || undefined,
          proxyMode: activeSource?.proxyMode || undefined,
        });
        setStreamUrl(res.streamUrl);
        if (res.fallbackNotice) {
          showToast(res.fallbackNotice, 'info');
        }
        if (settings.site.saveLivePlayRecords) {
          void api
            .savePlayRecord(
              buildLivePlayRecord({
                id: sid,
                title: ch.name,
                streamUrl: line.url,
                poster: ch.logo || '',
                lineName: line.label,
                totalLines: ch.lines.length,
                sourceKind: 'live',
                sourceName: activeSource?.name || 'IPTV',
              })
            )
            .then(() => refreshPlayRecords())
            .catch(() => {});
        }
      } catch (e) {
        const msg = getErrorMessage(e, '直播起播失败');
        setLaunchError(msg);
        showToast(msg, 'error');
      } finally {
        setLaunching(false);
      }
    },
    [activeSource, activeSourceKey, refreshPlayRecords, settings.site.saveLivePlayRecords, showToast]
  );

  // Load EPG whenever channel or date changes
  useEffect(() => {
    const epgUrl = payload?.epgUrl || activeSource?.epgUrl || '';
    if (!activeChannel || !epgUrl || !isTauriRuntime()) {
      setEpg(null);
      return;
    }
    let cancelled = false;
    setEpgLoading(true);
    api
      .iptvGetEpg({
        epgUrl,
        tvgId: activeChannel.tvgId,
        channelName: activeChannel.name,
        dateYmd: epgDate,
        force: false,
      })
      .then((res) => {
        if (!cancelled) setEpg(res);
      })
      .catch(() => {
        if (!cancelled) setEpg(null);
      })
      .finally(() => {
        if (!cancelled) setEpgLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeChannel, activeSource?.epgUrl, epgDate, payload?.epgUrl]);

  useEffect(() => {
    if (epg?.nowIndex != null && epgNowRef.current) {
      epgNowRef.current.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [epg?.nowIndex, epg?.channel]);

  const groups = useMemo(() => {
    const raw = payload?.groups || [];
    return ['全部', '收藏', ...raw];
  }, [payload?.groups]);

  const filteredChannels = useMemo(() => {
    const list = payload?.aggregated || [];
    const q = search.trim().toLowerCase();
    return list.filter((ch) => {
      if (activeGroup === '收藏') {
        if (!favoriteKeys.has(`live:${ch.key}`)) return false;
      } else if (activeGroup !== '全部' && ch.group !== activeGroup) {
        return false;
      }
      if (q && !ch.name.toLowerCase().includes(q) && !ch.group.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [payload?.aggregated, activeGroup, search, favoriteKeys]);

  const handleProbeLines = async () => {
    if (!activeChannel || activeChannel.lines.length === 0 || !isTauriRuntime()) return;
    setProbing(true);
    try {
      const results = await api.iptvProbeLines(
        activeChannel.lines.map((l) => l.url),
        activeSource?.ua || undefined
      );
      const next: Record<string, IptvLineProbeResult> = {};
      for (const r of results) next[r.url] = r;
      setProbeMap((prev) => ({ ...prev, ...next }));
      const best = results
        .filter((r) => r.ok)
        .sort((a, b) => a.firstByteMs - b.firstByteMs)[0];
      if (best) {
        const bestIdx = activeChannel.lines.findIndex((l) => l.url === best.url);
        showToast(
          `测速完成：推荐线路 ${bestIdx + 1} (${best.firstByteMs}ms · ${formatSpeed(best.speedBps)})`,
          'success'
        );
      } else {
        showToast('所有线路探测均不可达，可尝试切换代理模式或直接起播', 'info');
      }
    } catch (e) {
      showToast(getErrorMessage(e, '线路测速失败'), 'error');
    } finally {
      setProbing(false);
    }
  };

  if (!loadingSources && sources.length === 0) {
    return (
      <div className="py-24 max-w-lg mx-auto text-center space-y-4 animate-fade-in">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-brand-500/15 text-brand-500 flex items-center justify-center">
          <Radio className="w-7 h-7" />
        </div>
        <h1 className="text-2xl font-extrabold">电视直播</h1>
        <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400">
          尚未配置直播源
        </p>
        <button
          type="button"
          onClick={() => navigate({ name: 'settings', tab: 'live' })}
          className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-sm font-semibold bg-brand-600 hover:bg-brand-500 text-white"
        >
          <Settings className="w-4 h-4" />
          <span>前往设置</span>
        </button>
      </div>
    );
  }

  const activeFavKey = activeChannel ? `live:${activeChannel.key}` : '';
  const isFav = activeFavKey ? favoriteKeys.has(activeFavKey) : false;
  const activeChannelIdx = activeChannel
    ? filteredChannels.findIndex((c) => c.key === activeChannel.key)
    : -1;
  const isCurrentMpv = mpvState.running && mpvState.sessionId === sessionId;
  const visibleMpvError =
    launchError ||
    (mpvState.lastError && (!mpvState.sessionId || mpvState.sessionId === sessionId)
      ? mpvState.lastError
      : null);

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Top source switcher bar */}
      {!(isFullscreen || isWebFullscreen) && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl font-extrabold flex items-center gap-2">
              <Radio className="w-5 h-5 text-brand-500" />
              <span>电视直播</span>
            </h1>
            <Select
              size="sm"
              variant="subtle"
              fullWidth={false}
              value={activeSourceKey}
              onChange={(v) => setActiveSourceKey(v)}
              className="font-semibold min-w-[140px]"
              options={sources.map((s) => ({
                value: s.key,
                label: `${s.name} (${s.channelCount})`,
              }))}
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loadingChannels || !activeSourceKey}
              onClick={() => void loadChannels(activeSourceKey, true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingChannels ? 'animate-spin' : ''}`} />
              <span>刷新频道</span>
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'settings', tab: 'live' })}
              className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
              title="管理直播源"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main layout: Player + EPG on left, Channel sidebar on right */}
      <div className="grid grid-cols-1 xl:grid-cols-[1fr_340px] gap-4 items-start">
        <div className="space-y-3 min-w-0">
          {/* Video Player Container (transparent punch-through when libmpv is active) */}
          <div
            className={
              isFullscreen || isWebFullscreen ? '' : 'relative w-full aspect-video'
            }
          >
            <EmbeddedPlayerOverlay
              title={activeChannel?.name || '选择右侧频道开始播放'}
              episodeLabel={activeChannel?.lines[activeLineIdx]?.label}
              posterUrl={activeChannel?.logo}
              isCurrentMpv={isCurrentMpv}
              launching={launching}
              errorMessage={visibleMpvError}
              qualities={
                activeChannel?.lines.map((l, i) => ({
                  name: `线路 ${i + 1}`,
                  resolution: l.label,
                  url: l.url,
                  isDirect: true,
                  priority: 100 - i,
                })) || []
              }
              activeQuality={`线路 ${activeLineIdx + 1}`}
              audioTracks={mpvState.tracks.filter((t) => t.trackType === 'audio')}
              subtitleTracks={mpvState.tracks.filter((t) => t.trackType === 'sub')}
              shareSubtitles={[]}
              loadingSubFid={null}
              danmakuInfo={null}
              danmakuStatus="idle"
              hasPrev={activeChannelIdx > 0}
              hasNext={activeChannelIdx >= 0 && activeChannelIdx + 1 < filteredChannels.length}
              layoutSignal={`live-${activeSourceKey}-${sidebarCollapsed}-${isFullscreen}-${isWebFullscreen}`}
              isFullscreen={isFullscreen}
              onFullscreenChange={setIsFullscreen}
              isWebFullscreen={isWebFullscreen}
              onToggleWebFullscreen={() => setIsWebFullscreen((v) => !v)}
              onStartPlay={() => {
                if (activeChannel) {
                  void playChannelLine(activeChannel, activeLineIdx);
                }
              }}
              onSelectQuality={(name) => {
                if (!activeChannel) return;
                const num = Number(name.replace(/\D+/g, '')) - 1;
                if (num >= 0 && num < activeChannel.lines.length) {
                  void playChannelLine(activeChannel, num);
                }
              }}
              onPrevEpisode={() => {
                if (activeChannelIdx > 0) {
                  void playChannelLine(filteredChannels[activeChannelIdx - 1], 0);
                }
              }}
              onNextEpisode={() => {
                if (activeChannelIdx >= 0 && activeChannelIdx + 1 < filteredChannels.length) {
                  void playChannelLine(filteredChannels[activeChannelIdx + 1], 0);
                }
              }}
              onToggleDanmaku={() => {}}
              onLoadShareSubtitle={() => {}}
              streamUrl={streamUrl}
              isLive
            />
          </div>

          {/* Multi-line switcher & probe bar */}
          {activeChannel && !(isFullscreen || isWebFullscreen) && (
            <div className="p-4 rounded-2xl bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  {activeChannel.logo ? (
                    <img
                      src={activeChannel.logo}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="w-8 h-8 rounded-lg object-contain bg-gray-100 dark:bg-gray-800 p-0.5"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-lg bg-brand-500/15 text-brand-500 flex items-center justify-center">
                      <Tv className="w-4 h-4" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <h2 className="text-sm sm:text-base font-bold truncate">{activeChannel.name}</h2>
                    <div className="text-[11px] text-gray-500">
                      {activeChannel.group} · 共 {activeChannel.lines.length} 条线路
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => void handleProbeLines()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium bg-sky-500/15 hover:bg-sky-500/25 text-sky-600 dark:text-sky-300 disabled:opacity-50"
                  >
                    {probing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Activity className="w-3.5 h-3.5" />
                    )}
                    <span>线路测速</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void toggleFavorite({
                        key: activeFavKey,
                        itemType: 'live',
                        title: activeChannel.name,
                        poster: activeChannel.logo || '',
                        year: '',
                        voteAverage: 0,
                        shareUrl: activeChannel.lines[activeLineIdx]?.url || '',
                        source: 'live',
                        sourceName: activeSource?.name || 'IPTV',
                        origin: 'live',
                        searchTitle: activeChannel.name,
                      })
                    }
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-medium ${
                      isFav
                        ? 'bg-rose-500 text-white'
                        : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                    }`}
                  >
                    <Heart className={`w-3.5 h-3.5 ${isFav ? 'fill-white' : ''}`} />
                    <span>{isFav ? '已收藏' : '收藏'}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {activeChannel.lines.map((line, i) => {
                  const pr = probeMap[line.url];
                  const active = i === activeLineIdx;
                  return (
                    <button
                      key={line.id}
                      type="button"
                      onClick={() => void playChannelLine(activeChannel, i)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors ${
                        active
                          ? 'bg-brand-600 text-white border-brand-600 shadow-sm'
                          : 'bg-gray-50 dark:bg-gray-800/70 border-gray-200 dark:border-gray-700 hover:border-brand-500/50'
                      }`}
                    >
                      <span>线路 {i + 1}</span>
                      {pr && (
                        <span
                          className={`text-[10px] font-mono ${
                            active
                              ? 'text-white/90'
                              : pr.ok
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-red-500'
                          }`}
                        >
                          {pr.ok ? `${pr.firstByteMs}ms` : '失效'}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* EPG Horizontal Scrollable Timeline */}
          {activeChannel && !(isFullscreen || isWebFullscreen) && (
            <div className="p-4 rounded-2xl bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-brand-500" />
                  <span>EPG 节目单 · {activeChannel.name}</span>
                </div>
                <input
                  type="date"
                  value={epgDate}
                  onChange={(e) => setEpgDate(e.target.value)}
                  className="px-2 py-1 rounded-lg text-[11px] bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
                />
              </div>

              {epgLoading ? (
                <div className="py-4 text-xs text-gray-400 flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  正在解析 EPG 节目单...
                </div>
              ) : !epg || epg.programs.length === 0 ? (
                <div className="py-3 text-xs text-gray-400">
                  暂无 {epgDate} 的 EPG 节目预告（可在 IPTV 源配置 XMLTV `.xml` / `.xml.gz` 地址）
                </div>
              ) : (
                <div className="flex gap-2 overflow-x-auto pb-1.5 scrollbar-hide">
                  {epg.programs.map((p, idx) => {
                    const isNow = idx === epg.nowIndex;
                    return (
                      <div
                        key={`${p.startTs}-${idx}`}
                        ref={isNow ? epgNowRef : undefined}
                        className={`flex-shrink-0 w-44 p-2.5 rounded-xl border text-xs transition-all ${
                          isNow
                            ? 'bg-brand-500/15 border-brand-500/50 text-brand-900 dark:text-brand-100 ring-1 ring-brand-500/30'
                            : 'bg-gray-50 dark:bg-gray-800/50 border-gray-200/60 dark:border-gray-700/60 text-gray-700 dark:text-gray-300'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[10px] font-mono opacity-80">
                          <span>
                            {p.start.slice(11, 16)} - {p.end.slice(11, 16)}
                          </span>
                          {isNow && (
                            <span className="px-1 rounded bg-brand-500 text-white font-sans font-semibold">
                              播出中
                            </span>
                          )}
                        </div>
                        <div className="font-semibold truncate mt-1" title={p.title}>
                          {p.title}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right sidebar: Groups & Channel Search */}
        {!(isFullscreen || isWebFullscreen) && (
          <aside className="rounded-2xl bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 p-3 flex flex-col gap-2.5 max-h-[760px]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索频道名 / 分组..."
                className="w-full pl-8 pr-3 py-1.5 rounded-xl text-xs bg-gray-100 dark:bg-gray-800 border border-transparent focus:border-brand-500 focus:outline-none"
              />
            </div>

            <div className="flex gap-1 overflow-x-auto scrollbar-hide pb-1 flex-shrink-0">
              {groups.map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setActiveGroup(g)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap transition-colors ${
                    activeGroup === g
                      ? 'bg-brand-500 text-white'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>

            {loadingChannels ? (
              <div className="flex-1 py-12 text-center text-xs text-gray-400 min-h-[260px]">
                <Loader2 className="w-4 h-4 animate-spin inline mr-1" />
                解析频道中...
              </div>
            ) : filteredChannels.length === 0 ? (
              <div className="flex-1 py-12 text-center text-xs text-gray-400 min-h-[260px]">
                无匹配频道
              </div>
            ) : (
              <VirtualChannelList
                channels={filteredChannels}
                activeKey={activeChannel?.key}
                favoriteKeys={favoriteKeys}
                onSelect={(ch) => void playChannelLine(ch, 0)}
              />
            )}
          </aside>
        )}
      </div>
    </div>
  );
};
