/**
 * Bidirectional MoonTVPlus 47-key Local Preferences <-> `AppSettings` SSoT bridge (ADR-002).
 *
 * Preserves 100% compatibility with MoonTVPlus Web `local-settings-sync.ts` JSON packs
 * while ensuring all 36 `AppSettings`-backed keys read from and mutate `AppSettings` directly
 * instead of diverging in orphaned `localStorage` entries.
 */
import type { AppSettings, HomeModuleConfig } from '@/types';
import { mergeHomeModules } from './settingsDefaults';

export interface LocalPrefMeta {
  key: string;
  label: string;
  group: 'search' | 'player' | 'discover' | 'danmaku' | 'download' | 'home' | 'live';
  kind: 'boolean' | 'string' | 'number';
  defaultValue: string;
  hint?: string;
}

export const LOCAL_SETTINGS_KEYS: string[] = [
  'defaultAggregateSearch',
  'saveLivePlayRecords',
  'liveAutoSpeedTest',
  'enableOptimization',
  'preferStrategy',
  'preferMode',
  'speedTestTimeout',
  'maxConcurrentDownloads',
  'downloadThreadsPerTask',
  'downloadSegmentTimeout',
  'downloadMode',
  'filesystemSavePath',
  'fluidSearch',
  'tmdb_backdrop_disabled',
  'enableTrailers',
  'doubanProxyUrl',
  'doubanDataSource',
  'doubanDataSourceBackup',
  'doubanProxyUrlBackup',
  'animeDataSource',
  'animeDataSourceBackup',
  'animeCustomBaseUrl',
  'animeImageBaseUrl',
  'doubanImageProxyType',
  'doubanImageProxyUrl',
  'doubanImageProxyTypeBackup',
  'doubanImageProxyUrlBackup',
  'tmdbImageBaseUrl',
  'bufferStrategy',
  'nextEpisodePreCache',
  'nextEpisodeDanmakuPreload',
  'disablePlaybackThumbnail',
  'disableDuanjuVertical',
  'disableEpisodeTitleFetch',
  'disableAutoLoadDanmaku',
  'danmakuMaxCount',
  'danmaku_heatmap_disabled',
  'homeBannerEnabled',
  'homeBannerHeightScale',
  'homeContinueWatchingEnabled',
  'homeModules',
  'danmakuTraditionalToSimplified',
  'searchTraditionalToSimplified',
  'exactSearch',
  'quickForwardSeconds',
  'seekStepSeconds',
  'desktopNotificationsEnabled',
];

