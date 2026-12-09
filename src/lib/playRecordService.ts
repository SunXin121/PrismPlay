import { getActiveEpisodes, getActiveLine, isQuarkSession } from '@/lib/session';
import type {
  EpisodeProgressEntry,
  PlayContextMeta,
  PlayRecord,
  UnifiedPlaySession,
} from '@/types';

/** Merge a single episode's playback position into a serialized `episode_progress_json` map. */
export function mergeEpisodeProgressJson(
  existingJson: string | undefined,
  episodeIndex: number,
  positionSec: number,
  durationSec: number
): string {
  let map: Record<string, EpisodeProgressEntry> = {};
  if (existingJson && existingJson !== '{}') {
    try {
      const parsed = JSON.parse(existingJson);
      if (parsed && typeof parsed === 'object') {
        map = parsed as Record<string, EpisodeProgressEntry>;
      }
    } catch {
      map = {};
    }
  }
  if (durationSec > 1) {
    map[String(episodeIndex)] = {
      positionSec: Math.round(Math.max(0, positionSec) * 10) / 10,
      durationSec: Math.round(Math.max(1, durationSec) * 10) / 10,
      updatedAt: Math.floor(Date.now() / 1000),
    };
  }
  return JSON.stringify(map);
}

/** Canonical `PlayRecord` builder for any `UnifiedPlaySession` (`PlayPage`, `DuanjuPlayPage`, background timer). */
export function buildSessionPlayRecord(params: {
  session: UnifiedPlaySession;
  episodeIndex: number;
  positionSec: number;
  durationSec: number;
  lineId?: string;
  quality?: string;
  meta?: PlayContextMeta;
  existingRecord?: PlayRecord;
  existingProgressMap?: Record<string, EpisodeProgressEntry>;
}): PlayRecord {
  const {
    session,
    episodeIndex,
    positionSec,
    durationSec,
    lineId,
    quality,
    meta,
    existingRecord,
    existingProgressMap,
  } = params;
  const line = getActiveLine(session, lineId);
  const episodes = getActiveEpisodes(session, lineId);
  const ep = episodes[episodeIndex];
  const isLive = session.origin === 'live';

  let episodeProgressJson = '{}';
  if (!isLive) {
    const baseJson = existingProgressMap
      ? JSON.stringify(existingProgressMap)
      : existingRecord?.episodeProgressJson;
    episodeProgressJson = mergeEpisodeProgressJson(
      baseJson,
      episodeIndex,
      positionSec,
      durationSec
    );
  }

  return {
    id: session.id,
    title: meta?.title || session.title,
    shareUrl: session.shareUrl || ep?.url || '',
    passcode: session.passcode || '',
    poster: meta?.poster || session.poster || '',
    backdrop: meta?.backdrop || session.backdrop || '',
    year: meta?.year || session.year || '',
    tmdbId: meta?.tmdbId ?? session.tmdbId ?? null,
    mediaType: meta?.mediaType ?? session.mediaType ?? null,
    episodeIndex,
    episodeName: ep?.displayTitle || ep?.name || `第 ${episodeIndex + 1} 集`,
    totalEpisodes: Math.max(1, episodes.length),
    positionSec: isLive ? 0 : Math.max(0, positionSec),
    durationSec: isLive ? 0 : Math.max(0, durationSec),
    quality: quality || (isQuarkSession(session) ? '原画' : '直链'),
    updatedAt: Math.floor(Date.now() / 1000),
    source: session.sourceKind,
    sourceName: session.sourceName,
    origin: session.origin,
    searchTitle: meta?.searchTitle || session.searchTitle || meta?.title || session.title,
    newEpisodes: existingRecord?.newEpisodes ?? 0,
    isAnime: session.isAnime,
    isDuanju: session.isDuanju,
    line: line && line.id !== 'default' ? line.name : '',
    episodeProgressJson,
  };
}

/** Canonical `PlayRecord` builder for IPTV (`LivePage`) and Web Live (`WebLivePage`) streams. */
export function buildLivePlayRecord(params: {
  id: string;
  title: string;
  streamUrl: string;
  poster?: string;
  lineName: string;
  totalLines?: number;
  qualityLabel?: string;
  sourceKind: 'live' | 'weblive';
  sourceName: string;
}): PlayRecord {
  return {
    id: params.id,
    title: params.title,
    shareUrl: params.streamUrl,
    passcode: '',
    poster: params.poster || '',
    backdrop: '',
    year: '',
    tmdbId: null,
    mediaType: null,
    episodeIndex: 0,
    episodeName: params.lineName,
    totalEpisodes: Math.max(1, params.totalLines ?? 1),
    positionSec: 0,
    durationSec: 0,
    quality: params.qualityLabel || '直播',
    updatedAt: Math.floor(Date.now() / 1000),
    source: params.sourceKind,
    sourceName: params.sourceName,
    origin: 'live',
    searchTitle: params.title,
    newEpisodes: 0,
    isAnime: false,
    isDuanju: false,
    line: params.lineName,
    episodeProgressJson: '{}',
  };
}
