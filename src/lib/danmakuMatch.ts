import { stripDanmakuSource } from '@/lib/format';
import type { DanmakuAnime, DanmakuEpisode } from '@/types';

const VIDEO_EXT_RE = /\.(mp4|mkv|avi|mov|flv|wmv|webm|ts|m2ts|m4v|rmvb|mpg|mpeg|iso)$/i;
const TECH_TAIL_RE =
  /(?:^|[\s._\-])(2160p|4k|uhd|1080p|1080i|720p|480p|hdr10\+?|hdr|dv|dovi|dolby|remux|bluray|blu-ray|bdrip|web-dl|webdl|webrip|hdtv|hevc|x265|h\.?265|x264|h\.?264|av1|10bit|60fps|120fps|atmos|truehd|dts(?:-hd)?|aac|flac|高码率?|杜比视界|杜比|全景声|全\d+集|更新至\d+集?|国粤双语|国语|粤语|双语|多音轨|中英?双?字|特效字幕|简繁|内封|内嵌|无删减|未删减|导演剪辑版|加长版|臻彩|高帧率)(?:[\s._\-].*)?$/i;

export function cleanMediaTitle(raw?: string | null): string {
  if (!raw) return '';
  let s = stripDanmakuSource(raw).replace(VIDEO_EXT_RE, '');
  s = s.replace(/[\[\(（][^\]\)）]*[\]\)）]/g, ' ');
  s = s.replace(/\bfrom\s+[a-z0-9._-]+$/i, '');
  s = s.replace(TECH_TAIL_RE, '');
  s = s.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.startsWith('夸克分享 ')) return '';
  return s;
}

function normalizeForMatch(raw: string): string {
  return stripDanmakuSource(raw)
    .replace(/\bfrom\s+[a-z0-9._-]+$/i, '')
    .replace(/[\(\[（【](?:19|20)\d{2}[\)\]）】]/g, '')
    .replace(/[\s\-_.:：·•,，!！?？'"“”‘’()（）\[\]【】《》/\\|]+/g, '')
    .toLowerCase();
}

function fileNameHasMeaningfulTitle(fileName: string): boolean {
  const stem = fileName.replace(VIDEO_EXT_RE, '');
  const stripped = stem
    .replace(/[\[\(【（][^\]\)】）]*[\]\)】）]/g, ' ')
    .replace(/\bS\d{1,2}E\d{1,4}\b/gi, ' ')
    .replace(/\b(?:EP?|SP|OVA|OAD)\s*\d{1,4}\b/gi, ' ')
    .replace(/第\s*\d{1,4}\s*[集话話季期部]/g, ' ')
    .replace(
      /\b(2160p|4k|uhd|1080p|1080i|720p|480p|hdr10\+?|hdr|dv|dovi|remux|bluray|web-dl|webdl|webrip|hevc|x265|h265|x264|h264|av1|10bit|60fps|120fps|aac|dts|atmos|sdr|hq|hd|bd|mp4|mkv|cd\d+|disc\d+|part\d+)\b/gi,
      ' '
    )
    .replace(/(?:高码率?|杜比视界|杜比|全景声|国粤双语|国语|粤语|双语|中英?双?字|简繁|原盘|正片|预告|花絮|特典|臻彩|高帧率|无删减)/g, ' ')
    .replace(/[\s\-_.,+~()（）\[\]【】0-9]+/g, '');
  return stripped.length >= 2;
}

/**
 * Build candidate `fileName` strings for `/api/v2/match`.
 * Avoids sending meaningless filenames like `4K.mp4` or `01.mkv` without the media title.
 */
