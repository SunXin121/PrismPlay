import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  CheckSquare,
  Compass,
  Filter,
  Loader2,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { VideoCard } from '@/components/VideoCard';
import {
  api,
  buildLocalProxyImageUrl,
  getErrorMessage,
  isTauriRuntime,
} from '@/lib/api';
import {
  getChildCategories,
  getParentCategories,
  isHierarchicalCategories,
  pickDefaultCategorySelection,
} from '@/lib/categoryTree';
import { getRouteSnapshotKey } from '@/lib/router';
import { useApp } from '@/store/appStore';
import type { CmsCategoryNode, CmsVideoItem, UnifiedSourceListItem } from '@/types';

type BrowseSourceType = 'normal' | 'tvbox' | 'script';
type ViewMode = 'browse' | 'search';

interface SourceSearchSnapshot {
  sourceType: BrowseSourceType;
  sources: UnifiedSourceListItem[];
  selectedSource: string;
  categories: CmsCategoryNode[];
  selectedParentCategory: string;
  selectedCategory: string;
  videos: CmsVideoItem[];
  page: number;
  hasMore: boolean;
  total: number;
  viewMode: ViewMode;
  searchKeyword: string;
  searchInput: string;
  scrollY: number;
}

function makeFallbackPoster(url: string, proxyPort: number, source: string): string | undefined {
  if (!url || !proxyPort) return undefined;
  if (url.startsWith('http://127.0.0.1:') || url.startsWith('http://localhost:')) {
    return undefined;
  }
  return buildLocalProxyImageUrl(url, proxyPort, source);
}

function dedupeVideos(existing: CmsVideoItem[], incoming: CmsVideoItem[]): CmsVideoItem[] {
  const seen = new Set(existing.map((v) => `${v.source}::${v.id}`));
  const merged = [...existing];
  for (const item of incoming) {
    const k = `${item.source}::${item.id}`;
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(item);
    }
  }
  return merged;
}

