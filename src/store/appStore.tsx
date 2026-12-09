import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { detectNetdiskLinkLocal, looksLikeQuarkLink, normalizeCloudToProvider } from '@/lib/format';
import { isDuanjuVerticalDisabled } from '@/lib/localSettings';
import {
  buildSessionPlayRecord,
  buildSimplifiedTitleLookup,
  findEpisodeIndexInList,
  findSupersededPlayRecords,
  groupPlayRecords,
  resolveSyncedResumeState,
  type PlayRecordGroup,
} from '@/lib/playRecordService';
import {
  finishTopProgress,
  parseRoute,
  serializeRoute,
  startTopProgress,
  triggerGlobalError,
} from '@/lib/router';
import { buildDirectPlaySession, getActiveEpisodes } from '@/lib/session';
import {
  DEFAULT_MPV_STATE,
  DEFAULT_SETTINGS,
  mergeWithDefaultSettings,
} from '@/lib/settingsDefaults';
import {
  getSidebarCollapsed,
  setSidebarCollapsed as persistSidebarCollapsed,
} from '@/lib/storageKeys';
import { subscribeTauriEvent } from '@/lib/tauri';
import { applyRuntimeTheme, resolveThemeBgRgb } from '@/lib/themes';
import type {
  AppRoute,
  AppSettings,
  CmsVideoItem,
  DanmakuLoadedInfo,
  FavoriteItem,
  FavoriteItemInput,
  MediaHttpHeaders,
  MediaProxyMode,
  MpvDetectInfo,
  MpvState,
  PlayContextMeta,
  PlayRecord,
  RateBadgeStyle,
  UnifiedPlaySession,
  VideoCutoutRect,
} from '@/types';
import { DownloadStoreProvider, useDownloads } from './downloadStore';
import {
  PlayerTelemetryProvider,
  getMpvStateSnapshot,
  getProxyStatsSnapshot,
  subscribeMpvTelemetry,
  useMpvDiscreteState,
  useMpvSelector,
  useMpvState,
  useProxyStats,
} from './telemetryStore';
import { ToastProvider, useToastActions, useToasts, type ToastItem } from './toastStore';
import { PlayerViewportProvider, useSetVideoCutout, useVideoCutout } from './viewportStore';

export {
  getMpvStateSnapshot,
  getProxyStatsSnapshot,
  subscribeMpvTelemetry,
  useDownloads,
  useMpvDiscreteState,
  useMpvSelector,
  useMpvState,
  useProxyStats,
  useSetVideoCutout,
  useToastActions,
  useToasts,
  useVideoCutout,
};
export type { ToastItem };

interface HistoryEntry {
  id: string;
  route: AppRoute;
  scrollY: number;
}

const MAX_HISTORY_ENTRIES = 40;
const MAX_SESSION_CACHE = 16;
const MAX_DANMAKU_CACHE = 24;
const MAX_PAGE_SNAPSHOTS = 10;

let historySeq = 1;
const makeEntryId = () => `nav-${historySeq++}`;

function getInitialRoute(): AppRoute {
  if (typeof window === 'undefined') return { name: 'home' };
  if (window.location.hash) {
    return parseRoute(window.location.hash);
  }
  return { name: 'home' };
}

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
    else break;
  }
}

export interface ActivePlayMetaState {
  sessionId: string;
  meta: PlayContextMeta;
  quality: string;
  lineId?: string;
}

export interface AppContextValue {
  settings: AppSettings;
  settingsLoaded: boolean;
  updateSettings: (next: AppSettings, silent?: boolean) => Promise<void>;
  syncSettingsState: (next: AppSettings) => void;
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
  groupedPlayRecords: PlayRecordGroup[];
  refreshPlayRecords: () => Promise<void>;
  persistPlayRecord: (record: PlayRecord, opts?: { refresh?: boolean }) => Promise<void>;
  favorites: FavoriteItem[];
  favoriteKeys: Set<string>;
  refreshFavorites: () => Promise<void>;
  toggleFavorite: (item: FavoriteItemInput) => Promise<boolean>;
  getUnifiedSession: (sessionId: string) => UnifiedPlaySession | undefined;
  putUnifiedSession: (session: UnifiedPlaySession) => void;
  getDanmakuCache: (key: string) => DanmakuLoadedInfo | null;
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
  setVideoCutout: (rect: VideoCutoutRect | null) => void;
  playBackdropUrl: string;
  setPlayBackdropUrl: (url: string) => void;
  hideNavigation: boolean;
  setHideNavigation: (hide: boolean) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  reportGlobalError: (message: string) => void;
}