export const LOCAL_PREF_DEFS: LocalPrefMeta[] = [
  // Search
  { key: 'defaultAggregateSearch', label: '默认聚合同名搜索结果', group: 'search', kind: 'boolean', defaultValue: 'true' },
  { key: 'fluidSearch', label: '启用流式即时搜索', group: 'search', kind: 'boolean', defaultValue: 'true' },
  { key: 'searchTraditionalToSimplified', label: '搜索自动繁简互转 (OpenCC)', group: 'search', kind: 'boolean', defaultValue: 'true' },
  { key: 'exactSearch', label: '默认开启精确匹配', group: 'search', kind: 'boolean', defaultValue: 'false' },
  // Player & Speed Test
  { key: 'disableDuanjuVertical', label: '禁用短剧 9:16 竖屏模式', group: 'player', kind: 'boolean', defaultValue: 'false', hint: '开启后短剧一律走标准横屏播放页' },
  { key: 'enableOptimization', label: '自动测速优选播放源', group: 'player', kind: 'boolean', defaultValue: 'true' },
  { key: 'preferStrategy', label: '优选策略 (balanced/quality/speed)', group: 'player', kind: 'string', defaultValue: 'balanced' },
  { key: 'preferMode', label: '测速模式 (fast/accurate)', group: 'player', kind: 'string', defaultValue: 'fast' },
  { key: 'speedTestTimeout', label: '测速超时 (ms)', group: 'player', kind: 'number', defaultValue: '6000' },
  { key: 'bufferStrategy', label: '缓冲策略 (low/balanced/large/ultra)', group: 'player', kind: 'string', defaultValue: 'balanced' },
  { key: 'nextEpisodePreCache', label: '播至 75% 预加载下一集流', group: 'player', kind: 'boolean', defaultValue: 'false' },
  { key: 'disablePlaybackThumbnail', label: '禁用进度条 ffmpeg 缩略图', group: 'player', kind: 'boolean', defaultValue: 'false' },
  { key: 'disableEpisodeTitleFetch', label: '禁用分集标题自动刮削', group: 'player', kind: 'boolean', defaultValue: 'false' },
  { key: 'seekStepSeconds', label: '方向键快进/快退步长 (秒)', group: 'player', kind: 'number', defaultValue: '5' },
  { key: 'quickForwardSeconds', label: '快捷跳过按钮步长 (秒)', group: 'player', kind: 'number', defaultValue: '30' },
  // Live
  { key: 'saveLivePlayRecords', label: '保存电视直播观看记录', group: 'live', kind: 'boolean', defaultValue: 'true' },
  { key: 'liveAutoSpeedTest', label: '直播频道自动测速选线', group: 'live', kind: 'boolean', defaultValue: 'false' },
  // Danmaku
  { key: 'disableAutoLoadDanmaku', label: '默认关闭自动加载弹幕', group: 'danmaku', kind: 'boolean', defaultValue: 'false' },
  { key: 'nextEpisodeDanmakuPreload', label: '后台预加载下一集弹幕', group: 'danmaku', kind: 'boolean', defaultValue: 'true' },
  { key: 'danmaku_heatmap_disabled', label: '隐藏进度条弹幕热力图', group: 'danmaku', kind: 'boolean', defaultValue: 'false' },
  { key: 'danmakuTraditionalToSimplified', label: '弹幕自动繁转简', group: 'danmaku', kind: 'boolean', defaultValue: 'false' },
  { key: 'danmakuMaxCount', label: '单集最大渲染弹幕数', group: 'danmaku', kind: 'number', defaultValue: '6000' },
  // Discover & Backup Data Sources
  { key: 'tmdb_backdrop_disabled', label: '禁用播放页 TMDB 背景大图', group: 'discover', kind: 'boolean', defaultValue: 'false' },
  { key: 'enableTrailers', label: '启用详情页/播放页预告片', group: 'discover', kind: 'boolean', defaultValue: 'true' },
  { key: 'doubanDataSource', label: '豆瓣主数据源', group: 'discover', kind: 'string', defaultValue: 'direct' },
  { key: 'doubanProxyUrl', label: '豆瓣主代理 URL', group: 'discover', kind: 'string', defaultValue: '' },
  { key: 'doubanDataSourceBackup', label: '豆瓣备用数据源', group: 'discover', kind: 'string', defaultValue: 'cmliussss-cdn-tencent' },
  { key: 'doubanProxyUrlBackup', label: '豆瓣备用代理 URL', group: 'discover', kind: 'string', defaultValue: '' },
  { key: 'doubanImageProxyType', label: '豆瓣图片主代理', group: 'discover', kind: 'string', defaultValue: 'local' },
  { key: 'doubanImageProxyUrl', label: '豆瓣图片主代理 URL', group: 'discover', kind: 'string', defaultValue: '' },
  { key: 'doubanImageProxyTypeBackup', label: '豆瓣图片备用代理', group: 'discover', kind: 'string', defaultValue: 'cdn-tencent' },
  { key: 'doubanImageProxyUrlBackup', label: '豆瓣图片备用代理 URL', group: 'discover', kind: 'string', defaultValue: '' },
  { key: 'animeDataSource', label: 'Bangumi 主数据源', group: 'discover', kind: 'string', defaultValue: 'direct' },
  { key: 'animeDataSourceBackup', label: 'Bangumi 备用数据源', group: 'discover', kind: 'string', defaultValue: 'sakura' },
  { key: 'animeCustomBaseUrl', label: 'Bangumi 自定义 BaseURL', group: 'discover', kind: 'string', defaultValue: '' },
  { key: 'animeImageBaseUrl', label: 'Bangumi 图片反代 BaseURL', group: 'discover', kind: 'string', defaultValue: '' },
  { key: 'tmdbImageBaseUrl', label: 'TMDB 图片 BaseURL', group: 'discover', kind: 'string', defaultValue: 'https://image.tmdb.org' },
  // Download
  { key: 'maxConcurrentDownloads', label: '同时下载任务上限', group: 'download', kind: 'number', defaultValue: '2' },
  { key: 'downloadThreadsPerTask', label: '单任务 M3U8 并发线程', group: 'download', kind: 'number', defaultValue: '6' },
  { key: 'downloadSegmentTimeout', label: '分片超时 (ms)', group: 'download', kind: 'number', defaultValue: '30000' },
  { key: 'downloadMode', label: '下载模式 (native/remux)', group: 'download', kind: 'string', defaultValue: 'native' },
  { key: 'filesystemSavePath', label: '本地保存路径提示', group: 'download', kind: 'string', defaultValue: '' },
  // Home
  { key: 'homeBannerEnabled', label: '显示首页轮播 Banner', group: 'home', kind: 'boolean', defaultValue: 'true' },
  { key: 'homeBannerHeightScale', label: 'Banner 高度比例', group: 'home', kind: 'number', defaultValue: '1' },
  { key: 'homeContinueWatchingEnabled', label: '显示首页继续观看行', group: 'home', kind: 'boolean', defaultValue: 'true' },
  { key: 'homeModules', label: '首页模块顺序 JSON', group: 'home', kind: 'string', defaultValue: '' },
  { key: 'desktopNotificationsEnabled', label: '启用 OS 原生桌面通知', group: 'home', kind: 'boolean', defaultValue: 'true' },
];

