import { invoke } from '@tauri-apps/api/core';
import type {
  AdFilterConfig,
  AdFilterTestResult,
  AnimeScheduleData,
  AnimeSettings,
  AppMetaInfo,
  AppSettings,
  BangumiCalendarDay,
  BangumiSubject,
  BannerResponse,
  CmsCategoryNode,
  CmsPagedResult,
  CmsVideoItem,
  ConfigFileBundle,
  ConfigMergeSummary,
  CustomCategoryItem,
  DanmakuAnime,
  DanmakuCacheStats,
  DanmakuEpisode,
  DanmakuFilterRule,
  DanmakuHeatmapData,
  DanmakuRenderItem,
  DanmakuLoadedInfo,
  DanmakuMatchItem,
  DanmakuMemoryRecord,
  DanmakuSettings,
  DatabaseInfo,
  DeepLinkAction,
  DetectedNetdiskLink,
  DoubanCommentsResponse,
  DoubanDetail,
  DoubanListResponse,
  DoubanRecommendationItem,
  DoubanSearchItem,
  DoubanSettings,
  DownloadTaskRecord,
  DuanjuSourceInfo,
  EmbeddedViewportRect,
  EnqueueDownloadItem,
  EpgChannelSchedule,
  EpisodeFilterConfig,
  EpisodeTitleCorrection,
  FavoriteItem,
  FavoriteUpdateCheckSummary,
  GlobalKvEntry,
  IptvChannelsPayload,
  IptvLineProbeResult,
  IptvRefreshSummary,
  IptvSourceRecord,
  MediaHttpHeaders,
  MetadataCorrection,
  MigrationImportResult,
  MpvDetectInfo,
  MpvPlayMediaRequest,
  MpvPlayMediaResponse,
  MpvState,
  MultiSourceSearchResponse,
  NetdiskPlayUrlResult,
  NetdiskSavedFileRecord,
  NotificationRecord,
  OfflineEpisodeEntry,
  PancheckLinkInput,
  PancheckLinkResult,
  PancheckTaskStatus,
  PansouSearchResult,
  PlayRecord,
  PreparedSubtitleInfo,
  ProxyStats,
  QuarkLinkCheckResult,
  QuarkPlayUrlItem,
  QuarkSessionInfo,
  QuarkTransferResult,
  SavedQuarkFileRecord,
  ScheduledTaskInfo,
  ScheduledTaskLogEntry,
  ScheduledTaskTriggerResult,
  ScriptResolvedPlayUrl,
  SearchStreamStartResponse,
  SearchSuggestionItem,
  SkipConfig,
  SmartRecommendationsResponse,
  SourceProbeCandidate,
  SourceProbeResult,
  SourceScriptHook,
  SourceScriptImportItem,
  SourceScriptRecord,
  SourceScriptSummary,
  SourceScriptTestResult,
  SourceValidationResult,
  StartPlayResponse,
  TmdbCreditsResponse,
  TmdbDetail,
  TmdbEpisode,
  TmdbImageItem,
  TmdbImagesResponse,
  TmdbPagedResult,
  VersionCheckResult,
  WebLiveSourceRecord,
  WebLiveStreamInfo,
  TmdbSettings,
  TmdbVideoItem,
  TvBoxBridgeConfigLoadResult,
  TvBoxBridgeCredentialStatus,
  TvBoxBridgeLoadedSite,
  TvBoxBridgeOverview,
  TvBoxBridgePlayResult,
  TvBoxBridgeProbeItem,
  TvBoxBridgeProbeResult,
  TvBoxCredentialsSnapshot,
  UnifiedPlaySession,
  UnifiedSourceListItem,
  VideoSourceConfig,
} from '@/types';

export const isTauriRuntime = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export function getErrorMessage(err: unknown, fallback = '操作失败'): string {
  if (typeof err === 'string' && err.trim()) return err;
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === 'object' && 'message' in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === 'string' && m.trim()) return m;
  }
  return fallback;
}

export function buildTmdbImageUrl(
  path: string | null | undefined,
  size: 'w185' | 'w300' | 'w342' | 'w500' | 'w780' | 'w1280' | 'original' = 'w500',
  imageBaseUrl = 'https://image.tmdb.org'
): string {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  const base = (imageBaseUrl || 'https://image.tmdb.org').trim().replace(/\/+$/, '');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${base}/t/p/${size}${cleanPath}`;
}

let activeProxyAuthToken = '';

export function setProxyAuthToken(token: string | null | undefined): void {
  activeProxyAuthToken = token?.trim() || '';
}

export function buildLocalStreamUrl(
  proxyPort: number,
  sessionId: string,
  episodeIndex: number,
  quality?: string
): string {
  if (!proxyPort) return '';
  const params = new URLSearchParams();
  if (quality?.trim()) params.set('quality', quality.trim());
  if (activeProxyAuthToken) params.set('auth', activeProxyAuthToken);
  const qs = params.toString();
  const base = `http://127.0.0.1:${proxyPort}/stream/${sessionId}/${episodeIndex}`;
  return qs ? `${base}?${qs}` : base;
}

export function buildLocalProxyImageUrl(
  targetUrl: string | null | undefined,
  proxyPort: number,
  source?: string
): string {
  if (!targetUrl) return '';
  if (targetUrl.startsWith('http://127.0.0.1:')) return targetUrl;
  if (!proxyPort || (!targetUrl.startsWith('http://') && !targetUrl.startsWith('https://'))) {
    return targetUrl;
  }
  const params = new URLSearchParams({ url: targetUrl });
  if (source) params.set('source', source);
  if (activeProxyAuthToken) params.set('auth', activeProxyAuthToken);
  return `http://127.0.0.1:${proxyPort}/proxy/image?${params.toString()}`;
}

/** Rewrite oversized Douban `/pic/large` (`view/photo/l`) poster URLs to crisp card thumbnails (~40–80 KB). */
export function optimizeDoubanPosterUrl(rawUrl: string, variant: 'thumb' | 'large' = 'thumb'): string {
  if (variant === 'large') return rawUrl;
  return rawUrl.replace(
    /\/view\/photo\/(?:l|l_ratio_poster|raw)\/public\//i,
    '/view/photo/m_ratio_poster/public/'
  );
}

