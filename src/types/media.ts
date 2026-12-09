import type { Extensible } from './settings';

/** Canonical netdisk stream quality item across Quark and multi-netdisk providers. */
export interface NetdiskQualityItem {
  name: string;
  url: string;
  priority: number;
}

/** Alias retained for Quark playback API signatures. */
export type QuarkPlayUrlItem = NetdiskQualityItem;

export type MediaSourceKind =
  | 'cms'
  | 'script'
  | 'tvbox'
  | 'netdisk:quark'
  | 'netdisk:uc'
  | 'netdisk:baidu'
  | 'netdisk:tianyi'
  | 'netdisk:123'
  | 'netdisk:mobile'
  | 'netdisk:115'
  | 'live'
  | 'weblive'
  | 'local'
  | 'direct'
  | `netdisk:${string}`;

export type MediaProxyMode = 'auto' | 'none' | 'stream' | 'vod_m3u8' | 'live_m3u8' | 'quark';

export interface MediaHttpHeaders {
  userAgent?: string | null;
  referer?: string | null;
  origin?: string | null;
  cookie?: string | null;
  extra?: Record<string, string>;
}

export interface MediaSubtitleItem {
  id: string;
  name: string;
  urlOrPath: string;
  isLocal: boolean;
  lang?: string | null;
  format?: string | null;
  size?: number | null;
  matchedEpisodeId?: string | null;
  shareFid?: string | null;
}

export interface MediaEpisodeItem {
  id: string;
  name: string;
  displayTitle: string;
  url?: string | null;
  size?: number | null;
  season?: number | null;
  episode?: number | null;
  isOva: boolean;
  qualityTags: string[];
  headers?: MediaHttpHeaders | null;
  proxyMode: Extensible<MediaProxyMode>;
  needResolve: boolean;
  rawFid?: string | null;
  folderPath?: string | null;
}

export interface MediaPlayLine {
  id: string;
  name: string;
  sourceKey?: string | null;
  episodes: MediaEpisodeItem[];
  headers?: MediaHttpHeaders | null;
  remarks: string;
}

export interface UnifiedPlaySession {
  id: string;
  sourceKind: Extensible<MediaSourceKind>;
  sourceKey: string;
  sourceName: string;
  origin: Extensible<'vod' | 'live'>;
  title: string;
  poster: string;
  backdrop: string;
  year: string;
  overview: string;
  tmdbId?: number | null;
  mediaType?: string | null;
  voteAverage: number;
  searchTitle: string;
  vodRemarks: string;
  isAnime: boolean;
  isDuanju: boolean;
  shareUrl?: string | null;
  passcode?: string | null;
  shareId?: string | null;
  activeLineId: string;
  lines: MediaPlayLine[];
  subtitles: MediaSubtitleItem[];
  headers?: MediaHttpHeaders | null;
  proxyMode: Extensible<MediaProxyMode>;
}

export interface MpvPlayMediaRequest {
  url: string;
  title: string;
  sessionId: string;
  episodeIndex: number;
  headers?: MediaHttpHeaders | null;
  startSec?: number;
  subtitles?: string[];
  proxyMode?: Extensible<'none' | 'auto' | 'stream' | 'vod_m3u8' | 'live_m3u8'>;
  sourceKey?: string | null;
  isLive?: boolean;
  allowPrivateProxy?: boolean;
  qualityLabel?: string | null;
}

export interface MpvPlayMediaResponse {
  streamUrl: string;
  originalUrl: string;
  proxied: boolean;
  proxyToken?: string | null;
  activeQuality: string;
  embeddedActive: boolean;
  backendUsed: string;
  fallbackNotice?: string | null;
}

export interface StartPlayResponse {
  streamUrl: string;
  savedFileId: string;
  qualities: NetdiskQualityItem[];
  activeQuality: string;
  downloadedSubtitles: string[];
  cleanedTempFiles: number;
  embeddedActive: boolean;
  backendUsed: string;
  fallbackNotice?: string | null;
}

export interface ProxyStats {
  port: number;
  authToken: string;
  speedBytesPerSec: number;
  totalBytesDownloaded: number;
  activeStreams: number;
  activeChunkRequests: number;
  cacheHits: number;
  cacheMisses: number;
  cacheBytes: number;
  urlRefreshes: number;
}

