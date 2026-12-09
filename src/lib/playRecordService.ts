import { cleanMediaTitle } from '@/lib/danmakuMatch';
import { parseEpisodeProgressMap } from '@/lib/episodeUtils';
import { formatDuration } from '@/lib/format';
import { normalizeMediaTitle, toSimplified } from '@/lib/opencc';
import { getActiveEpisodes, getActiveLine, isQuarkSession } from '@/lib/session';
import type {
  EpisodeProgressEntry,
  MediaEpisodeItem,
  PlayContextMeta,
  PlayRecord,
  UnifiedPlaySession,
} from '@/types';

const GENERIC_SHARE_TITLE_RE =
  /^(?:夸克|uc|百度|天翼|123|移动云盘|115|阿里云盘|迅雷)\s*分享\s+[a-z0-9_-]+$/i;
const CN_BRACKET_RE = /【([^】]*)】/g;
const ANY_BRACKET_RE = /[\[\(（【][^\]\)）】]*[\]\)）】]/g;
const STANDALONE_YEAR_RE = /(?:^|[\s._\-])((?:19|20)\d{2})(?:$|[\s._\-])/g;
const SEASON_TOKEN_RE =
  /(?:^|[\s._\-/\\]|[\u4e00-\u9fff])(?:S|Season[\s._\-]*)(\d{1,2})(?:$|[\s._\-/\\]|[\u4e00-\u9fff])|第\s*(\d{1,2}|[一二三四五六七八九十两兩]{1,3})\s*季/i;
const SEASON_STRIP_RE =
  /(?:^|[\s._\-])(?:S\d{1,2}|Season[\s._\-]*\d{1,2})(?:$|[\s._\-])|第\s*(?:\d{1,2}|[一二三四五六七八九十两兩]{1,3})\s*季/gi;
const EPISODE_TAIL_RE =
  /(?:[\s._\-]|^)(?:S\d{1,2}\s*[.\-_ ]?\s*E(?:P)?\d{1,4}|E(?:P)?\d{1,4}|第\s*\d{1,4}\s*[集话話期回])(?:[\s._\-].*)?$/i;
const EXTRA_TECH_TAIL_RE =
  /(?:^|[\s._\-])(?:国英双语|中英双语|英中双语|国日双语|国韩双语|国配|粤配|英语中字|日语中字|韩语中字|中文字幕|官方中字|官中|高码版|蓝光原盘|杜比全景声|hdr\s*vivid|菁彩|sdr|hd中字|bd中字|抢先版|完结|全集)(?:[\s._\-].*)?$/i;
const GENERIC_EPISODE_LABEL_RE =
  /^(?:正片|全集|完结|预告|预告片|花絮|特典|直链|hd|bd|sd|fhd|uhd|4k|2k|1080p|720p|ts|tc|cam|dvd|bluray|webdl|remux|国语|粤语|中字|hd中字|bd中字|超清|高清|蓝光|流畅|标清|原画|第?\d+集?)$/i;

const MIN_RESUMABLE_SEC = 5;

function parseCnSmallNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n >= 1 && n <= 50 ? n : null;
  }
  const map: Record<string, number> = {
    一: 1,
    二: 2,
    两: 2,
    兩: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  if (s === '十') return 10;
  if (s.length === 1 && map[s] != null) return map[s];
  if (s.length === 2 && s[0] === '十' && map[s[1]] != null) return 10 + map[s[1]];
  if (s.length === 2 && s[1] === '十' && map[s[0]] != null) return map[s[0]] * 10;
  if (s.length === 3 && s[1] === '十' && map[s[0]] != null && map[s[2]] != null) {
    return map[s[0]] * 10 + map[s[2]];
  }
  return null;
}

export function extractYearHint(raw?: string | null, fallbackYear?: string | null): number | null {
  const fb = (fallbackYear || '').trim();
  const fbMatch = fb.match(/\b((?:19|20)\d{2})\b/);
  if (fbMatch) {
    const y = Number(fbMatch[1]);
    if (y >= 1920 && y <= 2035) return y;
  }
  if (!raw) return null;
  let last: number | null = null;
  for (const m of raw.matchAll(/(?:^|[^\d])((?:19|20)\d{2})(?:$|[^\d])/g)) {
    const y = Number(m[1]);
    if (y >= 1920 && y <= 2035) last = y;
  }
  return last;
}

export function extractSeasonHint(raw?: string | null): number | null {
  if (!raw) return null;
  const sxxexx = raw.match(/S(\d{1,2})\s*[.\-_ ]?\s*E(?:P)?\d{1,4}/i);
  if (sxxexx) {
    const n = Number(sxxexx[1]);
    if (n >= 1 && n <= 50) return n;
  }
  const m = raw.match(SEASON_TOKEN_RE);
  if (!m) return null;
  if (m[1]) {
    const n = Number(m[1]);
    return n >= 1 && n <= 50 ? n : null;
  }
  if (m[2]) return parseCnSmallNumber(m[2]);
  return null;
}

