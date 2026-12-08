import { looksLikeQuarkLink } from '@/lib/format';
import type {
  MediaEpisodeItem,
  MediaHttpHeaders,
  MediaPlayLine,
  MediaProxyMode,
  PlayContextMeta,
  QuarkSessionInfo,
  QuarkSubtitleFile,
  UnifiedPlaySession,
} from '@/types';

export function quarkSessionToUnified(
  info: QuarkSessionInfo,
  meta?: PlayContextMeta
): UnifiedPlaySession {
  const episodes: MediaEpisodeItem[] = info.files.map((f) => ({
    id: f.fid,
    name: f.name,
    displayTitle: f.displayTitle,
    url: null,
    size: f.size,
    season: f.season ?? null,
    episode: f.episode ?? null,
    isOva: f.isOva,
    qualityTags: f.qualityTags,
    headers: null,
    proxyMode: 'quark',
    needResolve: true,
    rawFid: f.fid,
    folderPath: f.folderPath,
  }));

  return {
    id: info.id,
    sourceKind: 'netdisk:quark',
    sourceKey: 'quark',
    sourceName: '夸克网盘',
    origin: 'vod',
    title: meta?.title || info.title,
    poster: meta?.poster || '',
    backdrop: meta?.backdrop || '',
    year: meta?.year || '',
    overview: meta?.overview || '',
    tmdbId: meta?.tmdbId ?? null,
    mediaType: meta?.mediaType ?? null,
    voteAverage: meta?.voteAverage || 0,
    searchTitle: meta?.searchTitle || meta?.title || info.title,
    vodRemarks: '',
    isAnime: false,
    isDuanju: false,
    shareUrl: info.shareUrl,
    passcode: info.passcode,
    shareId: info.shareId,
    activeLineId: 'default',
    lines: [
      {
        id: 'default',
        name: '夸克原画',
        sourceKey: 'quark',
        episodes,
        headers: null,
        remarks: '',
      },
    ],
    subtitles: info.subtitles.map((s) => ({
      id: s.fid,
      name: s.name,
      urlOrPath: '',
      isLocal: false,
      size: s.size,
      matchedEpisodeId: s.matchedVideoFid ?? null,
      shareFid: s.fid,
    })),
    headers: null,
    proxyMode: 'quark',
  };
}

export function unifiedSubtitlesToQuarkSubtitles(
  session: UnifiedPlaySession
): QuarkSubtitleFile[] {
  return session.subtitles.map((s) => ({
    fid: s.shareFid || s.id,
    name: s.name,
    size: s.size || 0,
    shareFidToken: null,
    pdirFid: '',
    folderPath: '',
    matchedVideoFid: s.matchedEpisodeId ?? null,
  }));
}

function stableHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function deriveTitleFromUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      const seg = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
      if (seg && seg !== 'index.m3u8' && seg !== 'playlist.m3u8') {
        return seg.replace(/\.[a-z0-9]{2,5}$/i, '') || u.hostname;
      }
      return u.hostname;
    }
  } catch {
    // ignore
  }
  const base = trimmed.split(/[/\\]/).filter(Boolean).pop() || trimmed;
  return base.replace(/\.[a-z0-9]{2,5}$/i, '') || '直链播放';
}

