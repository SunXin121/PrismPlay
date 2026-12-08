import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ScrollableRow } from '@/components/ScrollableRow';
import { VideoCard } from '@/components/VideoCard';
import { api, buildSmartPosterUrl, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type { SmartRecommendationItem } from '@/types';

type RecMode = 'mixed' | 'douban' | 'tmdb';

const MAX_REC_CACHE_ENTRIES = 16;
const clientCache = new Map<
  string,
  { items: SmartRecommendationItem[]; sources: string[]; expiresAt: number }
>();

interface SmartRecommendationsProps {
  title: string;
  doubanId?: string;
  tmdbId?: number | null;
  mediaType?: 'movie' | 'tv' | string;
  year?: string;
  lightText?: boolean;
}

/**
 * Multi-source smart recommendation strip (Douban / TMDB / Mixed) with local TTL cache (T2.7).
 */
const SmartRecommendationsInner: React.FC<SmartRecommendationsProps> = ({
  title,
  doubanId,
  tmdbId,
  mediaType,
  year,
  lightText = false,
}) => {
  const { settings, proxyPort, navigate, favoriteKeys, toggleFavorite } = useApp();
  const defaultMode = (
    settings.douban?.recommendationSource === 'douban' ||
    settings.douban?.recommendationSource === 'tmdb'
      ? settings.douban.recommendationSource
      : 'mixed'
  ) as RecMode;

  const [mode, setMode] = useState<RecMode>(defaultMode);
  const [items, setItems] = useState<SmartRecommendationItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setMode(defaultMode);
  }, [defaultMode]);

  useEffect(() => {
    const cleanTitle = title.trim();
    if (!isTauriRuntime() || (!cleanTitle && !doubanId && !tmdbId)) return;

    const cacheKey = `${mode}|${doubanId || ''}|${tmdbId || ''}|${mediaType || ''}|${cleanTitle}`;
    const hit = clientCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      setItems(hit.items);
      return;
    }

    let cancelled = false;
    setLoading(true);
    api
      .smartRecommendations({
        title: cleanTitle,
        doubanId: doubanId || undefined,
        tmdbId: tmdbId ?? undefined,
        mediaType: mediaType || undefined,
        year: year || undefined,
        mode,
      })
      .then((res) => {
        if (cancelled) return;
        setItems(res.items || []);
        if ((res.items || []).length > 0) {
          if (clientCache.has(cacheKey)) {
            clientCache.delete(cacheKey);
          } else if (clientCache.size >= MAX_REC_CACHE_ENTRIES) {
            const oldestKey = clientCache.keys().next().value;
            if (oldestKey !== undefined) clientCache.delete(oldestKey);
          }
          clientCache.set(cacheKey, {
            items: res.items,
            sources: res.resolvedSources || [],
            expiresAt: Date.now() + 20 * 60 * 1000,
          });
        }
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [doubanId, mediaType, mode, title, tmdbId, year]);

  return (
    <section className={`space-y-3 ${lightText ? 'text-white' : ''}`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <span className="w-1 h-5 rounded-full bg-brand-500" />
          <h2 className="text-lg font-bold">相关推荐</h2>
          {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-500" />}
        </div>

        <div
          className={`inline-flex rounded-full p-0.5 text-[11px] ${
            lightText ? 'bg-white/12' : 'bg-gray-200/70 dark:bg-gray-800/80'
          }`}
        >
          {(
            [
              { id: 'mixed', label: '融合' },
              { id: 'douban', label: '豆瓣' },
              { id: 'tmdb', label: 'TMDB' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id)}
              className={`px-2.5 py-0.5 rounded-full font-medium transition-colors ${
                mode === m.id
                  ? 'bg-brand-500 text-white shadow-sm'
                  : lightText
                    ? 'text-white/75 hover:text-white'
                    : 'text-gray-600 dark:text-gray-300 hover:text-brand-600'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {!loading && items.length === 0 ? (
        <div
          className={`py-8 text-center text-xs rounded-2xl border border-dashed ${
            lightText
              ? 'border-white/20 text-white/60'
              : 'border-gray-200 dark:border-gray-800 text-gray-400'
          }`}
        >
          当前模式暂无推荐结果，可切换「融合 / 豆瓣 / TMDB」试试
        </div>
      ) : (
        <ScrollableRow title="">
          {items.map((rec, idx) => {
            const favKey = rec.tmdbId
              ? `tmdb:${rec.mediaType}:${rec.tmdbId}`
              : rec.doubanId
                ? `douban:${rec.doubanId}`
                : `rec:${rec.title}`;
            const posterUrl = buildSmartPosterUrl(rec.poster, settings, proxyPort, 'w342');
            return (
              <div
                key={`${rec.source}-${rec.tmdbId || rec.doubanId || idx}`}
                className="w-[136px] sm:w-[156px] flex-shrink-0"
              >
                <VideoCard
                  title={rec.title}
                  posterUrl={posterUrl}
                  fallbackPosterUrl={rec.poster.startsWith('http') ? rec.poster : undefined}
                  year={rec.year}
                  rating={rec.rating > 0 ? rec.rating : undefined}
                  badge={rec.source === 'douban' ? '豆瓣' : 'TMDB'}
                  isFavorited={favoriteKeys.has(favKey)}
                  onToggleFavorite={() =>
                    void toggleFavorite({
                      key: favKey,
                      itemType: rec.source,
                      title: rec.title,
                      poster: rec.poster,
                      year: rec.year,
                      voteAverage: rec.rating,
                      mediaType: rec.mediaType,
                      tmdbId: rec.tmdbId ?? null,
                      source: rec.source,
                      sourceName: rec.source === 'douban' ? '豆瓣' : 'TMDB',
                      searchTitle: rec.title,
                    })
                  }
                  onClick={() =>
                    navigate({
                      name: 'detail',
                      mediaType: rec.mediaType === 'tv' ? 'tv' : 'movie',
                      id: rec.tmdbId ?? undefined,
                      doubanId: rec.doubanId ?? undefined,
                      title: rec.title,
                      seed: {
                        id: rec.tmdbId ?? undefined,
                        title: rec.title,
                        posterPath: rec.tmdbId ? rec.poster : undefined,
                        posterUrl: rec.tmdbId ? undefined : rec.poster,
                        year: rec.year,
                        voteAverage: rec.rating,
                        doubanId: rec.doubanId ?? undefined,
                      },
                    })
                  }
                />
              </div>
            );
          })}
        </ScrollableRow>
      )}
    </section>
  );
};

export const SmartRecommendations = React.memo(SmartRecommendationsInner);
