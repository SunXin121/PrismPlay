import type { MediaHttpHeaders } from './media';
import type { ConfigSubscriptionSettings, Extensible } from './settings';

export interface TvBoxBridgeDepotEntry {
  name: string;
  url: string;
}

export interface TvBoxBridgeDepotInfo {
  configUrl: string;
  entries: TvBoxBridgeDepotEntry[];
}

export interface TvBoxBridgeSiteConfig {
  key: string;
  name: string;
  enabled: boolean;
  weight: number;
  api?: string | null;
  unsupported: boolean;
  searchable?: number | null;
  engine?: string | null;
  siteType?: number | null;
}

export interface TvBoxBridgeConfig {
  enabled: boolean;
  baseUrl: string;
  token: string;
  configUrl: string;
  selectedDepotUrl: string;
  depot?: TvBoxBridgeDepotInfo | null;
  sites: TvBoxBridgeSiteConfig[];
  blockedLocalSites: string[];
}

export interface VideoSourceConfig {
  key: string;
  name: string;
  api: string;
  detail: string;
  from: Extensible<'config' | 'custom'>;
  disabled: boolean;
  proxyMode: boolean;
  weight: number;
  sortOrder: number;
  updatedAt: number;
}

export interface UnifiedSourceListItem {
  key: string;
  name: string;
  api: string;
  detail: string;
  kind: Extensible<'cms' | 'tvbox' | 'script'>;
  from: Extensible<'config' | 'custom'>;
  disabled: boolean;
  proxyMode: boolean;
  weight: number;
  isPinned: boolean;
}

export interface CmsCategoryNode {
  id: string;
  name: string;
  pid: string;
}

export interface CmsEpisode {
  name: string;
  url: string;
}

export interface CmsPlayGroup {
  name: string;
  episodes: CmsEpisode[];
}

export interface CmsVideoItem {
  id: string;
  title: string;
  poster: string;
  year: string;
  desc: string;
  typeName: string;
  vodClass: string;
  vodRemarks: string;
  vodTotal?: number | null;
  doubanId?: number | null;
  rating?: number | null;
  source: string;
  sourceName: string;
  sourceKind: Extensible<'cms' | 'tvbox' | 'script'>;
  proxyMode: boolean;
  episodeCount: number;
  playGroups: CmsPlayGroup[];
  episodes: string[];
  episodesTitles: string[];
}

export interface CmsPagedResult {
  categories: CmsCategoryNode[];
  results: CmsVideoItem[];
  total: number;
  page: number;
  pageCount: number;
}

export interface MultiSourceSearchResponse {
  results: CmsVideoItem[];
  searchedSources: number;
  failedSources: number;
}

export type SourceValidationStatus = 'searchable' | 'accessible' | 'timeout' | 'failed';

export interface SourceValidationResult {
  key: string;
  name: string;
  status: Extensible<SourceValidationStatus>;
  latencyMs: number;
  matchCount: number;
  totalCount: number;
  format: string;
  message: string;
}

export interface SourceValidationProgressEvent {
  completed: number;
  total: number;
  result: SourceValidationResult;
}

export interface ConfigFileBundle {
  configFile: string;
  subscription: ConfigSubscriptionSettings;
  cmsCount: number;
  configOriginCount: number;
  customOriginCount: number;
  liveCount: number;
}

export interface ConfigMergeSummary {
  added: number;
  updated: number;
  preservedCustom: number;
  demotedToCustom: number;
  removedConfig: number;
  liveAddedOrUpdated: number;
  customCategoriesCount: number;
  decodedFrom: Extensible<'json' | 'base58'>;
  lastCheck: string;
  configFile: string;
}

export type SourceScriptHook =
  | 'getSources'
  | 'search'
  | 'recommend'
  | 'detail'
  | 'resolvePlayUrl';

export interface SourceScriptRecord {
  id: string;
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  version: string;
  code: string;
  configJson: string;
  createdAt: number;
  updatedAt: number;
  hooks: string[];
}

export interface SourceScriptImportItem {
  key: string;
  name: string;
  description?: string;
  code: string;
  enabled?: boolean;
  config?: Record<string, string>;
}

export interface SourceScriptSummary {
  id: string;
  key: string;
  name: string;
  description: string;
  version: string;
  updatedAt: number;
  hooks: string[];
}

export interface SourceScriptTestResult {
  ok: boolean;
  durationMs: number;
  logs: string[];
  meta?: Record<string, unknown> | null;
  result?: unknown;
  error?: string | null;
  stack?: string | null;
}

export interface ScriptResolvedPlayUrl {
  url: string;
  mediaType: string;
  headers: Record<string, string>;
}

export interface TvBoxBridgeLoadedSite {
  key: string;
  ok: boolean;
  error?: string | null;
  at?: number | null;
}

export interface TvBoxBridgeCompanion {
  running: boolean;
  port: number;
  startedAt: number;
  lastError?: string | null;
}

export interface TvBoxBridgeStatus {
  version: string;
  auth: boolean;
  configLoaded: boolean;
  configUrl?: string | null;
  sites: number;
  loadedSites: TvBoxBridgeLoadedSite[];
  companion?: TvBoxBridgeCompanion | null;
}

export interface TvBoxBridgeSiteInfo {
  key: string;
  name: string;
  type: number;
  api: string;
  usesCompanion?: boolean | null;
  engine?: string | null;
  unsupported?: boolean | null;
  searchable?: number | null;
  loginSiteKey?: string | null;
  loaded?: boolean | null;
  isLocal: boolean;
  blocked: boolean;
  enabled: boolean;
  weight: number;
}

export interface TvBoxBridgeOverview {
  config: TvBoxBridgeConfig;
  activeConfigUrl?: string | null;
  status?: TvBoxBridgeStatus | null;
  statusError?: string | null;
  sites: TvBoxBridgeSiteInfo[];
  syncedLiveCount: number;
}

export interface TvBoxBridgeConfigLoadResult {
  kind: Extensible<'config' | 'depot'>;
  configUrl: string;
  siteCount: number;
  parseCount: number;
  liveCount: number;
  spider: string;
  sites: TvBoxBridgeSiteInfo[];
  entries: TvBoxBridgeDepotEntry[];
  syncedLiveCount: number;
  liveSyncError?: string | null;
  config: TvBoxBridgeConfig;
}

export interface TvBoxBridgePlayResult {
  url: string;
  mediaType: string;
  headers: Record<string, string>;
  needsParse: boolean;
  isLive: boolean;
  relayUrl?: string | null;
}

export interface TvBoxBridgeCredentialStatus {
  ok: boolean;
  configured: boolean;
  updatedAt?: string | null;
}

export interface TvBoxCredentialsSnapshot {
  netdisk: Record<string, TvBoxBridgeCredentialStatus>;
  bili?: TvBoxBridgeCredentialStatus | null;
}

export interface AdFilterTestResult {
  filtered: string;
  originalLines: number;
  filteredLines: number;
  removedSegments: number;
  removedDiscontinuities: number;
  usedCustomCode: boolean;
  durationMs: number;
  error?: string | null;
  logs: string[];
}

export interface SourceProbeCandidate {
  key: string;
  url: string;
  headers?: MediaHttpHeaders | null;
}

export interface SourceProbeResult {
  key: string;
  url: string;
  status: Extensible<'ok' | 'timeout' | 'unreachable' | 'unsupported'>;
  quality: string;
  width?: number | null;
  height?: number | null;
  bandwidthBps?: number | null;
  pingTimeMs: number;
  loadSpeedBps: number;
  score: number;
  fromCache: boolean;
  error?: string | null;
}
