import { api } from '@/lib/api';
import { isQuarkSession, mergeHeaders, rawHeadersToMediaHeaders } from '@/lib/session';
import type {
  MediaEpisodeItem,
  MediaHttpHeaders,
  MediaPlayLine,
  MediaProxyMode,
  UnifiedPlaySession,
} from '@/types';

export interface ResolvedEpisodeTarget {
  url: string;
  headers: MediaHttpHeaders | null;
  proxyMode: MediaProxyMode | (string & {});
  isLive: boolean;
  allowPrivateProxy: boolean;
  taskType: 'm3u8' | 'direct' | 'netdisk';
  hintLabel: string;
}

/**
 * Canonical 4-branch lazy episode URL + HTTP headers resolver shared by
 * `PlayPage` (live/VOD playback) and `DownloadEpisodeSelector` (offline downloader).
 * Preserves authentication/anti-hotlink headers from Script and TVBox resolvers!
 */
export async function resolveEpisodePlayTarget(params: {
  session: UnifiedPlaySession;
  line: MediaPlayLine | undefined;
  episode: MediaEpisodeItem;
  episodeIndex: number;
}): Promise<ResolvedEpisodeTarget> {
  const { session, line, episode, episodeIndex } = params;

  // 1. Quark share episodes
  if (isQuarkSession(session)) {
    const quals = await api.quarkGetEpisodeQualities(
      session.id,
      episodeIndex,
      episode.rawFid ?? undefined
    );
    const best = quals[0];
    if (!best?.url) {
      throw new Error('无夸克直链');
    }
    return {
      url: best.url,
      headers: mergeHeaders(session.headers, line?.headers, episode.headers) ?? null,
      proxyMode: 'quark',
      isLive: false,
      allowPrivateProxy: false,
      taskType: 'netdisk',
      hintLabel: '夸克直链',
    };
  }

  // 2. Multi-netdisk share episodes (UC / Baidu / Tianyi / 123 / CMCC / 115)
  if (session.sourceKind.startsWith('netdisk:') || session.id.startsWith('nd_')) {
    const res = await api.netdiskResolveEpisodeUrl(
      session.id,
      episodeIndex,
      undefined,
      episode.rawFid ?? undefined
    );
    const url = res.url?.trim() || '';
    if (!url) {
      throw new Error('未返回网盘播放直链');
    }
    const headers =
      mergeHeaders(session.headers, line?.headers, episode.headers, res.headers) ?? null;
    return {
      url,
      headers,
      proxyMode: res.useStreamProxy ? 'stream' : 'auto',
      isLive: false,
      allowPrivateProxy: false,
      taskType: url.toLowerCase().includes('.m3u8') ? 'm3u8' : 'netdisk',
      hintLabel: '网盘直链',
    };
  }

  let targetUrl = episode.url?.trim() || session.shareUrl?.trim() || '';
  let extraHeaders: MediaHttpHeaders | null = null;
  let isLive = session.origin === 'live';
  let allowPrivateProxy = false;
  let proxyMode: MediaProxyMode | (string & {}) =
    episode.proxyMode && episode.proxyMode !== 'quark'
      ? episode.proxyMode
      : session.proxyMode && session.proxyMode !== 'quark'
        ? session.proxyMode
        : 'auto';
  let hintLabel = '';

  // 3. QuickJS Script lazy `resolvePlayUrl`
  if (session.sourceKind === 'script' && episode.needResolve) {
    const rawSourceKey = line?.sourceKey || session.sourceKey || '';
    const rest = rawSourceKey.startsWith('script:')
      ? rawSourceKey.slice('script:'.length)
      : rawSourceKey;
    const sep = rest.indexOf(':');
    const scriptKey = sep >= 0 ? rest.slice(0, sep) : rest;
    const subSourceId =
      episode.folderPath || (sep >= 0 ? rest.slice(sep + 1) : '') || line?.remarks || 'default';
    if (scriptKey) {
      const resolved = await api.scriptsResolvePlayUrl({
        scriptKey,
        sourceId: subSourceId,
        episodeIndex,
        playUrl: episode.rawFid || targetUrl,
      });
      if (!resolved.url?.trim()) {
        throw new Error('脚本 resolvePlayUrl 返回空播放地址');
      }
      targetUrl = resolved.url.trim();
      extraHeaders = rawHeadersToMediaHeaders(resolved.headers);
      hintLabel = ' · 脚本解析';
    }
  }

  // 4. TVBox Bridge lazy `POST /api/play`
  if (session.sourceKind === 'tvbox' && episode.needResolve) {
    const siteKey = session.sourceKey.startsWith('tvbox:')
      ? session.sourceKey.slice('tvbox:'.length)
      : session.sourceKey;
    const flag = episode.folderPath || line?.remarks || line?.name || '';
    const resolved = await api.tvboxResolvePlay({
      siteKey,
      flag,
      episodeId: episode.rawFid || targetUrl,
    });
    if (resolved.needsParse) {
      throw new Error('该 TVBox 线路需要网页二次解析（嗅探/P2P），请切换其他线路');
    }
    if (!resolved.url?.trim()) {
      throw new Error('TVBox 桥接未返回有效播放地址');
    }
    isLive = isLive || Boolean(resolved.isLive);
    if (resolved.relayUrl) {
      targetUrl = resolved.relayUrl;
      proxyMode = 'none';
      allowPrivateProxy = true;
      hintLabel = ' · TVBox 中转';
    } else {
      targetUrl = resolved.url.trim();
      extraHeaders = rawHeadersToMediaHeaders(resolved.headers);
      hintLabel = ' · TVBox 直连';
    }
  }

  if (!targetUrl) {
    throw new Error('当前剧集缺少可播放地址');
  }

  const combinedHeaders =
    mergeHeaders(session.headers, line?.headers, episode.headers, extraHeaders) ?? null;

  return {
    url: targetUrl,
    headers: combinedHeaders,
    proxyMode,
    isLive,
    allowPrivateProxy,
    taskType: /\.m3u8?(\?|$|#)/i.test(targetUrl) ? 'm3u8' : 'direct',
    hintLabel,
  };
}