export function parseEpisodeFromRecordName(name?: string | null): {
  season: number | null;
  episode: number | null;
} {
  if (!name) return { season: null, episode: null };
  const sxx = name.match(/S(\d{1,2})\s*[.\-_ ]?\s*E(?:P)?(\d{1,4})/i);
  if (sxx) {
    return { season: Number(sxx[1]), episode: Number(sxx[2]) };
  }
  const cn = name.match(/第\s*(\d{1,4})\s*[集话話期回]/);
  if (cn) {
    return { season: extractSeasonHint(name), episode: Number(cn[1]) };
  }
  const ep = name.match(/(?:^|[\s.\-_\[【（(]|[\u4e00-\u9fff])(?:EP?|#)(\d{1,4})(?:$|[\s.\-_\]】）)vV]|[\u4e00-\u9fff])/i);
  if (ep) {
    return { season: extractSeasonHint(name), episode: Number(ep[1]) };
  }
  return { season: extractSeasonHint(name), episode: null };
}

/**
 * Normalize a media/share title for strict cross-link progress matching:
 * strips file extensions, bracketed release tags, quality tails, standalone years,
 * season labels (validated separately), and punctuation while preserving sequel numbers.
 */
export function normalizeProgressTitle(
  raw?: string | null,
  simplifiedLookup?: ReadonlyMap<string, string>
): string {
  const input = (raw || '').trim();
  if (!input || /^https?:\/\//i.test(input) || GENERIC_SHARE_TITLE_RE.test(input)) {
    return '';
  }
  const mapped = simplifiedLookup?.get(input) ?? input;

  // Drop Chinese `【...】` release badges first; if that clears the whole title, unwrap them instead.
  const withoutCnBrackets = mapped.replace(CN_BRACKET_RE, ' ').trim();
  const baseText = withoutCnBrackets ? withoutCnBrackets : mapped.replace(CN_BRACKET_RE, ' $1 ');

  let cleaned = cleanMediaTitle(baseText);
  if (!cleaned) {
    cleaned = baseText.replace(ANY_BRACKET_RE, ' ').trim();
  }
  cleaned = cleaned.replace(EXTRA_TECH_TAIL_RE, '').trim();
  cleaned = cleaned.replace(EPISODE_TAIL_RE, '').trim();
  cleaned = cleaned.replace(SEASON_STRIP_RE, ' ').trim();

  const withoutYear = cleaned.replace(STANDALONE_YEAR_RE, ' ').trim();
  const normWithoutYear = normalizeMediaTitle(withoutYear);
  const norm = normWithoutYear || normalizeMediaTitle(cleaned);

  if (!norm) return '';
  // Guard against ultra-short ambiguous ASCII tokens (e.g. "a", "1")
  if (norm.length < 2 && !/[\u4e00-\u9fff]/.test(norm)) return '';
  return norm;
}

function normalizeEpisodeFileTitle(
  raw?: string | null,
  simplifiedLookup?: ReadonlyMap<string, string>
): string {
  const norm = normalizeProgressTitle(raw, simplifiedLookup);
  if (!norm || GENERIC_EPISODE_LABEL_RE.test(norm)) return '';
  return norm;
}

export function normalizeShareUrlForMatch(raw?: string | null): string {
  const trimmed = (raw || '').trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return '';
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    const keptParams: string[] = [];
    for (const key of ['surl', 'code', 'id', 'shareId']) {
      const val = u.searchParams.get(key);
      if (val) keptParams.push(`${key}=${val}`);
    }
    const qs = keptParams.length > 0 ? `?${keptParams.join('&')}` : '';
    const hash = u.hash && u.hash.includes('/w/i/') ? u.hash.split('?')[0] : '';
    return `${host}${path}${hash}${qs}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

function yearsCompatible(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return true;
  return Math.abs(a - b) <= 1;
}

function seasonsCompatible(a: number | null, b: number | null): boolean {
  if (a == null && b == null) return true;
  if (a != null && b != null) return a === b;
  // Treat omitted season label as Season 1 so "庆余年" does not collide with "庆余年 第二季"
  const explicit = a ?? b ?? 1;
  return explicit === 1;
}

export function hasMeaningfulPlayProgress(rec: PlayRecord): boolean {
  if (rec.positionSec >= MIN_RESUMABLE_SEC) return true;
  if (rec.episodeIndex > 0) return true;
  const map = parseEpisodeProgressMap(rec.episodeProgressJson);
  return Object.values(map).some((entry) => entry.positionSec >= MIN_RESUMABLE_SEC);
}

interface RecordIdentity {
  shareUrlNorm: string;
  tmdbId: number | null;
  mediaType: 'movie' | 'tv' | null;
  titles: Set<string>;
  year: number | null;
  season: number | null;
  clearlyTv: boolean;
  clearlyMovie: boolean;
}

function extractRecordIdentity(
  rec: PlayRecord,
  simplifiedLookup?: ReadonlyMap<string, string>
): RecordIdentity {
  const shareUrlNorm = normalizeShareUrlForMatch(rec.shareUrl);
  const tmdbId = rec.tmdbId != null && rec.tmdbId > 0 ? rec.tmdbId : null;
  const mediaType =
    rec.mediaType === 'tv' ? 'tv' : rec.mediaType === 'movie' ? 'movie' : null;

  const titles = new Set<string>();
  const t1 = normalizeProgressTitle(rec.title, simplifiedLookup);
  if (t1) titles.add(t1);
  const t2 = normalizeProgressTitle(rec.searchTitle, simplifiedLookup);
  if (t2) titles.add(t2);
  if (rec.totalEpisodes <= 1) {
    const t3 = normalizeEpisodeFileTitle(rec.episodeName, simplifiedLookup);
    if (t3) titles.add(t3);
  }

  const year =
    extractYearHint(rec.title, rec.year) ??
    extractYearHint(rec.searchTitle, null) ??
    (rec.totalEpisodes <= 1 ? extractYearHint(rec.episodeName, null) : null);

  const epParsed = parseEpisodeFromRecordName(rec.episodeName);
  const season =
    extractSeasonHint(rec.title) ?? extractSeasonHint(rec.searchTitle) ?? epParsed.season;

  // Preserve compatibility with legacy pre-fix multi-quality movie records (`mediaType == null`, `totalEpisodes > 1`, `episodeIndex === 0`)
  const clearlyTv =
    mediaType === 'tv' || (mediaType !== 'movie' && rec.totalEpisodes > 1 && rec.episodeIndex > 0);
  const clearlyMovie = mediaType === 'movie';

  return {
    shareUrlNorm,
    tmdbId,
    mediaType,
    titles,
    year,
    season,
    clearlyTv,
    clearlyMovie,
  };
}

function identitiesConflict(a: RecordIdentity, b: RecordIdentity): boolean {
  if (a.tmdbId != null && b.tmdbId != null && a.tmdbId !== b.tmdbId) return true;
  if (a.mediaType && b.mediaType && a.mediaType !== b.mediaType) return true;
  if (a.clearlyMovie && b.clearlyTv) return true;
  if (b.clearlyMovie && a.clearlyTv) return true;
  if (!yearsCompatible(a.year, b.year)) return true;
  if (
    a.mediaType === 'tv' ||
    b.mediaType === 'tv' ||
    a.clearlyTv ||
    b.clearlyTv ||
    a.season != null ||
    b.season != null
  ) {
    if (!seasonsCompatible(a.season, b.season)) return true;
  }
  return false;
}

function identitiesMatch(a: RecordIdentity, b: RecordIdentity): boolean {
  if (a.shareUrlNorm && b.shareUrlNorm && a.shareUrlNorm === b.shareUrlNorm) {
    return true;
  }
  if (a.tmdbId != null && b.tmdbId != null) {
    if (a.tmdbId !== b.tmdbId) return false;
    const mtCompatible = !a.mediaType || !b.mediaType || a.mediaType === b.mediaType;
    const seasonOk =
      a.mediaType !== 'tv' &&
      b.mediaType !== 'tv' &&
      a.season == null &&
      b.season == null
        ? true
        : seasonsCompatible(a.season, b.season);
    return mtCompatible && seasonOk;
  }
  if (a.titles.size === 0 || b.titles.size === 0) return false;
  let titleOverlap = false;
  for (const t of a.titles) {
    if (b.titles.has(t)) {
      titleOverlap = true;
      break;
    }
  }
  if (!titleOverlap) return false;
  return !identitiesConflict(a, b);
}

/** Determine whether two persisted `PlayRecord` rows represent the same movie or series season. */
export function arePlayRecordsSameMedia(
  a: PlayRecord,
  b: PlayRecord,
  simplifiedLookup?: ReadonlyMap<string, string>
): boolean {
  if (a.id === b.id) return true;
  if (a.origin === 'live' || b.origin === 'live') return false;
  return identitiesMatch(
    extractRecordIdentity(a, simplifiedLookup),
    extractRecordIdentity(b, simplifiedLookup)
  );
}

export interface PlayRecordGroup {
  /** Representative merged `PlayRecord` (latest meaningful source, enriched with sibling metadata). */
  record: PlayRecord;
  /** All underlying `PlayRecord.id` values belonging to this unified film entry. */
  memberIds: string[];
  /** Underlying records in this group, ordered newest first. */
  members: PlayRecord[];
}

function compareRecordsRecency(a: PlayRecord, b: PlayRecord): number {
  const timeDiff = (b.updatedAt || 0) - (a.updatedAt || 0);
  if (timeDiff !== 0) return timeDiff;
  const epDiff = (b.episodeIndex || 0) - (a.episodeIndex || 0);
  if (epDiff !== 0) return epDiff;
  return (b.positionSec || 0) - (a.positionSec || 0);
}

/** Non-destructively enrich a primary `PlayRecord` with missing metadata from same-media siblings. */
export function mergeSiblingMetadataIntoRecord(
  primary: PlayRecord,
  siblings: PlayRecord[]
): PlayRecord {
  if (siblings.length === 0) return primary;
  const poster = primary.poster || siblings.find((s) => Boolean(s.poster))?.poster || '';
  const backdrop = primary.backdrop || siblings.find((s) => Boolean(s.backdrop))?.backdrop || '';
  const year = primary.year || siblings.find((s) => Boolean(s.year))?.year || '';
  const tmdbId =
    primary.tmdbId != null && primary.tmdbId > 0
      ? primary.tmdbId
      : (siblings.find((s) => s.tmdbId != null && s.tmdbId > 0)?.tmdbId ?? null);
  const mediaType =
    primary.mediaType || siblings.find((s) => Boolean(s.mediaType))?.mediaType || null;
  const newEpisodes = Math.max(
    primary.newEpisodes || 0,
    ...siblings.map((s) => s.newEpisodes || 0)
  );
  const isAnime = Boolean(primary.isAnime || siblings.some((s) => s.isAnime));
  const isDuanju = Boolean(primary.isDuanju || siblings.some((s) => s.isDuanju));

  let episodeProgressJson = primary.episodeProgressJson || '{}';
  const primaryMap = parseEpisodeProgressMap(episodeProgressJson);
  if (Object.keys(primaryMap).length === 0) {
    const donor = siblings.find((s) => {
      const m = parseEpisodeProgressMap(s.episodeProgressJson);
      if (Object.keys(m).length === 0) return false;
      return primary.totalEpisodes <= 1 || s.totalEpisodes === primary.totalEpisodes;
    });
    if (donor?.episodeProgressJson) {
      episodeProgressJson = donor.episodeProgressJson;
    }
  }

  return {
    ...primary,
    poster,
    backdrop,
    year,
    tmdbId,
    mediaType,
    newEpisodes,
    isAnime,
    isDuanju,
    episodeProgressJson,
  };
}

/**
 * Collapse cross-source / multi-link duplicate `PlayRecord` entries representing the same film
 * or series season into a single canonical watch-history item with synced progress.
 */
export function groupPlayRecords(
  records: PlayRecord[],
  simplifiedLookup?: ReadonlyMap<string, string>
): PlayRecordGroup[] {
  if (records.length === 0) return [];
  const sorted = [...records].sort(compareRecordsRecency);
  const buckets: Array<{ members: PlayRecord[]; identities: RecordIdentity[] }> = [];

  for (const rec of sorted) {
    if (rec.origin === 'live') {
      buckets.push({ members: [rec], identities: [] });
      continue;
    }
    const idn = extractRecordIdentity(rec, simplifiedLookup);
    let targetBucket: { members: PlayRecord[]; identities: RecordIdentity[] } | null = null;
    for (const b of buckets) {
      if (b.members[0]?.origin === 'live') continue;
      const matchesAny = b.identities.some((other) => identitiesMatch(idn, other));
      if (!matchesAny) continue;
      const conflictsAny = b.identities.some((other) => identitiesConflict(idn, other));
      if (!conflictsAny) {
        targetBucket = b;
        break;
      }
    }
    if (targetBucket) {
      targetBucket.members.push(rec);
      targetBucket.identities.push(idn);
    } else {
      buckets.push({ members: [rec], identities: [idn] });
    }
  }

  const groups: PlayRecordGroup[] = buckets.map((b) => {
    const members = [...b.members].sort(compareRecordsRecency);
    if (members.length === 1) {
      return {
        record: members[0],
        memberIds: [members[0].id],
        members,
      };
    }
    const meaningful = members.filter(hasMeaningfulPlayProgress);
    const primary = meaningful.length > 0 ? meaningful[0] : members[0];
    const siblings = members.filter((m) => m.id !== primary.id);
    return {
      record: mergeSiblingMetadataIntoRecord(primary, siblings),
      memberIds: members.map((m) => m.id),
      members,
    };
  });

  groups.sort((a, b) => compareRecordsRecency(a.record, b.record));
  return groups;
}

/**
 * Enrich an incoming `PlayRecord` with metadata from existing same-media records and determine
 * which older sibling IDs can be safely superseded & removed in SQLite without losing progress.
 */
export function findSupersededPlayRecords(
  incoming: PlayRecord,
  existingRecords: PlayRecord[],
  simplifiedLookup?: ReadonlyMap<string, string>
): { mergedRecord: PlayRecord; supersededIds: string[] } {
  if (incoming.origin === 'live' || existingRecords.length === 0) {
    return { mergedRecord: incoming, supersededIds: [] };
  }
  const siblings = existingRecords
    .filter((r) => r.id !== incoming.id && arePlayRecordsSameMedia(incoming, r, simplifiedLookup))
    .sort(compareRecordsRecency);
  if (siblings.length === 0) {
    return { mergedRecord: incoming, supersededIds: [] };
  }
  const mergedRecord = mergeSiblingMetadataIntoRecord(incoming, siblings);
  const incomingMeaningful = hasMeaningfulPlayProgress(incoming);
  const anySiblingMeaningful = siblings.some(hasMeaningfulPlayProgress);
  // Never erase a meaningful sibling record when the incoming save is only an accidental 0-4s open
  const supersededIds =
    incomingMeaningful || !anySiblingMeaningful ? siblings.map((s) => s.id) : [];
  return { mergedRecord, supersededIds };
}

/** Return a safe seek position (0 when negligible or already effectively finished to avoid instant EOF). */
export function sanitizeResumePosition(positionSec: number, durationSec: number): number {
  if (!Number.isFinite(positionSec) || positionSec < MIN_RESUMABLE_SEC) return 0;
  if (
    Number.isFinite(durationSec) &&
    durationSec > 60 &&
    (durationSec - positionSec <= 15 || positionSec / durationSec >= 0.98)
  ) {
    return 0;
  }
  return Math.round(positionSec * 10) / 10;
}

/** Map a target episode `(season, episode)` or fallback index onto a new episode list. */
export function findEpisodeIndexInList(
  episodes: MediaEpisodeItem[],
  params: {
    episodeNumber?: number | null;
    seasonNumber?: number | null;
    fallbackIndex?: number;
  }
): number {
  if (episodes.length <= 1) return 0;
  const { episodeNumber, seasonNumber, fallbackIndex = 0 } = params;
  if (episodeNumber != null && episodeNumber >= 0) {
    const exactRegular = episodes.findIndex(
      (e) =>
        !e.isOva &&
        e.episode === episodeNumber &&
        (seasonNumber == null || e.season == null || e.season === seasonNumber)
    );
    if (exactRegular >= 0) return exactRegular;

    const anyMatch = episodes.findIndex(
      (e) =>
        e.episode === episodeNumber &&
        (seasonNumber == null || e.season == null || e.season === seasonNumber)
    );
    if (anyMatch >= 0) return anyMatch;
  }
  return Math.min(Math.max(0, fallbackIndex), episodes.length - 1);
}

/** Precompute Traditional -> Simplified Chinese title lookup for cross-script matching. */
export async function buildSimplifiedTitleLookup(
  texts: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const unique = new Set<string>();
  for (const raw of texts) {
    const t = (raw || '').trim();
    if (t && /[\u4e00-\u9fff]/.test(t)) unique.add(t);
  }
  const map = new Map<string, string>();
  if (unique.size === 0) return map;
  await Promise.all(
    Array.from(unique).map(async (t) => {
      const simp = await toSimplified(t);
      if (simp && simp !== t) map.set(t, simp);
    })
  );
  return map;
}

export interface PlayRecordMatchResult {
  record: PlayRecord;
  matchKind: 'id' | 'shareUrl' | 'tmdb' | 'title';
  isCrossSource: boolean;
}

const MATCH_RANK: Record<PlayRecordMatchResult['matchKind'], number> = {
  id: 4,
  shareUrl: 3,
  tmdb: 2,
  title: 1,
};

/**
 * Find the most recently updated `PlayRecord` with meaningful progress that represents the same
 * movie or series season as `(session, meta)` — enabling automatic resume when replacing expired
 * netdisk share links or switching across providers.
 */
export function findMatchingPlayRecord(params: {
  session: UnifiedPlaySession;
  meta?: PlayContextMeta;
  records: PlayRecord[];
  lineId?: string;
  simplifiedLookup?: ReadonlyMap<string, string>;
}): PlayRecordMatchResult | null {
  const { session, meta, records, lineId, simplifiedLookup } = params;
  if (session.origin === 'live' || records.length === 0) return null;

  const activeEps = getActiveEpisodes(session, lineId);
  const targetShareUrl = normalizeShareUrlForMatch(session.shareUrl);
  const targetTmdbId =
    meta?.tmdbId && meta.tmdbId > 0
      ? meta.tmdbId
      : session.tmdbId && session.tmdbId > 0
        ? session.tmdbId
        : null;
  const targetMediaType =
    (meta?.mediaType || session.mediaType) === 'tv'
      ? 'tv'
      : (meta?.mediaType || session.mediaType) === 'movie'
        ? 'movie'
        : activeEps.length > 1
          ? 'tv'
          : null;

  const rawTitleCandidates = [
    meta?.title,
    meta?.searchTitle,
    session.title,
    session.searchTitle,
  ];
  const targetTitles = new Set<string>();
  for (const raw of rawTitleCandidates) {
    const norm = normalizeProgressTitle(raw, simplifiedLookup);
    if (norm) targetTitles.add(norm);
  }
  if (activeEps.length === 1) {
    for (const raw of [activeEps[0]?.displayTitle, activeEps[0]?.name]) {
      const norm = normalizeEpisodeFileTitle(raw, simplifiedLookup);
      if (norm) targetTitles.add(norm);
    }
  }

  let targetYear = extractYearHint(meta?.title || session.title, meta?.year || session.year);
  if (targetYear == null) {
    const yearSources = [
      ...rawTitleCandidates,
      ...(activeEps.length === 1 ? [activeEps[0]?.displayTitle, activeEps[0]?.name] : []),
    ];
    for (const raw of yearSources) {
      targetYear = extractYearHint(raw, null);
      if (targetYear != null) break;
    }
  }

  let targetSeason: number | null = null;
  for (const raw of [meta?.title, meta?.searchTitle, session.title, session.searchTitle]) {
    const s = extractSeasonHint(raw);
    if (s != null) {
      targetSeason = s;
      break;
    }
  }
  if (targetSeason == null && activeEps.length > 0) {
    const explicitSeasons = new Set<number>();
    for (const ep of activeEps) {
      if (!ep.isOva && ep.season != null && ep.season > 0) explicitSeasons.add(ep.season);
    }
    if (explicitSeasons.size === 1) {
      targetSeason = Array.from(explicitSeasons)[0];
    }
  }

  const targetIsMultiEp = activeEps.length > 1;
  const candidates: PlayRecordMatchResult[] = [];

  for (const rec of records) {
    if (rec.origin === 'live') continue;
    if (!hasMeaningfulPlayProgress(rec)) continue;

    if (rec.id === session.id) {
      candidates.push({ record: rec, matchKind: 'id', isCrossSource: false });
      continue;
    }

    const recShareUrl = normalizeShareUrlForMatch(rec.shareUrl);
    if (targetShareUrl && recShareUrl && targetShareUrl === recShareUrl) {
      candidates.push({ record: rec, matchKind: 'shareUrl', isCrossSource: false });
      continue;
    }

    const recEpParsed = parseEpisodeFromRecordName(rec.episodeName);
    const recSeason =
      extractSeasonHint(rec.title) ?? extractSeasonHint(rec.searchTitle) ?? recEpParsed.season;

    if (targetTmdbId != null && rec.tmdbId != null && rec.tmdbId > 0) {
      if (rec.tmdbId !== targetTmdbId) continue;
      const recMt =
        rec.mediaType === 'tv' ? 'tv' : rec.mediaType === 'movie' ? 'movie' : null;
      const mtCompatible =
        !targetMediaType || !recMt || targetMediaType === recMt;
      const seasonOk =
        targetMediaType !== 'tv' && recMt !== 'tv'
          ? true
          : seasonsCompatible(targetSeason, recSeason);
      if (mtCompatible && seasonOk) {
        candidates.push({ record: rec, matchKind: 'tmdb', isCrossSource: true });
        continue;
      }
      continue;
    }

    if (targetTitles.size === 0) continue;

    const recTitles = [
      normalizeProgressTitle(rec.title, simplifiedLookup),
      normalizeProgressTitle(rec.searchTitle, simplifiedLookup),
      ...(rec.totalEpisodes <= 1
        ? [normalizeEpisodeFileTitle(rec.episodeName, simplifiedLookup)]
        : []),
    ].filter(Boolean);
    if (!recTitles.some((t) => targetTitles.has(t))) continue;

    const recYear =
      extractYearHint(rec.title, rec.year) ?? extractYearHint(rec.searchTitle, null);
    if (!yearsCompatible(targetYear, recYear)) continue;

    const recMt =
      rec.mediaType === 'tv' ? 'tv' : rec.mediaType === 'movie' ? 'movie' : null;
    // Allow legacy pre-fix multi-quality movie records (`mediaType == null`, `totalEpisodes > 1`, `episodeIndex === 0`)
    const recClearlyTv =
      recMt === 'tv' || (recMt !== 'movie' && rec.totalEpisodes > 1 && rec.episodeIndex > 0);
    const recClearlyMovie = recMt === 'movie';
    if (targetMediaType === 'movie' && !targetIsMultiEp && recClearlyTv) continue;
    if (targetIsMultiEp && recClearlyMovie) continue;

    if (targetIsMultiEp || recClearlyTv || targetSeason != null || recSeason != null) {
      if (!seasonsCompatible(targetSeason, recSeason)) continue;
    }

    candidates.push({ record: rec, matchKind: 'title', isCrossSource: true });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    const timeDiff = (b.record.updatedAt || 0) - (a.record.updatedAt || 0);
    if (timeDiff !== 0) return timeDiff;
    const rankDiff = MATCH_RANK[b.matchKind] - MATCH_RANK[a.matchKind];
    if (rankDiff !== 0) return rankDiff;
    const epDiff = (b.record.episodeIndex || 0) - (a.record.episodeIndex || 0);
    if (epDiff !== 0) return epDiff;
    return (b.record.positionSec || 0) - (a.record.positionSec || 0);
  });

  return candidates[0];
}

export function migrateEpisodeProgressMap(
  record: PlayRecord,
  targetSessionId: string,
  targetEpisodes: MediaEpisodeItem[],
  resolvedEpisodeIndex: number
): Record<string, EpisodeProgressEntry> {
  const rawMap = parseEpisodeProgressMap(record.episodeProgressJson);
  const out: Record<string, EpisodeProgressEntry> = {};

  if (targetEpisodes.length <= 1) {
    const direct =
      rawMap[String(record.episodeIndex)] || rawMap['0'] || Object.values(rawMap)[0];
    if (direct && direct.durationSec > 1) {
      out['0'] = { ...direct };
    }
  } else if (record.id === targetSessionId && record.totalEpisodes === targetEpisodes.length) {
    for (const [k, v] of Object.entries(rawMap)) {
      out[k] = { ...v };
    }
  } else {
    const firstRegularEpNum = targetEpisodes.find((e) => !e.isOva && e.episode != null)?.episode;
    const hasShiftedStart = firstRegularEpNum != null && firstRegularEpNum > 1;
    for (const [k, entry] of Object.entries(rawMap)) {
      let targetIdx = -1;
      if (entry.episode != null) {
        targetIdx = findEpisodeIndexInList(targetEpisodes, {
          episodeNumber: entry.episode,
          seasonNumber: entry.season,
          fallbackIndex: -1,
        });
        // Reject fallback if episode number wasn't actually present in the new share
        const matchedEp = targetEpisodes[targetIdx];
        if (!matchedEp || matchedEp.episode !== entry.episode) {
          targetIdx = -1;
        }
      } else {
        const oldIdx = Number(k);
        if (Number.isInteger(oldIdx) && oldIdx >= 0) {
          if (hasShiftedStart) {
            const assumedEpNum = oldIdx + 1;
            targetIdx = targetEpisodes.findIndex(
              (e) => !e.isOva && e.episode === assumedEpNum
            );
          } else if (oldIdx < targetEpisodes.length) {
            targetIdx = oldIdx;
          }
        }
      }
      if (targetIdx >= 0 && targetIdx < targetEpisodes.length) {
        const key = String(targetIdx);
        const prev = out[key];
        if (!prev || (entry.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) {
          const ep = targetEpisodes[targetIdx];
          out[key] = {
            ...entry,
            season: ep?.season ?? entry.season,
            episode: ep?.episode ?? entry.episode,
          };
        }
      }
    }
  }

  // Ensure the record's primary position is represented in the migrated map when duration is valid
  if (
    resolvedEpisodeIndex >= 0 &&
    resolvedEpisodeIndex < Math.max(1, targetEpisodes.length) &&
    record.durationSec > 1 &&
    record.positionSec >= MIN_RESUMABLE_SEC
  ) {
    const key = String(resolvedEpisodeIndex);
    const prev = out[key];
    if (!prev || (record.updatedAt ?? 0) >= (prev.updatedAt ?? 0)) {
      const ep = targetEpisodes[resolvedEpisodeIndex];
      out[key] = {
        positionSec: Math.round(record.positionSec * 10) / 10,
        durationSec: Math.round(record.durationSec * 10) / 10,
        updatedAt: record.updatedAt || undefined,
        season: ep?.season ?? prev?.season,
        episode: ep?.episode ?? prev?.episode,
      };
    }
  }

  return out;
}

export interface ResolvedSyncedResume {
  lineId: string;
  episodeIndex: number;
  positionSec: number;
  durationSec: number;
  episodeProgressMap: Record<string, EpisodeProgressEntry>;
  matchedRecord: PlayRecord;
  matchKind: PlayRecordMatchResult['matchKind'];
  isCrossSource: boolean;
  label: string;
}

/**
 * Resolve episode index, safe resume timestamp, line ID, and migrated per-episode progress
 * for a `UnifiedPlaySession` against persisted `playRecords`.
 */
export function resolveSyncedResumeState(params: {
  session: UnifiedPlaySession;
  meta?: PlayContextMeta;
  records: PlayRecord[];
  lineId?: string;
  simplifiedLookup?: ReadonlyMap<string, string>;
}): ResolvedSyncedResume | null {
  const { session, meta, records, simplifiedLookup } = params;
  const preferredLineName = meta?.preferredLineName?.trim();
  const initialLineId =
    params.lineId ||
    meta?.initialLineId ||
    (preferredLineName
      ? session.lines.find((l) => l.name === preferredLineName)?.id
      : undefined) ||
    session.activeLineId;

  const found = findMatchingPlayRecord({
    session,
    meta,
    records,
    lineId: initialLineId,
    simplifiedLookup,
  });
  if (!found) return null;

  const rec = found.record;
  let resolvedLineId = initialLineId;
  if (!meta?.initialLineId && !preferredLineName && !found.isCrossSource && rec.line) {
    const sameLine = session.lines.find((l) => l.name === rec.line);
    if (sameLine) resolvedLineId = sameLine.id;
  }

  const episodes = getActiveEpisodes(session, resolvedLineId);
  const parsedMap = parseEpisodeProgressMap(rec.episodeProgressJson);
  const recEpEntry = parsedMap[String(rec.episodeIndex)];
  const parsedName = parseEpisodeFromRecordName(rec.episodeName);
  const targetEpNum = recEpEntry?.episode ?? parsedName.episode;
  const targetSeasonNum = recEpEntry?.season ?? parsedName.season;

  const episodeIndex = findEpisodeIndexInList(episodes, {
    episodeNumber: targetEpNum,
    seasonNumber: targetSeasonNum,
    fallbackIndex: rec.episodeIndex,
  });

  const rawPos =
    rec.positionSec >= MIN_RESUMABLE_SEC ? rec.positionSec : (recEpEntry?.positionSec ?? 0);
  const rawDur = rec.durationSec > 1 ? rec.durationSec : (recEpEntry?.durationSec ?? 0);
  const positionSec = sanitizeResumePosition(rawPos, rawDur);

  const episodeProgressMap = migrateEpisodeProgressMap(rec, session.id, episodes, episodeIndex);

  if (positionSec <= 0 && episodeIndex === 0 && Object.keys(episodeProgressMap).length === 0) {
    return null;
  }

  const targetEp = episodes[episodeIndex];
  let label = '';
  if (episodes.length > 1) {
    const epNumLabel =
      targetEp?.episode != null ? `第 ${targetEp.episode} 集` : `第 ${episodeIndex + 1} 集`;
    label = positionSec > 0 ? `${epNumLabel} ${formatDuration(positionSec)}` : epNumLabel;
  } else if (positionSec > 0) {
    label = formatDuration(positionSec);
  }

  return {
    lineId: resolvedLineId,
    episodeIndex,
    positionSec,
    durationSec: rawDur,
    episodeProgressMap,
    matchedRecord: rec,
    matchKind: found.matchKind,
    isCrossSource: found.isCrossSource,
    label,
  };
}

/** Merge a single episode's playback position into a serialized `episode_progress_json` map. */
export function mergeEpisodeProgressJson(
  existingJson: string | undefined,
  episodeIndex: number,
  positionSec: number,
  durationSec: number,
  epMeta?: { season?: number | null; episode?: number | null }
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
    const key = String(episodeIndex);
    const prev = map[key];
    const entry: EpisodeProgressEntry = {
      positionSec: Math.round(Math.max(0, positionSec) * 10) / 10,
      durationSec: Math.round(Math.max(1, durationSec) * 10) / 10,
      updatedAt: Math.floor(Date.now() / 1000),
    };
    const season = epMeta?.season ?? prev?.season;
    const episode = epMeta?.episode ?? prev?.episode;
    if (season != null && season > 0) entry.season = season;
    if (episode != null && episode >= 0) entry.episode = episode;
    map[key] = entry;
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

  const resolvedDuration =
    durationSec > 1
      ? durationSec
      : (existingProgressMap?.[String(episodeIndex)]?.durationSec ??
        (existingRecord?.episodeIndex === episodeIndex ? existingRecord.durationSec : 0));

  let episodeProgressJson = '{}';
  if (!isLive) {
    const baseJson = existingProgressMap
      ? JSON.stringify(existingProgressMap)
      : existingRecord?.episodeProgressJson;
    episodeProgressJson = mergeEpisodeProgressJson(
      baseJson,
      episodeIndex,
      positionSec,
      resolvedDuration,
      { season: ep?.season, episode: ep?.episode }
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
    durationSec: isLive ? 0 : Math.max(0, resolvedDuration),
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
