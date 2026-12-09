import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FolderHeart, Loader2, RefreshCw, Settings } from 'lucide-react';
import { BackToTopButton } from '@/components/BackToTopButton';
import { BangumiScheduleTimeline } from '@/components/BangumiScheduleTimeline';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import {
  DEFAULT_MULTI_LEVEL,
  MultiLevelSelector,
  type MultiLevelContentType,
  type MultiLevelSelection,
} from '@/components/MultiLevelSelector';
import { VideoCard } from '@/components/VideoCard';
import { VirtualScrollableGrid } from '@/components/VirtualScrollableGrid';
import { WeekdaySelector, getTodayWeekdayKey } from '@/components/WeekdaySelector';
import {
  api,
  buildBangumiImageUrl,
  buildDoubanImageUrl,
  buildTmdbImageUrl,
  getErrorMessage,
  isTauriRuntime,
} from '@/lib/api';
import { extractYear } from '@/lib/format';
import { getRouteSnapshotKey } from '@/lib/router';
import { useApp } from '@/store/appStore';
import type {
  BangumiCalendarDay,
  CustomCategoryItem,
  DiscoverCategory,
  DoubanItem,
  TmdbItem,
} from '@/types';

type DataSourceMode = 'douban' | 'tmdb';

interface DiscoverSnapshot {
  dataSource: DataSourceMode;
  // TMDB state
  sortBy: string;
  genre: string;
  region: string;
  year: string;
  tmdbPage: number;
  tmdbTotalPages: number;
  tmdbItems: TmdbItem[];
  // Douban / Anime state
  primary: string;
  secondary: string;
  multiLevel: MultiLevelSelection;
  weekday: string;
  animeView: 'grid' | 'schedule';
  doubanItems: DoubanItem[];
  doubanHasMore: boolean;
  doubanChannel: string;
  customType: 'movie' | 'tv';
  customQuery: string;
}

interface DiscoverPageProps {
  category: DiscoverCategory;
  initialView?: 'grid' | 'schedule';
}

const CATEGORY_TITLES: Record<DiscoverCategory, string> = {
  movie: '电影',
  tv: '剧集',
  anime: '动漫',
  show: '综艺',
  custom: '自定义分类',
};

const MOVIE_PRIMARY = [
  { label: '全部', value: '全部' },
  { label: '热门电影', value: '热门' },
  { label: '最新电影', value: '最新' },
  { label: '豆瓣高分', value: '豆瓣高分' },
  { label: '冷门佳片', value: '冷门佳片' },
];
const MOVIE_SECONDARY = [
  { label: '全部', value: '全部' },
  { label: '华语', value: '华语' },
  { label: '欧美', value: '欧美' },
  { label: '韩国', value: '韩国' },
  { label: '日本', value: '日本' },
];

const TV_PRIMARY = [
  { label: '全部', value: '全部' },
  { label: '最近热门', value: '最近热门' },
];
const TV_SECONDARY = [
  { label: '全部', value: 'tv' },
  { label: '国产', value: 'tv_domestic' },
  { label: '欧美', value: 'tv_american' },
  { label: '日本', value: 'tv_japanese' },
  { label: '韩国', value: 'tv_korean' },
  { label: '动漫', value: 'tv_animation' },
  { label: '纪录片', value: 'tv_documentary' },
];

const SHOW_PRIMARY = [
  { label: '全部', value: '全部' },
  { label: '最近热门', value: '最近热门' },
];
const SHOW_SECONDARY = [
  { label: '全部', value: 'show' },
  { label: '国内', value: 'show_domestic' },
  { label: '国外', value: 'show_foreign' },
];

const ANIME_PRIMARY = [
  { label: '每日放送', value: '每日放送' },
  { label: '时刻表', value: '__schedule__' },
  { label: '番剧', value: '番剧' },
  { label: '剧场版', value: '剧场版' },
];