export const ALLOWED_LOCAL_KEYS = new Set(LOCAL_SETTINGS_KEYS);
const DEFAULT_BY_KEY = new Map(LOCAL_PREF_DEFS.map((d) => [d.key, d.defaultValue]));

export function readLocalSettingsSnapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof window === 'undefined') return out;
  for (const key of LOCAL_SETTINGS_KEYS) {
    try {
      const val = localStorage.getItem(key);
      if (val !== null) out[key] = val;
    } catch {
      // ignore
    }
  }
  return out;
}

export function applyLocalSettingsSnapshot(data: Record<string, unknown>): number {
  if (typeof window === 'undefined') return 0;
  let applied = 0;
  for (const [key, raw] of Object.entries(data)) {
    if (!ALLOWED_LOCAL_KEYS.has(key)) continue;
    const str = typeof raw === 'string' ? raw : raw == null ? '' : JSON.stringify(raw);
    try {
      localStorage.setItem(key, str);
      applied += 1;
    } catch {
      // ignore
    }
  }
  return applied;
}

export function clearLocalPrefsStorage(): void {
  if (typeof window === 'undefined') return;
  for (const key of LOCAL_SETTINGS_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore
    }
  }
}

export function getLocalBoolPref(key: string, fallback = false): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === 'true';
  } catch {
    return fallback;
  }
}

export function isDuanjuVerticalDisabled(): boolean {
  return getLocalBoolPref('disableDuanjuVertical', false);
}

/**
 * Project the canonical `AppSettings` SSoT (plus any MoonTVPlus web-only auxiliary keys)
 * into the 47-key MoonTVPlus string dictionary.
 */
