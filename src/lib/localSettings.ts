/**
 * Phase 7 (T7.3): 47-key Local Preferences Whitelist mirrored directly from
 * MoonTVPlus `src/lib/local-settings-sync.ts`, synced between `localStorage` & SQLite `global_kv`.
 */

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
  { key: 'nextEpisodePreCache', label: '播至 75% 预加载下一集流', group: 'player', kind: 'boolean', defaultValue: 'true' },
  { key: 'disablePlaybackThumbnail', label: '禁用进度条 ffmpeg 缩略图', group: 'player', kind: 'boolean', defaultValue: 'false' },
  { key: 'disableEpisodeTitleFetch', label: '禁用分集标题自动刮削', group: 'player', kind: 'boolean', defaultValue: 'false' },
  { key: 'seekStepSeconds', label: '方向键快进/快退步长 (秒)', group: 'player', kind: 'number', defaultValue: '10' },
  { key: 'quickForwardSeconds', label: '快捷跳过按钮步长 (秒)', group: 'player', kind: 'number', defaultValue: '85' },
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
