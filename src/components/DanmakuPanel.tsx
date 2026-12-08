import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { open as openFileDialog, save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import {
  CheckCircle2,
  CheckSquare,
  Download,
  Eye,
  EyeOff,
  FileUp,
  Filter,
  Loader2,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import {
  buildMatchFileNames,
  cleanMediaTitle,
  pickBestDanmakuAnime,
  pickBestDanmakuEpisode,
} from '@/lib/danmakuMatch';
import { stripDanmakuSource } from '@/lib/format';
import { useApp, useMpvState } from '@/store/appStore';
import type {
  DanmakuAnime,
  DanmakuEpisode,
  DanmakuFilterRule,
  DanmakuLoadedInfo,
} from '@/types';

interface DanmakuPanelProps {
  mediaKey: string;
  title: string;
  fileName: string;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  episodeIndex?: number;
  totalFiles?: number;
  year?: string;
  autoStatus?: 'idle' | 'matching' | 'loaded' | 'empty' | 'error';
  autoNote?: string;
  loadedInfo: DanmakuLoadedInfo | null;
  onLoaded: (info: DanmakuLoadedInfo) => void;
}

export const DanmakuPanel: React.FC<DanmakuPanelProps> = ({
  mediaKey,
  title,
  fileName,
  seasonNumber,
  episodeNumber,
  episodeIndex = 0,
  totalFiles = 1,
  year,
  autoStatus = 'idle',
  autoNote = '',
  loadedInfo,
  onLoaded,
}) => {
  const { settings, showToast } = useApp();
  const mpvState = useMpvState();
  const [subTab, setSubTab] = useState<'source' | 'filter'>('source');
  const [keyword, setKeyword] = useState(title);
  const [searching, setSearching] = useState(false);
  const [matching, setMatching] = useState(false);
  const [loadingEpId, setLoadingEpId] = useState<number | null>(null);
  const [animes, setAnimes] = useState<DanmakuAnime[]>([]);
  const [selectedAnime, setSelectedAnime] = useState<DanmakuAnime | null>(null);
  const [episodes, setEpisodes] = useState<DanmakuEpisode[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);

  // Filter rules
  const [rules, setRules] = useState<DanmakuFilterRule[]>([]);
  const [newPattern, setNewPattern] = useState('');
  const [newIsRegex, setNewIsRegex] = useState(false);
  const [importingXml, setImportingXml] = useState(false);
  const [importFilterText, setImportFilterText] = useState('');
  const [showFilterImport, setShowFilterImport] = useState(false);
  const [filterBatchMode, setFilterBatchMode] = useState(false);
  const [selectedRuleIds, setSelectedRuleIds] = useState<Set<number>>(new Set());
  const [filterBatchBusy, setFilterBatchBusy] = useState(false);
  const [confirmDeleteRulesOpen, setConfirmDeleteRulesOpen] = useState(false);
  const [confirmClearRulesOpen, setConfirmClearRulesOpen] = useState(false);

  const handleImportLocalXml = async () => {
    if (!isTauriRuntime()) return;
    setImportingXml(true);
    try {
      const selected = await openFileDialog({
        multiple: false,
        title: '导入本地 B站 / DanDanPlay XML 弹幕',
        filters: [{ name: 'XML 弹幕', extensions: ['xml'] }],
      });
      if (typeof selected === 'string' && selected.trim()) {
        const info = await api.danmakuImportXml({
          filePath: selected,
          applyToMpv: true,
          visible: true,
          overrideSettings: settings.danmaku,
        });
        onLoaded(info);
        showToast(
          `已导入本地 XML 弹幕 ${info.renderedCount} 条（原始 ${info.totalCount} 条）`,
          'success'
        );
      }
    } catch (err) {
      showToast(getErrorMessage(err, '导入 XML 弹幕失败'), 'error');
    } finally {
      setImportingXml(false);
    }
  };

  const handleExportFilters = async () => {
    try {
      const json = await api.danmakuExportFilters();
      await navigator.clipboard?.writeText(json).catch(() => {});
      const outPath = await saveFileDialog({
        title: '导出弹幕过滤规则',
        defaultPath: 'danmaku-filters.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      }).catch(() => null);
      if (outPath) {
        // Also copied to clipboard for immediate pasting
        showToast('已复制过滤规则 JSON 到剪贴板', 'success');
      } else {
        showToast('已复制过滤规则 JSON 到剪贴板', 'success');
      }
    } catch (err) {
      showToast(getErrorMessage(err, '导出过滤规则失败'), 'error');
    }
  };

  const handleImportFiltersSubmit = async (replace = false) => {
    if (!importFilterText.trim()) return;
    try {
      const added = await api.danmakuImportFilters(importFilterText, replace);
      setImportFilterText('');
      setShowFilterImport(false);
      await loadRules();
      if (loadedInfo) await reloadCurrentDanmaku();
      showToast(`已导入 ${added} 条弹幕过滤规则`, 'success');
    } catch (err) {
      showToast(getErrorMessage(err, '导入过滤规则失败'), 'error');
    }
  };

  useEffect(() => {
    if (title && !keyword) setKeyword(title);
  }, [title, keyword]);

  const loadRules = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const list = await api.danmakuListFilters();
      setRules(list);
      const existing = new Set(list.map((r) => r.id));
      setSelectedRuleIds((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Set<number>();
        for (const id of prev) {
          if (existing.has(id)) next.add(id);
          else changed = true;
        }
        return changed ? next : prev;
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!keyword.trim()) return;
    setSearching(true);
    setSelectedAnime(null);
    setEpisodes([]);
    try {
      const list = await api.danmakuSearch(keyword.trim());
      setAnimes(list);
      if (list.length === 0) showToast('未找到匹配的弹幕剧目', 'info');
    } catch (err) {
      showToast(getErrorMessage(err, '搜索弹幕失败'), 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleSelectAnime = async (anime: DanmakuAnime) => {
    setSelectedAnime(anime);
    setLoadingEpisodes(true);
    try {
      const res = await api.danmakuGetEpisodes(anime.animeId);
      setEpisodes(res.episodes);
    } catch (err) {
      showToast(getErrorMessage(err, '获取弹幕分集失败'), 'error');
    } finally {
      setLoadingEpisodes(false);
    }
  };

  const handleLoadEpisode = async (
    ep: DanmakuEpisode,
    animeId?: number | null,
    animeTitle?: string,
    forceRefresh = false
  ) => {
    setLoadingEpId(ep.episodeId);
    try {
      const info = await api.danmakuLoadToMpv({
        episodeId: ep.episodeId,
        animeId: animeId ?? selectedAnime?.animeId ?? null,
        animeTitle: animeTitle || selectedAnime?.animeTitle || title,
        episodeTitle: ep.episodeTitle,
        forceRefresh,
        applyToMpv: true,
        visible: true,
        mediaKey,
      });
      onLoaded(info);
      if (info.renderedCount > 0) {
        showToast(
          `已加载 ${info.renderedCount} 条弹幕${info.fromCache ? '（命中缓存）' : ''}`,
          'success'
        );
      } else {
        showToast(
          `该分集暂无可显示的弹幕（原始 ${info.totalCount}，过滤后 ${info.filteredCount}）`,
          'info'
        );
      }
    } catch (err) {
      showToast(getErrorMessage(err, '加载弹幕失败'), 'error');
    } finally {
      setLoadingEpId(null);
    }
  };

  const handleAutoMatch = async () => {
    setMatching(true);
    try {
      const candidates = buildMatchFileNames({
        fileName,
        title,
        season: seasonNumber,
        episode: episodeNumber,
        episodeIndex,
        totalFiles,
      });
      for (const candidateName of candidates) {
        try {
          const matches = await api.danmakuMatch(candidateName);
          if (matches.length > 0) {
            const best = matches[0];
            await handleLoadEpisode(
              { episodeId: best.episodeId, episodeTitle: best.episodeTitle },
              best.animeId,
              best.animeTitle
            );
            return;
          }
        } catch {
          // Fall through to next candidate / keyword search
        }
      }

      // Fallback: search by cleaned title and auto-load confident match
      const query = cleanMediaTitle(title || fileName) || title || fileName;
      const list = await api.danmakuSearch(query);
      setAnimes(list);
      if (list.length > 0) {
        const confident = pickBestDanmakuAnime(list, query, { year, totalFiles });
        const pickedAnime = confident || list[0];
        setSelectedAnime(pickedAnime);
        setLoadingEpisodes(true);
        try {
          const epRes = await api.danmakuGetEpisodes(pickedAnime.animeId);
          setEpisodes(epRes.episodes);
          if (confident) {
            const targetEp = pickBestDanmakuEpisode(
              epRes.episodes,
              episodeNumber,
              episodeIndex,
              totalFiles
            );
            if (targetEp) {
              await handleLoadEpisode(targetEp, confident.animeId, confident.animeTitle);
              return;
            }
          }
        } finally {
          setLoadingEpisodes(false);
        }
        showToast('已列出搜索候选，请手动点选对应分集', 'info');
      } else {
        showToast('未匹配到弹幕，请尝试简化关键词手动搜索', 'info');
      }
    } catch (err) {
      showToast(getErrorMessage(err, '自动匹配弹幕失败'), 'error');
    } finally {
      setMatching(false);
    }
  };

  const reloadCurrentDanmaku = async (toastMsg?: string) => {
    if (!loadedInfo) return;
    try {
      const info = await api.danmakuLoadToMpv({
        episodeId: loadedInfo.episodeId,
        animeId: loadedInfo.animeId,
        animeTitle: loadedInfo.animeTitle,
        episodeTitle: loadedInfo.episodeTitle,
        forceRefresh: false,
        applyToMpv: true,
        visible: mpvState.danmakuVisible,
      });
      onLoaded(info);
      if (toastMsg) showToast(toastMsg, 'success');
    } catch (err) {
      showToast(getErrorMessage(err, '刷新弹幕失败'), 'error');
    }
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPattern.trim()) return;
    try {
      await api.danmakuAddFilter(newPattern.trim(), newIsRegex);
      setNewPattern('');
      await loadRules();
      if (loadedInfo) await reloadCurrentDanmaku('已添加屏蔽规则并刷新弹幕');
      else showToast('已添加屏蔽规则', 'success');
    } catch (err) {
      showToast(getErrorMessage(err, '添加规则失败'), 'error');
    }
  };

  const handleToggleRule = async (r: DanmakuFilterRule) => {
    try {
      await api.danmakuToggleFilter(r.id, !r.enabled);
      await loadRules();
      if (loadedInfo) await reloadCurrentDanmaku();
    } catch (err) {
      showToast(getErrorMessage(err, '更新规则状态失败'), 'error');
    }
  };

  const handleDeleteRule = async (id: number) => {
    try {
      await api.danmakuDeleteFilter(id);
      setSelectedRuleIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      await loadRules();
      if (loadedInfo) await reloadCurrentDanmaku();
    } catch (err) {
      showToast(getErrorMessage(err, '删除规则失败'), 'error');
    }
  };

  const selectedRules = useMemo(
    () => rules.filter((r) => selectedRuleIds.has(r.id)),
    [rules, selectedRuleIds]
  );
  const selectedDisabledRules = useMemo(
    () => selectedRules.filter((r) => !r.enabled),
    [selectedRules]
  );
  const selectedEnabledRules = useMemo(
    () => selectedRules.filter((r) => r.enabled),
    [selectedRules]
  );
  const allRulesSelected = rules.length > 0 && selectedRules.length === rules.length;

  const toggleSelectRule = (id: number) => {
    setSelectedRuleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAllRules = () => {
    if (allRulesSelected) {
      setSelectedRuleIds(new Set());
    } else {
      setSelectedRuleIds(new Set(rules.map((r) => r.id)));
    }
  };

  const handleInvertRuleSelection = () => {
    setSelectedRuleIds((prev) => {
      const next = new Set<number>();
      for (const r of rules) {
        if (!prev.has(r.id)) next.add(r.id);
      }
      return next;
    });
  };

  const handleExitRuleBatch = () => {
    setFilterBatchMode(false);
    setSelectedRuleIds(new Set());
    setConfirmDeleteRulesOpen(false);
    setConfirmClearRulesOpen(false);
  };

  const handleBatchToggleRules = async (enabled: boolean) => {
    const targets = enabled ? selectedDisabledRules : selectedEnabledRules;
    if (targets.length === 0 || filterBatchBusy) return;
    setFilterBatchBusy(true);
    const succeeded: number[] = [];
    let failed = 0;
    try {
      for (const r of targets) {
        try {
          await api.danmakuToggleFilter(r.id, enabled);
          succeeded.push(r.id);
        } catch {
          failed += 1;
        }
      }
      await loadRules();
      if (loadedInfo && succeeded.length > 0) {
        await reloadCurrentDanmaku();
      }
      if (succeeded.length > 0) {
        setSelectedRuleIds((prev) => {
          const next = new Set(prev);
          for (const id of succeeded) next.delete(id);
          return next;
        });
      }
      const label = enabled ? '启用' : '禁用';
      if (failed === 0) {
        showToast(`已${label} ${succeeded.length} 条屏蔽规则`, 'success');
      } else if (succeeded.length === 0) {
        showToast(`批量${label}失败（${failed} 条）`, 'error');
      } else {
        showToast(`已${label} ${succeeded.length} 条，失败 ${failed} 条`, 'info');
      }
    } finally {
      setFilterBatchBusy(false);
    }
  };

  const handleBatchDeleteRules = async () => {
    const targets = selectedRules;
    if (targets.length === 0 || filterBatchBusy) return;
    setFilterBatchBusy(true);
    const succeeded: number[] = [];
    let failed = 0;
    try {
      for (const r of targets) {
        try {
          await api.danmakuDeleteFilter(r.id);
          succeeded.push(r.id);
        } catch {
          failed += 1;
        }
      }
      await loadRules();
      if (loadedInfo && succeeded.length > 0) {
        await reloadCurrentDanmaku();
      }
      if (succeeded.length > 0) {
        setSelectedRuleIds((prev) => {
          const next = new Set(prev);
          for (const id of succeeded) next.delete(id);
          return next;
        });
      }
      setConfirmDeleteRulesOpen(false);
      if (failed === 0 && succeeded.length >= rules.length) {
        setFilterBatchMode(false);
      }
      if (failed === 0) {
        showToast(`已删除 ${succeeded.length} 条屏蔽规则`, 'info');
      } else if (succeeded.length === 0) {
        showToast(`批量删除失败（${failed} 条）`, 'error');
      } else {
        showToast(`已删除 ${succeeded.length} 条，失败 ${failed} 条`, 'info');
      }
    } finally {
      setFilterBatchBusy(false);
    }
  };

  const handleClearAllRules = async () => {
    const targets = [...rules];
    if (targets.length === 0 || filterBatchBusy) return;
    setFilterBatchBusy(true);
    const succeeded: number[] = [];
    let failed = 0;
    try {
      for (const r of targets) {
        try {
          await api.danmakuDeleteFilter(r.id);
          succeeded.push(r.id);
        } catch {
          failed += 1;
        }
      }
      await loadRules();
      if (loadedInfo && succeeded.length > 0) {
        await reloadCurrentDanmaku();
      }
      if (succeeded.length > 0) {
        setSelectedRuleIds((prev) => {
          const next = new Set(prev);
          for (const id of succeeded) next.delete(id);
          return next;
        });
      }
      setConfirmClearRulesOpen(false);
      if (failed === 0) {
        setFilterBatchMode(false);
        showToast(`已清空全部 ${succeeded.length} 条屏蔽规则`, 'info');
      } else if (succeeded.length === 0) {
        showToast(`清空规则失败（${failed} 条）`, 'error');
      } else {
        showToast(`已删除 ${succeeded.length} 条，失败 ${failed} 条`, 'info');
      }
    } finally {
      setFilterBatchBusy(false);
    }
  };

  const hasDanmaku = Boolean(loadedInfo) || mpvState.danmakuSid != null;
  const isBusyMatching = matching || autoStatus === 'matching';

  const toggleVisible = async () => {
    if (!hasDanmaku) {
      if (!isBusyMatching) {
        await handleAutoMatch();
      }
      return;
    }
    const next = !mpvState.danmakuVisible;
    try {
      await api.mpvSetDanmakuVisible(next);
    } catch {
      // ignore if mpv not running yet
    }
  };

  return (
    <div className="space-y-3">
      {/* Status Banner */}
      <div className="rounded-xl p-3 bg-gray-100/80 dark:bg-gray-800/60 border border-gray-200/70 dark:border-gray-700/60">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <MessageSquareText className="w-4 h-4 text-brand-500 flex-shrink-0" />
            <span className="text-xs font-semibold truncate text-gray-800 dark:text-gray-100">
              {isBusyMatching
                ? '正在自动匹配并拉取弹幕...'
                : loadedInfo
                  ? `${stripDanmakuSource(loadedInfo.animeTitle)} · ${stripDanmakuSource(loadedInfo.episodeTitle)}`
                  : '尚未加载弹幕'}
            </span>
          </div>
          <div className="flex items-center gap-1 flex-shrink-0">
            {loadedInfo && (
              <button
                type="button"
                onClick={() =>
                  void handleLoadEpisode(
                    { episodeId: loadedInfo.episodeId, episodeTitle: loadedInfo.episodeTitle },
                    loadedInfo.animeId,
                    loadedInfo.animeTitle,
                    true
                  )
                }
                title="强制重新拉取远程弹幕"
                className="p-1 rounded-md text-gray-500 hover:text-brand-500 hover:bg-gray-200/70 dark:hover:bg-gray-700"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => void toggleVisible()}
              disabled={isBusyMatching}
              title={
                !hasDanmaku
                  ? '尚未加载弹幕，点击自动匹配'
                  : mpvState.danmakuVisible
                    ? '隐藏 mpv 弹幕'
                    : '显示 mpv 弹幕'
              }
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors disabled:opacity-60 ${
                hasDanmaku && mpvState.danmakuVisible
                  ? 'bg-brand-500/20 text-brand-600 dark:text-brand-300'
                  : 'bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300'
              }`}
            >
              {isBusyMatching ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : hasDanmaku && mpvState.danmakuVisible ? (
                <Eye className="w-3 h-3" />
              ) : (
                <EyeOff className="w-3 h-3" />
              )}
              <span>
                {isBusyMatching
                  ? '匹配中'
                  : !hasDanmaku
                    ? '未加载'
                    : mpvState.danmakuVisible
                      ? '显示中'
                      : '已隐藏'}
              </span>
            </button>
          </div>
        </div>
        {!loadedInfo && !isBusyMatching && autoNote && (
          <p
            className={`mt-1.5 text-[11px] ${
              autoStatus === 'error'
                ? 'text-red-500 dark:text-red-400'
                : 'text-gray-500 dark:text-gray-400'
            }`}
          >
            {autoNote}
          </p>
        )}
        {loadedInfo && (
          <div className="mt-1.5 flex items-center gap-2 text-[11px] text-gray-500 dark:text-gray-400 flex-wrap">
            <span>原始 {loadedInfo.totalCount}</span>
            <span>·</span>
            <span>过滤后 {loadedInfo.filteredCount}</span>
            <span>·</span>
            <span className="text-brand-600 dark:text-brand-400 font-medium">
              有效 {loadedInfo.renderedCount} 条
            </span>
            {loadedInfo.fromCache && (
              <span className="px-1.5 rounded bg-gray-200/80 dark:bg-gray-700 text-[10px]">
                缓存
              </span>
            )}
          </div>
        )}
      </div>

      {/* Sub Tabs */}
      <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-gray-100 dark:bg-gray-800/80 text-xs font-medium">
        {[
          { id: 'source', label: '搜索匹配', icon: Search },
          { id: 'filter', label: `屏蔽 (${rules.length})`, icon: Filter },
        ].map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                const next = t.id as 'source' | 'filter';
                setSubTab(next);
                if (next !== 'filter') {
                  handleExitRuleBatch();
                }
              }}
              className={`inline-flex items-center justify-center gap-1 py-1.5 rounded-lg transition-all ${
                active
                  ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                  : 'text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Search & Match */}
      {subTab === 'source' && (
        <div className="space-y-2.5">
          <div className="flex gap-1.5">
            <form onSubmit={handleSearch} className="flex-1 flex gap-1.5">
              <input
                type="text"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="输入片名搜索弹幕..."
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg text-xs bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
              <button
                type="submit"
                disabled={searching}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
              >
                {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : '搜索'}
              </button>
            </form>
            <button
              type="button"
              onClick={() => void handleAutoMatch()}
              disabled={matching}
              title="按当前文件名自动匹配弹幕"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-300 border border-amber-500/30 disabled:opacity-50"
            >
              {matching ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>自动</span>
            </button>
            <button
              type="button"
              onClick={() => void handleImportLocalXml()}
              disabled={importingXml}
              title="导入本地 B站 / DanDanPlay .xml 弹幕文件"
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium bg-sky-500/15 hover:bg-sky-500/25 text-sky-600 dark:text-sky-300 border border-sky-500/30 disabled:opacity-50"
            >
              {importingXml ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileUp className="w-3.5 h-3.5" />
              )}
              <span className="hidden xl:inline">XML</span>
            </button>
          </div>

          {selectedAnime ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedAnime(null);
                    setEpisodes([]);
                  }}
                  className="text-brand-600 dark:text-brand-400 hover:underline font-medium"
                >
                  ← 返回搜索结果
                </button>
                <span className="text-gray-500 truncate max-w-[180px]">
                  {selectedAnime.animeTitle}
                </span>
              </div>

              {loadingEpisodes ? (
                <div className="py-6 flex justify-center">
                  <Loader2 className="w-5 h-5 animate-spin text-brand-500" />
                </div>
              ) : (
                <div className="max-h-[340px] overflow-y-auto space-y-1 pr-1">
                  {episodes.map((ep, idx) => {
                    const isCurrent = loadedInfo?.episodeId === ep.episodeId;
                    return (
                      <button
                        key={ep.episodeId}
                        type="button"
                        onClick={() => void handleLoadEpisode(ep)}
                        disabled={loadingEpId === ep.episodeId}
                        className={`w-full text-left px-3 py-2 rounded-lg text-xs flex items-center justify-between gap-2 transition-colors ${
                          isCurrent
                            ? 'bg-brand-500/20 text-brand-700 dark:text-brand-300 border border-brand-500/40 font-semibold'
                            : 'bg-gray-50 dark:bg-gray-800/60 hover:bg-brand-500/10 text-gray-700 dark:text-gray-200 border border-transparent'
                        }`}
                      >
                        <span className="truncate">
                          {idx + 1}. {ep.episodeTitle}
                        </span>
                        {loadingEpId === ep.episodeId && (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-500 flex-shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="max-h-[360px] overflow-y-auto space-y-1.5 pr-1">
              {animes.map((a) => (
                <button
                  key={a.animeId}
                  type="button"
                  onClick={() => void handleSelectAnime(a)}
                  className="w-full text-left p-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 hover:bg-brand-500/10 border border-gray-200/50 dark:border-gray-700/40 hover:border-brand-500/40 transition-all"
                >
                  <div className="text-xs font-semibold text-gray-800 dark:text-gray-100 line-clamp-1">
                    {a.animeTitle}
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[10px] text-gray-500 dark:text-gray-400">
                    {a.typeDescription && (
                      <span className="px-1.5 py-0.2 rounded bg-gray-200/70 dark:bg-gray-700">
                        {a.typeDescription}
                      </span>
                    )}
                    {a.episodeCount ? <span>共 {a.episodeCount} 集</span> : null}
                    {a.source && <span>{a.source}</span>}
                  </div>
                </button>
              ))}
              {animes.length === 0 && !searching && (
                <p className="py-8 text-center text-xs text-gray-400">
                  点击「自动」按文件名匹配，或输入片名搜索弹幕库
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Keyword / Regex Filter Rules */}
      {subTab === 'filter' && (
        <div className="space-y-2.5 text-xs">
          <form onSubmit={handleAddRule} className="space-y-1.5">
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newPattern}
                onChange={(e) => setNewPattern(e.target.value)}
                placeholder={newIsRegex ? '输入正则表达式，如 剧透|^[0-9]+$' : '输入屏蔽关键词'}
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
              />
              <button
                type="submit"
                className="px-2.5 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-white inline-flex items-center gap-1 font-medium"
              >
                <Plus className="w-3.5 h-3.5" />
                添加
              </button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-gray-500 dark:text-gray-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newIsRegex}
                  onChange={(e) => setNewIsRegex(e.target.checked)}
                  className="accent-brand-500"
                />
                <span>使用正则表达式匹配</span>
              </label>
              <div className="flex items-center gap-1 flex-wrap">
                {rules.length > 0 && (
                  <button
                    type="button"
                    disabled={filterBatchBusy}
                    onClick={() => {
                      if (filterBatchMode) {
                        handleExitRuleBatch();
                      } else {
                        setFilterBatchMode(true);
                        setSelectedRuleIds(new Set());
                      }
                    }}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] border transition-colors disabled:opacity-45 ${
                      filterBatchMode
                        ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400 border-brand-500/40 font-medium'
                        : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent'
                    }`}
                    title="批量管理屏蔽规则"
                  >
                    <CheckSquare className="w-3 h-3" />
                    {filterBatchMode ? '退出批量' : '批量操作'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowFilterImport((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-[10px]"
                  title="批量导入规则 (JSON 或每行一条)"
                >
                  <Upload className="w-3 h-3" />
                  导入
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportFilters()}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-[10px]"
                  title="导出全部规则到剪贴板"
                >
                  <Download className="w-3 h-3" />
                  导出
                </button>
              </div>
            </div>
          </form>

          {showFilterImport && (
            <div className="p-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700 space-y-2">
              <textarea
                rows={4}
                value={importFilterText}
                onChange={(e) => setImportFilterText(e.target.value)}
                placeholder={'粘贴 JSON 数组，或每行一条关键词（正则请用 /表达式/ 包裹）'}
                className="w-full px-2.5 py-1.5 rounded-lg text-[11px] font-mono bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700"
              />
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleImportFiltersSubmit(false)}
                  className="px-2.5 py-1 rounded-lg bg-brand-600 text-white text-[11px] font-medium"
                >
                  增量导入
                </button>
                <button
                  type="button"
                  onClick={() => void handleImportFiltersSubmit(true)}
                  className="px-2.5 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-medium"
                >
                  覆盖导入
                </button>
              </div>
            </div>
          )}

          {filterBatchMode && (
            <BatchActionBar
              compact
              selectedCount={selectedRules.length}
              totalCount={rules.length}
              allSelected={allRulesSelected}
              onToggleSelectAll={handleToggleSelectAllRules}
              onInvertSelection={handleInvertRuleSelection}
              onClearSelection={() => setSelectedRuleIds(new Set())}
              onExit={handleExitRuleBatch}
              busy={filterBatchBusy}
            >
              <button
                type="button"
                disabled={filterBatchBusy || selectedDisabledRules.length === 0}
                onClick={() => void handleBatchToggleRules(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-brand-600 hover:bg-brand-500 text-white transition-colors disabled:opacity-45"
              >
                <CheckCircle2 className="w-3 h-3" />
                <span>启用所选</span>
              </button>
              <button
                type="button"
                disabled={filterBatchBusy || selectedEnabledRules.length === 0}
                onClick={() => void handleBatchToggleRules(false)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border bg-white/80 dark:bg-gray-900/75 border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 hover:text-brand-600 dark:hover:text-brand-400 transition-colors disabled:opacity-45"
              >
                <XCircle className="w-3 h-3" />
                <span>禁用所选</span>
              </button>
              <button
                type="button"
                disabled={filterBatchBusy || selectedRules.length === 0}
                onClick={() => setConfirmDeleteRulesOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-45"
              >
                <Trash2 className="w-3 h-3" />
                <span>删除所选 ({selectedRules.length})</span>
              </button>
              <button
                type="button"
                disabled={filterBatchBusy || rules.length === 0}
                onClick={() => setConfirmClearRulesOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-400 border border-red-500/30 transition-colors disabled:opacity-45"
              >
                <span>清空全部</span>
              </button>
            </BatchActionBar>
          )}

          <div className="max-h-[300px] overflow-y-auto space-y-1.5 pr-1">
            {rules.map((r) => {
              const isSelected = selectedRuleIds.has(r.id);
              if (filterBatchMode) {
                return (
                  <div
                    key={r.id}
                    onClick={() => toggleSelectRule(r.id)}
                    className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border cursor-pointer transition-all ${
                      isSelected
                        ? 'bg-brand-500/10 dark:bg-brand-500/15 border-brand-500 ring-1 ring-brand-500/30'
                        : 'bg-gray-50 dark:bg-gray-800/60 border-gray-200/50 dark:border-gray-700/50 hover:border-brand-500/45'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span className="flex-shrink-0 text-gray-400">
                        {isSelected ? (
                          <CheckSquare className="w-4 h-4 text-brand-500" />
                        ) : (
                          <Square className="w-4 h-4" />
                        )}
                      </span>
                      <span
                        className={`truncate font-mono ${
                          r.enabled
                            ? 'text-gray-800 dark:text-gray-100'
                            : 'line-through text-gray-400'
                        }`}
                      >
                        {r.pattern}
                      </span>
                      {r.isRegex && (
                        <span className="px-1 rounded text-[10px] bg-purple-500/15 text-purple-500 dark:text-purple-300 flex-shrink-0">
                          Regex
                        </span>
                      )}
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium flex-shrink-0 border ${
                        r.enabled
                          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/25'
                          : 'bg-gray-200/80 dark:bg-gray-700/80 text-gray-500 dark:text-gray-400 border-gray-300/60 dark:border-gray-600/50'
                      }`}
                    >
                      {r.enabled ? '已启用' : '已禁用'}
                    </span>
                  </div>
                );
              }
              return (
                <div
                  key={r.id}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-gray-50 dark:bg-gray-800/60 border border-gray-200/50 dark:border-gray-700/50"
                >
                  <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={r.enabled}
                      onChange={() => void handleToggleRule(r)}
                      className="accent-brand-500"
                    />
                    <span
                      className={`truncate font-mono ${
                        r.enabled ? 'text-gray-800 dark:text-gray-100' : 'line-through text-gray-400'
                      }`}
                    >
                      {r.pattern}
                    </span>
                    {r.isRegex && (
                      <span className="px-1 rounded text-[10px] bg-purple-500/15 text-purple-500 dark:text-purple-300">
                        Regex
                      </span>
                    )}
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleDeleteRule(r.id)}
                    className="p-1 text-gray-400 hover:text-red-500"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
            {rules.length === 0 && (
              <p className="py-6 text-center text-gray-400">暂无弹幕屏蔽规则</p>
            )}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmDeleteRulesOpen}
        variant="danger"
        loading={filterBatchBusy}
        title="批量删除弹幕屏蔽规则"
        description={`确定删除已选中的 ${selectedRules.length} 条弹幕屏蔽规则吗？此操作无法撤销。`}
        confirmLabel={`删除 (${selectedRules.length})`}
        onCancel={() => setConfirmDeleteRulesOpen(false)}
        onConfirm={handleBatchDeleteRules}
      />

      <ConfirmDialog
        open={confirmClearRulesOpen}
        variant="danger"
        loading={filterBatchBusy}
        title="清空全部弹幕屏蔽规则"
        description={`确定删除全部 ${rules.length} 条弹幕屏蔽规则吗？此操作无法撤销。`}
        confirmLabel="确认清空"
        onCancel={() => setConfirmClearRulesOpen(false)}
        onConfirm={handleClearAllRules}
      />
    </div>
  );
};
