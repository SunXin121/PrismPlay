export interface QuarkSettings {
  enabled: boolean;
  cookie: string;
  savePath: string;
  playMode: 'direct_first' | 'transcode_first' | string;
  multiThread: boolean;
  concurrency: number;
  chunkSizeKb: number;
  autoCleanup: boolean;
  maxTempFiles: number;
  maxTempSizeGb: number;
}

export interface PansouSettings {
  enabled: boolean;
  apiUrl: string;
  username: string;
  password: string;
  defaultCloudTypes: string[];
  keywordBlacklist: string[];
  prioritizeConfigured: boolean;
}

export interface DanmakuSettings {
  enabled: boolean;
  sourceType: 'builtin' | 'custom' | string;
  apiBase: string;
  apiToken: string;
  autoMatch: boolean;
  opacity: number;
  fontSize: number;
  fontName: string;
  durationSec: number;
  displayArea: number;
  displayPosition: 'top' | 'middle' | 'bottom' | string;
  bold: boolean;
  outline: number;
  maxCount: number;
  timeShiftSec: number;
  blockTop: boolean;
  blockBottom: boolean;
  blockScroll: boolean;
  blockColor: boolean;
  heatmapEnabled: boolean;
  traditionalToSimplified: boolean;
  preloadNext: boolean;
  defaultAutoLoad: boolean;
}

export interface TmdbSettings {
  apiKey: string;
  apiBaseUrl: string;
  imageBaseUrl: string;
  proxyUrl: string;
  language: string;
}

export interface CustomExternalPlayer {
  id: string;
  name: string;
  commandTemplate: string;
  icon: string;
  enabled: boolean;
}

export interface MpvSettings {
  customPath: string;
  vo: string;
  hwdec: string;
  hdrPassthrough: boolean;
  toneMapping: string;
  cacheMb: number;
  extraArgs: string;
  autoNextEpisode: boolean;
  playerBackend: string;
  embedded: boolean;
  shaderPreset: string;
  shaderScale: number;
  seekStepSeconds: number;
  quickForwardSeconds: number;
  longPressSpeed: number;
  bufferPreset: 'low' | 'balanced' | 'large' | 'ultra' | string;
  preloadNextEpisode: boolean;
  disablePlaybackThumbnail: boolean;
  progressThumbIcon: 'default' | 'cat' | 'star' | 'rocket' | 'heart' | 'spark' | 'custom' | string;
  progressThumbCustomUrl: string;
  loadingStyle: 'classic' | 'grid' | 'talisman' | string;
  enableOptimization: boolean;
  optimizationStrategy: 'balanced' | 'quality' | 'speed' | string;
  optimizationMode: 'fast' | 'accurate' | string;
  optimizationTimeoutMs: number;
  customExternalPlayers: CustomExternalPlayer[];
}

export interface NavFeatureFlags {
  discover: boolean;
  pansou: boolean;
  sourceSearch: boolean;
  advancedRecommendation: boolean;
  live: boolean;
  webLive: boolean;
  duanju: boolean;
  downloads: boolean;
}

export interface SiteSettings {
  siteName: string;
  badgeText: string;
  saveLivePlayRecords: boolean;
  maxPlayRecords: number;
  navFeatures: NavFeatureFlags;
}

export interface DoubanSettings {
  primaryProxyType:
    | 'direct'
    | 'cmliussss-cdn-tencent'
    | 'cmliussss-cdn-ali'
    | 'cors-proxy-zwei'
    | 'custom'
    | string;
  primaryProxyUrl: string;
  backupProxyType:
    | 'direct'
    | 'cmliussss-cdn-tencent'
    | 'cmliussss-cdn-ali'
    | 'cors-proxy-zwei'
    | 'custom'
    | string;
  backupProxyUrl: string;
  imageProxyMode: 'local' | 'direct' | 'cdn-tencent' | 'cdn-ali' | 'custom' | string;
  imageCustomBaseUrl: string;
  cookie: string;
  minIntervalMs: number;
  enableComments: boolean;
  recommendationSource: 'mixed' | 'douban' | 'tmdb' | string;
}

export interface AnimeSettings {
  bangumiSource: 'direct' | 'proxy' | 'custom-baseurl' | 'sakura' | string;
  bangumiBackupSource: 'sakura' | 'direct' | 'proxy' | 'custom-baseurl' | 'none' | string;
  bangumiCustomBaseUrl: string;
  bangumiProxyUrl: string;
  bangumiImageMode: 'local' | 'direct' | 'custom' | string;
  bangumiImageCustomBaseUrl: string;
  scheduleSource: 'auto' | 'anilist' | 'bangumi' | 'yuc' | string;
}

export type HomeModuleId = 'movies' | 'duanju' | 'bangumi' | 'tvs' | 'shows' | 'upcoming';

export interface HomeModuleConfig {
  id: HomeModuleId | string;
  label: string;
  enabled: boolean;
}

export type RateBadgeStyle = 'default' | 'flag' | 'medal';

