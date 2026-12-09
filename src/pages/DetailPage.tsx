import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Clock,
  Film,
  Globe,
  Heart,
  Image as ImageIcon,
  ListOrdered,
  Loader2,
  Play,
  Search,
  Sparkles,
  Star,
  Users,
  Wand2,
} from 'lucide-react';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import { CorrectDialog } from '@/components/CorrectDialog';
import { DoubanComments } from '@/components/DoubanComments';
import { EpisodeTitleCorrectDialog } from '@/components/EpisodeTitleCorrectDialog';
import { ImageViewer, type ViewerImage } from '@/components/ImageViewer';
import { PansouPanel } from '@/components/PansouPanel';
import { ScrollableRow } from '@/components/ScrollableRow';
import { SmartRecommendations } from '@/components/SmartRecommendations';
import { TrailerPickerDialog } from '@/components/TrailerPickerDialog';
import {
  api,
  buildDoubanImageUrl,
  buildSmartPosterUrl,
  buildTmdbImageUrl,
  getErrorMessage,
  isTauriRuntime,
} from '@/lib/api';
import { buildCorrectionKeys } from '@/lib/episodeUtils';
import { extractYear } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type {
  BangumiSubject,
  CmsVideoItem,
  DoubanDetail,
  EpisodeTitleCorrection,
  MetadataCorrection,
  TmdbCreditsResponse,
  TmdbDetail,
  TmdbEpisode,
  TmdbImageItem,
  TmdbItem,
  TmdbVideoItem,
} from '@/types';

interface DetailPageProps {
  mediaType: 'movie' | 'tv';
  id?: number;
  doubanId?: string;
  bangumiId?: number;
  initialTitle?: string;
  seed?: Partial<TmdbItem> & {
    posterUrl?: string;
    backdropUrl?: string;
    year?: string;
    doubanId?: string;
    bangumiId?: number;
    episodeCount?: number;
  };
}

