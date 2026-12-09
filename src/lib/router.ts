import type {
  AppRoute,
  DiscoverCategory,
  SearchTabId,
  SettingsSectionId,
} from '@/types';

const VALID_CATEGORIES = new Set<DiscoverCategory>(['movie', 'tv', 'anime', 'show', 'custom']);
const VALID_SETTINGS_TABS = new Set<SettingsSectionId>([
  'general',
  'tmdb',
  'sources',
  'quark',
  'pansou',
  'live',
  'danmaku',
  'appearance',
  'scheduler',
  'system',
]);

/** Serialize an `AppRoute` into a bookmarkable hash path + query string (`#/path?k=v`). */
export function serializeRoute(route: AppRoute): string {
  switch (route.name) {
    case 'home':
      return '#/';
    case 'discover': {
      const qs = new URLSearchParams({ category: route.category });
      if (route.view === 'schedule') qs.set('view', 'schedule');
      return `#/discover?${qs.toString()}`;
    }
    case 'search': {
      const qs = new URLSearchParams();
      if (route.query?.trim()) qs.set('q', route.query.trim());
      if (route.tab) qs.set('tab', route.tab);
      const s = qs.toString();
      return s ? `#/search?${s}` : '#/search';
    }
    case 'source-search':
      return '#/source-search';
    case 'advanced-recommendation':
      return route.source?.trim()
        ? `#/advanced-recommendation?source=${encodeURIComponent(route.source.trim())}`
        : '#/advanced-recommendation';
    case 'detail': {
      const qs = new URLSearchParams();
      qs.set('type', route.mediaType);
      if (route.id && route.id > 0) qs.set('id', String(route.id));
      if (route.doubanId) qs.set('doubanId', route.doubanId);
      if (route.bangumiId && route.bangumiId > 0) qs.set('bangumiId', String(route.bangumiId));
      if (route.title) qs.set('title', route.title);
      return `#/detail?${qs.toString()}`;
    }
    case 'play': {
      const qs = new URLSearchParams();
      qs.set('id', route.sessionId);
      if (route.meta?.title) qs.set('title', route.meta.title);
      if (route.meta?.initialEpisodeIndex != null && route.meta.initialEpisodeIndex > 0) {
        qs.set('ep', String(route.meta.initialEpisodeIndex));
      }
      if (route.meta?.initialLineId) qs.set('line', route.meta.initialLineId);
      if (route.meta?.sourceKind) qs.set('source', route.meta.sourceKind);
      if (route.meta?.sourceKey) qs.set('skey', route.meta.sourceKey);
      return `#/play?${qs.toString()}`;
    }
    case 'live': {
      const qs = new URLSearchParams();
      if (route.sourceKey) qs.set('source', route.sourceKey);
      if (route.channelKey) qs.set('channel', route.channelKey);
      const s = qs.toString();
      return s ? `#/live?${s}` : '#/live';
    }
    case 'web-live': {
      const qs = new URLSearchParams();
      if (route.platform) qs.set('platform', route.platform);
      if (route.roomId) qs.set('room', route.roomId);
      const s = qs.toString();
      return s ? `#/web-live?${s}` : '#/web-live';
    }
    case 'duanju':
      return route.sourceKey
        ? `#/duanju?source=${encodeURIComponent(route.sourceKey)}`
        : '#/duanju';
    case 'duanju-play': {
      const qs = new URLSearchParams({ source: route.sourceKey, id: route.itemId });
      if (route.title) qs.set('title', route.title);
      if (route.initialEpisodeIndex && route.initialEpisodeIndex > 0) {
        qs.set('ep', String(route.initialEpisodeIndex));
      }
      return `#/duanju/play?${qs.toString()}`;
    }
    case 'library':
      return route.tab ? `#/library?tab=${encodeURIComponent(route.tab)}` : '#/library';
    case 'downloads':
      return '#/downloads';
    case 'warning':
      return '#/warning';
    case 'settings':
      return route.tab ? `#/settings?tab=${encodeURIComponent(route.tab)}` : '#/settings';
  }
}

