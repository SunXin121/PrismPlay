import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CheckSquare, Download, Loader2, Square, X } from 'lucide-react';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { getActiveEpisodes, getActiveLine, isQuarkSession } from '@/lib/session';
import { useApp } from '@/store/appStore';
import type { EnqueueDownloadItem, UnifiedPlaySession } from '@/types';

interface DownloadEpisodeSelectorProps {
  open: boolean;
  onClose: () => void;
  session: UnifiedPlaySession;
  activeLineId: string;
  displayTitle: string;
  poster?: string;
  currentEpisodeIndex: number;
  offlineIndices: Set<number>;
  onEnqueued?: () => void;
}

/** Phase 6 (T6.3): Batch episode download selector supporting M3U8, direct & resolved Quark/Netdisk/Script/TVBox links. */
export const DownloadEpisodeSelector: React.FC<DownloadEpisodeSelectorProps> = ({
  open,
  onClose,
  session,
  activeLineId,
  displayTitle,
  poster,
  currentEpisodeIndex,
  offlineIndices,
  onEnqueued,
}) => {
  const { settings, navigate, showToast } = useApp();
  const episodes = getActiveEpisodes(session, activeLineId);
  const line = getActiveLine(session, activeLineId);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [remuxMp4, setRemuxMp4] = useState<boolean>(Boolean(settings.download?.remuxMp4));
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setRemuxMp4(Boolean(settings.download?.remuxMp4));
    if (!offlineIndices.has(currentEpisodeIndex)) {
      setSelected(new Set([currentEpisodeIndex]));
    } else {
      setSelected(new Set());
    }
  }, [open, currentEpisodeIndex, offlineIndices, settings.download?.remuxMp4]);

  if (!open || typeof document === 'undefined') return null;

  const toggleIdx = (idx: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const selectAllPending = () => {
    const next = new Set<number>();
    episodes.forEach((_, idx) => {
      if (!offlineIndices.has(idx)) next.add(idx);
    });
    setSelected(next);
  };

  const handleSubmit = async () => {
    if (!isTauriRuntime() || selected.size === 0) return;
    setSubmitting(true);
    try {
      const indices = Array.from(selected).sort((a, b) => a - b);
      const items: EnqueueDownloadItem[] = [];
      let failedResolve = 0;

      for (const idx of indices) {
        const ep = episodes[idx];
        if (!ep) continue;
        let url = ep.url?.trim() || '';
        let headers = ep.headers || line?.headers || session.headers || null;
        let taskType: 'm3u8' | 'direct' | 'netdisk' | undefined;

        try {
          if (isQuarkSession(session)) {
            const quals = await api.quarkGetEpisodeQualities(session.id, idx);
            const best = quals[0];
            if (!best?.url) throw new Error('无夸克直链');
            url = best.url;
            taskType = 'netdisk';
          } else if (session.sourceKind.startsWith('netdisk:') || session.id.startsWith('nd_')) {
            const res = await api.netdiskResolveEpisodeUrl(session.id, idx);
            url = res.url;
            headers = res.headers ?? headers;
            taskType = url.toLowerCase().includes('.m3u8') ? 'm3u8' : 'netdisk';
          } else if (session.sourceKind === 'script' && ep.needResolve) {
            const rawKey = line?.sourceKey || session.sourceKey || '';
            const rest = rawKey.startsWith('script:') ? rawKey.slice(7) : rawKey;
            const sep = rest.indexOf(':');
            const scriptKey = sep >= 0 ? rest.slice(0, sep) : rest;
            const subId = ep.folderPath || (sep >= 0 ? rest.slice(sep + 1) : '') || 'default';
            const res = await api.scriptsResolvePlayUrl({
              scriptKey,
              sourceId: subId,
              episodeIndex: idx,
              playUrl: ep.rawFid || url,
            });
            url = res.url;
          } else if (session.sourceKind === 'tvbox' && ep.needResolve) {
            const siteKey = session.sourceKey.replace(/^tvbox:/, '');
            const flag = ep.folderPath || line?.remarks || line?.name || '';
            const res = await api.tvboxResolvePlay({
              siteKey,
              flag,
              episodeId: ep.rawFid || url,
            });
            url = res.relayUrl || res.url;
          }
        } catch {
          failedResolve += 1;
          continue;
        }

        if (!url) {
          failedResolve += 1;
          continue;
        }

        items.push({
          sessionId: session.id,
          sourceKey: line?.sourceKey || session.sourceKey || '',
          sourceName: session.sourceName || '',
          title: displayTitle,
          episodeIndex: idx,
          episodeName: ep.displayTitle || ep.name || `第 ${idx + 1} 集`,
          poster: poster || session.poster || '',
          url,
          taskType,
          headers,
          remuxMp4,
        });
      }

      if (items.length === 0) {
        showToast('未能解析到可下载的视频地址', 'error');
        return;
      }

      const created = await api.downloadEnqueueBatch(items);
      showToast(
        `已加入 ${created.length} 个离线下载任务${failedResolve > 0 ? `（${failedResolve} 集解析跳过）` : ''}`,
        'success'
      );
      onEnqueued?.();
      onClose();
    } catch (e) {
      showToast(getErrorMessage(e, '加入下载队列失败'), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[10006] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 shadow-2xl p-5 space-y-4 animate-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-brand-500/15 text-brand-600 dark:text-brand-400 flex items-center justify-center flex-shrink-0">
              <Download className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold truncate">离线下载 · {displayTitle}</h3>
              <p className="text-[11px] text-gray-500">
                原生多线程引擎（M3U8 去广告 + AES-128 解密 / Range 断点续传）
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={selectAllPending}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>全选未离线</span>
            </button>
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <Square className="w-3.5 h-3.5" />
              <span>清空</span>
            </button>
            {episodes.length > 5 && (
              <button
                type="button"
                onClick={() => {
                  const next = new Set(selected);
                  for (
                    let i = currentEpisodeIndex;
                    i < Math.min(episodes.length, currentEpisodeIndex + 5);
                    i++
                  ) {
                    if (!offlineIndices.has(i)) next.add(i);
                  }
                  setSelected(next);
                }}
                className="px-2.5 py-1 rounded-lg bg-brand-500/15 text-brand-600 dark:text-brand-300"
              >
                往后 5 集
              </button>
            )}
          </div>
          <span className="text-gray-500">
            已选 <strong>{selected.size}</strong> / {episodes.length}
          </span>
        </div>

        <div className="flex-1 overflow-y-auto grid grid-cols-3 sm:grid-cols-4 gap-2 pr-1 min-h-[140px]">
          {episodes.map((ep, idx) => {
            const isOffline = offlineIndices.has(idx);
            const isSel = selected.has(idx);
            const label = ep.displayTitle || ep.name || `第 ${idx + 1} 集`;
            return (
              <button
                key={ep.id || idx}
                type="button"
                onClick={() => toggleIdx(idx)}
                className={`relative px-2.5 py-2 rounded-xl text-xs font-medium border truncate text-left transition-all ${
                  isSel
                    ? 'bg-brand-600 text-white border-brand-600 shadow-sm'
                    : isOffline
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                      : 'bg-gray-50 dark:bg-gray-800/70 border-gray-200 dark:border-gray-700 hover:border-brand-500/50'
                }`}
                title={isOffline ? `${label}（已离线缓存）` : label}
              >
                <span className="truncate block pr-3">{label}</span>
                {isOffline && !isSel && (
                  <Check className="w-3 h-3 absolute right-1.5 top-1/2 -translate-y-1/2 text-emerald-500" />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-gray-200/70 dark:border-gray-800">
          <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={remuxMp4}
              onChange={(e) => setRemuxMp4(e.target.checked)}
              className="accent-brand-500 w-4 h-4"
            />
            <span>M3U8 完成后调用 ffmpeg 无损封装 MP4</span>
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onClose();
                navigate({ name: 'downloads' });
              }}
              className="px-3 py-1.5 rounded-xl text-xs bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              管理中心
            </button>
            <button
              type="button"
              disabled={submitting || selected.size === 0}
              onClick={() => void handleSubmit()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>开始下载 ({selected.size})</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
