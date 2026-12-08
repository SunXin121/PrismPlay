import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { listen } from '@tauri-apps/api/event';
import { api, getErrorMessage, isTauriRuntime, setProxyAuthToken } from '@/lib/api';
import { detectNetdiskLinkLocal, looksLikeQuarkLink, normalizeCloudToProvider } from '@/lib/format';
import {
  finishTopProgress,
  parseRoute,
  serializeRoute,
  startTopProgress,
  triggerGlobalError,
} from '@/lib/router';
import {
  buildDirectPlaySession,
  getActiveEpisodes,
  getActiveLine,
  quarkSessionToUnified,
} from '@/lib/session';
import { applyRuntimeTheme, resolveThemeBgRgb } from '@/lib/themes';
import type {
  AppRoute,
  AppSettings,
  CmsVideoItem,
  DanmakuLoadedInfo,
  FavoriteItem,
  MediaHttpHeaders,
  MediaProxyMode,
  MpvDetectInfo,
  MpvState,
  PlayContextMeta,
  PlayRecord,
  ProxyStats,
  QuarkSessionInfo,
  UnifiedPlaySession,
  VideoCutoutRect,
} from '@/types';

export interface ToastItem {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info';
}

interface HistoryEntry {
  id: string;
  route: AppRoute;
  scrollY: number;
}

const DEFAULT_HOME_MODULES = [
  { id: 'movies', label: '热门电影', enabled: true },
  { id: 'duanju', label: '热播短剧', enabled: true },
  { id: 'bangumi', label: '新番放送', enabled: true },
  { id: 'tvs', label: '热门剧集', enabled: true },
  { id: 'shows', label: '热门综艺', enabled: true },
  { id: 'upcoming', label: '即将上映', enabled: true },
];

