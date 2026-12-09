import type { MediaHttpHeaders } from './media';
import type { Extensible } from './settings';

export interface DownloadTaskRecord {
  id: string;
  taskType: Extensible<'m3u8' | 'direct' | 'netdisk'>;
  sessionId: string;
  sourceKey: string;
  sourceName: string;
  title: string;
  episodeIndex: number;
  episodeName: string;
  poster: string;
  url: string;
  headersJson: string;
  outputPath: string;
  tempDir: string;
  status: Extensible<
    'queued' | 'downloading' | 'merging' | 'paused' | 'completed' | 'failed' | 'cancelled'
  >;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  downloadedSegments: number;
  totalSegments: number;
  speedBps: number;
  errorMessage: string;
  remuxMp4: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface EnqueueDownloadItem {
  sessionId: string;
  sourceKey?: string;
  sourceName?: string;
  title: string;
  episodeIndex: number;
  episodeName: string;
  poster?: string;
  url: string;
  taskType?: 'm3u8' | 'direct' | 'netdisk';
  headers?: MediaHttpHeaders | null;
  remuxMp4?: boolean;
}

export interface OfflineEpisodeEntry {
  episodeIndex: number;
  episodeName: string;
  outputPath: string;
  sizeBytes: number;
  taskId: string;
}