export interface HomeSettings {
  bannerEnabled: boolean;
  bannerDataSource: 'tmdb' | 'douban' | 'tx' | string;
  bannerHeightScale: number;
  modules: HomeModuleConfig[];
  discoverDefaultSource: 'douban' | 'tmdb' | string;
  announcementEnabled: boolean;
  announcementTitle: string;
  announcementContent: string;
  announcementMode: 'once' | 'every' | string;
  announcementVersion: string;
  festiveFireworks: 'auto' | 'on' | 'off' | string;
  customBackgroundUrl: string;
  customBackgroundOpacity: number;
  rateBadgeStyle: RateBadgeStyle | string;
}

export interface CustomCategoryItem {
  name: string;
  type: 'movie' | 'tv' | string;
  query: string;
  from: 'config' | 'custom' | string;
}

export interface AppSettings {
  theme: 'dark' | 'light' | string;
  site: SiteSettings;
  sources: VideoSourceSettings;
  quark: QuarkSettings;
  netdisk: NetdiskSettings;
  pansou: PansouSettings;
  live: LiveSettings;
  download: DownloadSettings;
  danmaku: DanmakuSettings;
  tmdb: TmdbSettings;
  douban: DoubanSettings;
  anime: AnimeSettings;
  home: HomeSettings;
  customCategories: CustomCategoryItem[];
  appearance: ThemeSettings;
  mpv: MpvSettings;
}

// ─── Phase 1: Video Source Ecosystem Types (T1.1 ~ T1.10) ────────────────────

export interface ConfigSubscriptionSettings {
  url: string;
  autoUpdate: boolean;
  lastCheck: string;
  proxy: string;
}

export interface TvBoxBridgeDepotEntry {
  name: string;
  url: string;
}

export interface TvBoxBridgeDepotInfo {
  configUrl: string;
  entries: TvBoxBridgeDepotEntry[];
}

export interface TvBoxBridgeSiteConfig {
  key: string;
  name: string;
  enabled: boolean;
  weight: number;
  api?: string | null;
  unsupported: boolean;
  searchable?: number | null;
  engine?: string | null;
  siteType?: number | null;
}

export interface TvBoxBridgeConfig {
  enabled: boolean;
  baseUrl: string;
  token: string;
  configUrl: string;
  selectedDepotUrl: string;
  depot?: TvBoxBridgeDepotInfo | null;
  sites: TvBoxBridgeSiteConfig[];
  blockedLocalSites: string[];
}

export interface AdFilterConfig {
  enabled: boolean;
  stripDiscontinuity: boolean;
  filterDiscontinuityAds: boolean;
  customKeywords: string[];
  customCode: string;
  version: number;
}

export interface VideoSourceSettings {
  disableYellowFilter: boolean;
  searchDownstreamMaxPage: number;
  videoSourceOrder: string[];
  pinnedSources: string[];
  subscription: ConfigSubscriptionSettings;
  tvboxBridge: TvBoxBridgeConfig;
  adFilter: AdFilterConfig;
}

export interface VideoSourceConfig {
  key: string;
  name: string;
  api: string;
  detail: string;
  from: 'config' | 'custom' | string;
  disabled: boolean;
  proxyMode: boolean;
  weight: number;
  sortOrder: number;
  updatedAt: number;
}

export interface UnifiedSourceListItem {
  key: string;
  name: string;
  api: string;
  detail: string;
  kind: 'cms' | 'tvbox' | 'script' | string;
  from: 'config' | 'custom' | string;
  disabled: boolean;
  proxyMode: boolean;
  weight: number;
  isPinned: boolean;
}

export interface CmsCategoryNode {
  id: string;
  name: string;
  pid: string;
}

export interface CmsEpisode {
  name: string;
  url: string;
}

export interface CmsPlayGroup {
  name: string;
  episodes: CmsEpisode[];
}

export interface CmsVideoItem {
  id: string;
  title: string;
  poster: string;
  year: string;
  desc: string;
  typeName: string;
  vodClass: string;
  vodRemarks: string;
  vodTotal?: number | null;
  doubanId?: number | null;
  rating?: number | null;
  source: string;
  sourceName: string;
  sourceKind: 'cms' | 'tvbox' | 'script' | string;
  proxyMode: boolean;
  episodeCount: number;
  playGroups: CmsPlayGroup[];
  episodes: string[];
  episodesTitles: string[];
}

export interface CmsPagedResult {
  categories: CmsCategoryNode[];
  results: CmsVideoItem[];
  total: number;
  page: number;
  pageCount: number;
}

export interface MultiSourceSearchResponse {
  results: CmsVideoItem[];
  searchedSources: number;
  failedSources: number;
}

export type SourceValidationStatus = 'searchable' | 'accessible' | 'timeout' | 'failed';

export interface SourceValidationResult {
  key: string;
  name: string;
  status: SourceValidationStatus | string;
  latencyMs: number;
  matchCount: number;
  totalCount: number;
  format: string;
  message: string;
}

export interface SourceValidationProgressEvent {
  completed: number;
  total: number;
  result: SourceValidationResult;
}

export interface ConfigFileBundle {
  configFile: string;
  subscription: ConfigSubscriptionSettings;
  cmsCount: number;
  configOriginCount: number;
  customOriginCount: number;
  liveCount: number;
}

export interface ConfigMergeSummary {
  added: number;
  updated: number;
  preservedCustom: number;
  demotedToCustom: number;
  removedConfig: number;
  liveAddedOrUpdated: number;
  customCategoriesCount: number;
  decodedFrom: 'json' | 'base58' | string;
  lastCheck: string;
  configFile: string;
}

