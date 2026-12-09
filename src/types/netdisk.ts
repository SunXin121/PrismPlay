import type { MediaHttpHeaders } from './media';
import type { Extensible } from './settings';

export interface UcNetdiskSettings {
  enabled: boolean;
  cookie: string;
  token: string;
  savePath: string;
  autoCleanup: boolean;
  maxTempFiles: number;
  maxTempSizeGb: number;
}

export interface BaiduNetdiskSettings {
  enabled: boolean;
  cookie: string;
}

export interface AccountPasswordNetdiskSettings {
  enabled: boolean;
  account: string;
  password: string;
}

export interface CmccNetdiskSettings {
  enabled: boolean;
  authorization: string;
}

export interface Pan115NetdiskSettings {
  enabled: boolean;
  cookie: string;
}

export interface NetdiskSettings {
  uc: UcNetdiskSettings;
  baidu: BaiduNetdiskSettings;
  tianyi: AccountPasswordNetdiskSettings;
  pan123: AccountPasswordNetdiskSettings;
  cmcc: CmccNetdiskSettings;
  pan115: Pan115NetdiskSettings;
}

/** Canonical netdisk stream quality item across Quark and multi-netdisk providers. */
export interface NetdiskQualityItem {
  name: string;
  url: string;
  priority: number;
}

/** Alias retained for Quark playback API signatures. */
export type QuarkPlayUrlItem = NetdiskQualityItem;

export interface QuarkShareFile {
  fid: string;
  name: string;
  displayTitle: string;
  size: number;
  shareFidToken?: string | null;
  pdirFid: string;
  folderPath: string;
  season?: number | null;
  episode?: number | null;
  isOva: boolean;
  qualityTags: string[];
}

export interface QuarkSubtitleFile {
  fid: string;
  name: string;
  size: number;
  shareFidToken?: string | null;
  pdirFid: string;
  folderPath: string;
  matchedVideoFid?: string | null;
}

export interface QuarkSessionInfo {
  id: string;
  title: string;
  shareUrl: string;
  passcode: string;
  shareId: string;
  files: QuarkShareFile[];
  subtitles: QuarkSubtitleFile[];
}

export interface QuarkTransferResult {
  taskId?: string | null;
  fileCount: number;
  targetPath: string;
  skipped: boolean;
}

export interface SavedQuarkFileRecord {
  savedFid: string;
  shareId: string;
  shareFileFid: string;
  folderFid: string;
  folderPath: string;
  fileName: string;
  fileSize: number;
  createdAt: number;
  lastPlayedAt: number;
}

export interface DetectedNetdiskLink {
  provider: string;
  displayName: string;
  url: string;
  passcode: string;
}

export interface NetdiskPlayUrlResult {
  provider: string;
  url: string;
  activeQuality: string;
  qualities: NetdiskQualityItem[];
  headers?: MediaHttpHeaders | null;
  savedFid?: string | null;
  useStreamProxy: boolean;
}

export interface NetdiskSavedFileRecord {
  provider: string;
  savedFid: string;
  shareId: string;
  origFid: string;
  fileName: string;
  size: number;
  folderFid: string;
  lastAccessedAt: number;
  createdAt: number;
}

export interface PansouLink {
  url: string;
  password: string;
  note: string;
  datetime: string;
  source: string;
  images: string[];
}

export interface PansouSearchResult {
  total: number;
  mergedByType: Record<string, PansouLink[]>;
}

export interface PancheckLinkInput {
  url: string;
  password?: string;
  cloudType?: string | null;
}

export interface PancheckLinkResult {
  url: string;
  cloudType: string;
  valid: boolean;
  reason: string;
  rateLimited: boolean;
  fromCache: boolean;
  checkedAt: number;
}

export interface PancheckTaskStatus {
  taskId: string;
  state: Extensible<'running' | 'completed' | 'cancelled'>;
  total: number;
  completed: number;
  validCount: number;
  invalidCount: number;
  results: PancheckLinkResult[];
  createdAt: number;
  updatedAt: number;
}
