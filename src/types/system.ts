import type { Extensible } from './settings';

export interface ScheduledTaskInfo {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  intervalSecs: number;
  cooldownSecs: number;
  lastRunAt?: number | null;
  nextRunAt?: number | null;
  lastStatus: Extensible<'idle' | 'running' | 'success' | 'error' | 'skipped'>;
  lastMessage: string;
  lastDurationMs?: number | null;
  runCount: number;
  running: boolean;
  cooldownRemainingSecs: number;
  builtin: boolean;
}

export interface ScheduledTaskLogEntry {
  id: string;
  taskId: string;
  taskName: string;
  trigger: Extensible<'auto' | 'manual'>;
  status: Extensible<'started' | 'progress' | 'success' | 'error' | 'skipped'>;
  progress?: number | null;
  message: string;
  timestamp: number;
  durationMs?: number | null;
}

export interface ScheduledTaskTriggerResult {
  taskId: string;
  executed: boolean;
  status: Extensible<'success' | 'error' | 'skipped'>;
  message: string;
  durationMs?: number | null;
  cooldownRemainingSecs: number;
}

export interface NotificationRecord {
  id: string;
  kind: Extensible<'favorite_update' | 'system' | 'announcement'>;
  title: string;
  content: string;
  linkJson: string;
  isRead: boolean;
  createdAt: number;
}

export interface MigrationImportResult {
  detectedFormat: Extensible<'prismplay-desktop' | 'moontvplus-web'>;
  settingsImported: boolean;
  sourcesImported: number;
  scriptsImported: number;
  playRecordsImported: number;
  favoritesImported: number;
  searchHistoryImported: number;
  skipConfigsImported: number;
  episodeFiltersImported: number;
  correctionsImported: number;
  danmakuFiltersImported: number;
  iptvSourcesImported: number;
  webLiveSourcesImported: number;
  localPrefsImported: number;
  warnings: string[];
  message: string;
}

export interface VersionCheckResult {
  currentVersion: string;
  upstreamBaseline: string;
  latestVersion?: string | null;
  status: Extensible<'has_update' | 'no_update' | 'fetch_failed'>;
  hasUpdate: boolean;
  releaseUrl: string;
  changelog: string;
  checkedAt: number;
  message: string;
}

export interface AppMetaInfo {
  version: string;
  upstreamBaseline: string;
  os: string;
  arch: string;
  executable: string;
}

export interface DeepLinkAction {
  rawUrl: string;
  action: Extensible<'play' | 'search' | 'open'>;
  url?: string | null;
  query?: string | null;
  route?: string | null;
  title?: string | null;
}
