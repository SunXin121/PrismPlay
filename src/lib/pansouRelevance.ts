import { normalizeMediaTitle, toSimplified } from '@/lib/opencc';
import type { PansouLink, PansouSearchResult } from '@/types';

const ROMAN_UNICODE_MAP: Record<string, string> = {
  'Ⅰ': '1',
  'Ⅱ': '2',
  'Ⅲ': '3',
  'Ⅳ': '4',
  'Ⅴ': '5',
  'Ⅵ': '6',
  'Ⅶ': '7',
  'Ⅷ': '8',
  'Ⅸ': '9',
  'Ⅹ': '10',
  'ⅰ': '1',
  'ⅱ': '2',
  'ⅲ': '3',
  'ⅳ': '4',
  'ⅴ': '5',
  'ⅵ': '6',
  'ⅶ': '7',
  'ⅷ': '8',
  'ⅸ': '9',
  'ⅹ': '10',
};

const ROMAN_UNICODE_RE = /[Ⅰ-Ⅹⅰ-ⅹ]/g;
const CJK_CHAR_RE = /[\u4e00-\u9fff]/g;
const TOKEN_SPLIT_RE = /[\s/\\|｜:：·\-—–_]+/;
const SUBTITLE_DELIM_RE = /[:：—–]|\s+-\s+/;
const STANDALONE_YEAR_RE = /(?:^|[\s._\-()（）[\]【】])(?:19|20)\d{2}(?:$|[\s._\-()（）[\]【】])/g;
const SEASON_OR_PART_RE =
  /第\s*(?:\d{1,2}|[一二三四五六七八九十两]{1,3})\s*[季部篇期]|(?<=^|[\s._\-]|[\u4e00-\u9fff])(?:s\d{1,2}|season[\s._\-]*\d{1,2}|part[\s._\-]*(?:\d{1,2}|one|two|three|four|five|six|i{1,3}|iv|v))(?=$|[\s._\-]|[\u4e00-\u9fff])/gi;
const TRAILING_CJK_SEQUEL_RE = /([\u4e00-\u9fff]{2,})\s*\d{1,2}$/;

