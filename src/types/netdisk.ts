import type { MediaHttpHeaders, NetdiskQualityItem } from './media';
import type { Extensible } from './settings';

export interface QuarkSubtitleFile {
  fid: string;
  name: string;
  size: number;
  shareFidToken?: string | null;
  pdirFid: string;
  folderPath: string;
  matchedVideoFid?: string | null;
}

export interface QuarkTransferResult {
  taskId?: string | null;
  fileCount: number;
  targetPath: string;
  skipped: boolean;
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
  folderPath: string;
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
  note?: string | null;
  expectedEpisodes?: number | null;
}

export type PancheckContentStatus = 'complete' | 'incomplete' | 'empty' | 'unchecked';

export interface PancheckLinkResult {
  url: string;
  cloudType: string;
  valid: boolean;
  reason: string;
  rateLimited: boolean;
  fromCache: boolean;
  checkedAt: number;
  contentStatus: Extensible<PancheckContentStatus>;
  episodeCount?: number | null;
  videoFileCount?: number | null;
  versionCount?: number | null;
  episodeRange?: string | null;
  missingEpisodes: number[];
  missingSummary?: string | null;
  truncated: boolean;
}

export interface PancheckTaskStatus {
  taskId: string;
  state: Extensible<'running' | 'completed' | 'cancelled'>;
  total: number;
  completed: number;
  validCount: number;
  invalidCount: number;
  incompleteCount: number;
  results: PancheckLinkResult[];
  createdAt: number;
  updatedAt: number;
}