export type SourceScriptHook =
  | 'getSources'
  | 'search'
  | 'recommend'
  | 'detail'
  | 'resolvePlayUrl';

export interface SourceScriptRecord {
  id: string;
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  version: string;
  code: string;
  configJson: string;
  createdAt: number;
  updatedAt: number;
  hooks: string[];
}

export interface SourceScriptImportItem {
  key: string;
  name: string;
  description?: string;
  code: string;
  enabled?: boolean;
  config?: Record<string, string>;
}

export interface SourceScriptSummary {
  id: string;
  key: string;
  name: string;
  description: string;
  version: string;
  updatedAt: number;
  hooks: string[];
}

export interface SourceScriptTestResult {
  ok: boolean;
  durationMs: number;
  logs: string[];
  meta?: Record<string, unknown> | null;
  result?: unknown;
  error?: string | null;
  stack?: string | null;
}

export interface ScriptResolvedPlayUrl {
  url: string;
  mediaType: string;
  headers: Record<string, string>;
}

export interface TvBoxBridgeLoadedSite {
  key: string;
  ok: boolean;
  error?: string | null;
  at?: number | null;
}

export interface TvBoxBridgeCompanion {
  running: boolean;
  port: number;
  startedAt: number;
  lastError?: string | null;
}

export interface TvBoxBridgeStatus {
  version: string;
  auth: boolean;
  configLoaded: boolean;
  configUrl?: string | null;
  sites: number;
  loadedSites: TvBoxBridgeLoadedSite[];
  companion?: TvBoxBridgeCompanion | null;
}

export interface TvBoxBridgeSiteInfo {
  key: string;
  name: string;
  type: number;
  api: string;
  usesCompanion?: boolean | null;
  engine?: string | null;
  unsupported?: boolean | null;
  searchable?: number | null;
  loginSiteKey?: string | null;
  loaded?: boolean | null;
  isLocal: boolean;
  blocked: boolean;
  enabled: boolean;
  weight: number;
}

export interface TvBoxBridgeOverview {
  config: TvBoxBridgeConfig;
  activeConfigUrl?: string | null;
  status?: TvBoxBridgeStatus | null;
  statusError?: string | null;
  sites: TvBoxBridgeSiteInfo[];
  syncedLiveCount: number;
}

export interface TvBoxBridgeConfigLoadResult {
  kind: 'config' | 'depot' | string;
  configUrl: string;
  siteCount: number;
  parseCount: number;
  liveCount: number;
  spider: string;
  sites: TvBoxBridgeSiteInfo[];
  entries: TvBoxBridgeDepotEntry[];
  syncedLiveCount: number;
  liveSyncError?: string | null;
  config: TvBoxBridgeConfig;
}

export interface TvBoxBridgePlayResult {
  url: string;
  mediaType: string;
  headers: Record<string, string>;
  needsParse: boolean;
  isLive: boolean;
  relayUrl?: string | null;
}

export interface TvBoxBridgeProbeItem {
  key: string;
  flag: string;
  id: string;
}

export interface TvBoxBridgeProbeResult {
  ok: boolean;
  url?: string | null;
  mediaType?: string | null;
  unsupported: boolean;
  reason?: string | null;
  error?: string | null;
  latencyMs: number;
}

export interface TvBoxBridgeCredentialStatus {
  ok: boolean;
  configured: boolean;
  updatedAt?: string | null;
}

export interface TvBoxCredentialsSnapshot {
  netdisk: Record<string, TvBoxBridgeCredentialStatus>;
  bili?: TvBoxBridgeCredentialStatus | null;
}

export interface AdFilterTestResult {
  filtered: string;
  originalLines: number;
  filteredLines: number;
  removedSegments: number;
  removedDiscontinuities: number;
  usedCustomCode: boolean;
  durationMs: number;
  error?: string | null;
  logs: string[];
}

export interface QuarkShareFile {
  fid: string;
  name: string;
  displayTitle: string;
  size: number;
  shareFidToken?: string | null;
  pdirFid: string;
  folderPath: string;
  season?: number | null;
  episode?: number | null;
  isOva: boolean;
  qualityTags: string[];
}

export interface QuarkSubtitleFile {
  fid: string;
  name: string;
  size: number;
  shareFidToken?: string | null;
  pdirFid: string;
  folderPath: string;
  matchedVideoFid?: string | null;
}

export interface QuarkPlayUrlItem {
  name: string;
  url: string;
  priority: number;
}

export interface QuarkSessionInfo {
  id: string;
  title: string;
  shareUrl: string;
  passcode: string;
  shareId: string;
  files: QuarkShareFile[];
  subtitles: QuarkSubtitleFile[];
}

export interface QuarkTransferResult {
  taskId?: string | null;
  fileCount: number;
  targetPath: string;
  skipped: boolean;
}

export interface QuarkLinkCheckResult {
  url: string;
  valid: boolean;
  title?: string | null;
  reason?: string | null;
}

export interface SavedQuarkFileRecord {
  savedFid: string;
  shareId: string;
  shareFileFid: string;
  folderFid: string;
  folderPath: string;
  fileName: string;
  fileSize: number;
  createdAt: number;
  lastPlayedAt: number;
}

