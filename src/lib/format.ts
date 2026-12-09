export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(val >= 10 ? 1 : 2)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatRelativeTime(unixSec: number): string {
  if (!unixSec) return '';
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSec);
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} 天前`;
  return new Date(unixSec * 1000).toLocaleDateString('zh-CN');
}

export function extractYear(date?: string | null): string {
  if (!date) return '';
  const m = date.match(/\d{4}/);
  return m ? m[0] : '';
}

export function looksLikeQuarkLink(text: string): boolean {
  return /https?:\/\/(?:pan\.quark\.cn|pan\.qoark\.cn)\/s\/[A-Za-z0-9_-]+/i.test(text);
}

export function extractQuarkLinkParts(text: string): { url: string; passcode: string } {
  const urlMatch = text.match(/https?:\/\/(?:pan\.quark\.cn|pan\.qoark\.cn)[^\s\u4e00-\u9fff]+/i);
  const rawUrl = urlMatch ? urlMatch[0].replace(/[/)\]】）,，。]+$/, '') : text.trim();
  let passcode = '';
  try {
    const u = new URL(rawUrl);
    passcode = u.searchParams.get('pwd') || u.searchParams.get('passcode') || '';
  } catch {
    // ignore
  }
  if (!passcode) {
    const pwdMatch = text.match(/(?:提取码|密码|pwd|passcode)\s*[:：=]?\s*([A-Za-z0-9]{4,8})/i);
    if (pwdMatch?.[1]) passcode = pwdMatch[1];
  }
  return { url: rawUrl, passcode };
}

export function extractNoteTags(text: string): string[] {
  const u = (text || '').toUpperCase();
  const tags: string[] = [];
  if (u.includes('REMUX') || u.includes('原盘') || u.includes('BDMV')) tags.push('Remux');
  if (u.includes('4K') || u.includes('2160P') || u.includes('UHD')) tags.push('4K');
  else if (u.includes('1080P')) tags.push('1080P');
  if (u.includes('杜比') || u.includes('DOVI') || u.includes('DOLBY VISION') || /[\s.[(]DV[\s.\])]/.test(u))
    tags.push('杜比视界');
  if (u.includes('HDR10+')) tags.push('HDR10+');
  else if (u.includes('HDR')) tags.push('HDR');
  if (u.includes('60FPS') || u.includes('60帧') || u.includes('高帧率') || u.includes('120FPS'))
    tags.push('高帧率');
  if (u.includes('ATMOS') || u.includes('全景声')) tags.push('全景声');
  if (u.includes('高码')) tags.push('高码率');
  if (u.includes('中字') || u.includes('双语') || u.includes('特效字幕') || u.includes('简繁'))
    tags.push('中字');
  return tags;
}

export const CLOUD_TYPE_LABELS: Record<string, string> = {
  quark: '夸克网盘',
  uc: 'UC网盘',
  baidu: '百度网盘',
  aliyun: '阿里云盘',
  '115': '115网盘',
  pan115: '115网盘',
  '123': '123云盘',
  pan123: '123云盘',
  tianyi: '天翼云盘',
  mobile: '移动云盘',
  cmcc: '移动云盘',
  '139': '移动云盘',
  xunlei: '迅雷云盘',
  pikpak: 'PikPak',
  magnet: '磁力',
  ed2k: '电驴',
  http: '直链',
};

export const CLOUD_TYPE_COLORS: Record<string, string> = {
  quark: 'bg-purple-500/15 text-purple-600 dark:text-purple-300 border-purple-500/30',
  uc: 'bg-orange-500/15 text-orange-600 dark:text-orange-300 border-orange-500/30',
  baidu: 'bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/30',
  aliyun: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30',
  '115': 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-500/30',
  pan115: 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-500/30',
  '123': 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border-cyan-500/30',
  pan123: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border-cyan-500/30',
  tianyi: 'bg-red-500/15 text-red-600 dark:text-red-300 border-red-500/30',
  mobile: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30',
  cmcc: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30',
  '139': 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30',
  xunlei: 'bg-amber-500/15 text-amber-600 dark:text-amber-300 border-amber-500/30',
};

export type PlayableNetdiskProvider =
  | 'quark'
  | 'uc'
  | 'baidu'
  | 'tianyi'
  | 'pan123'
  | 'cmcc'
  | 'pan115';

export function normalizeCloudToProvider(raw?: string | null): PlayableNetdiskProvider | null {
  const k = (raw || '').trim().toLowerCase().replace(/^netdisk:/, '');
  if (k === 'quark') return 'quark';
  if (k === 'uc') return 'uc';
  if (k === 'baidu' || k === 'bd') return 'baidu';
  if (k === 'tianyi' || k === '189') return 'tianyi';
  if (k === '123' || k === 'pan123' || k === '123pan') return 'pan123';
  if (k === 'mobile' || k === 'cmcc' || k === '139' || k === 'caiyun') return 'cmcc';
  if (k === '115' || k === 'pan115') return 'pan115';
  return null;
}

export const PROVIDER_TO_PANSOU_CLOUD: Record<PlayableNetdiskProvider, string> = {
  quark: 'quark',
  uc: 'uc',
  baidu: 'baidu',
  tianyi: 'tianyi',
  pan123: '123',
  cmcc: 'mobile',
  pan115: '115',
};

export interface NetdiskEnabledInput {
  quark?: { enabled?: boolean };
  netdisk?: {
    uc?: { enabled?: boolean };
    baidu?: { enabled?: boolean };
    tianyi?: { enabled?: boolean };
    pan123?: { enabled?: boolean };
    cmcc?: { enabled?: boolean };
    pan115?: { enabled?: boolean };
  };
}

export function getEnabledNetdiskProviders(settings: NetdiskEnabledInput): PlayableNetdiskProvider[] {
  const out: PlayableNetdiskProvider[] = [];
  if (settings.quark?.enabled) out.push('quark');
  if (settings.netdisk?.uc?.enabled) out.push('uc');
  if (settings.netdisk?.baidu?.enabled) out.push('baidu');
  if (settings.netdisk?.tianyi?.enabled) out.push('tianyi');
  if (settings.netdisk?.pan123?.enabled) out.push('pan123');
  if (settings.netdisk?.cmcc?.enabled) out.push('cmcc');
  if (settings.netdisk?.pan115?.enabled) out.push('pan115');
  return out;
}

export function getEnabledPansouCloudTypes(settings: NetdiskEnabledInput): string[] {
  return getEnabledNetdiskProviders(settings).map((p) => PROVIDER_TO_PANSOU_CLOUD[p]);
}

export function isPancheckResultHealthy(st?: {
  valid: boolean;
  rateLimited?: boolean;
  contentStatus?: string;
} | null): boolean {
  if (!st) return false;
  return (
    st.valid &&
    !st.rateLimited &&
    st.contentStatus !== 'incomplete' &&
    st.contentStatus !== 'empty'
  );
}

export const CHECKABLE_PANSOU_CLOUDS = new Set([
  'quark',
  'uc',
  'baidu',
  'aliyun',
  'tianyi',
  'mobile',
  'cmcc',
  '139',
  '115',
  'pan115',
  '123',
  'pan123',
  'xunlei',
  'http',
]);

export interface PancheckQueueLinkLike {
  url: string;
  password?: string;
  note?: string;
}

export interface PancheckQueueInput {
  url: string;
  password: string;
  cloudType: string;
  note: string | null;
}

/**
 * Build a deduplicated, round-robin interleaved pancheck batch across all
 * ordered cloud buckets so every enabled netdisk receives timely liveness
 * verification without hammering a single provider consecutively.
 */
export function buildPancheckBatchInputs(
  mergedByType: Record<string, PancheckQueueLinkLike[]>,
  orderedCloudKeys: string[],
  options?: { maxPerCloud?: number; maxTotal?: number }
): PancheckQueueInput[] {
  const maxPerCloud = options?.maxPerCloud ?? 100;
  const maxTotal = options?.maxTotal ?? 300;
  if (maxPerCloud <= 0 || maxTotal <= 0) return [];

  const buckets: Array<{ cloudType: string; items: PancheckQueueLinkLike[] }> = [];
  for (const cloudKey of orderedCloudKeys) {
    if (!CHECKABLE_PANSOU_CLOUDS.has(cloudKey.toLowerCase())) continue;
    const rawList = mergedByType[cloudKey] || [];
    const seenInCloud = new Set<string>();
    const deduped: PancheckQueueLinkLike[] = [];
    for (const item of rawList) {
      const cleanUrl = (item.url || '').trim();
      if (!cleanUrl || seenInCloud.has(cleanUrl)) continue;
      seenInCloud.add(cleanUrl);
      deduped.push({ ...item, url: cleanUrl });
      if (deduped.length >= maxPerCloud) break;
    }
    if (deduped.length > 0) {
      buckets.push({
        cloudType: normalizeCloudToProvider(cloudKey) || cloudKey,
        items: deduped,
      });
    }
  }

  const out: PancheckQueueInput[] = [];
  const seenGlobal = new Set<string>();
  let round = 0;
  while (out.length < maxTotal) {
    let addedInRound = false;
    for (const bucket of buckets) {
      if (round >= bucket.items.length) continue;
      addedInRound = true;
      const item = bucket.items[round];
      if (seenGlobal.has(item.url)) continue;
      seenGlobal.add(item.url);
      out.push({
        url: item.url,
        password: item.password || '',
        cloudType: bucket.cloudType,
        note: item.note || null,
      });
      if (out.length >= maxTotal) break;
    }
    if (!addedInRound) break;
    round += 1;
  }
  return out;
}

export function filterHealthyPansouLinks<T extends { url: string }>(
  list: T[],
  checkMap: Record<
    string,
    { valid: boolean; rateLimited?: boolean; contentStatus?: string } | undefined
  >
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of list) {
    const cleanUrl = (item.url || '').trim();
    if (!cleanUrl || seen.has(cleanUrl)) continue;
    seen.add(cleanUrl);
    if (isPancheckResultHealthy(checkMap[cleanUrl])) {
      out.push(item);
    }
  }
  return out;
}

export function detectNetdiskLinkLocal(
  text: string
): { provider: PlayableNetdiskProvider; displayName: string; url: string; passcode: string } | null {
  const raw = (text || '').trim();
  if (!raw) return null;
  const rules: Array<{ provider: PlayableNetdiskProvider; displayName: string; re: RegExp }> = [
    { provider: 'quark', displayName: '夸克网盘', re: /https?:\/\/(?:pan\.quark\.cn|pan\.qoark\.cn)\/s\/[A-Za-z0-9_-]+[^\s\u4e00-\u9fff]*/i },
    { provider: 'uc', displayName: 'UC网盘', re: /https?:\/\/(?:drive\.uc\.cn|fast\.uc\.cn)\/s\/[A-Za-z0-9_-]+[^\s\u4e00-\u9fff]*/i },
    { provider: 'baidu', displayName: '百度网盘', re: /https?:\/\/(?:pan|yun)\.baidu\.com\/(?:s\/[A-Za-z0-9_-]+|share\/init\?surl=[A-Za-z0-9_-]+)[^\s\u4e00-\u9fff]*/i },
    { provider: 'tianyi', displayName: '天翼云盘', re: /https?:\/\/cloud\.189\.cn\/(?:t\/[A-Za-z0-9_-]+|web\/share\?code=[A-Za-z0-9_-]+)[^\s\u4e00-\u9fff]*/i },
    { provider: 'pan123', displayName: '123云盘', re: /https?:\/\/(?:www\.)?(?:123pan\.com|123pan\.cn|123684\.com|123865\.com|123912\.com|123592\.com)\/s\/[A-Za-z0-9_-]+[^\s\u4e00-\u9fff]*/i },
    { provider: 'cmcc', displayName: '移动云盘', re: /https?:\/\/(?:yun\.139\.com|caiyun\.139\.com)[^\s\u4e00-\u9fff]+/i },
    { provider: 'pan115', displayName: '115网盘', re: /https?:\/\/(?:115\.com|115cdn\.com|anxia\.com)\/s\/[A-Za-z0-9_-]+[^\s\u4e00-\u9fff]*/i },
  ];
  for (const r of rules) {
    const m = raw.match(r.re);
    if (m) {
      const url = m[0].replace(/[/)\]】）,，。]+$/, '');
      let passcode = '';
      try {
        const u = new URL(url);
        passcode = u.searchParams.get('pwd') || u.searchParams.get('password') || u.searchParams.get('passcode') || '';
      } catch {
        // ignore
      }
      if (!passcode) {
        const pm = raw.match(/(?:提取码|访问码|密码|口令|pwd|password|passcode)\s*[:：=]?\s*([A-Za-z0-9]{4,8})/i);
        if (pm?.[1]) passcode = pm[1];
      }
      return { provider: r.provider, displayName: r.displayName, url, passcode };
    }
  }
  return null;
}

export const TMDB_GENRE_MAP: Record<number, string> = {
  28: '动作',
  12: '冒险',
  16: '动画',
  35: '喜剧',
  80: '犯罪',
  99: '纪录片',
  18: '剧情',
  10751: '家庭',
  14: '奇幻',
  36: '历史',
  27: '恐怖',
  10402: '音乐',
  9648: '悬疑',
  10749: '爱情',
  878: '科幻',
  10770: '电视电影',
  53: '惊悚',
  10752: '战争',
  37: '西部',
  10759: '动作冒险',
  10762: '儿童',
  10763: '新闻',
  10764: '真人秀',
  10765: '科幻奇幻',
  10766: '肥皂剧',
  10767: '脱口秀',
  10768: '战争政治',
};

export function getGenreNames(ids?: number[]): string[] {
  if (!ids) return [];
  return ids.map((id) => TMDB_GENRE_MAP[id]).filter(Boolean);
}

export function stripDanmakuSource(title?: string | null): string {
  if (!title) return '';
  return title.replace(/【[^】]*】/g, '').replace(/\s+/g, ' ').trim();
}
