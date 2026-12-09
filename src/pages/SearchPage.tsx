import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Info,
  Languages,
  Layers,
  LayoutGrid,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Target,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import { Drawer } from '@/components/Drawer';
import { PansouPanel } from '@/components/PansouPanel';
import {
  DEFAULT_SEARCH_FILTER,
  SearchResultFilter,
  type FilterBucket,
  type SearchFilterState,
} from '@/components/SearchResultFilter';
import { SearchSuggestions } from '@/components/SearchSuggestions';
import { VideoCard } from '@/components/VideoCard';
import { VirtualScrollableGrid } from '@/components/VirtualScrollableGrid';
import {
  api,
  getErrorMessage,
  isTauriRuntime,
} from '@/lib/api';
import { detectNetdiskLinkLocal } from '@/lib/format';
import { getRouteSnapshotKey } from '@/lib/router';
import { subscribeTauriEvent } from '@/lib/tauri';
import {
  buildCmsFallbackPosterUrl,
  cmsItemToFavoriteInput,
  getCmsFavoriteKey,
} from '@/lib/vodMapper';
import {
  expandChineseVariants,
  normalizeMediaTitle,
  toSimplified,
  toTraditional,
} from '@/lib/opencc';
import { detectInputPlayKind } from '@/lib/session';
import { useApp } from '@/store/appStore';
import type {
  CmsVideoItem,
  SearchStreamEvent,
  SearchSuggestionItem,
  SearchTabId,
  UnifiedSourceListItem,
} from '@/types';

interface SourceProgressEntry {
  sourceKey: string;
  sourceName: string;
  sourceKind: string;
  status: 'ok' | 'error';
  count: number;
  latencyMs: number;
  error?: string;
}

interface AggregatedGroup {
  groupKey: string;
  title: string;
  poster: string;
  year: string;
  typeName: string;
  rating: number;
  maxEpisodes: number;
  bestWeight: number;
  vodRemarks: string;
  items: CmsVideoItem[];
  sourceNames: string[];
  sourceKeys: string[];
  doubanId?: number | null;
}

interface SearchSnapshot {
  input: string;
  submitted: string;
  tab: SearchTabId;
  aggregatedMode: boolean;
  exactSearch: boolean;
  openccEnabled: boolean;
  filter: SearchFilterState;
  sourceResults: CmsVideoItem[];
  sourceWeights: Record<string, number>;
  sourceProgress: SourceProgressEntry[];
  streamStats: {
    totalSources: number;
    completedSources: number;
    failedSources: number;
    fromCache: boolean;
    durationMs: number;
    cancelled: boolean;
  };
}

interface SearchPageProps {
  initialQuery?: string;
  initialTab?: SearchTabId;
}

const GRID_CLS =
  'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4';

