import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Heart, Megaphone, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { AnnouncementModal } from '@/components/AnnouncementModal';
import { BannerCarousel } from '@/components/BannerCarousel';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import { ContinueWatching } from '@/components/ContinueWatching';
import { FireworksCanvas } from '@/components/FireworksCanvas';
import { HomeCustomizeDrawer } from '@/components/HomeCustomizeDrawer';
import { ScrollableRow } from '@/components/ScrollableRow';
import { VideoCard } from '@/components/VideoCard';
import { getTodayWeekdayKey } from '@/components/WeekdaySelector';
import {
  api,
  buildBangumiImageUrl,
  buildDoubanImageUrl,
  buildLocalProxyImageUrl,
  buildSmartPosterUrl,
  buildTmdbImageUrl,
  getErrorMessage,
  isTauriRuntime,
} from '@/lib/api';
import { extractYear } from '@/lib/format';
import { getRouteSnapshotKey } from '@/lib/router';
import { useApp } from '@/store/appStore';
import type {
  BangumiCalendarItem,
  BannerSlide,
  CmsVideoItem,
  DoubanItem,
  HomeModuleId,
  TmdbItem,
} from '@/types';

interface UnifiedHomeCard {
  key: string;
  favKey: string;
  title: string;
  originalTitle?: string;
  poster: string;
  rawPoster: string;
  year: string;
  rating?: number;
  badge?: string;
  subText?: string;
  kind: 'tmdb' | 'douban' | 'bangumi' | 'cms';
  mediaType: 'movie' | 'tv';
  tmdbItem?: TmdbItem;
  doubanId?: string;
  bangumiId?: number;
  cmsItem?: CmsVideoItem;
}

interface HomeFeed {
  bannerSlides: BannerSlide[];
  bannerNotice: string | null;
  movies: UnifiedHomeCard[];
  moviesSub: string;
  duanju: UnifiedHomeCard[];
  duanjuSub: string;
  bangumi: UnifiedHomeCard[];
  bangumiSub: string;
  tvs: UnifiedHomeCard[];
  tvsSub: string;
  shows: UnifiedHomeCard[];
  showsSub: string;
  upcoming: UnifiedHomeCard[];
  upcomingSub: string;
}

const EMPTY_FEED: HomeFeed = {
  bannerSlides: [],
  bannerNotice: null,
  movies: [],
  moviesSub: '',
  duanju: [],
  duanjuSub: '',
  bangumi: [],
  bangumiSub: '',
  tvs: [],
  tvsSub: '',
  shows: [],
  showsSub: '',
  upcoming: [],
  upcomingSub: '',
};

const WEEKDAY_CN: Record<string, string> = {
  Mon: '周一',
  Tue: '周二',
  Wed: '周三',
  Thu: '周四',
  Fri: '周五',
  Sat: '周六',
  Sun: '周日',
};

const HOME_SNAPSHOT_TTL_MS = 5 * 60 * 1000;

interface HomeSnapshot {
  activeTab: 'home' | 'favorites';
  feed: HomeFeed;
  savedAt: number;
  settingsSig: string;
}

