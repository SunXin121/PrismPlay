import type { MediaHttpHeaders } from './media';
import type { Extensible } from './settings';
import type { CmsCategoryNode } from './sources';

export interface IptvSourceRecord {
  key: string;
  name: string;
  url: string;
  epgUrl: string;
  ua: string;
  proxyMode: Extensible<'full' | 'm3u8-only' | 'direct'>;
  allowHttp: boolean;
  cfEnhance: boolean;
  enabled: boolean;
  from: Extensible<'custom' | 'config' | 'tvbox'>;
  channelCount: number;
  tvboxChannelsJson?: string | null;
  lastRefreshAt?: number | null;
  lastError: string;
  updatedAt: number;
}

export interface IptvChannelItem {
  id: string;
  sourceKey: string;
  tvgId: string;
  name: string;
  logo: string;
  group: string;
  url: string;
}

export interface IptvChannelLine {
  id: string;
  sourceKey: string;
  url: string;
  label: string;
}

export interface IptvAggregatedChannel {
  key: string;
  name: string;
  tvgId: string;
  logo: string;
  group: string;
  lines: IptvChannelLine[];
}

export interface IptvChannelsPayload {
  sourceKey: string;
  epgUrl: string;
  channels: IptvChannelItem[];
  aggregated: IptvAggregatedChannel[];
  groups: string[];
  updatedAt: number;
}

export interface EpgProgramItem {
  start: string;
  end: string;
  startTs: number;
  endTs: number;
  title: string;
  desc: string;
}

export interface EpgChannelSchedule {
  channel: string;
  epgUrl: string;
  programs: EpgProgramItem[];
  nowIndex?: number | null;
}

export interface IptvLineProbeResult {
  url: string;
  ok: boolean;
  statusCode?: number | null;
  latencyMs: number;
  firstByteMs: number;
  speedBps: number;
  contentType: string;
  error?: string | null;
}

export interface IptvRefreshSummary {
  refreshedCount: number;
  failedCount: number;
  totalChannels: number;
  details: string[];
  message: string;
}

export interface WebLiveSourceRecord {
  id: string;
  platform: Extensible<'huya' | 'bilibili' | 'douyin'>;
  roomId: string;
  name: string;
  category: string;
  avatar: string;
  enabled: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface WebLiveQualityItem {
  label: string;
  url: string;
  format: Extensible<'m3u8' | 'flv'>;
}

export interface WebLiveStreamInfo {
  platform: string;
  roomId: string;
  isLive: boolean;
  title: string;
  anchorName: string;
  avatar: string;
  cover: string;
  url: string;
  format: Extensible<'m3u8' | 'flv'>;
  headers?: MediaHttpHeaders | null;
  qualities: WebLiveQualityItem[];
  message: string;
}

export interface DuanjuSourceInfo {
  key: string;
  name: string;
  api: string;
  typeId: string;
  typeName: string;
  subCategories: CmsCategoryNode[];
}