const TMDB_SORT_OPTIONS = [
  { label: '综合热门', value: 'popularity.desc' },
  { label: '高分优选', value: 'vote_average.desc' },
  { label: '最新上线', value: 'primary_release_date.desc' },
];
const TMDB_REGION_OPTIONS = [
  { label: '全部地区', value: '' },
  { label: '中国大陆', value: 'CN' },
  { label: '中国香港', value: 'HK' },
  { label: '中国台湾', value: 'TW' },
  { label: '美国', value: 'US' },
  { label: '日本', value: 'JP' },
  { label: '韩国', value: 'KR' },
  { label: '英国', value: 'GB' },
];
const TMDB_MOVIE_GENRES = [
  { label: '全部类型', value: '' },
  { label: '动作', value: '28' },
  { label: '科幻', value: '878' },
  { label: '剧情', value: '18' },
  { label: '喜剧', value: '35' },
  { label: '悬疑', value: '9648' },
  { label: '惊悚', value: '53' },
  { label: '犯罪', value: '80' },
  { label: '奇幻', value: '14' },
  { label: '动画', value: '16' },
  { label: '纪录片', value: '99' },
];
const TMDB_TV_GENRES = [
  { label: '全部类型', value: '' },
  { label: '剧情', value: '18' },
  { label: '科幻奇幻', value: '10765' },
  { label: '动作冒险', value: '10759' },
  { label: '喜剧', value: '35' },
  { label: '悬疑', value: '9648' },
  { label: '犯罪', value: '80' },
  { label: '纪录片', value: '99' },
];
const TMDB_YEARS = [
  { label: '全部年份', value: '' },
  ...Array.from({ length: 14 }, (_, i) => {
    const y = String(new Date().getFullYear() - i);
    return { label: y, value: y };
  }),
];

const DOUBAN_PAGE_SIZE = 25;

function defaultPrimary(category: DiscoverCategory): string {
  if (category === 'movie') return '热门';
  if (category === 'tv' || category === 'show') return '最近热门';
  if (category === 'anime') return '每日放送';
  return '';
}

function defaultSecondary(category: DiscoverCategory): string {
  if (category === 'movie') return '全部';
  if (category === 'tv') return 'tv';
  if (category === 'show') return 'show';
  return '全部';
}