/** Parse a hash string (`#/discover?category=anime`) into a typed `AppRoute`. */
export function parseRoute(rawHash: string): AppRoute {
  const clean = (rawHash || '').replace(/^#/, '').trim();
  if (!clean || clean === '/') return { name: 'home' };

  const [rawPath, rawQuery = ''] = clean.split('?');
  const path = rawPath.replace(/\/+$/, '') || '/';
  const qs = new URLSearchParams(rawQuery);

  switch (path) {
    case '/':
      return { name: 'home' };
    case '/discover': {
      const cat = (qs.get('category') || 'movie') as DiscoverCategory;
      const view = qs.get('view') === 'schedule' ? 'schedule' : undefined;
      return {
        name: 'discover',
        category: VALID_CATEGORIES.has(cat) ? cat : 'movie',
        view,
      };
    }
    case '/search': {
      const tab = qs.get('tab');
      const parsedTab: SearchTabId | undefined =
        tab === 'pansou' || tab === 'sources' ? tab : undefined;
      return {
        name: 'search',
        query: qs.get('q') || undefined,
        tab: parsedTab,
      };
    }
    case '/source-search':
      return { name: 'source-search' };
    case '/advanced-recommendation':
      return {
        name: 'advanced-recommendation',
        source: qs.get('source') || undefined,
      };
    case '/detail': {
      const id = Number(qs.get('id'));
      const doubanId = qs.get('doubanId')?.trim() || undefined;
      const bangumiIdRaw = Number(qs.get('bangumiId'));
      const bangumiId =
        Number.isFinite(bangumiIdRaw) && bangumiIdRaw > 0 ? bangumiIdRaw : undefined;
      const title = qs.get('title')?.trim() || undefined;
      const mediaType = qs.get('type') === 'tv' ? 'tv' : 'movie';
      if ((Number.isFinite(id) && id > 0) || doubanId || bangumiId || title) {
        return {
          name: 'detail',
          mediaType,
          id: Number.isFinite(id) && id > 0 ? id : undefined,
          doubanId,
          bangumiId,
          title,
        };
      }
      return { name: 'home' };
    }
    case '/play': {
      const sessionId = qs.get('id')?.trim();
      if (!sessionId) return { name: 'home' };
      const epRaw = qs.get('ep');
      const ep = epRaw != null ? Number(epRaw) : undefined;
      return {
        name: 'play',
        sessionId,
        meta: {
          title: qs.get('title') || undefined,
          initialEpisodeIndex: ep != null && Number.isFinite(ep) && ep >= 0 ? ep : undefined,
          initialLineId: qs.get('line') || undefined,
          sourceKind: qs.get('source') || undefined,
          sourceKey: qs.get('skey') || undefined,
          autoStart: false,
        },
      };
    }
    case '/live':
      return {
        name: 'live',
        sourceKey: qs.get('source') || undefined,
        channelKey: qs.get('channel') || undefined,
      };
    case '/web-live':
      return {
        name: 'web-live',
        platform: qs.get('platform') || undefined,
        roomId: qs.get('room') || undefined,
      };
    case '/duanju':
      return {
        name: 'duanju',
        sourceKey: qs.get('source') || undefined,
      };
    case '/duanju/play': {
      const sourceKey = qs.get('source')?.trim() || '';
      const itemId = qs.get('id')?.trim() || '';
      if (!sourceKey || !itemId) return { name: 'duanju' };
      const epRaw = qs.get('ep');
      const ep = epRaw != null ? Number(epRaw) : undefined;
      return {
        name: 'duanju-play',
        sourceKey,
        itemId,
        title: qs.get('title') || undefined,
        initialEpisodeIndex: ep != null && Number.isFinite(ep) && ep >= 0 ? ep : undefined,
      };
    }
    case '/library': {
      const tab = qs.get('tab');
      return {
        name: 'library',
        tab: tab === 'history' ? 'history' : 'favorites',
      };
    }
    case '/downloads':
      return { name: 'downloads' };
    case '/warning':
      return { name: 'warning' };
    case '/settings': {
      const tab = qs.get('tab') as SettingsSectionId | null;
      return {
        name: 'settings',
        tab: tab && VALID_SETTINGS_TABS.has(tab) ? tab : 'general',
      };
    }
    default:
      return { name: 'home' };
  }
}

/** Stable snapshot storage key identifying a page's restorable UI state. */
export function getRouteSnapshotKey(route: AppRoute): string {
  switch (route.name) {
    case 'home':
      return 'home';
    case 'discover':
      return `discover:${route.category}`;
    case 'search':
      return 'search';
    case 'source-search':
      return 'source-search';
    case 'advanced-recommendation':
      return 'advanced-recommendation';
    case 'detail':
      return `detail:${route.mediaType}:${route.id ?? ''}:${route.doubanId ?? ''}:${route.bangumiId ?? ''}:${route.title ?? ''}`;
    case 'play':
      return `play:${route.sessionId}`;
    case 'live':
      return 'live';
    case 'web-live':
      return 'web-live';
    case 'duanju':
      return 'duanju';
    case 'duanju-play':
      return `duanju-play:${route.sourceKey}:${route.itemId}`;
    case 'library':
      return 'library';
    case 'downloads':
      return 'downloads';
    case 'warning':
      return 'warning';
    case 'settings':
      return 'settings';
  }
}

/** Parse a `NotificationRecord.linkJson` payload into a validated `AppRoute` without unsafe casts. */
export function parseNotificationLink(rawJson?: string | null): AppRoute | null {
  if (!rawJson?.trim()) return null;
  try {
    const link = JSON.parse(rawJson) as {
      route?: string;
      tab?: string;
      query?: string;
    };
    if (!link?.route) return null;
    if (link.route.startsWith('#') || link.route.startsWith('/')) {
      return parseRoute(link.route.startsWith('#') ? link.route : `#${link.route}`);
    }
    switch (link.route) {
      case 'library':
        return {
          name: 'library',
          tab: link.tab === 'history' ? 'history' : 'favorites',
        };
      case 'settings': {
        const tab = link.tab as SettingsSectionId | undefined;
        return {
          name: 'settings',
          tab: tab && VALID_SETTINGS_TABS.has(tab) ? tab : 'general',
        };
      }
      case 'search':
        return link.query
          ? { name: 'search', query: link.query, tab: 'sources' }
          : { name: 'search' };
      case 'downloads':
        return { name: 'downloads' };
      default:
        return parseRoute(`#/${link.route}`);
    }
  } catch {
    return null;
  }
}

// ─── Global Progress Bar & Error Event Bus (MoonTVPlus pattern) ──────────────

export function startTopProgress(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('prism:progress', { detail: { action: 'start' } }));
  }
}

export function finishTopProgress(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('prism:progress', { detail: { action: 'done' } }));
  }
}

export function triggerGlobalError(message: string): void {
  const text = (message || '').trim();
  if (!text || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('globalError', { detail: { message: text } }));
}