export function extractLocalPrefsFromSettings(
  settings: AppSettings,
  auxSnapshot: Record<string, string> = readLocalSettingsSnapshot()
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of LOCAL_SETTINGS_KEYS) {
    out[key] = auxSnapshot[key] ?? DEFAULT_BY_KEY.get(key) ?? '';
  }

  // Override all 36 AppSettings-owned keys from the live SSoT
  out.saveLivePlayRecords = String(settings.site.saveLivePlayRecords);
  out.enableOptimization = String(settings.mpv.enableOptimization);
  out.preferStrategy = settings.mpv.optimizationStrategy;
  out.preferMode = settings.mpv.optimizationMode;
  out.speedTestTimeout = String(settings.mpv.optimizationTimeoutMs);
  out.bufferStrategy = settings.mpv.bufferPreset;
  out.nextEpisodePreCache = String(settings.mpv.preloadNextEpisode);
  out.disablePlaybackThumbnail = String(settings.mpv.disablePlaybackThumbnail);
  out.seekStepSeconds = String(settings.mpv.seekStepSeconds);
  out.quickForwardSeconds = String(settings.mpv.quickForwardSeconds);

  out.maxConcurrentDownloads = String(settings.download.maxConcurrentTasks);
  out.downloadThreadsPerTask = String(settings.download.threadsPerTask);
  out.downloadMode = settings.download.remuxMp4 ? 'remux' : 'native';
  out.filesystemSavePath = settings.download.downloadDir;

  out.doubanDataSource = settings.douban.primaryProxyType;
  out.doubanProxyUrl = settings.douban.primaryProxyUrl;
  out.doubanDataSourceBackup = settings.douban.backupProxyType;
  out.doubanProxyUrlBackup = settings.douban.backupProxyUrl;
  out.doubanImageProxyType = settings.douban.imageProxyMode;
  out.doubanImageProxyUrl = settings.douban.imageCustomBaseUrl;

  out.animeDataSource = settings.anime.bangumiSource;
  out.animeDataSourceBackup = settings.anime.bangumiBackupSource;
  out.animeCustomBaseUrl = settings.anime.bangumiCustomBaseUrl;
  out.animeImageBaseUrl = settings.anime.bangumiImageCustomBaseUrl;

  out.tmdbImageBaseUrl = settings.tmdb.imageBaseUrl;

  out.disableAutoLoadDanmaku = String(!settings.danmaku.defaultAutoLoad);
  out.nextEpisodeDanmakuPreload = String(settings.danmaku.preloadNext);
  out.danmaku_heatmap_disabled = String(!settings.danmaku.heatmapEnabled);
  out.danmakuTraditionalToSimplified = String(settings.danmaku.traditionalToSimplified);
  out.danmakuMaxCount = String(settings.danmaku.maxCount);

  out.homeBannerEnabled = String(settings.home.bannerEnabled);
  out.homeBannerHeightScale = String(settings.home.bannerHeightScale);
  out.homeModules = JSON.stringify(settings.home.modules);

  out.desktopNotificationsEnabled = String(settings.appearance.desktopNotificationsEnabled);

  return out;
}

const parseBool = (raw: string, fallback: boolean): boolean => {
  const s = raw.trim().toLowerCase();
  if (s === 'true' || s === '1') return true;
  if (s === 'false' || s === '0') return false;
  return fallback;
};