export const SourceSearchPage: React.FC = () => {
  const {
    settingsLoaded,
    proxyPort,
    navigate,
    favoriteKeys,
    toggleFavorite,
    openSourceItemAndPlay,
    navigationAction,
    getPageSnapshot,
    savePageSnapshot,
    showToast,
  } = useApp();

  const snapshotKey = getRouteSnapshotKey({ name: 'source-search' });
  const restored =
    navigationAction === 'pop'
      ? getPageSnapshot<SourceSearchSnapshot>(snapshotKey)
      : undefined;

  const [sourceType, setSourceType] = useState<BrowseSourceType>(restored?.sourceType ?? 'normal');
  const [sources, setSources] = useState<UnifiedSourceListItem[]>(restored?.sources ?? []);
  const [sourcesLoading, setSourcesLoading] = useState(!restored);
  const [selectedSource, setSelectedSource] = useState(restored?.selectedSource ?? '');
  const [sourceFilterOpen, setSourceFilterOpen] = useState(false);
  const [sourceFilter, setSourceFilter] = useState('');
  const [pinningKey, setPinningKey] = useState<string | null>(null);
  const [pinBatchMode, setPinBatchMode] = useState(false);
  const [selectedPinKeys, setSelectedPinKeys] = useState<Set<string>>(new Set());
  const [pinBatchBusy, setPinBatchBusy] = useState(false);
  const [confirmClearPinsOpen, setConfirmClearPinsOpen] = useState(false);

  const [categories, setCategories] = useState<CmsCategoryNode[]>(restored?.categories ?? []);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [selectedParentCategory, setSelectedParentCategory] = useState(
    restored?.selectedParentCategory ?? ''
  );
  const [selectedCategory, setSelectedCategory] = useState(restored?.selectedCategory ?? '');

  const [viewMode, setViewMode] = useState<ViewMode>(restored?.viewMode ?? 'browse');
  const [searchInput, setSearchInput] = useState(restored?.searchInput ?? '');
  const [searchKeyword, setSearchKeyword] = useState(restored?.searchKeyword ?? '');

  const [videos, setVideos] = useState<CmsVideoItem[]>(restored?.videos ?? []);
  const [page, setPage] = useState(restored?.page ?? 1);
  const [total, setTotal] = useState(restored?.total ?? 0);
  const [hasMore, setHasMore] = useState(restored?.hasMore ?? false);
  const [loadingVideos, setLoadingVideos] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [showBackTop, setShowBackTop] = useState(false);

  const skipFirstSourcesRef = useRef(Boolean(restored && restored.sources.length > 0));
  const skipFirstCategoriesRef = useRef(Boolean(restored && restored.selectedSource));
  const skipFirstVideosRef = useRef(Boolean(restored && restored.videos.length > 0));
  const scrollYRef = useRef(restored?.scrollY ?? 0);
  const restoredScrollRef = useRef(restored?.scrollY ?? 0);

  const catReqIdRef = useRef(0);
  const videoReqIdRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  // Restore scroll position cleanly after infinite list renders
  useEffect(() => {
    if (!restored || restoredScrollRef.current <= 0) return;
    const targetY = restoredScrollRef.current;
    restoredScrollRef.current = 0;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'auto' });
      });
    });
  }, [restored]);

  // Track scroll position & back-to-top button
  useEffect(() => {
    const onScroll = () => {
      scrollYRef.current = window.scrollY;
      setShowBackTop(window.scrollY > 300);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Persist snapshot continuously for instant back-navigation restore
  useEffect(() => {
    savePageSnapshot<SourceSearchSnapshot>(snapshotKey, {
      sourceType,
      sources,
      selectedSource,
      categories,
      selectedParentCategory,
      selectedCategory,
      videos,
      page,
      hasMore,
      total,
      viewMode,
      searchKeyword,
      searchInput,
      scrollY: scrollYRef.current,
    });
  }, [
    sourceType,
    sources,
    selectedSource,
    categories,
    selectedParentCategory,
    selectedCategory,
    videos,
    page,
    hasMore,
    total,
    viewMode,
    searchKeyword,
    searchInput,
    savePageSnapshot,
  ]);

  // Save final scrollY on unmount
  useEffect(() => {
    return () => {
      const existing = getPageSnapshot<SourceSearchSnapshot>(snapshotKey);
      if (existing) {
        savePageSnapshot<SourceSearchSnapshot>(snapshotKey, {
          ...existing,
          scrollY: scrollYRef.current,
        });
      }
    };
  }, [getPageSnapshot, savePageSnapshot]);

  // Load sources for active sourceType
  const loadSources = useCallback(
    async (kind: BrowseSourceType, keepSelected?: string) => {
      if (!isTauriRuntime()) {
        setSourcesLoading(false);
        return;
      }
      setSourcesLoading(true);
      setErrorMsg('');
      try {
        const list = await api.sourceBrowseListSources(kind);
        setSources(list);
        const existing = new Set(list.map((s) => s.key));
        setSelectedPinKeys((prev) => {
          if (prev.size === 0) return prev;
          let changed = false;
          const next = new Set<string>();
          for (const k of prev) {
            if (existing.has(k)) next.add(k);
            else changed = true;
          }
          return changed ? next : prev;
        });
        if (list.length === 0) {
          setSelectedSource('');
          setCategories([]);
          setSelectedParentCategory('');
          setSelectedCategory('');
          setVideos([]);
          setHasMore(false);
          setTotal(0);
        } else if (keepSelected && list.some((s) => s.key === keepSelected)) {
          setSelectedSource(keepSelected);
        } else {
          setSelectedSource(list[0].key);
        }
      } catch (e) {
        setSources([]);
        setSelectedSource('');
        setErrorMsg(getErrorMessage(e, '加载视频源列表失败'));
      } finally {
        setSourcesLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!settingsLoaded) return;
    if (skipFirstSourcesRef.current) {
      skipFirstSourcesRef.current = false;
      return;
    }
    if (sourceType === 'script') {
      setViewMode('search');
      setCategories([]);
      setSelectedParentCategory('');
      setSelectedCategory('');
      setVideos([]);
      setHasMore(false);
      setTotal(0);
    } else {
      setViewMode('browse');
      setSearchKeyword('');
    }
    void loadSources(sourceType);
  }, [sourceType, settingsLoaded, loadSources]);

  // Load categories when selectedSource changes (CMS & TVBox)
  useEffect(() => {
    if (!settingsLoaded || !selectedSource) return;
    if (skipFirstCategoriesRef.current) {
      skipFirstCategoriesRef.current = false;
      return;
    }
    if (sourceType === 'script') {
      setCategories([]);
      setSelectedParentCategory('');
      setSelectedCategory('');
      return;
    }
    const reqId = ++catReqIdRef.current;
    setCategoriesLoading(true);
    setErrorMsg('');
    setCategories([]);
    setSelectedParentCategory('');
    setSelectedCategory('');
    setVideos([]);
    setPage(1);
    setHasMore(false);
    setTotal(0);

    api
      .sourceBrowseCategories(selectedSource)
      .then((raw) => {
        if (catReqIdRef.current !== reqId) return;
        const normalized: CmsCategoryNode[] =
          raw.length > 0
            ? raw
            : [
                {
                  id: '',
                  name: sourceType === 'tvbox' ? '首页推荐' : '全部影片',
                  pid: '0',
                },
              ];
        setCategories(normalized);
        const def = pickDefaultCategorySelection(normalized);
        setSelectedParentCategory(def.parent);
        setSelectedCategory(def.category);
      })
      .catch((e) => {
        if (catReqIdRef.current !== reqId) return;
        const fallback: CmsCategoryNode[] = [
          {
            id: '',
            name: sourceType === 'tvbox' ? '首页推荐' : '全部影片',
            pid: '0',
          },
        ];
        setCategories(fallback);
        setSelectedParentCategory('');
        setSelectedCategory('');
        setErrorMsg(getErrorMessage(e, '加载分类失败'));
      })
      .finally(() => {
        if (catReqIdRef.current === reqId) {
          setCategoriesLoading(false);
        }
      });
  }, [selectedSource, sourceType, settingsLoaded]);

  // Fetch video page (browse or single-source search)
  const fetchVideos = useCallback(
    async (opts: {
      sourceKey: string;
      mode: ViewMode;
      categoryId: string;
      keyword: string;
      targetPage: number;
      append: boolean;
    }) => {
      if (!isTauriRuntime() || !opts.sourceKey) return;
      if (opts.mode === 'search' && !opts.keyword.trim()) {
        setVideos([]);
        setHasMore(false);
        setTotal(0);
        return;
      }
      const reqId = ++videoReqIdRef.current;
      if (opts.append) setLoadingMore(true);
      else setLoadingVideos(true);
      setErrorMsg('');

      try {
        const res =
          opts.mode === 'search'
            ? await api.sourceBrowseSearch(
                opts.sourceKey,
                opts.keyword.trim(),
                opts.targetPage
              )
            : await api.sourceBrowseVideos(
                opts.sourceKey,
                opts.categoryId,
                opts.targetPage
              );
        if (videoReqIdRef.current !== reqId) return;
        const incoming = res.results || [];
        setVideos((prev) => (opts.append ? dedupeVideos(prev, incoming) : incoming));
        setPage(opts.targetPage);
        setTotal(res.total || 0);
        const computedHasMore =
          res.pageCount > 0
            ? opts.targetPage < res.pageCount && incoming.length > 0
            : incoming.length >= 12;
        setHasMore(computedHasMore);
      } catch (e) {
        if (videoReqIdRef.current !== reqId) return;
        const msg = getErrorMessage(e, opts.mode === 'search' ? '单源搜索失败' : '加载影片列表失败');
        if (opts.append) {
          showToast(msg, 'error');
          setHasMore(false);
        } else {
          setVideos([]);
          setErrorMsg(msg);
          setHasMore(false);
        }
      } finally {
        if (videoReqIdRef.current === reqId) {
          setLoadingVideos(false);
          setLoadingMore(false);
        }
      }
    },
    [showToast]
  );

  // Trigger page 1 browse when category is ready
  useEffect(() => {
    if (!settingsLoaded || !selectedSource) return;
    if (viewMode !== 'browse' || sourceType === 'script') return;
    if (categoriesLoading || categories.length === 0) return;
    if (skipFirstVideosRef.current) {
      skipFirstVideosRef.current = false;
      return;
    }
    void fetchVideos({
      sourceKey: selectedSource,
      mode: 'browse',
      categoryId: selectedCategory,
      keyword: '',
      targetPage: 1,
      append: false,
    });
  }, [
    settingsLoaded,
    selectedSource,
    selectedCategory,
    viewMode,
    sourceType,
    categoriesLoading,
    categories.length,
    fetchVideos,
  ]);

  // Trigger page 1 search when switching source in search mode with existing keyword
  useEffect(() => {
    if (!settingsLoaded || !selectedSource) return;
    if (viewMode !== 'search' || !searchKeyword.trim()) return;
    if (skipFirstVideosRef.current) {
      skipFirstVideosRef.current = false;
      return;
    }
    void fetchVideos({
      sourceKey: selectedSource,
      mode: 'search',
      categoryId: '',
      keyword: searchKeyword,
      targetPage: 1,
      append: false,
    });
  }, [settingsLoaded, selectedSource, viewMode, searchKeyword, fetchVideos]);

  const handleLoadMore = useCallback(() => {
    if (loadingVideos || loadingMore || !hasMore || !selectedSource) return;
    void fetchVideos({
      sourceKey: selectedSource,
      mode: viewMode,
      categoryId: selectedCategory,
      keyword: searchKeyword,
      targetPage: page + 1,
      append: true,
    });
  }, [
    loadingVideos,
    loadingMore,
    hasMore,
    selectedSource,
    viewMode,
    selectedCategory,
    searchKeyword,
    page,
    fetchVideos,
  ]);

  // Infinite scroll IntersectionObserver
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || loadingVideos || loadingMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          handleLoadMore();
        }
      },
      { rootMargin: '280px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, loadingVideos, loadingMore, handleLoadMore]);

  const handleTogglePin = async (e: React.MouseEvent, key: string) => {
    e.stopPropagation();
    setPinningKey(key);
    try {
      await api.sourcesTogglePin(key);
      await loadSources(sourceType, selectedSource);
    } catch (err) {
      showToast(getErrorMessage(err, '更新置顶状态失败'), 'error');
    } finally {
      setPinningKey(null);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const kw = searchInput.trim();
    if (!kw) {
      if (sourceType !== 'script') {
        setViewMode('browse');
        setSearchKeyword('');
      }
      return;
    }
    setViewMode('search');
    setSearchKeyword(kw);
    if (selectedSource) {
      void fetchVideos({
        sourceKey: selectedSource,
        mode: 'search',
        categoryId: '',
        keyword: kw,
        targetPage: 1,
        append: false,
      });
    }
  };

  const filteredSources = useMemo(() => {
    const q = sourceFilter.trim().toLowerCase();
    if (!q) return sources;
    return sources.filter(
      (s) => s.name.toLowerCase().includes(q) || s.key.toLowerCase().includes(q)
    );
  }, [sources, sourceFilter]);

  const pinnedSources = useMemo(() => sources.filter((s) => s.isPinned), [sources]);

  const filteredSourceKeys = useMemo(
    () => filteredSources.map((s) => s.key),
    [filteredSources]
  );

  const selectedVisibleSources = useMemo(
    () => filteredSources.filter((s) => selectedPinKeys.has(s.key)),
    [filteredSources, selectedPinKeys]
  );

  const selectedUnpinned = useMemo(
    () => selectedVisibleSources.filter((s) => !s.isPinned),
    [selectedVisibleSources]
  );

  const selectedPinned = useMemo(
    () => selectedVisibleSources.filter((s) => s.isPinned),
    [selectedVisibleSources]
  );

  const allFilteredSelected =
    filteredSources.length > 0 && selectedVisibleSources.length === filteredSources.length;

  const toggleSelectPinKey = (key: string) => {
    setSelectedPinKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleToggleSelectAllPins = () => {
    setSelectedPinKeys((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const k of filteredSourceKeys) next.delete(k);
      } else {
        for (const k of filteredSourceKeys) next.add(k);
      }
      return next;
    });
  };

  const handleInvertPinSelection = () => {
    setSelectedPinKeys((prev) => {
      const next = new Set(prev);
      for (const k of filteredSourceKeys) {
        if (next.has(k)) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  };

  const handleClearPinSelection = () => {
    setSelectedPinKeys((prev) => {
      const next = new Set(prev);
      for (const k of filteredSourceKeys) next.delete(k);
      return next;
    });
  };

  const handleExitPinBatch = () => {
    setPinBatchMode(false);
    setSelectedPinKeys(new Set());
    setConfirmClearPinsOpen(false);
  };

  const handleBatchSetPin = async (pin: boolean) => {
    const targets = pin ? selectedUnpinned : selectedPinned;
    if (targets.length === 0 || pinBatchBusy) return;
    setPinBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const src of targets) {
        try {
          await api.sourcesTogglePin(src.key);
          succeeded.push(src.key);
        } catch {
          failed += 1;
        }
      }
      await loadSources(sourceType, selectedSource);
      if (succeeded.length > 0) {
        setSelectedPinKeys((prev) => {
          const next = new Set(prev);
          for (const k of succeeded) next.delete(k);
          return next;
        });
      }
      const label = pin ? '置顶' : '取消置顶';
      if (failed === 0) {
        showToast(`已${label} ${succeeded.length} 个视频源`, 'success');
      } else if (succeeded.length === 0) {
        showToast(`批量${label}失败（${failed} 个）`, 'error');
      } else {
        showToast(`已${label} ${succeeded.length} 个，失败 ${failed} 个`, 'info');
      }
    } finally {
      setPinBatchBusy(false);
    }
  };

  const handleClearAllPins = async () => {
    const targets = pinnedSources;
    if (targets.length === 0 || pinBatchBusy) return;
    setPinBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const src of targets) {
        try {
          await api.sourcesTogglePin(src.key);
          succeeded.push(src.key);
        } catch {
          failed += 1;
        }
      }
      await loadSources(sourceType, selectedSource);
      if (succeeded.length > 0) {
        setSelectedPinKeys((prev) => {
          const next = new Set(prev);
          for (const k of succeeded) next.delete(k);
          return next;
        });
      }
      setConfirmClearPinsOpen(false);
      if (failed === 0) {
        showToast(`已清空 ${succeeded.length} 个置顶视频源`, 'info');
      } else if (succeeded.length === 0) {
        showToast(`清空置顶失败（${failed} 个）`, 'error');
      } else {
        showToast(`已取消置顶 ${succeeded.length} 个，失败 ${failed} 个`, 'info');
      }
    } finally {
      setPinBatchBusy(false);
    }
  };

  const hierarchical = useMemo(() => isHierarchicalCategories(categories), [categories]);
  const parentCategories = useMemo(
    () => (hierarchical ? getParentCategories(categories) : categories),
    [hierarchical, categories]
  );
  const childCategories = useMemo(
    () =>
      hierarchical && selectedParentCategory
        ? getChildCategories(categories, selectedParentCategory)
        : [],
    [hierarchical, categories, selectedParentCategory]
  );

  const activeSourceObj = useMemo(
    () => sources.find((s) => s.key === selectedSource) || null,
    [sources, selectedSource]
  );

  const accentPillActive =
    'bg-brand-600 text-white border-brand-600 shadow-sm shadow-brand-600/25';

  const accentSubActive =
    'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40 font-semibold';

  return (
    <div className="space-y-5 animate-fade-in pb-10">
      {/* Header Row */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-brand-500/15 border border-brand-500/30 text-brand-500 flex items-center justify-center">
            <Compass className="w-5 h-5" />
          </div>
          <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">源站寻片</h1>
        </div>

        <CapsuleSwitch
          size="sm"
          active={sourceType}
          onChange={(v) => {
            setSourceType(v as BrowseSourceType);
            handleExitPinBatch();
          }}
          options={[
            { label: '视频源', value: 'normal' },
            { label: 'TVBox', value: 'tvbox' },
            { label: '脚本源', value: 'script' },
          ]}
        />
      </div>

      {/* Sources Selector Card */}
      <div className="rounded-2xl p-4 bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 space-y-3 shadow-sm">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-xs font-semibold text-gray-700 dark:text-gray-300">
            <span>
              视频源 ({filteredSources.length}
              {sourceFilter ? ` / ${sources.length}` : ''})
            </span>
            {activeSourceObj && (
              <span className="text-[11px] font-normal text-gray-400">
                · 当前：{activeSourceObj.name}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {sourceFilterOpen && (
              <div className="relative">
                <input
                  type="text"
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value)}
                  placeholder="过滤源名称..."
                  autoFocus
                  className="pl-2.5 pr-7 py-1 rounded-lg text-xs bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500 w-40"
                />
                {sourceFilter && (
                  <button
                    type="button"
                    onClick={() => setSourceFilter('')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
            {sources.length > 0 && !pinBatchMode && pinnedSources.length > 0 && (
              <button
                type="button"
                disabled={pinBatchBusy}
                onClick={() => setConfirmClearPinsOpen(true)}
                title="取消当前分类下全部置顶视频源"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300 hover:text-red-500 transition-colors disabled:opacity-45"
              >
                <PinOff className="w-3 h-3" />
                清空置顶 ({pinnedSources.length})
              </button>
            )}
            {sources.length > 0 && (
              <button
                type="button"
                disabled={pinBatchBusy}
                onClick={() => {
                  if (pinBatchMode) {
                    handleExitPinBatch();
                  } else {
                    setPinBatchMode(true);
                    setSelectedPinKeys(new Set());
                  }
                }}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs transition-colors disabled:opacity-45 ${
                  pinBatchMode
                    ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400 border border-brand-500/40 font-medium'
                    : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300'
                }`}
              >
                <Pin className="w-3 h-3" />
                {pinBatchMode ? '退出批量' : '批量置顶'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSourceFilterOpen((v) => !v);
                if (sourceFilterOpen) setSourceFilter('');
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs transition-colors ${
                sourceFilterOpen
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300'
              }`}
            >
              <Filter className="w-3 h-3" />
              筛选
            </button>
            <button
              type="button"
              onClick={() => void loadSources(sourceType, selectedSource)}
              className="p-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300"
              title="刷新源列表"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${sourcesLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {sourcesLoading ? (
          <div className="py-4 flex items-center gap-2 text-xs text-gray-400">
            <Loader2 className="w-4 h-4 animate-spin" />
            正在读取可用视频源...
          </div>
        ) : sources.length === 0 ? (
          <div className="py-6 text-center space-y-2.5">
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {sourceType === 'tvbox'
                ? '尚未加载可用的 TVBox 桥接站点'
                : sourceType === 'script'
                  ? '尚未启用任何视频源脚本'
                  : '尚未配置任何启用的 CMS 视频源'}
            </p>
            <button
              type="button"
              onClick={() => navigate({ name: 'settings', tab: 'sources' })}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
            >
              <Settings className="w-3.5 h-3.5" />
              前往配置视频源
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            {pinBatchMode && (
              <BatchActionBar
                compact
                selectedCount={selectedVisibleSources.length}
                totalCount={filteredSources.length}
                allSelected={allFilteredSelected}
                onToggleSelectAll={handleToggleSelectAllPins}
                onInvertSelection={handleInvertPinSelection}
                onClearSelection={handleClearPinSelection}
                onExit={handleExitPinBatch}
                busy={pinBatchBusy}
              >
                <button
                  type="button"
                  disabled={pinBatchBusy || selectedUnpinned.length === 0}
                  onClick={() => void handleBatchSetPin(true)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-brand-600 hover:bg-brand-500 text-white transition-colors disabled:opacity-45"
                >
                  <Pin className="w-3 h-3" />
                  <span>
                    置顶所选{selectedUnpinned.length > 0 ? ` (${selectedUnpinned.length})` : ''}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={pinBatchBusy || selectedPinned.length === 0}
                  onClick={() => void handleBatchSetPin(false)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border bg-white/80 dark:bg-gray-900/75 border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 hover:text-brand-600 dark:hover:text-brand-400 transition-colors disabled:opacity-45"
                >
                  <PinOff className="w-3 h-3" />
                  <span>
                    取消置顶{selectedPinned.length > 0 ? ` (${selectedPinned.length})` : ''}
                  </span>
                </button>
                {pinnedSources.length > 0 && (
                  <button
                    type="button"
                    disabled={pinBatchBusy}
                    onClick={() => setConfirmClearPinsOpen(true)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-400 border border-red-500/30 transition-colors disabled:opacity-45"
                  >
                    <span>清空置顶 ({pinnedSources.length})</span>
                  </button>
                )}
              </BatchActionBar>
            )}
            <div className="flex items-center gap-1.5 flex-wrap max-h-40 overflow-y-auto pr-1">
              {filteredSources.map((src) => {
                const active = src.key === selectedSource;
                const isSelected = selectedPinKeys.has(src.key);
                return (
                  <div
                    key={src.key}
                    onClick={() => {
                      if (pinBatchMode) {
                        toggleSelectPinKey(src.key);
                        return;
                      }
                      if (src.key !== selectedSource) {
                        setSelectedSource(src.key);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (pinBatchMode) {
                          toggleSelectPinKey(src.key);
                        } else {
                          setSelectedSource(src.key);
                        }
                      }
                    }}
                    className={`group inline-flex items-center gap-1 ${
                      pinBatchMode ? 'px-2.5' : 'pl-3 pr-1.5'
                    } py-1 rounded-full text-xs border cursor-pointer transition-all select-none ${
                      pinBatchMode
                        ? isSelected
                          ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500 font-semibold'
                          : 'bg-gray-50 dark:bg-gray-800/80 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-gray-700 hover:border-brand-500/45'
                        : active
                          ? accentPillActive
                          : 'bg-gray-50 dark:bg-gray-800/80 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-gray-700 hover:border-brand-500/40'
                    }`}
                  >
                    {pinBatchMode &&
                      (isSelected ? (
                        <CheckSquare className="w-3.5 h-3.5 text-brand-500 flex-shrink-0" />
                      ) : (
                        <Square className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" />
                      ))}
                    {src.isPinned && (
                      <Pin
                        className={`w-3 h-3 flex-shrink-0 ${
                          !pinBatchMode && active ? 'text-white' : 'text-amber-500'
                        }`}
                      />
                    )}
                    <span className="font-medium truncate max-w-[160px]">{src.name}</span>
                    {!pinBatchMode && (
                      <button
                        type="button"
                        disabled={pinningKey === src.key}
                        onClick={(e) => void handleTogglePin(e, src.key)}
                        title={src.isPinned ? '取消置顶' : '置顶此源'}
                        className={`p-0.5 rounded-full transition-opacity ${
                          src.isPinned
                            ? 'opacity-90'
                            : 'opacity-35 group-hover:opacity-100'
                        } ${
                          active
                            ? 'hover:bg-white/20 text-white'
                            : 'hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-400 hover:text-amber-500'
                        }`}
                      >
                        {src.isPinned ? (
                          <PinOff className="w-2.5 h-2.5" />
                        ) : (
                          <Pin className="w-2.5 h-2.5" />
                        )}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Single-source Search Bar & Category Tree */}
        {selectedSource && (
          <div className="space-y-3 pt-3 border-t border-gray-200/70 dark:border-gray-800">
            <form onSubmit={handleSearchSubmit} className="flex items-center gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={`在「${activeSourceObj?.name || selectedSource}」内搜索片名...`}
                  className="w-full pl-9 pr-8 py-2 rounded-xl text-xs sm:text-sm bg-gray-50 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      if (sourceType !== 'script') {
                        setViewMode('browse');
                        setSearchKeyword('');
                      } else {
                        setSearchKeyword('');
                        setVideos([]);
                      }
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs font-semibold text-white transition-colors bg-brand-600 hover:bg-brand-500"
              >
                单源搜索
              </button>
              {viewMode === 'search' && sourceType !== 'script' && (
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('browse');
                    setSearchKeyword('');
                    setSearchInput('');
                  }}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  返回分类浏览
                </button>
              )}
            </form>

            {sourceType === 'script' ? (
              <div className="text-[11px] text-gray-500 dark:text-gray-400">
                脚本源仅支持关键词搜索，推荐内容请前往「高级推荐」页。
              </div>
            ) : viewMode === 'browse' ? (
              categoriesLoading ? (
                <div className="flex items-center gap-2 text-xs text-gray-400 py-1">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  解析站点分类树...
                </div>
              ) : (
                <div className="space-y-2">
                  {/* Primary / Flat Row */}
                  <div className="flex items-start gap-2">
                    {hierarchical && (
                      <span className="text-[11px] font-semibold text-gray-400 py-1 whitespace-nowrap w-14 flex-shrink-0">
                        一级类型
                      </span>
                    )}
                    <div className="flex items-center gap-1.5 flex-wrap flex-1">
                      {parentCategories.map((cat) => {
                        const isActive = hierarchical
                          ? selectedParentCategory === cat.id
                          : selectedCategory === cat.id;
                        return (
                          <button
                            key={cat.id || '__all'}
                            type="button"
                            onClick={() => {
                              if (hierarchical) {
                                setSelectedParentCategory(cat.id);
                                const kids = getChildCategories(categories, cat.id);
                                setSelectedCategory(kids.length > 0 ? kids[0].id : cat.id);
                              } else {
                                setSelectedCategory(cat.id);
                              }
                            }}
                            className={`px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                              isActive
                                ? accentSubActive
                                : 'bg-transparent text-gray-600 dark:text-gray-300 border-transparent hover:bg-gray-100 dark:hover:bg-gray-800'
                            }`}
                          >
                            {cat.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Secondary Child Row */}
                  {hierarchical && childCategories.length > 0 && (
                    <div className="flex items-start gap-2 pt-1.5 border-t border-dashed border-gray-200/70 dark:border-gray-800">
                      <span className="text-[11px] font-semibold text-gray-400 py-1 whitespace-nowrap w-14 flex-shrink-0">
                        二级分类
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap flex-1">
                        {childCategories.map((child) => {
                          const isActive = selectedCategory === child.id;
                          return (
                            <button
                              key={child.id}
                              type="button"
                              onClick={() => setSelectedCategory(child.id)}
                              className={`px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                                isActive
                                  ? accentSubActive
                                  : 'bg-gray-50/80 dark:bg-gray-800/50 text-gray-600 dark:text-gray-300 border-gray-200/60 dark:border-gray-700/50 hover:bg-gray-100 dark:hover:bg-gray-800'
                              }`}
                            >
                              {child.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )
            ) : (
              <div className="text-xs text-gray-500 dark:text-gray-400">
                当前搜索：<strong className="text-gray-900 dark:text-white">「{searchKeyword}」</strong>
                {total > 0 && <span className="ml-2 font-mono text-[11px]">共 {total} 条</span>}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Video Grid */}
      {errorMsg && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-500 flex items-center justify-between gap-2">
          <span className="break-all">{errorMsg}</span>
          {selectedSource && (
            <button
              type="button"
              onClick={() =>
                void fetchVideos({
                  sourceKey: selectedSource,
                  mode: viewMode,
                  categoryId: selectedCategory,
                  keyword: searchKeyword,
                  targetPage: 1,
                  append: false,
                })
              }
              className="px-3 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 font-semibold whitespace-nowrap"
            >
              重试
            </button>
          )}
        </div>
      )}

      {selectedSource && loadingVideos ? (
        <div className="py-20 flex items-center justify-center gap-2 text-sm text-gray-500">
          <Loader2 className="w-5 h-5 animate-spin text-brand-500" />
          <span>{viewMode === 'search' ? '正在搜索源站...' : '正在加载影片...'}</span>
        </div>
      ) : selectedSource && videos.length === 0 && !errorMsg ? (
        <div className="py-20 text-center space-y-2 text-gray-400">
          <Compass className="w-10 h-10 mx-auto opacity-35" />
          <p className="text-sm font-medium text-gray-600 dark:text-gray-300">
            {viewMode === 'search' && !searchKeyword
              ? '输入关键词并回车开始单源搜索'
              : viewMode === 'search'
                ? `未在当前源找到「${searchKeyword}」`
                : '该分类暂无可展示影片'}
          </p>
        </div>
      ) : videos.length > 0 ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
            {videos.map((item) => {
              const favKey = `${item.source}+${item.id}`;
              return (
                <VideoCard
                  key={favKey}
                  title={item.title}
                  posterUrl={item.poster}
                  fallbackPosterUrl={makeFallbackPoster(item.poster, proxyPort, item.source)}
                  year={item.year}
                  rating={item.rating && item.rating > 0 ? item.rating : undefined}
                  badge={item.vodRemarks || item.typeName || undefined}
                  subText={
                    item.episodeCount > 1
                      ? `${item.episodeCount}集`
                      : item.typeName || item.sourceName
                  }
                  isFavorited={favoriteKeys.has(favKey)}
                  onToggleFavorite={() =>
                    void toggleFavorite({
                      key: favKey,
                      itemType: item.sourceKind || 'cms',
                      title: item.title,
                      poster: item.poster,
                      year: item.year,
                      voteAverage: item.rating || 0,
                      totalEpisodes: item.episodeCount || 1,
                      source: item.sourceKind || 'cms',
                      sourceName: item.sourceName,
                      origin: 'vod',
                      searchTitle: item.title,
                      vodRemarks: item.vodRemarks,
                    })
                  }
                  onClick={() => void openSourceItemAndPlay(item)}
                />
              );
            })}
          </div>

          {/* Infinite scroll sentinel & manual fallback */}
          <div ref={sentinelRef} className="pt-4 flex flex-col items-center justify-center gap-2">
            {loadingMore ? (
              <div className="inline-flex items-center gap-2 text-xs text-gray-500 py-2">
                <Loader2 className="w-4 h-4 animate-spin text-brand-500" />
                正在加载第 {page + 1} 页...
              </div>
            ) : hasMore ? (
              <button
                type="button"
                onClick={handleLoadMore}
                className="px-5 py-2 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors"
              >
                加载更多（当前已加载 {videos.length} 部 · 第 {page} 页）
              </button>
            ) : (
              <div className="text-[11px] text-gray-400 py-2">
                已显示全部 {videos.length} 部影片
              </div>
            )}
          </div>
        </>
      ) : null}

      {/* Floating Back to Top */}
      {showBackTop && (
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          title="返回顶部"
          className="fixed bottom-20 md:bottom-8 right-5 z-40 w-10 h-10 rounded-full bg-white/90 dark:bg-gray-800/95 border border-gray-200 dark:border-gray-700 shadow-lg flex items-center justify-center text-gray-700 dark:text-gray-200 hover:text-brand-500 hover:scale-105 transition-all"
        >
          <ArrowUp className="w-4 h-4" />
        </button>
      )}
      <ConfirmDialog
        open={confirmClearPinsOpen}
        variant="danger"
        loading={pinBatchBusy}
        title="清空置顶视频源"
        description={`确定取消当前分类下全部 ${pinnedSources.length} 个视频源的置顶状态吗？`}
        confirmLabel={`清空置顶 (${pinnedSources.length})`}
        onCancel={() => setConfirmClearPinsOpen(false)}
        onConfirm={handleClearAllPins}
      />
    </div>
  );
};
