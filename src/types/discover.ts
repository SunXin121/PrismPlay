import type { Extensible } from './settings';
import type { CmsVideoItem } from './sources';

export interface TmdbItem {
  id: number;
  title: string;
  originalTitle?: string | null;
  mediaType: 'movie' | 'tv';
  posterPath?: string | null;
  backdropPath?: string | null;
  releaseDate: string;
  overview: string;
  voteAverage: number;
  voteCount: number;
  genreIds: number[];
  originCountry: string[];
}

export interface TmdbPagedResult {
  page: number;
  totalPages: number;
  totalResults: number;
  results: TmdbItem[];
}

export interface TmdbGenre {
  id: number;
  name: string;
}

export interface TmdbCast {
  id: number;
  name: string;
  character: string;
  profilePath?: string | null;
}

export interface TmdbSeasonSummary {
  id: number;
  name: string;
  seasonNumber: number;
  episodeCount: number;
  airDate?: string | null;
  posterPath?: string | null;
  overview: string;
}

export interface TmdbEpisode {
  id: number;
  name: string;
  episodeNumber: number;
  seasonNumber: number;
  airDate?: string | null;
  overview: string;
  stillPath?: string | null;
  runtime?: number | null;
  voteAverage: number;
}

export interface TmdbDetail {
  id: number;
  mediaType: 'movie' | 'tv';
  title: string;
  originalTitle?: string | null;
  tagline: string;
  overview: string;
  posterPath?: string | null;
  backdropPath?: string | null;
  releaseDate: string;
  voteAverage: number;
  voteCount: number;
  runtime?: number | null;
  status: string;
  genres: TmdbGenre[];
  numberOfSeasons?: number | null;
  numberOfEpisodes?: number | null;
  seasons: TmdbSeasonSummary[];
  cast: TmdbCast[];
  recommendations: TmdbItem[];
  originCountry: string[];
}

export interface TmdbImageItem {
  filePath: string;
  width: number;
  height: number;
  aspectRatio: number;
  voteAverage: number;
  voteCount: number;
  iso6391?: string | null;
  imageType: Extensible<'backdrop' | 'poster' | 'still'>;
}

export interface TmdbImagesResponse {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  backdropCount: number;
  posterCount: number;
  list: TmdbImageItem[];
}

export interface TmdbVideoItem {
  id: string;
  key: string;
  name: string;
  site: string;
  size: number;
  type: string;
  official: boolean;
  publishedAt: string;
  iso6391: string;
  url: string;
}

export interface TmdbCrew {
  id: number;
  name: string;
  job: string;
  department: string;
  profilePath?: string | null;
}

export interface TmdbCreditsResponse {
  id: number;
  cast: TmdbCast[];
  crew: TmdbCrew[];
  directors: TmdbCrew[];
  writers: TmdbCrew[];
}

export interface DoubanItem {
  id: string;
  title: string;
  poster: string;
  rate: string;
  year: string;
  cardSubtitle: string;
  mediaType: 'movie' | 'tv';
  episodesInfo: string;
}

export interface DoubanListResponse {
  total: number;
  start: number;
  limit: number;
  hasMore: boolean;
  channel: string;
  list: DoubanItem[];
}

export interface DoubanPerson {
  id: string;
  name: string;
  avatar: string;
  role: string;
}

export interface DoubanTrailer {
  id: string;
  title: string;
  coverUrl: string;
  videoUrl: string;
  runtime: string;
}

export interface DoubanDetail {
  id: string;
  title: string;
  originalTitle: string;
  year: string;
  mediaType: 'movie' | 'tv';
  poster: string;
  coverUrl: string;
  rating: number;
  ratingCount: number;
  cardSubtitle: string;
  intro: string;
  genres: string[];
  directors: DoubanPerson[];
  actors: DoubanPerson[];
  countries: string[];
  languages: string[];
  pubdate: string[];
  durations: string[];
  aka: string[];
  episodesCount?: number | null;
  episodesInfo: string;
  url: string;
  trailers: DoubanTrailer[];
  channel: string;
}

export interface DoubanSearchItem {
  id: string;
  title: string;
  subTitle: string;
  year: string;
  mediaType: 'movie' | 'tv';
  episode: string;
  img: string;
  url: string;
}

export interface DoubanComment {
  id: string;
  userName: string;
  userAvatar: string;
  userUrl: string;
  rating?: number | null;
  content: string;
  time: string;
  votes: number;
}

export interface DoubanCommentsResponse {
  comments: DoubanComment[];
  total: number;
  start: number;
  limit: number;
  hasMore: boolean;
  channel: string;
}

export interface DoubanRecommendationItem {
  doubanId: string;
  title: string;
  poster: string;
  rating: string;
  year: string;
  mediaType: string;
}

