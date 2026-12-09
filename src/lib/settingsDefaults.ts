import type { AppSettings, HomeModuleConfig, MpvState, ProxyStats } from '@/types';

export const DEFAULT_HOME_MODULES: HomeModuleConfig[] = [
  { id: 'movies', label: '热门电影', enabled: true },
  { id: 'duanju', label: '热播短剧', enabled: true },
  { id: 'bangumi', label: '新番放送', enabled: true },
  { id: 'tvs', label: '热门剧集', enabled: true },
  { id: 'shows', label: '热门综艺', enabled: true },
  { id: 'upcoming', label: '即将上映', enabled: true },
];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  site: {
    siteName: 'PrismPlay',
    badgeText: '',
    saveLivePlayRecords: true,
    maxPlayRecords: 200,
    navFeatures: {
      discover: true,
      pansou: true,
      sourceSearch: true,
      advancedRecommendation: false,
      live: false,
      webLive: false,
      duanju: false,
      downloads: false,
    },
  },
  sources: {
    disableYellowFilter: false,
    searchDownstreamMaxPage: 5,
    videoSourceOrder: [],
    pinnedSources: [],
    subscription: {
      url: '',
      autoUpdate: false,
      lastCheck: '',
      proxy: '',
    },
    tvboxBridge: {
      enabled: false,
      baseUrl: '',
      token: '',
      configUrl: '',
      selectedDepotUrl: '',
      depot: null,
      sites: [],
      blockedLocalSites: [],
    },
    adFilter: {
      enabled: true,
      stripDiscontinuity: true,
      filterDiscontinuityAds: true,
      customKeywords: [],
      customCode: '',
      version: 0,
    },
  },
  quark: {
    enabled: true,
    cookie: '',
    savePath: '/PrismPlay_Temp',
    playMode: 'direct_first',
    multiThread: true,
    concurrency: 6,
    chunkSizeKb: 1024,
    autoCleanup: true,
    maxTempFiles: 12,
    maxTempSizeGb: 80,
  },
  netdisk: {
    uc: {
      enabled: false,
      cookie: '',
      token: '',
      savePath: '/PrismPlay_Temp',
      autoCleanup: true,
      maxTempFiles: 12,
      maxTempSizeGb: 80,
    },
    baidu: {
      enabled: false,
      cookie: '',
      savePath: '/PrismPlay_Temp',
      autoCleanup: true,
      maxTempFiles: 12,
      maxTempSizeGb: 80,
    },
    tianyi: {
      enabled: false,
      account: '',
      password: '',
      savePath: '/PrismPlay_Temp',
      autoCleanup: true,
      maxTempFiles: 12,
      maxTempSizeGb: 80,
    },
    pan123: {
      enabled: false,
      account: '',
      password: '',
      savePath: '/PrismPlay_Temp',
      autoCleanup: true,
      maxTempFiles: 12,
      maxTempSizeGb: 80,
    },
    cmcc: {
      enabled: false,
      authorization: '',
      savePath: '/PrismPlay_Temp',
      autoCleanup: true,
      maxTempFiles: 12,
      maxTempSizeGb: 80,
    },
    pan115: {
      enabled: false,
      cookie: '',
      savePath: '/PrismPlay_Temp',
      autoCleanup: true,
      maxTempFiles: 12,
      maxTempSizeGb: 80,
    },
  },
  pansou: {
    enabled: true,
    apiUrl: '',
    username: '',
    password: '',
    defaultCloudTypes: ['quark'],
    keywordBlacklist: [],
    prioritizeConfigured: true,
  },
  live: {
    enabled: true,
    refreshIntervalHours: 12,
    defaultUa: 'AptvPlayer/1.4.10',
    allowHttp: true,
    webLiveEnabled: true,
    douyinCookie: '',
  },
  download: {
    downloadDir: '',
    maxConcurrentTasks: 2,
    threadsPerTask: 6,
    remuxMp4: false,
    preferOfflinePlayback: true,
  },
  danmaku: {
    enabled: true,
    sourceType: 'builtin',
    apiBase: 'http://localhost:9321',
    apiToken: '87654321',
    autoMatch: true,
    opacity: 0.82,
    fontSize: 40,
    fontName: 'Noto Sans CJK SC',
    durationSec: 12,
    displayArea: 0.55,
    displayPosition: 'top',
    bold: true,
    outline: 1.8,
    maxCount: 6000,
    timeShiftSec: 0,
    blockTop: false,
    blockBottom: false,
    blockScroll: false,
    blockColor: false,
    heatmapEnabled: true,
    traditionalToSimplified: false,
    preloadNext: true,
    defaultAutoLoad: true,
  },
  tmdb: {
    apiKey: '',
    apiBaseUrl: 'https://api.themoviedb.org',
    imageBaseUrl: 'https://image.tmdb.org',
    proxyUrl: '',
    language: 'zh-CN',
  },
  douban: {
    primaryProxyType: 'direct',
    primaryProxyUrl: '',
    backupProxyType: 'cmliussss-cdn-tencent',
    backupProxyUrl: '',
    imageProxyMode: 'local',
    imageCustomBaseUrl: '',
    cookie: '',
    minIntervalMs: 200,
    enableComments: true,
    recommendationSource: 'mixed',
  },
  anime: {
    bangumiSource: 'direct',
    bangumiBackupSource: 'sakura',
    bangumiCustomBaseUrl: '',
    bangumiProxyUrl: '',
    bangumiImageMode: 'local',
    bangumiImageCustomBaseUrl: '',
    scheduleSource: 'auto',
  },
  home: {
    bannerEnabled: true,
    bannerDataSource: 'douban',
    bannerHeightScale: 1.0,
    modules: DEFAULT_HOME_MODULES.map((m) => ({ ...m })),
    discoverDefaultSource: 'douban',
    announcementEnabled: false,
    announcementTitle: '站点公告',
    announcementContent: '',
    announcementMode: 'once',
    announcementVersion: '1',
    festiveFireworks: 'auto',
    customBackgroundUrl: '',
    customBackgroundOpacity: 0.22,
    rateBadgeStyle: 'flag',
  },
  customCategories: [],
  appearance: {
    builtInTheme: 'default',
    enableBuiltInTheme: true,
    customCss: '',
    desktopNotificationsEnabled: true,
    autoCheckUpdates: true,
    updateRepoUrl: '',
  },
  mpv: {
    customPath: '',
    vo: 'gpu-next',
    hwdec: 'auto-safe',
    hdrPassthrough: false,
    toneMapping: 'auto',
    cacheMb: 64,
    extraArgs: '',
    autoNextEpisode: true,
    playerBackend: 'mpv',
    embedded: true,
    shaderPreset: 'off',
    shaderScale: 2,
    seekStepSeconds: 5,
    quickForwardSeconds: 30,
    longPressSpeed: 3,
    bufferPreset: 'balanced',
    preloadNextEpisode: false,
    disablePlaybackThumbnail: false,
    progressThumbIcon: 'default',
    progressThumbCustomUrl: '',
    loadingStyle: 'classic',
    enableOptimization: true,
    optimizationStrategy: 'balanced',
    optimizationMode: 'fast',
    optimizationTimeoutMs: 6000,
    customExternalPlayers: [],
  },
};

