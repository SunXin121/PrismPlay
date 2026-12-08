import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  CheckCircle2,
  CheckSquare,
  Download,
  FolderOpen,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatBytes, formatSpeed } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { DownloadTaskRecord } from '@/types';

type FilterTab = 'all' | 'active' | 'completed' | 'failed';

/** Phase 6 (T6.3): Full offline download management center with folder picker, concurrency config & direct local playback. */
export const DownloadsPage: React.FC = () => {
  const { settings, updateSettings, openDirectUrlAndPlay, showToast } = useApp();
  const [tasks, setTasks] = useState<DownloadTaskRecord[]>([]);
  const [rootDir, setRootDir] = useState('');
  const [tab, setTab] = useState<FilterTab>('all');
  const [showConfig, setShowConfig] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DownloadTaskRecord | null>(null);
  const [deleteWithFile, setDeleteWithFile] = useState(true);
  const [deletingSingle, setDeletingSingle] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingCompleted, setClearingCompleted] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmBatchDeleteOpen, setConfirmBatchDeleteOpen] = useState(false);
  const [batchDeleteWithFile, setBatchDeleteWithFile] = useState(false);

  const loadTasks = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const [list, dir] = await Promise.all([api.downloadList(), api.downloadGetRootDir()]);
      setTasks(list);
      setRootDir(dir);
      const existing = new Set(list.map((t) => t.id));
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Set<string>();
        for (const id of prev) {
          if (existing.has(id)) next.add(id);
          else changed = true;
        }
        return changed ? next : prev;
      });
    } catch (e) {
      showToast(getErrorMessage(e, '加载下载列表失败'), 'error');
    }
  }, [showToast]);

  useEffect(() => {
    void loadTasks();
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    listen<DownloadTaskRecord>('download:progress', (ev) => {
      const u = ev.payload;
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === u.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = u;
          return next;
        }
        return [u, ...prev];
      });
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, [loadTasks]);

  const counts = useMemo(() => {
    let active = 0;
    let completed = 0;
    let failed = 0;
    for (const t of tasks) {
      if (['queued', 'downloading', 'merging', 'paused'].includes(t.status)) active += 1;
      else if (t.status === 'completed') completed += 1;
      else failed += 1;
    }
    return { all: tasks.length, active, completed, failed };
  }, [tasks]);

  const visible = useMemo(() => {
    if (tab === 'all') return tasks;
    if (tab === 'active') {
      return tasks.filter((t) =>
        ['queued', 'downloading', 'merging', 'paused'].includes(t.status)
      );
    }
    if (tab === 'completed') return tasks.filter((t) => t.status === 'completed');
    return tasks.filter((t) => t.status === 'failed' || t.status === 'cancelled');
  }, [tasks, tab]);

  const runningTasks = useMemo(
    () =>
      tasks.filter(
        (t) => t.status === 'downloading' || t.status === 'queued' || t.status === 'merging'
      ),
    [tasks]
  );

  const pausedTasks = useMemo(() => tasks.filter((t) => t.status === 'paused'), [tasks]);

  const failedTasks = useMemo(
    () => tasks.filter((t) => t.status === 'failed' || t.status === 'cancelled'),
    [tasks]
  );

  const visibleIds = useMemo(() => visible.map((t) => t.id), [visible]);

  const selectedVisibleTasks = useMemo(
    () => visible.filter((t) => selectedIds.has(t.id)),
    [visible, selectedIds]
  );

  const allVisibleSelected =
    visible.length > 0 && selectedVisibleTasks.length === visible.length;

  const selectedPausable = useMemo(
    () =>
      selectedVisibleTasks.filter(
        (t) => t.status === 'downloading' || t.status === 'queued' || t.status === 'merging'
      ),
    [selectedVisibleTasks]
  );

  const selectedResumable = useMemo(
    () =>
      selectedVisibleTasks.filter(
        (t) => t.status === 'paused' || t.status === 'failed' || t.status === 'cancelled'
      ),
    [selectedVisibleTasks]
  );

  const selectedCancellable = useMemo(
    () =>
      selectedVisibleTasks.filter(
        (t) => t.status !== 'completed' && t.status !== 'cancelled'
      ),
    [selectedVisibleTasks]
  );

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
    });
  };

  const handleInvertSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleIds) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleIds) next.delete(id);
      return next;
    });
  };

  const handleExitBatch = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
    setConfirmBatchDeleteOpen(false);
  };

  const pruneSelected = (ids: string[]) => {
    if (ids.length === 0) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
  };

  const runTaskBatch = async (
    targets: DownloadTaskRecord[],
    actionLabel: string,
    executor: (task: DownloadTaskRecord) => Promise<boolean | void>,
    opts?: { prune?: boolean; successTone?: 'success' | 'info' }
  ) => {
    if (targets.length === 0 || batchBusy) return { succeeded: 0, failed: 0 };
    setBatchBusy(true);
    const succeededIds: string[] = [];
    let failed = 0;
    try {
      for (const task of targets) {
        try {
          const res = await executor(task);
          if (res === false) failed += 1;
          else succeededIds.push(task.id);
        } catch {
          failed += 1;
        }
      }
      await loadTasks();
      if (opts?.prune) {
        pruneSelected(succeededIds);
      }
      const succeeded = succeededIds.length;
      if (failed === 0) {
        showToast(`已${actionLabel} ${succeeded} 个任务`, opts?.successTone ?? 'info');
      } else if (succeeded === 0) {
        showToast(`${actionLabel}失败（${failed} 个）`, 'error');
      } else {
        showToast(`已${actionLabel} ${succeeded} 个任务，失败 ${failed} 个`, 'info');
      }
      return { succeeded, failed };
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDeleteConfirm = async () => {
    const targets = selectedVisibleTasks;
    const withFile = batchDeleteWithFile;
    if (targets.length === 0 || batchBusy) return;
    const label = withFile ? '删除任务及本地文件' : '删除记录';
    const { succeeded, failed } = await runTaskBatch(
      targets,
      label,
      (task) => api.downloadDelete(task.id, withFile),
      { prune: true, successTone: 'info' }
    );
    setConfirmBatchDeleteOpen(false);
    if (failed === 0 && succeeded >= visible.length) {
      setBatchMode(false);
    }
  };

  const pickDownloadDir = async () => {
    if (!isTauriRuntime()) return;
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        title: '选择离线下载保存根目录',
      });
      if (typeof picked === 'string' && picked.trim()) {
        await updateSettings({
          ...settings,
          download: { ...settings.download, downloadDir: picked.trim() },
        });
        setRootDir(picked.trim());
      }
    } catch (e) {
      showToast(getErrorMessage(e, '选择目录失败'), 'error');
    }
  };

  const statusMeta = (st: string) => {
    switch (st) {
      case 'downloading':
        return { label: '下载中', cls: 'bg-brand-500/15 text-brand-600 dark:text-brand-300' };
      case 'merging':
        return { label: '合并封装中', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-300' };
      case 'queued':
        return { label: '排队中', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-300' };
      case 'paused':
        return { label: '已暂停', cls: 'bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300' };
      case 'completed':
        return { label: '已完成', cls: 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400' };
      case 'cancelled':
        return { label: '已取消', cls: 'bg-gray-200 dark:bg-gray-800 text-gray-500' };
      default:
        return { label: '失败', cls: 'bg-red-500/15 text-red-500' };
    }
  };

  const dlCfg = settings.download;

  return (
    <div className="max-w-6xl mx-auto space-y-5 animate-fade-in">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold flex items-center gap-2">
            <Download className="w-5 h-5 text-brand-500" />
            <span>离线下载</span>
          </h1>
          {rootDir && (
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 truncate max-w-xl font-mono">
              {rootDir}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void api.downloadOpenFolder().catch((e) => showToast(getErrorMessage(e), 'error'))}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>打开目录</span>
          </button>
          <button
            type="button"
            onClick={() => setShowConfig((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border ${
              showConfig
                ? 'bg-brand-500/15 text-brand-600 border-brand-500/40'
                : 'bg-white/80 dark:bg-gray-900/70 border-gray-200 dark:border-gray-800'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>下载设置</span>
          </button>
          {counts.completed + counts.failed > 0 && (
            <button
              type="button"
              disabled={batchBusy || clearingCompleted}
              onClick={() => setConfirmClearOpen(true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>清理记录</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadTasks()}
            className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            title="刷新"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Download Engine Inline Config */}
      {showConfig && (
        <div className="p-4 rounded-2xl bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="font-semibold mb-1">下载保存根目录</div>
              <div className="font-mono text-[11px] text-gray-500 truncate">
                {dlCfg.downloadDir || rootDir}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void pickDownloadDir()}
              className="px-3.5 py-1.5 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-semibold"
            >
              更改目录
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block font-semibold mb-1">
                同时下载任务数 ({dlCfg.maxConcurrentTasks})
              </label>
              <input
                type="range"
                min={1}
                max={6}
                value={dlCfg.maxConcurrentTasks}
                onChange={(e) =>
                  void updateSettings({
                    ...settings,
                    download: { ...dlCfg, maxConcurrentTasks: Number(e.target.value) },
                  })
                }
                className="w-full prism-slider"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                单任务 M3U8 并发线程 ({dlCfg.threadsPerTask})
              </label>
              <input
                type="range"
                min={1}
                max={16}
                value={dlCfg.threadsPerTask}
                onChange={(e) =>
                  void updateSettings({
                    ...settings,
                    download: { ...dlCfg, threadsPerTask: Number(e.target.value) },
                  })
                }
                className="w-full prism-slider"
              />
            </div>
            <label className="flex items-center justify-between p-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 cursor-pointer">
              <span>ffmpeg 无损封装 MP4</span>
              <input
                type="checkbox"
                checked={dlCfg.remuxMp4}
                onChange={(e) =>
                  void updateSettings({
                    ...settings,
                    download: { ...dlCfg, remuxMp4: e.target.checked },
                  })
                }
                className="accent-brand-500 w-4 h-4"
              />
            </label>
            <label className="flex items-center justify-between p-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 cursor-pointer">
              <span>播放优先命中离线文件</span>
              <input
                type="checkbox"
                checked={dlCfg.preferOfflinePlayback !== false}
                onChange={(e) =>
                  void updateSettings({
                    ...settings,
                    download: { ...dlCfg, preferOfflinePlayback: e.target.checked },
                  })
                }
                className="accent-brand-500 w-4 h-4"
              />
            </label>
          </div>
        </div>
      )}

      {/* Filter Tabs & Quick Queue Actions */}
      <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
        <div className="flex items-center gap-1.5 flex-wrap">
          {(
            [
              ['all', `全部 (${counts.all})`],
              ['active', `进行中 / 暂停 (${counts.active})`],
              ['completed', `已完成 (${counts.completed})`],
              ['failed', `失败 / 取消 (${counts.failed})`],
            ] as Array<[FilterTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-3 py-1.5 rounded-xl font-medium transition-colors ${
                tab === id
                  ? 'bg-brand-600 text-white shadow-sm'
                  : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {runningTasks.length > 0 && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={() =>
                void runTaskBatch(runningTasks, '暂停', (t) => api.downloadPause(t.id))
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-medium bg-amber-500/15 text-amber-600 dark:text-amber-300 hover:bg-amber-500/25 disabled:opacity-45 transition-colors"
            >
              <Pause className="w-3.5 h-3.5" />
              <span>全部暂停</span>
            </button>
          )}
          {pausedTasks.length > 0 && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={() =>
                void runTaskBatch(
                  pausedTasks,
                  '继续',
                  async (t) => {
                    await api.downloadResume(t.id);
                  },
                  { successTone: 'success' }
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-medium bg-brand-500/15 text-brand-600 dark:text-brand-400 hover:bg-brand-500/25 disabled:opacity-45 transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              <span>全部继续</span>
            </button>
          )}
          {failedTasks.length > 0 && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={() =>
                void runTaskBatch(
                  failedTasks,
                  '重试',
                  async (t) => {
                    await api.downloadRetry(t.id);
                  },
                  { successTone: 'success' }
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl font-medium bg-brand-500/15 text-brand-600 dark:text-brand-400 hover:bg-brand-500/25 disabled:opacity-45 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>重试失败</span>
            </button>
          )}
          {tasks.length > 0 && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => {
                if (batchMode) {
                  handleExitBatch();
                } else {
                  setBatchMode(true);
                  setSelectedIds(new Set());
                }
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-medium border transition-colors disabled:opacity-45 ${
                batchMode
                  ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400 border-brand-500/40'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent text-gray-700 dark:text-gray-200'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>{batchMode ? '退出批量' : '批量操作'}</span>
            </button>
          )}
        </div>
      </div>

      {batchMode && (
        <BatchActionBar
          selectedCount={selectedVisibleTasks.length}
          totalCount={visible.length}
          allSelected={allVisibleSelected}
          onToggleSelectAll={handleToggleSelectAll}
          onInvertSelection={handleInvertSelection}
          onClearSelection={handleClearSelection}
          onExit={handleExitBatch}
          busy={batchBusy}
        >
          <button
            type="button"
            disabled={batchBusy || selectedPausable.length === 0}
            onClick={() =>
              void runTaskBatch(
                selectedPausable,
                '暂停',
                (t) => api.downloadPause(t.id),
                { prune: true }
              )
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-500/30 transition-colors disabled:opacity-45"
          >
            {batchBusy ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Pause className="w-3.5 h-3.5" />
            )}
            <span>
              暂停所选{selectedPausable.length > 0 ? ` (${selectedPausable.length})` : ''}
            </span>
          </button>
          <button
            type="button"
            disabled={batchBusy || selectedResumable.length === 0}
            onClick={() =>
              void runTaskBatch(
                selectedResumable,
                '继续/重试',
                async (t) => {
                  if (t.status === 'paused') await api.downloadResume(t.id);
                  else await api.downloadRetry(t.id);
                },
                { prune: true, successTone: 'success' }
              )
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white transition-colors disabled:opacity-45"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>
              继续/重试{selectedResumable.length > 0 ? ` (${selectedResumable.length})` : ''}
            </span>
          </button>
          <button
            type="button"
            disabled={batchBusy || selectedCancellable.length === 0}
            onClick={() =>
              void runTaskBatch(
                selectedCancellable,
                '取消',
                (t) => api.downloadCancel(t.id),
                { prune: true }
              )
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border bg-white/80 dark:bg-gray-900/75 border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-red-400 hover:text-red-500 transition-colors disabled:opacity-45"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>
              取消所选{selectedCancellable.length > 0 ? ` (${selectedCancellable.length})` : ''}
            </span>
          </button>
          <button
            type="button"
            disabled={batchBusy || selectedVisibleTasks.length === 0}
            onClick={() => {
              setBatchDeleteWithFile(false);
              setConfirmBatchDeleteOpen(true);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-45"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>删除所选 ({selectedVisibleTasks.length})</span>
          </button>
        </BatchActionBar>
      )}

      {/* Tasks List */}
      {visible.length === 0 ? (
        <div className="py-16 text-center text-xs text-gray-400 rounded-2xl border border-dashed border-gray-300 dark:border-gray-800 space-y-2">
          <Download className="w-8 h-8 mx-auto opacity-40" />
          <p>暂无下载任务</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {visible.map((t) => {
            const meta = statusMeta(t.status);
            const isRunning = t.status === 'downloading' || t.status === 'queued' || t.status === 'merging';
            const isSelected = selectedIds.has(t.id);
            return (
              <div
                key={t.id}
                onClick={batchMode ? () => toggleSelectId(t.id) : undefined}
                className={`p-3.5 rounded-2xl bg-white/80 dark:bg-gray-900/70 border space-y-2.5 transition-all ${
                  batchMode
                    ? isSelected
                      ? 'border-brand-500 ring-1 ring-brand-500/40 bg-brand-500/5 dark:bg-brand-500/10 cursor-pointer'
                      : 'border-gray-200/70 dark:border-gray-800 hover:border-brand-500/45 cursor-pointer'
                    : 'border-gray-200/70 dark:border-gray-800'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    {batchMode && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSelectId(t.id);
                        }}
                        aria-label={isSelected ? '取消选择任务' : '选择任务'}
                        className="mt-0.5 flex-shrink-0 text-gray-400 hover:text-brand-500 transition-colors"
                      >
                        {isSelected ? (
                          <CheckSquare className="w-5 h-5 text-brand-500" />
                        ) : (
                          <Square className="w-5 h-5" />
                        )}
                      </button>
                    )}
                    {t.poster ? (
                      <img
                        src={t.poster}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-11 h-15 rounded-lg object-cover bg-gray-200 dark:bg-gray-800 flex-shrink-0"
                      />
                    ) : null}
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold truncate">
                          {t.title} · {t.episodeName || `第 ${t.episodeIndex + 1} 集`}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${meta.cls}`}>
                          {meta.label}
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono uppercase bg-gray-100 dark:bg-gray-800 text-gray-500">
                          {t.taskType}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono text-gray-500">
                        <span>{t.progress.toFixed(1)}%</span>
                        {t.totalSegments > 0 ? (
                          <span>
                            分片 {t.downloadedSegments}/{t.totalSegments}
                          </span>
                        ) : null}
                        <span>
                          {formatBytes(t.downloadedBytes)}
                          {t.totalBytes > 0 && t.status !== 'completed'
                            ? ` / ${formatBytes(t.totalBytes)}`
                            : ''}
                        </span>
                        {t.speedBps > 0 && t.status === 'downloading' && (
                          <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                            {formatSpeed(t.speedBps)}
                          </span>
                        )}
                      </div>
                      {t.errorMessage && (
                        <div className="text-[11px] text-red-500 flex items-center gap-1">
                          <XCircle className="w-3 h-3 flex-shrink-0" />
                          <span className="truncate">{t.errorMessage}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Controls */}
                  <div
                    className="flex items-center gap-1.5 flex-shrink-0"
                    onClick={(e) => {
                      if (batchMode) e.stopPropagation();
                    }}
                  >
                    {t.status === 'completed' && (
                      <button
                        type="button"
                        onClick={() =>
                          openDirectUrlAndPlay({
                            id: t.sessionId || t.id,
                            url: t.outputPath,
                            title: `${t.title} · ${t.episodeName}`,
                            proxyMode: 'none',
                            sourceKind: 'local',
                            sourceName: '本地离线缓存',
                            meta: {
                              poster: t.poster,
                              initialEpisodeIndex: 0,
                              autoStart: true,
                            },
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
                      >
                        <Play className="w-3.5 h-3.5 fill-white" />
                        <span>播放</span>
                      </button>
                    )}
                    {isRunning && (
                      <button
                        type="button"
                        onClick={() => void api.downloadPause(t.id)}
                        className="p-1.5 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-300 hover:bg-amber-500/25"
                        title="暂停"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(t.status === 'paused' || t.status === 'failed' || t.status === 'cancelled') && (
                      <button
                        type="button"
                        onClick={() => void api.downloadResume(t.id)}
                        className="p-1.5 rounded-xl bg-brand-500/15 text-brand-600 dark:text-brand-300 hover:bg-brand-500/25"
                        title={t.status === 'paused' ? '断点续传' : '重试'}
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {t.status === 'completed' && (
                      <button
                        type="button"
                        onClick={() => void api.downloadOpenFolder(t.outputPath)}
                        className="p-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700"
                        title="打开所在目录"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteWithFile(t.status !== 'completed');
                        setDeleteTarget(t);
                      }}
                      className="p-1.5 rounded-xl text-gray-400 hover:text-red-500 hover:bg-red-500/10"
                      title="删除任务"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="h-1.5 rounded-full bg-gray-200/80 dark:bg-gray-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      t.status === 'completed'
                        ? 'bg-emerald-500'
                        : t.status === 'failed'
                          ? 'bg-red-500'
                          : t.status === 'paused'
                            ? 'bg-gray-400'
                            : 'bg-gradient-to-r from-brand-500 to-sky-500'
                    }`}
                    style={{ width: `${Math.max(0, Math.min(100, t.progress))}%` }}
                  />
                </div>
                {t.status === 'completed' && (
                  <div className="text-[10px] font-mono text-gray-400 flex items-center gap-1 truncate">
                    <CheckCircle2 className="w-3 h-3 text-emerald-500 flex-shrink-0" />
                    <span className="truncate">{t.outputPath}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        variant="danger"
        loading={deletingSingle}
        title="删除下载任务"
        description={`确定删除「${deleteTarget?.title || ''} · ${deleteTarget?.episodeName || ''}」吗？`}
        confirmLabel={deleteWithFile ? '删除任务与本地文件' : '仅删除记录'}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          setDeletingSingle(true);
          try {
            const targetId = deleteTarget.id;
            await api.downloadDelete(targetId, deleteWithFile);
            setDeleteTarget(null);
            pruneSelected([targetId]);
            await loadTasks();
            showToast(deleteWithFile ? '已删除任务及本地文件' : '已移除任务记录', 'info');
          } catch (e) {
            showToast(getErrorMessage(e, '删除下载任务失败'), 'error');
          } finally {
            setDeletingSingle(false);
          }
        }}
      />

      <ConfirmDialog
        open={confirmBatchDeleteOpen}
        variant="danger"
        loading={batchBusy}
        title="批量删除下载任务"
        description={
          <div className="space-y-2.5">
            <p>
              确定删除已选中的 <strong>{selectedVisibleTasks.length}</strong> 个下载任务吗？此操作无法撤销。
            </p>
            <label className="flex items-center gap-2 text-xs text-gray-700 dark:text-gray-200 cursor-pointer select-none pt-1">
              <input
                type="checkbox"
                checked={batchDeleteWithFile}
                onChange={(e) => setBatchDeleteWithFile(e.target.checked)}
                className="accent-brand-500 w-3.5 h-3.5"
              />
              <span>同时删除本地已下载文件</span>
            </label>
          </div>
        }
        confirmLabel={
          batchDeleteWithFile
            ? `删除任务与文件 (${selectedVisibleTasks.length})`
            : `仅删除记录 (${selectedVisibleTasks.length})`
        }
        onCancel={() => setConfirmBatchDeleteOpen(false)}
        onConfirm={handleBatchDeleteConfirm}
      />

      <ConfirmDialog
        open={confirmClearOpen}
        variant="danger"
        loading={clearingCompleted}
        title="清理已结束下载记录"
        description={`确定清理 ${counts.completed + counts.failed} 条已完成、失败或已取消的下载记录吗？（保留本地视频文件）`}
        confirmLabel="确认清理"
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={async () => {
          setClearingCompleted(true);
          try {
            const n = await api.downloadClearCompleted(true);
            await loadTasks();
            setConfirmClearOpen(false);
            showToast(`已清理 ${n} 条已结束记录（保留本地视频文件）`, 'info');
          } catch (e) {
            showToast(getErrorMessage(e, '清理记录失败'), 'error');
          } finally {
            setClearingCompleted(false);
          }
        }}
      />
    </div>
  );
};
