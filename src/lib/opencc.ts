/**
 * Lazy-loaded OpenCC Simplified <-> Traditional Chinese conversion helper (T2.6).
 * Dynamically imports `opencc-js` so the dictionary stays out of the initial entry bundle.
 */

type ConverterFn = (text: string) => string;

let cnToTwPromise: Promise<ConverterFn> | null = null;
let twToCnPromise: Promise<ConverterFn> | null = null;

async function getCnToTw(): Promise<ConverterFn> {
  if (!cnToTwPromise) {
    cnToTwPromise = import('opencc-js')
      .then((mod) => {
        const Converter = mod.Converter ?? (mod.default as { Converter?: typeof mod.Converter })?.Converter;
        if (!Converter) return (s: string) => s;
        return Converter({ from: 'cn', to: 'tw' });
      })
      .catch(() => (s: string) => s);
  }
  return cnToTwPromise;
}

async function getTwToCn(): Promise<ConverterFn> {
  if (!twToCnPromise) {
    twToCnPromise = import('opencc-js')
      .then((mod) => {
        const Converter = mod.Converter ?? (mod.default as { Converter?: typeof mod.Converter })?.Converter;
        if (!Converter) return (s: string) => s;
        return Converter({ from: 'tw', to: 'cn' });
      })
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