export const HomePage: React.FC = () => {
  const {
    settings,
    settingsLoaded,
    proxyPort,
    navigate,
    favorites,
    favoriteKeys,
    toggleFavorite,
    openQuarkAndPlay,
    openDirectUrlAndPlay,
    openSourceItemAndPlay,
    navigationAction,
    getPageSnapshot,
    savePageSnapshot,
  } = useApp();

  const home = settings.home;
  const hasTmdb = Boolean(settings.tmdb.apiKey.trim());
  const settingsSig = `${home.bannerEnabled}|${home.bannerDataSource}|${home.discoverDefaultSource}|${hasTmdb ? '1' : '0'}|${settings.douban.primaryProxyType}|${settings.douban.backupProxyType}|${settings.anime.bangumiSource}`;

  const snapshotKey = getRouteSnapshotKey({ name: 'home' });
  const rawSnapshot = getPageSnapshot<HomeSnapshot>(snapshotKey);
  const snapshotHasData = Boolean(
    rawSnapshot &&
      (rawSnapshot.feed.bannerSlides.length > 0 ||
        rawSnapshot.feed.movies.length > 0 ||
        rawSnapshot.feed.tvs.length > 0 ||
        rawSnapshot.feed.bangumi.length > 0)
  );
  const canRestoreSnapshot =
    snapshotHasData &&
    rawSnapshot &&
    (navigationAction === 'pop' ||
      (Date.now() - rawSnapshot.savedAt < HOME_SNAPSHOT_TTL_MS &&
        rawSnapshot.settingsSig === settingsSig));
  const restored = canRestoreSnapshot ? rawSnapshot : undefined;

  const [activeTab, setActiveTab] = useState<'home' | 'favorites'>(
    navigationAction === 'pop' ? restored?.activeTab ?? 'home' : 'home'
  );
  const [feed, setFeed] = useState<HomeFeed>(restored?.feed ?? EMPTY_FEED);
  const [loading, setLoading] = useState(false);
  const [loadingSections, setLoadingSections] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [showAnnouncementManual, setShowAnnouncementManual] = useState(false);

  const loadSeqRef = useRef(0);
  const skipFirstLoadRef = useRef(Boolean(restored));

  useEffect(() => {
    const hasData =
      feed.bannerSlides.length > 0 ||
      feed.movies.length > 0 ||
      feed.tvs.length > 0 ||
      feed.bangumi.length > 0 ||
      feed.shows.length > 0 ||
      feed.upcoming.length > 0 ||
      feed.duanju.length > 0;
    if (!hasData) return;
    savePageSnapshot<HomeSnapshot>(snapshotKey, {
      activeTab,
      feed,
      savedAt: Date.now(),
      settingsSig,
    });
  }, [activeTab, feed, savePageSnapshot, settingsSig]);

  const enabledSet = useMemo(() => {
    const s = new Set<string>();
    for (const m of home.modules || []) {
      if (m.enabled) s.add(m.id);
    }
    return s;
  }, [home.modules]);

  const mapTmdb = useCallback(
    (it: TmdbItem, badgeText?: string): UnifiedHomeCard => ({
      key: `tmdb:${it.mediaType}:${it.id}`,
      favKey: `tmdb:${it.mediaType}:${it.id}`,
      title: it.title,
      originalTitle: it.originalTitle || undefined,
      poster: it.posterPath || '',
      rawPoster: it.posterPath || '',
      year: extractYear(it.releaseDate),
      rating: it.voteAverage > 0 ? it.voteAverage : undefined,
      badge: badgeText ?? (it.mediaType === 'movie' ? '电影' : '剧集'),
      kind: 'tmdb',
      mediaType: it.mediaType === 'tv' ? 'tv' : 'movie',
      tmdbItem: it,
    }),
    []
  );

  const mapDouban = useCallback(
    (it: DoubanItem, mt: 'movie' | 'tv', badgeText?: string): UnifiedHomeCard => ({
      key: `douban:${it.id}`,
      favKey: `douban:${it.id}`,
      title: it.title,
      poster: it.poster,
      rawPoster: it.poster,
      year: it.year,
      rating: it.rate && Number(it.rate) > 0 ? Number(it.rate) : undefined,
      badge: badgeText,
      subText: it.episodesInfo || undefined,
      kind: 'douban',
      mediaType: mt,
      doubanId: it.id,
    }),
    []
  );

  const mapBangumi = useCallback(
    (it: BangumiCalendarItem, dayCn: string): UnifiedHomeCard => {
      // Prefer medium/common (~400px) cover for small poster cards instead of multi-MB `large`
      const cardRaw = it.images?.common || it.images?.medium || it.poster;
      return {
        key: `bgm:${it.id}`,
        favKey: `bgm:${it.id}`,
        title: it.nameCn || it.name,
        originalTitle: it.nameCn && it.name !== it.nameCn ? it.name : undefined,
        poster: cardRaw,
        rawPoster: it.poster || cardRaw,
        year: it.airDate?.slice(0, 4) || '',
        rating: it.rating && it.rating > 0 ? it.rating : undefined,
        badge: 'BGM',
        subText: dayCn,
        kind: 'bangumi',
        mediaType: 'tv',
        bangumiId: it.id,
      };
    },
    []
  );

  const mapCms = useCallback(
    (it: CmsVideoItem): UnifiedHomeCard => ({
      key: `cms:${it.source}+${it.id}`,
      favKey: `${it.source}+${it.id}`,
      title: it.title,
      poster: it.poster,
      rawPoster: it.poster,
      year: it.year,
      rating: it.rating && it.rating > 0 ? it.rating : undefined,
      badge: it.sourceName || '短剧',
      subText: it.vodRemarks || (it.episodeCount > 1 ? `${it.episodeCount}集` : undefined),
      kind: 'cms',
      mediaType: 'tv',
      cmsItem: it,
    }),
    []
  );

  const loadFeed = useCallback(
    async (forceRefresh = false) => {
      if (!isTauriRuntime()) return;
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError('');

      const useTmdbForRows = hasTmdb && home.discoverDefaultSource === 'tmdb';
      const todayKey = getTodayWeekdayKey();
      const todayCn = WEEKDAY_CN[todayKey] || '今日';

      const pending: Record<string, boolean> = {
        banner: Boolean(home.bannerEnabled),
        movies: enabledSet.has('movies'),
        tvs: enabledSet.has('tvs'),
        shows: enabledSet.has('shows'),
        upcoming: enabledSet.has('upcoming'),
        bangumi: enabledSet.has('bangumi'),
        duanju: enabledSet.has('duanju'),
      };
      setLoadingSections(pending);

      if (!home.bannerEnabled) {
        setFeed((prev) =>
          prev.bannerSlides.length > 0 ? { ...prev, bannerSlides: [], bannerNotice: null } : prev
        );
      }

      const markDone = (sec: string) => {
        if (loadSeqRef.current !== seq) return;
        setLoadingSections((prev) => (prev[sec] ? { ...prev, [sec]: false } : prev));
      };

      const errors: unknown[] = [];
      let anyPopulated = false;

      const runSection = (
        sec: string,
        enabled: boolean,
        fetcher: () => Promise<Partial<HomeFeed> & { count: number }>
      ): Promise<void> => {
        if (!enabled) {
          markDone(sec);
          return Promise.resolve();
        }
        return fetcher()
          .then(({ count, ...patch }) => {
            if (loadSeqRef.current !== seq) return;
            if (count > 0) anyPopulated = true;
            setFeed((prev) => ({ ...prev, ...patch }));
          })
          .catch((e) => {
            if (loadSeqRef.current !== seq) return;
            errors.push(e);
          })
          .finally(() => markDone(sec));
      };

      // Launch each section independently so rows mount & start loading images immediately on arrival
      await Promise.all([
        runSection('movies', enabledSet.has('movies'), async () => {
          const r = useTmdbForRows
            ? await api.tmdbTrending('movie', 'week', 1).then((res) => ({
                cards: res.results.map((it) => mapTmdb(it, '电影')),
                sub: 'TMDB 本周趋势',
              }))
            : await api
                .doubanCategories({ kind: 'movie', category: '热门', typeName: '全部', limit: 20 })
                .then((res) => ({
                  cards: res.list.map((it) => mapDouban(it, 'movie', '豆瓣')),
                  sub: '豆瓣近期热门',
                }));
          return { movies: r.cards, moviesSub: r.sub, count: r.cards.length };
        }),
        runSection('banner', Boolean(home.bannerEnabled), async () => {
          const r = await api.homeBanner(home.bannerDataSource);
          return {
            bannerSlides: r.slides,
            bannerNotice: r.fallbackNotice ?? null,
            count: r.slides.length,
          };
        }),
        runSection('tvs', enabledSet.has('tvs'), async () => {
          const r = useTmdbForRows
            ? await api.tmdbTrending('tv', 'week', 1).then((res) => ({
                cards: res.results.map((it) => mapTmdb(it, '剧集')),
                sub: 'TMDB 本周趋势',
              }))
            : await api
                .doubanCategories({ kind: 'tv', category: 'tv', typeName: 'tv', limit: 20 })
                .then((res) => ({
                  cards: res.list.map((it) => mapDouban(it, 'tv', '豆瓣')),
                  sub: '豆瓣热门剧集',
                }));
          return { tvs: r.cards, tvsSub: r.sub, count: r.cards.length };
        }),
        runSection('bangumi', enabledSet.has('bangumi'), async () => {
          const days = await api.bangumiCalendar(forceRefresh);
          const today = days.find((d) => d.en === todayKey) || days[0];
          const items = (today?.items || []).filter((i) => Boolean(i.poster || i.images?.common));
          const cards = items.map((i) => mapBangumi(i, today?.cn || todayCn));
          return {
            bangumi: cards,
            bangumiSub: `${today?.cn || todayCn}放送 · Bangumi 每日日历`,
            count: cards.length,
          };
        }),
        runSection('shows', enabledSet.has('shows'), async () => {
          const r = useTmdbForRows
            ? await api.tmdbDiscover({ category: 'show', page: 1 }).then((res) => ({
                cards: res.results.map((it) => mapTmdb(it, '综艺')),
                sub: 'TMDB 真人秀 / 脱口秀',
              }))
            : await api
                .doubanCategories({ kind: 'tv', category: 'show', typeName: 'show', limit: 20 })
                .then((res) => ({
                  cards: res.list.map((it) => mapDouban(it, 'tv', '综艺')),
                  sub: '豆瓣热门综艺',
                }));
          return { shows: r.cards, showsSub: r.sub, count: r.cards.length };
        }),
        runSection('upcoming', enabledSet.has('upcoming'), async () => {
          const r = hasTmdb
            ? await api.tmdbUpcoming(1).then((res) => ({
                cards: res.results.map((it) => mapTmdb(it, '新片')),
                sub: 'TMDB 院线速递',
              }))
            : await api
                .doubanCategories({ kind: 'movie', category: '最新', typeName: '全部', limit: 20 })
                .then((res) => ({
                  cards: res.list.map((it) => mapDouban(it, 'movie', '最新')),
                  sub: '豆瓣最新电影',
                }));
          return { upcoming: r.cards, upcomingSub: r.sub, count: r.cards.length };
        }),
        runSection('duanju', enabledSet.has('duanju'), async () => {
          const cmsList = await api.homeHotDuanju();
          if (cmsList.length > 0) {
            const cards = cmsList.map(mapCms);
            return { duanju: cards, duanjuSub: 'CMS 源站热门短剧', count: cards.length };
          }
          const dbList = await api.doubanList({ mediaType: 'tv', tag: '短剧', limit: 18 });
          const cards = dbList.list.map((it) => mapDouban(it, 'tv', '短剧'));
          return { duanju: cards, duanjuSub: '豆瓣热门短剧', count: cards.length };
        }),
      ]);

      if (loadSeqRef.current !== seq) return;
      if (!anyPopulated && errors.length > 0) {
        setError(getErrorMessage(errors[0], '加载首页榜单失败，请检查网络或代理设置'));
      }
      setLoading(false);
    },
    [
      enabledSet,
      hasTmdb,
      home.bannerDataSource,
      home.bannerEnabled,
      home.discoverDefaultSource,
      mapBangumi,
      mapCms,
      mapDouban,
      mapTmdb,
    ]
  );

  useEffect(() => {
    if (!settingsLoaded) return;
    if (skipFirstLoadRef.current) {
      skipFirstLoadRef.current = false;
      return;
    }
    void loadFeed(false);
  }, [
    settingsLoaded,
    settingsSig,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ]);

  const handleCardClick = (card: UnifiedHomeCard) => {
    if (card.kind === 'cms' && card.cmsItem) {
      void openSourceItemAndPlay(card.cmsItem);
      return;
    }
    if (card.kind === 'tmdb' && card.tmdbItem) {
      navigate({
        name: 'detail',
        mediaType: card.mediaType,
        id: card.tmdbItem.id,
        seed: card.tmdbItem,
      });
      return;
    }
    navigate({
      name: 'detail',
      mediaType: card.mediaType,
      doubanId: card.doubanId,
      bangumiId: card.bangumiId,
      title: card.title,
      seed: {
        title: card.title,
        originalTitle: card.originalTitle,
        posterUrl: card.rawPoster,
        year: card.year,
        voteAverage: card.rating || 0,
        doubanId: card.doubanId,
        bangumiId: card.bangumiId,
      },
    });
  };

  const resolveCardPoster = (card: UnifiedHomeCard): { primary: string; fallback?: string } => {
    if (card.kind === 'tmdb') {
      return {
        primary: buildTmdbImageUrl(card.rawPoster || card.poster, 'w342', settings.tmdb.imageBaseUrl),
      };
    }
    if (card.kind === 'douban') {
      const thumb = buildDoubanImageUrl(card.rawPoster || card.poster, settings.douban, proxyPort, 'thumb');
      const large = buildDoubanImageUrl(card.rawPoster || card.poster, settings.douban, proxyPort, 'large');
      return {
        primary: thumb,
        fallback: large !== thumb ? large : card.rawPoster.startsWith('http') ? card.rawPoster : undefined,
      };
    }
    if (card.kind === 'bangumi') {
      const src = card.poster || card.rawPoster;
      const thumb = buildBangumiImageUrl(src, settings.anime, proxyPort, 'thumb');
      const large = buildBangumiImageUrl(card.rawPoster || src, settings.anime, proxyPort, 'large');
      return {
        primary: thumb,
        fallback: large !== thumb ? large : card.rawPoster.startsWith('http') ? card.rawPoster : undefined,
      };
    }
    // CMS short drama: try direct first, fall back to local proxy if hotlink-blocked
    const direct = card.rawPoster || card.poster;
    return {
      primary: direct,
      fallback:
        direct && proxyPort && !direct.startsWith('http://127.0.0.1:')
          ? buildLocalProxyImageUrl(direct, proxyPort, card.cmsItem?.source)
          : undefined,
    };
  };

  const renderModuleRow = (modId: HomeModuleId | string, label: string, rowIdx: number) => {
    let items: UnifiedHomeCard[] = [];
    let actionLabel: string | undefined;
    let onAction: (() => void) | undefined;

    switch (modId) {
      case 'movies':
        items = feed.movies;
        actionLabel = '查看更多';
        onAction = () => navigate({ name: 'discover', category: 'movie' });
        break;
      case 'duanju':
        items = feed.duanju;
        actionLabel = '查看更多';
        onAction = () => navigate({ name: 'duanju' });
        break;
      case 'bangumi':
        items = feed.bangumi;
        actionLabel = '时刻表';
        onAction = () => navigate({ name: 'discover', category: 'anime', view: 'schedule' });
        break;
      case 'tvs':
        items = feed.tvs;
        actionLabel = '查看更多';
        onAction = () => navigate({ name: 'discover', category: 'tv' });
        break;
      case 'shows':
        items = feed.shows;
        actionLabel = '查看更多';
        onAction = () => navigate({ name: 'discover', category: 'show' });
        break;
      case 'upcoming':
        items = feed.upcoming;
        actionLabel = '查看更多';
        onAction = () => navigate({ name: 'discover', category: 'movie' });
        break;
      default:
        return null;
    }

    const sectionLoading = Boolean(loadingSections[modId]);
    if (!sectionLoading && items.length === 0) return null;

    return (
      <ScrollableRow
        key={modId}
        title={label}
        actionLabel={actionLabel}
        onAction={onAction}
      >
        {sectionLoading && items.length === 0
          ? Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="w-[140px] sm:w-[160px] lg:w-[174px] flex-shrink-0">
                <div className="aspect-[2/3] rounded-xl animate-pulse bg-gray-200 dark:bg-gray-800" />
                <div className="mt-2 h-3.5 w-3/4 rounded animate-pulse bg-gray-200 dark:bg-gray-800" />
              </div>
            ))
          : items.slice(0, 18).map((card, cardIdx) => {
              const { primary, fallback } = resolveCardPoster(card);
              const isHighPriority = rowIdx === 0 ? cardIdx < 6 : rowIdx === 1 ? cardIdx < 4 : false;
              return (
                <div
                  key={card.key}
                  className="w-[140px] sm:w-[160px] lg:w-[174px] flex-shrink-0"
                >
                  <VideoCard
                    title={card.title}
                    originalTitle={card.originalTitle}
                    posterUrl={primary}
                    fallbackPosterUrl={fallback}
                    priority={isHighPriority ? 'high' : 'auto'}
                    year={card.year}
                    rating={card.rating}
                    badge={card.badge}
                    subText={card.subText}
                    isFavorited={favoriteKeys.has(card.favKey)}
                    onToggleFavorite={() =>
                      void toggleFavorite({
                        key: card.favKey,
                        itemType: card.kind,
                        title: card.title,
                        poster: card.rawPoster,
                        year: card.year,
                        voteAverage: card.rating || 0,
                        mediaType: card.mediaType,
                        tmdbId: card.tmdbItem?.id ?? null,
                        totalEpisodes: card.cmsItem?.episodeCount,
                        source: card.kind === 'cms' ? card.cmsItem?.sourceKind || 'cms' : card.kind,
                        sourceName:
                          card.kind === 'cms'
                            ? card.cmsItem?.sourceName || ''
                            : card.kind === 'bangumi'
                              ? 'Bangumi'
                              : card.kind === 'douban'
                                ? '豆瓣'
                                : 'TMDB',
                        searchTitle: card.title,
                        vodRemarks: card.cmsItem?.vodRemarks || '',
                      })
                    }
                    onClick={() => handleCardClick(card)}
                  />
                </div>
              );
            })}
      </ScrollableRow>
    );
  };

  const bgUrl = home.customBackgroundUrl?.trim()
    ? buildSmartPosterUrl(home.customBackgroundUrl.trim(), settings, proxyPort, 'original')
    : '';
  const hasAnnouncement = home.announcementEnabled && Boolean(home.announcementContent?.trim());

  return (
    <div className="relative space-y-7">
      {/* Custom Home Background Image Layer (T2.5) */}
      {bgUrl && (
        <div
          className="fixed inset-0 z-0 pointer-events-none bg-cover bg-center bg-no-repeat transition-opacity duration-500"
          style={{
            backgroundImage: `url(${bgUrl})`,
            opacity: Math.min(0.85, Math.max(0.05, home.customBackgroundOpacity ?? 0.22)),
          }}
          aria-hidden="true"
        />
      )}

      {/* Festive Fireworks Canvas (T2.5) */}
      <FireworksCanvas mode={home.festiveFireworks || 'auto'} />

      {/* Site Announcement Modal (T2.5) */}
      <AnnouncementModal
        home={home}
        settingsLoaded={settingsLoaded}
        forceOpen={showAnnouncementManual}
        onForceClose={() => setShowAnnouncementManual(false)}
      />

      {/* Home Customize Drawer (T2.5) */}
      <HomeCustomizeDrawer
        open={customizeOpen}
        onClose={() => setCustomizeOpen(false)}
        onSaved={() => {
          void loadFeed(false);
        }}
      />

      {/* Top PrismPlay CapsuleSwitch + Quick Toolbar */}
      <div className="relative z-10 flex items-center justify-between gap-3 flex-wrap">
        <CapsuleSwitch
          options={[
            { label: '首页', value: 'home' },
            { label: '收藏夹', value: 'favorites', badge: favorites.length || undefined },
          ]}
          active={activeTab}
          onChange={(v) => setActiveTab(v as 'home' | 'favorites')}
        />

        {activeTab === 'home' && (
          <div className="flex items-center gap-2 flex-wrap">
            {hasAnnouncement && (
              <button
                type="button"
                onClick={() => setShowAnnouncementManual(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-brand-500/12 hover:bg-brand-500/20 border border-brand-500/25 text-brand-700 dark:text-brand-300 transition-colors"
              >
                <Megaphone className="w-3.5 h-3.5" />
                <span>公告</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setCustomizeOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-white/80 hover:bg-gray-100 dark:bg-gray-900/80 dark:hover:bg-gray-800 border border-gray-200/70 dark:border-gray-800 text-gray-700 dark:text-gray-200 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-brand-500" />
              <span>首页设置</span>
            </button>
            <button
              type="button"
              onClick={() => void loadFeed(true)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-900 dark:hover:bg-gray-800 border border-gray-200/70 dark:border-gray-800 text-gray-600 dark:text-gray-300 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>
        )}
      </div>

      {activeTab === 'favorites' ? (
        <div className="relative z-10">
          {favorites.length === 0 ? (
            <div className="py-24 text-center space-y-3">
              <Heart className="w-12 h-12 mx-auto text-gray-300 dark:text-gray-700" />
              <p className="text-base font-medium text-gray-600 dark:text-gray-300">
                暂无收藏
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-4">
              {favorites.map((fav) => {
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
                    : fav.poster.startsWith('http')
                      ? fav.poster
                      : undefined;
                return (
                  <VideoCard
                    key={fav.key}
                    title={fav.title}
                    posterUrl={posterUrl}
                    fallbackPosterUrl={fallbackPoster}
                    year={fav.year}
                    rating={fav.voteAverage > 0 ? fav.voteAverage : undefined}
                    isInvalid={Boolean(fav.isInvalid)}
                    badge={
                      fav.sourceName ||
                      (fav.itemType === 'quark'
                        ? '夸克'
                        : fav.itemType === 'douban'
                          ? '豆瓣'
                          : fav.itemType === 'bangumi'
                            ? 'BGM'
                            : fav.mediaType === 'movie'
                              ? '电影'
                              : '剧集')
                    }
                    subText={
                      fav.vodRemarks ||
                      (fav.totalEpisodes && fav.totalEpisodes > 1
                        ? `${fav.totalEpisodes}集`
                        : undefined)
                    }
                    isFavorited
                    onToggleFavorite={() => void toggleFavorite(fav)}
                    onClick={() => {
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
                      } else if (fav.tmdbId && fav.itemType === 'tmdb') {
                        navigate({
                          name: 'detail',
                          mediaType: fav.mediaType === 'tv' ? 'tv' : 'movie',
                          id: fav.tmdbId,
                        });
                      } else if (fav.key.startsWith('douban:')) {
                        navigate({
                          name: 'detail',
                          mediaType: fav.mediaType === 'tv' ? 'tv' : 'movie',
                          doubanId: fav.key.slice(7),
                          title: fav.title,
                          seed: { title: fav.title, posterUrl: fav.poster, year: fav.year },
                        });
                      } else if (fav.key.startsWith('bgm:')) {
                        navigate({
                          name: 'detail',
                          mediaType: 'tv',
                          bangumiId: Number(fav.key.slice(4)) || undefined,
                          title: fav.title,
                          seed: { title: fav.title, posterUrl: fav.poster, year: fav.year },
                        });
                      } else if (fav.shareUrl) {
                        openDirectUrlAndPlay({
                          url: fav.shareUrl,
                          title: fav.title,
                          isLive: fav.origin === 'live',
                          sourceKind: fav.source || fav.itemType,
                          sourceName: fav.sourceName || undefined,
                        });
                      } else {
                        navigate({
                          name: 'detail',
                          mediaType: fav.mediaType === 'tv' ? 'tv' : 'movie',
                          title: fav.title,
                        });
                      }
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="relative z-10 space-y-7">
          {/* Multi-Source Banner (TMDB / 腾讯 / 豆瓣) */}
          {home.bannerEnabled && (
            <BannerCarousel
              slides={feed.bannerSlides}
              loading={Boolean(loadingSections.banner) && feed.bannerSlides.length === 0}
              heightScale={home.bannerHeightScale}
              fallbackNotice={feed.bannerNotice}
            />
          )}

          {error && (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 flex items-center justify-between gap-3 text-xs text-red-600 dark:text-red-300">
              <span>{error}</span>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  type="button"
                  onClick={() => void loadFeed(true)}
                  className="px-3 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 font-semibold"
                >
                  重试
                </button>
                <button
                  type="button"
                  onClick={() => navigate({ name: 'settings', tab: 'tmdb' })}
                  className="px-3 py-1 rounded-lg bg-gray-200/80 dark:bg-gray-800 text-gray-700 dark:text-gray-200 font-medium whitespace-nowrap"
                >
                  数据源设置
                </button>
              </div>
            </div>
          )}

          {/* Continue Watching Row */}
          <ContinueWatching />

          {/* 6 Modular Configurable & Draggable Home Sections */}
          <div className="space-y-8">
            {(home.modules || [])
              .filter((m) => m.enabled)
              .map((m, idx) => renderModuleRow(m.id, m.label, idx))}
          </div>
        </div>
      )}
    </div>
  );
};
