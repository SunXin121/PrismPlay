import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw, Settings, Smartphone } from 'lucide-react';
import { ScrollableRow } from '@/components/ScrollableRow';
import { VideoCard } from '@/components/VideoCard';
import { api, buildLocalProxyImageUrl, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { getRouteSnapshotKey } from '@/lib/router';
import { useApp } from '@/store/appStore';
import type { CmsVideoItem, DuanjuSourceInfo } from '@/types';

interface DuanjuPageProps {
  initialSourceKey?: string;
}

interface DuanjuSnapshot {
  sources: DuanjuSourceInfo[];
  activeSourceKey: string;
  activeTypeId: string;
  page: number;
  pageCount: number;
  videos: CmsVideoItem[];
  recommends: CmsVideoItem[];
}

/** Phase 5 (T5.6): Short dramas channel with CMS auto-detection, recommendation shelf & secondary category filter. */
export const DuanjuPage: React.FC<DuanjuPageProps> = ({ initialSourceKey }) => {
  const {
    proxyPort,
    favoriteKeys,
    toggleFavorite,
    openDuanjuAndPlay,
    navigate,
    navigationAction,
    getPageSnapshot,
    savePageSnapshot,
    showToast,
  } = useApp();

  const snapshotKey = getRouteSnapshotKey({ name: 'duanju' });
  const restored =
    navigationAction === 'pop' ? getPageSnapshot<DuanjuSnapshot>(snapshotKey) : undefined;

  const [sources, setSources] = useState<DuanjuSourceInfo[]>(restored?.sources ?? []);
  const [activeSourceKey, setActiveSourceKey] = useState(
    restored?.activeSourceKey ?? initialSourceKey ?? ''
  );
  const [activeTypeId, setActiveTypeId] = useState(restored?.activeTypeId ?? '');
  const [page, setPage] = useState(restored?.page ?? 1);
  const [pageCount, setPageCount] = useState(restored?.pageCount ?? 1);
  const [videos, setVideos] = useState<CmsVideoItem[]>(restored?.videos ?? []);
  const [recommends, setRecommends] = useState<CmsVideoItem[]>(restored?.recommends ?? []);
  const [loadingSources, setLoadingSources] = useState(!restored);
  const [loadingVideos, setLoadingVideos] = useState(false);

  useEffect(() => {
    savePageSnapshot<DuanjuSnapshot>(snapshotKey, {
      sources,
      activeSourceKey,
      activeTypeId,
      page,
      pageCount,
      videos,
      recommends,
    });
  }, [
    sources,
    activeSourceKey,
    activeTypeId,
    page,
    pageCount,
    videos,
    recommends,
    savePageSnapshot,
  ]);

  const detectSources = useCallback(
    async (force = false) => {
      if (!isTauriRuntime()) {
        setLoadingSources(false);
        return;
      }
      setLoadingSources(true);
      try {
        const list = await api.duanjuGetSources(force);
        setSources(list);
        if (list.length > 0) {
          const picked =
            list.find((s) => s.key === (initialSourceKey || activeSourceKey)) || list[0];
          setActiveSourceKey(picked.key);
          setActiveTypeId(picked.typeId);
          setPage(1);
          const recs = await api.duanjuGetRecommends(16).catch(() => []);
          setRecommends(recs);
        }
      } catch (e) {
        showToast(getErrorMessage(e, '检测短剧源失败'), 'error');
      } finally {
        setLoadingSources(false);
      }
    },
    [activeSourceKey, initialSourceKey, showToast]
  );

  useEffect(() => {
    if (!restored) void detectSources(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadVideos = useCallback(
    async (skey: string, tid: string, pg: number, append = false) => {
      if (!skey || !isTauriRuntime()) return;
      setLoadingVideos(true);
      try {
        const res = await api.duanjuGetVideos(skey, tid || undefined, pg);
        setPageCount(Math.max(1, res.pageCount));
        setVideos((prev) => (append ? [...prev, ...res.results] : res.results));
      } catch (e) {
        showToast(getErrorMessage(e, '加载短剧列表失败'), 'error');
      } finally {
        setLoadingVideos(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    if (activeSourceKey && (!restored || videos.length === 0)) {
      void loadVideos(activeSourceKey, activeTypeId, 1, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSourceKey, activeTypeId]);

  const activeSource = useMemo(
    () => sources.find((s) => s.key === activeSourceKey) || null,
    [sources, activeSourceKey]
  );

  const renderCard = (item: CmsVideoItem) => {
    const favKey = `${item.source}+${item.id}`;
    const fallback =
      item.poster && proxyPort && !item.poster.startsWith('http://127.0.0.1:')
        ? buildLocalProxyImageUrl(item.poster, proxyPort, item.source)
        : undefined;
    return (
      <VideoCard
        key={favKey}
        title={item.title}
        posterUrl={item.poster}
        fallbackPosterUrl={fallback}
        year={item.year}
        badge={item.vodRemarks || (item.episodeCount > 1 ? `${item.episodeCount}集` : '短剧')}
        subText={item.sourceName}
        isFavorited={favoriteKeys.has(favKey)}
        onToggleFavorite={() =>
          void toggleFavorite({
            key: favKey,
            itemType: 'cms',
            title: item.title,
            poster: item.poster,
            year: item.year,
            voteAverage: item.rating || 0,
            totalEpisodes: item.episodeCount || 1,
            source: 'cms',
            sourceName: item.sourceName,
            origin: 'vod',
            searchTitle: item.title,
            vodRemarks: item.vodRemarks,
          })
        }
        onClick={() => void openDuanjuAndPlay(item)}
      />
    );
  };

  if (!loadingSources && sources.length === 0) {
    return (
      <div className="py-24 max-w-lg mx-auto text-center space-y-4 animate-fade-in">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-purple-500/15 text-purple-500 flex items-center justify-center">
          <Smartphone className="w-7 h-7" />
        </div>
        <h1 className="text-2xl font-extrabold">热门短剧</h1>
        <p className="text-xs sm:text-sm text-gray-500 dark:text-gray-400">
          未检测到包含短剧分类的视频源
        </p>
        <div className="flex justify-center gap-2">
          <button
            type="button"
            onClick={() => void detectSources(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>重新扫描视频源</span>
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'settings', tab: 'sources' })}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-gray-100 dark:bg-gray-800"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>管理视频源</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl sm:text-2xl font-extrabold flex items-center gap-2">
          <Smartphone className="w-5 h-5 text-purple-500" />
          <span>热门短剧</span>
        </h1>
        <button
          type="button"
          disabled={loadingSources}
          onClick={() => void detectSources(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingSources ? 'animate-spin' : ''}`} />
          <span>刷新 ({sources.length})</span>
        </button>
      </div>

      {/* Recommendations Shelf */}
      {recommends.length > 0 && (
        <ScrollableRow title="精选推荐">
          {recommends.map((item) => (
            <div key={`rec-${item.source}+${item.id}`} className="w-32 sm:w-40 flex-shrink-0">
              {renderCard(item)}
            </div>
          ))}
        </ScrollableRow>
      )}

      {/* Source Tabs */}
      {sources.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            {sources.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => {
                  setActiveSourceKey(s.key);
                  setActiveTypeId(s.typeId);
                  setPage(1);
                  setVideos([]);
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                  activeSourceKey === s.key
                    ? 'bg-brand-600 text-white border-brand-600'
                    : 'bg-white/75 dark:bg-gray-900/65 border-gray-200 dark:border-gray-800 text-gray-700 dark:text-gray-200'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>

          {/* Secondary Categories */}
          {activeSource && activeSource.subCategories.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  setActiveTypeId(activeSource.typeId);
                  setPage(1);
                  setVideos([]);
                }}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium ${
                  activeTypeId === activeSource.typeId
                    ? 'bg-purple-600 text-white'
                    : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                }`}
              >
                全部{activeSource.typeName}
              </button>
              {activeSource.subCategories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setActiveTypeId(c.id);
                    setPage(1);
                    setVideos([]);
                  }}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium ${
                    activeTypeId === c.id
                      ? 'bg-purple-600 text-white'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                  }`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Grid */}
      {loadingSources || (loadingVideos && videos.length === 0) ? (
        <div className="py-16 flex items-center justify-center gap-2 text-sm text-gray-400">
          <Loader2 className="w-5 h-5 animate-spin text-brand-500" />
          <span>加载短剧资源中...</span>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
            {videos.map(renderCard)}
          </div>
          {page < pageCount && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                disabled={loadingVideos}
                onClick={() => {
                  const next = page + 1;
                  setPage(next);
                  void loadVideos(activeSourceKey, activeTypeId, next, true);
                }}
                className="inline-flex items-center gap-1.5 px-6 py-2 rounded-xl text-xs font-semibold bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-50"
              >
                {loadingVideos && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  加载更多 ({page}/{pageCount})
                </span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