export interface DanmakuAnime {
  animeId: number;
  bangumiId?: string | null;
  animeTitle: string;
  type: string;
  typeDescription: string;
  imageUrl?: string | null;
  startDate?: string | null;
  episodeCount?: number | null;
  rating?: number | null;
  source: string;
}

export interface DanmakuEpisode {
  episodeId: number;
  episodeTitle: string;
}

export interface DanmakuMatchItem {
  episodeId: number;
  animeId: number;
  animeTitle: string;
  episodeTitle: string;
  type: string;
  typeDescription: string;
  shift: number;
  imageUrl?: string | null;
}

export interface DanmakuHeatmapData {
  buckets: number[];
  rawCounts: number[];
  maxCount: number;
  durationSec: number;
}

export interface DanmakuLoadedInfo {
  episodeId: number;
  animeId?: number | null;
  animeTitle: string;
  episodeTitle: string;
  totalCount: number;
  filteredCount: number;
  renderedCount: number;
  fromCache: boolean;
  heatmap?: DanmakuHeatmapData | null;
}

export interface DanmakuRenderItem {
  t: number;
  m: number;
  c: number;
  s: string;
}

export interface DanmakuFilterRule {
  id: number;
  pattern: string;
  isRegex: boolean;
  enabled: boolean;
  note: string;
}

export interface DanmakuMemoryRecord {
  mediaKey: string;
  animeId: number;
  animeTitle: string;
  updatedAt: number;
}

export interface DanmakuCacheStats {
  count: number;
  totalBytes: number;
}

export interface EpisodeProgressEntry {
  positionSec: number;
  durationSec: number;
  updatedAt?: number;
  season?: number | null;
  episode?: number | null;
}

export interface PlayRecord {
  id: string;
  title: string;
  shareUrl: string;
  passcode: string;
  poster: string;
  backdrop: string;
  year: string;
  tmdbId?: number | null;
  mediaType?: string | null;
  episodeIndex: number;
  episodeName: string;
  totalEpisodes: number;
  positionSec: number;
  durationSec: number;
  quality: string;
  updatedAt: number;
  source: string;
  sourceName: string;
  origin: Extensible<'vod' | 'live'>;
  searchTitle: string;
  newEpisodes: number;
  isAnime: boolean;
  isDuanju: boolean;
  line: string;
  episodeProgressJson: string;
}

type PlayRecordDefaultedKeys =
  | 'source'
  | 'sourceName'
  | 'origin'
  | 'searchTitle'
  | 'newEpisodes'
  | 'isAnime'
  | 'isDuanju'
  | 'line'
  | 'episodeProgressJson';

export type PlayRecordInput = Omit<PlayRecord, PlayRecordDefaultedKeys> &
  Partial<Pick<PlayRecord, PlayRecordDefaultedKeys>>;

export interface FavoriteItem {
  key: string;
  itemType: Extensible<'tmdb' | 'quark'>;
  title: string;
  poster: string;
  year: string;
  voteAverage: number;
  mediaType?: string | null;
  tmdbId?: number | null;
  shareUrl?: string | null;
  passcode?: string | null;
  totalEpisodes?: number | null;
  addedAt: number;
  source: string;
  sourceName: string;
  origin: Extensible<'vod' | 'live'>;
  searchTitle: string;
  isCompleted: boolean;
  isInvalid: boolean;
  vodRemarks: string;
}

type FavoriteDefaultedKeys =
  | 'addedAt'
  | 'source'
  | 'sourceName'
  | 'origin'
  | 'searchTitle'
  | 'isCompleted'
  | 'isInvalid'
  | 'vodRemarks';

export type FavoriteItemInput = Omit<FavoriteItem, FavoriteDefaultedKeys> &
  Partial<Pick<FavoriteItem, FavoriteDefaultedKeys>>;

export interface SkipConfig {
  key: string;
  source: string;
  itemId: string;
  enable: boolean;
  introTime: number;
  outroTime: number;
  updatedAt: number;
}

