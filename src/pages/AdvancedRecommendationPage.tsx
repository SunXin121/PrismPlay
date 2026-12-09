import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Loader2, RefreshCw, Settings, Sparkles } from 'lucide-react';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import { VideoCard } from '@/components/VideoCard';
import {
  api,
  buildLocalProxyImageUrl,
  getErrorMessage,
  isTauriRuntime,
} from '@/lib/api';
import { getRouteSnapshotKey } from '@/lib/router';
import { useApp } from '@/store/appStore';
import type { CmsVideoItem, SourceScriptSummary } from '@/types';

interface AdvRecSnapshot {
  sources: SourceScriptSummary[];
  selectedKey: string;
  items: CmsVideoItem[];
  page: number;
  hasMore: boolean;
  scrollY: number;
}

interface AdvancedRecommendationPageProps {
  initialSource?: string;
}

function dedupeItems(existing: CmsVideoItem[], incoming: CmsVideoItem[]): CmsVideoItem[] {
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

export const AdvancedRecommendationPage: React.FC<AdvancedRecommendationPageProps> = ({
  initialSource = '',
}) => {
  const {
    proxyPort,
    navigate,
    replaceRoute,
    favoriteKeys,
    toggleFavorite,
    openSourceItemAndPlay,
    navigationAction,
    getPageSnapshot,
    savePageSnapshot,
    showToast,
  } = useApp();

  const snapshotKey = getRouteSnapshotKey({ name: 'advanced-recommendation' });
  const restored =
    navigationAction === 'pop'
      ? getPageSnapshot<AdvRecSnapshot>(snapshotKey)
      : undefined;

  const [sources, setSources] = useState<SourceScriptSummary[]>(restored?.sources ?? []);
  const [loadingSources, setLoadingSources] = useState(!restored);
  const [selectedKey, setSelectedKey] = useState(restored?.selectedKey ?? initialSource);
  const [items, setItems] = useState<CmsVideoItem[]>(restored?.items ?? []);
  const [page, setPage] = useState(restored?.page ?? 1);
  const [hasMore, setHasMore] = useState(restored?.hasMore ?? false);
  const [loadingItems, setLoadingItems] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [showBackTop, setShowBackTop] = useState(false);

  const skipFirstSourcesRef = useRef(Boolean(restored && restored.sources.length > 0));
  const skipFirstItemsRef = useRef(Boolean(restored && restored.items.length > 0));
  const scrollYRef = useRef(restored?.scrollY ?? 0);
  const restoredScrollRef = useRef(restored?.scrollY ?? 0);
  const reqIdRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!restored || restoredScrollRef.current <= 0) return;
    const y = restoredScrollRef.current;
    restoredScrollRef.current = 0;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'auto' }));
    });
  }, [restored]);

  useEffect(() => {
    const onScroll = () => {
      scrollYRef.current = window.scrollY;
      setShowBackTop(window.scrollY > 300);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    savePageSnapshot<AdvRecSnapshot>(snapshotKey, {
      sources,
      selectedKey,
      items,
      page,
      hasMore,
      scrollY: scrollYRef.current,
    });
  }, [sources, selectedKey, items, page, hasMore, savePageSnapshot]);

  const loadSources = useCallback(async () => {
    if (!isTauriRuntime()) {
      setLoadingSources(false);
      return;
    }
    setLoadingSources(true);
    setErrorMsg('');
    try {
      const list = await api.scriptsListRecommendSources();
      setSources(list);
      if (list.length === 0) {
        setSelectedKey('');
        setItems([]);
        setHasMore(false);
      } else {
        const preferred = initialSource || selectedKey;
        const match = list.find((s) => s.key === preferred);
        const nextKey = match ? match.key : list[0].key;
        setSelectedKey(nextKey);
      }
    } catch (e) {
      setErrorMsg(getErrorMessage(e, '加载推荐脚本源失败'));
    } finally {
      setLoadingSources(false);
    }
  }, [initialSource, selectedKey]);

  useEffect(() => {
    if (skipFirstSourcesRef.current) {
      skipFirstSourcesRef.current = false;
      return;
    }
    void loadSources();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchRecommend = useCallback(
    async (scriptKey: string, targetPage: number, append: boolean) => {
      if (!isTauriRuntime() || !scriptKey) return;
      const reqId = ++reqIdRef.current;
      if (append) setLoadingMore(true);
      else setLoadingItems(true);
      setErrorMsg('');
      try {
        const res = await api.scriptsGetRecommend(scriptKey, targetPage);
        if (reqIdRef.current !== reqId) return;
        const incoming = res.results || [];
        setItems((prev) => (append ? dedupeItems(prev, incoming) : incoming));
        setPage(targetPage);
        const more =
          res.pageCount > 0
            ? targetPage < res.pageCount && incoming.length > 0
            : incoming.length >= 12;
        setHasMore(more);
      } catch (e) {
        if (reqIdRef.current !== reqId) return;
        const msg = getErrorMessage(e, '执行脚本 recommend 失败');
        if (append) {
          showToast(msg, 'error');
          setHasMore(false);
        } else {
          setItems([]);
          setErrorMsg(msg);
          setHasMore(false);
        }
      } finally {
        if (reqIdRef.current === reqId) {
          setLoadingItems(false);
          setLoadingMore(false);
        }
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (!selectedKey) return;
    if (skipFirstItemsRef.current) {
      skipFirstItemsRef.current = false;
      return;
    }
    void fetchRecommend(selectedKey, 1, false);
  }, [selectedKey, fetchRecommend]);

  const handleLoadMore = useCallback(() => {
    if (!selectedKey || loadingItems || loadingMore || !hasMore) return;
    void fetchRecommend(selectedKey, page + 1, true);
  }, [selectedKey, loadingItems, loadingMore, hasMore, page, fetchRecommend]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || loadingItems || loadingMore) return;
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
  }, [hasMore, loadingItems, loadingMore, handleLoadMore]);

  const activeScript = useMemo(
    () => sources.find((s) => s.key === selectedKey) || null,
    [sources, selectedKey]
  );

  return (
    <div className="space-y-6 animate-fade-in pb-10">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-500 flex items-center justify-center">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">高级推荐</h1>
            {activeScript?.description && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {activeScript.description}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {selectedKey && (
            <button
              type="button"
              disabled={loadingItems}
              onClick={() => void fetchRecommend(selectedKey, 1, false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingItems ? 'animate-spin' : ''}`} />
              刷新
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate({ name: 'settings', tab: 'sources' })}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
          >
            <Settings className="w-3.5 h-3.5" />
            管理脚本源
          </button>
        </div>
      </div>

      {/* Source Capsule Switch */}
      {loadingSources ? (
        <div className="py-20 flex items-center justify-center gap-2 text-sm text-gray-500">
          <Loader2 className="w-5 h-5 animate-spin text-brand-500" />
          <span>加载推荐脚本源...</span>
        </div>
      ) : sources.length === 0 ? (
        <div className="py-24 max-w-md mx-auto text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-500/12 border border-amber-500/25 text-amber-500 flex items-center justify-center">
            <Sparkles className="w-7 h-7" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-bold text-gray-900 dark:text-white">
              暂无可用的推荐脚本源
            </h2>
          </div>
          <button
            type="button"
            onClick={() => navigate({ name: 'settings', tab: 'sources' })}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
          >
            <Settings className="w-3.5 h-3.5" />
            前往配置脚本源
          </button>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-3 flex-wrap">
            <CapsuleSwitch
              active={selectedKey}
              onChange={(key) => {
                setSelectedKey(key);
                replaceRoute({ name: 'advanced-recommendation', source: key });
              }}
              options={sources.map((s) => ({
                label: s.name,
                value: s.key,
              }))}
            />
            {activeScript && (
              <span className="text-[11px] font-mono text-gray-400">
                script:{activeScript.key} · v{activeScript.version || '1.0.0'}
              </span>
            )}
          </div>

          {errorMsg && (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-500 flex items-center justify-between gap-2">
              <span className="break-all">{errorMsg}</span>
              <button
                type="button"
                onClick={() => void fetchRecommend(selectedKey, 1, false)}
                className="px-3 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 font-semibold whitespace-nowrap"
              >
                重试
              </button>
            </div>
          )}

          {loadingItems ? (
            <div className="py-20 flex items-center justify-center gap-2 text-sm text-gray-500">
              <Loader2 className="w-5 h-5 animate-spin text-brand-500" />
              <span>正在拉取「{activeScript?.name || selectedKey}」推荐内容...</span>
            </div>
          ) : items.length === 0 && !errorMsg ? (
            <div className="py-20 text-center text-sm text-gray-400">
              该脚本暂未返回推荐影片
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
                {items.map((item) => {
                  const favKey = `${item.source}+${item.id}`;
                  const fallback =
                    item.poster &&
                    proxyPort &&
                    !item.poster.startsWith('http://127.0.0.1:')
                      ? buildLocalProxyImageUrl(item.poster, proxyPort, item.source)
                      : undefined;
                  return (
                    <VideoCard
                      key={favKey}
                      title={item.title}
                      posterUrl={item.poster}
                      fallbackPosterUrl={fallback}
                      year={item.year}
                      rating={item.rating && item.rating > 0 ? item.rating : undefined}
                      badge={item.vodRemarks || item.typeName || undefined}
                      subText={
                        item.episodeCount > 1
                          ? `${item.episodeCount}集`
                          : item.sourceName || activeScript?.name
                      }
                      isFavorited={favoriteKeys.has(favKey)}
                      onToggleFavorite={() =>
                        void toggleFavorite({
                          key: favKey,
                          itemType: 'script',
                          title: item.title,
                          poster: item.poster,
                          year: item.year,
                          voteAverage: item.rating || 0,
                          totalEpisodes: item.episodeCount || 1,
                          source: 'script',
                          sourceName: item.sourceName || activeScript?.name || '',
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
                    className="px-5 py-2 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
                  >
                    加载更多（已加载 {items.length} 部 · 第 {page} 页）
                  </button>
                ) : (
                  <div className="text-[11px] text-gray-400 py-2">
                    已显示全部 {items.length} 部推荐影片
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}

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
    </div>
  );
};