const parseClampedNumber = (
  raw: string,
  fallback: number,
  min: number,
  max: number
): number => {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/**
 * Apply a partial or full 47-key MoonTVPlus dictionary directly onto `AppSettings`
 * while syncing MoonTVPlus web compatibility keys into `localStorage`.
 */
export function applyLocalPrefsToSettings(
  settings: AppSettings,
  data: Record<string, unknown>
): { nextSettings: AppSettings; appliedCount: number } {
  let next: AppSettings = {
    ...settings,
    site: { ...settings.site },
    mpv: { ...settings.mpv },
    download: { ...settings.download },
    douban: { ...settings.douban },
    anime: { ...settings.anime },
    tmdb: { ...settings.tmdb },
    danmaku: { ...settings.danmaku },
    home: { ...settings.home },
    appearance: { ...settings.appearance },
  };
  let appliedCount = 0;

  for (const [key, rawVal] of Object.entries(data)) {
    if (!ALLOWED_LOCAL_KEYS.has(key)) continue;
    const str = typeof rawVal === 'string' ? rawVal : rawVal == null ? '' : JSON.stringify(rawVal);
    appliedCount += 1;

    // Keep auxiliary localStorage mirror synchronized for MoonTVPlus export packs & web-only keys
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(key, str);
      } catch {
        // ignore
      }
    }

    switch (key) {
      case 'saveLivePlayRecords':
        next.site.saveLivePlayRecords = parseBool(str, next.site.saveLivePlayRecords);
        break;
      case 'enableOptimization':
        next.mpv.enableOptimization = parseBool(str, next.mpv.enableOptimization);
        break;
      case 'preferStrategy':
        if (str === 'balanced' || str === 'quality' || str === 'speed') {
          next.mpv.optimizationStrategy = str;
        }
        break;
      case 'preferMode':
        if (str === 'fast' || str === 'accurate') {
          next.mpv.optimizationMode = str;
        }
        break;
      case 'speedTestTimeout':
        next.mpv.optimizationTimeoutMs = Math.round(
          parseClampedNumber(str, next.mpv.optimizationTimeoutMs, 1000, 60000)
        );
        break;
      case 'bufferStrategy':
        if (str === 'low' || str === 'balanced' || str === 'large' || str === 'ultra') {
          next.mpv.bufferPreset = str;
        }
        break;
      case 'nextEpisodePreCache':
        next.mpv.preloadNextEpisode = parseBool(str, next.mpv.preloadNextEpisode);
        break;
      case 'disablePlaybackThumbnail':
        next.mpv.disablePlaybackThumbnail = parseBool(str, next.mpv.disablePlaybackThumbnail);
        break;
      case 'seekStepSeconds':
        next.mpv.seekStepSeconds = Math.round(
          parseClampedNumber(str, next.mpv.seekStepSeconds, 1, 120)
        );
        break;
      case 'quickForwardSeconds':
        next.mpv.quickForwardSeconds = Math.round(
          parseClampedNumber(str, next.mpv.quickForwardSeconds, 5, 600)
        );
        break;
      case 'maxConcurrentDownloads':
        next.download.maxConcurrentTasks = Math.round(
          parseClampedNumber(str, next.download.maxConcurrentTasks, 1, 16)
        );
        break;
      case 'downloadThreadsPerTask':
        next.download.threadsPerTask = Math.round(
          parseClampedNumber(str, next.download.threadsPerTask, 1, 32)
        );
        break;
      case 'downloadMode':
        if (str === 'remux' || str === 'native') {
          next.download.remuxMp4 = str === 'remux';
        }
        break;
      case 'filesystemSavePath':
        next.download.downloadDir = str.trim();
        break;
      case 'doubanDataSource':
        if (str.trim()) next.douban.primaryProxyType = str.trim();
        break;
      case 'doubanProxyUrl':
        next.douban.primaryProxyUrl = str.trim();
        break;
      case 'doubanDataSourceBackup':
        if (str.trim()) next.douban.backupProxyType = str.trim();
        break;
      case 'doubanProxyUrlBackup':
        next.douban.backupProxyUrl = str.trim();
        break;
      case 'doubanImageProxyType':
        if (str.trim()) next.douban.imageProxyMode = str.trim();
        break;
      case 'doubanImageProxyUrl':
        next.douban.imageCustomBaseUrl = str.trim();
        break;
      case 'animeDataSource':
        if (str.trim()) next.anime.bangumiSource = str.trim();
        break;
      case 'animeDataSourceBackup':
        if (str.trim()) next.anime.bangumiBackupSource = str.trim();
        break;
      case 'animeCustomBaseUrl':
        next.anime.bangumiCustomBaseUrl = str.trim();
        break;
      case 'animeImageBaseUrl':
        next.anime.bangumiImageCustomBaseUrl = str.trim();
        break;
      case 'tmdbImageBaseUrl':
        if (str.trim()) next.tmdb.imageBaseUrl = str.trim();
        break;
      case 'disableAutoLoadDanmaku':
        next.danmaku.defaultAutoLoad = !parseBool(str, !next.danmaku.defaultAutoLoad);
        break;
      case 'nextEpisodeDanmakuPreload':
        next.danmaku.preloadNext = parseBool(str, next.danmaku.preloadNext);
        break;
      case 'danmaku_heatmap_disabled':
        next.danmaku.heatmapEnabled = !parseBool(str, !next.danmaku.heatmapEnabled);
        break;
      case 'danmakuTraditionalToSimplified':
        next.danmaku.traditionalToSimplified = parseBool(
          str,
          next.danmaku.traditionalToSimplified
        );
        break;
      case 'danmakuMaxCount':
        next.danmaku.maxCount = Math.round(
          parseClampedNumber(str, next.danmaku.maxCount, 100, 50000)
        );
        break;
      case 'homeBannerEnabled':
        next.home.bannerEnabled = parseBool(str, next.home.bannerEnabled);
        break;
      case 'homeBannerHeightScale':
        next.home.bannerHeightScale = parseClampedNumber(str, next.home.bannerHeightScale, 0.5, 2);
        break;
      case 'homeModules':
        if (str.trim()) {
          try {
            const parsed = JSON.parse(str) as HomeModuleConfig[];
            if (Array.isArray(parsed)) {
              next.home.modules = mergeHomeModules(parsed);
            }
          } catch {
            // ignore invalid JSON
          }
        }
        break;
      case 'desktopNotificationsEnabled':
        next.appearance.desktopNotificationsEnabled = parseBool(
          str,
          next.appearance.desktopNotificationsEnabled
        );
        break;
      default:
        break;
    }
  }

  return { nextSettings: next, appliedCount };
}