/** Rewrite oversized Bangumi `/pic/cover/l/` poster URLs to `/pic/cover/c/` (400px) for cards. */
export function optimizeBangumiPosterUrl(rawUrl: string, variant: 'thumb' | 'large' = 'thumb'): string {
  if (variant === 'large') return rawUrl;
  return rawUrl.replace(/\/pic\/cover\/l\//i, '/pic/cover/c/');
}

export function buildDoubanImageUrl(
  rawUrl: string | null | undefined,
  douban: Pick<DoubanSettings, 'imageProxyMode' | 'imageCustomBaseUrl'> | undefined,
  proxyPort: number,
  variant: 'thumb' | 'large' = 'thumb'
): string {
  if (!rawUrl) return '';
  const normalized = rawUrl.trim().replace(/^http:\/\//i, 'https://');
  if (!normalized.startsWith('https://')) return normalized;
  const isDoubanHost = /douban(io)?\.com/i.test(normalized);
  if (!isDoubanHost) return normalized;
  const url = optimizeDoubanPosterUrl(normalized, variant);
  const mode = douban?.imageProxyMode || 'local';
  if (mode === 'direct') return url;
  if (mode === 'cdn-tencent') {
    return url.replace(/img\d+\.doubanio\.com/i, 'img.doubanio.cmliussss.net');
  }
  if (mode === 'cdn-ali') {
    return url.replace(/img\d+\.doubanio\.com/i, 'img.doubanio.cmliussss.com');
  }
  if (mode === 'custom' && douban?.imageCustomBaseUrl?.trim()) {
    const base = douban.imageCustomBaseUrl.trim();
    if (base.includes('{url}')) return base.replace('{url}', encodeURIComponent(url));
    if (base.endsWith('=') || base.endsWith('/')) return `${base}${encodeURIComponent(url)}`;
    return url.replace(/^https:\/\/img\d+\.doubanio\.com/i, base.replace(/\/+$/, ''));
  }
  return proxyPort ? buildLocalProxyImageUrl(url, proxyPort, 'douban') : url;
}

export function buildBangumiImageUrl(
  rawUrl: string | null | undefined,
  anime: Pick<AnimeSettings, 'bangumiImageMode' | 'bangumiImageCustomBaseUrl'> | undefined,
  proxyPort: number,
  variant: 'thumb' | 'large' = 'thumb'
): string {
  if (!rawUrl) return '';
  const normalized = rawUrl.trim().replace(/^http:\/\//i, 'https://');
  if (!normalized.startsWith('https://')) return normalized;
  const isBgmOrYuc = /(bgm\.tv|bgm\.lat|bangumi\.tv|yuc\.wiki)/i.test(normalized);
  const url = isBgmOrYuc ? optimizeBangumiPosterUrl(normalized, variant) : normalized;
  const mode = anime?.bangumiImageMode || 'local';
  if (mode === 'direct') return url;
  if (mode === 'custom' && anime?.bangumiImageCustomBaseUrl?.trim()) {
    const base = anime.bangumiImageCustomBaseUrl.trim();
    if (base.includes('{url}')) return base.replace('{url}', encodeURIComponent(url));
    if (base.endsWith('=') || base.endsWith('/')) return `${base}${encodeURIComponent(url)}`;
    return url.replace(/^https:\/\/(lain\.bgm\.tv|r\.bgm\.tv|bgm\.lat)/i, base.replace(/\/+$/, ''));
  }
  if (isBgmOrYuc && proxyPort) {
    return buildLocalProxyImageUrl(url, proxyPort, 'bangumi');
  }
  return url;
}

export function buildSmartPosterUrl(
  raw: string | null | undefined,
  settings: Pick<AppSettings, 'tmdb' | 'douban' | 'anime'>,
  proxyPort: number,
  size: 'w185' | 'w300' | 'w342' | 'w500' | 'w780' | 'w1280' | 'original' = 'w342'
): string {
  if (!raw) return '';
  if (raw.startsWith('http://127.0.0.1:')) return raw;
  const variant: 'thumb' | 'large' =
    size === 'w780' || size === 'w1280' || size === 'original' ? 'large' : 'thumb';
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    if (/douban(io)?\.com/i.test(raw)) {
      return buildDoubanImageUrl(raw, settings.douban, proxyPort, variant);
    }
    if (/(bgm\.tv|bgm\.lat|bangumi\.tv|yuc\.wiki)/i.test(raw)) {
      return buildBangumiImageUrl(raw, settings.anime, proxyPort, variant);
    }
    return raw;
  }
  return buildTmdbImageUrl(raw, size, settings.tmdb.imageBaseUrl);
}

export const api = {
  // Settings & Database info
  getSettings: () => invoke<AppSettings>('get_settings'),
  saveSettings: (settings: AppSettings) => invoke<AppSettings>('save_settings', { settings }),
  setWebviewBackground: (r: number, g: number, b: number) =>
    invoke<void>('set_webview_background', { r, g, b }),
  getDbInfo: () => invoke<DatabaseInfo>('get_db_info'),

  // Quark Netdisk
  quarkValidateCookie: (cookie: string) => invoke<string>('quark_validate_cookie', { cookie }),
  quarkOpenShare: (shareUrl: string, passcode?: string, title?: string) =>
    invoke<QuarkSessionInfo>('quark_open_share', { shareUrl, passcode, title }),
  quarkOpenShareUnified: (shareUrl: string, passcode?: string, title?: string) =>
    invoke<UnifiedPlaySession>('quark_open_share_unified', { shareUrl, passcode, title }),
  quarkGetSession: (sessionId: string) =>
    invoke<QuarkSessionInfo>('quark_get_session', { sessionId }),
  quarkGetSessionUnified: (sessionId: string) =>
    invoke<UnifiedPlaySession>('quark_get_session_unified', { sessionId }),
  quarkTransferShare: (shareUrl: string, passcode?: string, savePath?: string) =>
    invoke<QuarkTransferResult>('quark_transfer_share', { shareUrl, passcode, savePath }),
  quarkCheckLinks: (links: Array<[string, string]>) =>
    invoke<QuarkLinkCheckResult[]>('quark_check_links', { links }),
  quarkListSavedFiles: () => invoke<SavedQuarkFileRecord[]>('quark_list_saved_files'),
  quarkDeleteSavedFiles: (savedFids: string[]) =>
    invoke<number>('quark_delete_saved_files', { savedFids }),
  quarkRunLruCleanup: () => invoke<number>('quark_run_lru_cleanup'),
  quarkGetEpisodeQualities: (sessionId: string, episodeIndex: number) =>
    invoke<QuarkPlayUrlItem[]>('quark_get_episode_qualities', { sessionId, episodeIndex }),
  quarkDownloadSubtitle: (sessionId: string, subtitleFid: string) =>
    invoke<string>('quark_download_subtitle', { sessionId, subtitleFid }),

  // Playback & General Proxy Gateway (T0.3 / T0.4)
  playQuarkEpisode: (params: {
    sessionId: string;
    episodeIndex: number;
    quality?: string;
    startSec?: number;
    danmakuAssPath?: string;
    autoLoadSubtitles?: boolean;
    displayTitle?: string;
  }) => invoke<StartPlayResponse>('play_quark_episode', params),
  mpvPlayMedia: (request: MpvPlayMediaRequest) =>
    invoke<MpvPlayMediaResponse>('mpv_play_media', { request }),
  proxyRegisterProfile: (headers: MediaHttpHeaders, allowPrivate = false) =>
    invoke<string>('proxy_register_profile', { headers, allowPrivate }),
  proxyBuildUrl: (params: {
    kind: 'image' | 'stream' | 'vod_m3u8' | 'live_m3u8';
    url: string;
    source?: string;
    token?: string;
    filename?: string;
  }) => invoke<string>('proxy_build_url', params),
  getProxyStats: () => invoke<ProxyStats>('get_proxy_stats'),
  clearProxyCache: () => invoke<void>('clear_proxy_cache'),

  // Embedded Player IPC & Viewport
  mpvDetect: () => invoke<MpvDetectInfo>('mpv_detect'),
  mpvSetViewport: (rect: EmbeddedViewportRect) => invoke<void>('mpv_set_viewport', { rect }),
  mpvGetState: () => invoke<MpvState>('mpv_get_state'),
  mpvTogglePause: () => invoke<void>('mpv_toggle_pause'),
  mpvSetPause: (paused: boolean) => invoke<void>('mpv_set_pause', { paused }),
  mpvSeek: (positionSec: number, relative = false) =>
    invoke<void>('mpv_seek', { positionSec, relative }),
  mpvSetVolume: (volume: number) => invoke<void>('mpv_set_volume', { volume }),
  mpvToggleMute: () => invoke<void>('mpv_toggle_mute'),
  mpvSetSpeed: (speed: number) => invoke<void>('mpv_set_speed', { speed }),
  mpvSetAudioTrack: (trackId: number) => invoke<void>('mpv_set_audio_track', { trackId }),
  mpvSetSubtitleTrack: (trackId: number | null) =>
    invoke<void>('mpv_set_subtitle_track', { trackId }),
  mpvAddSubtitleFile: (path: string, title?: string) =>
    invoke<void>('mpv_add_subtitle_file', { path, title }),
  mpvSetDanmakuVisible: (visible: boolean) => invoke<void>('mpv_set_danmaku_visible', { visible }),
  mpvShowOsd: (text: string, durationMs?: number) =>
    invoke<void>('mpv_show_osd', { text, durationMs }),
  mpvStop: () => invoke<void>('mpv_stop'),

  // PanSou
  pansouSearch: (keyword: string, cloudTypes?: string[], refresh = false) =>
    invoke<PansouSearchResult>('pansou_search', { keyword, cloudTypes, refresh }),
  pansouHealthCheck: (apiUrl: string) => invoke<string>('pansou_health_check', { apiUrl }),

  // Danmaku
  danmakuSearch: (keyword: string) => invoke<DanmakuAnime[]>('danmaku_search', { keyword }),
  danmakuMatch: (fileName: string) => invoke<DanmakuMatchItem[]>('danmaku_match', { fileName }),
  danmakuGetEpisodes: (animeId: number) =>
    invoke<{ animeTitle: string; episodes: DanmakuEpisode[] }>('danmaku_get_episodes', {
      animeId,
    }),
  danmakuLoadToMpv: (params: {
    episodeId: number;
    animeId?: number | null;
    animeTitle: string;
    episodeTitle: string;
    forceRefresh?: boolean;
    applyToMpv?: boolean;
    visible?: boolean;
    overrideSettings?: DanmakuSettings;
    mediaKey?: string;
  }) => invoke<DanmakuLoadedInfo>('danmaku_load_to_mpv', params),
  danmakuTestConnection: (danmakuSettings: DanmakuSettings) =>
    invoke<string>('danmaku_test_connection', { danmakuSettings }),
  danmakuGetMemory: (mediaKey: string) =>
    invoke<DanmakuMemoryRecord | null>('danmaku_get_memory', { mediaKey }),
  danmakuListFilters: () => invoke<DanmakuFilterRule[]>('danmaku_list_filters'),
  danmakuAddFilter: (pattern: string, isRegex: boolean, note?: string) =>
    invoke<DanmakuFilterRule>('danmaku_add_filter', { pattern, isRegex, note }),
  danmakuToggleFilter: (id: number, enabled: boolean) =>
    invoke<void>('danmaku_toggle_filter', { id, enabled }),
  danmakuDeleteFilter: (id: number) => invoke<void>('danmaku_delete_filter', { id }),
  danmakuCacheStats: () => invoke<DanmakuCacheStats>('danmaku_cache_stats'),
  danmakuClearCache: (expiredOnly = false) =>
    invoke<number>('danmaku_clear_cache', { expiredOnly }),

  // TMDB
  tmdbTestConnection: (tmdbSettings: TmdbSettings) =>
    invoke<string>('tmdb_test_connection', { tmdbSettings }),
  tmdbTrending: (mediaType = 'all', timeWindow = 'week', page = 1) =>
    invoke<TmdbPagedResult>('tmdb_trending', { mediaType, timeWindow, page }),
  tmdbUpcoming: (page = 1) => invoke<TmdbPagedResult>('tmdb_upcoming', { page }),
  tmdbDiscover: (params: {
    category: string;
    page?: number;
    sortBy?: string;
    genre?: string;
    year?: string;
    region?: string;
  }) => invoke<TmdbPagedResult>('tmdb_discover', params),
  tmdbSearch: (query: string, mediaType = 'multi', page = 1) =>
    invoke<TmdbPagedResult>('tmdb_search', { query, mediaType, page }),
  tmdbDetail: (mediaType: string, id: number) =>
    invoke<TmdbDetail>('tmdb_detail', { mediaType, id }),
  tmdbSeasonEpisodes: (tvId: number, seasonNumber: number) =>
    invoke<TmdbEpisode[]>('tmdb_season_episodes', { tvId, seasonNumber }),

  // Library
  listPlayRecords: (limit = 50) => invoke<PlayRecord[]>('list_play_records', { limit }),
  savePlayRecord: (record: PlayRecord) => invoke<void>('save_play_record', { record }),
  deletePlayRecord: (id: string) => invoke<void>('delete_play_record', { id }),
  deletePlayRecords: (ids: string[]) => invoke<number>('delete_play_records', { ids }),
  clearPlayRecords: () => invoke<void>('clear_play_records'),
  listFavorites: () => invoke<FavoriteItem[]>('list_favorites'),
  saveFavorite: (item: FavoriteItem) => invoke<void>('save_favorite', { item }),
  removeFavorite: (key: string) => invoke<void>('remove_favorite', { key }),
  listSearchHistory: () => invoke<string[]>('list_search_history'),
  addSearchHistory: (keyword: string) => invoke<void>('add_search_history', { keyword }),
  removeSearchHistory: (keyword: string) => invoke<void>('remove_search_history', { keyword }),
  clearSearchHistory: () => invoke<void>('clear_search_history'),

  // Auxiliary Persistence (T0.2)
  getSkipConfig: (key: string) => invoke<SkipConfig | null>('get_skip_config', { key }),
  listSkipConfigs: () => invoke<SkipConfig[]>('list_skip_configs'),
  saveSkipConfig: (config: SkipConfig) => invoke<SkipConfig>('save_skip_config', { config }),
  deleteSkipConfig: (key: string) => invoke<void>('delete_skip_config', { key }),
  getEpisodeFilterConfig: (key: string) =>
    invoke<EpisodeFilterConfig | null>('get_episode_filter_config', { key }),
  saveEpisodeFilterConfig: (config: EpisodeFilterConfig) =>
    invoke<EpisodeFilterConfig>('save_episode_filter_config', { config }),
  deleteEpisodeFilterConfig: (key: string) =>
    invoke<void>('delete_episode_filter_config', { key }),
  getEpisodeTitleCorrection: (key: string) =>
    invoke<EpisodeTitleCorrection | null>('get_episode_title_correction', { key }),
  saveEpisodeTitleCorrection: (correction: EpisodeTitleCorrection) =>
    invoke<EpisodeTitleCorrection>('save_episode_title_correction', { correction }),
  deleteEpisodeTitleCorrection: (key: string) =>
    invoke<void>('delete_episode_title_correction', { key }),
  getGlobalKv: (key: string) => invoke<string | null>('get_global_kv', { key }),
  setGlobalKv: (key: string, value: string) => invoke<void>('set_global_kv', { key, value }),
  deleteGlobalKv: (key: string) => invoke<void>('delete_global_kv', { key }),
  listGlobalKvPrefix: (prefix: string) =>
    invoke<GlobalKvEntry[]>('list_global_kv_prefix', { prefix }),

  // Background Task Scheduler (T0.6)
  schedulerListTasks: () => invoke<ScheduledTaskInfo[]>('scheduler_list_tasks'),
  schedulerUpdateTask: (params: { taskId: string; enabled?: boolean; intervalSecs?: number }) =>
    invoke<ScheduledTaskInfo>('scheduler_update_task', params),
  schedulerTriggerTask: (taskId: string, force = false) =>
    invoke<ScheduledTaskTriggerResult>('scheduler_trigger_task', { taskId, force }),
  schedulerListLogs: (taskId?: string, limit = 50) =>
    invoke<ScheduledTaskLogEntry[]>('scheduler_list_logs', { taskId, limit }),
  schedulerClearLogs: () => invoke<void>('scheduler_clear_logs'),

  // Phase 1: Video Source Management (T1.1 ~ T1.2)
  sourcesListAdmin: () => invoke<UnifiedSourceListItem[]>('sources_list_admin'),
  sourcesSaveCms: (source: VideoSourceConfig) =>
    invoke<VideoSourceConfig>('sources_save_cms', { source }),
  sourcesDeleteCms: (key: string) => invoke<boolean>('sources_delete_cms', { key }),
  sourcesToggleEnabled: (key: string, disabled: boolean) =>
    invoke<void>('sources_toggle_enabled', { key, disabled }),
  sourcesUpdateWeight: (key: string, weight: number) =>
    invoke<void>('sources_update_weight', { key, weight }),
  sourcesSetProxyMode: (key: string, proxyMode: boolean) =>
    invoke<void>('sources_set_proxy_mode', { key, proxyMode }),
  sourcesReorder: (orderedKeys: string[]) =>
    invoke<void>('sources_reorder', { orderedKeys }),
  sourcesTogglePin: (key: string) => invoke<string[]>('sources_toggle_pin', { key }),
  sourcesSetDisabledBatch: (keys: string[], disabled: boolean) =>
    invoke<number>('sources_set_disabled_batch', { keys, disabled }),
  sourcesValidateBatch: (params: { keyword: string; keys?: string[]; timeoutMs?: number }) =>
    invoke<SourceValidationResult[]>('sources_validate_batch', params),

  // Phase 1: Config File & Subscription (T1.3)
  configFileGet: () => invoke<ConfigFileBundle>('config_file_get'),
  configFileSave: (params: {
    configFile: string;
    subscriptionUrl?: string;
    autoUpdate?: boolean;
    proxy?: string;
    pruneRemoved?: boolean;
  }) => invoke<ConfigMergeSummary>('config_file_save', params),
  configSubscriptionPull: (params?: {
    url?: string;
    proxy?: string;
    autoUpdate?: boolean;
    pruneRemoved?: boolean;
  }) => invoke<ConfigMergeSummary>('config_subscription_pull', params || {}),

  // Phase 1: Source Browse, Search & Unified Detail (T1.4)
  sourceBrowseListSources: (
    sourceType: 'normal' | 'tvbox' | 'script' | 'all' = 'normal'
  ) => invoke<UnifiedSourceListItem[]>('source_browse_list_sources', { sourceType }),
  sourceBrowseCategories: (sourceKey: string) =>
    invoke<CmsCategoryNode[]>('source_browse_categories', { sourceKey }),
  sourceBrowseVideos: (sourceKey: string, categoryId: string, page = 1) =>
    invoke<CmsPagedResult>('source_browse_videos', {
      sourceKey,
      categoryId,
      page,
    }),
  sourceBrowseSearch: (sourceKey: string, keyword: string, page = 1) =>
    invoke<CmsPagedResult>('source_browse_search', { sourceKey, keyword, page }),
  sourceGetDetailSession: (sourceKey: string, itemId: string) =>
    invoke<UnifiedPlaySession>('source_get_detail_session', { sourceKey, itemId }),
  sourcesSearchMulti: (keyword: string) =>
    invoke<MultiSourceSearchResponse>('sources_search_multi', { keyword }),

  // Phase 1: Source Script Engine & Advanced Recommendation (T1.5 ~ T1.7)
  scriptsList: () => invoke<SourceScriptRecord[]>('scripts_list'),
  scriptsGetTemplate: () => invoke<string>('scripts_get_template'),
  scriptsSave: (script: SourceScriptRecord) =>
    invoke<SourceScriptRecord>('scripts_save', { script }),
  scriptsDelete: (id: string) => invoke<boolean>('scripts_delete', { id }),
  scriptsToggle: (id: string) => invoke<SourceScriptRecord>('scripts_toggle', { id }),
  scriptsImport: (items: SourceScriptImportItem[]) =>
    invoke<SourceScriptRecord[]>('scripts_import', { items }),
  scriptsExport: (ids?: string[]) => invoke<string>('scripts_export', { ids }),
  scriptsTest: (params: {
    code: string;
    hook: SourceScriptHook;
    payload?: Record<string, unknown>;
    key?: string;
    name?: string;
    configJson?: string;
    timeoutMs?: number;
  }) => invoke<SourceScriptTestResult>('scripts_test', params),
  scriptsListRecommendSources: () =>
    invoke<SourceScriptSummary[]>('scripts_list_recommend_sources'),
  scriptsGetRecommend: (scriptKey: string, page = 1) =>
    invoke<CmsPagedResult>('scripts_get_recommend', { scriptKey, page }),
  scriptsResolvePlayUrl: (params: {
    scriptKey: string;
    sourceId: string;
    episodeIndex: number;
    playUrl: string;
  }) => invoke<ScriptResolvedPlayUrl>('scripts_resolve_play_url', params),

  // Phase 1: TVBox Bridge & Multi-Repo Depot (T1.8)
  tvboxGetOverview: (probeRemote = true) =>
    invoke<TvBoxBridgeOverview>('tvbox_get_overview', { probeRemote }),
  tvboxSaveConfig: (params: {
    enabled: boolean;
    baseUrl: string;
    token: string;
    configUrl?: string;
    selectedDepotUrl?: string;
  }) => invoke<TvBoxBridgeOverview>('tvbox_save_config', params),
  tvboxLoadConfig: (url: string) =>
    invoke<TvBoxBridgeConfigLoadResult>('tvbox_load_config', { url }),
  tvboxPickDepot: (url: string) =>
    invoke<TvBoxBridgeConfigLoadResult>('tvbox_pick_depot', { url }),
  tvboxLoadSite: (siteKey: string) =>
    invoke<TvBoxBridgeLoadedSite>('tvbox_load_site', { siteKey }),
  tvboxSyncLives: () => invoke<number>('tvbox_sync_lives'),
  tvboxResolvePlay: (params: {
    siteKey: string;
    flag: string;
    episodeId: string;
  }) => invoke<TvBoxBridgePlayResult>('tvbox_resolve_play', params),
  tvboxProbeLines: (items: TvBoxBridgeProbeItem[]) =>
    invoke<TvBoxBridgeProbeResult[]>('tvbox_probe_lines', { items }),
  tvboxGetCredentials: (siteKey?: string) =>
    invoke<TvBoxCredentialsSnapshot>('tvbox_get_credentials', { siteKey }),
  tvboxSetNetdiskCredential: (params: {
    siteKey: string;
    provider: 'quark' | 'uc' | 'ali';
    cookie?: string;
    token?: string;
  }) => invoke<Record<string, unknown>>('tvbox_set_netdisk_credential', params),
  tvboxSetBiliCredential: (cookie: string) =>
    invoke<TvBoxBridgeCredentialStatus>('tvbox_set_bili_credential', { cookie }),

  // Phase 1: M3U8 Ad Filter (T1.10)
  adFilterGetConfig: () => invoke<AdFilterConfig>('ad_filter_get_config'),
  adFilterGetTemplate: () => invoke<string>('ad_filter_get_template'),
  adFilterSaveConfig: (config: AdFilterConfig) =>
    invoke<AdFilterConfig>('ad_filter_save_config', { config }),
  adFilterTest: (params: {
    sourceKey: string;
    m3u8Content: string;
    overrideConfig?: AdFilterConfig;
  }) => invoke<AdFilterTestResult>('ad_filter_test', params),

  // Phase 2: Douban Data Source (T2.1)
  doubanTestConnection: (doubanSettings: DoubanSettings) =>
    invoke<string>('douban_test_connection', { doubanSettings }),
  doubanCategories: (params: {
    kind: 'movie' | 'tv';
    category: string;
    typeName: string;
    limit?: number;
    start?: number;
  }) => invoke<DoubanListResponse>('douban_categories', params),
  doubanRecommends: (params: {
    kind: 'movie' | 'tv';
    category?: string;
    format?: string;
    label?: string;
    region?: string;
    year?: string;
    platform?: string;
    sort?: string;
    limit?: number;
    start?: number;
  }) => invoke<DoubanListResponse>('douban_recommends', params),
  doubanList: (params: {
    mediaType: 'movie' | 'tv';
    tag: string;
    limit?: number;
    start?: number;
  }) => invoke<DoubanListResponse>('douban_list', params),
  doubanDetail: (id: string) => invoke<DoubanDetail>('douban_detail', { id }),
  doubanSearch: (query: string) => invoke<DoubanSearchItem[]>('douban_search', { query }),
  doubanRecommendations: (id: string, mediaType?: string) =>
    invoke<DoubanRecommendationItem[]>('douban_recommendations', { id, mediaType }),
  doubanComments: (params: {
    id: string;
    mediaType?: string;
    start?: number;
    limit?: number;
    sort?: 'hot' | 'time';
  }) => invoke<DoubanCommentsResponse>('douban_comments', params),
  doubanClearCache: () => invoke<void>('douban_clear_cache'),

  // Phase 2: Anime / Bangumi / AniList / YuC Schedule (T2.2)
  animeTestConnection: (animeSettings: AnimeSettings) =>
    invoke<string>('anime_test_connection', { animeSettings }),
  bangumiCalendar: (forceRefresh = false) =>
    invoke<BangumiCalendarDay[]>('bangumi_calendar', { forceRefresh }),
  bangumiSubject: (id: number) => invoke<BangumiSubject>('bangumi_subject', { id }),
  animeSchedule: (source?: string, forceRefresh = false) =>
    invoke<AnimeScheduleData>('anime_schedule', { source, forceRefresh }),

  // Phase 2: Extended TMDB & Smart Recommendations (T2.3)
  tmdbImages: (mediaType: string, id: number, page?: number, pageSize?: number) =>
    invoke<TmdbImagesResponse>('tmdb_images', { mediaType, id, page, pageSize }),
  tmdbEpisodeImages: (tvId: number, seasonNumber: number, episodeNumber: number) =>
    invoke<TmdbImageItem[]>('tmdb_episode_images', { tvId, seasonNumber, episodeNumber }),
  tmdbVideos: (mediaType: string, id: number) =>
    invoke<TmdbVideoItem[]>('tmdb_videos', { mediaType, id }),
  tmdbCredits: (mediaType: string, id: number) =>
    invoke<TmdbCreditsResponse>('tmdb_credits', { mediaType, id }),
  tmdbResolveByTitle: (title: string, mediaType?: string, year?: string) =>
    invoke<[string, number] | null>('tmdb_resolve_by_title', { title, mediaType, year }),
  smartRecommendations: (params: {
    title: string;
    doubanId?: string;
    tmdbId?: number | null;
    mediaType?: string;
    year?: string;
    mode?: 'mixed' | 'douban' | 'tmdb';
  }) => invoke<SmartRecommendationsResponse>('smart_recommendations', params),

  // Phase 2: Home Banner, Duanju & Custom Categories (T2.4 / T2.5)
  homeBanner: (source?: string) => invoke<BannerResponse>('home_banner', { source }),
  homeHotDuanju: () => invoke<CmsVideoItem[]>('home_hot_duanju'),
  listCustomCategories: () => invoke<CustomCategoryItem[]>('list_custom_categories'),
  saveCustomCategories: (categories: CustomCategoryItem[]) =>
    invoke<CustomCategoryItem[]>('save_custom_categories', { categories }),

  // Phase 2: Streaming Multi-Source Search & Suggestions (T2.6)
  searchStreamStart: (params: {
    keyword: string;
    searchId?: string;
    maxPages?: number;
    sourceKeys?: string[];
    forceRefresh?: boolean;
  }) => invoke<SearchStreamStartResponse>('search_stream_start', params),
  searchStreamCancel: (searchId?: string) =>
    invoke<number>('search_stream_cancel', { searchId }),
  searchStreamClearCache: () => invoke<void>('search_stream_clear_cache'),
  searchSuggestions: (query: string) =>
    invoke<SearchSuggestionItem[]>('search_suggestions', { query }),

  // Phase 2: Metadata Corrections Persistence (T2.7)
  getMetadataCorrection: (key: string) =>
    invoke<MetadataCorrection | null>('get_metadata_correction', { key }),
  saveMetadataCorrection: (correction: MetadataCorrection) =>
    invoke<MetadataCorrection>('save_metadata_correction', { correction }),
  deleteMetadataCorrection: (key: string) =>
    invoke<void>('delete_metadata_correction', { key }),
  listMetadataCorrections: () => invoke<MetadataCorrection[]>('list_metadata_corrections'),

  // Phase 3: Speed Probe, Subtitles, Danmaku Heatmap & Update Check
  playerProbeSources: (params: {
    candidates: SourceProbeCandidate[];
    strategy?: string;
    mode?: string;
    timeoutMs?: number;
    force?: boolean;
  }) => invoke<SourceProbeResult[]>('player_probe_sources', params),
  playerClearSpeedCache: () => invoke<void>('player_clear_speed_cache'),
  playerPrefetchStream: (url: string, headers?: MediaHttpHeaders | null) =>
    invoke<number>('player_prefetch_stream', { url, headers: headers ?? null }),
  playerExtractThumbnail: (streamUrl: string, timeSec: number, width?: number) =>
    invoke<string | null>('player_extract_thumbnail', { streamUrl, timeSec, width }),
  subtitlePrepareAndLoad: (path: string, loadToMpv = true) =>
    invoke<PreparedSubtitleInfo>('subtitle_prepare_and_load', { path, loadToMpv }),
  subtitleConvertFile: (inputPath: string, targetFormat: string, outputPath?: string) =>
    invoke<string>('subtitle_convert_file', { inputPath, targetFormat, outputPath }),
  mpvSetSubDelay: (delaySec: number) => invoke<void>('mpv_set_sub_delay', { delaySec }),
  mpvSetSubScale: (scale: number) => invoke<void>('mpv_set_sub_scale', { scale }),
  mpvSetSubPos: (pos: number) => invoke<void>('mpv_set_sub_pos', { pos }),
  danmakuGetComments: (
    episodeId: number,
    traditionalToSimplified?: boolean,
    maxCount?: number
  ) =>
    invoke<DanmakuRenderItem[]>('danmaku_get_comments', {
      episodeId,
      traditionalToSimplified,
      maxCount,
    }),
  danmakuGetHeatmap: (episodeId: number, durationSec?: number, bucketCount = 120) =>
    invoke<DanmakuHeatmapData | null>('danmaku_get_heatmap', {
      episodeId,
      durationSec,
      bucketCount,
    }),
  danmakuPreloadEpisode: (episodeId: number) =>
    invoke<number>('danmaku_preload_episode', { episodeId }),
  danmakuImportXml: (params: {
    filePath?: string;
    rawXml?: string;
    title?: string;
    applyToMpv?: boolean;
    visible?: boolean;
    overrideSettings?: DanmakuSettings;
  }) => invoke<DanmakuLoadedInfo>('danmaku_import_xml', params),
  danmakuExportFilters: () => invoke<string>('danmaku_export_filters'),
  danmakuImportFilters: (payload: string, replace = false) =>
    invoke<number>('danmaku_import_filters', { payload, replace }),
  checkFavoritesUpdates: (maxItems = 60) =>
    invoke<FavoriteUpdateCheckSummary>('check_favorites_updates', { maxItems }),
  setFavoriteCompleted: (key: string, completed: boolean) =>
    invoke<void>('set_favorite_completed', { key, completed }),
  removeFavoritesBatch: (keys: string[]) =>
    invoke<number>('remove_favorites_batch', { keys }),
  cleanupOldPlayRecords: (maxRecords?: number) =>
    invoke<number>('cleanup_old_play_records', { maxRecords }),

  // Phase 4: Multi-Netdisk (T4.1 ~ T4.8)
  netdiskDetectLink: (rawText: string, passcode?: string) =>
    invoke<DetectedNetdiskLink | null>('netdisk_detect_link', { rawText, passcode }),
  netdiskConfiguredProviders: () => invoke<string[]>('netdisk_configured_providers'),
  netdiskValidateProvider: (provider: string, overrideSettings?: AppSettings) =>
    invoke<string>('netdisk_validate_provider', { provider, overrideSettings }),
  netdiskOpenShare: (params: {
    shareUrl: string;
    passcode?: string;
    providerHint?: string;
    title?: string;
  }) => invoke<UnifiedPlaySession>('netdisk_open_share', params),
  netdiskGetSession: (sessionId: string) =>
    invoke<UnifiedPlaySession>('netdisk_get_session', { sessionId }),
  netdiskResolveEpisodeUrl: (sessionId: string, episodeIndex: number, quality?: string) =>
    invoke<NetdiskPlayUrlResult>('netdisk_resolve_episode_url', {
      sessionId,
      episodeIndex,
      quality,
    }),
  netdiskPlayEpisode: (params: {
    sessionId: string;
    episodeIndex: number;
    quality?: string;
    startSec?: number;
    danmakuAssPath?: string | null;
    displayTitle?: string;
  }) => invoke<MpvPlayMediaResponse>('netdisk_play_episode', params),
  netdiskListSavedFiles: (provider?: string) =>
    invoke<NetdiskSavedFileRecord[]>('netdisk_list_saved_files', { provider }),
  netdiskDeleteSavedFiles: (provider: string, savedFids: string[]) =>
    invoke<number>('netdisk_delete_saved_files', { provider, savedFids }),
  netdiskRunLruCleanup: (provider: string) =>
    invoke<number>('netdisk_run_lru_cleanup', { provider }),

  // Phase 4: Pancheck 10-Provider Liveness Checker (T4.9)
  pancheckStart: (links: PancheckLinkInput[], force = false) =>
    invoke<PancheckTaskStatus>('pancheck_start', { links, force }),
  pancheckStatus: (taskId: string) =>
    invoke<PancheckTaskStatus | null>('pancheck_status', { taskId }),
  pancheckCancel: (taskId: string) => invoke<boolean>('pancheck_cancel', { taskId }),
  pancheckCheckOne: (url: string, password?: string, cloudType?: string, force = false) =>
    invoke<PancheckLinkResult>('pancheck_check_one', { url, password, cloudType, force }),
  pancheckClearCache: () => invoke<void>('pancheck_clear_cache'),

  // Phase 5: IPTV Live, EPG, Web Live & Short Dramas (T5.1 ~ T5.7)
  iptvListSources: () => invoke<IptvSourceRecord[]>('iptv_list_sources'),
  iptvSaveSource: (source: IptvSourceRecord) =>
    invoke<IptvSourceRecord>('iptv_save_source', { source }),
  iptvDeleteSource: (key: string) => invoke<void>('iptv_delete_source', { key }),
  iptvImportStubs: () => invoke<number>('iptv_import_stubs'),
  iptvGetChannels: (sourceKey: string, forceRefresh = false) =>
    invoke<IptvChannelsPayload>('iptv_get_channels', { sourceKey, forceRefresh }),
  iptvRefreshSource: (sourceKey: string) =>
    invoke<IptvChannelsPayload>('iptv_refresh_source', { sourceKey }),
  iptvRefreshAll: () => invoke<IptvRefreshSummary>('iptv_refresh_all'),
  iptvGetEpg: (params: {
    epgUrl: string;
    tvgId: string;
    channelName: string;
    dateYmd?: string;
    force?: boolean;
  }) => invoke<EpgChannelSchedule>('iptv_get_epg', params),
  iptvProbeLines: (urls: string[], ua?: string) =>
    invoke<IptvLineProbeResult[]>('iptv_probe_lines', { urls, ua }),
  iptvPlayChannel: (params: {
    url: string;
    channelName: string;
    sourceKey: string;
    sessionId?: string;
    ua?: string;
    proxyMode?: string;
  }) => invoke<MpvPlayMediaResponse>('iptv_play_channel', params),

  webLiveListSources: () => invoke<WebLiveSourceRecord[]>('web_live_list_sources'),
  webLiveSaveSource: (source: WebLiveSourceRecord) =>
    invoke<WebLiveSourceRecord>('web_live_save_source', { source }),
  webLiveDeleteSource: (id: string) => invoke<void>('web_live_delete_source', { id }),
  webLiveResolve: (platform: string, roomId: string) =>
    invoke<WebLiveStreamInfo>('web_live_resolve', { platform, roomId }),
  webLivePlay: (params: {
    platform: string;
    roomId: string;
    overrideUrl?: string;
    overrideFormat?: string;
    title?: string;
  }) => invoke<MpvPlayMediaResponse>('web_live_play', params),

  duanjuGetSources: (forceRefresh = false) =>
    invoke<DuanjuSourceInfo[]>('duanju_get_sources', { forceRefresh }),
  duanjuGetVideos: (sourceKey: string, typeId?: string, page = 1) =>
    invoke<CmsPagedResult>('duanju_get_videos', { sourceKey, typeId, page }),
  duanjuGetRecommends: (limit = 18) => invoke<CmsVideoItem[]>('duanju_get_recommends', { limit }),
  duanjuGetSession: (sourceKey: string, itemId: string) =>
    invoke<UnifiedPlaySession>('duanju_get_session', { sourceKey, itemId }),

  // Phase 6: Native Offline Download Center (T6.1 ~ T6.4)
  downloadEnqueueBatch: (items: EnqueueDownloadItem[]) =>
    invoke<DownloadTaskRecord[]>('download_enqueue_batch', { items }),
  downloadList: () => invoke<DownloadTaskRecord[]>('download_list'),
  downloadPause: (id: string) => invoke<boolean>('download_pause', { id }),
  downloadResume: (id: string) => invoke<DownloadTaskRecord>('download_resume', { id }),
  downloadRetry: (id: string) => invoke<DownloadTaskRecord>('download_retry', { id }),
  downloadCancel: (id: string) => invoke<boolean>('download_cancel', { id }),
  downloadDelete: (id: string, deleteFile = false) =>
    invoke<void>('download_delete', { id, deleteFile }),
  downloadOpenFolder: (path?: string) => invoke<string>('download_open_folder', { path }),
  downloadGetOfflineMap: (sessionId: string) =>
    invoke<OfflineEpisodeEntry[]>('download_get_offline_map', { sessionId }),
  downloadFindLocalFile: (sessionId: string, episodeIndex: number) =>
    invoke<string | null>('download_find_local_file', { sessionId, episodeIndex }),
  downloadClearCompleted: (includeFailed = false) =>
    invoke<number>('download_clear_completed', { includeFailed }),
  downloadGetRootDir: () => invoke<string>('download_get_root_dir'),

  // Phase 7: Notifications, Local Prefs, Migration, Reset, Version & prismplay:// Protocol
  notificationList: (limit = 60) => invoke<NotificationRecord[]>('notification_list', { limit }),
  notificationUnreadCount: () => invoke<number>('notification_unread_count'),
  notificationCreate: (params: {
    kind: string;
    title: string;
    content: string;
    linkJson?: string;
    sendOsToast?: boolean;
  }) => invoke<NotificationRecord>('notification_create', params),
  notificationMarkRead: (id: string, read = true) =>
    invoke<void>('notification_mark_read', { id, read }),
  notificationMarkAllRead: () => invoke<number>('notification_mark_all_read'),
  notificationDelete: (id: string) => invoke<void>('notification_delete', { id }),
  notificationClear: () => invoke<number>('notification_clear'),
  notificationSendTest: () => invoke<NotificationRecord>('notification_send_test'),

  localPrefsLoad: () => invoke<Record<string, string>>('local_prefs_load'),
  localPrefsSave: (data: Record<string, string>) => invoke<number>('local_prefs_save', { data }),

  migrationExportToFile: (filePath: string, localPrefs?: Record<string, string>) =>
    invoke<number>('migration_export_to_file', { filePath, localPrefs }),
  migrationImportFromFile: (filePath: string, conflictStrategy: 'merge' | 'overwrite' | 'skip' = 'merge') =>
    invoke<MigrationImportResult>('migration_import_from_file', { filePath, conflictStrategy }),
  migrationImportJson: (rawJson: string, conflictStrategy: 'merge' | 'overwrite' | 'skip' = 'merge') =>
    invoke<MigrationImportResult>('migration_import_json', { rawJson, conflictStrategy }),
  systemFactoryReset: (keepDownloads = true) =>
    invoke<void>('system_factory_reset', { keepDownloads }),

  systemGetAppMeta: () => invoke<AppMetaInfo>('system_get_app_meta'),
  systemCheckVersion: (overrideRepoUrl?: string) =>
    invoke<VersionCheckResult>('system_check_version', { overrideRepoUrl }),
  systemParseDeepLink: (rawUrl: string) =>
    invoke<DeepLinkAction | null>('system_parse_deep_link', { rawUrl }),
  systemRegisterUrlScheme: () => invoke<string>('system_register_url_scheme'),
  systemTakePendingDeepLink: () => invoke<DeepLinkAction | null>('system_take_pending_deep_link'),
};