export const DiscoverPage: React.FC<DiscoverPageProps> = ({ category, initialView }) => {
  const {
    settings,
    proxyPort,
    navigate,
    favoriteKeys,
    toggleFavorite,
    navigationAction,
    getPageSnapshot,
    savePageSnapshot,
  } = useApp();

  const snapshotKey = getRouteSnapshotKey({ name: 'discover', category });
  const restored =
    navigationAction === 'pop' ? getPageSnapshot<DiscoverSnapshot>(snapshotKey) : undefined;
  const hasTmdb = Boolean(settings.tmdb.apiKey.trim());

  const [dataSource, setDataSource] = useState<DataSourceMode>(() => {
    if (category === 'custom') return 'douban';
    if (category === 'anime' && initialView === 'schedule') return 'douban';
    if (restored?.dataSource) return restored.dataSource;
    if (settings.home?.discoverDefaultSource === 'tmdb' && hasTmdb) return 'tmdb';
    return 'douban';
  });

  // TMDB filter states
  const [sortBy, setSortBy] = useState(restored?.sortBy ?? 'popularity.desc');
  const [genre, setGenre] = useState(restored?.genre ?? '');
  const [region, setRegion] = useState(restored?.region ?? '');
  const [year, setYear] = useState(restored?.year ?? '');
  const [tmdbPage, setTmdbPage] = useState(restored?.tmdbPage ?? 1);
  const [tmdbTotalPages, setTmdbTotalPages] = useState(restored?.tmdbTotalPages ?? 1);
  const [tmdbItems, setTmdbItems] = useState<TmdbItem[]>(restored?.tmdbItems ?? []);

  // Douban / Bangumi filter states
  const [primary, setPrimary] = useState(restored?.primary ?? defaultPrimary(category));
  const [secondary, setSecondary] = useState(restored?.secondary ?? defaultSecondary(category));
  const [multiLevel, setMultiLevel] = useState<MultiLevelSelection>(
    restored?.multiLevel ?? { ...DEFAULT_MULTI_LEVEL }
  );
  const [weekday, setWeekday] = useState(restored?.weekday ?? getTodayWeekdayKey());
  const [animeView, setAnimeView] = useState<'grid' | 'schedule'>(
    initialView === 'schedule' ? 'schedule' : (restored?.animeView ?? 'grid')
  );
  const [doubanItems, setDoubanItems] = useState<DoubanItem[]>(restored?.doubanItems ?? []);
  const [doubanHasMore, setDoubanHasMore] = useState(restored?.doubanHasMore ?? false);
  const [doubanChannel, setDoubanChannel] = useState(restored?.doubanChannel ?? '');
  const [bgmCalendar, setBgmCalendar] = useState<BangumiCalendarDay[]>([]);

  // Custom categories
  const [customCats, setCustomCats] = useState<CustomCategoryItem[]>(
    settings.customCategories || []
  );
  const [customType, setCustomType] = useState<'movie' | 'tv'>(restored?.customType ?? 'movie');
  const [customQuery, setCustomQuery] = useState<string>(restored?.customQuery ?? '');

  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const sentinelRef = useRef<HTMLDivElement>(null);
  const reqIdRef = useRef(0);
  const skipFirstRestoreRef = useRef(
    Boolean(
      restored &&
        ((restored.dataSource === 'tmdb' && restored.tmdbItems.length > 0) ||
          (restored.dataSource === 'douban' && restored.doubanItems.length > 0))
    )
  );

  // Load merged custom categories (AppSettings + config.json)
  useEffect(() => {
    if (category !== 'custom' || !isTauriRuntime()) return;
    api
      .listCustomCategories()
      .then((list) => {
        setCustomCats(list);
        if (list.length > 0) {
          const curValid = list.some((c) => c.type === customType && c.query === customQuery);
          if (!curValid) {
            const firstMovie = list.find((c) => c.type === 'movie') || list[0];
            setCustomType(firstMovie.type === 'tv' ? 'tv' : 'movie');
            setCustomQuery(firstMovie.query);
          }
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category]);

  // Save snapshot for seamless back/forward navigation
  useEffect(() => {
    savePageSnapshot<DiscoverSnapshot>(snapshotKey, {
      dataSource,
      sortBy,
      genre,
      region,
      year,
      tmdbPage,
      tmdbTotalPages,
      tmdbItems,
      primary,
      secondary,
      multiLevel,
      weekday,
      animeView,
      doubanItems,
      doubanHasMore,
      doubanChannel,
      customType,
      customQuery,
    });
  }, [
    snapshotKey,
    dataSource,
    sortBy,
    genre,
    region,
    year,
    tmdbPage,
    tmdbTotalPages,
    tmdbItems,
    primary,
    secondary,
    multiLevel,
    weekday,
    animeView,
    doubanItems,
    doubanHasMore,
    doubanChannel,
    customType,
    customQuery,
    savePageSnapshot,
  ]);

  const isAnimeSchedule =
    dataSource === 'douban' &&
    category === 'anime' &&
    primary === '每日放送' &&
    animeView === 'schedule';

  const isAnimeDailyGrid =
    dataSource === 'douban' &&
    category === 'anime' &&
    primary === '每日放送' &&
    animeView === 'grid';

  // Fetch TMDB page
  const fetchTmdb = useCallback(async () => {
    if (!isTauriRuntime() || !hasTmdb || category === 'custom') return;
    const rid = ++reqIdRef.current;
    setLoading(true);
    setError('');
    try {
      const actualSort =
        sortBy === 'primary_release_date.desc' && category !== 'movie'
          ? 'first_air_date.desc'
          : sortBy;
      const res = await api.tmdbDiscover({
        category,
        page: tmdbPage,
        sortBy: actualSort,
        genre: genre || undefined,
        year: year || undefined,
        region: region || undefined,
      });
      if (rid !== reqIdRef.current) return;
      setTmdbItems(res.results);
      setTmdbTotalPages(Math.min(res.totalPages || 1, 500));
    } catch (e) {
      if (rid === reqIdRef.current) {
        setError(getErrorMessage(e, '加载 TMDB 分类数据失败'));
      }
    } finally {
      if (rid === reqIdRef.current) setLoading(false);
    }
  }, [category, genre, hasTmdb, region, sortBy, tmdbPage, year]);

  // Fetch Douban / Bangumi page (`start === 0` resets list; `start > 0` appends)
  const fetchDouban = useCallback(
    async (start: number, forceCalendar = false) => {
      if (!isTauriRuntime()) return;
      if (category === 'custom' && !customQuery) {
        setDoubanItems([]);
        setDoubanHasMore(false);
        return;
      }
      const rid = ++reqIdRef.current;
      if (start === 0) {
        setLoading(true);
      } else {
        setLoadingMore(true);
      }
      setError('');
      try {
        if (category === 'anime' && primary === '每日放送' && animeView === 'grid') {
          const cal =
            bgmCalendar.length > 0 && !forceCalendar
              ? bgmCalendar
              : await api.bangumiCalendar(forceCalendar);
          if (rid !== reqIdRef.current) return;
          setBgmCalendar(cal);
          const day = cal.find((d) => d.en === weekday) || cal[0];
          const mapped: DoubanItem[] = (day?.items || [])
            .filter((it) => Boolean(it.poster))
            .map((it) => ({
              id: String(it.id),
              title: it.nameCn || it.name,
              poster: it.poster,
              rate: it.rating ? it.rating.toFixed(1) : '',
              year: it.airDate?.slice(0, 4) || '',
              cardSubtitle: it.nameCn && it.name !== it.nameCn ? it.name : '',
              mediaType: 'tv',
              episodesInfo: day?.cn || '',
            }));
          setDoubanItems(mapped);
          setDoubanHasMore(false);
          setDoubanChannel('bangumi');
          return;
        }

        let res;
        if (category === 'custom') {
          res = await api.doubanList({
            mediaType: customType,
            tag: customQuery,
            limit: DOUBAN_PAGE_SIZE,
            start,
          });
        } else if (category === 'anime') {
          res = await api.doubanRecommends({
            kind: primary === '番剧' ? 'tv' : 'movie',
            category: '动画',
            format: primary === '番剧' ? '电视剧' : '',
            label: multiLevel.label,
            region: multiLevel.region,
            year: multiLevel.year,
            platform: primary === '番剧' ? multiLevel.platform : '',
            sort: multiLevel.sort,
            limit: DOUBAN_PAGE_SIZE,
            start,
          });
        } else if (primary === '全部') {
          res = await api.doubanRecommends({
            kind: category === 'movie' ? 'movie' : 'tv',
            category: multiLevel.type,
            format: category === 'show' ? '综艺' : category === 'tv' ? '电视剧' : '',
            region: multiLevel.region,
            year: multiLevel.year,
            platform: category === 'movie' ? '' : multiLevel.platform,
            sort: multiLevel.sort,
            limit: DOUBAN_PAGE_SIZE,
            start,
          });
        } else {
          res = await api.doubanCategories({
            kind: category === 'movie' ? 'movie' : 'tv',
            category: category === 'movie' ? primary : category === 'show' ? 'show' : 'tv',
            typeName: secondary,
            limit: DOUBAN_PAGE_SIZE,
            start,
          });
        }

        if (rid !== reqIdRef.current) return;
        setDoubanChannel(res.channel || '');
        setDoubanHasMore(res.hasMore && res.list.length > 0);
        if (start === 0) {
          setDoubanItems(res.list);
        } else {
          setDoubanItems((prev) => {
            const seen = new Set(prev.map((x) => x.id));
            const next = [...prev];
            for (const it of res.list) {
              if (!seen.has(it.id)) {
                seen.add(it.id);
                next.push(it);
              }
            }
            return next;
          });
        }
      } catch (e) {
        if (rid === reqIdRef.current) {
          setError(getErrorMessage(e, '加载豆瓣分类数据失败'));
        }
      } finally {
        if (rid === reqIdRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [
      animeView,
      bgmCalendar,
      category,
      customQuery,
      customType,
      multiLevel,
      primary,
      secondary,
      weekday,
    ]
  );

  useEffect(() => {
    if (skipFirstRestoreRef.current) {
      skipFirstRestoreRef.current = false;
      return;
    }
    if (dataSource === 'tmdb') {
      void fetchTmdb();
    } else if (!isAnimeSchedule) {
      void fetchDouban(0);
    }
  }, [dataSource, fetchTmdb, fetchDouban, isAnimeSchedule]);

  // Infinite scroll for Douban grids
  useEffect(() => {
    if (dataSource !== 'douban' || isAnimeSchedule || isAnimeDailyGrid) return;
    if (!doubanHasMore || loading || loadingMore) return;
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void fetchDouban(doubanItems.length);
        }
      },
      { rootMargin: '260px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [
    dataSource,
    doubanHasMore,
    doubanItems.length,
    fetchDouban,
    isAnimeDailyGrid,
    isAnimeSchedule,
    loading,
    loadingMore,
  ]);

  const bgmWeekdayCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const d of bgmCalendar) {
      map[d.en] = d.items.filter((i) => Boolean(i.poster)).length;
    }
    return map;
  }, [bgmCalendar]);

  const showMultiLevel =
    dataSource === 'douban' &&
    ((category === 'movie' && primary === '全部') ||
      (category === 'tv' && primary === '全部') ||
      (category === 'show' && primary === '全部') ||
      (category === 'anime' && (primary === '番剧' || primary === '剧场版')));

  const multiLevelContentType: MultiLevelContentType =
    category === 'anime'
      ? primary === '剧场版'
        ? 'anime-movie'
        : 'anime-tv'
      : category === 'show'
        ? 'show'
        : category === 'tv'
          ? 'tv'
          : 'movie';

  const customTypesAvailable = useMemo(() => {
    const s = new Set(customCats.map((c) => (c.type === 'tv' ? 'tv' : 'movie')));
    return Array.from(s);
  }, [customCats]);

  const activeCustomList = useMemo(
    () => customCats.filter((c) => (c.type === 'tv' ? 'tv' : 'movie') === customType),
    [customCats, customType]
  );

  return (
    <div className="space-y-5">
      {/* Header + Data Source Switch */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-2xl font-extrabold tracking-tight flex items-center gap-2.5">
            <span className="w-1.5 h-6 rounded-full bg-brand-500" />
            <span>{CATEGORY_TITLES[category]}</span>
          </h1>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {category !== 'custom' && (
            <CapsuleSwitch
              size="sm"
              active={dataSource}
              onChange={(v) => {
                setError('');
                setDataSource(v as DataSourceMode);
              }}
              options={[
                { label: '豆瓣', value: 'douban' },
                { label: 'TMDB', value: 'tmdb' },
              ]}
            />
          )}
          {dataSource === 'tmdb' && category !== 'custom' && (
            <CapsuleSwitch
              size="sm"
              options={TMDB_SORT_OPTIONS}
              active={sortBy}
              onChange={(v) => {
                setSortBy(v);
                setTmdbPage(1);
              }}
            />
          )}
          {dataSource === 'douban' && !isAnimeSchedule && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchDouban(0, isAnimeDailyGrid)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          )}
          {category === 'custom' && (
            <button
              type="button"
              onClick={() => navigate({ name: 'settings', tab: 'tmdb' })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-brand-500/15 hover:bg-brand-500/25 text-brand-700 dark:text-brand-300 border border-brand-500/30"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>管理分类</span>
            </button>
          )}
        </div>
      </div>

      {/* ─── DOUBAN / ANIME MODE ─── */}
      {dataSource === 'douban' && (
        <>
          {category === 'custom' ? (
            customCats.length === 0 ? (
              <div className="py-20 text-center space-y-3 rounded-2xl bg-white/65 dark:bg-gray-900/55 border border-dashed border-gray-300 dark:border-gray-700">
                <FolderHeart className="w-11 h-11 mx-auto text-brand-500/70" />
                <p className="text-base font-bold">尚未配置自定义分类</p>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  可在「多源元数据与分类 → 自定义分类」添加豆瓣标签专题（如 top250 / 华语 / 科幻 / 短剧），或通过 config.json 订阅自动导入
                </p>
                <button
                  type="button"
                  onClick={() => navigate({ name: 'settings', tab: 'tmdb' })}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>前往添加分类</span>
                </button>
              </div>
            ) : (
              <div className="rounded-2xl p-4 bg-white/70 dark:bg-gray-900/60 border border-gray-200/70 dark:border-gray-800 space-y-3">
                {customTypesAvailable.length > 1 && (
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className="text-xs text-gray-400 font-medium w-10">频道</span>
                    <CapsuleSwitch
                      size="sm"
                      active={customType}
                      onChange={(v) => {
                        const nextType = v as 'movie' | 'tv';
                        setCustomType(nextType);
                        const first = customCats.find(
                          (c) => (c.type === 'tv' ? 'tv' : 'movie') === nextType
                        );
                        if (first) setCustomQuery(first.query);
                      }}
                      options={[
                        { label: '电影', value: 'movie' },
                        { label: '剧集', value: 'tv' },
                      ]}
                    />
                  </div>
                )}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs text-gray-400 font-medium w-10">专题</span>
                  {activeCustomList.map((cat) => (
                    <button
                      key={`${cat.type}-${cat.query}`}
                      type="button"
                      onClick={() => setCustomQuery(cat.query)}
                      className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                        customQuery === cat.query
                          ? 'bg-brand-500 text-white shadow-sm'
                          : 'bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-brand-500/15'
                      }`}
                    >
                      {cat.name}
                    </button>
                  ))}
                </div>
              </div>
            )
          ) : (
            <div className="rounded-2xl p-4 bg-white/70 dark:bg-gray-900/60 border border-gray-200/70 dark:border-gray-800 space-y-3">
              {/* Primary selector */}
              <div className="flex items-center gap-3 flex-wrap">
                <span className="text-xs text-gray-400 font-medium w-10 flex-shrink-0">分类</span>
                <CapsuleSwitch
                  size="sm"
                  active={
                    category === 'anime' && primary === '每日放送' && animeView === 'schedule'
                      ? '__schedule__'
                      : primary
                  }
                  onChange={(v) => {
                    if (category === 'anime') {
                      if (v === '__schedule__') {
                        setPrimary('每日放送');
                        setAnimeView('schedule');
                      } else if (v === '每日放送') {
                        setPrimary('每日放送');
                        setAnimeView('grid');
                      } else {
                        setPrimary(v);
                        setAnimeView('grid');
                        setMultiLevel({ ...DEFAULT_MULTI_LEVEL });
                      }
                    } else {
                      setPrimary(v);
                    }
                  }}
                  options={
                    category === 'movie'
                      ? MOVIE_PRIMARY
                      : category === 'tv'
                        ? TV_PRIMARY
                        : category === 'show'
                          ? SHOW_PRIMARY
                          : ANIME_PRIMARY
                  }
                />
              </div>

              {/* Secondary selector for hot/latest/etc */}
              {category !== 'anime' && primary !== '全部' && (
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-xs text-gray-400 font-medium w-10 flex-shrink-0">地区</span>
                  <CapsuleSwitch
                    size="sm"
                    active={secondary}
                    onChange={setSecondary}
                    options={
                      category === 'movie'
                        ? MOVIE_SECONDARY
                        : category === 'tv'
                          ? TV_SECONDARY
                          : SHOW_SECONDARY
                    }
                  />
                </div>
              )}

              {/* WeekdaySelector for Anime daily & timeline */}
              {category === 'anime' && primary === '每日放送' && (
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-xs text-gray-400 font-medium w-10 flex-shrink-0">星期</span>
                  <WeekdaySelector
                    value={weekday}
                    onChange={setWeekday}
                    counts={animeView === 'grid' ? bgmWeekdayCounts : undefined}
                  />
                </div>
              )}

              {/* MultiLevelSelector for 全部 / 番剧 / 剧场版 */}
              {showMultiLevel && (
                <div className="flex items-start gap-3 flex-wrap pt-1 border-t border-gray-200/50 dark:border-gray-800/80">
                  <span className="text-xs text-gray-400 font-medium w-10 flex-shrink-0 pt-1.5">
                    筛选
                  </span>
                  <MultiLevelSelector
                    contentType={multiLevelContentType}
                    value={multiLevel}
                    onChange={setMultiLevel}
                  />
                </div>
              )}
            </div>
          )}

          {isAnimeSchedule ? (
            <BangumiScheduleTimeline weekday={weekday} />
          ) : (
            <>
              {error && (
                <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 flex items-center justify-between gap-3 text-xs text-red-500">
                  <span>{error}</span>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => void fetchDouban(0, isAnimeDailyGrid)}
                      className="px-3 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 font-semibold"
                    >
                      重试
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate({ name: 'settings', tab: 'tmdb' })}
                      className="px-3 py-1 rounded-lg bg-gray-200/80 dark:bg-gray-800 text-gray-700 dark:text-gray-200 font-medium"
                    >
                      切换代理
                    </button>
                  </div>
                </div>
              )}

              {loading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
                  {Array.from({ length: 14 }).map((_, i) => (
                    <div key={i}>
                      <div className="aspect-[2/3] rounded-xl animate-pulse bg-gray-200 dark:bg-gray-800" />
                      <div className="mt-2 h-3.5 w-3/4 rounded animate-pulse bg-gray-200 dark:bg-gray-800" />
                    </div>
                  ))}
                </div>
              ) : doubanItems.length === 0 && (category !== 'custom' || customCats.length > 0) ? (
                <div className="py-20 text-center text-sm text-gray-400">暂无匹配影片</div>
              ) : (
                <VirtualScrollableGrid gridClassName="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
                  {doubanItems.map((item) => {
                    const isBgm = isAnimeDailyGrid;
                    const favKey = isBgm ? `bgm:${item.id}` : `douban:${item.id}`;
                    const rateNum = item.rate ? Number(item.rate) : undefined;
                    const posterUrl = isBgm
                      ? buildBangumiImageUrl(item.poster, settings.anime, proxyPort)
                      : buildDoubanImageUrl(item.poster, settings.douban, proxyPort);
                    const mt: 'movie' | 'tv' =
                      item.mediaType === 'tv' ||
                      category === 'tv' ||
                      category === 'show' ||
                      isBgm ||
                      (category === 'anime' && primary === '番剧') ||
                      (category === 'custom' && customType === 'tv')
                        ? 'tv'
                        : 'movie';
                    return (
                      <VideoCard
                        key={`${isBgm ? 'bgm' : 'db'}-${item.id}`}
                        title={item.title}
                        originalTitle={isBgm ? item.cardSubtitle || undefined : undefined}
                        posterUrl={posterUrl}
                        fallbackPosterUrl={item.poster}
                        year={item.year}
                        rating={rateNum && rateNum > 0 ? rateNum : undefined}
                        badge={isBgm ? 'BGM' : undefined}
                        subText={item.episodesInfo || undefined}
                        isFavorited={favoriteKeys.has(favKey)}
                        onToggleFavorite={() =>
                          void toggleFavorite({
                            key: favKey,
                            itemType: isBgm ? 'bangumi' : 'douban',
                            title: item.title,
                            poster: item.poster,
                            year: item.year,
                            voteAverage: rateNum || 0,
                            mediaType: mt,
                            searchTitle: item.title,
                            source: isBgm ? 'bangumi' : 'douban',
                            sourceName: isBgm ? 'Bangumi' : '豆瓣',
                          })
                        }
                        onClick={() =>
                          navigate({
                            name: 'detail',
                            mediaType: mt,
                            doubanId: isBgm ? undefined : item.id,
                            bangumiId: isBgm ? Number(item.id) : undefined,
                            title: item.title,
                            seed: {
                              title: item.title,
                              originalTitle: isBgm ? item.cardSubtitle || undefined : undefined,
                              posterUrl: item.poster,
                              year: item.year,
                              voteAverage: rateNum || 0,
                              doubanId: isBgm ? undefined : item.id,
                              bangumiId: isBgm ? Number(item.id) : undefined,
                            },
                          })
                        }
                      />
                    );
                  })}
                </VirtualScrollableGrid>
              )}

              {/* Infinite scroll sentinel & manual load-more button */}
              {!isAnimeDailyGrid && doubanItems.length > 0 && (
                <div ref={sentinelRef} className="pt-3 flex items-center justify-center">
                  {loadingMore ? (
                    <span className="inline-flex items-center gap-2 text-xs text-gray-500">
                      <Loader2 className="w-4 h-4 animate-spin text-brand-500" />
                      正在加载更多...
                    </span>
                  ) : doubanHasMore ? (
                    <button
                      type="button"
                      onClick={() => void fetchDouban(doubanItems.length)}
                      className="px-5 py-2 rounded-full text-xs font-medium bg-gray-100 hover:bg-brand-500/15 dark:bg-gray-800 dark:hover:bg-brand-500/20 text-gray-700 dark:text-gray-200 transition-colors"
                    >
                      加载更多（已显示 {doubanItems.length} 部）
                    </button>
                  ) : (
                    <span className="text-[11px] text-gray-400">
                      已加载全部 {doubanItems.length} 部
                    </span>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* ─── TMDB MODE ─── */}
      {dataSource === 'tmdb' && category !== 'custom' && (
        <>
          {!hasTmdb ? (
            <div className="py-20 text-center space-y-3 rounded-2xl bg-white/65 dark:bg-gray-900/55 border border-gray-200/70 dark:border-gray-800">
              <p className="text-lg font-bold text-gray-800 dark:text-gray-100">
                需要配置 TMDB API Key
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                可直接切换到「豆瓣 / 放送」免 Key 浏览，或前往设置填写 TMDB API Key
              </p>
              <div className="flex items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setDataSource('douban')}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
                >
                  切换到豆瓣数据源
                </button>
                <button
                  type="button"
                  onClick={() => navigate({ name: 'settings', tab: 'tmdb' })}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium bg-gray-100 dark:bg-gray-800"
                >
                  <Settings className="w-3.5 h-3.5" />
                  配置 TMDB
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="rounded-2xl p-4 bg-white/70 dark:bg-gray-900/60 border border-gray-200/70 dark:border-gray-800 space-y-2.5">
                {(category === 'movie' || category === 'tv') && (
                  <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide">
                    <span className="text-xs text-gray-400 font-medium w-10 flex-shrink-0">类型</span>
                    {(category === 'movie' ? TMDB_MOVIE_GENRES : TMDB_TV_GENRES).map((g) => (
                      <button
                        key={g.value}
                        type="button"
                        onClick={() => {
                          setGenre(g.value);
                          setTmdbPage(1);
                        }}
                        className={`px-2.5 py-1 rounded-full text-xs whitespace-nowrap transition-colors ${
                          genre === g.value
                            ? 'bg-brand-500 text-white font-medium'
                            : 'text-gray-600 dark:text-gray-300 hover:bg-gray-200/70 dark:hover:bg-gray-800'
                        }`}
                      >
                        {g.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide">
                  <span className="text-xs text-gray-400 font-medium w-10 flex-shrink-0">地区</span>
                  {TMDB_REGION_OPTIONS.map((r) => (
                    <button
                      key={r.value}
                      type="button"
                      onClick={() => {
                        setRegion(r.value);
                        setTmdbPage(1);
                      }}
                      className={`px-2.5 py-1 rounded-full text-xs whitespace-nowrap transition-colors ${
                        region === r.value
                          ? 'bg-brand-500 text-white font-medium'
                          : 'text-gray-600 dark:text-gray-300 hover:bg-gray-200/70 dark:hover:bg-gray-800'
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide">
                  <span className="text-xs text-gray-400 font-medium w-10 flex-shrink-0">年份</span>
                  {TMDB_YEARS.map((y) => (
                    <button
                      key={y.value}
                      type="button"
                      onClick={() => {
                        setYear(y.value);
                        setTmdbPage(1);
                      }}
                      className={`px-2.5 py-1 rounded-full text-xs whitespace-nowrap transition-colors ${
                        year === y.value
                          ? 'bg-brand-500 text-white font-medium'
                          : 'text-gray-600 dark:text-gray-300 hover:bg-gray-200/70 dark:hover:bg-gray-800'
                      }`}
                    >
                      {y.label}
                    </button>
                  ))}
                </div>
              </div>

              {error && (
                <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-500">
                  {error}
                </div>
              )}

              {loading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
                  {Array.from({ length: 14 }).map((_, i) => (
                    <div key={i}>
                      <div className="aspect-[2/3] rounded-xl animate-pulse bg-gray-200 dark:bg-gray-800" />
                      <div className="mt-2 h-3.5 w-3/4 rounded animate-pulse bg-gray-200 dark:bg-gray-800" />
                    </div>
                  ))}
                </div>
              ) : tmdbItems.length === 0 ? (
                <div className="py-20 text-center text-sm text-gray-400">暂无匹配影片</div>
              ) : (
                <VirtualScrollableGrid gridClassName="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-7 gap-4">
                  {tmdbItems.map((item) => {
                    const favKey = `tmdb:${item.mediaType}:${item.id}`;
                    const yr = extractYear(item.releaseDate);
                    return (
                      <VideoCard
                        key={`${item.mediaType}-${item.id}`}
                        title={item.title}
                        originalTitle={item.originalTitle || undefined}
                        posterUrl={buildTmdbImageUrl(
                          item.posterPath,
                          'w342',
                          settings.tmdb.imageBaseUrl
                        )}
                        year={yr}
                        rating={item.voteAverage}
                        isFavorited={favoriteKeys.has(favKey)}
                        onToggleFavorite={() =>
                          void toggleFavorite({
                            key: favKey,
                            itemType: 'tmdb',
                            title: item.title,
                            poster: item.posterPath || '',
                            year: yr,
                            voteAverage: item.voteAverage,
                            mediaType: item.mediaType,
                            tmdbId: item.id,
                          })
                        }
                        onClick={() =>
                          navigate({
                            name: 'detail',
                            mediaType: item.mediaType === 'tv' ? 'tv' : 'movie',
                            id: item.id,
                            seed: item,
                          })
                        }
                      />
                    );
                  })}
                </VirtualScrollableGrid>
              )}

              {tmdbTotalPages > 1 && (
                <div className="flex items-center justify-center gap-3 pt-2">
                  <button
                    type="button"
                    disabled={tmdbPage <= 1 || loading}
                    onClick={() => {
                      setTmdbPage((p) => Math.max(1, p - 1));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-40"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    上一页
                  </button>
                  <span className="text-xs text-gray-500 dark:text-gray-400 tabular-nums inline-flex items-center gap-1.5">
                    {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-500" />}
                    第 {tmdbPage} / {tmdbTotalPages} 页
                  </span>
                  <button
                    type="button"
                    disabled={tmdbPage >= tmdbTotalPages || loading}
                    onClick={() => {
                      setTmdbPage((p) => Math.min(tmdbTotalPages, p + 1));
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-40"
                  >
                    下一页
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}

      <BackToTopButton />
    </div>
  );
};
