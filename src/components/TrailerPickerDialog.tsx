import React, { useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Film, Loader2, Play, PlayCircle, X } from 'lucide-react';
import { useApp } from '@/store/appStore';
import type { DoubanTrailer, TmdbVideoItem } from '@/types';

interface TrailerPickerDialogProps {
  open: boolean;
  title: string;
  tmdbVideos?: TmdbVideoItem[];
  doubanTrailers?: DoubanTrailer[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onClose: () => void;
}

interface UnifiedTrailer {
  id: string;
  name: string;
  url: string;
  site: string;
  typeLabel: string;
  official: boolean;
  dateOrDuration: string;
  playableDirectly: boolean;
}

export const TrailerPickerDialog: React.FC<TrailerPickerDialogProps> = ({
  open,
  title,
  tmdbVideos = [],
  doubanTrailers = [],
  loading = false,
  error = '',
  onRetry,
  onClose,
}) => {
  const { showToast, openDirectUrlAndPlay } = useApp();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const trailers = useMemo<UnifiedTrailer[]>(() => {
    const out: UnifiedTrailer[] = [];
    for (const dt of doubanTrailers) {
      if (!dt.videoUrl) continue;
      out.push({
        id: `db-${dt.id || dt.videoUrl}`,
        name: dt.title || '豆瓣预告片',
        url: dt.videoUrl,
        site: '豆瓣直链',
        typeLabel: 'MP4',
        official: true,
        dateOrDuration: dt.runtime || '',
        playableDirectly: true,
      });
    }
    for (const tv of tmdbVideos) {
      if (!tv.url) continue;
      out.push({
        id: `tm-${tv.id || tv.key}`,
        name: tv.name || '预告片',
        url: tv.url,
        site: tv.site || 'YouTube',
        typeLabel: tv.type || 'Video',
        official: Boolean(tv.official),
        dateOrDuration: tv.publishedAt ? tv.publishedAt.slice(0, 10) : '',
        playableDirectly: false,
      });
    }
    return out;
  }, [doubanTrailers, tmdbVideos]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      onClick={onClose}
      className="fixed inset-0 z-[10000] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4 animate-fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-2xl max-h-[85vh] overflow-hidden rounded-t-2xl sm:rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shadow-2xl flex flex-col"
      >
        <div className="flex items-start justify-between gap-4 border-b border-gray-200 dark:border-gray-800 px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs text-brand-600 dark:text-brand-400 font-semibold mb-0.5">
              <Film className="w-3.5 h-3.5" />
              <span>选择预告片</span>
            </div>
            <h3 className="text-base font-bold text-gray-900 dark:text-gray-100 truncate">
              {title}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800"
            aria-label="关闭"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-2.5">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-gray-500">
              <Loader2 className="w-5 h-5 animate-spin text-brand-500" />
              <span>正在拉取预告片列表...</span>
            </div>
          ) : error && trailers.length === 0 ? (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-500 space-y-2">
              <div>{error}</div>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="px-3 py-1 rounded-lg bg-red-600 text-white font-semibold"
                >
                  重试
                </button>
              )}
            </div>
          ) : trailers.length === 0 ? (
            <div className="py-12 text-center space-y-2 text-xs text-gray-400 rounded-2xl border border-dashed border-gray-300 dark:border-gray-800">
              <PlayCircle className="w-10 h-10 mx-auto opacity-50" />
              <div className="text-sm font-medium text-gray-600 dark:text-gray-300">
                暂无可用预告片
              </div>
              <p>该影片在 TMDB / 豆瓣中未收录预告片（若未配置 TMDB Key 可在设置中填写）</p>
            </div>
          ) : (
            trailers.map((t) => (
              <div
                key={t.id}
                className="flex items-center justify-between gap-3 p-3.5 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-800/45 hover:border-brand-500/40 transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">
                      {t.name}
                    </span>
                    {t.official && (
                      <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-brand-500/15 text-brand-700 dark:text-brand-300">
                        官方
                      </span>
                    )}
                    <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-gray-200/80 dark:bg-gray-700 text-gray-600 dark:text-gray-300">
                      {t.typeLabel}
                    </span>
                  </div>
                  <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-1">
                    {t.site}
                    {t.dateOrDuration ? ` · ${t.dateOrDuration}` : ''}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 flex-shrink-0">
                  {t.playableDirectly && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        openDirectUrlAndPlay({
                          url: t.url,
                          title: `${title} - ${t.name}`,
                          proxyMode: 'stream',
                          headers: { referer: 'https://movie.douban.com/' },
                          sourceKind: 'direct',
                          sourceName: '豆瓣预告',
                        });
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
                    >
                      <Play className="w-3 h-3 fill-white" />
                      内嵌播放
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(t.url);
                        showToast('已复制预告片链接', 'success');
                      } catch {
                        showToast('复制失败', 'error');
                      }
                    }}
                    className="p-1.5 rounded-lg bg-gray-200/80 hover:bg-gray-300/80 dark:bg-gray-700 dark:hover:bg-gray-600"
                    title="复制链接"
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
