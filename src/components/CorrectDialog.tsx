import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Loader2, RotateCcw, Search, Sparkles, X } from 'lucide-react';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import { Select } from '@/components/Select';
import {
  api,
  buildDoubanImageUrl,
  buildTmdbImageUrl,
  getErrorMessage,
  isTauriRuntime,
} from '@/lib/api';
import { extractYear } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { DoubanSearchItem, MetadataCorrection, TmdbItem } from '@/types';

interface CorrectDialogProps {
  open: boolean;
  correctionKey: string;
  currentTitle: string;
  currentYear?: string;
  currentEpisodeCount?: number;
  currentMediaType?: 'movie' | 'tv';
  existing?: MetadataCorrection | null;
  onSaved: (next: MetadataCorrection | null) => void;
  onClose: () => void;
}

/**
 * Film / TV metadata scraping correction dialog (T2.7).
 * Allows searching TMDB or Douban with year & episode count hints, or manual editing,
 * and persists results directly into SQLite `metadata_corrections`.
 */
export const CorrectDialog: React.FC<CorrectDialogProps> = ({
  open,
  correctionKey,
  currentTitle,
  currentYear = '',
  currentEpisodeCount,
  currentMediaType = 'movie',
  existing,
  onSaved,
  onClose,
}) => {
  const { settings, proxyPort, showToast } = useApp();
  const hasTmdb = Boolean(settings.tmdb.apiKey.trim());
  const [tab, setTab] = useState<'tmdb' | 'douban' | 'manual'>(hasTmdb ? 'tmdb' : 'douban');
  const [query, setQuery] = useState(currentTitle);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [tmdbHits, setTmdbHits] = useState<TmdbItem[]>([]);
  const [doubanHits, setDoubanHits] = useState<DoubanSearchItem[]>([]);

  // Manual / draft fields
  const [draft, setDraft] = useState<MetadataCorrection>({
    key: correctionKey,
    mediaType: existing?.mediaType || currentMediaType,
    tmdbId: existing?.tmdbId ?? null,
    doubanId: existing?.doubanId || '',
    title: existing?.title || currentTitle,
    originalTitle: existing?.originalTitle || '',
    poster: existing?.poster || '',
    backdrop: existing?.backdrop || '',
    year: existing?.year || currentYear,
    overview: existing?.overview || '',
    rating: existing?.rating || 0,
    seasonNumber: existing?.seasonNumber ?? null,
    updatedAt: existing?.updatedAt || 0,
  });

  useEffect(() => {
    if (!open) return;
    setQuery(currentTitle);
    setError('');
    setTmdbHits([]);
    setDoubanHits([]);
    setDraft({
      key: correctionKey,
      mediaType: existing?.mediaType || currentMediaType,
      tmdbId: existing?.tmdbId ?? null,
      doubanId: existing?.doubanId || '',
      title: existing?.title || currentTitle,
      originalTitle: existing?.originalTitle || '',
      poster: existing?.poster || '',
      backdrop: existing?.backdrop || '',
      year: existing?.year || currentYear,
      overview: existing?.overview || '',
      rating: existing?.rating || 0,
      seasonNumber: existing?.seasonNumber ?? null,
      updatedAt: existing?.updatedAt || 0,
    });
  }, [open, correctionKey, currentTitle, currentYear, currentMediaType, existing]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    if (!q || !isTauriRuntime()) return;
    setSearching(true);
    setError('');
    try {
      if (tab === 'tmdb') {
        if (!hasTmdb) {
          setError('尚未配置 TMDB API Key，请切换到「豆瓣」或「手动填写」');
          return;
        }
        const res = await api.tmdbSearch(q, 'multi', 1);
        setTmdbHits(res.results);
        if (res.results.length === 0) setError('TMDB 未找到匹配条目');
      } else if (tab === 'douban') {
        const res = await api.doubanSearch(q);
        setDoubanHits(res);
        if (res.length === 0) setError('豆瓣未找到匹配条目');
      }
    } catch (err) {
      setError(getErrorMessage(err, '搜索失败'));
    } finally {
      setSearching(false);
    }
  };

  const applyAndSave = async (next: MetadataCorrection) => {
    if (!isTauriRuntime()) return;
    setSaving(true);
    try {
      const saved = await api.saveMetadataCorrection({ ...next, key: correctionKey });
      showToast('已保存纠错结果', 'success');
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, '保存纠错失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!isTauriRuntime()) return;
    setSaving(true);
    try {
      await api.deleteMetadataCorrection(correctionKey);
      showToast('已清除纠错，恢复默认刮削结果', 'info');
      onSaved(null);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, '清除失败'));
    } finally {
      setSaving(false);
    }
  };

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      onClick={onClose}
      className="fixed inset-0 z-[10002] flex items-center justify-center bg-black/65 backdrop-blur-sm p-4 animate-fade-in"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[88vh] rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 shadow-2xl overflow-hidden flex flex-col text-gray-900 dark:text-gray-100"
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-gray-200 dark:border-gray-800">
          <div className="min-w-0">
            <h3 className="text-base font-bold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-brand-500" />
              <span>影片元数据刮削纠错</span>
            </h3>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate mt-0.5">
              参考信息：{currentTitle}
              {currentYear ? ` · ${currentYear}` : ''}
              {currentEpisodeCount && currentEpisodeCount > 1
                ? ` · ${currentEpisodeCount} 集`
                : ''}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {existing && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleReset()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-amber-600 dark:text-amber-400 bg-amber-500/12 hover:bg-amber-500/20"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                恢复默认
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="px-5 pt-4 pb-2 flex items-center justify-between gap-3 flex-wrap">
          <CapsuleSwitch
            size="sm"
            active={tab}
            onChange={(v) => {
              setTab(v as 'tmdb' | 'douban' | 'manual');
              setError('');
            }}
            options={[
              { label: '匹配 TMDB', value: 'tmdb' },
              { label: '匹配豆瓣', value: 'douban' },
              { label: '手动编辑 / 双 ID', value: 'manual' },
            ]}
          />
          {existing && (
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-brand-500/15 text-brand-600 dark:text-brand-400">
              当前已应用纠错
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto px-5 pb-5 space-y-4 text-xs">
          {tab !== 'manual' ? (
            <>
              <form onSubmit={(e) => void handleSearch(e)} className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={tab === 'tmdb' ? '输入片名搜索 TMDB...' : '输入片名搜索豆瓣...'}
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={searching}
                  className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {searching && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>搜索</span>
                </button>
              </form>

              {error && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-500">
                  {error}
                </div>
              )}

              {tab === 'tmdb' && tmdbHits.length > 0 && (
                <div className="space-y-2">
                  {tmdbHits.map((it) => {
                    const yr = extractYear(it.releaseDate);
                    const yearMatch = Boolean(currentYear && yr === currentYear);
                    const poster = buildTmdbImageUrl(
                      it.posterPath,
                      'w185',
                      settings.tmdb.imageBaseUrl
                    );
                    return (
                      <button
                        key={`${it.mediaType}-${it.id}`}
                        type="button"
                        disabled={saving}
                        onClick={() =>
                          void applyAndSave({
                            ...draft,
                            mediaType: it.mediaType === 'tv' ? 'tv' : 'movie',
                            tmdbId: it.id,
                            title: it.title,
                            originalTitle: it.originalTitle || '',
                            poster: it.posterPath || draft.poster,
                            backdrop: it.backdropPath || draft.backdrop,
                            year: yr || draft.year,
                            overview: it.overview || draft.overview,
                            rating: it.voteAverage || draft.rating,
                          })
                        }
                        className="w-full flex gap-3 p-2.5 rounded-xl bg-gray-50 hover:bg-brand-500/12 dark:bg-gray-800/60 dark:hover:bg-brand-500/15 border border-gray-200/70 dark:border-gray-700/70 text-left transition-colors"
                      >
                        <div className="w-12 h-18 aspect-[2/3] rounded-lg overflow-hidden bg-gray-200 dark:bg-gray-700 flex-shrink-0">
                          {poster && (
                            <img src={poster} alt="" className="w-full h-full object-cover" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-sm truncate">{it.title}</span>
                            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-300 text-[10px]">
                              {it.mediaType === 'tv' ? '剧集' : '电影'} #{it.id}
                            </span>
                            {yr && (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] ${
                                  yearMatch
                                    ? 'bg-brand-500/20 text-brand-700 dark:text-brand-300 font-bold'
                                    : 'bg-gray-200 dark:bg-gray-700 text-gray-500'
                                }`}
                              >
                                {yr}
                                {yearMatch ? ' ✓年份一致' : ''}
                              </span>
                            )}
                            {it.voteAverage > 0 && (
                              <span className="text-amber-500 font-bold">
                                ★ {it.voteAverage.toFixed(1)}
                              </span>
                            )}
                          </div>
                          {it.originalTitle && it.originalTitle !== it.title && (
                            <div className="text-[11px] text-gray-400 truncate">
                              {it.originalTitle}
                            </div>
                          )}
                          <p className="text-[11px] text-gray-500 dark:text-gray-400 line-clamp-2 mt-0.5">
                            {it.overview || '暂无简介'}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {tab === 'douban' && doubanHits.length > 0 && (
                <div className="space-y-2">
                  {doubanHits.map((it) => {
                    const yearMatch = Boolean(currentYear && it.year === currentYear);
                    const epNum = it.episode ? Number(it.episode) : 0;
                    const epMatch = Boolean(
                      currentEpisodeCount && epNum > 0 && epNum === currentEpisodeCount
                    );
                    const poster = buildDoubanImageUrl(it.img, settings.douban, proxyPort);
                    return (
                      <button
                        key={it.id}
                        type="button"
                        disabled={saving}
                        onClick={async () => {
                          setSaving(true);
                          try {
                            const detail = await api.doubanDetail(it.id).catch(() => null);
                            await applyAndSave({
                              ...draft,
                              mediaType: it.mediaType === 'tv' ? 'tv' : 'movie',
                              doubanId: it.id,
                              title: detail?.title || it.title,
                              originalTitle: detail?.originalTitle || it.subTitle || draft.originalTitle,
                              poster: detail?.poster || it.img || draft.poster,
                              backdrop: detail?.coverUrl || draft.backdrop,
                              year: detail?.year || it.year || draft.year,
                              overview: detail?.intro || draft.overview,
                              rating: detail?.rating || draft.rating,
                            });
                          } finally {
                            setSaving(false);
                          }
                        }}
                        className="w-full flex gap-3 p-2.5 rounded-xl bg-gray-50 hover:bg-brand-500/12 dark:bg-gray-800/60 dark:hover:bg-brand-500/15 border border-gray-200/70 dark:border-gray-700/70 text-left transition-colors"
                      >
                        <div className="w-12 aspect-[2/3] rounded-lg overflow-hidden bg-gray-200 dark:bg-gray-700 flex-shrink-0">
                          {poster && (
                            <img
                              src={poster}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-sm truncate">{it.title}</span>
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px]">
                              豆瓣 #{it.id}
                            </span>
                            {it.year && (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] ${
                                  yearMatch
                                    ? 'bg-brand-500/20 text-brand-700 dark:text-brand-300 font-bold'
                                    : 'bg-gray-200 dark:bg-gray-700 text-gray-500'
                                }`}
                              >
                                {it.year}
                                {yearMatch ? ' ✓年份' : ''}
                              </span>
                            )}
                            {it.episode && (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] ${
                                  epMatch
                                    ? 'bg-brand-500/20 text-brand-700 dark:text-brand-300 font-bold'
                                    : 'bg-gray-200 dark:bg-gray-700 text-gray-500'
                                }`}
                              >
                                {it.episode}集{epMatch ? ' ✓集数' : ''}
                              </span>
                            )}
                          </div>
                          {it.subTitle && (
                            <div className="text-[11px] text-gray-400 mt-0.5 truncate">
                              {it.subTitle}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">片名</label>
                  <input
                    type="text"
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">原名</label>
                  <input
                    type="text"
                    value={draft.originalTitle}
                    onChange={(e) => setDraft({ ...draft, originalTitle: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">TMDB ID（可选）</label>
                  <input
                    type="number"
                    value={draft.tmdbId ?? ''}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        tmdbId: e.target.value ? Number(e.target.value) : null,
                      })
                    }
                    className="w-full px-3 py-1.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">豆瓣 Subject ID（可选）</label>
                  <input
                    type="text"
                    value={draft.doubanId}
                    onChange={(e) => setDraft({ ...draft, doubanId: e.target.value })}
                    placeholder="例如：1292052"
                    className="w-full px-3 py-1.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">类型</label>
                  <Select
                    size="sm"
                    value={draft.mediaType}
                    onChange={(v) => setDraft({ ...draft, mediaType: v })}
                    options={[
                      { value: 'movie', label: '电影' },
                      { value: 'tv', label: '剧集 / 动漫' },
                    ]}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-semibold mb-1">年份</label>
                    <input
                      type="text"
                      value={draft.year}
                      onChange={(e) => setDraft({ ...draft, year: e.target.value })}
                      className="w-full px-3 py-1.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">季号 (S)</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.seasonNumber ?? ''}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          seasonNumber: e.target.value ? Number(e.target.value) : null,
                        })
                      }
                      className="w-full px-3 py-1.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 font-mono"
                    />
                  </div>
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">简介</label>
                <textarea
                  rows={3}
                  value={draft.overview}
                  onChange={(e) => setDraft({ ...draft, overview: e.target.value })}
                  className="w-full px-3 py-1.5 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-gray-100 dark:bg-gray-800"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void applyAndSave(draft)}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-semibold disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>保存纠错</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
