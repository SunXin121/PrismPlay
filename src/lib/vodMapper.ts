import { buildLocalProxyImageUrl } from '@/lib/api';
import type {
  AppRoute,
  CmsVideoItem,
  FavoriteItem,
  FavoriteItemInput,
  MediaHttpHeaders,
  MediaProxyMode,
  PlayContextMeta,
} from '@/types';

/** Build canonical composite favorite/session key (`${source}+${id}`) for a VOD item. */
export function getCmsFavoriteKey(item: Pick<CmsVideoItem, 'source' | 'id'>): string {
  return `${item.source}+${item.id}`;
}

/** Build local proxy fallback poster URL when poster is a remote image and local proxy is running. */
export function buildCmsFallbackPosterUrl(
  poster: string | undefined | null,
  proxyPort: number,
  sourceKey?: string
): string | undefined {
  if (
    !poster ||
    !proxyPort ||
    poster.startsWith('http://127.0.0.1:') ||
    poster.startsWith('http://localhost:')
  ) {
    return undefined;
  }
  return buildLocalProxyImageUrl(poster, proxyPort, sourceKey);
}

/** Convert a `CmsVideoItem` into a canonical `FavoriteItemInput` across all VOD/Search/Duanju/Recommend pages. */
export function cmsItemToFavoriteInput(
  item: CmsVideoItem,
  overrides?: Partial<FavoriteItemInput>
): FavoriteItemInput {
  const kind = item.sourceKind || 'cms';
  return {
    key: getCmsFavoriteKey(item),
    itemType: kind,
    title: item.title,
    poster: item.poster,
    year: item.year,
    voteAverage: item.rating || 0,
    totalEpisodes: item.episodeCount || 1,
    source: kind,
    sourceName: item.sourceName,
    origin: 'vod',
    searchTitle: item.title,
    vodRemarks: item.vodRemarks,
    ...overrides,
  };
}

export interface FavoriteRouterActions {
  navigate: (route: AppRoute) => void;
  openSourceItemAndPlay: (item: CmsVideoItem) => Promise<void>;
  openQuarkAndPlay: (shareUrl: string, passcode?: string, meta?: PlayContextMeta) => Promise<void>;
  openNetdiskAndPlay: (
    shareUrl: string,
    passcode?: string,
    meta?: PlayContextMeta,
    providerHint?: string
  ) => Promise<void>;
  openDirectUrlAndPlay: (params: {
    url: string;
    title?: string;
    headers?: MediaHttpHeaders | null;
    proxyMode?: MediaProxyMode;
    isLive?: boolean;
    sourceKind?: string;
    sourceName?: string;
    meta?: PlayContextMeta;
  }) => void;
}

/**
 * Canonical click router for `FavoriteItem` cards, eliminating the 65-line duplicate
 * conditional routing blocks across `HomePage` and `LibraryPage`.
 */
export function routeFavoriteItem(fav: FavoriteItem, actions: FavoriteRouterActions): void {
  const isDoubanFav = fav.itemType === 'douban' || fav.key.startsWith('douban:');
  const isBangumiFav = fav.itemType === 'bangumi' || fav.key.startsWith('bgm:');
  const plusIdx = fav.key.indexOf('+');
  const isCompositeSource =
    plusIdx > 0 &&
    !isDoubanFav &&
    !isBangumiFav &&
    fav.itemType !== 'tmdb' &&
    fav.itemType !== 'quark' &&
    !fav.itemType.startsWith('netdisk:');

  if (isCompositeSource) {
    const sourceKey = fav.key.slice(0, plusIdx);
    const itemId = fav.key.slice(plusIdx + 1);
    void actions.openSourceItemAndPlay({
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
    return;
  }

  const meta: PlayContextMeta = {
    title: fav.title,
    poster: fav.poster,
    year: fav.year,
    tmdbId: fav.tmdbId,
    mediaType: fav.mediaType,
  };

  if (fav.itemType === 'quark' && fav.shareUrl) {
    void actions.openQuarkAndPlay(fav.shareUrl, fav.passcode || '', meta);
    return;
  }

  const netdiskHint = fav.itemType.startsWith('netdisk:')
    ? fav.itemType
    : fav.source?.startsWith('netdisk:')
      ? fav.source
      : null;

  if (netdiskHint && fav.shareUrl) {
    void actions.openNetdiskAndPlay(fav.shareUrl, fav.passcode || '', meta, netdiskHint);
    return;
  }

  if (isDoubanFav) {
    const doubanId = fav.key.replace(/^douban:/, '').trim();
    actions.navigate({
      name: 'detail',
      mediaType: fav.mediaType === 'tv' ? 'tv' : 'movie',
      doubanId: doubanId || undefined,
      title: fav.title,
      seed: {
        title: fav.title,
        posterPath: fav.poster,
        posterUrl: fav.poster,
        releaseDate: fav.year,
        year: fav.year,
        voteAverage: fav.voteAverage,
      },
    });
    return;
  }

  if (isBangumiFav) {
    const bgmId = Number(fav.key.replace(/^bgm:/, ''));
    actions.navigate({
      name: 'detail',
      mediaType: 'tv',
      bangumiId: Number.isFinite(bgmId) && bgmId > 0 ? bgmId : undefined,
      title: fav.title,
      seed: {
        title: fav.title,
        posterPath: fav.poster,
        posterUrl: fav.poster,
        releaseDate: fav.year,
        year: fav.year,
        voteAverage: fav.voteAverage,
      },
    });
    return;
  }

  if (fav.tmdbId && fav.itemType === 'tmdb') {
    actions.navigate({
      name: 'detail',
      mediaType: fav.mediaType === 'tv' ? 'tv' : 'movie',
      id: fav.tmdbId,
    });
    return;
  }

  if (fav.shareUrl) {
    actions.openDirectUrlAndPlay({
      url: fav.shareUrl,
      title: fav.title,
      isLive: fav.origin === 'live',
      sourceKind: fav.source || fav.itemType,
      sourceName: fav.sourceName || undefined,
      meta,
    });
    return;
  }

  actions.navigate({
    name: 'detail',
    mediaType: fav.mediaType === 'tv' ? 'tv' : 'movie',
    title: fav.title,
  });
}