export const SearchPage: React.FC<SearchPageProps> = ({
  initialQuery = '',
  initialTab = 'sources',
}) => {
  const {
    settings,
    proxyPort,
    navigate,
    replaceRoute,
    favoriteKeys,
    toggleFavorite,
    openNetdiskAndPlay,
    openDirectUrlAndPlay,
    openSourceItemAndPlay,
    navigationAction,
    getPageSnapshot,
    savePageSnapshot,
    showToast,
  } = useApp();

  const snapshotKey = getRouteSnapshotKey({ name: 'search' });
  const restored =
    navigationAction === 'pop' ? getPageSnapshot<SearchSnapshot>(snapshotKey) : undefined;

  const [input, setInput] = useState(restored?.input ?? initialQuery);
  const [submitted, setSubmitted] = useState(restored?.submitted ?? initialQuery);
  const [tab, setTab] = useState<SearchTabId>(restored?.tab ?? initialTab);
  const [history, setHistory] = useState<string[]>([]);

  // Streaming search toggles & advanced panel
  const [aggregatedMode, setAggregatedMode] = useState<boolean>(restored?.aggregatedMode ?? true);
  const [exactSearch, setExactSearch] = useState<boolean>(restored?.exactSearch ?? false);
  const [openccEnabled, setOpenccEnabled] = useState<boolean>(restored?.openccEnabled ?? true);
  const [filter, setFilter] = useState<SearchFilterState>(
    restored?.filter ?? { ...DEFAULT_SEARCH_FILTER }
  );
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showSourcePills, setShowSourcePills] = useState(false);
  const [availableSources, setAvailableSources] = useState<UnifiedSourceListItem[]>([]);
  const [selectedSourceKeys, setSelectedSourceKeys] = useState<string[]>([]);
  const [maxPages, setMaxPages] = useState<number>(1);

  // Suggestions dropdown state
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestIndex, setSuggestIndex] = useState(-1);
  const suggestItemsRef = useRef<SearchSuggestionItem[]>([]);

  // OpenCC converted query variants & simplified title cache
  const [queryVariants, setQueryVariants] = useState<string[]>([]);
  const [altScriptQuery, setAltScriptQuery] = useState<string>('');
  const [simpTitleMap, setSimpTitleMap] = useState<Record<string, string>>({});

  // Streaming source search state
  const [sourceResults, setSourceResults] = useState<CmsVideoItem[]>(
    restored?.sourceResults ?? []
  );
  const [sourceWeights, setSourceWeights] = useState<Record<string, number>>(
    restored?.sourceWeights ?? {}
  );
  const [sourceProgress, setSourceProgress] = useState<SourceProgressEntry[]>(
    restored?.sourceProgress ?? []
  );
  const [streamStats, setStreamStats] = useState(
    restored?.streamStats ?? {
      totalSources: 0,
      completedSources: 0,
      failedSources: 0,
      fromCache: false,
      durationMs: 0,
      cancelled: false,
    }
  );
  const [sourceStreaming, setSourceStreaming] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const activeSearchIdRef = useRef<string>('');
  const seenItemKeysRef = useRef<Set<string>>(new Set());

  // Multi-source aggregation picker drawer
  const [pickedGroup, setPickedGroup] = useState<AggregatedGroup | null>(null);

  const [directPlaying, setDirectPlaying] = useState(false);
  const skipFirstSourcesRef = useRef(Boolean(restored && restored.sourceResults.length > 0));

  const detectedKind = detectInputPlayKind(input);
  const isDirectPlayInput = detectedKind !== 'unknown';
  const configuredMaxPage = Math.max(1, Math.min(10, settings.sources.searchDownstreamMaxPage || 5));

  // Save snapshot for back/forward restoration
  useEffect(() => {
    savePageSnapshot<SearchSnapshot>(snapshotKey, {
      input,
      submitted,
      tab,
      aggregatedMode,
      exactSearch,
      openccEnabled,
      filter,
      sourceResults,
      sourceWeights,
      sourceProgress,
      streamStats,
    });
  }, [
    input,
    submitted,
    tab,
    aggregatedMode,
    exactSearch,
    openccEnabled,
    filter,
    sourceResults,
    sourceWeights,
    sourceProgress,
    streamStats,
    savePageSnapshot,
  ]);

  // Load enabled normal sources for the Advanced Search panel
  useEffect(() => {
    if (!isTauriRuntime()) return;
    api
      .sourceBrowseListSources('all')
      .then((list) => setAvailableSources(list))
      .catch(() => {});
  }, []);

  // Cancel any active backend stream when unmounting SearchPage
  useEffect(() => {
    return () => {
      if (activeSearchIdRef.current && isTauriRuntime()) {
        void api.searchStreamCancel(activeSearchIdRef.current).catch(() => {});
      }
    };
  }, []);

  // Subscribe to Tauri streaming `search:event` with 64ms frame-coalesced state flushing
  useEffect(() => {
    let pendingItems: CmsVideoItem[] = [];
    let pendingWeights: Record<string, number> | null = null;
    const pendingProgress = new Map<string, SourceProgressEntry>();
    let pendingStats: {
      totalSources: number;
      completedSources: number;
      failedSources: number;
      durationMs?: number;
      cancelled?: boolean;
    } | null = null;
    let pendingStreamingDone = false;
    let flushTimer: number | null = null;

    const flushPending = () => {
      flushTimer = null;
      if (pendingStats) {
        const st = pendingStats;
        pendingStats = null;
        setStreamStats((prev) => ({
          ...prev,
          totalSources: st.totalSources,
          completedSources: st.completedSources,
          failedSources: st.failedSources,
          ...(st.durationMs !== undefined ? { durationMs: st.durationMs } : {}),
          ...(st.cancelled !== undefined ? { cancelled: st.cancelled } : {}),
        }));
      }
      if (pendingWeights) {
        const w = pendingWeights;
        pendingWeights = null;
        setSourceWeights((prev) => ({ ...prev, ...w }));
      }
      if (pendingProgress.size > 0) {
        const batch = Array.from(pendingProgress.values());
        pendingProgress.clear();
        setSourceProgress((prev) => {
          const next = [...prev];
          const indexByKey = new Map<string, number>();
          for (let i = 0; i < next.length; i++) {
            indexByKey.set(next[i].sourceKey, i);
          }
          for (const entry of batch) {
            const idx = indexByKey.get(entry.sourceKey);
            if (idx !== undefined) {
              const old = next[idx];
              next[idx] =
                entry.status === 'ok'
                  ? { ...entry, count: old.count + entry.count }
                  : old;
            } else {
              indexByKey.set(entry.sourceKey, next.length);
              next.push(entry);
            }
          }
          return next;
        });
      }
      if (pendingItems.length > 0) {
        const fresh = pendingItems;
        pendingItems = [];
        setSourceResults((prev) => [...prev, ...fresh]);
      }
      if (pendingStreamingDone) {
        pendingStreamingDone = false;
        setSourceStreaming(false);
      }
    };

    const scheduleFlush = (immediate = false) => {
      if (immediate) {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer);
          flushTimer = null;
        }
        flushPending();
        return;
      }
      if (flushTimer === null) {
        flushTimer = window.setTimeout(flushPending, 64);
      }
    };

    const unsub = subscribeTauriEvent<SearchStreamEvent>('search:event', (payload) => {
      if (!payload || payload.searchId !== activeSearchIdRef.current) return;

      if (payload.kind === 'started') {
        if (flushTimer !== null) {
          window.clearTimeout(flushTimer);
          flushTimer = null;
        }
        pendingItems = [];
        pendingWeights = null;
        pendingProgress.clear();
        pendingStats = null;
        pendingStreamingDone = false;
        setStreamStats({
          totalSources: payload.totalSources,
          completedSources: 0,
          failedSources: 0,
          fromCache: payload.fromCache,
          durationMs: 0,
          cancelled: false,
        });
        setSourceStreaming(payload.totalSources > 0);
      } else if (payload.kind === 'source_result') {
        pendingStats = {
          totalSources: payload.totalSources,
          completedSources: payload.completedSources,
          failedSources: payload.failedSources,
        };
        if (!pendingWeights) pendingWeights = {};
        pendingWeights[payload.sourceKey] = payload.weight;

        const prevProg = pendingProgress.get(payload.sourceKey);
        pendingProgress.set(payload.sourceKey, {
          sourceKey: payload.sourceKey,
          sourceName: payload.sourceName,
          sourceKind: payload.sourceKind,
          status: 'ok',
          count: (prevProg ? prevProg.count : 0) + payload.items.length,
          latencyMs: payload.latencyMs,
        });

        for (const item of payload.items) {
          const k = `${item.source}+${item.id}`;
          if (!seenItemKeysRef.current.has(k)) {
            seenItemKeysRef.current.add(k);
            pendingItems.push(item);
          }
        }
        scheduleFlush(false);
      } else if (payload.kind === 'source_error') {
        pendingStats = {
          totalSources: payload.totalSources,
          completedSources: payload.completedSources,
          failedSources: payload.failedSources,
        };
        if (!pendingProgress.has(payload.sourceKey)) {
          pendingProgress.set(payload.sourceKey, {
            sourceKey: payload.sourceKey,
            sourceName: payload.sourceName,
            sourceKind: payload.sourceKind,
            status: 'error',
            count: 0,
            latencyMs: payload.latencyMs,
            error: payload.error,
          });
        }
        scheduleFlush(false);
      } else if (payload.kind === 'done') {
        pendingStats = {
          totalSources: payload.totalSources,
          completedSources: payload.completedSources,
          failedSources: payload.failedSources,
          durationMs: payload.durationMs,
          cancelled: payload.cancelled,
        };
        pendingStreamingDone = true;
        scheduleFlush(true);
      }
    });

    return () => {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
      }
      unsub();
    };
  }, []);

  // Compute OpenCC simplified/traditional variants for current query
  useEffect(() => {
    const q = submitted.trim();
    if (!q || !openccEnabled) {
      setQueryVariants(q ? [normalizeMediaTitle(q)] : []);
      setAltScriptQuery('');
      return;
    }
    let cancelled = false;
    (async () => {
      const variants = await expandChineseVariants(q);
      if (cancelled) return;
      setQueryVariants(variants.map(normalizeMediaTitle).filter(Boolean));
      const simp = await toSimplified(q);
      const trad = await toTraditional(q);
      if (cancelled) return;
      if (q !== simp) setAltScriptQuery(simp);
      else if (q !== trad) setAltScriptQuery(trad);
      else setAltScriptQuery('');
    })();
    return () => {
      cancelled = true;
    };
  }, [submitted, openccEnabled]);

  // Incrementally convert newly arrived Chinese titles via OpenCC without cancelling in-flight batches
  const openccInflightRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!openccEnabled || sourceResults.length === 0) return;
    const uniq: string[] = [];
    for (let i = 0; i < sourceResults.length; i++) {
      const t = sourceResults[i].title;
      if (
        t &&
        simpTitleMap[t] === undefined &&
        !openccInflightRef.current.has(t) &&
        /[\u4e00-\u9fff]/.test(t)
      ) {
        openccInflightRef.current.add(t);
        uniq.push(t);
      }
    }
    if (uniq.length === 0) return;

    void Promise.all(
      uniq.map(async (t) => {
        try {
          return [t, await toSimplified(t)] as const;
        } finally {
          openccInflightRef.current.delete(t);
        }
      })
    ).then((entries) => {
      if (entries.length === 0) return;
      setSimpTitleMap((prev) => {
        const next = { ...prev };
        for (const [k, v] of entries) next[k] = v;
        return next;
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openccEnabled, sourceResults.length]);

  useEffect(() => {
    if (navigationAction !== 'pop') {
      setTab(initialTab);
    }
  }, [initialTab, navigationAction]);

  useEffect(() => {
    if (navigationAction !== 'pop' && initialQuery) {
      setInput(initialQuery);
      setSubmitted(initialQuery);
    }
  }, [initialQuery, navigationAction]);

  const loadHistory = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      setHistory(await api.listSearchHistory());
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const startStreamSearch = useCallback(
    async (kw: string, forceRefresh = false) => {
      if (!isTauriRuntime() || !kw.trim()) return;
      const newId = `srch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      activeSearchIdRef.current = newId;
      seenItemKeysRef.current = new Set();
      setSourceResults([]);
      setSourceProgress([]);
      setSourceError('');
      setSourceStreaming(true);
      setFilter({ ...DEFAULT_SEARCH_FILTER });
      setStreamStats({
        totalSources: 0,
        completedSources: 0,
        failedSources: 0,
        fromCache: false,
        durationMs: 0,
        cancelled: false,
      });

      try {
        const effectiveQuery = openccEnabled ? await toSimplified(kw.trim()) : kw.trim();
        const resp = await api.searchStreamStart({
          keyword: effectiveQuery,
          searchId: newId,
          maxPages,
          sourceKeys: selectedSourceKeys.length > 0 ? selectedSourceKeys : undefined,
          forceRefresh,
        });
        if (activeSearchIdRef.current === newId && resp.totalSources === 0) {
          setSourceStreaming(false);
        }
      } catch (e) {
        if (activeSearchIdRef.current === newId) {
          setSourceError(getErrorMessage(e, '启动流式聚合搜索失败'));
          setSourceStreaming(false);
        }
      }
    },
    [maxPages, openccEnabled, selectedSourceKeys]
  );

  const stopStreamSearch = async () => {
    if (!isTauriRuntime() || !activeSearchIdRef.current) return;
    await api.searchStreamCancel(activeSearchIdRef.current).catch(() => {});
    setSourceStreaming(false);
    setStreamStats((prev) => ({ ...prev, cancelled: true }));
    showToast('已停止剩余视频源搜索', 'info');
  };

  useEffect(() => {
    if (skipFirstSourcesRef.current) {
      skipFirstSourcesRef.current = false;
      return;
    }
    if (submitted.trim() && tab === 'sources') {
      void startStreamSearch(submitted, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitted, tab]);

  const handleSubmit = async (e?: React.FormEvent, override?: string, forceRefresh = false) => {
    e?.preventDefault();
    setSuggestOpen(false);
    const raw = (override ?? input).trim();
    if (!raw) return;

    const detectedNd = detectNetdiskLinkLocal(raw);
    if (detectedNd) {
      setDirectPlaying(true);
      try {
        await openNetdiskAndPlay(
          detectedNd.url,
          detectedNd.passcode,
          { autoStart: true },
          detectedNd.provider
        );
      } finally {
        setDirectPlaying(false);
      }
      return;
    }

    const kind = detectInputPlayKind(raw);
    if (kind === 'direct_m3u8' || kind === 'direct_url' || kind === 'local') {
      openDirectUrlAndPlay({ url: raw, proxyMode: 'auto' });
      return;
    }

    const sameKeyword = raw === submitted;
    setInput(raw);
    setSubmitted(raw);
    replaceRoute({ name: 'search', query: raw, tab });

    if (isTauriRuntime()) {
      await api.addSearchHistory(raw).catch(() => {});
      await loadHistory();
    }

    if ((sameKeyword || forceRefresh) && tab === 'sources') {
      void startStreamSearch(raw, forceRefresh);
    }
  };

  // Exact search + OpenCC filter buckets
  const exactFilteredRaw = useMemo(() => {
    if (!exactSearch || queryVariants.length === 0) return sourceResults;
    const varSet = new Set(queryVariants);
    return sourceResults.filter((item) => {
      const rawNorm = normalizeMediaTitle(item.title);
      if (varSet.has(rawNorm)) return true;
      if (openccEnabled) {
        const s = simpTitleMap[item.title];
        if (s && varSet.has(normalizeMediaTitle(s))) return true;
      }
      return false;
    });
  }, [exactSearch, openccEnabled, queryVariants, simpTitleMap, sourceResults]);

  const filterBuckets = useMemo(() => {
    const yearMap = new Map<string, number>();
    const typeMap = new Map<string, number>();
    const srcMap = new Map<string, { label: string; count: number }>();

    for (const it of exactFilteredRaw) {
      const y = it.year?.trim();
      if (y) yearMap.set(y, (yearMap.get(y) || 0) + 1);
      const t = it.typeName?.trim();
      if (t) typeMap.set(t, (typeMap.get(t) || 0) + 1);
      const cur = srcMap.get(it.source);
      if (cur) cur.count += 1;
      else srcMap.set(it.source, { label: it.sourceName || it.source, count: 1 });
    }

    const years: FilterBucket[] = Array.from(yearMap.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([value, count]) => ({ value, label: value, count }));
    const types: FilterBucket[] = Array.from(typeMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([value, count]) => ({ value, label: value, count }));
    const sources: FilterBucket[] = Array.from(srcMap.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .map(([value, v]) => ({ value, label: v.label, count: v.count }));
    return { years, types, sources };
  }, [exactFilteredRaw]);

  const filteredIndividual = useMemo(() => {
    const list = exactFilteredRaw.filter((it) => {
      if (filter.source && it.source !== filter.source) return false;
      if (filter.typeName && it.typeName.trim() !== filter.typeName) return false;
      if (filter.year && it.year.trim() !== filter.year) return false;
      return true;
    });

    const qNorm = normalizeMediaTitle(submitted);
    return [...list].sort((a, b) => {
      if (filter.sortBy === 'year') return (b.year || '').localeCompare(a.year || '');
      if (filter.sortBy === 'episodes') return (b.episodeCount || 0) - (a.episodeCount || 0);
      if (filter.sortBy === 'title') return a.title.localeCompare(b.title, 'zh-Hans-CN');
      // relevance: exact title match -> source weight -> episode count
      const ae = normalizeMediaTitle(a.title) === qNorm ? 1 : 0;
      const be = normalizeMediaTitle(b.title) === qNorm ? 1 : 0;
      if (ae !== be) return be - ae;
      const wa = sourceWeights[a.source] ?? 0;
      const wb = sourceWeights[b.source] ?? 0;
      if (wa !== wb) return wb - wa;
      return (b.episodeCount || 0) - (a.episodeCount || 0);
    });
  }, [exactFilteredRaw, filter, sourceWeights, submitted]);

  const aggregatedGroups = useMemo<AggregatedGroup[]>(() => {
    const map = new Map<string, AggregatedGroup>();
    for (const item of filteredIndividual) {
      const canonicalTitle = openccEnabled ? simpTitleMap[item.title] || item.title : item.title;
      const normTitle = normalizeMediaTitle(canonicalTitle) || item.title.trim().toLowerCase();
      const yr = item.year?.trim().slice(0, 4) || '';
      const groupKey = `${normTitle}::${yr}`;
      const w = sourceWeights[item.source] ?? 0;
      const existing = map.get(groupKey);
      if (!existing) {
        map.set(groupKey, {
          groupKey,
          title: item.title,
          poster: item.poster,
          year: item.year,
          typeName: item.typeName,
          rating: item.rating && item.rating > 0 ? item.rating : 0,
          maxEpisodes: item.episodeCount || 0,
          bestWeight: w,
          vodRemarks: item.vodRemarks,
          items: [item],
          sourceNames: [item.sourceName || item.source],
          sourceKeys: [item.source],
          doubanId: item.doubanId,
        });
      } else {
        existing.items.push(item);
        if (!existing.sourceKeys.includes(item.source)) {
          existing.sourceKeys.push(item.source);
          existing.sourceNames.push(item.sourceName || item.source);
        }
        if (!existing.poster && item.poster) existing.poster = item.poster;
        if (!existing.typeName && item.typeName) existing.typeName = item.typeName;
        if (!existing.vodRemarks && item.vodRemarks) existing.vodRemarks = item.vodRemarks;
        if (!existing.doubanId && item.doubanId) existing.doubanId = item.doubanId;
        if (item.rating && item.rating > existing.rating) existing.rating = item.rating;
        if (item.episodeCount > existing.maxEpisodes) existing.maxEpisodes = item.episodeCount;
        if (w > existing.bestWeight) existing.bestWeight = w;
      }
    }

    const qNorm = normalizeMediaTitle(submitted);
    const groups = Array.from(map.values());
    groups.sort((a, b) => {
      if (filter.sortBy === 'sources') return b.sourceKeys.length - a.sourceKeys.length;
      if (filter.sortBy === 'year') return (b.year || '').localeCompare(a.year || '');
      if (filter.sortBy === 'episodes') return b.maxEpisodes - a.maxEpisodes;
      if (filter.sortBy === 'title') return a.title.localeCompare(b.title, 'zh-Hans-CN');
      const ae = queryVariants.includes(normalizeMediaTitle(a.title)) || normalizeMediaTitle(a.title) === qNorm ? 1 : 0;
      const be = queryVariants.includes(normalizeMediaTitle(b.title)) || normalizeMediaTitle(b.title) === qNorm ? 1 : 0;
      if (ae !== be) return be - ae;
      if (b.sourceKeys.length !== a.sourceKeys.length) return b.sourceKeys.length - a.sourceKeys.length;
      return b.bestWeight - a.bestWeight;
    });
    return groups;
  }, [filteredIndividual, filter.sortBy, openccEnabled, queryVariants, simpTitleMap, sourceWeights, submitted]);

  const progressPct =
    streamStats.totalSources > 0
      ? Math.min(100, Math.round((streamStats.completedSources / streamStats.totalSources) * 100))
      : 0;

  const toggleSourceSelection = (key: string) => {
    setSelectedSourceKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const renderedSourceCards = useMemo(() => {
    if (aggregatedMode) {
      return aggregatedGroups.map((grp) => {
        const primary = grp.items[0];
        const favKey = getCmsFavoriteKey(primary);
        const fallback = buildCmsFallbackPosterUrl(grp.poster, proxyPort, primary.source);
        return (
          <VideoCard
            key={grp.groupKey}
            title={grp.title}
            posterUrl={grp.poster}
            fallbackPosterUrl={fallback}
            year={grp.year}
            rating={grp.rating > 0 ? grp.rating : undefined}
            badge={grp.sourceNames[0]}
            sourceCount={grp.sourceKeys.length}
            sourceNames={grp.sourceNames}
            subText={
              grp.vodRemarks || (grp.maxEpisodes > 1 ? `${grp.maxEpisodes}集` : grp.typeName)
            }
            isFavorited={favoriteKeys.has(favKey)}
            onToggleFavorite={() =>
              void toggleFavorite(
                cmsItemToFavoriteInput(primary, {
                  title: grp.title,
                  poster: grp.poster,
                  year: grp.year,
                  voteAverage: grp.rating,
                  totalEpisodes: grp.maxEpisodes || 1,
                  searchTitle: grp.title,
                  vodRemarks: grp.vodRemarks,
                })
              )
            }
            onClick={() => {
              if (grp.items.length === 1) {
                void openSourceItemAndPlay(primary);
              } else {
                setPickedGroup(grp);
              }
            }}
            contextActions={[
              {
                label: '查看影片详情与豆瓣短评',
                onClick: () =>
                  navigate({
                    name: 'detail',
                    mediaType: grp.maxEpisodes > 1 ? 'tv' : 'movie',
                    doubanId: grp.doubanId ? String(grp.doubanId) : undefined,
                    title: grp.title,
                    seed: {
                      title: grp.title,
                      posterUrl: grp.poster,
                      year: grp.year,
                      voteAverage: grp.rating,
                      episodeCount: grp.maxEpisodes,
                    },
                  }),
              },
            ]}
          />
        );
      });
    }

    return filteredIndividual.map((item) => {
      const favKey = getCmsFavoriteKey(item);
      const fallback = buildCmsFallbackPosterUrl(item.poster, proxyPort, item.source);
      return (
        <VideoCard
          key={favKey}
          title={item.title}
          posterUrl={item.poster}
          fallbackPosterUrl={fallback}
          year={item.year}
          rating={item.rating && item.rating > 0 ? item.rating : undefined}
          badge={item.sourceName || item.source}
          subText={
            item.vodRemarks ||
            (item.episodeCount > 1 ? `${item.episodeCount}集` : item.typeName)
          }
          isFavorited={favoriteKeys.has(favKey)}
          onToggleFavorite={() => void toggleFavorite(cmsItemToFavoriteInput(item))}
          onClick={() => void openSourceItemAndPlay(item)}
        />
      );
    });
  }, [
    aggregatedGroups,
    aggregatedMode,
    favoriteKeys,
    filteredIndividual,
    navigate,
    openSourceItemAndPlay,
    proxyPort,
    toggleFavorite,
  ]);

  return (
    <div className="space-y-6">
      {/* Centered search bar with real-time suggestions */}
      <div className="max-w-3xl mx-auto pt-2 space-y-3.5">
        <div className="relative">
          <form onSubmit={(e) => void handleSubmit(e)} className="relative flex items-center">
            <Search className="w-5 h-5 text-gray-400 absolute left-4 pointer-events-none" />
            <input
              type="text"
              value={input}
              onFocus={() => setSuggestOpen(true)}
              onBlur={() => window.setTimeout(() => setSuggestOpen(false), 150)}
              onChange={(e) => {
                setInput(e.target.value);
                setSuggestOpen(true);
              }}
              onKeyDown={(e) => {
                const list = suggestItemsRef.current;
                if (!suggestOpen || list.length === 0) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSuggestIndex((prev) => (prev + 1) % list.length);
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSuggestIndex((prev) => (prev <= 0 ? list.length - 1 : prev - 1));
                } else if (e.key === 'Escape') {
                  setSuggestOpen(false);
                } else if (e.key === 'Enter' && suggestIndex >= 0 && list[suggestIndex]) {
                  e.preventDefault();
                  void handleSubmit(undefined, list[suggestIndex].text);
                }
              }}
              placeholder="搜索电影、电视剧、动漫、综艺..."
              className="w-full pl-12 pr-28 py-3.5 rounded-2xl text-sm sm:text-base bg-white/90 dark:bg-gray-900/90 border border-gray-200 dark:border-gray-700/80 shadow-lg shadow-black/5 focus:outline-none focus:ring-2 focus:ring-brand-500 text-gray-900 dark:text-white transition-all"
              autoFocus
            />
            {input && (
              <button
                type="button"
                onClick={() => {
                  setInput('');
                  setSubmitted('');
                  setSourceResults([]);
                  setSourceProgress([]);
                  setSourceError('');
                  if (activeSearchIdRef.current && isTauriRuntime()) {
                    void api.searchStreamCancel(activeSearchIdRef.current).catch(() => {});
                    setSourceStreaming(false);
                  }
                }}
                className="absolute right-24 p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              type="submit"
              disabled={directPlaying}
              className="absolute right-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-brand-600 hover:bg-brand-500 text-white shadow-sm transition-colors inline-flex items-center gap-1"
            >
              {directPlaying ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isDirectPlayInput ? (
                <Play className="w-3.5 h-3.5 fill-white" />
              ) : null}
              <span>{isDirectPlayInput ? '直连播放' : '搜索'}</span>
            </button>
          </form>

          {!isDirectPlayInput && (
            <SearchSuggestions
              query={input}
              open={suggestOpen}
              activeIndex={suggestIndex}
              onActiveIndexChange={setSuggestIndex}
              onItemsChange={(items) => {
                suggestItemsRef.current = items;
              }}
              onSelect={(item) => void handleSubmit(undefined, item.text)}
              onClose={() => setSuggestOpen(false)}
            />
          )}
        </div>

        {isDirectPlayInput && (
          <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-purple-500/12 border border-purple-500/30 text-xs text-purple-700 dark:text-purple-300">
            <Link2 className="w-4 h-4 flex-shrink-0" />
            <span>
              {detectedKind === 'quark'
                ? '检测到夸克分享链接，点击「直连播放」即可观看'
                : detectedKind === 'netdisk'
                  ? `检测到${detectNetdiskLinkLocal(input)?.displayName || '网盘'}分享链接，点击「直连播放」即可观看`
                  : detectedKind === 'direct_m3u8'
                    ? '检测到 M3U8 链接，按回车即可播放'
                    : detectedKind === 'local'
                      ? '检测到本地视频路径，按回车即可播放'
                      : '检测到视频直链，按回车即可播放'}
            </span>
          </div>
        )}

        {/* Mode Tabs */}
        <div className="flex items-center justify-center flex-wrap gap-2">
          <CapsuleSwitch
            options={[
              {
                label: '视频源',
                value: 'sources',
                badge:
                  submitted && sourceResults.length > 0
                    ? aggregatedMode
                      ? aggregatedGroups.length
                      : sourceResults.length
                    : undefined,
              },
              { label: '网盘搜索', value: 'pansou' },
            ]}
            active={tab}
            onChange={(v) => {
              const next = v as SearchTabId;
              setTab(next);
              if (submitted) {
                replaceRoute({ name: 'search', query: submitted, tab: next });
              }
            }}
          />
        </div>

        {/* Quick Search Options Row (Video Sources tab) */}
        {tab === 'sources' && (
          <div className="flex items-center justify-center flex-wrap gap-2 text-xs">
            <button
              type="button"
              onClick={() => setAggregatedMode((v) => !v)}
              className={`inline-flex items-center gap-1 px-3 py-1 rounded-full border transition-colors ${
                aggregatedMode
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40 font-semibold'
                  : 'bg-white/70 dark:bg-gray-900/60 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-800'
              }`}
              title="同名影片合并为一张卡片并显示源数量角标"
            >
              {aggregatedMode ? (
                <Layers className="w-3.5 h-3.5" />
              ) : (
                <LayoutGrid className="w-3.5 h-3.5" />
              )}
              <span>{aggregatedMode ? '聚合模式' : '分源模式'}</span>
            </button>

            <button
              type="button"
              onClick={() => setExactSearch((v) => !v)}
              className={`inline-flex items-center gap-1 px-3 py-1 rounded-full border transition-colors ${
                exactSearch
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40 font-semibold'
                  : 'bg-white/70 dark:bg-gray-900/60 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-800'
              }`}
              title="仅显示归一化标题完全匹配的影片"
            >
              <Target className="w-3.5 h-3.5" />
              <span>精准搜索</span>
            </button>

            <button
              type="button"
              onClick={() => setOpenccEnabled((v) => !v)}
              className={`inline-flex items-center gap-1 px-3 py-1 rounded-full border transition-colors ${
                openccEnabled
                  ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40 font-semibold'
                  : 'bg-white/70 dark:bg-gray-900/60 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-800'
              }`}
              title="使用 OpenCC 自动进行简繁中文归一转换与匹配"
            >
              <Languages className="w-3.5 h-3.5" />
              <span>简繁转换 (OpenCC)</span>
            </button>

            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className={`inline-flex items-center gap-1 px-3 py-1 rounded-full border transition-colors ${
                showAdvanced || selectedSourceKeys.length > 0 || maxPages > 1
                  ? 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/40 font-semibold'
                  : 'bg-white/70 dark:bg-gray-900/60 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-800'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>
                高级选项
                {selectedSourceKeys.length > 0 ? ` (${selectedSourceKeys.length}源)` : ''}
                {maxPages > 1 ? ` · ${maxPages}页` : ''}
              </span>
            </button>
          </div>
        )}

        {/* Collapsible Advanced Search Panel */}
        {tab === 'sources' && showAdvanced && (
          <div className="p-4 rounded-2xl bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-800 shadow-sm space-y-3 text-xs animate-fade-in">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="font-semibold">单源最大拉取页数</span>
                <input
                  type="range"
                  min={1}
                  max={configuredMaxPage}
                  value={maxPages}
                  onChange={(e) => setMaxPages(Number(e.target.value))}
                  className="prism-slider w-28"
                />
                <span className="font-mono text-brand-600 dark:text-brand-400">
                  {maxPages} / {configuredMaxPage} 页
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await api.searchStreamClearCache();
                    showToast('已清空搜索缓存', 'success');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
                >
                  清空搜索缓存
                </button>
                {submitted && (
                  <button
                    type="button"
                    onClick={() => void startStreamSearch(submitted, true)}
                    className="px-3 py-1 rounded-lg bg-brand-600 hover:bg-brand-500 text-white font-semibold"
                  >
                    应用并重搜
                  </button>
                )}
              </div>
            </div>

            {availableSources.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-gray-200/60 dark:border-gray-800">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-gray-600 dark:text-gray-300">
                    限定检索视频源（未勾选 = 搜索全部 {availableSources.length} 个普通源）
                  </span>
                  {selectedSourceKeys.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedSourceKeys([])}
                      className="text-brand-600 dark:text-brand-400 hover:underline"
                    >
                      恢复全部
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pt-1">
                  {availableSources.map((src) => {
                    const checked = selectedSourceKeys.includes(src.key);
                    return (
                      <button
                        key={src.key}
                        type="button"
                        onClick={() => toggleSourceSelection(src.key)}
                        className={`px-2.5 py-1 rounded-full text-[11px] border transition-colors ${
                          checked
                            ? 'bg-brand-500 text-white border-brand-400 font-medium'
                            : 'bg-gray-100/80 dark:bg-gray-800/70 text-gray-600 dark:text-gray-300 border-transparent hover:border-brand-500/40'
                        }`}
                      >
                        {src.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Search History */}
        {!submitted && history.length > 0 && (
          <div className="pt-2 space-y-2.5">
            <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <Clock className="w-3.5 h-3.5" />
                最近搜索
              </span>
              <button
                type="button"
                onClick={async () => {
                  await api.clearSearchHistory();
                  setHistory([]);
                }}
                className="inline-flex items-center gap-1 hover:text-red-500 transition-colors"
              >
                <Trash2 className="w-3 h-3" />
                清空
              </button>
            </div>
            <div className="flex flex-wrap gap-2">
              {history.map((kw) => (
                <span
                  key={kw}
                  className="group inline-flex items-center gap-1 pl-3 pr-1.5 py-1 rounded-full text-xs bg-gray-100 hover:bg-brand-500/15 dark:bg-gray-800/80 dark:hover:bg-brand-500/20 text-gray-700 dark:text-gray-200 transition-colors"
                >
                  <button type="button" onClick={() => void handleSubmit(undefined, kw)}>
                    {kw}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.removeSearchHistory(kw);
                      await loadHistory();
                    }}
                    className="p-0.5 rounded-full text-gray-400 hover:text-red-500"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ─── TAB 1: Streaming Multi-Source Search ─── */}
      {submitted && tab === 'sources' && (
        <div className="space-y-4">
          {/* Live streaming progress bar */}
          <div className="rounded-2xl p-3.5 bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                {sourceStreaming ? (
                  <Loader2 className="w-4 h-4 animate-spin text-brand-500 flex-shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                )}
                <span className="font-semibold">
                  {sourceStreaming
                    ? `流式检索中 ${streamStats.completedSources} / ${streamStats.totalSources} 源...`
                    : streamStats.cancelled
                      ? `已中止（已完成 ${streamStats.completedSources} / ${streamStats.totalSources} 源）`
                      : `已完成 ${streamStats.completedSources} / ${streamStats.totalSources} 源`}
                </span>
                <span className="font-mono text-gray-500 dark:text-gray-400">
                  原始 {sourceResults.length} 条
                  {aggregatedMode ? ` · 聚合 ${aggregatedGroups.length} 部` : ''}
                  {streamStats.failedSources > 0 ? ` · ${streamStats.failedSources} 源异常` : ''}
                  {streamStats.durationMs > 0
                    ? ` · ${(streamStats.durationMs / 1000).toFixed(2)}s`
                    : ''}
                </span>
                {streamStats.fromCache && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] font-semibold">
                    缓存命中
                  </span>
                )}
                {altScriptQuery && (
                  <button
                    type="button"
                    onClick={() => void handleSubmit(undefined, altScriptQuery, true)}
                    className="px-2 py-0.5 rounded-full bg-sky-500/12 hover:bg-sky-500/20 text-sky-700 dark:text-sky-300 text-[11px]"
                  >
                    也搜「{altScriptQuery}」
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {sourceProgress.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSourcePills((v) => !v)}
                    className="px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-[11px]"
                  >
                    {showSourcePills ? '收起各源状态' : `各源状态 (${sourceProgress.length})`}
                  </button>
                )}
                {sourceStreaming ? (
                  <button
                    type="button"
                    onClick={() => void stopStreamSearch()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-300 font-semibold text-[11px]"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    停止
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void startStreamSearch(submitted, true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-[11px]"
                    title="忽略缓存强制重新流式搜索"
                  >
                    <RefreshCw className="w-3 h-3" />
                    刷新
                  </button>
                )}
              </div>
            </div>

            {streamStats.totalSources > 0 && (
              <div className="h-1.5 w-full rounded-full bg-gray-200/80 dark:bg-gray-800 overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    streamStats.cancelled ? 'bg-amber-500' : 'bg-brand-500'
                  }`}
                  style={{ width: `${sourceStreaming ? Math.max(6, progressPct) : 100}%` }}
                />
              </div>
            )}

            {showSourcePills && sourceProgress.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1 max-h-28 overflow-y-auto">
                {sourceProgress.map((p) => (
                  <span
                    key={p.sourceKey}
                    title={p.error || `${p.latencyMs}ms`}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                      p.status === 'ok'
                        ? p.count > 0
                          ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                          : 'bg-gray-100 dark:bg-gray-800 text-gray-500 border-gray-200 dark:border-gray-700'
                        : 'bg-red-500/10 text-red-600 dark:text-red-300 border-red-500/25'
                    }`}
                  >
                    {p.status === 'error' && <XCircle className="w-2.5 h-2.5" />}
                    {p.sourceName}: {p.status === 'ok' ? p.count : '失败'}
                    {p.latencyMs > 0 ? ` (${p.latencyMs}ms)` : ''}
                  </span>
                ))}
              </div>
            )}
          </div>

          {sourceError && (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-500">
              {sourceError}
            </div>
          )}

          {sourceResults.length > 0 && (
            <SearchResultFilter
              value={filter}
              onChange={setFilter}
              years={filterBuckets.years}
              types={filterBuckets.types}
              sources={filterBuckets.sources}
              aggregated={aggregatedMode}
              totalBefore={exactFilteredRaw.length}
              totalAfter={aggregatedMode ? aggregatedGroups.length : filteredIndividual.length}
            />
          )}

          {!sourceStreaming && renderedSourceCards.length === 0 && !sourceError ? (
            <div className="py-16 text-center space-y-3">
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {streamStats.totalSources === 0
                  ? '暂无已启用的普通视频源，请先在设置中心添加 CMS 源、脚本源或 TVBox 订阅'
                  : sourceResults.length > 0
                    ? '当前精准搜索或筛选条件下无匹配结果，可关闭精准搜索或重置筛选'
                    : `已流式检索 ${streamStats.totalSources} 个视频源，未找到「${submitted}」`}
              </p>
              <div className="flex justify-center gap-2 flex-wrap">
                {exactSearch && sourceResults.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setExactSearch(false)}
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-amber-500 text-white"
                  >
                    关闭精准搜索
                  </button>
                )}
                {streamStats.totalSources === 0 && (
                  <button
                    type="button"
                    onClick={() => navigate({ name: 'settings', tab: 'sources' })}
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-brand-600 text-white"
                  >
                    配置视频源
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setTab('pansou')}
                  className="px-4 py-1.5 rounded-lg text-xs font-medium bg-gray-200 dark:bg-gray-800"
                >
                  去 PanSou 盘搜
                </button>
              </div>
            </div>
          ) : (
            <VirtualScrollableGrid gridClassName={GRID_CLS}>
              {renderedSourceCards}
            </VirtualScrollableGrid>
          )}
        </div>
      )}

      {/* ─── TAB 2: PanSou Search ─── */}
      {submitted && tab === 'pansou' && (
        <div className="max-w-5xl mx-auto">
          <PansouPanel key={submitted} keyword={submitted} autoSearch />
        </div>
      )}

      {/* Aggregated Multi-Source Picker Drawer */}
      <Drawer
        open={Boolean(pickedGroup)}
        onClose={() => setPickedGroup(null)}
        title={pickedGroup?.title || ''}
        subtitle={
          pickedGroup
            ? `聚合命中 ${pickedGroup.items.length} 条记录（${pickedGroup.sourceKeys.length} 个视频源）`
            : ''
        }
        placement="right"
        widthClass="w-full max-w-md"
      >
        {pickedGroup && (
          <div className="space-y-3 text-xs">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const g = pickedGroup;
                  setPickedGroup(null);
                  navigate({
                    name: 'detail',
                    mediaType: g.maxEpisodes > 1 ? 'tv' : 'movie',
                    doubanId: g.doubanId ? String(g.doubanId) : undefined,
                    title: g.title,
                    seed: {
                      title: g.title,
                      posterUrl: g.poster,
                      year: g.year,
                      voteAverage: g.rating,
                      episodeCount: g.maxEpisodes,
                    },
                  });
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 font-medium"
              >
                <Info className="w-3.5 h-3.5" />
                <span>详情 / 剧照 / 豆瓣短评</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const first = pickedGroup.items[0];
                  setPickedGroup(null);
                  void openSourceItemAndPlay(first);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-semibold"
              >
                <Play className="w-3.5 h-3.5 fill-white" />
                <span>播放首选源</span>
              </button>
            </div>

            <div className="space-y-2 pt-1">
              {pickedGroup.items.map((it) => (
                <button
                  key={`${it.source}+${it.id}`}
                  type="button"
                  onClick={() => {
                    setPickedGroup(null);
                    void openSourceItemAndPlay(it);
                  }}
                  className="w-full flex items-center justify-between gap-3 p-3 rounded-xl bg-gray-50 hover:bg-brand-500/12 dark:bg-gray-800/60 dark:hover:bg-brand-500/15 border border-gray-200/70 dark:border-gray-700/70 text-left transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-bold text-gray-900 dark:text-gray-100">
                        {it.sourceName || it.source}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-gray-200/80 dark:bg-gray-700 text-[10px] font-mono uppercase">
                        {it.sourceKind || 'cms'}
                      </span>
                      {it.year && <span className="text-[10px] text-gray-400">{it.year}</span>}
                    </div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate mt-0.5">
                      {it.title}
                      {it.typeName ? ` · ${it.typeName}` : ''}
                    </div>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <div className="text-[11px] font-semibold text-brand-600 dark:text-brand-400">
                      {it.vodRemarks || (it.episodeCount > 1 ? `${it.episodeCount} 集` : '正片')}
                    </div>
                    {sourceWeights[it.source] ? (
                      <div className="text-[10px] text-gray-400 font-mono">
                        权重 {sourceWeights[it.source]}
                      </div>
                    ) : null}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
};