// ─── Unified Media & Play Session Models (T0.3) ──────────────────────────────

export type MediaSourceKind =
  | 'cms'
  | 'script'
  | 'tvbox'
  | 'netdisk:quark'
  | 'netdisk:uc'
  | 'netdisk:baidu'
  | 'netdisk:tianyi'
  | 'netdisk:123'
  | 'netdisk:mobile'
  | 'netdisk:115'
  | 'live'
  | 'weblive'
  | 'local'
  | 'direct'
  | `netdisk:${string}`;

export type MediaProxyMode = 'auto' | 'none' | 'stream' | 'vod_m3u8' | 'live_m3u8' | 'quark';

export interface MediaHttpHeaders {
  userAgent?: string | null;
  referer?: string | null;
  origin?: string | null;
  cookie?: string | null;
  extra?: Record<string, string>;
}

export interface MediaSubtitleItem {
  id: string;
  name: string;
  urlOrPath: string;
  isLocal: boolean;
  lang?: string | null;
  format?: string | null;
  size?: number | null;
  matchedEpisodeId?: string | null;
  shareFid?: string | null;
}

export interface MediaEpisodeItem {
  id: string;
  name: string;
  displayTitle: string;
  url?: string | null;
  size?: number | null;
  season?: number | null;
  episode?: number | null;
  isOva: boolean;
  qualityTags: string[];
  headers?: MediaHttpHeaders | null;
  proxyMode: MediaProxyMode | string;
  needResolve: boolean;
  rawFid?: string | null;
  folderPath?: string | null;
}

export interface MediaPlayLine {
  id: string;
  name: string;
  sourceKey?: string | null;
  episodes: MediaEpisodeItem[];
  headers?: MediaHttpHeaders | null;
  remarks: string;
}

export interface UnifiedPlaySession {
  id: string;
  sourceKind: MediaSourceKind | string;
  sourceKey: string;
  sourceName: string;
  origin: 'vod' | 'live' | string;
  title: string;
  poster: string;
  backdrop: string;
  year: string;
  overview: string;
  tmdbId?: number | null;
  mediaType?: string | null;
  voteAverage: number;
  searchTitle: string;
  vodRemarks: string;
  isAnime: boolean;
  isDuanju: boolean;
  shareUrl?: string | null;
  passcode?: string | null;
  shareId?: string | null;
  activeLineId: string;
  lines: MediaPlayLine[];
  subtitles: MediaSubtitleItem[];
  headers?: MediaHttpHeaders | null;
  proxyMode: MediaProxyMode | string;
}

export interface MpvPlayMediaRequest {
  url: string;
  title: string;
  sessionId: string;
  episodeIndex: number;
  headers?: MediaHttpHeaders | null;
  startSec?: number;
  subtitles?: string[];
  danmakuAssPath?: string | null;
  proxyMode?: 'none' | 'auto' | 'stream' | 'vod_m3u8' | 'live_m3u8' | string;
  sourceKey?: string | null;
  isLive?: boolean;
  allowPrivateProxy?: boolean;
  qualityLabel?: string | null;
}

export interface MpvPlayMediaResponse {
  streamUrl: string;
  originalUrl: string;
  proxied: boolean;
  proxyToken?: string | null;
  activeQuality: string;
  embeddedActive: boolean;
  backendUsed: string;
  fallbackNotice?: string | null;
}

export interface StartPlayResponse {
  streamUrl: string;
  savedFileId: string;
  qualities: QuarkPlayUrlItem[];
  activeQuality: string;
  downloadedSubtitles: string[];
  cleanedTempFiles: number;
  embeddedActive: boolean;
  backendUsed: string;
  fallbackNotice?: string | null;
}

export interface ProxyStats {
  port: number;
  authToken: string;
  speedBytesPerSec: number;
  totalBytesDownloaded: number;
  activeStreams: number;
  activeChunkRequests: number;
  cacheHits: number;
  cacheMisses: number;
  cacheBytes: number;
  urlRefreshes: number;
}

export interface PansouLink {
  url: string;
  password: string;
  note: string;
  datetime: string;
  source: string;
  images: string[];
}

export interface PansouSearchResult {
  total: number;
  mergedByType: Record<string, PansouLink[]>;
}

export interface DanmakuAnime {
  animeId: number;
  bangumiId?: string | null;
  animeTitle: string;
  type: string;
  typeDescription: string;
  imageUrl?: string | null;
  startDate?: string | null;
  episodeCount?: number | null;
  rating?: number | null;
  source: string;
}

export interface DanmakuEpisode {
  episodeId: number;
  episodeTitle: string;
}

export interface DanmakuMatchItem {
  episodeId: number;
  animeId: number;
  animeTitle: string;
  episodeTitle: string;
  type: string;
  typeDescription: string;
  shift: number;
  imageUrl?: string | null;
}

export interface DanmakuHeatmapData {
  buckets: number[];
  rawCounts: number[];
  maxCount: number;
  durationSec: number;
}

export interface DanmakuLoadedInfo {
  episodeId: number;
  animeId?: number | null;
  animeTitle: string;
  episodeTitle: string;
  totalCount: number;
  filteredCount: number;
  renderedCount: number;
  assPath: string;
  fromCache: boolean;
  heatmap?: DanmakuHeatmapData | null;
}

