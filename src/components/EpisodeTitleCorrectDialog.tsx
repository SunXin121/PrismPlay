import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ListOrdered, Loader2, RotateCcw, Search, X } from 'lucide-react';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type { DanmakuAnime, EpisodeTitleCorrection, TmdbItem, TmdbSeasonSummary } from '@/types';

interface EpisodeTitleCorrectDialogProps {
  open: boolean;
  correctionKey: string;
  videoTitle: string;
  episodes: Array<{ index: number; label: string }>;
  defaultTmdbId?: number | null;
  defaultSeason?: number;
  existing?: EpisodeTitleCorrection | null;
  onSaved: (next: EpisodeTitleCorrection | null) => void;
  onClose: () => void;
}

/**
 * Episode title auto-collection (TMDB seasons / DanDanPlay) & manual inline editor (T2.7).
 * Persists directly to SQLite `episode_title_corrections` table.
 */
export const EpisodeTitleCorrectDialog: React.FC<EpisodeTitleCorrectDialogProps> = ({
  open,
  correctionKey,
  videoTitle,
  episodes,
  defaultTmdbId,
  defaultSeason = 1,
  existing,
  onSaved,
  onClose,
}) => {
  const { settings, showToast } = useApp();
  const hasTmdb = Boolean(settings.tmdb.apiKey.trim());
  const [tab, setTab] = useState<'manual' | 'tmdb' | 'danmaku'>('manual');
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [sourceHint, setSourceHint] = useState('');
  const [offset, setOffset] = useState(0);
  const [saving, setSaving] = useState(false);

  // Auto-fetch search state
  const [query, setQuery] = useState(videoTitle);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [tmdbHits, setTmdbHits] = useState<TmdbItem[]>([]);
  const [selectedTv, setSelectedTv] = useState<TmdbItem | null>(null);
  const [seasons, setSeasons] = useState<TmdbSeasonSummary[]>([]);
  const [danmakuHits, setDanmakuHits] = useState<DanmakuAnime[]>([]);

  useEffect(() => {
    if (!open) return;
    setTitles({ ...(existing?.titles || {}) });
    setSourceHint(existing?.sourceHint || '');
    setQuery(videoTitle);
    setOffset(0);
    setError('');
    setTmdbHits([]);
    setSelectedTv(null);
    setSeasons([]);
    setDanmakuHits([]);
  }, [open, existing, videoTitle]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const applyFetchedList = (fetched: string[], hint: string) => {
    const next: Record<string, string> = {};
    episodes.forEach((ep, i) => {
      const srcIdx = i + offset;
      if (srcIdx >= 0 && srcIdx < fetched.length && fetched[srcIdx]?.trim()) {
        next[String(ep.index)] = fetched[srcIdx].trim();
      }
    });
    setTitles(next);
    setSourceHint(hint);
    setTab('manual');
    showToast(`已自动采集 ${Object.keys(next).length} 集标题，确认后点击保存`, 'success');
  };

  const quickFetchDefaultTmdb = async () => {
    if (!defaultTmdbId || !hasTmdb) return;
    setSearching(true);
    setError('');
    try {
      const eps = await api.tmdbSeasonEpisodes(defaultTmdbId, defaultSeason);
      applyFetchedList(
        eps.map((e) => e.name),
        `tmdb:${defaultTmdbId}:S${defaultSeason}`
      );
    } catch (e) {
      setError(getErrorMessage(e, '拉取 TMDB 分集失败'));
    } finally {
      setSearching(false);
    }
  };

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!query.trim() || !isTauriRuntime()) return;
    setSearching(true);
    setError('');
    setSelectedTv(null);
    setSeasons([]);
    try {
      if (tab === 'tmdb') {
        if (!hasTmdb) {
          setError('请先配置 TMDB API Key，或切换到「弹幕库自动采集」');
          return;
        }
        const res = await api.tmdbSearch(query.trim(), 'tv', 1);
        setTmdbHits(res.results);
        if (res.results.length === 0) setError('未找到匹配的 TMDB 剧集');
      } else if (tab === 'danmaku') {
        const res = await api.danmakuSearch(query.trim());
        setDanmakuHits(res);
        if (res.length === 0) setError('弹幕库未找到匹配番剧/剧集');
      }
    } catch (err) {
      setError(getErrorMessage(err, '搜索失败'));
    } finally {
      setSearching(false);
    }
  };

  const handlePickTmdbTv = async (tv: TmdbItem) => {
    setSearching(true);
    setError('');
    try {
      const detail = await api.tmdbDetail('tv', tv.id);
      const regular = detail.seasons.filter((s) => s.seasonNumber > 0);
      if (regular.length <= 1) {
        const sNum = regular[0]?.seasonNumber ?? 1;
        const eps = await api.tmdbSeasonEpisodes(tv.id, sNum);
        applyFetchedList(
          eps.map((e) => e.name),
          `tmdb:${tv.id}:S${sNum}`
        );
      } else {
        setSelectedTv(tv);
        setSeasons(detail.seasons);
      }
    } catch (err) {
      setError(getErrorMessage(err, '获取季度列表失败'));
    } finally {
      setSearching(false);
    }
  };

  const handlePickSeason = async (tvId: number, seasonNumber: number) => {
    setSearching(true);
    setError('');
    try {
      const eps = await api.tmdbSeasonEpisodes(tvId, seasonNumber);
      applyFetchedList(
        eps.map((e) => e.name),
        `tmdb:${tvId}:S${seasonNumber}`
      );
    } catch (err) {
      setError(getErrorMessage(err, '拉取分集标题失败'));
    } finally {
      setSearching(false);
    }
  };

  const handlePickDanmaku = async (anime: DanmakuAnime) => {
    setSearching(true);
    setError('');
    try {
      const res = await api.danmakuGetEpisodes(anime.animeId);
      applyFetchedList(
        res.episodes.map((e) => e.episodeTitle),
        `danmaku:${anime.animeId}`
      );
    } catch (err) {
      setError(getErrorMessage(err, '拉取弹幕库分集失败'));
    } finally {
      setSearching(false);
    }
  };

  const handleSave = async () => {
    if (!isTauriRuntime()) return;
    setSaving(true);
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(titles)) {
      const t = v.trim();
      if (t) cleaned[k] = t;
    }
    try {
      const saved = await api.saveEpisodeTitleCorrection({
        key: correctionKey,
        titles: cleaned,
        sourceHint: sourceHint || 'manual',
        updatedAt: Math.floor(Date.now() / 1000),
      });
      showToast(`已保存 ${Object.keys(cleaned).length} 条集数标题纠错`, 'success');
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(getErrorMessage(err, '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!isTauriRuntime()) return;
    setSaving(true);
    try {
      await api.deleteEpisodeTitleCorrection(correctionKey);
      showToast('已恢复默认集数标题', 'info');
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
              <ListOrdered className="w-4 h-4 text-brand-500" />
              <span>集数标题采集与纠错</span>
            </h3>
            <p className="text-[11px] text-gray-500 dark:text-gray-400 truncate mt-0.5">
              {videoTitle} · 共 {episodes.length} 集
              {sourceHint ? ` · 来源: ${sourceHint}` : ''}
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

        <div className="px-5 pt-4 pb-2 flex items-center justify-between gap-2 flex-wrap">
          <CapsuleSwitch
            size="sm"
            active={tab}
            onChange={(v) => {
              setTab(v as 'manual' | 'tmdb' | 'danmaku');
              setError('');
            }}
            options={[
              { label: '编辑列表', value: 'manual', badge: Object.keys(titles).length || undefined },
              { label: 'TMDB 采集', value: 'tmdb' },
              { label: '弹幕库采集', value: 'danmaku' },
            ]}
          />

          <div className="flex items-center gap-1.5 text-[11px] text-gray-500">
            <span>偏移:</span>
            <input
              type="number"
              value={offset}
              onChange={(e) => setOffset(Number(e.target.value) || 0)}
              className="w-14 px-2 py-0.5 rounded-lg bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 font-mono text-center"
              title="采集时跳过前 N 集（如 SP/预告）"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 pb-4 space-y-3 text-xs">
          {error && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-500">
              {error}
            </div>
          )}

          {tab === 'manual' ? (
            <div className="space-y-2">
              {defaultTmdbId && hasTmdb && (
                <div className="flex items-center justify-between p-2.5 rounded-xl bg-brand-500/10 border border-brand-500/25">
                  <span className="text-brand-700 dark:text-brand-300">
                    已关联 TMDB #{defaultTmdbId} 第 {defaultSeason} 季，可一键拉取分集副标题
                  </span>
                  <button
                    type="button"
                    disabled={searching}
                    onClick={() => void quickFetchDefaultTmdb()}
                    className="px-3 py-1 rounded-lg bg-brand-600 hover:bg-brand-500 text-white font-semibold"
                  >
                    {searching ? '采集中...' : '一键采集'}
                  </button>
                </div>
              )}

              <div className="space-y-1.5 max-h-[46vh] overflow-y-auto pr-1">
                {episodes.map((ep) => (
                  <div key={ep.index} className="flex items-center gap-2">
                    <span className="w-24 flex-shrink-0 text-[11px] font-mono text-gray-500 dark:text-gray-400 truncate">
                      {ep.label}
                    </span>
                    <input
                      type="text"
                      value={titles[String(ep.index)] || ''}
                      onChange={(e) =>
                        setTitles((prev) => ({
                          ...prev,
                          [String(ep.index)]: e.target.value,
                        }))
                      }
                      placeholder="留空保持原标题..."
                      className="flex-1 px-3 py-1.5 rounded-lg bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
                    />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <>
              <form onSubmit={(e) => void handleSearch(e)} className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={
                      tab === 'tmdb' ? '搜索 TMDB 剧集名称...' : '搜索 DanDanPlay 弹幕库...'
                    }
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={searching}
                  className="px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  {searching && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  搜索
                </button>
              </form>

              {tab === 'tmdb' && selectedTv && seasons.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold">选择「{selectedTv.title}」的季度：</span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTv(null);
                        setSeasons([]);
                      }}
                      className="text-brand-500 hover:underline"
                    >
                      返回搜索结果
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {seasons.map((s) => (
                      <button
                        key={s.seasonNumber}
                        type="button"
                        disabled={searching}
                        onClick={() => void handlePickSeason(selectedTv.id, s.seasonNumber)}
                        className="p-3 rounded-xl bg-gray-50 hover:bg-brand-500/12 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 text-left"
                      >
                        <div className="font-bold">
                          S{s.seasonNumber} · {s.name}
                        </div>
                        <div className="text-[11px] text-gray-500 mt-0.5">
                          {s.episodeCount} 集
                          {s.episodeCount === episodes.length ? ' · ✓ 集数完全一致' : ''}
                          {s.airDate ? ` · ${s.airDate.slice(0, 4)}` : ''}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : tab === 'tmdb' ? (
                <div className="space-y-1.5">
                  {tmdbHits.map((tv) => (
                    <button
                      key={tv.id}
                      type="button"
                      disabled={searching}
                      onClick={() => void handlePickTmdbTv(tv)}
                      className="w-full p-3 rounded-xl bg-gray-50 hover:bg-brand-500/12 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 text-left flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-bold truncate">{tv.title}</div>
                        <div className="text-[11px] text-gray-400 truncate">
                          TMDB #{tv.id} · {tv.releaseDate?.slice(0, 4) || '未知年份'}
                        </div>
                      </div>
                      <span className="text-brand-600 dark:text-brand-400 font-semibold flex-shrink-0">
                        选择 →
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {danmakuHits.map((an) => (
                    <button
                      key={an.animeId}
                      type="button"
                      disabled={searching}
                      onClick={() => void handlePickDanmaku(an)}
                      className="w-full p-3 rounded-xl bg-gray-50 hover:bg-brand-500/12 dark:bg-gray-800/60 border border-gray-200 dark:border-gray-700 text-left flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-bold truncate">{an.animeTitle}</div>
                        <div className="text-[11px] text-gray-400 truncate">
                          {an.typeDescription || an.type}
                          {an.episodeCount ? ` · ${an.episodeCount} 集` : ''}
                          {an.episodeCount === episodes.length ? ' ✓ 集数一致' : ''}
                        </div>
                      </div>
                      <span className="text-brand-600 dark:text-brand-400 font-semibold flex-shrink-0">
                        采集 →
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-gray-200 dark:border-gray-800 flex items-center justify-end gap-2 text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-gray-100 dark:bg-gray-800 font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-semibold disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{saving ? '保存中...' : '保存集数标题'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