export interface BannerSlide {
  id: string;
  title: string;
  subtitle: string;
  overview: string;
  backdrop: string;
  poster: string;
  year: string;
  rating: number;
  mediaType: 'movie' | 'tv';
  tags: string[];
  source: Extensible<'tmdb' | 'douban' | 'tx'>;
  tmdbId?: number | null;
  doubanId?: string | null;
  trailerKey?: string | null;
}

export interface BannerResponse {
  source: Extensible<'tmdb' | 'douban' | 'tx'>;
  slides: BannerSlide[];
  fallbackNotice?: string | null;
}

export interface BangumiImages {
  large: string;
  common: string;
  medium: string;
  small: string;
  grid: string;
}

export interface BangumiCalendarItem {
  id: number;
  name: string;
  nameCn: string;
  rating?: number | null;
  airDate: string;
  weekday: number;
  poster: string;
  images: BangumiImages;
}

export interface BangumiCalendarDay {
  en: string;
  cn: string;
  items: BangumiCalendarItem[];
}

export interface BangumiSubject {
  id: number;
  name: string;
  nameCn: string;
  date: string;
  summary: string;
  poster: string;
  rating: number;
  ratingTotal: number;
  eps?: number | null;
  tags: string[];
  siteUrl: string;
}

export interface AnimeScheduleItem {
  id: string;
  bangumiId?: number | null;
  name: string;
  nameCn: string;
  alternateTitles: string[];
  weekday: number;
  time?: string | null;
  scheduleLabel?: string | null;
  airingAt?: number | null;
  episode?: number | null;
  rating?: string | null;
  airDate?: string | null;
  poster: string;
}

export interface AnimeScheduleSlot {
  time: string;
  items: AnimeScheduleItem[];
}

export interface AnimeScheduleDay {
  en: string;
  cn: string;
  date?: string | null;
  slots: AnimeScheduleSlot[];
  unknown: AnimeScheduleItem[];
}

export interface AnimeScheduleData {
  source: Extensible<'anilist' | 'bangumi' | 'yuc'>;
  requestedSource: string;
  generatedAt: number;
  season: string;
  year: number;
  days: AnimeScheduleDay[];
  unknown: AnimeScheduleItem[];
  online: AnimeScheduleItem[];
  fromCache: boolean;
  fallbackErrors: string[];
}

export interface SmartRecommendationItem {
  title: string;
  poster: string;
  rating: number;
  year: string;
  mediaType: 'movie' | 'tv';
  source: Extensible<'douban' | 'tmdb'>;
  doubanId?: string | null;
  tmdbId?: number | null;
}

export interface SmartRecommendationsResponse {
  mode: Extensible<'mixed' | 'douban' | 'tmdb'>;
  resolvedSources: string[];
  matchedTmdbId?: number | null;
  matchedTmdbType?: string | null;
  fromCache: boolean;
  items: SmartRecommendationItem[];
}

export interface MetadataCorrection {
  key: string;
  mediaType: 'movie' | 'tv';
  tmdbId?: number | null;
  doubanId: string;
  title: string;
  originalTitle: string;
  poster: string;
  backdrop: string;
  year: string;
  overview: string;
  rating: number;
  seasonNumber?: number | null;
  updatedAt: number;
}

export interface SearchStreamStartResponse {
  searchId: string;
  totalSources: number;
  cached: boolean;
}

export type SearchStreamEvent =
  | {
      kind: 'started';
      searchId: string;
      keyword: string;
      totalSources: number;
      fromCache: boolean;
    }
  | {
      kind: 'source_result';
      searchId: string;
      sourceKey: string;
      sourceName: string;
      sourceKind: string;
      weight: number;
      page: number;
      pageCount: number;
      items: CmsVideoItem[];
      latencyMs: number;
      completedSources: number;
      totalSources: number;
      failedSources: number;
    }
  | {
      kind: 'source_error';
      searchId: string;
      sourceKey: string;
      sourceName: string;
      sourceKind: string;
      error: string;
      latencyMs: number;
      completedSources: number;
      totalSources: number;
      failedSources: number;
    }
  | {
      kind: 'done';
      searchId: string;
      keyword: string;
      totalSources: number;
      completedSources: number;
      failedSources: number;
      totalItems: number;
      cancelled: boolean;
      durationMs: number;
    };

export interface SearchSuggestionItem {
  text: string;
  type: Extensible<'history' | 'exact' | 'related' | 'suggestion'>;
  source: Extensible<'history' | 'douban' | 'tmdb' | 'cms'>;
  year: string;
  mediaType: string;
  poster: string;
  doubanId?: string | null;
  tmdbId?: number | null;
  score: number;
}