export interface DanmakuRenderItem {
  t: number;
  m: number;
  c: number;
  s: string;
}

export interface DanmakuFilterRule {
  id: number;
  pattern: string;
  isRegex: boolean;
  enabled: boolean;
  note: string;
}

export interface DanmakuMemoryRecord {
  mediaKey: string;
  animeId: number;
  animeTitle: string;
  updatedAt: number;
}

export interface DanmakuCacheStats {
  count: number;
  totalBytes: number;
}

export interface TmdbItem {
  id: number;
  title: string;
  originalTitle?: string | null;
  mediaType: 'movie' | 'tv' | string;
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
  mediaType: 'movie' | 'tv' | string;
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

// ─── Phase 2: Extended TMDB / Douban / Anime / Banner / Stream Search Types ──

export interface TmdbImageItem {
  filePath: string;
  width: number;
  height: number;
  aspectRatio: number;
  voteAverage: number;
  voteCount: number;
  iso6391?: string | null;
  imageType: 'backdrop' | 'poster' | 'still' | string;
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
  mediaType: 'movie' | 'tv' | string;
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
  mediaType: 'movie' | 'tv' | string;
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
  mediaType: 'movie' | 'tv' | string;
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
  mediaType: 'movie' | 'tv' | string;
  tags: string[];
  source: 'tmdb' | 'douban' | 'tx' | string;
  tmdbId?: number | null;
  doubanId?: string | null;
  trailerKey?: string | null;
}

export interface BannerResponse {
  source: 'tmdb' | 'douban' | 'tx' | string;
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
  source: 'anilist' | 'bangumi' | 'yuc' | string;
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
  mediaType: 'movie' | 'tv' | string;
  source: 'douban' | 'tmdb' | string;
  doubanId?: string | null;
  tmdbId?: number | null;
}

export interface SmartRecommendationsResponse {
  mode: 'mixed' | 'douban' | 'tmdb' | string;
  resolvedSources: string[];
  matchedTmdbId?: number | null;
  matchedTmdbType?: string | null;
  fromCache: boolean;
  items: SmartRecommendationItem[];
}

export interface MetadataCorrection {
  key: string;
  mediaType: 'movie' | 'tv' | string;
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
  type: 'history' | 'exact' | 'related' | 'suggestion' | string;
  source: 'history' | 'douban' | 'tmdb' | 'cms' | string;
  year: string;
  mediaType: string;
  poster: string;
  doubanId?: string | null;
  tmdbId?: number | null;
  score: number;
}

// ─── Library & Auxiliary Persistence Models (T0.2) ───────────────────────────

export interface EpisodeProgressEntry {
  positionSec: number;
  durationSec: number;
  updatedAt?: number;
}

export interface PlayRecord {
  id: string;
  title: string;
  shareUrl: string;
  passcode: string;
  poster: string;
  backdrop: string;
  year: string;
  tmdbId?: number | null;
  mediaType?: string | null;
  episodeIndex: number;
  episodeName: string;
  totalEpisodes: number;
  positionSec: number;
  durationSec: number;
  quality: string;
  updatedAt: number;
  // Phase 0 (T0.2) extended columns
  source?: string;
  sourceName?: string;
  origin?: 'vod' | 'live' | string;
  searchTitle?: string;
  newEpisodes?: number;
  isAnime?: boolean;
  isDuanju?: boolean;
  line?: string;
  episodeProgressJson?: string;
}

export interface FavoriteItem {
  key: string;
  itemType: 'tmdb' | 'quark' | string;
  title: string;
  poster: string;
  year: string;
  voteAverage: number;
  mediaType?: string | null;
  tmdbId?: number | null;
  shareUrl?: string | null;
  passcode?: string | null;
  totalEpisodes?: number | null;
  addedAt: number;
  // Phase 0 (T0.2) extended columns
  source?: string;
  sourceName?: string;
  origin?: 'vod' | 'live' | string;
  searchTitle?: string;
  isCompleted?: boolean;
  isInvalid?: boolean;
  vodRemarks?: string;
}

export interface SkipConfig {
  key: string;
  source: string;
  itemId: string;
  enable: boolean;
  introTime: number;
  outroTime: number;
  updatedAt: number;
}

export interface EpisodeFilterRule {
  id: string;
  keyword: string;
  type: 'normal' | 'regex';
  enabled: boolean;
}

export interface EpisodeFilterConfig {
  key: string;
  rules: EpisodeFilterRule[];
  reverseMode: boolean;
  updatedAt: number;
}

export interface EpisodeTitleCorrection {
  key: string;
  titles: Record<string, string>;
  sourceHint: string;
  updatedAt: number;
}

export interface GlobalKvEntry {
  key: string;
  value: string;
  updatedAt: number;
}

export interface DatabaseInfo {
  schemaVersion: number;
  latestSchemaVersion: number;
  path: string;
  sizeBytes: number;
  playRecordsCount: number;
  favoritesCount: number;
  skipConfigsCount: number;
  globalKvCount: number;
}

// ─── Background Scheduler Models (T0.6) ──────────────────────────────────────

export interface ScheduledTaskInfo {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  intervalSecs: number;
  cooldownSecs: number;
  lastRunAt?: number | null;
  nextRunAt?: number | null;
  lastStatus: 'idle' | 'running' | 'success' | 'error' | 'skipped' | string;
  lastMessage: string;
  lastDurationMs?: number | null;
  runCount: number;
  running: boolean;
  cooldownRemainingSecs: number;
  builtin: boolean;
}

export interface ScheduledTaskLogEntry {
  id: string;
  taskId: string;
  taskName: string;
  trigger: 'auto' | 'manual' | string;
  status: 'started' | 'progress' | 'success' | 'error' | 'skipped' | string;
  progress?: number | null;
  message: string;
  timestamp: number;
  durationMs?: number | null;
}

export interface ScheduledTaskTriggerResult {
  taskId: string;
  executed: boolean;
  status: 'success' | 'error' | 'skipped' | string;
  message: string;
  durationMs?: number | null;
  cooldownRemainingSecs: number;
}

// ─── MPV IPC Models ──────────────────────────────────────────────────────────

export interface MpvTrack {
  id: number;
  trackType: 'video' | 'audio' | 'sub' | string;
  title: string;
  lang: string;
  codec: string;
  selected: boolean;
  external: boolean;
  externalFilename?: string | null;
}

export interface MpvVideoParams {
  width?: number | null;
  height?: number | null;
  pixelformat?: string | null;
  hwPixelformat?: string | null;
  colormatrix?: string | null;
  primaries?: string | null;
  gamma?: string | null;
  dolbyVisionProfile?: number | null;
  videoCodec?: string | null;
  hwdecCurrent?: string | null;
  currentVo?: string | null;
  fps?: number | null;
  videoBitrate?: number | null;
}

export interface MpvState {
  running: boolean;
  connected: boolean;
  embeddedActive: boolean;
  paused: boolean;
  eofReached: boolean;
  timePos: number;
  duration: number;
  cacheDuration: number;
  volume: number;
  muted: boolean;
  speed: number;
  sessionId?: string | null;
  episodeIndex?: number | null;
  mediaTitle: string;
  danmakuSid?: number | null;
  danmakuVisible: boolean;
  tracks: MpvTrack[];
  videoParams: MpvVideoParams;
  lastError?: string | null;
  activeShaderPreset?: string;
  activeShaderScale?: number;
  subDelay?: number;
  subScale?: number;
  subPos?: number;
}

export interface ShaderPresetInfo {
  id: string;
  name: string;
  shortName: string;
  description: string;
  category: string;
  recommendedFor: string;
}

export interface ShaderApplyResponse {
  preset: string;
  scale: number;
  shaderCount: number;
  label: string;
  shaderDir: string;
}

export interface SourceProbeCandidate {
  key: string;
  url: string;
  headers?: MediaHttpHeaders | null;
}

export interface SourceProbeResult {
  key: string;
  url: string;
  status: 'ok' | 'timeout' | 'unreachable' | 'unsupported' | string;
  quality: string;
  width?: number | null;
  height?: number | null;
  bandwidthBps?: number | null;
  pingTimeMs: number;
  loadSpeedBps: number;
  score: number;
  fromCache: boolean;
  error?: string | null;
}

export interface PreparedSubtitleInfo {
  originalPath: string;
  preparedPath: string;
  title: string;
  format: string;
  encoding: string;
  converted: boolean;
}

export interface FavoriteUpdateItem {
  key: string;
  title: string;
  sourceName: string;
  oldEpisodes: number;
  newEpisodes: number;
  addedCount: number;
  isInvalid: boolean;
  remoteTitle?: string | null;
  vodRemarks: string;
}

export interface FavoriteUpdateCheckSummary {
  checkedCount: number;
  updatedCount: number;
  invalidCount: number;
  updatedItems: FavoriteUpdateItem[];
  invalidItems: FavoriteUpdateItem[];
  message: string;
}

export interface EmbeddedViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  visible: boolean;
}

