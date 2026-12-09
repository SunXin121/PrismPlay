/** Extensible string literal union helper that preserves IDE autocomplete and narrowing. */
export type Extensible<T extends string> = T | (string & {});

export interface NetdiskCleanupSettings {
  savePath: string;
  autoCleanup: boolean;
  maxTempFiles: number;
  maxTempSizeGb: number;
}

export interface UcNetdiskSettings extends NetdiskCleanupSettings {
  enabled: boolean;
  cookie: string;
  token: string;
}

export interface BaiduNetdiskSettings extends NetdiskCleanupSettings {
  enabled: boolean;
  cookie: string;
}

export interface AccountPasswordNetdiskSettings extends NetdiskCleanupSettings {
  enabled: boolean;
  account: string;
  password: string;
}

export interface CmccNetdiskSettings extends NetdiskCleanupSettings {
  enabled: boolean;
  authorization: string;
}

export interface Pan115NetdiskSettings extends NetdiskCleanupSettings {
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

export type BuiltInThemeId =
  | 'default'
  | 'dark_blue'
  | 'purple_dream'
  | 'green_forest'
  | 'orange_sunset'
  | 'pink_candy'
  | 'cyan_ocean';

export interface QuarkSettings {
  enabled: boolean;
  cookie: string;
  savePath: string;
  playMode: Extensible<'direct_first' | 'transcode_first'>;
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
  sourceType: Extensible<'builtin' | 'custom'>;
  apiBase: string;
  apiToken: string;
  autoMatch: boolean;
  opacity: number;
  fontSize: number;
  fontName: string;
  durationSec: number;
  displayArea: number;
  displayPosition: Extensible<'top' | 'middle' | 'bottom'>;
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
  bufferPreset: Extensible<'low' | 'balanced' | 'large' | 'ultra'>;
  preloadNextEpisode: boolean;
  disablePlaybackThumbnail: boolean;
  progressThumbIcon: Extensible<'default' | 'cat' | 'star' | 'rocket' | 'heart' | 'spark' | 'custom'>;
  progressThumbCustomUrl: string;
  loadingStyle: Extensible<'classic' | 'grid' | 'talisman'>;
  enableOptimization: boolean;
  optimizationStrategy: Extensible<'balanced' | 'quality' | 'speed'>;
  optimizationMode: Extensible<'fast' | 'accurate'>;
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
  primaryProxyType: Extensible<
    'direct' | 'cmliussss-cdn-tencent' | 'cmliussss-cdn-ali' | 'cors-proxy-zwei' | 'custom'
  >;
  primaryProxyUrl: string;
  backupProxyType: Extensible<
    'direct' | 'cmliussss-cdn-tencent' | 'cmliussss-cdn-ali' | 'cors-proxy-zwei' | 'custom'
  >;
  backupProxyUrl: string;
  imageProxyMode: Extensible<'local' | 'direct' | 'cdn-tencent' | 'cdn-ali' | 'custom'>;
  imageCustomBaseUrl: string;
  cookie: string;
  minIntervalMs: number;
  enableComments: boolean;
  recommendationSource: Extensible<'mixed' | 'douban' | 'tmdb'>;
}

export interface AnimeSettings {
  bangumiSource: Extensible<'direct' | 'proxy' | 'custom-baseurl' | 'sakura'>;
  bangumiBackupSource: Extensible<'sakura' | 'direct' | 'proxy' | 'custom-baseurl' | 'none'>;
  bangumiCustomBaseUrl: string;
  bangumiProxyUrl: string;
  bangumiImageMode: Extensible<'local' | 'direct' | 'custom'>;
  bangumiImageCustomBaseUrl: string;
  scheduleSource: Extensible<'auto' | 'anilist' | 'bangumi' | 'yuc'>;
}

export type HomeModuleId = 'movies' | 'duanju' | 'bangumi' | 'tvs' | 'shows' | 'upcoming';

export interface HomeModuleConfig {
  id: Extensible<HomeModuleId>;
  label: string;
  enabled: boolean;
}

export type RateBadgeStyle = 'default' | 'flag' | 'medal';

export interface HomeSettings {
  bannerEnabled: boolean;
  bannerDataSource: Extensible<'tmdb' | 'douban' | 'tx'>;
  bannerHeightScale: number;
  modules: HomeModuleConfig[];
  discoverDefaultSource: Extensible<'douban' | 'tmdb'>;
  announcementEnabled: boolean;
  announcementTitle: string;
  announcementContent: string;
  announcementMode: Extensible<'once' | 'every'>;
  announcementVersion: string;
  festiveFireworks: Extensible<'auto' | 'on' | 'off'>;
  customBackgroundUrl: string;
  customBackgroundOpacity: number;
  rateBadgeStyle: RateBadgeStyle;
}

export interface CustomCategoryItem {
  name: string;
  type: 'movie' | 'tv';
  query: string;
  from: 'config' | 'custom';
}

export interface ConfigSubscriptionSettings {
  url: string;
  autoUpdate: boolean;
  lastCheck: string;
  proxy: string;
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

export interface LiveSettings {
  enabled: boolean;
  refreshIntervalHours: number;
  defaultUa: string;
  allowHttp: boolean;
  webLiveEnabled: boolean;
  douyinCookie: string;
}

export interface DownloadSettings {
  downloadDir: string;
  maxConcurrentTasks: number;
  threadsPerTask: number;
  remuxMp4: boolean;
  preferOfflinePlayback: boolean;
}

export interface ThemeSettings {
  builtInTheme: Extensible<BuiltInThemeId>;
  enableBuiltInTheme: boolean;
  customCss: string;
  desktopNotificationsEnabled: boolean;
  autoCheckUpdates: boolean;
  updateRepoUrl: string;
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

export interface AppSettings {
  theme: 'dark' | 'light';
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