export const DetailPage: React.FC<DetailPageProps> = ({
  mediaType,
  id,
  doubanId,
  bangumiId,
  initialTitle,
  seed,
}) => {
  const { settings, proxyPort, navigate, favoriteKeys, toggleFavorite, openSourceItemAndPlay } =
    useApp();
  const hasTmdb = Boolean(settings.tmdb.apiKey.trim());

  const initialCorrectionKeys = useMemo(
    () =>
      buildCorrectionKeys({
        mediaType,
        tmdbId: id,
        doubanId: doubanId || seed?.doubanId,
        bangumiId: bangumiId || seed?.bangumiId,
        title: initialTitle || seed?.title,
      }),
    [bangumiId, doubanId, id, initialTitle, mediaType, seed?.bangumiId, seed?.doubanId, seed?.title]
  );

  const [correction, setCorrection] = useState<MetadataCorrection | null>(null);
  const [corrLoaded, setCorrLoaded] = useState(false);

  const [tmdbDetail, setTmdbDetail] = useState<TmdbDetail | null>(null);
  const [doubanDetail, setDoubanDetail] = useState<DoubanDetail | null>(null);
  const [bgmSubject, setBgmSubject] = useState<BangumiSubject | null>(null);
  const [credits, setCredits] = useState<TmdbCreditsResponse | null>(null);
  const [creditTab, setCreditTab] = useState<'cast' | 'crew'>('cast');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // TV Seasons & Episodes + Episode title correction
  const [selectedSeason, setSelectedSeason] = useState<number>(1);
  const [episodes, setEpisodes] = useState<TmdbEpisode[]>([]);
  const [loadingEps, setLoadingEps] = useState(false);
  const [epCorrection, setEpCorrection] = useState<EpisodeTitleCorrection | null>(null);
  const [epCorrectOpen, setEpCorrectOpen] = useState(false);

  // Stills / Posters gallery + ImageViewer
  const [galleryItems, setGalleryItems] = useState<TmdbImageItem[]>([]);
  const [galleryFilter, setGalleryFilter] = useState<'all' | 'backdrop' | 'poster'>('all');
  const [galleryPage, setGalleryPage] = useState(1);
  const [galleryTotalPages, setGalleryTotalPages] = useState(1);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [viewerImages, setViewerImages] = useState<ViewerImage[]>([]);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);

  // Trailer picker dialog
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [tmdbVideos, setTmdbVideos] = useState<TmdbVideoItem[]>([]);
  const [trailerLoading, setTrailerLoading] = useState(false);
  const [trailerError, setTrailerError] = useState('');

  // Metadata correction dialog
  const [correctOpen, setCorrectOpen] = useState(false);

  // Embedded quick CMS/TVBox/Script match strip
  const [quickSources, setQuickSources] = useState<CmsVideoItem[]>([]);
  const [quickSourcesLoading, setQuickSourcesLoading] = useState(false);
  const [resourceTab, setResourceTab] = useState<'sources' | 'pansou'>('pansou');

  // 1. Load persisted SQLite metadata correction first across primary + fallback keys
  useEffect(() => {
    if (!isTauriRuntime()) {
      setCorrLoaded(true);
      return;
    }
    let cancelled = false;
    setCorrLoaded(false);
    const candidates = [
      initialCorrectionKeys.primaryKey,
      ...initialCorrectionKeys.fallbackKeys,
    ];
    (async () => {
      let resolved: MetadataCorrection | null = null;
      for (const key of candidates) {
        const found = await api.getMetadataCorrection(key).catch(() => null);
        if (cancelled) return;
        if (found) {
          resolved = found;
          break;
        }
      }
      if (!cancelled) {
        setCorrection(resolved);
        setCorrLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialCorrectionKeys]);

  const effectiveMediaType: 'movie' | 'tv' =
    correction?.mediaType === 'tv'
      ? 'tv'
      : correction?.mediaType === 'movie'
        ? 'movie'
        : mediaType;

  const effectiveTmdbId = correction?.tmdbId ?? id ?? null;
  const effectiveDoubanId = correction?.doubanId?.trim() || doubanId?.trim() || seed?.doubanId || '';

  // 2. Load fused metadata from TMDB + Douban + Bangumi (priority to saved correction)
  useEffect(() => {
    if (!corrLoaded || !isTauriRuntime()) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    setTmdbDetail(null);
    setDoubanDetail(null);
    setBgmSubject(null);
    setCredits(null);
    setEpisodes([]);
    setGalleryItems([]);
    setGalleryPage(1);
    setGalleryTotalPages(1);

    (async () => {
      try {
        let resolvedTitle = correction?.title || initialTitle || seed?.title || '';
        let resolvedYear =
          correction?.year || seed?.year || extractYear(seed?.releaseDate) || '';
        let resolvedMt: 'movie' | 'tv' = effectiveMediaType;
        let resolvedTmdbId = effectiveTmdbId;
        let resolvedDoubanId = effectiveDoubanId;
        let targetEpCount = seed?.episodeCount;

        // Fetch Bangumi subject if opened from daily calendar / schedule
        if (bangumiId && bangumiId > 0) {
          const bgm = await api.bangumiSubject(bangumiId).catch(() => null);
          if (cancelled) return;
          if (bgm) {
            setBgmSubject(bgm);
            if (!resolvedTitle) resolvedTitle = bgm.nameCn || bgm.name;
            if (!resolvedYear && bgm.date) resolvedYear = bgm.date.slice(0, 4);
            if (!targetEpCount && bgm.eps) targetEpCount = bgm.eps;
          }
        }

        // Fetch Douban detail when we have ID
        if (resolvedDoubanId) {
          const dbd = await api.doubanDetail(resolvedDoubanId).catch(() => null);
          if (cancelled) return;
          if (dbd) {
            setDoubanDetail(dbd);
            if (!resolvedTitle) resolvedTitle = dbd.title;
            if (!resolvedYear && dbd.year) resolvedYear = dbd.year;
            if (!targetEpCount && dbd.episodesCount) targetEpCount = dbd.episodesCount;
            if (dbd.mediaType === 'tv' || dbd.mediaType === 'movie') {
              if (!correction?.mediaType) resolvedMt = dbd.mediaType;
            }
          }
        }

        // Resolve TMDB ID by title + year if not explicitly given and TMDB is configured
        if (!resolvedTmdbId && hasTmdb && resolvedTitle) {
          const pair = await api
            .tmdbResolveByTitle(resolvedTitle, resolvedMt, resolvedYear || undefined)
            .catch(() => null);
          if (cancelled) return;
          if (pair) {
            resolvedMt = pair[0] === 'tv' ? 'tv' : 'movie';
            resolvedTmdbId = pair[1];
          }
        }

        // Fetch TMDB detail & full credits
        if (resolvedTmdbId && hasTmdb) {
          const [td, cr] = await Promise.all([
            api.tmdbDetail(resolvedMt, resolvedTmdbId).catch((e) => {
              if (!resolvedDoubanId && !bangumiId) throw e;
              return null;
            }),
            api.tmdbCredits(resolvedMt, resolvedTmdbId).catch(() => null),
          ]);
          if (cancelled) return;
          if (td) {
            setTmdbDetail(td);
            if (!resolvedTitle) resolvedTitle = td.title;
            if (!resolvedYear) resolvedYear = extractYear(td.releaseDate);
            if (resolvedMt === 'tv' && td.seasons.length > 0) {
              const preferred =
                (correction?.seasonNumber != null
                  ? td.seasons.find((s) => s.seasonNumber === correction.seasonNumber)
                  : undefined) ||
                (targetEpCount
                  ? td.seasons.find(
                      (s) => s.seasonNumber > 0 && s.episodeCount === targetEpCount
                    )
                  : undefined) ||
                td.seasons.find((s) => s.seasonNumber > 0) ||
                td.seasons[0];
              setSelectedSeason(preferred.seasonNumber);
            }
          }
          if (cr) setCredits(cr);
        }

        // Best-effort match Douban ID by title + year + episodeCount when opened from TMDB/title
        if (!resolvedDoubanId && resolvedTitle) {
          const hits = await api.doubanSearch(resolvedTitle).catch(() => []);
          if (cancelled) return;
          if (hits.length > 0) {
            const best =
              hits.find(
                (h) =>
                  (!resolvedYear || h.year === resolvedYear) &&
                  (!targetEpCount || Number(h.episode) === targetEpCount)
              ) ||
              hits.find((h) => resolvedYear && h.year === resolvedYear) ||
              hits[0];
            if (best?.id) {
              resolvedDoubanId = best.id;
              const dbd = await api.doubanDetail(best.id).catch(() => null);
              if (!cancelled && dbd) setDoubanDetail(dbd);
            }
          }
        }
      } catch (e) {
        if (!cancelled) setError(getErrorMessage(e, '加载影片详情失败'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [corrLoaded, effectiveTmdbId, effectiveDoubanId, effectiveMediaType, bangumiId, hasTmdb]);

  // 3. Load TMDB season episodes & persisted episode title corrections
  const activeTmdbId = tmdbDetail?.id ?? effectiveTmdbId;
  const activeMt: 'movie' | 'tv' =
    tmdbDetail?.mediaType === 'tv'
      ? 'tv'
      : tmdbDetail?.mediaType === 'movie'
        ? 'movie'
        : doubanDetail?.mediaType === 'tv' || bgmSubject
          ? 'tv'
          : effectiveMediaType;

  const activeCorrectionKeys = useMemo(
    () =>
      buildCorrectionKeys({
        mediaType: activeMt,
        tmdbId: activeTmdbId,
        doubanId: effectiveDoubanId || doubanDetail?.id,
        bangumiId: bangumiId || seed?.bangumiId,
        title:
          correction?.title ||
          tmdbDetail?.title ||
          doubanDetail?.title ||
          bgmSubject?.nameCn ||
          bgmSubject?.name ||
          initialTitle ||
          seed?.title,
      }),
    [
      activeMt,
      activeTmdbId,
      bangumiId,
      bgmSubject?.name,
      bgmSubject?.nameCn,
      correction?.title,
      doubanDetail?.id,
      doubanDetail?.title,
      effectiveDoubanId,
      initialTitle,
      seed?.bangumiId,
      seed?.title,
      tmdbDetail?.title,
    ]
  );
  const correctionKey = activeCorrectionKeys.primaryKey;

  // If Douban/Bangumi resolved a TMDB ID dynamically, also check for a correction saved under `tmdb:<mt>:<id>`
  useEffect(() => {
    if (!isTauriRuntime() || correction || correctionKey === initialCorrectionKeys.primaryKey) {
      return;
    }
    let cancelled = false;
    api
      .getMetadataCorrection(correctionKey)
      .then((found) => {
        if (!cancelled && found) setCorrection(found);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [correction, correctionKey, initialCorrectionKeys.primaryKey]);

  const epCorrectionKey = useMemo(
    () => `${correctionKey}:S${selectedSeason}`,
    [correctionKey, selectedSeason]
  );

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const allMetaKeys = [
      activeCorrectionKeys.primaryKey,
      ...activeCorrectionKeys.fallbackKeys,
    ];
    const candidates = allMetaKeys.flatMap((k) =>
      selectedSeason === 1 ? [`${k}:S1`, k] : [`${k}:S${selectedSeason}`]
    );
    (async () => {
      for (const key of candidates) {
        const found = await api.getEpisodeTitleCorrection(key).catch(() => null);
        if (cancelled) return;
        if (found) {
          setEpCorrection(found);
          return;
        }
      }
      if (!cancelled) setEpCorrection(null);
    })();
    return () => {
      cancelled = true;
    };
  }, [activeCorrectionKeys, selectedSeason]);

  useEffect(() => {
    if (!isTauriRuntime() || activeMt !== 'tv' || !tmdbDetail || !hasTmdb) return;
    let cancelled = false;
    setLoadingEps(true);
    api
      .tmdbSeasonEpisodes(tmdbDetail.id, selectedSeason)
      .then((eps) => {
        if (!cancelled) setEpisodes(eps);
      })
      .catch(() => {
        if (!cancelled) setEpisodes([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingEps(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeMt, hasTmdb, selectedSeason, tmdbDetail]);

  // 4. Load TMDB gallery images (stills & posters)
  const loadGalleryPage = useCallback(
    async (page: number) => {
      if (!isTauriRuntime() || !activeTmdbId || !hasTmdb) return;
      setGalleryLoading(true);
      try {
        const res = await api.tmdbImages(activeMt, activeTmdbId, page, 18);
        setGalleryPage(res.page);
        setGalleryTotalPages(res.totalPages);
        setGalleryItems((prev) => (page === 1 ? res.list : [...prev, ...res.list]));
      } catch {
        // ignore optional gallery failure
      } finally {
        setGalleryLoading(false);
      }
    },
    [activeMt, activeTmdbId, hasTmdb]
  );

  useEffect(() => {
    if (activeTmdbId && hasTmdb) {
      void loadGalleryPage(1);
    }
  }, [activeTmdbId, hasTmdb, loadGalleryPage]);

  // Fused display properties (SQLite correction > TMDB/Douban/Bangumi > seed)
  const title =
    correction?.title ||
    tmdbDetail?.title ||
    doubanDetail?.title ||
    bgmSubject?.nameCn ||
    bgmSubject?.name ||
    initialTitle ||
    seed?.title ||
    '加载中...';

  const originalTitle =
    correction?.originalTitle ||
    tmdbDetail?.originalTitle ||
    doubanDetail?.originalTitle ||
    (bgmSubject?.name && bgmSubject.name !== title ? bgmSubject.name : '') ||
    seed?.originalTitle ||
    '';

  const year =
    correction?.year ||
    extractYear(tmdbDetail?.releaseDate) ||
    doubanDetail?.year ||
    bgmSubject?.date?.slice(0, 4) ||
    seed?.year ||
    extractYear(seed?.releaseDate) ||
    '';

  const tmdbVote = tmdbDetail?.voteAverage ?? 0;
  const doubanVote = doubanDetail?.rating ?? 0;
  const bgmVote = bgmSubject?.rating ?? 0;
  const primaryVote =
    correction?.rating || tmdbVote || doubanVote || bgmVote || seed?.voteAverage || 0;

  const overview =
    correction?.overview ||
    tmdbDetail?.overview ||
    doubanDetail?.intro ||
    bgmSubject?.summary ||
    seed?.overview ||
    '';

  const genres: string[] = useMemo(() => {
    const s = new Set<string>();
    tmdbDetail?.genres?.forEach((g) => s.add(g.name));
    doubanDetail?.genres?.forEach((g) => s.add(g));
    if (s.size === 0) bgmSubject?.tags?.slice(0, 6).forEach((t) => s.add(t));
    return Array.from(s);
  }, [bgmSubject?.tags, doubanDetail?.genres, tmdbDetail?.genres]);

  const rawPoster =
    correction?.poster ||
    tmdbDetail?.posterPath ||
    doubanDetail?.poster ||
    bgmSubject?.poster ||
    seed?.posterPath ||
    seed?.posterUrl ||
    '';
  const rawBackdrop =
    correction?.backdrop ||
    tmdbDetail?.backdropPath ||
    doubanDetail?.coverUrl ||
    seed?.backdropPath ||
    seed?.backdropUrl ||
    rawPoster;

  const posterUrl = buildSmartPosterUrl(rawPoster, settings, proxyPort, 'w500');
  const backdropUrl = buildSmartPosterUrl(rawBackdrop, settings, proxyPort, 'w1280');

  const resolvedDoubanId = doubanDetail?.id || effectiveDoubanId || '';
  const favKey = activeTmdbId
    ? `tmdb:${activeMt}:${activeTmdbId}`
    : resolvedDoubanId
      ? `douban:${resolvedDoubanId}`
      : bangumiId
        ? `bgm:${bangumiId}`
        : `title:${title}`;
  const isFav = favoriteKeys.has(favKey);

  // Trigger quick multi-source lookup when switching to 'sources' resource tab
  const loadQuickSources = useCallback(async () => {
    if (!isTauriRuntime() || !title || title === '加载中...') return;
    setQuickSourcesLoading(true);
    try {
      const res = await api.sourcesSearchMulti(title);
      setQuickSources(res.results.slice(0, 24));
    } catch {
      setQuickSources([]);
    } finally {
      setQuickSourcesLoading(false);
    }
  }, [title]);

  useEffect(() => {
    if (resourceTab === 'sources' && quickSources.length === 0 && title && title !== '加载中...') {
      void loadQuickSources();
    }
  }, [loadQuickSources, quickSources.length, resourceTab, title]);

  // Open trailer picker
  const openTrailers = async () => {
    setTrailerOpen(true);
    if (!activeTmdbId || !hasTmdb || tmdbVideos.length > 0) return;
    setTrailerLoading(true);
    setTrailerError('');
    try {
      const vids = await api.tmdbVideos(activeMt, activeTmdbId);
      setTmdbVideos(vids);
    } catch (e) {
      setTrailerError(getErrorMessage(e, '加载 TMDB 预告片失败'));
    } finally {
      setTrailerLoading(false);
    }
  };

  // Filtered gallery images
  const filteredGallery = useMemo(() => {
    if (galleryFilter === 'all') return galleryItems;
    return galleryItems.filter((img) => img.imageType === galleryFilter);
  }, [galleryFilter, galleryItems]);

  const openGalleryAt = (idx: number) => {
    const imgs: ViewerImage[] = filteredGallery.map((img, i) => ({
      src: buildTmdbImageUrl(img.filePath, 'original', settings.tmdb.imageBaseUrl),
      thumb: buildTmdbImageUrl(img.filePath, 'w300', settings.tmdb.imageBaseUrl),
      caption: `${title} · ${img.imageType === 'poster' ? '海报' : '剧照'} #${i + 1}`,
      meta: img.width && img.height ? `${img.width}×${img.height}` : undefined,
    }));
    setViewerImages(imgs);
    setViewerIndex(idx);
  };

  const openEpisodeStill = async (ep: TmdbEpisode) => {
    const fallbackStill = ep.stillPath
      ? [
          {
            src: buildTmdbImageUrl(ep.stillPath, 'original', settings.tmdb.imageBaseUrl),
            thumb: buildTmdbImageUrl(ep.stillPath, 'w300', settings.tmdb.imageBaseUrl),
            caption: `E${String(ep.episodeNumber).padStart(2, '0')} · ${epCorrection?.titles?.[String(ep.episodeNumber)] || ep.name}`,
          },
        ]
      : [];
    if (fallbackStill.length > 0) {
      setViewerImages(fallbackStill);
      setViewerIndex(0);
    }
    if (activeTmdbId && hasTmdb) {
      try {
        const extra = await api.tmdbEpisodeImages(activeTmdbId, selectedSeason, ep.episodeNumber);
        if (extra.length > 0) {
          setViewerImages(
            extra.map((st, i) => ({
              src: buildTmdbImageUrl(st.filePath, 'original', settings.tmdb.imageBaseUrl),
              thumb: buildTmdbImageUrl(st.filePath, 'w300', settings.tmdb.imageBaseUrl),
              caption: `E${String(ep.episodeNumber).padStart(2, '0')} 剧照 #${i + 1}`,
              meta: st.width && st.height ? `${st.width}×${st.height}` : undefined,
            }))
          );
          setViewerIndex(0);
        }
      } catch {
        // keep primary still
      }
    }
  };

  const directorsText = useMemo(() => {
    if (credits?.directors?.length) return credits.directors.map((d) => d.name).join(' / ');
    if (doubanDetail?.directors?.length) return doubanDetail.directors.map((d) => d.name).join(' / ');
    return '';
  }, [credits?.directors, doubanDetail?.directors]);

  const countriesText =
    doubanDetail?.countries?.join(' / ') || tmdbDetail?.originCountry?.join(' / ') || '';
  const epCountHint =
    tmdbDetail?.numberOfEpisodes ||
    doubanDetail?.episodesCount ||
    bgmSubject?.eps ||
    seed?.episodeCount;

  const hasDoubanCast =
    (!credits || credits.cast.length === 0) &&
    (!tmdbDetail || tmdbDetail.cast.length === 0) &&
    Boolean(doubanDetail && doubanDetail.actors.length > 0);

  return (
    <div className="space-y-8 animate-fade-in">
      {/* Backdrop Hero Card */}
      <div className="relative rounded-3xl overflow-hidden bg-gray-900 text-white shadow-2xl ring-1 ring-black/10 dark:ring-white/10">
        {backdropUrl && (
          <img
            src={backdropUrl}
            alt={title}
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover opacity-45 scale-105 blur-[1px]"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-r from-black/92 via-black/78 to-black/45" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/92 via-transparent to-black/30" />

        <div className="relative z-10 p-6 sm:p-9 flex flex-col sm:flex-row gap-6 sm:gap-8">
          {/* 2:3 Poster (clickable to open ImageViewer) */}
          <button
            type="button"
            onClick={() => {
              if (!posterUrl) return;
              const origSrc = rawPoster.startsWith('/')
                ? buildTmdbImageUrl(rawPoster, 'original', settings.tmdb.imageBaseUrl)
                : posterUrl;
              setViewerImages([{ src: origSrc, thumb: posterUrl, caption: `${title} · 海报` }]);
              setViewerIndex(0);
            }}
            className="w-36 sm:w-48 lg:w-56 flex-shrink-0 aspect-[2/3] rounded-2xl overflow-hidden shadow-2xl ring-1 ring-white/15 bg-gray-800 group relative cursor-zoom-in self-start"
            title="点击查看大图"
          >
            {posterUrl && (
              <img
                src={posterUrl}
                alt={title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
              />
            )}
          </button>

          {/* Metadata Column */}
          <div className="flex-1 min-w-0 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="px-2 py-0.5 rounded-md font-semibold bg-brand-500 text-white">
                  {activeMt === 'movie' ? '电影' : '剧集'}
                </span>
                {tmdbVote > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-500/20 text-sky-200 font-bold border border-sky-400/30">
                    <Star className="w-3 h-3 fill-amber-400 text-amber-400" />
                    TMDB {tmdbVote.toFixed(1)}
                  </span>
                )}
                {doubanVote > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/25 text-emerald-200 font-bold border border-emerald-400/30">
                    <Star className="w-3 h-3 fill-emerald-300 text-emerald-300" />
                    豆瓣 {doubanVote.toFixed(1)}
                    {doubanDetail?.ratingCount ? (
                      <span className="font-normal opacity-75">
                        ({doubanDetail.ratingCount.toLocaleString()})
                      </span>
                    ) : null}
                  </span>
                )}
                {bgmVote > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-pink-500/25 text-pink-200 font-bold border border-pink-400/30">
                    BGM {bgmVote.toFixed(1)}
                  </span>
                )}
                {year && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/10 text-gray-200">
                    <Calendar className="w-3 h-3" />
                    {year}
                  </span>
                )}
                {tmdbDetail?.runtime ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/10 text-gray-200">
                    <Clock className="w-3 h-3" />
                    {tmdbDetail.runtime} 分钟
                  </span>
                ) : doubanDetail?.durations?.[0] ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/10 text-gray-200">
                    <Clock className="w-3 h-3" />
                    {doubanDetail.durations[0]}
                  </span>
                ) : null}
                {epCountHint && activeMt === 'tv' && (
                  <span className="px-2 py-0.5 rounded-md bg-white/10 text-gray-200">
                    {tmdbDetail?.numberOfSeasons ? `${tmdbDetail.numberOfSeasons} 季 · ` : ''}
                    {epCountHint} 集
                  </span>
                )}
                {correction && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/25 text-amber-200 border border-amber-400/30 font-medium">
                    <Sparkles className="w-3 h-3" />
                    已手动纠错
                  </span>
                )}
              </div>

              <div>
                <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight leading-tight">
                  {title}
                </h1>
                {originalTitle && originalTitle !== title && (
                  <p className="text-xs sm:text-sm text-gray-400 mt-1">{originalTitle}</p>
                )}
                {tmdbDetail?.tagline && (
                  <p className="text-xs italic text-brand-300/90 mt-1">“{tmdbDetail.tagline}”</p>
                )}
              </div>

              {genres.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {genres.map((g) => (
                    <span
                      key={g}
                      className="px-2.5 py-0.5 rounded-full text-xs bg-white/10 text-gray-200 border border-white/10"
                    >
                      {g}
                    </span>
                  ))}
                </div>
              )}

              {(directorsText || countriesText || doubanDetail?.aka?.length) && (
                <div className="text-xs text-gray-300/90 space-y-1">
                  {directorsText && (
                    <div>
                      <span className="text-gray-400">导演：</span>
                      {directorsText}
                    </div>
                  )}
                  {countriesText && (
                    <div>
                      <span className="text-gray-400">地区：</span>
                      {countriesText}
                      {doubanDetail?.languages?.length
                        ? ` · 语言：${doubanDetail.languages.join(' / ')}`
                        : ''}
                    </div>
                  )}
                  {doubanDetail?.aka && doubanDetail.aka.length > 0 && (
                    <div className="truncate">
                      <span className="text-gray-400">又名：</span>
                      {doubanDetail.aka.slice(0, 4).join(' / ')}
                    </div>
                  )}
                </div>
              )}

              {overview && (
                <p className="text-xs sm:text-sm text-gray-200/90 leading-relaxed max-w-3xl whitespace-pre-line">
                  {overview}
                </p>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => navigate({ name: 'search', query: title, tab: 'sources' })}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold bg-brand-500 hover:bg-brand-400 text-white shadow-lg shadow-brand-600/30 transition-colors"
              >
                <Search className="w-4 h-4" />
                <span>流式搜源播放</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  void toggleFavorite({
                    key: favKey,
                    itemType: activeTmdbId ? 'tmdb' : resolvedDoubanId ? 'douban' : 'bangumi',
                    title,
                    poster: rawPoster,
                    year,
                    voteAverage: primaryVote,
                    mediaType: activeMt,
                    tmdbId: activeTmdbId ?? null,
                    source: activeTmdbId ? 'tmdb' : resolvedDoubanId ? 'douban' : 'bangumi',
                    sourceName: activeTmdbId ? 'TMDB' : resolvedDoubanId ? '豆瓣' : 'BGM',
                    searchTitle: title,
                  })
                }
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-medium border transition-colors ${
                  isFav
                    ? 'bg-rose-500 border-rose-400 text-white'
                    : 'bg-white/12 hover:bg-white/20 border-white/20 text-white'
                }`}
              >
                <Heart className={`w-4 h-4 ${isFav ? 'fill-white' : ''}`} />
                <span>{isFav ? '已收藏' : '加入收藏'}</span>
              </button>

              {(activeTmdbId && hasTmdb) || (doubanDetail?.trailers?.length ?? 0) > 0 ? (
                <button
                  type="button"
                  onClick={() => void openTrailers()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium bg-white/12 hover:bg-white/20 border border-white/20 text-white transition-colors"
                >
                  <Film className="w-4 h-4 text-rose-300" />
                  <span>预告片</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={() => setCorrectOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium bg-white/12 hover:bg-white/20 border border-white/20 text-white transition-colors"
              >
                <Wand2 className="w-4 h-4 text-amber-300" />
                <span>纠错</span>
              </button>

              {loading && (
                <span className="inline-flex items-center gap-1.5 text-xs text-gray-300">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-400" />
                  加载中...
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-500">
          {error}
        </div>
      )}

      {/* Embedded Resource Search (PanSou 4K & Quick Video Sources) */}
      {title && title !== '加载中...' && (
        <section className="rounded-2xl p-5 bg-white/75 dark:bg-gray-900/65 border border-gray-200/70 dark:border-gray-800 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <CapsuleSwitch
              size="sm"
              active={resourceTab}
              onChange={(v) => setResourceTab(v as 'sources' | 'pansou')}
              options={[
                { label: '网盘搜索', value: 'pansou' },
                {
                  label: '视频源',
                  value: 'sources',
                  badge: quickSources.length || undefined,
                },
              ]}
            />
            <button
              type="button"
              onClick={() => navigate({ name: 'search', query: title, tab: 'sources' })}
              className="inline-flex items-center gap-1 text-xs text-brand-600 dark:text-brand-400 hover:underline"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>完整搜索 →</span>
            </button>
          </div>

          {resourceTab === 'pansou' ? (
            <PansouPanel
              key={`${correctionKey}-${title}`}
              keyword={title}
              autoSearch
              mediaMeta={{
                title,
                poster: rawPoster,
                backdrop: rawBackdrop,
                year,
                overview,
                tmdbId: activeTmdbId ?? undefined,
                mediaType: activeMt,
                voteAverage: primaryVote,
              }}
            />
          ) : quickSourcesLoading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-gray-500">
              <Loader2 className="w-4 h-4 animate-spin text-brand-500" />
              <span>正在并发检索已启用视频源...</span>
            </div>
          ) : quickSources.length === 0 ? (
            <div className="py-10 text-center text-xs text-gray-400 space-y-2">
              <p>未在已启用普通视频源中直接命中「{title}」</p>
              <button
                type="button"
                onClick={() => void loadQuickSources()}
                className="px-3 py-1 rounded-lg bg-brand-600 text-white font-medium"
              >
                重新检索
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
              {quickSources.map((src) => (
                <button
                  key={`${src.source}+${src.id}`}
                  type="button"
                  onClick={() => void openSourceItemAndPlay(src)}
                  className="flex items-center justify-between gap-2.5 p-3 rounded-xl bg-gray-50 hover:bg-brand-500/12 dark:bg-gray-800/60 dark:hover:bg-brand-500/15 border border-gray-200/70 dark:border-gray-700/70 text-left transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold truncate">{src.title}</div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 truncate mt-0.5">
                      {src.sourceName || src.source}
                      {src.year ? ` · ${src.year}` : ''}
                      {src.vodRemarks ? ` · ${src.vodRemarks}` : ''}
                    </div>
                  </div>
                  <Play className="w-4 h-4 text-brand-500 fill-brand-500 flex-shrink-0" />
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TV Seasons & Episodes (with SQLite EpisodeTitleCorrectDialog & episode still viewer) */}
      {activeMt === 'tv' && tmdbDetail && tmdbDetail.seasons.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-lg font-bold flex items-center gap-2">
                <span className="w-1 h-5 rounded-full bg-brand-500" />
                <span>分集信息</span>
              </h2>
              {episodes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setEpCorrectOpen(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-gray-100 hover:bg-brand-500/15 dark:bg-gray-800 dark:hover:bg-brand-500/20 text-gray-700 dark:text-gray-200"
                >
                  <ListOrdered className="w-3.5 h-3.5 text-brand-500" />
                  <span>{epCorrection ? '已纠错集数标题' : '集数标题纠错'}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide">
              {tmdbDetail.seasons.map((s) => (
                <button
                  key={s.seasonNumber}
                  type="button"
                  onClick={() => setSelectedSeason(s.seasonNumber)}
                  className={`px-3 py-1 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                    selectedSeason === s.seasonNumber
                      ? 'bg-brand-500 text-white'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700'
                  }`}
                >
                  {s.name} ({s.episodeCount})
                </button>
              ))}
            </div>
          </div>

          {loadingEps ? (
            <div className="py-8 flex justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-brand-500" />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {episodes.map((ep) => {
                const still = buildTmdbImageUrl(ep.stillPath, 'w300', settings.tmdb.imageBaseUrl);
                const correctedName = epCorrection?.titles?.[String(ep.episodeNumber)];
                return (
                  <div
                    key={ep.id || ep.episodeNumber}
                    className="flex gap-3 p-2.5 rounded-xl bg-white/75 dark:bg-gray-900/65 border border-gray-200/70 dark:border-gray-800"
                  >
                    <button
                      type="button"
                      onClick={() => void openEpisodeStill(ep)}
                      className="w-28 h-16 flex-shrink-0 rounded-lg overflow-hidden bg-gray-200 dark:bg-gray-800 cursor-zoom-in group"
                      title="点击查看本集高清剧照"
                    >
                      {still ? (
                        <img
                          src={still}
                          alt={ep.name}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-gray-400">
                          <ImageIcon className="w-4 h-4" />
                        </div>
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-gray-900 dark:text-gray-100 truncate">
                        E{String(ep.episodeNumber).padStart(2, '0')} · {correctedName || ep.name}
                      </div>
                      <p className="text-[11px] text-gray-500 dark:text-gray-400 line-clamp-2 mt-0.5 leading-snug">
                        {ep.overview || ep.airDate || '暂无简介'}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Stills & Posters Gallery (T2.3 + T2.7) */}
      {galleryItems.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h2 className="text-lg font-bold flex items-center gap-2">
              <span className="w-1 h-5 rounded-full bg-brand-500" />
              <span>剧照画廊</span>
              <span className="text-xs font-normal text-gray-400">
                (点击全屏浏览 / 支持方向键与滚轮缩放)
              </span>
            </h2>
            <CapsuleSwitch
              size="sm"
              active={galleryFilter}
              onChange={(v) => setGalleryFilter(v as 'all' | 'backdrop' | 'poster')}
              options={[
                { label: '全部', value: 'all', badge: galleryItems.length },
                {
                  label: '横版剧照',
                  value: 'backdrop',
                  badge: galleryItems.filter((i) => i.imageType === 'backdrop').length || undefined,
                },
                {
                  label: '海报',
                  value: 'poster',
                  badge: galleryItems.filter((i) => i.imageType === 'poster').length || undefined,
                },
              ]}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-2.5">
            {filteredGallery.map((img, idx) => (
              <button
                key={`${img.filePath}-${idx}`}
                type="button"
                onClick={() => openGalleryAt(idx)}
                className={`group relative overflow-hidden rounded-xl bg-gray-200 dark:bg-gray-800 border border-gray-200/60 dark:border-gray-800 cursor-zoom-in ${
                  img.imageType === 'poster' ? 'aspect-[2/3]' : 'aspect-video'
                }`}
              >
                <img
                  src={buildTmdbImageUrl(img.filePath, 'w500', settings.tmdb.imageBaseUrl)}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                />
                {img.width > 0 && (
                  <span className="absolute bottom-1 right-1 px-1.5 py-0.5 rounded bg-black/60 text-[9px] font-mono text-white opacity-0 group-hover:opacity-100 transition-opacity">
                    {img.width}×{img.height}
                  </span>
                )}
              </button>
            ))}
          </div>

          {galleryPage < galleryTotalPages && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                disabled={galleryLoading}
                onClick={() => void loadGalleryPage(galleryPage + 1)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-50"
              >
                {galleryLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  加载更多剧照（第 {galleryPage} / {galleryTotalPages} 页）
                </span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* Full Cast & Crew Credits (TMDB full credits or Douban fallback) */}
      {(credits?.cast.length || tmdbDetail?.cast.length || hasDoubanCast) ? (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-lg font-bold flex items-center gap-2">
              <span className="w-1 h-5 rounded-full bg-brand-500" />
              <span>完整演职员表</span>
            </h2>
            {credits && credits.crew.length > 0 && (
              <CapsuleSwitch
                size="sm"
                active={creditTab}
                onChange={(v) => setCreditTab(v as 'cast' | 'crew')}
                options={[
                  { label: '演员', value: 'cast', badge: credits.cast.length },
                  { label: '导演 / 主创', value: 'crew', badge: credits.crew.length },
                ]}
              />
            )}
          </div>

          <ScrollableRow title="">
            {hasDoubanCast
              ? [
                  ...(doubanDetail?.directors || []),
                  ...(doubanDetail?.actors || []),
                ].map((p, idx) => {
                  const avatar = p.avatar
                    ? buildDoubanImageUrl(p.avatar, settings.douban, proxyPort)
                    : '';
                  return (
                    <div
                      key={`${p.id || p.name}-${idx}`}
                      className="w-28 flex-shrink-0 rounded-xl overflow-hidden bg-white/70 dark:bg-gray-900/65 border border-gray-200/60 dark:border-gray-800"
                    >
                      <div className="aspect-[3/4] bg-gray-200 dark:bg-gray-800 flex items-center justify-center">
                        {avatar ? (
                          <img
                            src={avatar}
                            alt={p.name}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Users className="w-6 h-6 text-gray-400" />
                        )}
                      </div>
                      <div className="p-2">
                        <div className="text-xs font-semibold truncate">{p.name}</div>
                        <div className="text-[10px] text-gray-500 dark:text-gray-400 truncate">
                          {p.role}
                        </div>
                      </div>
                    </div>
                  );
                })
              : creditTab === 'crew' && credits
                ? credits.crew.slice(0, 40).map((c, idx) => {
                    const avatar = buildTmdbImageUrl(
                      c.profilePath,
                      'w185',
                      settings.tmdb.imageBaseUrl
                    );
                    return (
                      <div
                        key={`${c.id}-${c.job}-${idx}`}
                        className="w-28 flex-shrink-0 rounded-xl overflow-hidden bg-white/70 dark:bg-gray-900/65 border border-gray-200/60 dark:border-gray-800"
                      >
                        <div className="aspect-[3/4] bg-gray-200 dark:bg-gray-800 flex items-center justify-center">
                          {avatar ? (
                            <img
                              src={avatar}
                              alt={c.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Users className="w-6 h-6 text-gray-400" />
                          )}
                        </div>
                        <div className="p-2">
                          <div className="text-xs font-semibold truncate">{c.name}</div>
                          <div className="text-[10px] text-gray-500 dark:text-gray-400 truncate">
                            {c.job || c.department}
                          </div>
                        </div>
                      </div>
                    );
                  })
                : (credits?.cast || tmdbDetail?.cast || []).slice(0, 40).map((c) => {
                    const avatar = buildTmdbImageUrl(
                      c.profilePath,
                      'w185',
                      settings.tmdb.imageBaseUrl
                    );
                    return (
                      <div
                        key={c.id}
                        className="w-28 flex-shrink-0 rounded-xl overflow-hidden bg-white/70 dark:bg-gray-900/65 border border-gray-200/60 dark:border-gray-800"
                      >
                        <div className="aspect-[3/4] bg-gray-200 dark:bg-gray-800 flex items-center justify-center">
                          {avatar ? (
                            <img
                              src={avatar}
                              alt={c.name}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Users className="w-6 h-6 text-gray-400" />
                          )}
                        </div>
                        <div className="p-2">
                          <div className="text-xs font-semibold truncate">{c.name}</div>
                          <div className="text-[10px] text-gray-500 dark:text-gray-400 truncate">
                            {c.character}
                          </div>
                        </div>
                      </div>
                    );
                  })}
          </ScrollableRow>
        </section>
      ) : null}

      {/* Douban Short Comments (T2.8 - auto hides & makes zero requests if globally disabled) */}
      {title && title !== '加载中...' && (
        <DoubanComments
          doubanId={resolvedDoubanId || undefined}
          mediaType={activeMt}
          titleHint={title}
        />
      )}

      {/* Multi-Source Smart Recommendations (T2.7 - Douban / TMDB / Mixed) */}
      {title && title !== '加载中...' && (
        <SmartRecommendations
          title={title}
          doubanId={resolvedDoubanId || undefined}
          tmdbId={activeTmdbId ?? undefined}
          mediaType={activeMt}
          year={year}
        />
      )}

      {/* Modals */}
      <ImageViewer
        images={viewerImages}
        index={viewerIndex}
        onClose={() => setViewerIndex(null)}
        onIndexChange={setViewerIndex}
      />

      <TrailerPickerDialog
        open={trailerOpen}
        title={title}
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
        correctionKey={correctionKey}
        currentTitle={title === '加载中...' ? initialTitle || '' : title}
        currentYear={year}
        currentEpisodeCount={epCountHint}
        currentMediaType={activeMt}
        existing={correction}
        onSaved={(next) => {
          setCorrection(next);
          setTmdbVideos([]);
        }}
        onClose={() => setCorrectOpen(false)}
      />

      <EpisodeTitleCorrectDialog
        open={epCorrectOpen}
        correctionKey={epCorrectionKey}
        videoTitle={title}
        episodes={episodes.map((e) => ({
          index: e.episodeNumber,
          label: `E${String(e.episodeNumber).padStart(2, '0')} · ${e.name}`,
        }))}
        defaultTmdbId={activeTmdbId}
        defaultSeason={selectedSeason}
        existing={epCorrection}
        onSaved={setEpCorrection}
        onClose={() => setEpCorrectOpen(false)}
      />
    </div>
  );
};