export interface VideoCutoutRect extends EmbeddedViewportRect {
  radius: number;
}

export interface MpvDetectInfo {
  found: boolean;
  path?: string | null;
  version?: string | null;
  os: string;
  isWayland: boolean;
  availableBackends: string[];
  embeddedSupported: boolean;
  embeddedReason?: string | null;
  embeddedMode: 'libmpv-opengl' | 'libmpv-d3d11' | 'libmpv-wid' | 'unavailable' | string;
  nativeWindowHandleAvailable: boolean;
}

export interface PlayContextMeta {
  title?: string;
  poster?: string;
  backdrop?: string;
  year?: string;
  overview?: string;
  tmdbId?: number | null;
  mediaType?: string | null;
  voteAverage?: number;
  initialEpisodeIndex?: number;
  initialPositionSec?: number;
  initialLineId?: string;
  sourceKind?: string;
  sourceName?: string;
  sourceKey?: string;
  searchTitle?: string;
  autoStart?: boolean;
}

export type SettingsSectionId =
  | 'general'
  | 'tmdb'
  | 'sources'
  | 'quark'
  | 'pansou'
  | 'live'
  | 'danmaku'
  | 'appearance'
  | 'scheduler'
  | 'system';

// ─── Phase 5: IPTV Live, EPG, Web Live & Short Dramas (T5.1 ~ T5.7) ──────────