export function buildDirectPlaySession(params: {
  url: string;
  title?: string;
  headers?: MediaHttpHeaders | null;
  proxyMode?: MediaProxyMode;
  isLive?: boolean;
  subtitles?: string[];
  sourceKind?: string;
  sourceName?: string;
  id?: string;
  meta?: PlayContextMeta;
}): UnifiedPlaySession {
  const cleanUrl = params.url.trim();
  const isHttp = /^https?:\/\//i.test(cleanUrl);
  const isM3u8 = /\.m3u8?(\?|$|#)/i.test(cleanUrl);
  const isLive = Boolean(params.isLive);
  const sourceKind =
    params.sourceKind || (isLive ? 'live' : isHttp ? 'direct' : 'local');
  const sourceName =
    params.sourceName ||
    (isLive ? '直播流' : !isHttp ? '本地文件' : isM3u8 ? 'HLS / M3U8' : '直链视频');
  const title = params.title?.trim() || params.meta?.title?.trim() || deriveTitleFromUrl(cleanUrl);
  const id = params.id || `${sourceKind}+${stableHash(cleanUrl)}`;
  const proxyMode: MediaProxyMode = params.proxyMode || 'auto';

  const qualityTags: string[] = [];
  if (isLive) qualityTags.push('LIVE');
  else if (isM3u8) qualityTags.push('M3U8');
  else if (!isHttp) qualityTags.push('LOCAL');
  else qualityTags.push('DIRECT');

  const subtitleItems = (params.subtitles || [])
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pathOrUrl, idx) => ({
      id: `sub-${idx}`,
      name: pathOrUrl.split(/[/\\]/).pop() || `字幕 ${idx + 1}`,
      urlOrPath: pathOrUrl,
      isLocal: !/^https?:\/\//i.test(pathOrUrl),
      matchedEpisodeId: 'ep-0',
      shareFid: null,
    }));

  const ep: MediaEpisodeItem = {
    id: 'ep-0',
    name: cleanUrl.split(/[/\\]/).pop()?.split('?')[0] || title,
    displayTitle: title,
    url: cleanUrl,
    size: null,
    season: null,
    episode: isLive ? null : 1,
    isOva: false,
    qualityTags,
    headers: params.headers || null,
    proxyMode,
    needResolve: false,
    rawFid: null,
    folderPath: null,
  };

  return {
    id,
    sourceKind,
    sourceKey: sourceKind,
    sourceName,
    origin: isLive ? 'live' : 'vod',
    title,
    poster: params.meta?.poster || '',
    backdrop: params.meta?.backdrop || '',
    year: params.meta?.year || '',
    overview: params.meta?.overview || '',
    tmdbId: params.meta?.tmdbId ?? null,
    mediaType: params.meta?.mediaType ?? null,
    voteAverage: params.meta?.voteAverage || 0,
    searchTitle: params.meta?.searchTitle || title,
    vodRemarks: isLive ? '直播中' : '',
    isAnime: false,
    isDuanju: false,
    shareUrl: cleanUrl,
    passcode: '',
    shareId: null,
    activeLineId: 'default',
    lines: [
      {
        id: 'default',
        name: sourceName,
        sourceKey: sourceKind,
        episodes: [ep],
        headers: params.headers || null,
        remarks: '',
      },
    ],
    subtitles: subtitleItems,
    headers: params.headers || null,
    proxyMode,
  };
}

export function getActiveLine(
  session: UnifiedPlaySession | null | undefined,
  lineId?: string
): MediaPlayLine | undefined {
  if (!session || session.lines.length === 0) return undefined;
  const target = lineId || session.activeLineId;
  return session.lines.find((l) => l.id === target) || session.lines[0];
}

export function getActiveEpisodes(
  session: UnifiedPlaySession | null | undefined,
  lineId?: string
): MediaEpisodeItem[] {
  return getActiveLine(session, lineId)?.episodes || [];
}

export function mergeHeaders(
  ...items: Array<MediaHttpHeaders | null | undefined>
): MediaHttpHeaders | undefined {
  const out: MediaHttpHeaders = { extra: {} };
  let hasAny = false;
  for (const h of items) {
    if (!h) continue;
    if (h.userAgent?.trim()) {
      out.userAgent = h.userAgent.trim();
      hasAny = true;
    }
    if (h.referer?.trim()) {
      out.referer = h.referer.trim();
      hasAny = true;
    }
    if (h.origin?.trim()) {
      out.origin = h.origin.trim();
      hasAny = true;
    }
    if (h.cookie?.trim()) {
      out.cookie = h.cookie.trim();
      hasAny = true;
    }
    if (h.extra) {
      for (const [k, v] of Object.entries(h.extra)) {
        if (k.trim() && v.trim()) {
          out.extra![k.trim()] = v.trim();
          hasAny = true;
        }
      }
    }
  }
  return hasAny ? out : undefined;
}

export function detectInputPlayKind(
  raw: string
): 'quark' | 'direct_m3u8' | 'direct_url' | 'local' | 'unknown' {
  const t = raw.trim();
  if (!t) return 'unknown';
  if (looksLikeQuarkLink(t)) return 'quark';
  if (/^(?:https?|rtmp|rtsp):\/\//i.test(t)) {
    return /\.m3u8?(\?|$|#)/i.test(t) ? 'direct_m3u8' : 'direct_url';
  }
  if (/^(?:file:\/\/|\/|[a-zA-Z]:\\)/.test(t)) {
    return 'local';
  }
  return 'unknown';
}

export function getSourceBadgeLabel(sourceKind?: string, sourceName?: string): string {
  if (sourceName?.trim()) return sourceName.trim();
  switch (sourceKind) {
    case 'netdisk:quark':
      return '夸克网盘';
    case 'cms':
      return 'CMS 源';
    case 'script':
      return '脚本源';
    case 'tvbox':
      return 'TVBox';
    case 'live':
      return '电视直播';
    case 'weblive':
      return '网络直播';
    case 'local':
      return '本地文件';
    case 'direct':
      return '直链';
    default:
      return sourceKind || '影视';
  }
}

export function isQuarkSession(session: UnifiedPlaySession | null | undefined): boolean {
  return Boolean(session && (session.sourceKind === 'netdisk:quark' || session.sourceKind === 'quark'));
}