export interface CardEnvValue {
  rateBadgeStyle: RateBadgeStyle;
  navigate: (next: AppRoute) => void;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const AppContext = createContext<AppContextValue | null>(null);
const CardEnvContext = createContext<CardEnvValue>({
  rateBadgeStyle: 'flag',
  navigate: () => {},
  showToast: () => {},
});

export function useCardEnv(): CardEnvValue {
  return useContext(CardEnvContext);
}

const AppInnerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { showToast } = useToastActions();
  const setVideoCutout = useSetVideoCutout();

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
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => getSidebarCollapsed());
  const [quickPlayOpen, setQuickPlayOpen] = useState(false);
  const [notificationPanelOpen, setNotificationPanelOpen] = useState(false);
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);
  const [mpvDetect, setMpvDetect] = useState<MpvDetectInfo | null>(null);
  const [proxyPort, setProxyPort] = useState<number>(0);
  const [playRecords, setPlayRecords] = useState<PlayRecord[]>([]);
  const [simplifiedTitleMap, setSimplifiedTitleMap] = useState<Map<string, string>>(
    () => new Map()
  );
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [activePlayMeta, setActivePlayMeta] = useState<ActivePlayMetaState | null>(null);
  const [playBackdropUrl, setPlayBackdropUrl] = useState<string>('');
  const [hideNavigation, setHideNavigation] = useState<boolean>(false);
  const [recommendScriptCount, setRecommendScriptCount] = useState<number>(0);

  const snapshotMapRef = useRef<Map<string, unknown>>(new Map());
  const sessionMapRef = useRef<Map<string, UnifiedPlaySession>>(new Map());
  const danmakuMapRef = useRef<Map<string, DanmakuLoadedInfo>>(new Map());
  const mpvStateRef = useRef<MpvState>(DEFAULT_MPV_STATE);
  const lastWrittenHashRef = useRef<string>('');
  const pendingScrollRestoreRef = useRef<number | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const activePlayMetaRef = useRef(activePlayMeta);
  activePlayMetaRef.current = activePlayMeta;
  const playRecordsRef = useRef(playRecords);
  playRecordsRef.current = playRecords;
  const simplifiedTitleMapRef = useRef<Map<string, string>>(simplifiedTitleMap);
  simplifiedTitleMapRef.current = simplifiedTitleMap;

  const currentEntry = navState.stack[navState.index] || navState.stack[0];
  const route = currentEntry.route;
  const routeEntryId = currentEntry.id;
  const navigationAction = navState.action;
  const canGoBack = navState.index > 0;
  const canGoForward = navState.index < navState.stack.length - 1;

  const handleProxyPortChange = useCallback((port: number) => {
    setProxyPort((prev) => (prev === port ? prev : port));
  }, []);

  const reportGlobalError = useCallback((message: string) => {
    triggerGlobalError(message);
  }, []);

  const savePageSnapshot = useCallback(<T,>(key: string, data: T) => {
    setBoundedMapEntry(snapshotMapRef.current, key, data, MAX_PAGE_SNAPSHOTS);
  }, []);

  const getPageSnapshot = useCallback(<T,>(key: string): T | undefined => {
    return snapshotMapRef.current.get(key) as T | undefined;
  }, []);

  const clearPageSnapshot = useCallback((key: string) => {
    snapshotMapRef.current.delete(key);
  }, []);

  const getUnifiedSession = useCallback((sessionId: string): UnifiedPlaySession | undefined => {
    return sessionMapRef.current.get(sessionId);
  }, []);

  const putUnifiedSession = useCallback((session: UnifiedPlaySession) => {
    setBoundedMapEntry(sessionMapRef.current, session.id, session, MAX_SESSION_CACHE);
  }, []);

  const getDanmakuCache = useCallback((key: string): DanmakuLoadedInfo | null => {
    return danmakuMapRef.current.get(key) ?? null;
  }, []);

  const putDanmakuCache = useCallback((key: string, info: DanmakuLoadedInfo | null) => {
    if (!info) {
      danmakuMapRef.current.delete(key);
      return;
    }
    setBoundedMapEntry(danmakuMapRef.current, key, info, MAX_DANMAKU_CACHE);
  }, []);

  // Apply Tailwind dark class, runtime CSS theme variables, and idle WebView background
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
    return subscribeTauriEvent<{ title?: string }>('notification:new', (payload) => {
      void refreshUnreadNotifications();
      if (payload?.title) {
        showToast(`新通知：${payload.title}`, 'info');
      }
    });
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
    persistSidebarCollapsed(v);
  }, []);

  const refreshPlayRecords = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const limit = Math.max(200, settingsRef.current.site.maxPlayRecords || 200);
      const list = await api.listPlayRecords(limit);
      setPlayRecords(list);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (playRecords.length === 0) return;
    let cancelled = false;
    const texts: Array<string | null | undefined> = [];
    for (const r of playRecords) {
      if (r.origin !== 'live') {
        texts.push(r.title, r.searchTitle);
        if (r.totalEpisodes <= 1) texts.push(r.episodeName);
      }
    }
    void buildSimplifiedTitleLookup(texts).then((lookup) => {
      if (cancelled || lookup.size === 0) return;
      setSimplifiedTitleMap((prev) => {
        let changed = false;
        for (const [k, v] of lookup) {
          if (prev.get(k) !== v) {
            changed = true;
            break;
          }
        }
        if (!changed) return prev;
        const next = new Map(prev);
        for (const [k, v] of lookup) next.set(k, v);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [playRecords]);

  const groupedPlayRecords = useMemo(
    () => groupPlayRecords(playRecords, simplifiedTitleMap),
    [playRecords, simplifiedTitleMap]
  );

  const persistPlayRecord = useCallback(
    async (record: PlayRecord, opts?: { refresh?: boolean }) => {
      if (!isTauriRuntime()) return;
      let lookup: ReadonlyMap<string, string> = simplifiedTitleMapRef.current;
      const currentList = playRecordsRef.current;
      if (record.origin !== 'live' && currentList.length > 0) {
        const fast = findSupersededPlayRecords(record, currentList, lookup);
        if (
          fast.supersededIds.length === 0 &&
          /[\u4e00-\u9fff]/.test(`${record.title}${record.searchTitle}`)
        ) {
          const extra = await buildSimplifiedTitleLookup([
            record.title,
            record.searchTitle,
            record.totalEpisodes <= 1 ? record.episodeName : undefined,
            ...currentList.flatMap((r) =>
              r.origin !== 'live' ? [r.title, r.searchTitle] : []
            ),
          ]);
          if (extra.size > 0) {
            const merged = new Map(lookup);
            for (const [k, v] of extra) merged.set(k, v);
            lookup = merged;
            simplifiedTitleMapRef.current = merged;
          }
        }
      }
      const { mergedRecord, supersededIds } = findSupersededPlayRecords(
        record,
        currentList,
        lookup
      );
      await api.savePlayRecord(mergedRecord);
      if (supersededIds.length > 0) {
        await api.deletePlayRecords(supersededIds).catch(() => {});
      }
      const supersededSet = new Set(supersededIds);
      const remaining = playRecordsRef.current.filter(
        (r) => r.id !== mergedRecord.id && !supersededSet.has(r.id)
      );
      playRecordsRef.current = [mergedRecord, ...remaining];
      if (opts?.refresh) {
        await refreshPlayRecords();
      }
    },
    [refreshPlayRecords]
  );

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

  // Initial load + low-frequency `sources:changed` listener
  useEffect(() => {
    if (!isTauriRuntime()) {
      setSettingsLoaded(true);
      return;
    }

    (async () => {
      try {
        const [s, rec, fav, det, recScripts] = await Promise.all([
          api.getSettings(),
          api.listPlayRecords(200),
          api.listFavorites(),
          api.mpvDetect(),
          api.scriptsListRecommendSources().catch(() => []),
        ]);
        setSettings(mergeWithDefaultSettings(s));
        setPlayRecords(rec);
        setFavorites(fav);
        setMpvDetect(det);
        setRecommendScriptCount(recScripts.length);
      } catch (e) {
        const msg = getErrorMessage(e, '初始化数据失败');
        showToast(msg, 'error');
        triggerGlobalError(msg);
      } finally {
        setSettingsLoaded(true);
      }
    })();

    return subscribeTauriEvent('sources:changed', () => {
      void refreshSourceMeta();
    });
  }, [refreshSourceMeta, showToast]);

  // Periodically persist playback progress to SQLite for all UnifiedPlaySessions (Quark, Netdisk, VOD, Duanju)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = window.setInterval(() => {
      const st = mpvStateRef.current;
      if (!st.running || !st.sessionId || st.episodeIndex == null || st.timePos < 1) return;

      const session = sessionMapRef.current.get(st.sessionId);
      if (!session) return;
      if (session.origin === 'live' && !settingsRef.current.site.saveLivePlayRecords) {
        return;
      }

      const active = activePlayMetaRef.current;
      const lineId = active?.sessionId === st.sessionId ? active.lineId : session.activeLineId;
      const meta = active?.sessionId === st.sessionId ? active.meta : undefined;
      const existingRec = playRecordsRef.current.find((r) => r.id === session.id);

      const record = buildSessionPlayRecord({
        session,
        episodeIndex: st.episodeIndex,
        positionSec: st.timePos,
        durationSec: st.duration,
        lineId,
        quality: active?.sessionId === st.sessionId ? active.quality : undefined,
        meta,
        existingRecord: existingRec,
      });

      void persistPlayRecord(record).catch(() => {});
    }, 12000);
    return () => window.clearInterval(timer);
  }, [persistPlayRecord]);

  const syncSettingsState = useCallback((next: AppSettings) => {
    setSettings(mergeWithDefaultSettings(next));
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

  // Reset embedded cutout & fullscreen navigation lock whenever leaving embedded player routes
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
  }, [route.name, refreshPlayRecords, setVideoCutout]);

  const getPlayRecordsWithLiveMpv = useCallback((): PlayRecord[] => {
    const base = playRecordsRef.current;
    const st = mpvStateRef.current;
    if (!st.running || !st.sessionId || st.episodeIndex == null || st.timePos < 5) {
      return base;
    }
    const liveSess = sessionMapRef.current.get(st.sessionId);
    if (!liveSess || liveSess.origin === 'live') return base;
    const active = activePlayMetaRef.current;
    const lineId = active?.sessionId === st.sessionId ? active.lineId : liveSess.activeLineId;
    const liveMeta = active?.sessionId === st.sessionId ? active.meta : undefined;
    const existingRec = base.find((r) => r.id === liveSess.id);
    const snapshot = buildSessionPlayRecord({
      session: liveSess,
      episodeIndex: st.episodeIndex,
      positionSec: st.timePos,
      durationSec: st.duration,
      lineId,
      quality: active?.sessionId === st.sessionId ? active.quality : undefined,
      meta: liveMeta,
      existingRecord: existingRec,
    });
    const idx = base.findIndex((r) => r.id === snapshot.id);
    if (idx < 0) return [snapshot, ...base];
    const next = base.slice();
    next[idx] = snapshot;
    return next;
  }, []);

  const enrichNetdiskMetaWithSimplifiedSync = useCallback(
    async (
      unified: UnifiedPlaySession,
      meta?: PlayContextMeta
    ): Promise<PlayContextMeta | undefined> => {
      if (unified.origin === 'live') return meta;
      if (
        (meta?.initialPositionSec != null && meta.initialPositionSec >= 5) ||
        (meta?.initialEpisodeIndex != null && meta.initialEpisodeIndex > 0)
      ) {
        return meta;
      }
      const records = getPlayRecordsWithLiveMpv();
      if (records.length === 0) return meta;
      const fast = resolveSyncedResumeState({ session: unified, meta, records });
      if (fast) return meta;

      const activeEps = getActiveEpisodes(unified, meta?.initialLineId || unified.activeLineId);
      const texts: Array<string | null | undefined> = [
        meta?.title,
        meta?.searchTitle,
        unified.title,
        unified.searchTitle,
        ...(activeEps.length === 1 ? [activeEps[0]?.displayTitle, activeEps[0]?.name] : []),
      ];
      for (const r of records) {
        if (r.origin !== 'live') {
          texts.push(r.title, r.searchTitle);
        }
      }
      const simplifiedLookup = await buildSimplifiedTitleLookup(texts);
      if (simplifiedLookup.size === 0) return meta;
      const synced = resolveSyncedResumeState({
        session: unified,
        meta,
        records,
        simplifiedLookup,
      });
      if (!synced) return meta;
      const src = synced.matchedRecord;
      return {
        ...meta,
        poster: meta?.poster || src.poster || '',
        backdrop: meta?.backdrop || src.backdrop || '',
        year: meta?.year || src.year || '',
        tmdbId: meta?.tmdbId ?? src.tmdbId ?? null,
        mediaType: meta?.mediaType ?? src.mediaType ?? null,
        initialLineId: synced.lineId,
        initialEpisodeIndex: synced.episodeIndex,
        initialPositionSec: synced.positionSec,
        initialDurationSec: synced.durationSec > 1 ? synced.durationSec : undefined,
        inheritedProgressJson: JSON.stringify(synced.episodeProgressMap),
        syncedProgressLabel: synced.isCrossSource && synced.label ? synced.label : undefined,
      };
    },
    [getPlayRecordsWithLiveMpv]
  );

  const openUnifiedAndPlay = useCallback(
    (session: UnifiedPlaySession, meta?: PlayContextMeta) => {
      putUnifiedSession(session);
      const preferredLineId =
        meta?.initialLineId ||
        (meta?.preferredLineName
          ? session.lines.find((l) => l.name === meta.preferredLineName)?.id
          : undefined) ||
        session.activeLineId;
      const activeEps = getActiveEpisodes(session, preferredLineId);

      const hasExplicitResume =
        (meta?.initialPositionSec != null && meta.initialPositionSec >= 5) ||
        (meta?.initialEpisodeIndex != null && meta.initialEpisodeIndex > 0);
      const records = session.origin !== 'live' ? getPlayRecordsWithLiveMpv() : [];
      const synced =
        !hasExplicitResume && session.origin !== 'live'
          ? resolveSyncedResumeState({
              session,
              meta,
              records,
              lineId: preferredLineId,
            })
          : null;

      let initialEpisodeIndex = hasExplicitResume
        ? meta?.initialEpisodeIndex
        : (synced?.episodeIndex ?? meta?.initialEpisodeIndex);
      if (hasExplicitResume && initialEpisodeIndex != null && meta?.initialEpisodeNumber != null) {
        initialEpisodeIndex = findEpisodeIndexInList(activeEps, {
          episodeNumber: meta.initialEpisodeNumber,
          seasonNumber: meta.initialSeasonNumber,
          fallbackIndex: initialEpisodeIndex,
        });
      } else if (initialEpisodeIndex != null && activeEps.length > 0) {
        initialEpisodeIndex = Math.min(Math.max(0, initialEpisodeIndex), activeEps.length - 1);
      }

      const matchedRec = synced?.matchedRecord;
      const resolvedLineId = synced?.lineId || preferredLineId;
      const initialPositionSec = hasExplicitResume
        ? meta?.initialPositionSec
        : (synced?.positionSec ?? meta?.initialPositionSec);
      const initialDurationSec =
        meta?.initialDurationSec != null
          ? meta.initialDurationSec
          : synced && synced.durationSec > 1
            ? synced.durationSec
            : undefined;
      const inheritedProgressJson =
        meta?.inheritedProgressJson ||
        (synced && Object.keys(synced.episodeProgressMap).length > 0
          ? JSON.stringify(synced.episodeProgressMap)
          : undefined);
      const syncedProgressLabel =
        meta?.syncedProgressLabel ||
        (synced?.isCrossSource && synced.label ? synced.label : undefined);

      navigate({
        name: 'play',
        sessionId: session.id,
        session,
        meta: {
          title: meta?.title || session.title,
          poster: meta?.poster || session.poster || matchedRec?.poster || '',
          backdrop: meta?.backdrop || session.backdrop || matchedRec?.backdrop || '',
          year: meta?.year || session.year || matchedRec?.year || '',
          overview: meta?.overview || session.overview,
          tmdbId: meta?.tmdbId ?? session.tmdbId ?? matchedRec?.tmdbId ?? null,
          mediaType: meta?.mediaType ?? session.mediaType ?? matchedRec?.mediaType ?? null,
          voteAverage: meta?.voteAverage ?? session.voteAverage,
          initialEpisodeIndex,
          initialPositionSec,
          initialDurationSec,
          initialLineId: resolvedLineId,
          preferredLineName: meta?.preferredLineName,
          inheritedProgressJson,
          syncedProgressLabel,
          sourceKind: session.sourceKind,
          sourceName: session.sourceName,
          sourceKey: session.sourceKey,
          searchTitle: meta?.searchTitle || session.searchTitle || session.title,
          autoStart: meta?.autoStart ?? true,
        },
      });
    },
    [getPlayRecordsWithLiveMpv, navigate, putUnifiedSession]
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
        const baseMeta: PlayContextMeta = {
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
        };
        const enrichedMeta = await enrichNetdiskMetaWithSimplifiedSync(session, baseMeta);
        openUnifiedAndPlay(session, enrichedMeta ?? baseMeta);
      } catch (e) {
        showToast(getErrorMessage(e, `获取「${item.title}」详情失败`), 'error');
      } finally {
        finishTopProgress();
      }
    },
    [enrichNetdiskMetaWithSimplifiedSync, openUnifiedAndPlay, showToast]
  );

  const openDuanjuAndPlay = useCallback(
    async (item: CmsVideoItem, initialEpisodeIndex = 0) => {
      if (isDuanjuVerticalDisabled()) {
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
        if (!session.lines.some((l) => l.episodes.length > 0)) {
          showToast(`「${item.title}」暂无可播放剧集`, 'info');
          return;
        }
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
        showToast(getErrorMessage(e, `获取短剧「${item.title}」详情失败`), 'error');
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
      const clean = params.url.trim();
      if (!clean) {
        showToast('请输入有效的视频链接或本地路径', 'error');
        return;
      }
      const session = buildDirectPlaySession({ ...params, url: clean });
      openUnifiedAndPlay(session, {
        ...params.meta,
        title: params.title || params.meta?.title || session.title,
        sourceKind: session.sourceKind,
        sourceName: session.sourceName,
        autoStart: params.meta?.autoStart ?? true,
      });
    },
    [enrichNetdiskMetaWithSimplifiedSync, openUnifiedAndPlay, showToast]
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
        const unified = await api.quarkOpenShareUnified(shareUrl, passcode, meta?.title);
        const enrichedMeta = await enrichNetdiskMetaWithSimplifiedSync(unified, meta);
        openUnifiedAndPlay(unified, {
          ...enrichedMeta,
          title: enrichedMeta?.title || unified.title,
          autoStart: enrichedMeta?.autoStart ?? true,
        });
      } catch (e) {
        showToast(getErrorMessage(e, '解析夸克分享链接失败'), 'error');
        throw e;
      } finally {
        finishTopProgress();
      }
    },
    [enrichNetdiskMetaWithSimplifiedSync, navigate, openUnifiedAndPlay, settings.quark.cookie, showToast]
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
        const enrichedMeta = await enrichNetdiskMetaWithSimplifiedSync(unified, meta);
        openUnifiedAndPlay(unified, {
          ...enrichedMeta,
          title: enrichedMeta?.title || unified.title,
          sourceKind: unified.sourceKind,
          sourceName: unified.sourceName,
          sourceKey: unified.sourceKey,
          autoStart: enrichedMeta?.autoStart ?? true,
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
    [enrichNetdiskMetaWithSimplifiedSync, navigate, openQuarkAndPlay, openUnifiedAndPlay, showToast]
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
        initialDurationSec: rec.durationSec > 1 ? rec.durationSec : undefined,
        preferredLineName: rec.line || undefined,
        inheritedProgressJson:
          rec.episodeProgressJson && rec.episodeProgressJson !== '{}'
            ? rec.episodeProgressJson
            : undefined,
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
      const cached = sessionMapRef.current.get(rec.id);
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
          if (rec.isDuanju && !isDuanjuVerticalDisabled() && rec.source === 'cms') {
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
    snapshotMapRef.current.clear();
    sessionMapRef.current.clear();
    danmakuMapRef.current.clear();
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
    async (act: {
      action: string;
      url?: string | null;
      query?: string | null;
      route?: string | null;
      title?: string | null;
    }) => {
      if (act.action === 'play' && act.url) {
        const nd = detectNetdiskLinkLocal(act.url);
        if (nd) {
          await openNetdiskAndPlay(
            nd.url,
            nd.passcode,
            { title: act.title || undefined, autoStart: true },
            nd.provider
          );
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
        const target = parseRoute(
          act.route.startsWith('#')
            ? act.route
            : `#${act.route.startsWith('/') ? '' : '/'}${act.route}`
        );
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
    async (item: FavoriteItemInput) => {
      const exists = favoriteKeys.has(item.key);
      if (exists) {
        await api.removeFavorite(item.key);
        await refreshFavorites();
        showToast(`已取消收藏「${item.title}」`, 'info');
        return false;
      }
      await api.saveFavorite({ ...item, addedAt: Math.floor(Date.now() / 1000) });
      await refreshFavorites();
      showToast(`已收藏「${item.title}」`, 'success');
      return true;
    },
    [favoriteKeys, refreshFavorites, showToast]
  );

  const value = useMemo<AppContextValue>(
    () => ({
      settings,
      settingsLoaded,
      updateSettings,
      syncSettingsState,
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
      proxyPort,
      playRecords,
      groupedPlayRecords,
      refreshPlayRecords,
      persistPlayRecord,
      favorites,
      favoriteKeys,
      refreshFavorites,
      toggleFavorite,
      getUnifiedSession,
      putUnifiedSession,
      getDanmakuCache,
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
      setVideoCutout,
      playBackdropUrl,
      setPlayBackdropUrl,
      hideNavigation,
      setHideNavigation,
      showToast,
      reportGlobalError,
    }),
    [
      settings,
      settingsLoaded,
      updateSettings,
      syncSettingsState,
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
      proxyPort,
      playRecords,
      groupedPlayRecords,
      refreshPlayRecords,
      persistPlayRecord,
      favorites,
      favoriteKeys,
      refreshFavorites,
      toggleFavorite,
      getUnifiedSession,
      putUnifiedSession,
      getDanmakuCache,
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
      setVideoCutout,
      playBackdropUrl,
      hideNavigation,
      showToast,
      reportGlobalError,
    ]
  );

  const rawBadgeStyle = settings.home?.rateBadgeStyle;
  const resolvedBadgeStyle: RateBadgeStyle =
    rawBadgeStyle === 'default' || rawBadgeStyle === 'medal' || rawBadgeStyle === 'flag'
      ? rawBadgeStyle
      : 'flag';

  const cardEnv = useMemo<CardEnvValue>(
    () => ({
      rateBadgeStyle: resolvedBadgeStyle,
      navigate,
      showToast,
    }),
    [resolvedBadgeStyle, navigate, showToast]
  );

  return (
    <AppContext.Provider value={value}>
      <CardEnvContext.Provider value={cardEnv}>
        <PlayerTelemetryProvider
          mpvStateRef={mpvStateRef}
          onProxyPortChange={handleProxyPortChange}
        >
          {children}
        </PlayerTelemetryProvider>
      </CardEnvContext.Provider>
    </AppContext.Provider>
  );
};

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ToastProvider>
    <PlayerViewportProvider>
      <DownloadStoreProvider>
        <AppInnerProvider>{children}</AppInnerProvider>
      </DownloadStoreProvider>
    </PlayerViewportProvider>
  </ToastProvider>
);

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