export function buildMatchFileNames(params: {
  fileName: string;
  title: string;
  season?: number | null;
  episode?: number | null;
  episodeIndex?: number;
  totalFiles?: number;
}): string[] {
  const { fileName, title, season, episode, episodeIndex = 0, totalFiles = 1 } = params;
  const extMatch = fileName.match(VIDEO_EXT_RE);
  const ext = extMatch ? extMatch[0] : '.mp4';
  const cleanedTitle = cleanMediaTitle(title);
  const out: string[] = [];

  const pushUnique = (val: string) => {
    const v = val.trim();
    if (v && !out.includes(v)) out.push(v);
  };

  const hasTitleInFile = fileNameHasMeaningfulTitle(fileName);
  if (hasTitleInFile) {
    pushUnique(fileName);
  }

  if (cleanedTitle) {
    const isSeries = totalFiles > 1 || episode != null || season != null;
    if (isSeries) {
      const epNum = episode ?? episodeIndex + 1;
      const epTag = `E${String(epNum).padStart(2, '0')}`;
      const sTag = season != null ? `S${String(season).padStart(2, '0')}` : 'S01';
      pushUnique(`${cleanedTitle} ${sTag}${epTag}${ext}`);
      pushUnique(`${cleanedTitle} 第${epNum}集${ext}`);
    } else {
      pushUnique(`${cleanedTitle}${ext}`);
    }
  }

  if (!hasTitleInFile && out.length === 0 && fileName.trim()) {
    pushUnique(fileName);
  }
  return out;
}

/**
 * Score search candidates and return the best confident match (or null to avoid false positives).
 */
export function pickBestDanmakuAnime(
  animes: DanmakuAnime[],
  rawTitle: string,
  opts?: { year?: string; totalFiles?: number }
): DanmakuAnime | null {
  const cleaned = cleanMediaTitle(rawTitle) || rawTitle.trim();
  const queryNorm = normalizeForMatch(cleaned);
  if (!queryNorm || animes.length === 0) return null;

  const year = (opts?.year || '').trim();
  const totalFiles = opts?.totalFiles ?? 1;

  let best: DanmakuAnime | null = null;
  let bestScore = -1;

  for (const anime of animes) {
    const candNorm = normalizeForMatch(anime.animeTitle);
    if (!candNorm) continue;

    let score = 0;
    if (candNorm === queryNorm) {
      score += 120;
    } else if (candNorm.endsWith(queryNorm) || candNorm.startsWith(queryNorm)) {
      score += 85;
    } else if (candNorm.includes(queryNorm)) {
      score += 70;
    } else if (queryNorm.length >= 3 && queryNorm.includes(candNorm) && candNorm.length >= 2) {
      score += 55;
    } else {
      continue;
    }

    // Prefer closer title length when multiple candidates contain the query
    const lenDiff = Math.abs(candNorm.length - queryNorm.length);
    score -= Math.min(20, lenDiff);

    if (year && (anime.animeTitle.includes(year) || (anime.startDate || '').startsWith(year))) {
      score += 20;
    }

    if (anime.episodeCount != null && anime.episodeCount > 0) {
      if (totalFiles === 1) {
        if (anime.episodeCount === 1) score += 15;
      } else if (anime.episodeCount >= totalFiles) {
        score += 12;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      best = anime;
    }
  }

  return best;
}

function extractEpisodeNumFromTitle(title: string): number | null {
  const cleaned = stripDanmakuSource(title);
  const zh = cleaned.match(/第\s*(\d{1,4})\s*[集话話期]/);
  if (zh) return Number(zh[1]);
  const en = cleaned.match(/(?:^|[\s._\-\[\(])E[P]?\s*(\d{1,4})(?:\b|$)/i);
  if (en) return Number(en[1]);
  const numOnly = cleaned.match(/^\s*(\d{1,4})\s*$/);
  if (numOnly) return Number(numOnly[1]);
  return null;
}

export function pickBestDanmakuEpisode(
  episodes: DanmakuEpisode[],
  episodeNumber?: number | null,
  episodeIndex = 0,
  totalFiles = 1
): DanmakuEpisode | null {
  if (episodes.length === 0) return null;
  if (episodes.length === 1 && totalFiles === 1) return episodes[0];

  const targetEp = episodeNumber ?? episodeIndex + 1;
  const byTitle = episodes.find((ep) => extractEpisodeNumFromTitle(ep.episodeTitle) === targetEp);
  if (byTitle) return byTitle;

  if (episodeNumber != null && episodeNumber >= 1 && episodes[episodeNumber - 1]) {
    return episodes[episodeNumber - 1];
  }
  if (episodes[episodeIndex]) return episodes[episodeIndex];
  if (totalFiles === 1) return episodes[0];
  return null;
}