const DEFAULT_SETTINGS: AppSettings = {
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
    baidu: { enabled: false, cookie: '' },
    tianyi: { enabled: false, account: '', password: '' },
    pan123: { enabled: false, account: '', password: '' },
    cmcc: { enabled: false, authorization: '' },
    pan115: { enabled: false, cookie: '' },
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
    modules: DEFAULT_HOME_MODULES,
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

function mergeHomeModules(raw?: AppSettings['home']['modules']) {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_HOME_MODULES.map((m) => ({ ...m }));
  }
  const byId = new Map(DEFAULT_HOME_MODULES.map((m) => [m.id, m]));
  const seen = new Set<string>();
  const out = [];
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

function mergeWithDefaultSettings(raw: Partial<AppSettings>): AppSettings {
  return {
    theme: raw.theme || DEFAULT_SETTINGS.theme,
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

const DEFAULT_MPV_STATE: MpvState = {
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

const DEFAULT_PROXY_STATS: ProxyStats = {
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

const MAX_HISTORY_ENTRIES = 40;
let historySeq = 1;
const makeEntryId = () => `nav-${historySeq++}`;

function getInitialRoute(): AppRoute {
  if (typeof window === 'undefined') return { name: 'home' };
  if (window.location.hash) {
    return parseRoute(window.location.hash);
  }
  return { name: 'home' };
}

function mergeEpisodeProgress(
  existingJson: string | undefined,
  episodeIndex: number,
  positionSec: number,
  durationSec: number
): string {
  let map: Record<string, { positionSec: number; durationSec: number; updatedAt: number }> = {};
  if (existingJson && existingJson !== '{}') {
    try {
      const parsed = JSON.parse(existingJson);
      if (parsed && typeof parsed === 'object') map = parsed;
    } catch {
      map = {};
    }
  }
  map[String(episodeIndex)] = {
    positionSec: Math.round(positionSec * 10) / 10,
    durationSec: Math.round(durationSec * 10) / 10,
    updatedAt: Math.floor(Date.now() / 1000),
  };
  return JSON.stringify(map);
}

interface ActivePlayMetaState {
  sessionId: string;
  meta: PlayContextMeta;
  quality: string;
  lineId?: string;
}

interface AppContextValue {
  settings: AppSettings;
  settingsLoaded: boolean;
  updateSettings: (next: AppSettings, silent?: boolean) => Promise<void>;
  toggleTheme: () => void;
  route: AppRoute;
  routeEntryId: string;
  navigationAction: 'push' | 'pop' | 'replace';
  canGoBack: boolean;
  canGoForward: boolean;
  navigate: (next: AppRoute) => void;
  replaceRoute: (next: AppRoute) => void;
  goBack: () => void;
  goForward: () => void;
  savePageSnapshot: <T>(key: string, data: T) => void;
  getPageSnapshot: <T>(key: string) => T | undefined;
  clearPageSnapshot: (key: string) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
  quickPlayOpen: boolean;
  setQuickPlayOpen: (v: boolean) => void;
  notificationPanelOpen: boolean;
  setNotificationPanelOpen: (v: boolean) => void;
  unreadNotificationCount: number;
  refreshUnreadNotifications: () => Promise<void>;
  executeDeepLink: (rawUrl: string) => Promise<boolean>;
  reloadAllData: () => Promise<void>;
  mpvDetect: MpvDetectInfo | null;
  refreshMpvDetect: () => Promise<void>;
  proxyPort: number;
  playRecords: PlayRecord[];
  refreshPlayRecords: () => Promise<void>;
  favorites: FavoriteItem[];
  favoriteKeys: Set<string>;
  refreshFavorites: () => Promise<void>;
  toggleFavorite: (item: Omit<FavoriteItem, 'addedAt'>) => Promise<boolean>;
  sessionCache: Record<string, QuarkSessionInfo>;
  putSessionCache: (info: QuarkSessionInfo) => void;
  unifiedSessionCache: Record<string, UnifiedPlaySession>;
  putUnifiedSession: (session: UnifiedPlaySession) => void;
  danmakuCache: Record<string, DanmakuLoadedInfo>;
  putDanmakuCache: (key: string, info: DanmakuLoadedInfo | null) => void;
  openQuarkAndPlay: (
    shareUrl: string,
    passcode?: string,
    meta?: PlayContextMeta
  ) => Promise<void>;
  openNetdiskAndPlay: (
    shareUrl: string,
    passcode?: string,
    meta?: PlayContextMeta,
    providerHint?: string
  ) => Promise<void>;
  openSourceItemAndPlay: (item: CmsVideoItem) => Promise<void>;
  openDuanjuAndPlay: (item: CmsVideoItem, initialEpisodeIndex?: number) => Promise<void>;
  openUnifiedAndPlay: (session: UnifiedPlaySession, meta?: PlayContextMeta) => void;
  recommendScriptCount: number;
  refreshSourceMeta: () => Promise<void>;
  openDirectUrlAndPlay: (params: {
    url: string;
    title?: string;
    headers?: MediaHttpHeaders | null;
    proxyMode?: MediaProxyMode;
    isLive?: boolean;
    subtitles?: string[];
    sourceKind?: string;
    sourceName?: string;
    id?: string;
    meta?: PlayContextMeta;
  }) => void;
  openPlayRecord: (rec: PlayRecord) => Promise<void>;
  activePlayMeta: ActivePlayMetaState | null;
  setActivePlayMeta: (val: ActivePlayMetaState | null) => void;
  videoCutout: VideoCutoutRect | null;
  setVideoCutout: (rect: VideoCutoutRect | null) => void;
  playBackdropUrl: string;
  setPlayBackdropUrl: (url: string) => void;
  hideNavigation: boolean;
  setHideNavigation: (hide: boolean) => void;
  toasts: ToastItem[];
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  dismissToast: (id: number) => void;
  reportGlobalError: (message: string) => void;
}

const MAX_SESSION_CACHE = 10;
const MAX_DANMAKU_CACHE = 16;
const MAX_PAGE_SNAPSHOTS = 10;

function trimRecord<T>(rec: Record<string, T>, maxEntries: number): Record<string, T> {
  const keys = Object.keys(rec);
  if (keys.length <= maxEntries) return rec;
  const next: Record<string, T> = {};
  for (const k of keys.slice(keys.length - maxEntries)) {
    next[k] = rec[k];
  }
  return next;
}

function isSameProxyStats(a: ProxyStats, b: ProxyStats): boolean {
  return (
    a.port === b.port &&
    a.authToken === b.authToken &&
    a.speedBytesPerSec === b.speedBytesPerSec &&
    a.totalBytesDownloaded === b.totalBytesDownloaded &&
    a.activeStreams === b.activeStreams &&
    a.activeChunkRequests === b.activeChunkRequests &&
    a.cacheHits === b.cacheHits &&
    a.cacheMisses === b.cacheMisses &&
    a.cacheBytes === b.cacheBytes &&
    a.urlRefreshes === b.urlRefreshes
  );
}

const AppContext = createContext<AppContextValue | null>(null);
const MpvStateContext = createContext<MpvState>(DEFAULT_MPV_STATE);
const ProxyStatsContext = createContext<ProxyStats>(DEFAULT_PROXY_STATS);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [navState, setNavState] = useState<{
    stack: HistoryEntry[];
    index: number;
    action: 'push' | 'pop' | 'replace';
  }>(() => ({
    stack: [{ id: makeEntryId(), route: getInitialRoute(), scrollY: 0 }],
    index: 0,
    action: 'replace',
  }));
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('prismplay_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [quickPlayOpen, setQuickPlayOpen] = useState(false);
  const [notificationPanelOpen, setNotificationPanelOpen] = useState(false);
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);
  const [mpvState, setMpvState] = useState<MpvState>(DEFAULT_MPV_STATE);
  const [mpvDetect, setMpvDetect] = useState<MpvDetectInfo | null>(null);
  const [proxyStats, setProxyStats] = useState<ProxyStats>(DEFAULT_PROXY_STATS);
  const [playRecords, setPlayRecords] = useState<PlayRecord[]>([]);
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [sessionCache, setSessionCache] = useState<Record<string, QuarkSessionInfo>>({});
  const [unifiedSessionCache, setUnifiedSessionCache] = useState<
    Record<string, UnifiedPlaySession>
  >({});
  const [danmakuCache, setDanmakuCache] = useState<Record<string, DanmakuLoadedInfo>>({});
  const [activePlayMeta, setActivePlayMeta] = useState<ActivePlayMetaState | null>(null);
  const [videoCutout, setVideoCutout] = useState<VideoCutoutRect | null>(null);
  const [playBackdropUrl, setPlayBackdropUrl] = useState<string>('');
  const [hideNavigation, setHideNavigation] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [recommendScriptCount, setRecommendScriptCount] = useState<number>(0);

  const toastSeq = useRef(1);
  const snapshotMapRef = useRef<Map<string, unknown>>(new Map());
  const lastWrittenHashRef = useRef<string>('');
  const pendingScrollRestoreRef = useRef<number | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const mpvStateRef = useRef(mpvState);
  mpvStateRef.current = mpvState;
  const activePlayMetaRef = useRef(activePlayMeta);
  activePlayMetaRef.current = activePlayMeta;
  const sessionCacheRef = useRef(sessionCache);
  sessionCacheRef.current = sessionCache;
  const unifiedSessionCacheRef = useRef(unifiedSessionCache);
  unifiedSessionCacheRef.current = unifiedSessionCache;
  const playRecordsRef = useRef(playRecords);
  playRecordsRef.current = playRecords;

  const currentEntry = navState.stack[navState.index] || navState.stack[0];
  const route = currentEntry.route;
  const routeEntryId = currentEntry.id;
  const navigationAction = navState.action;
  const canGoBack = navState.index > 0;
  const canGoForward = navState.index < navState.stack.length - 1;

  const showToast = useCallback((message: string, type: 'success' | 'error' | 'info' = 'info') => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, message, type }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const reportGlobalError = useCallback((message: string) => {
    triggerGlobalError(message);
  }, []);

  const savePageSnapshot = useCallback(<T,>(key: string, data: T) => {
    snapshotMapRef.current.delete(key);
    snapshotMapRef.current.set(key, data);
    while (snapshotMapRef.current.size > MAX_PAGE_SNAPSHOTS) {
      const oldest = snapshotMapRef.current.keys().next().value;
      if (oldest !== undefined) snapshotMapRef.current.delete(oldest);
      else break;
    }
  }, []);

  const getPageSnapshot = useCallback(<T,>(key: string): T | undefined => {
    return snapshotMapRef.current.get(key) as T | undefined;
  }, []);

  const clearPageSnapshot = useCallback((key: string) => {
    snapshotMapRef.current.delete(key);
  }, []);

  // Apply Tailwind dark class & document title
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'light') {
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
    }
    document.title = 'PrismPlay';
    const builtInTheme = settings.appearance?.builtInTheme || 'default';
    const enableBuiltInTheme = settings.appearance?.enableBuiltInTheme !== false;
    applyRuntimeTheme({
      builtInTheme,
      enableBuiltInTheme,
      customCss: settings.appearance?.customCss || '',
    });
    if (isTauriRuntime()) {
      const [r, g, b] = resolveThemeBgRgb({
        theme: settings.theme,
        builtInTheme,
        enableBuiltInTheme,
      });
      void api.setWebviewBackground(r, g, b).catch(() => {});
    }
  }, [
    settings.theme,
    settings.appearance?.builtInTheme,
    settings.appearance?.enableBuiltInTheme,
    settings.appearance?.customCss,
  ]);

  // Preserve transparent background while embedded libmpv video cutout is active
  useEffect(() => {
    if (videoCutout?.visible) {
      document.body.classList.add('mpv-cutout-active');
    } else {
      document.body.classList.remove('mpv-cutout-active');
    }
    return () => document.body.classList.remove('mpv-cutout-active');
  }, [videoCutout?.visible]);

  const refreshUnreadNotifications = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      setUnreadNotificationCount(await api.notificationUnreadCount());
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void refreshUnreadNotifications();
    let unlisten: (() => void) | null = null;
    listen<{ title?: string }>('notification:new', (ev) => {
      void refreshUnreadNotifications();
      if (ev.payload?.title) {
        showToast(`新通知：${ev.payload.title}`, 'info');
      }
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [refreshUnreadNotifications, showToast]);

  // Keep URL hash synchronized with active AppRoute
  useEffect(() => {
    const nextHash = serializeRoute(route);
    if (window.location.hash !== nextHash) {
      lastWrittenHashRef.current = nextHash;
      try {
        window.history.replaceState(null, '', nextHash);
      } catch {
        window.location.hash = nextHash;
      }
    }
  }, [route]);

  // Restore scroll position after back/forward navigation
  useEffect(() => {
    const targetY = pendingScrollRestoreRef.current;
    if (targetY == null) return;
    pendingScrollRestoreRef.current = null;
    const raf1 = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: targetY, behavior: 'auto' });
      });
    });
    return () => window.cancelAnimationFrame(raf1);
  }, [routeEntryId]);

  // Listen for direct external hash changes
  useEffect(() => {
    const onHashChange = () => {
      const h = window.location.hash;
      if (h === lastWrittenHashRef.current) return;
      const parsed = parseRoute(h);
      setNavState((prev) => {
        const curScroll = window.scrollY;
        const copy = prev.stack.slice(0, prev.index + 1);
        copy[prev.index] = { ...copy[prev.index], scrollY: curScroll };
        copy.push({ id: makeEntryId(), route: parsed, scrollY: 0 });
        const trimmed = copy.slice(-MAX_HISTORY_ENTRIES);
        return { stack: trimmed, index: trimmed.length - 1, action: 'push' };
      });
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const pulseProgress = useCallback(() => {
    startTopProgress();
    window.setTimeout(() => finishTopProgress(), 160);
  }, []);

  const navigate = useCallback(
    (next: AppRoute) => {
      pulseProgress();
      const curScroll = window.scrollY;
      setNavState((prev) => {
        const copy = prev.stack.slice(0, prev.index + 1);
        if (copy[prev.index]) {
          copy[prev.index] = { ...copy[prev.index], scrollY: curScroll };
        }
        copy.push({ id: makeEntryId(), route: next, scrollY: 0 });
        const trimmed = copy.slice(-MAX_HISTORY_ENTRIES);
        return { stack: trimmed, index: trimmed.length - 1, action: 'push' };
      });
      window.scrollTo({ top: 0, behavior: 'auto' });
    },
    [pulseProgress]
  );

  const replaceRoute = useCallback((next: AppRoute) => {
    const curScroll = window.scrollY;
    setNavState((prev) => {
      const copy = [...prev.stack];
      copy[prev.index] = { id: copy[prev.index].id, route: next, scrollY: curScroll };
      return { stack: copy, index: prev.index, action: 'replace' };
    });
  }, []);

  const goBack = useCallback(() => {
    const curScroll = window.scrollY;
    setNavState((prev) => {
      if (prev.index <= 0) return prev;
      pulseProgress();
      const copy = [...prev.stack];
      copy[prev.index] = { ...copy[prev.index], scrollY: curScroll };
      const targetIdx = prev.index - 1;
      pendingScrollRestoreRef.current = copy[targetIdx]?.scrollY ?? 0;
      return { stack: copy, index: targetIdx, action: 'pop' };
    });
  }, [pulseProgress]);

  const goForward = useCallback(() => {
    const curScroll = window.scrollY;
    setNavState((prev) => {
      if (prev.index >= prev.stack.length - 1) return prev;
      pulseProgress();
      const copy = [...prev.stack];
      copy[prev.index] = { ...copy[prev.index], scrollY: curScroll };
      const targetIdx = prev.index + 1;
      pendingScrollRestoreRef.current = copy[targetIdx]?.scrollY ?? 0;
      return { stack: copy, index: targetIdx, action: 'pop' };
    });
  }, [pulseProgress]);

  // Desktop Alt+Left / Alt+Right back/forward shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goBack();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goForward();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [goBack, goForward]);

  const handleSetSidebarCollapsed = useCallback((v: boolean) => {
    setSidebarCollapsed(v);
    try {
      localStorage.setItem('prismplay_sidebar_collapsed', v ? '1' : '0');
    } catch {
      // ignore
    }
  }, []);

  const refreshPlayRecords = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const list = await api.listPlayRecords(80);
      setPlayRecords(list);
    } catch {
      // ignore
    }
  }, []);

  const refreshFavorites = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const list = await api.listFavorites();
      setFavorites(list);
    } catch {
      // ignore
    }
  }, []);

  const refreshMpvDetect = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const info = await api.mpvDetect();
      setMpvDetect(info);
    } catch {
      // ignore
    }
  }, []);

  const refreshSourceMeta = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const [s, recScripts] = await Promise.all([
        api.getSettings(),
        api.scriptsListRecommendSources(),
      ]);
      setSettings(mergeWithDefaultSettings(s));
      setRecommendScriptCount(recScripts.length);
    } catch {
      // ignore
    }
  }, []);

  // Initial load + Tauri event listeners
  useEffect(() => {
    if (!isTauriRuntime()) {
      setSettingsLoaded(true);
      return;
    }

    (async () => {
      try {
        const [s, rec, fav, det, st, ps, recScripts] = await Promise.all([
          api.getSettings(),
          api.listPlayRecords(80),
          api.listFavorites(),
          api.mpvDetect(),
          api.mpvGetState(),
          api.getProxyStats(),
          api.scriptsListRecommendSources().catch(() => []),
        ]);
        setSettings(mergeWithDefaultSettings(s));
        setPlayRecords(rec);
        setFavorites(fav);
        setMpvDetect(det);
        setMpvState(st);
        setProxyAuthToken(ps.authToken);
        setProxyStats(ps);
        setRecommendScriptCount(recScripts.length);
      } catch (e) {
        const msg = getErrorMessage(e, '初始化数据失败');
        showToast(msg, 'error');
        triggerGlobalError(msg);
      } finally {
        setSettingsLoaded(true);
      }
    })();

    const unlisteners: Array<() => void> = [];
    listen<MpvState>('mpv:state', (e) => {
      setMpvState(e.payload);
    }).then((u) => unlisteners.push(u));

    listen<ProxyStats>('proxy:stats', (e) => {
      setProxyAuthToken(e.payload.authToken);
      setProxyStats((prev) => (isSameProxyStats(prev, e.payload) ? prev : e.payload));
    }).then((u) => unlisteners.push(u));

    listen('sources:changed', () => {
      void refreshSourceMeta();
    }).then((u) => unlisteners.push(u));

    return () => {
      unlisteners.forEach((u) => u());
    };
  }, [refreshSourceMeta, showToast]);

  // Periodically save playback progress to SQLite for BOTH Quark & generic UnifiedPlaySessions
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = window.setInterval(() => {
      const st = mpvStateRef.current;
      if (!st.running || !st.sessionId || st.episodeIndex == null || st.timePos < 1) return;

      const unified = unifiedSessionCacheRef.current[st.sessionId];
      const legacyQuark = sessionCacheRef.current[st.sessionId];
      const session = unified || (legacyQuark ? quarkSessionToUnified(legacyQuark) : null);
      if (!session) return;

      if (session.origin === 'live' && !settingsRef.current.site.saveLivePlayRecords) {
        return;
      }

      const active = activePlayMetaRef.current;
      const lineId = active?.sessionId === st.sessionId ? active.lineId : session.activeLineId;
      const line = getActiveLine(session, lineId);
      const episodes = getActiveEpisodes(session, lineId);
      const ep = episodes[st.episodeIndex];
      const meta = active?.sessionId === st.sessionId ? active.meta : undefined;
      const existingRec = playRecordsRef.current.find((r) => r.id === session.id);

      const record = {
        id: session.id,
        title: meta?.title || session.title,
        shareUrl: session.shareUrl || ep?.url || '',
        passcode: session.passcode || '',
        poster: meta?.poster || session.poster || '',
        backdrop: meta?.backdrop || session.backdrop || '',
        year: meta?.year || session.year || '',
        tmdbId: meta?.tmdbId ?? session.tmdbId ?? null,
        mediaType: meta?.mediaType ?? session.mediaType ?? null,
        episodeIndex: st.episodeIndex,
        episodeName: ep?.displayTitle || ep?.name || `第 ${st.episodeIndex + 1} 集`,
        totalEpisodes: Math.max(1, episodes.length),
        positionSec: session.origin === 'live' ? 0 : st.timePos,
        durationSec: session.origin === 'live' ? 0 : st.duration,
        quality: active?.quality || (session.sourceKind === 'netdisk:quark' ? '原画' : '直链'),
        updatedAt: Math.floor(Date.now() / 1000),
        source: session.sourceKind,
        sourceName: session.sourceName,
        origin: session.origin,
        searchTitle: meta?.searchTitle || session.searchTitle || meta?.title || session.title,
        newEpisodes: existingRec?.newEpisodes ?? 0,
        isAnime: session.isAnime,
        isDuanju: session.isDuanju,
        line: line?.id && line.id !== 'default' ? line.name : '',
        episodeProgressJson:
          session.origin === 'live'
            ? '{}'
            : mergeEpisodeProgress(
                existingRec?.episodeProgressJson,
                st.episodeIndex,
                st.timePos,
                st.duration
              ),
      };

      api
        .savePlayRecord(record)
        .then(() => {
          // Update ref in place instead of calling refreshPlayRecords() every tick, avoiding
          // IPC serialization of 80 records + full-app React context re-renders during playback.
          const list = playRecordsRef.current;
          const idx = list.findIndex((r) => r.id === record.id);
          if (idx >= 0) {
            const next = list.slice();
            next[idx] = { ...list[idx], ...record };
            playRecordsRef.current = next;
          } else {
            playRecordsRef.current = [record, ...list];
          }
        })
        .catch(() => {});
    }, 12000);
    return () => window.clearInterval(timer);
  }, []);

  const updateSettings = useCallback(
    async (next: AppSettings, silent = false) => {
      const normalized = mergeWithDefaultSettings(next);
      setSettings(normalized);
      if (!isTauriRuntime()) return;
      try {
        const saved = await api.saveSettings(normalized);
        setSettings(mergeWithDefaultSettings(saved));
        if (!silent) showToast('设置已保存', 'success');
      } catch (e) {
        const msg = getErrorMessage(e, '保存设置失败');
        showToast(msg, 'error');
        throw e;
      }
    },
    [showToast]
  );

  const toggleTheme = useCallback(() => {
    const nextTheme = settings.theme === 'dark' ? 'light' : 'dark';
    void updateSettings({ ...settings, theme: nextTheme }, true);
  }, [settings, updateSettings]);

  // Ensure embedded cutout & fullscreen navigation lock reset whenever leaving embedded player routes
  const wasEmbeddedRouteRef = useRef(false);
  useEffect(() => {
    if (route.name !== 'play') {
      setPlayBackdropUrl('');
    }
    const isEmbeddedRoute =
      route.name === 'play' ||
      route.name === 'live' ||
      route.name === 'web-live' ||
      route.name === 'duanju-play';
    const leftEmbedded = wasEmbeddedRouteRef.current && !isEmbeddedRoute;
    wasEmbeddedRouteRef.current = isEmbeddedRoute;
    if (!isEmbeddedRoute) {
      setVideoCutout(null);
      setHideNavigation(false);
      if (isTauriRuntime()) {
        if (leftEmbedded) {
          void refreshPlayRecords();
        }
        void api
          .mpvSetViewport({
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            viewportWidth: window.innerWidth || 1,
            viewportHeight: window.innerHeight || 1,
            visible: false,
          })
          .catch(() => {});
      }
    }
  }, [route.name, refreshPlayRecords]);

  // Toggle transparent root class while native libmpv renders underneath the WebView
  useEffect(() => {
    const root = document.documentElement;
    if (videoCutout?.visible) {
      root.classList.add('prism-embedded-active');
    } else {
      root.classList.remove('prism-embedded-active');
    }
    return () => {
      root.classList.remove('prism-embedded-active');
    };
  }, [videoCutout?.visible]);

  const putUnifiedSession = useCallback((session: UnifiedPlaySession) => {
    setUnifiedSessionCache((prev) =>
      trimRecord({ ...prev, [session.id]: session }, MAX_SESSION_CACHE)
    );
  }, []);

  const putSessionCache = useCallback((info: QuarkSessionInfo) => {
    setSessionCache((prev) => trimRecord({ ...prev, [info.id]: info }, MAX_SESSION_CACHE));
    setUnifiedSessionCache((prev) =>
      trimRecord({ ...prev, [info.id]: quarkSessionToUnified(info) }, MAX_SESSION_CACHE)
    );
  }, []);

  const putDanmakuCache = useCallback((key: string, info: DanmakuLoadedInfo | null) => {
    setDanmakuCache((prev) => {
      if (!info) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return trimRecord({ ...prev, [key]: info }, MAX_DANMAKU_CACHE);
    });
  }, []);

  const openUnifiedAndPlay = useCallback(
    (session: UnifiedPlaySession, meta?: PlayContextMeta) => {
      putUnifiedSession(session);
      navigate({
        name: 'play',
        sessionId: session.id,
        session,
        meta: {
          title: meta?.title || session.title,
          poster: meta?.poster || session.poster,
          backdrop: meta?.backdrop || session.backdrop,
          year: meta?.year || session.year,
          overview: meta?.overview || session.overview,
          tmdbId: meta?.tmdbId ?? session.tmdbId ?? null,
          mediaType: meta?.mediaType ?? session.mediaType ?? null,
          voteAverage: meta?.voteAverage ?? session.voteAverage,
          initialEpisodeIndex: meta?.initialEpisodeIndex,
          initialPositionSec: meta?.initialPositionSec,
          initialLineId: meta?.initialLineId || session.activeLineId,
          sourceKind: session.sourceKind,
          sourceName: session.sourceName,
          sourceKey: session.sourceKey,
          searchTitle: meta?.searchTitle || session.searchTitle || session.title,
          autoStart: meta?.autoStart ?? true,
        },
      });
    },
    [navigate, putUnifiedSession]
  );

  const openSourceItemAndPlay = useCallback(
    async (item: CmsVideoItem) => {
      if (!isTauriRuntime()) {
        showToast('请在 Tauri 桌面客户端中运行以播放视频源', 'info');
        return;
      }
      startTopProgress();
      try {
        const session = await api.sourceGetDetailSession(item.source, item.id);
        if (!session.lines.some((l) => l.episodes.length > 0)) {
          showToast(`「${item.title}」暂无可播放剧集`, 'info');
          return;
        }
        openUnifiedAndPlay(session, {
          title: session.title || item.title,
          poster: session.poster || item.poster,
          year: session.year || item.year,
          overview: session.overview || item.desc,
          voteAverage: session.voteAverage || item.rating || 0,
          sourceKind: session.sourceKind,
          sourceName: session.sourceName || item.sourceName,
          sourceKey: session.sourceKey,
          searchTitle: item.title,
          autoStart: true,
        });
      } catch (e) {
        showToast(getErrorMessage(e, `获取「${item.title}」详情失败`), 'error');
      } finally {
        finishTopProgress();
      }
    },
    [openUnifiedAndPlay, showToast]
  );

  const openDuanjuAndPlay = useCallback(
    async (item: CmsVideoItem, initialEpisodeIndex = 0) => {
      let disableVertical = false;
      try {
        disableVertical = localStorage.getItem('disableDuanjuVertical') === 'true';
      } catch {
        // ignore
      }
      if (disableVertical) {
        await openSourceItemAndPlay(item);
        return;
      }
      if (!isTauriRuntime()) {
        showToast('请在 Tauri 桌面客户端中运行以播放竖屏短剧', 'info');
        return;
      }
      startTopProgress();
      try {
        const session = await api.duanjuGetSession(item.source, item.id);
        putUnifiedSession(session);
        navigate({
          name: 'duanju-play',
          sourceKey: item.source,
          itemId: item.id,
          title: session.title || item.title,
          poster: session.poster || item.poster,
          initialEpisodeIndex,
          session,
        });
      } catch (e) {
        showToast(getErrorMessage(e, `打开短剧「${item.title}」失败`), 'error');
      } finally {
        finishTopProgress();
      }
    },
    [navigate, openSourceItemAndPlay, putUnifiedSession, showToast]
  );

  const openDirectUrlAndPlay = useCallback(
    (params: {
      url: string;
      title?: string;
      headers?: MediaHttpHeaders | null;
      proxyMode?: MediaProxyMode;
      isLive?: boolean;
      subtitles?: string[];
      sourceKind?: string;
      sourceName?: string;
      id?: string;
      meta?: PlayContextMeta;
    }) => {
      if (!isTauriRuntime()) {
        showToast('请在 Tauri 桌面客户端中运行以通过 mpv 播放视频', 'info');
        return;
      }
      const session = buildDirectPlaySession(params);
      openUnifiedAndPlay(session, params.meta);
    },
    [openUnifiedAndPlay, showToast]
  );

  const openQuarkAndPlay = useCallback(
    async (shareUrl: string, passcode = '', meta?: PlayContextMeta) => {
      if (!isTauriRuntime()) {
        showToast('请在桌面客户端中运行以播放夸克网盘视频', 'info');
        return;
      }
      if (!settings.quark.cookie.trim()) {
        showToast('请先在设置页配置夸克网盘 Cookie', 'error');
        navigate({ name: 'settings', tab: 'quark' });
        return;
      }
      startTopProgress();
      try {
        const info = await api.quarkOpenShare(shareUrl, passcode, meta?.title);
        const unified = quarkSessionToUnified(info, meta);
        setSessionCache((prev) => ({ ...prev, [info.id]: info }));
        openUnifiedAndPlay(unified, {
          ...meta,
          title: meta?.title || info.title,
          autoStart: meta?.autoStart ?? true,
        });
      } catch (e) {
        showToast(getErrorMessage(e, '解析夸克分享链接失败'), 'error');
        throw e;
      } finally {
        finishTopProgress();
      }
    },
    [navigate, openUnifiedAndPlay, settings.quark.cookie, showToast]
  );

  const openNetdiskAndPlay = useCallback(
    async (shareUrl: string, passcode = '', meta?: PlayContextMeta, providerHint?: string) => {
      const detected = detectNetdiskLinkLocal(shareUrl);
      const effectiveProvider =
        normalizeCloudToProvider(providerHint) || detected?.provider || null;
      const effectivePasscode = passcode.trim() || detected?.passcode || '';
      if (effectiveProvider === 'quark' || (!effectiveProvider && looksLikeQuarkLink(shareUrl))) {
        await openQuarkAndPlay(shareUrl, effectivePasscode, meta);
        return;
      }
      if (!isTauriRuntime()) {
        showToast('请在 Tauri 桌面客户端中运行以播放网盘视频', 'info');
        return;
      }
      startTopProgress();
      try {
        const unified = await api.netdiskOpenShare({
          shareUrl: detected?.url || shareUrl,
          passcode: effectivePasscode || undefined,
          providerHint: effectiveProvider || providerHint || undefined,
          title: meta?.title,
        });
        openUnifiedAndPlay(unified, {
          ...meta,
          title: meta?.title || unified.title,
          sourceKind: unified.sourceKind,
          sourceName: unified.sourceName,
          sourceKey: unified.sourceKey,
          autoStart: meta?.autoStart ?? true,
        });
      } catch (e) {
        const msg = getErrorMessage(e, '解析网盘分享链接失败');
        showToast(msg, 'error');
        if (msg.includes('未配置') || msg.includes('Cookie') || msg.includes('Authorization')) {
          navigate({ name: 'settings', tab: 'quark' });
        }
        throw e;
      } finally {
        finishTopProgress();
      }
    },
    [navigate, openQuarkAndPlay, openUnifiedAndPlay, showToast]
  );

  const openPlayRecord = useCallback(
    async (rec: PlayRecord) => {
      const meta: PlayContextMeta = {
        title: rec.title,
        poster: rec.poster,
        backdrop: rec.backdrop,
        year: rec.year,
        tmdbId: rec.tmdbId,
        mediaType: rec.mediaType,
        initialEpisodeIndex: rec.episodeIndex,
        initialPositionSec: rec.positionSec,
        sourceKind: rec.source,
        sourceName: rec.sourceName,
        searchTitle: rec.searchTitle || rec.title,
        autoStart: true,
      };
      const isQuark =
        rec.source === 'netdisk:quark' ||
        rec.source === 'quark' ||
        looksLikeQuarkLink(rec.shareUrl);
      if (isQuark) {
        await openQuarkAndPlay(rec.shareUrl, rec.passcode, meta);
        return;
      }
      if (rec.id.startsWith('nd_') || rec.source?.startsWith('netdisk:')) {
        if (rec.id.startsWith('nd_')) {
          startTopProgress();
          try {
            const restoredSession = await api.netdiskGetSession(rec.id);
            openUnifiedAndPlay(restoredSession, meta);
            return;
          } catch {
            // fallback to shareUrl below
          } finally {
            finishTopProgress();
          }
        }
        if (rec.shareUrl?.trim()) {
          await openNetdiskAndPlay(rec.shareUrl, rec.passcode, meta, rec.source);
          return;
        }
      }
      const cached = unifiedSessionCacheRef.current[rec.id];
      if (cached) {
        openUnifiedAndPlay(cached, meta);
        return;
      }
      if (
        (rec.source === 'cms' || rec.source === 'tvbox' || rec.source === 'script') &&
        rec.id.includes('+')
      ) {
        const plusIdx = rec.id.indexOf('+');
        const sourceKey = rec.id.slice(0, plusIdx);
        const itemId = rec.id.slice(plusIdx + 1);
        if (sourceKey && itemId) {
          let disableVertical = false;
          try {
            disableVertical = localStorage.getItem('disableDuanjuVertical') === 'true';
          } catch {
            // ignore
          }
          if (rec.isDuanju && !disableVertical && rec.source === 'cms') {
            navigate({
              name: 'duanju-play',
              sourceKey,
              itemId,
              title: rec.title,
              poster: rec.poster,
              initialEpisodeIndex: rec.episodeIndex,
            });
            return;
          }
          startTopProgress();
          try {
            const recovered = await api.sourceGetDetailSession(sourceKey, itemId);
            const matchedLine = rec.line
              ? recovered.lines.find((l) => l.name === rec.line)?.id
              : undefined;
            openUnifiedAndPlay(recovered, {
              ...meta,
              initialLineId: matchedLine || recovered.activeLineId,
              sourceKey: recovered.sourceKey,
            });
            return;
          } catch (e) {
            showToast(getErrorMessage(e, '恢复视频源会话失败'), 'error');
            return;
          } finally {
            finishTopProgress();
          }
        }
      }
      if (rec.shareUrl?.trim()) {
        openDirectUrlAndPlay({
          id: rec.id,
          url: rec.shareUrl,
          title: rec.title,
          isLive: rec.origin === 'live',
          sourceKind: rec.source || undefined,
          sourceName: rec.sourceName || undefined,
          meta,
        });
        return;
      }
      showToast('该历史记录缺少可恢复的播放地址', 'info');
    },
    [
      navigate,
      openDirectUrlAndPlay,
      openNetdiskAndPlay,
      openQuarkAndPlay,
      openUnifiedAndPlay,
      showToast,
    ]
  );

  const reloadAllData = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const fresh = await api.getSettings();
      setSettings(mergeWithDefaultSettings(fresh));
      await Promise.all([
        refreshPlayRecords(),
        refreshFavorites(),
        refreshSourceMeta(),
        refreshUnreadNotifications(),
      ]);
    } catch {
      // ignore
    }
  }, [refreshFavorites, refreshPlayRecords, refreshSourceMeta, refreshUnreadNotifications]);

  const dispatchDeepLinkAction = useCallback(
    async (act: { action: string; url?: string | null; query?: string | null; route?: string | null; title?: string | null }) => {
      if (act.action === 'play' && act.url) {
        const nd = detectNetdiskLinkLocal(act.url);
        if (nd) {
          await openNetdiskAndPlay(nd.url, nd.passcode, { title: act.title || undefined, autoStart: true }, nd.provider);
        } else {
          openDirectUrlAndPlay({
            url: act.url,
            title: act.title || undefined,
            proxyMode: 'auto',
          });
        }
        return true;
      }
      if (act.action === 'search' && act.query) {
        navigate({ name: 'search', query: act.query, tab: 'sources' });
        return true;
      }
      if (act.action === 'open' && act.route) {
        const target = parseRoute(act.route.startsWith('#') ? act.route : `#${act.route.startsWith('/') ? '' : '/'}${act.route}`);
        navigate(target);
        return true;
      }
      return false;
    },
    [navigate, openDirectUrlAndPlay, openNetdiskAndPlay]
  );

  const executeDeepLink = useCallback(
    async (rawUrl: string) => {
      if (!isTauriRuntime()) return false;
      const act = await api.systemParseDeepLink(rawUrl);
      if (!act) return false;
      return dispatchDeepLinkAction(act);
    },
    [dispatchDeepLinkAction]
  );

  // Consume any prismplay:// CLI argument passed when launching the desktop app
  useEffect(() => {
    if (!settingsLoaded || !isTauriRuntime()) return;
    api
      .systemTakePendingDeepLink()
      .then((act) => {
        if (act) void dispatchDeepLinkAction(act);
      })
      .catch(() => {});
  }, [dispatchDeepLinkAction, settingsLoaded]);

  const favoriteKeys = useMemo(() => new Set(favorites.map((f) => f.key)), [favorites]);

  const toggleFavorite = useCallback(
    async (item: Omit<FavoriteItem, 'addedAt'>) => {
      const exists = favoriteKeys.has(item.key);
      if (exists) {
        await api.removeFavorite(item.key);
        await refreshFavorites();
        showToast(`已取消收藏「${item.title}」`, 'info');
        return false;
      } else {
        await api.saveFavorite({ ...item, addedAt: Math.floor(Date.now() / 1000) });
        await refreshFavorites();
        showToast(`已收藏「${item.title}」`, 'success');
        return true;
      }
    },
    [favoriteKeys, refreshFavorites, showToast]
  );

  const value = useMemo<AppContextValue>(
    () => ({
      settings,
      settingsLoaded,
      updateSettings,
      toggleTheme,
      route,
      routeEntryId,
      navigationAction,
      canGoBack,
      canGoForward,
      navigate,
      replaceRoute,
      goBack,
      goForward,
      savePageSnapshot,
      getPageSnapshot,
      clearPageSnapshot,
      sidebarCollapsed,
      setSidebarCollapsed: handleSetSidebarCollapsed,
      quickPlayOpen,
      setQuickPlayOpen,
      notificationPanelOpen,
      setNotificationPanelOpen,
      unreadNotificationCount,
      refreshUnreadNotifications,
      executeDeepLink,
      reloadAllData,
      mpvDetect,
      refreshMpvDetect,
      proxyPort: proxyStats.port,
      playRecords,
      refreshPlayRecords,
      favorites,
      favoriteKeys,
      refreshFavorites,
      toggleFavorite,
      sessionCache,
      putSessionCache,
      unifiedSessionCache,
      putUnifiedSession,
      danmakuCache,
      putDanmakuCache,
      openQuarkAndPlay,
      openNetdiskAndPlay,
      openSourceItemAndPlay,
      openDuanjuAndPlay,
      openUnifiedAndPlay,
      recommendScriptCount,
      refreshSourceMeta,
      openDirectUrlAndPlay,
      openPlayRecord,
      activePlayMeta,
      setActivePlayMeta,
      videoCutout,
      setVideoCutout,
      playBackdropUrl,
      setPlayBackdropUrl,
      hideNavigation,
      setHideNavigation,
      toasts,
      showToast,
      dismissToast,
      reportGlobalError,
    }),
    [
      settings,
      settingsLoaded,
      updateSettings,
      toggleTheme,
      route,
      routeEntryId,
      navigationAction,
      canGoBack,
      canGoForward,
      navigate,
      replaceRoute,
      goBack,
      goForward,
      savePageSnapshot,
      getPageSnapshot,
      clearPageSnapshot,
      sidebarCollapsed,
      handleSetSidebarCollapsed,
      quickPlayOpen,
      notificationPanelOpen,
      unreadNotificationCount,
      refreshUnreadNotifications,
      executeDeepLink,
      reloadAllData,
      mpvDetect,
      refreshMpvDetect,
      proxyStats.port,
      playRecords,
      refreshPlayRecords,
      favorites,
      favoriteKeys,
      refreshFavorites,
      toggleFavorite,
      sessionCache,
      putSessionCache,
      unifiedSessionCache,
      putUnifiedSession,
      danmakuCache,
      putDanmakuCache,
      openQuarkAndPlay,
      openNetdiskAndPlay,
      openSourceItemAndPlay,
      openDuanjuAndPlay,
      openUnifiedAndPlay,
      recommendScriptCount,
      refreshSourceMeta,
      openDirectUrlAndPlay,
      openPlayRecord,
      activePlayMeta,
      videoCutout,
      playBackdropUrl,
      hideNavigation,
      toasts,
      showToast,
      dismissToast,
      reportGlobalError,
    ]
  );

  return (
    <AppContext.Provider value={value}>
      <ProxyStatsContext.Provider value={proxyStats}>
        <MpvStateContext.Provider value={mpvState}>{children}</MpvStateContext.Provider>
      </ProxyStatsContext.Provider>
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

export function useMpvState(): MpvState {
  return useContext(MpvStateContext);
}

export function useProxyStats(): ProxyStats {
  return useContext(ProxyStatsContext);
}
