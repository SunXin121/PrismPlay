import type { EpisodeFilterConfig, EpisodeProgressEntry } from '@/types';

/**
 * Subtitle format & language sorting helper matching Rust `subtitle::subtitle_priority_score`
 * across all 13 supported formats and Chinese simplified/traditional/bilingual tags.
 */
export function getSubtitlePriority(name: string): number {
  const lower = (name || '').toLowerCase();
  let score = 50;
  if (lower.endsWith('.ass') || lower.endsWith('.ssa')) score = 400;
  else if (lower.endsWith('.srt')) score = 300;
  else if (lower.endsWith('.vtt')) score = 220;
  else if (lower.endsWith('.sup') || lower.endsWith('.pgs')) score = 160;
  else if (lower.endsWith('.ttml') || lower.endsWith('.dfxp') || lower.endsWith('.xml')) score = 130;
  else if (lower.endsWith('.sbv') || lower.endsWith('.sub') || lower.endsWith('.lrc')) score = 120;

  if (lower.includes('双语') || lower.includes('chs&') || lower.includes('sc&')) score += 90;
  else if (
    lower.includes('chs') ||
    lower.includes('.sc.') ||
    lower.includes('zh-cn') ||
    lower.includes('zh-hans') ||
    lower.includes('.gb.') ||
    lower.includes('简')
  )
    score += 80;
  else if (
    lower.includes('cht') ||
    lower.includes('.tc.') ||
    lower.includes('zh-tw') ||
    lower.includes('zh-hant') ||
    lower.includes('big5') ||
    lower.includes('繁')
  )
    score += 65;
  else if (lower.includes('zh') || lower.includes('chi') || lower.includes('中')) score += 55;
  return score;
}

/** Episode filter matcher faithful to MoonTVPlus `episode-filter.ts` (T3.8). */
export function isEpisodeHiddenByFilter(
  title: string,
  config?: EpisodeFilterConfig | null
): boolean {
  const rules = (config?.rules ?? []).filter((r) => r.enabled && r.keyword.trim());
  if (rules.length === 0) return false;
  let matched = false;
  for (const rule of rules) {
    try {
      if (rule.type === 'regex') {
        if (new RegExp(rule.keyword, 'i').test(title)) {
          matched = true;
          break;
        }
      } else if (title.toLowerCase().includes(rule.keyword.trim().toLowerCase())) {
        matched = true;
        break;
      }
    } catch {
      // Ignore malformed regex
    }
  }
  return config?.reverseMode ? !matched : matched;
}

/** Parse persisted `episode_progress_json` safely into a numeric-indexed map (T3.8). */
export function parseEpisodeProgressMap(
  raw?: string | null
): Record<string, EpisodeProgressEntry> {
  if (!raw || raw.trim() === '' || raw.trim() === '{}') return {};
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return {};
    const out: Record<string, EpisodeProgressEntry> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object') {
        const rec = v as Record<string, unknown>;
        const position = Number(rec.position ?? rec.positionSec ?? rec.play_time ?? 0);
        const duration = Number(rec.duration ?? rec.durationSec ?? rec.total_time ?? 0);
        if (Number.isFinite(position) && Number.isFinite(duration) && duration > 0) {
          out[k] = {
            positionSec: Math.max(0, position),
            durationSec: Math.max(1, duration),
            updatedAt: Number(rec.updatedAt ?? 0) || undefined,
          };
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}