export const DEFAULT_MPV_STATE: MpvState = {
  running: false,
  connected: false,
  embeddedActive: false,
  paused: false,
  eofReached: false,
  timePos: 0,
  duration: 0,
  cacheDuration: 0,
  volume: 100,
  muted: false,
  speed: 1,
  mediaTitle: '',
  danmakuVisible: true,
  tracks: [],
  videoParams: {},
  activeShaderPreset: 'off',
  activeShaderScale: 2,
  subDelay: 0,
  subScale: 1,
  subPos: 100,
};

export const DEFAULT_PROXY_STATS: ProxyStats = {
  port: 0,
  authToken: '',
  speedBytesPerSec: 0,
  totalBytesDownloaded: 0,
  activeStreams: 0,
  activeChunkRequests: 0,
  cacheHits: 0,
  cacheMisses: 0,
  cacheBytes: 0,
  urlRefreshes: 0,
};

export function mergeHomeModules(raw?: HomeModuleConfig[]): HomeModuleConfig[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_HOME_MODULES.map((m) => ({ ...m }));
  }
  const byId = new Map(DEFAULT_HOME_MODULES.map((m) => [m.id, m]));
  const seen = new Set<string>();
  const out: HomeModuleConfig[] = [];
  for (const item of raw) {
    if (!item?.id || seen.has(item.id) || !byId.has(item.id)) continue;
    seen.add(item.id);
    const def = byId.get(item.id)!;
    out.push({
      id: item.id,
      label: item.label?.trim() || def.label,
      enabled: item.enabled !== false,
    });
  }
  for (const def of DEFAULT_HOME_MODULES) {
    if (!seen.has(def.id)) out.push({ ...def });
  }
  return out;
}