export interface LiveSettings {
  enabled: boolean;
  refreshIntervalHours: number;
  defaultUa: string;
  allowHttp: boolean;
  webLiveEnabled: boolean;
  douyinCookie: string;
}

export interface IptvSourceRecord {
  key: string;
  name: string;
  url: string;
  epgUrl: string;
  ua: string;
  proxyMode: 'full' | 'm3u8-only' | 'direct' | string;
  allowHttp: boolean;
  cfEnhance: boolean;
  enabled: boolean;
  from: 'custom' | 'config' | 'tvbox' | string;
  channelCount: number;
  tvboxChannelsJson?: string | null;
  lastRefreshAt?: number | null;
  lastError: string;
  updatedAt: number;
}

export interface IptvChannelItem {
  id: string;
  sourceKey: string;
  tvgId: string;
  name: string;
  logo: string;
  group: string;
  url: string;
}

export interface IptvChannelLine {
  id: string;
  sourceKey: string;
  url: string;
  label: string;
}

export interface IptvAggregatedChannel {
  key: string;
  name: string;
  tvgId: string;
  logo: string;
  group: string;
  lines: IptvChannelLine[];
}

export interface IptvChannelsPayload {
  sourceKey: string;
  epgUrl: string;
  channels: IptvChannelItem[];
  aggregated: IptvAggregatedChannel[];
  groups: string[];
  updatedAt: number;
}

export interface EpgProgramItem {
  start: string;
  end: string;
  startTs: number;
  endTs: number;
  title: string;
  desc: string;
}

export interface EpgChannelSchedule {
  channel: string;
  epgUrl: string;
  programs: EpgProgramItem[];
  nowIndex?: number | null;
}

export interface IptvLineProbeResult {
  url: string;
  ok: boolean;
  statusCode?: number | null;
  latencyMs: number;
  firstByteMs: number;
  speedBps: number;
  contentType: string;
  error?: string | null;
}

export interface IptvRefreshSummary {
  refreshedCount: number;
  failedCount: number;
  totalChannels: number;
  details: string[];
  message: string;
}

