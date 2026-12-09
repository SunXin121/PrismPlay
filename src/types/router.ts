import type { TmdbItem } from './discover';
import type { PlayContextMeta, UnifiedPlaySession } from './media';
import type { SettingsSectionId } from './settings';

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
