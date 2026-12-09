/**
 * Lazy-loaded modular OpenCC Simplified <-> Traditional Chinese converter (T2.6).
 *
 * Uses `opencc-js/core` + targeted character/regional phrase dictionaries (~110 KB lazy chunk)
 * instead of `opencc-js` (`full.js`, 1.20 MB bundling JP/HK/TWP literary dictionaries).
 */

type ConverterFn = (text: string) => string;

let cnToTwPromise: Promise<ConverterFn> | null = null;
let twToCnPromise: Promise<ConverterFn> | null = null;

/** High-frequency media-title disambiguation phrases for 1-to-N simplified->traditional characters. */
const MEDIA_TITLE_ST_PHRASES =
  '余年 餘年|余生 餘生|余罪 餘罪|庆余 慶餘|以后 以後|最后 最後|之后 之後|幕后 幕後|背后 背後|太后 太後|皇后 皇后|王后 王后|天后 天后|影后 影后|歌后 歌后|头发 頭髮|白发 白髮|银发 銀髮|金发 金髮|黑发 黑髮|红发 紅髮|长发 長髮|短发 短髮';

async function getCnToTw(): Promise<ConverterFn> {
  if (!cnToTwPromise) {
    cnToTwPromise = Promise.all([
      import('opencc-js/core'),
      import('opencc-js/dict/STCharacters'),
      import('opencc-js/dict/STPhrases_GeneratedFromRegionalPhrases'),
      import('opencc-js/to/tw'),
    ])
      .then(([core, stChars, stRegional, toTw]) =>
        core.ConverterFactory(
          [[MEDIA_TITLE_ST_PHRASES, stRegional.default, stChars.default]],
          toTw.default
        )
      )
      .catch(() => (s: string) => s);
  }
  return cnToTwPromise;
}

async function getTwToCn(): Promise<ConverterFn> {
  if (!twToCnPromise) {
    twToCnPromise = Promise.all([
      import('opencc-js/core'),
      import('opencc-js/from/tw'),
      import('opencc-js/to/cn'),
    ])
      .then(([core, fromTw, toCn]) => core.ConverterFactory(fromTw.default, toCn.default))
      .catch(() => (s: string) => s);
  }
  return twToCnPromise;
}

export async function toTraditional(text: string): Promise<string> {
  if (!text || !/[\u4e00-\u9fff]/.test(text)) return text;
  const fn = await getCnToTw();
  return fn(text);
}

export async function toSimplified(text: string): Promise<string> {
  if (!text || !/[\u4e00-\u9fff]/.test(text)) return text;
  const fn = await getTwToCn();
  return fn(text);
}

/**
 * Returns unique query variants (original + simplified + traditional if distinct)
 * for expanding search keywords or matching titles across script variants.
 */
export async function expandChineseVariants(text: string): Promise<string[]> {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (!/[\u4e00-\u9fff]/.test(trimmed)) return [trimmed];
  const [simp, trad] = await Promise.all([toSimplified(trimmed), toTraditional(trimmed)]);
  const out: string[] = [];
  for (const cand of [trimmed, simp, trad]) {
    if (cand && !out.includes(cand)) out.push(cand);
  }
  return out;
}

/** Normalize a title for deduplication & exactSearch comparison. */
export function normalizeMediaTitle(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-_.:：·、,，。!！?？()（）【】[\]「」『』《》〈〉'"“”‘’]/g, '');
}