const OPTIONAL_QUERY_MODIFIERS = new Set([
  '4k',
  '2k',
  '2160p',
  '1080p',
  '720p',
  'uhd',
  'fhd',
  'hd',
  'bd',
  'remux',
  'hdr',
  'hdr10',
  'sdr',
  'dv',
  'dolby',
  '杜比',
  '杜比视界',
  '高帧率',
  '高码',
  '蓝光',
  '原盘',
  '全集',
  '完结',
  '合集',
  '中字',
  '国语',
  '粤语',
  '双语',
  '剧场版',
  '特别篇',
  '完结篇',
  '终章',
  '电影',
  '电视剧',
  '韩剧',
  '日剧',
  '美剧',
  '英剧',
  '国剧',
  '泰剧',
  '港剧',
  '台剧',
  '动漫',
  '动画',
  '番剧',
  '综艺',
  '纪录片',
  '短剧',
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function preNormalize(raw: string): string {
  return (raw || '')
    .replace(ROMAN_UNICODE_RE, (ch) => ROMAN_UNICODE_MAP[ch] ?? ch)
    .normalize('NFKC')
    .toLowerCase();
}

function countCjk(s: string): number {
  return (s.match(CJK_CHAR_RE) || []).length;
}

function matchesToken(rawNoteLower: string, normNote: string, rawToken: string): boolean {
  const normTok = normalizeMediaTitle(rawToken);
  if (!normTok) return false;
  if (/^[a-z0-9]+$/.test(normTok) && normTok.length <= 3) {
    const boundaryRe = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(normTok)}(?:$|[^a-z0-9])`);
    return boundaryRe.test(rawNoteLower);
  }
  return normNote.includes(normTok);
}

function stripOptionalMetadata(rawPre: string): string {
  let text = rawPre.replace(SEASON_OR_PART_RE, ' ');

  const keptTokens = text
    .split(TOKEN_SPLIT_RE)
    .map((t) => t.trim())
    .filter((t) => {
      const nt = normalizeMediaTitle(t);
      return nt.length > 0 && !OPTIONAL_QUERY_MODIFIERS.has(nt);
    });

  if (keptTokens.length > 0) {
    text = keptTokens.join(' ');
  }

  const withoutYear = text.replace(STANDALONE_YEAR_RE, ' ').trim();
  if (normalizeMediaTitle(withoutYear).length >= 2) {
    text = withoutYear;
  }

  return text.trim().replace(TRAILING_CJK_SEQUEL_RE, '$1').trim();
}

function isSpecificEnough(norm: string, minCjk: number, minAscii: number): boolean {
  if (!norm || OPTIONAL_QUERY_MODIFIERS.has(norm)) return false;
  const cjk = countCjk(norm);
  if (cjk > 0) return cjk >= minCjk;
  return norm.length >= minAscii;
}

/**
 * Score how well a PanSou link `note` matches the search `keyword`.
 * Both inputs should already be converted to Simplified Chinese when applicable.
 *
 * Returns:
 * - `3`: Full normalized keyword match
 * - `2`: All query tokens match, or core title (without season/year/quality tags) matches
 * - `1`: Explicit subtitle/main-title segment match (`A：B` / `A: B` / `A - B`)
 * - `0`: Unrelated (filtered out)
 */
export function scorePansouNoteRelevance(keywordSimplified: string, noteSimplified: string): number {
  const kwPre = preNormalize(keywordSimplified).trim();
  const notePre = preNormalize(noteSimplified).trim();
  const normKw = normalizeMediaTitle(kwPre);
  const normNote = normalizeMediaTitle(notePre);

  if (!normKw) return 3;
  if (!normNote) return 0;

  // Tier 3: direct full-keyword match
  if (matchesToken(notePre, normNote, kwPre)) {
    return 3;
  }

  // Tier 2a: multi-token query where every non-empty token appears in note
  const allTokens = kwPre
    .split(TOKEN_SPLIT_RE)
    .map((t) => t.trim())
    .filter((t) => normalizeMediaTitle(t).length > 0);

  if (
    allTokens.length >= 2 &&
    allTokens.every((tok) => matchesToken(notePre, normNote, tok))
  ) {
    return 2;
  }

  // Tier 2b: core title match after stripping optional season/year/quality/sequel tags
  const coreBase = stripOptionalMetadata(kwPre);
  const normCore = normalizeMediaTitle(coreBase);
  if (normCore && normCore !== normKw && isSpecificEnough(normCore, 2, 4)) {
    if (matchesToken(notePre, normNote, coreBase)) {
      return 2;
    }
    const coreTokens = coreBase
      .split(TOKEN_SPLIT_RE)
      .map((t) => t.trim())
      .filter((t) => normalizeMediaTitle(t).length > 0);
    if (
      coreTokens.length >= 2 &&
      coreTokens.every((tok) => matchesToken(notePre, normNote, tok))
    ) {
      return 2;
    }
  }

  // Tier 1: explicit colon/dash subtitle fallback (e.g. `斗破苍穹：双帝之战`, `Re:从零开始的异世界生活`)
  if (SUBTITLE_DELIM_RE.test(kwPre)) {
    const segments = kwPre
      .split(SUBTITLE_DELIM_RE)
      .map((seg) => stripOptionalMetadata(seg.trim()))
      .filter(Boolean);
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const normSeg = normalizeMediaTitle(seg);
      const minCjk = i === 0 ? 2 : 3;
      const minAscii = i === 0 ? 4 : 5;
      if (isSpecificEnough(normSeg, minCjk, minAscii) && matchesToken(notePre, normNote, seg)) {
        return 1;
      }
    }
  }

  return 0;
}

export interface FilteredPansouResult {
  result: PansouSearchResult;
  filteredCount: number;
}

/**
 * Filter a PanSou search response to retain only links whose `note` matches
 * `keyword` (with OpenCC Simplified/Traditional normalization) and sort each
 * cloud bucket by relevance tier while preserving original order within tiers.
 */
export async function filterPansouResultByKeyword(
  raw: PansouSearchResult,
  keyword: string
): Promise<FilteredPansouResult> {
  const cleanKw = keyword.trim();
  if (!cleanKw) {
    return { result: raw, filteredCount: 0 };
  }

  const merged = raw.mergedByType || {};
  const uniqueNotes = new Set<string>();
  for (const list of Object.values(merged)) {
    for (const item of list) {
      const note = (item.note || '').trim();
      if (note && /[\u4e00-\u9fff]/.test(note)) {
        uniqueNotes.add(note);
      }
    }
  }

  const [simpKw, simpEntries] = await Promise.all([
    toSimplified(cleanKw),
    Promise.all(
      Array.from(uniqueNotes).map(async (note) => [note, await toSimplified(note)] as const)
    ),
  ]);
  const simpMap = new Map<string, string>(simpEntries);

  const nextMerged: Record<string, PansouLink[]> = {};
  const droppedUrls = new Set<string>();
  const keptUrls = new Set<string>();
  let totalKept = 0;

  for (const [cloudKey, list] of Object.entries(merged)) {
    const scored: Array<{ link: PansouLink; score: number }> = [];
    for (const link of list) {
      const note = (link.note || '').trim();
      const simpNote = simpMap.get(note) ?? note;
      const score = scorePansouNoteRelevance(simpKw, simpNote);
      const cleanUrl = (link.url || '').trim();
      if (score > 0) {
        scored.push({ link, score });
        if (cleanUrl) keptUrls.add(cleanUrl);
      } else if (cleanUrl) {
        droppedUrls.add(cleanUrl);
      }
    }
    if (scored.length > 0) {
      scored.sort((a, b) => b.score - a.score);
      nextMerged[cloudKey] = scored.map((entry) => entry.link);
      totalKept += scored.length;
    }
  }

  let filteredCount = 0;
  for (const url of droppedUrls) {
    if (!keptUrls.has(url)) filteredCount += 1;
  }

  return {
    result: {
      total: totalKept,
      mergedByType: nextMerged,
    },
    filteredCount,
  };
}