export function mergeWithDefaultSettings(raw: Partial<AppSettings>): AppSettings {
  return {
    theme: raw.theme === 'light' ? 'light' : DEFAULT_SETTINGS.theme,
    site: {
      ...DEFAULT_SETTINGS.site,
      ...(raw.site || {}),
      navFeatures: {
        ...DEFAULT_SETTINGS.site.navFeatures,
        ...(raw.site?.navFeatures || {}),
      },
    },
    sources: {
      ...DEFAULT_SETTINGS.sources,
      ...(raw.sources || {}),
      videoSourceOrder: raw.sources?.videoSourceOrder ?? [],
      pinnedSources: raw.sources?.pinnedSources ?? [],
      subscription: {
        ...DEFAULT_SETTINGS.sources.subscription,
        ...(raw.sources?.subscription || {}),
      },
      tvboxBridge: {
        ...DEFAULT_SETTINGS.sources.tvboxBridge,
        ...(raw.sources?.tvboxBridge || {}),
        sites: raw.sources?.tvboxBridge?.sites ?? [],
        blockedLocalSites: raw.sources?.tvboxBridge?.blockedLocalSites ?? [],
      },
      adFilter: {
        ...DEFAULT_SETTINGS.sources.adFilter,
        ...(raw.sources?.adFilter || {}),
        customKeywords: raw.sources?.adFilter?.customKeywords ?? [],
      },
    },
    quark: { ...DEFAULT_SETTINGS.quark, ...(raw.quark || {}) },
    netdisk: {
      uc: { ...DEFAULT_SETTINGS.netdisk.uc, ...(raw.netdisk?.uc || {}) },
      baidu: { ...DEFAULT_SETTINGS.netdisk.baidu, ...(raw.netdisk?.baidu || {}) },
      tianyi: { ...DEFAULT_SETTINGS.netdisk.tianyi, ...(raw.netdisk?.tianyi || {}) },
      pan123: { ...DEFAULT_SETTINGS.netdisk.pan123, ...(raw.netdisk?.pan123 || {}) },
      cmcc: { ...DEFAULT_SETTINGS.netdisk.cmcc, ...(raw.netdisk?.cmcc || {}) },
      pan115: { ...DEFAULT_SETTINGS.netdisk.pan115, ...(raw.netdisk?.pan115 || {}) },
    },
    pansou: {
      ...DEFAULT_SETTINGS.pansou,
      ...(raw.pansou || {}),
      defaultCloudTypes: Array.isArray(raw.pansou?.defaultCloudTypes)
        ? raw.pansou.defaultCloudTypes
        : DEFAULT_SETTINGS.pansou.defaultCloudTypes,
      keywordBlacklist: Array.isArray(raw.pansou?.keywordBlacklist)
        ? raw.pansou.keywordBlacklist
        : [],
      prioritizeConfigured: raw.pansou?.prioritizeConfigured !== false,
    },
    live: {
      ...DEFAULT_SETTINGS.live,
      ...(raw.live || {}),
    },
    download: {
      ...DEFAULT_SETTINGS.download,
      ...(raw.download || {}),
    },
    danmaku: { ...DEFAULT_SETTINGS.danmaku, ...(raw.danmaku || {}) },
    tmdb: { ...DEFAULT_SETTINGS.tmdb, ...(raw.tmdb || {}) },
    douban: { ...DEFAULT_SETTINGS.douban, ...(raw.douban || {}) },
    anime: { ...DEFAULT_SETTINGS.anime, ...(raw.anime || {}) },
    home: {
      ...DEFAULT_SETTINGS.home,
      ...(raw.home || {}),
      modules: mergeHomeModules(raw.home?.modules),
    },
    customCategories: Array.isArray(raw.customCategories) ? raw.customCategories : [],
    appearance: {
      ...DEFAULT_SETTINGS.appearance,
      ...(raw.appearance || {}),
    },
    mpv: {
      ...DEFAULT_SETTINGS.mpv,
      ...(raw.mpv || {}),
      customExternalPlayers: Array.isArray(raw.mpv?.customExternalPlayers)
        ? raw.mpv.customExternalPlayers
        : [],
    },
  };
}