export interface EpisodeFilterRule {
  id: string;
  keyword: string;
  type: 'normal' | 'regex';
  enabled: boolean;
}

export interface EpisodeFilterConfig {
  key: string;
  rules: EpisodeFilterRule[];
  reverseMode: boolean;
  updatedAt: number;
}

export interface EpisodeTitleCorrection {
  key: string;
  titles: Record<string, string>;
  sourceHint: string;
  updatedAt: number;
}

export interface DatabaseInfo {
  schemaVersion: number;
  latestSchemaVersion: number;
  path: string;
  sizeBytes: number;
  playRecordsCount: number;
  favoritesCount: number;
  skipConfigsCount: number;
  globalKvCount: number;
}

export interface MpvTrack {
  id: number;
  trackType: Extensible<'video' | 'audio' | 'sub'>;
  title: string;
  lang: string;
  codec: string;
  selected: boolean;
  external: boolean;
  externalFilename?: string | null;
}

export interface MpvVideoParams {
  width?: number | null;
  height?: number | null;
  pixelformat?: string | null;
  hwPixelformat?: string | null;
  colormatrix?: string | null;
  primaries?: string | null;
  gamma?: string | null;
  dolbyVisionProfile?: number | null;
  videoCodec?: string | null;
  hwdecCurrent?: string | null;
  currentVo?: string | null;
  fps?: number | null;
  videoBitrate?: number | null;
}

export interface MpvState {
  running: boolean;
  connected: boolean;
  embeddedActive: boolean;
  paused: boolean;
  eofReached: boolean;
  timePos: number;
  duration: number;
  cacheDuration: number;
  volume: number;
  muted: boolean;
  speed: number;
  sessionId?: string | null;
  episodeIndex?: number | null;
  mediaTitle: string;
  danmakuVisible: boolean;
  tracks: MpvTrack[];
  videoParams: MpvVideoParams;
  lastError?: string | null;
  activeShaderPreset: string;
  activeShaderScale: number;
  subDelay: number;
  subScale: number;
  subPos: number;
}

export interface ShaderPresetInfo {
  id: string;
  name: string;
  shortName: string;
  description: string;
  category: string;
  recommendedFor: string;
}

export interface PreparedSubtitleInfo {
  originalPath: string;
  preparedPath: string;
  title: string;
  format: string;
  encoding: string;
  converted: boolean;
}

export interface FavoriteUpdateItem {
  key: string;
  title: string;
  sourceName: string;
  oldEpisodes: number;
  newEpisodes: number;
  addedCount: number;
  isInvalid: boolean;
  remoteTitle?: string | null;
  vodRemarks: string;
}

export interface FavoriteUpdateCheckSummary {
  checkedCount: number;
  updatedCount: number;
  invalidCount: number;
  updatedItems: FavoriteUpdateItem[];
  invalidItems: FavoriteUpdateItem[];
  message: string;
}

export interface EmbeddedViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
  visible: boolean;
}

export interface VideoCutoutRect extends EmbeddedViewportRect {
  radius: number;
}

export interface MpvDetectInfo {
  found: boolean;
  path?: string | null;
  version?: string | null;
  os: string;
  isWayland: boolean;
  availableBackends: string[];
  embeddedSupported: boolean;
  embeddedReason?: string | null;
  embeddedMode: Extensible<'libmpv-opengl' | 'libmpv-d3d11' | 'libmpv-wid' | 'unavailable'>;
  nativeWindowHandleAvailable: boolean;
}

export interface PlayContextMeta {
  title?: string;
  poster?: string;
  backdrop?: string;
  year?: string;
  overview?: string;
  tmdbId?: number | null;
  mediaType?: string | null;
  voteAverage?: number;
  initialEpisodeIndex?: number;
  initialEpisodeNumber?: number | null;
  initialSeasonNumber?: number | null;
  initialPositionSec?: number;
  initialDurationSec?: number;
  initialLineId?: string;
  preferredLineName?: string;
  inheritedProgressJson?: string;
  syncedProgressLabel?: string;
  sourceKind?: string;
  sourceName?: string;
  sourceKey?: string;
  searchTitle?: string;
  autoStart?: boolean;
}