export interface WebLiveSourceRecord {
  id: string;
  platform: 'huya' | 'bilibili' | 'douyin' | string;
  roomId: string;
  name: string;
  category: string;
  avatar: string;
  enabled: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface WebLiveQualityItem {
  label: string;
  url: string;
  format: 'm3u8' | 'flv' | string;
}

export interface WebLiveStreamInfo {
  platform: string;
  roomId: string;
  isLive: boolean;
  title: string;
  anchorName: string;
  avatar: string;
  cover: string;
  url: string;
  format: 'm3u8' | 'flv' | string;
  headers?: MediaHttpHeaders | null;
  qualities: WebLiveQualityItem[];
  message: string;
}

export interface DuanjuSourceInfo {
  key: string;
  name: string;
  api: string;
  typeId: string;
  typeName: string;
  subCategories: CmsCategoryNode[];
}

// ─── Phase 6: Native Offline Download Center (T6.1 ~ T6.4) ───────────────────

export interface DownloadSettings {
  downloadDir: string;
  maxConcurrentTasks: number;
  threadsPerTask: number;
  remuxMp4: boolean;
  preferOfflinePlayback: boolean;
}

export interface DownloadTaskRecord {
  id: string;
  taskType: 'm3u8' | 'direct' | 'netdisk' | string;
  sessionId: string;
  sourceKey: string;
  sourceName: string;
  title: string;
  episodeIndex: number;
  episodeName: string;
  poster: string;
  url: string;
  headersJson: string;
  outputPath: string;
  tempDir: string;
  status:
    | 'queued'
    | 'downloading'
    | 'merging'
    | 'paused'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | string;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  downloadedSegments: number;
  totalSegments: number;
  speedBps: number;
  errorMessage: string;
  remuxMp4: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface EnqueueDownloadItem {
  sessionId: string;
  sourceKey?: string;
  sourceName?: string;
  title: string;
  episodeIndex: number;
  episodeName: string;
  poster?: string;
  url: string;
  taskType?: 'm3u8' | 'direct' | 'netdisk';
  headers?: MediaHttpHeaders | null;
  remuxMp4?: boolean;
}

export interface OfflineEpisodeEntry {
  episodeIndex: number;
  episodeName: string;
  outputPath: string;
  sizeBytes: number;
  taskId: string;
}

// ─── Phase 7: Themes, Notifications, Migration & Version/Protocol (T7.1~T7.5) ─

export interface ThemeSettings {
  builtInTheme:
    | 'default'
    | 'dark_blue'
    | 'purple_dream'
    | 'green_forest'
    | 'orange_sunset'
    | 'pink_candy'
    | 'cyan_ocean'
    | string;
  enableBuiltInTheme: boolean;
  customCss: string;
  desktopNotificationsEnabled: boolean;
  autoCheckUpdates: boolean;
  updateRepoUrl: string;
}

export interface NotificationRecord {
  id: string;
  kind: 'favorite_update' | 'system' | 'announcement' | string;
  title: string;
  content: string;
  linkJson: string;
  isRead: boolean;
  createdAt: number;
}

export interface MigrationImportResult {
  detectedFormat: 'prismplay-desktop' | 'moontvplus-web' | string;
  settingsImported: boolean;
  sourcesImported: number;
  scriptsImported: number;
  playRecordsImported: number;
  favoritesImported: number;
  searchHistoryImported: number;
  skipConfigsImported: number;
  episodeFiltersImported: number;
  correctionsImported: number;
  danmakuFiltersImported: number;
  iptvSourcesImported: number;
  webLiveSourcesImported: number;
  localPrefsImported: number;
  warnings: string[];
  message: string;
}

export interface VersionCheckResult {
  currentVersion: string;
  upstreamBaseline: string;
  latestVersion?: string | null;
  status: 'has_update' | 'no_update' | 'fetch_failed' | string;
  hasUpdate: boolean;
  releaseUrl: string;
  changelog: string;
  checkedAt: number;
  message: string;
}

export interface AppMetaInfo {
  version: string;
  upstreamBaseline: string;
  os: string;
  arch: string;
  executable: string;
}

export interface DeepLinkAction {
  rawUrl: string;
  action: 'play' | 'search' | 'open' | string;
  url?: string | null;
  query?: string | null;
  route?: string | null;
  title?: string | null;
}

export type UpcomingFeatureId = never;

// ─── Phase 4: Multi-Netdisk, Pancheck, ACG Magnet & Anime Subscriptions ──────

export interface UcNetdiskSettings {
  enabled: boolean;
  cookie: string;
  token: string;
  savePath: string;
  autoCleanup: boolean;
  maxTempFiles: number;
  maxTempSizeGb: number;
}

export interface BaiduNetdiskSettings {
  enabled: boolean;
  cookie: string;
}

export interface AccountPasswordNetdiskSettings {
  enabled: boolean;
  account: string;
  password: string;
}

export interface CmccNetdiskSettings {
  enabled: boolean;
  authorization: string;
}

export interface Pan115NetdiskSettings {
  enabled: boolean;
  cookie: string;
}

export interface NetdiskSettings {
  uc: UcNetdiskSettings;
  baidu: BaiduNetdiskSettings;
  tianyi: AccountPasswordNetdiskSettings;
  pan123: AccountPasswordNetdiskSettings;
  cmcc: CmccNetdiskSettings;
  pan115: Pan115NetdiskSettings;
}

export interface DetectedNetdiskLink {
  provider: string;
  displayName: string;
  url: string;
  passcode: string;
}

export interface NetdiskQualityItem {
  name: string;
  url: string;
  priority: number;
}

export interface NetdiskPlayUrlResult {
  provider: string;
  url: string;
  activeQuality: string;
  qualities: NetdiskQualityItem[];
  headers?: MediaHttpHeaders | null;
  savedFid?: string | null;
  useStreamProxy: boolean;
}

export interface NetdiskSavedFileRecord {
  provider: string;
  savedFid: string;
  shareId: string;
  origFid: string;
  fileName: string;
  size: number;
  folderFid: string;
  lastAccessedAt: number;
  createdAt: number;
}

export interface PancheckLinkInput {
  url: string;
  password?: string;
  cloudType?: string | null;
}

export interface PancheckLinkResult {
  url: string;
  cloudType: string;
  valid: boolean;
  reason: string;
  rateLimited: boolean;
  fromCache: boolean;
  checkedAt: number;
}

export interface PancheckTaskStatus {
  taskId: string;
  state: 'running' | 'completed' | 'cancelled' | string;
  total: number;
  completed: number;
  validCount: number;
  invalidCount: number;
  results: PancheckLinkResult[];
  createdAt: number;
  updatedAt: number;
}

export type DiscoverCategory = 'movie' | 'tv' | 'anime' | 'show' | 'custom';
export type SearchTabId = 'sources' | 'pansou';

export type AppRoute =
  | { name: 'home' }
  | { name: 'discover'; category: DiscoverCategory; view?: 'grid' | 'schedule' }
  | { name: 'search'; query?: string; tab?: SearchTabId }
  | { name: 'source-search' }
  | { name: 'advanced-recommendation'; source?: string }
  | {
      name: 'detail';
      mediaType: 'movie' | 'tv';
      id?: number;
      doubanId?: string;
      bangumiId?: number;
      title?: string;
      seed?: Partial<TmdbItem> & {
        posterUrl?: string;
        backdropUrl?: string;
        year?: string;
        doubanId?: string;
        bangumiId?: number;
        episodeCount?: number;
      };
    }
  | { name: 'play'; sessionId: string; meta?: PlayContextMeta; session?: UnifiedPlaySession }
  | { name: 'live'; sourceKey?: string; channelKey?: string }
  | { name: 'web-live'; platform?: string; roomId?: string }
  | { name: 'duanju'; sourceKey?: string }
  | {
      name: 'duanju-play';
      sourceKey: string;
      itemId: string;
      title?: string;
      poster?: string;
      initialEpisodeIndex?: number;
      session?: UnifiedPlaySession;
    }
  | { name: 'downloads' }
  | { name: 'warning' }
  | { name: 'library'; tab?: 'favorites' | 'history' }
  | { name: 'settings'; tab?: SettingsSectionId };
