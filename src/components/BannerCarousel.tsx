import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Heart, Play, Search, Star } from 'lucide-react';
import { buildSmartPosterUrl } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type { BannerSlide } from '@/types';

interface BannerCarouselProps {
  slides: BannerSlide[];
  loading?: boolean;
  heightScale?: number;
  fallbackNotice?: string | null;
}

const SOURCE_BADGE: Record<string, string> = {
  tmdb: 'TMDB 趋势',
  douban: '豆瓣热门',
  tx: '腾讯精选',
};

export const BannerCarousel: React.FC<BannerCarouselProps> = ({
  slides: rawSlides,
  loading,
  heightScale = 1,
  fallbackNotice,
}) => {
  const { settings, proxyPort, navigate, favoriteKeys, toggleFavorite } = useApp();
  const [index, setIndex] = useState(0);
  const [prevIndex, setPrevIndex] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [fallbackTierById, setFallbackTierById] = useState<Record<string, number>>({});

  const slides = rawSlides.filter((s) => Boolean(s.backdrop || s.poster)).slice(0, 8);
  const clampedScale = Math.min(1.5, Math.max(0.6, heightScale || 1));
  const computedHeight = `clamp(${Math.round(210 * clampedScale)}px, ${(36 * clampedScale).toFixed(1)}vw, ${Math.round(440 * clampedScale)}px)`;

  const resolveSlideUrl = (slide: BannerSlide, tier = 0): string => {
    const primary = slide.backdrop || slide.poster;
    const secondary = slide.poster && slide.poster !== slide.backdrop ? slide.poster : '';
    if (tier === 0) return buildSmartPosterUrl(primary, settings, proxyPort, 'w1280');
    if (tier === 1 && secondary) return buildSmartPosterUrl(secondary, settings, proxyPort, 'w780');
    const raw = (tier >= 2 && secondary) ? secondary : primary;
    return raw?.startsWith('http') ? raw : buildSmartPosterUrl(raw, settings, proxyPort, 'w780');
  };

  // Prefetch the next slide's image shortly after the current slide displays so crossfades are instant
  useEffect(() => {
    if (slides.length <= 1) return;
    const nextSlide = slides[(index + 1) % slides.length];
    if (!nextSlide) return;
    const nextUrl = buildSmartPosterUrl(
      nextSlide.backdrop || nextSlide.poster,
      settings,
      proxyPort,
      'w1280'
    );
    if (!nextUrl) return;
    const timer = window.setTimeout(() => {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      img.src = nextUrl;
    }, 800);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, slides.length, proxyPort, settings.douban.imageProxyMode, settings.tmdb.imageBaseUrl]);

  const goToIndex = (nextIdx: number) => {
    setIndex((cur) => {
      if (cur === nextIdx) return cur;
      setPrevIndex(cur);
      return nextIdx;
    });
  };

  useEffect(() => {
    if (prevIndex === null) return;
    const t = window.setTimeout(() => setPrevIndex(null), 750);
    return () => window.clearTimeout(t);
  }, [prevIndex]);

  useEffect(() => {
    if (index >= slides.length && slides.length > 0) {
      setIndex(0);
      setPrevIndex(null);
    }
  }, [index, slides.length]);

  useEffect(() => {
    if (paused || slides.length <= 1) return;
    const t = window.setInterval(() => {
      setIndex((cur) => {
        setPrevIndex(cur);
        return (cur + 1) % slides.length;
      });
    }, 6000);
    return () => window.clearInterval(t);
  }, [paused, slides.length]);

  if (loading) {
    return (
      <div
        style={{ height: computedHeight }}
        className="w-full rounded-2xl animate-pulse bg-gradient-to-r from-gray-200 via-gray-300 to-gray-200 dark:from-gray-900 dark:via-gray-800 dark:to-gray-900"
      />
    );
  }

  if (slides.length === 0) return null;

  const current = slides[index] || slides[0];
  const favKey = current.tmdbId
    ? `tmdb:${current.mediaType}:${current.tmdbId}`
    : current.doubanId
      ? `douban:${current.doubanId}`
      : current.id;
  const isFav = favoriteKeys.has(favKey);

  const openDetail = () => {
    navigate({
      name: 'detail',
      mediaType: current.mediaType === 'tv' ? 'tv' : 'movie',
      id: current.tmdbId ?? undefined,
      doubanId: current.doubanId ?? undefined,
      title: current.title,
      seed: {
        id: current.tmdbId ?? undefined,
        title: current.title,
        overview: current.overview,
        voteAverage: current.rating,
        posterPath: current.tmdbId ? current.poster : undefined,
        backdropPath: current.tmdbId ? current.backdrop : undefined,
        posterUrl: current.tmdbId ? undefined : current.poster || current.backdrop,
        backdropUrl: current.tmdbId ? undefined : current.backdrop,
        year: current.year,
        doubanId: current.doubanId ?? undefined,
      },
    });
  };

  return (
    <div
      style={{ height: computedHeight }}
      className="relative w-full rounded-2xl overflow-hidden shadow-xl ring-1 ring-black/10 dark:ring-white/10 group select-none bg-gray-950"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {/* Mount ONLY active (and briefly exiting) backdrop slide to avoid 8 simultaneous GPU layers */}
      {slides.map((slide, idx) => {
        if (idx !== index && idx !== prevIndex) return null;
        const tier = fallbackTierById[slide.id] || 0;
        const url = resolveSlideUrl(slide, tier);
        const active = idx === index;
        return (
          <img
            key={`${slide.id}:${tier}`}
            src={url}
            alt={slide.title}
            loading="eager"
            decoding="async"
            fetchPriority={active ? 'high' : 'low'}
            referrerPolicy="no-referrer"
            onError={() => {
              if (tier < 2) {
                setFallbackTierById((prev) => ({ ...prev, [slide.id]: tier + 1 }));
              }
            }}
            className={`absolute inset-0 w-full h-full object-cover object-center transition-opacity duration-500 ${
              active ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          />
        );
      })}

      {/* Cinema Gradients */}
      <div className="absolute inset-0 bg-gradient-to-r from-black/88 via-black/48 to-transparent" />
      <div className="absolute inset-0 bg-gradient-to-t from-black/88 via-transparent to-black/20" />

      {fallbackNotice && (
        <div className="absolute top-3 right-3 z-20 px-2.5 py-1 rounded-full bg-black/55 backdrop-blur-md text-[10px] text-amber-300 border border-amber-400/25">
          {fallbackNotice}
        </div>
      )}

      {/* Content */}
      <div className="relative z-10 h-full flex flex-col justify-end p-5 sm:p-8 lg:p-10 max-w-2xl">
        <div className="flex flex-wrap items-center gap-2 mb-2.5 text-xs">
          <span className="px-2 py-0.5 rounded-md font-semibold bg-brand-500 text-white">
            {SOURCE_BADGE[current.source] || (current.mediaType === 'movie' ? '热门电影' : '热门剧集')}
          </span>
          {current.rating > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-black/55 backdrop-blur-md text-amber-400 font-semibold border border-white/10">
              <Star className="w-3 h-3 fill-amber-400" />
              {current.rating.toFixed(1)}
            </span>
          )}
          {current.year && (
            <span className="px-2 py-0.5 rounded-md bg-white/15 backdrop-blur-md text-gray-100">
              {current.year}
            </span>
          )}
          {current.tags.slice(0, 3).map((tag) => (
            <span
              key={tag}
              className="px-2 py-0.5 rounded-md bg-white/10 backdrop-blur-md text-gray-200 hidden sm:inline"
            >
              {tag}
            </span>
          ))}
        </div>

        <h1 className="text-xl sm:text-3xl lg:text-4xl font-extrabold text-white tracking-tight leading-tight drop-shadow-md line-clamp-2">
          {current.title}
        </h1>

        {(current.overview || current.subtitle) && clampedScale >= 0.72 && (
          <p className="mt-2 text-xs sm:text-sm text-gray-200/90 leading-relaxed line-clamp-2 sm:line-clamp-3 max-w-xl">
            {current.overview || current.subtitle}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={openDetail}
            className="inline-flex items-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 rounded-xl bg-brand-500 hover:bg-brand-400 text-white text-xs sm:text-sm font-semibold shadow-lg shadow-brand-600/30 transition-all hover:scale-[1.02]"
          >
            <Play className="w-4 h-4 fill-white" />
            <span>详情与播放</span>
          </button>

          <button
            type="button"
            onClick={() => navigate({ name: 'search', query: current.title, tab: 'sources' })}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 sm:py-2.5 rounded-xl text-xs sm:text-sm font-medium backdrop-blur-md bg-white/15 hover:bg-white/25 border border-white/20 text-white transition-colors"
          >
            <Search className="w-3.5 h-3.5" />
            <span>聚合搜源</span>
          </button>

          <button
            type="button"
            onClick={() =>
              void toggleFavorite({
                key: favKey,
                itemType: current.tmdbId ? 'tmdb' : current.doubanId ? 'douban' : 'banner',
                title: current.title,
                poster: current.poster || current.backdrop || '',
                year: current.year,
                voteAverage: current.rating,
                mediaType: current.mediaType,
                tmdbId: current.tmdbId ?? null,
                searchTitle: current.title,
                source: current.source,
                sourceName: SOURCE_BADGE[current.source] || current.source,
              })
            }
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 sm:py-2.5 rounded-xl text-xs sm:text-sm font-medium backdrop-blur-md border transition-colors ${
              isFav
                ? 'bg-rose-500/85 border-rose-400/50 text-white'
                : 'bg-white/15 hover:bg-white/25 border-white/20 text-white'
            }`}
          >
            <Heart className={`w-4 h-4 ${isFav ? 'fill-white' : ''}`} />
            <span className="hidden sm:inline">{isFav ? '已收藏' : '收藏'}</span>
          </button>
        </div>
      </div>

      {/* Left/Right Controls */}
      {slides.length > 1 && (
        <>
          <button
            type="button"
            onClick={() => goToIndex((index - 1 + slides.length) % slides.length)}
            aria-label="上一张"
            className="absolute left-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-black/60 hover:bg-brand-500 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => goToIndex((index + 1) % slides.length)}
            aria-label="下一张"
            className="absolute right-3 top-1/2 -translate-y-1/2 z-20 w-9 h-9 rounded-full bg-black/60 hover:bg-brand-500 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all"
          >
            <ChevronRight className="w-5 h-5" />
          </button>

          {/* Indicator Dots */}
          <div className="absolute bottom-4 right-6 z-20 flex items-center gap-1.5">
            {slides.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                onClick={() => goToIndex(idx)}
                aria-label={`切换到 ${s.title}`}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  idx === index ? 'w-7 bg-brand-400' : 'w-2 bg-white/40 hover:bg-white/75'
                }`}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
};
