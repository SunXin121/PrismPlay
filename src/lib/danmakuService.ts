import { api } from '@/lib/api';
import {
  buildMatchFileNames,
  cleanMediaTitle,
  pickBestDanmakuAnime,
  pickBestDanmakuEpisode,
} from '@/lib/danmakuMatch';
import type { DanmakuAnime, DanmakuEpisode, DanmakuLoadedInfo } from '@/types';

export interface AutoMatchDanmakuParams {
  mediaKey?: string;
  fileName: string;
  title: string;
  year?: string;
  season?: number | null;
  episode?: number | null;
  episodeIndex: number;
  totalFiles: number;
  isStale?: () => boolean;
}

export type AutoMatchDanmakuOutcome =
  | {
      kind: 'loaded';
      loaded: DanmakuLoadedInfo;
      animes?: DanmakuAnime[];
      selectedAnime?: DanmakuAnime;
      episodes?: DanmakuEpisode[];
    }
  | {
      kind: 'candidates';
      animes: DanmakuAnime[];
      selectedAnime: DanmakuAnime;
      episodes: DanmakuEpisode[];
    }
  | {
      kind: 'empty';
      lastError?: unknown;
    }
  | {
      kind: 'stale';
    };

/**
 * Canonical 3-stage Danmaku auto-match pipeline shared by `PlayPage` and `DanmakuPanel`:
 * 1. Remembered `danmaku_memory` anime mapping for `mediaKey`
 * 2. Title-aware `/api/v2/match` candidates
 * 3. Cleaned keyword `/api/v2/search/anime` + confident episode selection
 */
export async function autoMatchAndLoadDanmaku(
  params: AutoMatchDanmakuParams
): Promise<AutoMatchDanmakuOutcome> {
  const {
    mediaKey,
    fileName,
    title,
    year,
    season,
    episode,
    episodeIndex,
    totalFiles,
    isStale = () => false,
  } = params;

  const loadSelected = async (
    episodeId: number,
    animeId: number | null,
    animeTitle: string,
    episodeTitle: string
  ): Promise<DanmakuLoadedInfo | null> => {
    if (isStale()) return null;
    const loaded = await api.danmakuLoadToMpv({
      episodeId,
      animeId,
      animeTitle,
      episodeTitle,
      applyToMpv: true,
      visible: true,
      mediaKey,
    });
    if (isStale()) return null;
    return loaded;
  };

  let lastError: unknown = undefined;

  // Stage 1: Remembered anime mapping for this mediaKey
  if (mediaKey) {
    const memory = await api.danmakuGetMemory(mediaKey).catch(() => null);
    if (isStale()) return { kind: 'stale' };
    if (memory) {
      try {
        const epRes = await api.danmakuGetEpisodes(memory.animeId);
        if (isStale()) return { kind: 'stale' };
        const picked = pickBestDanmakuEpisode(
          epRes.episodes,
          episode,
          episodeIndex,
          totalFiles
        );
        if (picked) {
          const loaded = await loadSelected(
            picked.episodeId,
            memory.animeId,
            memory.animeTitle,
            picked.episodeTitle
          );
          if (!loaded) return { kind: 'stale' };
          return { kind: 'loaded', loaded, episodes: epRes.episodes };
        }
      } catch (e) {
        lastError = e;
      }
    }
  }

  // Stage 2: Title-aware `/api/v2/match`
  const titleSource = title || fileName;
  const candidates = buildMatchFileNames({
    fileName,
    title: titleSource,
    season,
    episode,
    episodeIndex,
    totalFiles,
  });
  for (const candidateName of candidates) {
    if (isStale()) return { kind: 'stale' };
    try {
      const matches = await api.danmakuMatch(candidateName);
      if (isStale()) return { kind: 'stale' };
      if (matches.length > 0) {
        const best = matches[0];
        const loaded = await loadSelected(
          best.episodeId,
          best.animeId,
          best.animeTitle,
          best.episodeTitle
        );
        if (!loaded) return { kind: 'stale' };
        return { kind: 'loaded', loaded };
      }
    } catch (e) {
      lastError = e;
    }
  }

  // Stage 3: Keyword search fallback
  const searchTitle = cleanMediaTitle(titleSource) || titleSource;
  if (searchTitle) {
    if (isStale()) return { kind: 'stale' };
    try {
      const animes = await api.danmakuSearch(searchTitle);
      if (isStale()) return { kind: 'stale' };
      if (animes.length > 0) {
        const confident = pickBestDanmakuAnime(animes, searchTitle, { year, totalFiles });
        const pickedAnime = confident || animes[0];
        const epRes = await api.danmakuGetEpisodes(pickedAnime.animeId);
        if (isStale()) return { kind: 'stale' };
        if (confident) {
          const targetEp = pickBestDanmakuEpisode(
            epRes.episodes,
            episode,
            episodeIndex,
            totalFiles
          );
          if (targetEp) {
            const loaded = await loadSelected(
              targetEp.episodeId,
              confident.animeId,
              confident.animeTitle,
              targetEp.episodeTitle
            );
            if (!loaded) return { kind: 'stale' };
            return {
              kind: 'loaded',
              loaded,
              animes,
              selectedAnime: confident,
              episodes: epRes.episodes,
            };
          }
        }
        return {
          kind: 'candidates',
          animes,
          selectedAnime: pickedAnime,
          episodes: epRes.episodes,
        };
      }
    } catch (e) {
      lastError = e;
    }
  }

  return { kind: 'empty', lastError };
}
