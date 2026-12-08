import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CheckSquare,
  Clock,
  Heart,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { VideoCard } from '@/components/VideoCard';
import { api, buildLocalProxyImageUrl, buildSmartPosterUrl, getErrorMessage } from '@/lib/api';
import { formatDuration, formatRelativeTime } from '@/lib/format';
import { getSourceBadgeLabel } from '@/lib/session';
import { useApp } from '@/store/appStore';

type LibraryFilter = 'all' | 'vod' | 'anime' | 'duanju' | 'live' | 'updated' | 'completed' | 'invalid';

const FILTER_OPTIONS: Array<{ id: LibraryFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'vod', label: '影视' },
  { id: 'anime', label: '动漫' },
  { id: 'duanju', label: '短剧' },
  { id: 'live', label: '直播' },
  { id: 'updated', label: '有更新' },
  { id: 'completed', label: '已完结' },
  { id: 'invalid', label: '已失效' },
];

interface LibraryPageProps {
  initialTab?: 'favorites' | 'history';
}

export const LibraryPage: React.FC<LibraryPageProps> = ({ initialTab = 'favorites' }) => {
  const {
    settings,
    updateSettings,
    proxyPort,
    favorites,
    refreshFavorites,
    toggleFavorite,
    playRecords,
    refreshPlayRecords,
    navigate,
    replaceRoute,
    openQuarkAndPlay,
    openDirectUrlAndPlay,
    openSourceItemAndPlay,
    openPlayRecord,
    showToast,
  } = useApp();
  const [tab, setTab] = useState<'favorites' | 'history'>(initialTab);
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [batchMode, setBatchMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmBatchDeleteOpen, setConfirmBatchDeleteOpen] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);

  const recordById = useMemo(
    () => new Map(playRecords.map((r) => [r.id, r])),
    [playRecords]
  );

  const filteredFavorites = useMemo(() => {
    return favorites.filter((fav) => {
      const linkedRec = recordById.get(fav.key);
      const isLive = fav.origin === 'live' || fav.source === 'live' || fav.source === 'weblive';
      const isAnime =
        Boolean(linkedRec?.isAnime) ||
        fav.itemType === 'bangumi' ||
        fav.key.startsWith('bgm:');
      const isDuanju = Boolean(linkedRec?.isDuanju) || fav.title.includes('短剧');
      switch (filter) {
        case 'live':
          return isLive;
        case 'anime':
          return isAnime;
        case 'duanju':
          return isDuanju;
        case 'vod':
          return !isLive && !isDuanju;
        case 'updated':
          return (linkedRec?.newEpisodes ?? 0) > 0;
        case 'completed':
          return Boolean(fav.isCompleted);
        case 'invalid':
          return Boolean(fav.isInvalid);
        default:
          return true;
      }
    });
  }, [favorites, filter, recordById]);

  const filteredRecords = useMemo(() => {
    return playRecords.filter((rec) => {
      const isLive = rec.origin === 'live' || rec.source === 'live' || rec.source === 'weblive';
      switch (filter) {
        case 'live':
          return isLive;
        case 'anime':
          return Boolean(rec.isAnime);
        case 'duanju':
          return Boolean(rec.isDuanju);
        case 'vod':
          return !isLive && !rec.isDuanju;
        case 'updated':
          return (rec.newEpisodes ?? 0) > 0;
        default:
          return true;
      }
    });
  }, [playRecords, filter]);

  useEffect(() => {
    setTab(initialTab);
    setBatchMode(false);
    setSelectedKeys(new Set());
    setConfirmBatchDeleteOpen(false);
  }, [initialTab]);

  const visibleKeys = useMemo(
    () =>
      tab === 'favorites'
        ? filteredFavorites.map((f) => f.key)
        : filteredRecords.map((r) => r.id),
    [tab, filteredFavorites, filteredRecords]
  );

  const selectedVisibleKeys = useMemo(
    () => visibleKeys.filter((k) => selectedKeys.has(k)),
    [visibleKeys, selectedKeys]
  );

  const allVisibleSelected =
    visibleKeys.length > 0 && selectedVisibleKeys.length === visibleKeys.length;

  const toggleSelectKey = (k: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const k of visibleKeys) next.delete(k);
      } else {
        for (const k of visibleKeys) next.add(k);
      }
      return next;
    });
  };

  const handleInvertSelection = () => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const k of visibleKeys) {
        if (next.has(k)) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const k of visibleKeys) next.delete(k);
      return next;
    });
  };

  const handleExitBatch = () => {
    setBatchMode(false);
    setSelectedKeys(new Set());
    setConfirmBatchDeleteOpen(false);
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    try {
      const res = await api.checkFavoritesUpdates(60);
      await Promise.all([refreshFavorites(), refreshPlayRecords()]);
      showToast(res.message, res.updatedCount > 0 ? 'success' : 'info');
    } catch (e) {
      showToast(getErrorMessage(e, '检查追更失败'), 'error');
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleBatchSetCompleted = async (completed: boolean) => {
    const keys = selectedVisibleKeys;
    if (keys.length === 0 || batchBusy) return;
    setBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const key of keys) {
        try {
          await api.setFavoriteCompleted(key, completed);
          succeeded.push(key);
        } catch {
          failed += 1;
        }
      }
      await refreshFavorites();
      if (succeeded.length > 0) {
        setSelectedKeys((prev) => {
          const next = new Set(prev);
          for (const k of succeeded) next.delete(k);
          return next;
        });
      }
      const actionLabel = completed ? '标记已完结' : '取消完结';
      if (failed === 0) {
        showToast(`已${actionLabel} ${succeeded.length} 项收藏`, 'success');
      } else if (succeeded.length === 0) {
        showToast(`批量${actionLabel}失败（${failed} 项）`, 'error');
      } else {
        showToast(`已${actionLabel} ${succeeded.length} 项，失败 ${failed} 项`, 'info');
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDelete = async () => {
    const keys = selectedVisibleKeys;
    if (keys.length === 0 || batchBusy) return;
    setBatchBusy(true);
    try {
      if (tab === 'favorites') {
        const n = await api.removeFavoritesBatch(keys);
        await refreshFavorites();
        showToast(`已移除 ${n} 项收藏`, 'info');
      } else {
        await api.deletePlayRecords(keys);
        await refreshPlayRecords();
        showToast(`已删除 ${keys.length} 条播放记录`, 'info');
      }
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const k of keys) next.delete(k);
        return next;
      });
      setConfirmBatchDeleteOpen(false);
      setBatchMode(false);
    } catch (e) {
      showToast(getErrorMessage(e, '批量删除失败'), 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <CapsuleSwitch
          active={tab}
          onChange={(v) => {
            const next = v as 'favorites' | 'history';
            setTab(next);
            setBatchMode(false);
            setSelectedKeys(new Set());
            setConfirmBatchDeleteOpen(false);
            if (next === 'history' && (filter === 'completed' || filter === 'invalid')) {
              setFilter('all');
            }
            replaceRoute({ name: 'library', tab: next });
          }}
          options={[
            { label: '收藏夹', value: 'favorites', badge: favorites.length },
            { label: '观看历史', value: 'history', badge: playRecords.length },
          ]}
        />

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            disabled={checkingUpdates}
            onClick={() => void handleCheckUpdates()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-brand-500/12 text-brand-600 dark:text-brand-300 hover:bg-brand-500/20 border border-brand-500/25 disabled:opacity-50"
          >
            {checkingUpdates ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            检查追更
          </button>

          <button
            type="button"
            disabled={batchBusy}
            onClick={() => {
              if (batchMode) {
                handleExitBatch();
              } else {
                setBatchMode(true);
                setSelectedKeys(new Set());
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors disabled:opacity-50 ${
              batchMode
                ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400 border-brand-500/40'
                : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            {batchMode ? '退出批量' : '批量管理'}
          </button>

          {tab === 'history' && (
            <>
              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs bg-gray-100 dark:bg-gray-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.site.saveLivePlayRecords}
                  onChange={(e) =>
                    void updateSettings(
                      {
                        ...settings,
                        site: { ...settings.site, saveLivePlayRecords: e.target.checked },
                      },
                      true
                    )
                  }
                  className="accent-brand-500"
                />
                <span>保存直播记录</span>
              </label>
              {playRecords.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={async () => {
                      const n = await api.cleanupOldPlayRecords();
                      await refreshPlayRecords();
                      showToast(
                        n > 0
                          ? `已按上限 (${settings.site.maxPlayRecords}) 清理 ${n} 条旧记录`
                          : `当前记录未超过上限 (${settings.site.maxPlayRecords})`,
                        'info'
                      );
                    }}
                    className="px-2.5 py-1.5 rounded-xl text-xs bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
                  >
                    按上限清理
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-red-500 bg-red-500/10 hover:bg-red-500/20 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    清空历史
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Category & Status Filter Pills (T3.9) */}
      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-0.5">
        {FILTER_OPTIONS.filter((opt) =>
          tab === 'history' ? !['completed', 'invalid'].includes(opt.id) : true
        ).map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setFilter(opt.id)}
            className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-colors border ${
              filter === opt.id
                ? 'bg-brand-500 text-white border-brand-400'
                : 'bg-white/70 dark:bg-gray-900/60 text-gray-600 dark:text-gray-300 border-gray-200/70 dark:border-gray-800 hover:border-brand-400/50'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {batchMode && (
        <BatchActionBar
          selectedCount={selectedVisibleKeys.length}
          totalCount={visibleKeys.length}
          allSelected={allVisibleSelected}
          onToggleSelectAll={handleToggleSelectAll}
          onInvertSelection={handleInvertSelection}
          onClearSelection={handleClearSelection}
          onExit={handleExitBatch}
          busy={batchBusy}
        >
          {tab === 'favorites' && (
            <>
              <button
                type="button"
                disabled={batchBusy || selectedVisibleKeys.length === 0}
                onClick={() => void handleBatchSetCompleted(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white transition-colors disabled:opacity-45"
              >
                {batchBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                <span>标记已完结</span>
              </button>
              <button
                type="button"
                disabled={batchBusy || selectedVisibleKeys.length === 0}
                onClick={() => void handleBatchSetCompleted(false)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border bg-white/80 dark:bg-gray-900/75 border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 hover:text-brand-600 dark:hover:text-brand-400 transition-colors disabled:opacity-45"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>取消完结</span>
              </button>
            </>
          )}
          <button
            type="button"
            disabled={batchBusy || selectedVisibleKeys.length === 0}
            onClick={() => setConfirmBatchDeleteOpen(true)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-45"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>删除所选 ({selectedVisibleKeys.length})</span>
          </button>
        </BatchActionBar>
      )}

      {tab === 'favorites' ? (
        filteredFavorites.length === 0 ? (
          <div className="py-24 text-center space-y-2.5 text-gray-400">
            <Heart className="w-12 h-12 mx-auto opacity-40" />
            <p className="text-sm font-medium text-gray-600 dark:text-gray-300">
              {favorites.length === 0 ? '暂无收藏' : '无匹配收藏'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
            {filteredFavorites.map((fav) => {
              const linkedRec = recordById.get(fav.key);
              const isSelected = selectedKeys.has(fav.key);
              const plusIdx = fav.key.indexOf('+');
              const isCompositeSource =
                plusIdx > 0 &&
                plusIdx < fav.key.length - 1 &&
                ['cms', 'tvbox', 'script'].includes(fav.source || fav.itemType);
              const posterUrl = buildSmartPosterUrl(fav.poster, settings, proxyPort, 'w342');
              const fallbackPoster =
                isCompositeSource &&
                fav.poster &&
                proxyPort &&
                !fav.poster.startsWith('http://127.0.0.1:')
                  ? buildLocalProxyImageUrl(fav.poster, proxyPort, fav.key.slice(0, plusIdx))
                  : undefined;
              const isDoubanFav = fav.key.startsWith('douban:') || fav.itemType === 'douban';
              const isBangumiFav = fav.key.startsWith('bgm:') || fav.itemType === 'bangumi';
              return (
              <div
                key={fav.key}
                className={`relative group/fav rounded-2xl transition-all ${
                  batchMode && isSelected
                    ? 'ring-2 ring-brand-500 ring-offset-2 ring-offset-white dark:ring-offset-gray-950'
                    : ''
                }`}
              >
                {batchMode && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelectKey(fav.key);
                    }}
                    className={`absolute top-2 left-2 z-30 w-6 h-6 rounded-lg flex items-center justify-center border transition-colors ${
                      isSelected
                        ? 'bg-brand-600 text-white border-brand-400 shadow-sm'
                        : 'bg-black/70 text-white border-white/25 hover:border-brand-400'
                    }`}
                  >
                    {isSelected ? (
                      <CheckSquare className="w-4 h-4" />
                    ) : (
                      <Square className="w-4 h-4" />
                    )}
                  </button>
                )}
                {!batchMode && (
                  <button
                    type="button"
                    title={fav.isCompleted ? '已标记完结（点击恢复追更）' : '标记为已完结（跳过追更检测）'}
                    onClick={async (e) => {
                      e.stopPropagation();
                      await api.setFavoriteCompleted(fav.key, !fav.isCompleted);
                      await refreshFavorites();
                    }}
                    className={`absolute bottom-14 right-2 z-20 p-1 rounded-full border backdrop-blur-sm transition-opacity ${
                      fav.isCompleted
                        ? 'bg-brand-600 text-white border-brand-400 opacity-100'
                        : 'bg-black/60 text-white/80 border-white/20 opacity-0 group-hover/fav:opacity-100'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  </button>
                )}
              <VideoCard
                title={fav.title}
                posterUrl={posterUrl}
                fallbackPosterUrl={fallbackPoster}
                year={fav.year}
                rating={fav.voteAverage > 0 ? fav.voteAverage : undefined}
                isInvalid={fav.isInvalid}
                newEpisodes={linkedRec?.newEpisodes}
                badge={
                  fav.sourceName ||
                  (fav.itemType === 'quark'
                    ? '夸克'
                    : isDoubanFav
                      ? '豆瓣'
                      : isBangumiFav
                        ? 'BGM'
                        : fav.itemType === 'tmdb'
                          ? fav.mediaType === 'movie'
                            ? '电影'
                            : '剧集'
                          : getSourceBadgeLabel(fav.source || fav.itemType))
                }
                subText={
                  fav.isCompleted
                    ? '已完结'
                    : fav.vodRemarks
                      ? fav.vodRemarks
                      : fav.totalEpisodes && fav.totalEpisodes > 1
                        ? `${fav.totalEpisodes}集`
                        : undefined
                }
                isFavorited
                onToggleFavorite={batchMode ? undefined : () => void toggleFavorite(fav)}
                onClick={() => {
                  if (batchMode) {
                    toggleSelectKey(fav.key);
                    return;
                  }
                  if (isCompositeSource) {
                    const sourceKey = fav.key.slice(0, plusIdx);
                    const itemId = fav.key.slice(plusIdx + 1);
                    void openSourceItemAndPlay({
                      id: itemId,
                      title: fav.title,
                      poster: fav.poster,
                      year: fav.year,
                      desc: '',
                      typeName: '',
                      vodClass: '',
                      vodRemarks: fav.vodRemarks || '',
                      rating: fav.voteAverage,
                      source: sourceKey,
                      sourceName: fav.sourceName || sourceKey,
                      sourceKind: fav.source || fav.itemType || 'cms',
                      proxyMode: false,
                      episodeCount: fav.totalEpisodes || 1,
                      playGroups: [],
                      episodes: [],
                      episodesTitles: [],
                    });
                  } else if (fav.itemType === 'quark' && fav.shareUrl) {
                    void openQuarkAndPlay(fav.shareUrl, fav.passcode || '', {
                      title: fav.title,
                      poster: fav.poster,
                      year: fav.year,
                      tmdbId: fav.tmdbId,
                      mediaType: fav.mediaType,
                    });
                  } else if (isDoubanFav) {
                    const doubanId = fav.key.replace(/^douban:/, '').trim();
                    navigate({
                      name: 'detail',
                      mediaType: fav.mediaType === 'tv' ? 'tv' : 'movie',
                      doubanId: doubanId || undefined,
                      title: fav.title,
                      seed: {
                        title: fav.title,
                        posterPath: fav.poster,
                        releaseDate: fav.year,
                        voteAverage: fav.voteAverage,
                      },
                    });
                  } else if (isBangumiFav) {
                    const bgmId = Number(fav.key.replace(/^bgm:/, ''));
                    navigate({
                      name: 'detail',
                      mediaType: 'tv',
                      bangumiId: Number.isFinite(bgmId) && bgmId > 0 ? bgmId : undefined,
                      title: fav.title,
                      seed: {
                        title: fav.title,
                        posterPath: fav.poster,
                        releaseDate: fav.year,
                        voteAverage: fav.voteAverage,
                      },
                    });
                  } else if (fav.tmdbId && fav.itemType === 'tmdb') {
                    navigate({
                      name: 'detail',
                      mediaType: fav.mediaType === 'tv' ? 'tv' : 'movie',
                      id: fav.tmdbId,
                    });
                  } else if (fav.shareUrl) {
                    openDirectUrlAndPlay({
                      url: fav.shareUrl,
                      title: fav.title,
                      isLive: fav.origin === 'live',
                      sourceKind: fav.source || fav.itemType,
                      sourceName: fav.sourceName || undefined,
                      meta: {
                        title: fav.title,
                        poster: fav.poster,
                        year: fav.year,
                        tmdbId: fav.tmdbId,
                        mediaType: fav.mediaType,
                      },
                    });
                  }
                }}
              />
              </div>
              );
            })}
          </div>
        )
      ) : filteredRecords.length === 0 ? (
        <div className="py-24 text-center space-y-2.5 text-gray-400">
          <Clock className="w-12 h-12 mx-auto opacity-40" />
          <p className="text-sm font-medium text-gray-600 dark:text-gray-300">
            {playRecords.length === 0 ? '暂无观看历史' : '无匹配记录'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5 max-w-5xl">
          {filteredRecords.map((rec) => {
            const pct = rec.durationSec > 0 ? Math.min(100, (rec.positionSec / rec.durationSec) * 100) : 0;
            const poster = buildSmartPosterUrl(rec.poster, settings, proxyPort, 'w185');
            const isSelected = selectedKeys.has(rec.id);
            return (
              <div
                key={rec.id}
                onClick={batchMode ? () => toggleSelectKey(rec.id) : undefined}
                className={`flex items-center gap-4 p-3 rounded-2xl bg-white/80 dark:bg-gray-900/70 border transition-all ${
                  batchMode
                    ? isSelected
                      ? 'border-brand-500 ring-1 ring-brand-500/40 bg-brand-500/5 dark:bg-brand-500/10 cursor-pointer'
                      : 'border-gray-200/70 dark:border-gray-800 hover:border-brand-500/45 cursor-pointer'
                    : 'border-gray-200/70 dark:border-gray-800 hover:border-brand-500/45'
                }`}
              >
                {batchMode && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelectKey(rec.id);
                    }}
                    className="flex-shrink-0 text-gray-500"
                  >
                    {isSelected ? (
                      <CheckSquare className="w-5 h-5 text-brand-500" />
                    ) : (
                      <Square className="w-5 h-5" />
                    )}
                  </button>
                )}
                <div className="w-14 aspect-[2/3] rounded-lg overflow-hidden bg-gray-200 dark:bg-gray-800 flex-shrink-0">
                  {poster && (
                    <img
                      src={poster}
                      alt={rec.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-bold text-gray-900 dark:text-white truncate">
                      {rec.title}
                    </h3>
                    {rec.newEpisodes != null && rec.newEpisodes > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500 text-white">
                        更新 {rec.newEpisodes} 集
                      </span>
                    )}
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-brand-500/15 text-brand-600 dark:text-brand-300">
                      {rec.quality || '原画'}
                    </span>
                    {rec.sourceName && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400">
                        {rec.sourceName}
                      </span>
                    )}
                    {rec.line && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/12 text-blue-600 dark:text-blue-300">
                        {rec.line}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                    第 {rec.episodeIndex + 1}/{rec.totalEpisodes} 集 · {rec.episodeName}
                  </p>
                  <div className="flex items-center gap-3 text-[11px] text-gray-400">
                    <div className="w-36 h-1.5 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden">
                      <div className="h-full bg-brand-500" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="tabular-nums font-mono">
                      {formatDuration(rec.positionSec)}
                      {rec.durationSec > 0 ? ` / ${formatDuration(rec.durationSec)}` : ''}
                    </span>
                    <span>{formatRelativeTime(rec.updatedAt)}</span>
                  </div>
                </div>
                <div
                  className="flex items-center gap-1.5 flex-shrink-0"
                  onClick={(e) => {
                    if (batchMode) e.stopPropagation();
                  }}
                >
                  <button
                    type="button"
                    onClick={() => void openPlayRecord(rec)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
                  >
                    <Play className="w-3.5 h-3.5 fill-white" />
                    续播
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.deletePlayRecord(rec.id);
                        setSelectedKeys((prev) => {
                          if (!prev.has(rec.id)) return prev;
                          const next = new Set(prev);
                          next.delete(rec.id);
                          return next;
                        });
                        await refreshPlayRecords();
                      } catch (e) {
                        showToast(getErrorMessage(e, '删除记录失败'), 'error');
                      }
                    }}
                    className="p-2 rounded-xl text-gray-400 hover:text-red-500 hover:bg-red-500/10"
                    title="删除记录"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={confirmBatchDeleteOpen}
        variant="danger"
        loading={batchBusy}
        title={tab === 'favorites' ? '批量移除收藏' : '批量删除观看历史'}
        description={
          tab === 'favorites'
            ? `确定移除已选中的 ${selectedVisibleKeys.length} 项收藏吗？此操作无法撤销。`
            : `确定删除已选中的 ${selectedVisibleKeys.length} 条播放记录吗？此操作无法撤销。`
        }
        confirmLabel={
          tab === 'favorites'
            ? `移除 (${selectedVisibleKeys.length})`
            : `删除 (${selectedVisibleKeys.length})`
        }
        onConfirm={handleBatchDelete}
        onCancel={() => setConfirmBatchDeleteOpen(false)}
      />

      <ConfirmDialog
        open={confirmClearOpen}
        variant="danger"
        loading={clearingHistory}
        title="清空全部观看历史"
        description="确定要删除所有播放记录与单集观看进度吗？此操作无法撤销。"
        confirmLabel="确认清空"
        onConfirm={async () => {
          setClearingHistory(true);
          try {
            await api.clearPlayRecords();
            await refreshPlayRecords();
            setSelectedKeys(new Set());
            setBatchMode(false);
            setConfirmClearOpen(false);
            showToast('已清空所有观看历史', 'info');
          } catch (e) {
            showToast(getErrorMessage(e, '清空历史失败'), 'error');
          } finally {
            setClearingHistory(false);
          }
        }}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
};
