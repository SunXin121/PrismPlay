import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CheckSquare, Database, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatBytes, formatRelativeTime } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { SavedQuarkFileRecord } from '@/types';
import {
  SETTINGS_CARD_CLS,
  SETTINGS_INPUT_CLS,
  SETTINGS_LABEL_CLS,
  type SettingsSectionProps,
} from './shared';
import { MultiNetdiskSection } from './MultiNetdiskSection';

export const QuarkSettingsSection: React.FC<SettingsSectionProps> = ({
  draft,
  setDraft,
  testing,
  setTesting,
}) => {
  const { showToast } = useApp();
  const [savedFiles, setSavedFiles] = useState<SavedQuarkFileRecord[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [deletingFids, setDeletingFids] = useState(false);
  const [confirmClearAll, setConfirmClearAll] = useState(false);

  // Multi-select batch state for Quark temp files
  const [batchMode, setBatchMode] = useState(false);
  const [selectedFids, setSelectedFids] = useState<Set<string>>(() => new Set());
  const [confirmDeleteSelected, setConfirmDeleteSelected] = useState(false);

  const loadSavedFiles = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoadingFiles(true);
    try {
      setSavedFiles(await api.quarkListSavedFiles());
    } catch {
      // ignore
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    void loadSavedFiles();
  }, [loadSavedFiles]);

  const totalSavedBytes = savedFiles.reduce((acc, f) => acc + f.fileSize, 0);

  const savedFileIds = useMemo(() => savedFiles.map((f) => f.savedFid), [savedFiles]);

  useEffect(() => {
    if (selectedFids.size === 0) return;
    const valid = new Set(savedFileIds);
    setSelectedFids((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [savedFileIds, selectedFids.size]);

  const selectedFiles = useMemo(
    () => savedFiles.filter((f) => selectedFids.has(f.savedFid)),
    [savedFiles, selectedFids]
  );
  const selectedBytes = useMemo(
    () => selectedFiles.reduce((acc, f) => acc + f.fileSize, 0),
    [selectedFiles]
  );
  const allFilesSelected =
    savedFileIds.length > 0 && savedFileIds.every((id) => selectedFids.has(id));

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedFids(new Set());
  }, []);

  const toggleFid = useCallback((fid: string) => {
    setSelectedFids((prev) => {
      const next = new Set(prev);
      if (next.has(fid)) next.delete(fid);
      else next.add(fid);
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    setSelectedFids(allFilesSelected ? new Set() : new Set(savedFileIds));
  }, [allFilesSelected, savedFileIds]);

  const handleInvertSelection = useCallback(() => {
    setSelectedFids((prev) => {
      const next = new Set<string>();
      for (const id of savedFileIds) {
        if (!prev.has(id)) next.add(id);
      }
      return next;
    });
  }, [savedFileIds]);

  return (
    <div className="space-y-5">
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold">夸克网盘</h2>
          <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={draft.quark.enabled}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  quark: { ...prev.quark, enabled: e.target.checked },
                }))
              }
              className="accent-brand-500 w-4 h-4"
            />
            <span>启用</span>
          </label>
        </div>

        <div>
          <label className={SETTINGS_LABEL_CLS}>
            Cookie
          </label>
          <textarea
            rows={3}
            value={draft.quark.cookie}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                quark: { ...prev.quark, cookie: e.target.value },
              }))
            }
            placeholder="粘贴夸克网盘 Cookie"
            className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className={SETTINGS_LABEL_CLS}>转存目录</label>
            <input
              type="text"
              value={draft.quark.savePath}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  quark: { ...prev.quark, savePath: e.target.value },
                }))
              }
              placeholder="/PrismPlay_Temp"
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>播放模式</label>
            <Select
              value={draft.quark.playMode}
              onChange={(v) =>
                setDraft((prev) => ({
                  ...prev,
                  quark: { ...prev.quark, playMode: v },
                }))
              }
              options={[
                { value: 'direct_first', label: '原画直链优先' },
                { value: 'transcode_first', label: '云端转码优先' },
              ]}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end pt-2 border-t border-gray-200/60 dark:border-gray-800">
          <label className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/60 cursor-pointer min-h-[38px]">
            <span className="text-xs font-semibold">多线程代理</span>
            <input
              type="checkbox"
              checked={draft.quark.multiThread}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  quark: { ...prev.quark, multiThread: e.target.checked },
                }))
              }
              className="accent-brand-500 w-4 h-4"
            />
          </label>

          <div>
            <label className={SETTINGS_LABEL_CLS}>并发连接数 ({draft.quark.concurrency})</label>
            <input
              type="range"
              min={1}
              max={12}
              step={1}
              value={draft.quark.concurrency}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  quark: { ...prev.quark, concurrency: Number(e.target.value) },
                }))
              }
              className="w-full prism-slider my-2"
            />
          </div>

          <div>
            <label className={SETTINGS_LABEL_CLS}>分片大小</label>
            <Select
              value={String(draft.quark.chunkSizeKb)}
              onChange={(v) =>
                setDraft((prev) => ({
                  ...prev,
                  quark: { ...prev.quark, chunkSizeKb: Number(v) },
                }))
              }
              options={[
                { value: '512', label: '512 KB' },
                { value: '1024', label: '1 MB' },
                { value: '2048', label: '2 MB' },
                { value: '4096', label: '4 MB' },
              ]}
            />
          </div>
        </div>

        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            disabled={testing === 'quark'}
            onClick={async () => {
              setTesting('quark');
              try {
                const msg = await api.quarkValidateCookie(draft.quark.cookie);
                showToast(msg, 'success');
              } catch (e) {
                showToast(getErrorMessage(e, 'Cookie 校验失败'), 'error');
              } finally {
                setTesting(null);
              }
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {testing === 'quark' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>验证 Cookie</span>
          </button>
        </div>
      </div>

      {/* LRU Auto Cleanup & Temp File Manager */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-base font-bold flex items-center gap-2">
              <Database className="w-4 h-4 text-brand-500" />
              <span>临时文件清理</span>
            </h2>
            <span className="text-xs text-gray-400 font-mono">
              {savedFiles.length} 个 · {formatBytes(totalSavedBytes)}
            </span>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={draft.quark.autoCleanup}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  quark: { ...prev.quark, autoCleanup: e.target.checked },
                }))
              }
              className="accent-brand-500 w-4 h-4"
            />
            <span>自动清理</span>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className={SETTINGS_LABEL_CLS}>最多保留临时文件数</label>
            <input
              type="number"
              min={1}
              max={200}
              value={draft.quark.maxTempFiles}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  quark: { ...prev.quark, maxTempFiles: Math.max(1, Number(e.target.value)) },
                }))
              }
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>临时文件总容量上限 (GB)</label>
            <input
              type="number"
              min={5}
              max={5000}
              value={draft.quark.maxTempSizeGb}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  quark: { ...prev.quark, maxTempSizeGb: Math.max(1, Number(e.target.value)) },
                }))
              }
              className={SETTINGS_INPUT_CLS}
            />
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void loadSavedFiles()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
            刷新列表
          </button>
          <button
            type="button"
            disabled={deletingFids || savedFiles.length === 0}
            onClick={async () => {
              setDeletingFids(true);
              try {
                const n = await api.quarkRunLruCleanup();
                await loadSavedFiles();
                showToast(
                  n > 0 ? `LRU 已从夸克删除 ${n} 个旧文件` : '未超过阈值，无需清理',
                  'success'
                );
              } catch (e) {
                showToast(getErrorMessage(e, 'LRU 清理失败'), 'error');
              } finally {
                setDeletingFids(false);
              }
            }}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-300 disabled:opacity-40"
          >
            立即清理
          </button>
          <button
            type="button"
            disabled={deletingFids || (savedFiles.length === 0 && !batchMode)}
            onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors disabled:opacity-40 ${
              batchMode
                ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            {batchMode ? '退出批量' : '批量操作'}
          </button>
          <button
            type="button"
            disabled={deletingFids || savedFiles.length === 0}
            onClick={() => setConfirmClearAll(true)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-red-500/15 hover:bg-red-500/25 text-red-500 disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            清空全部临时文件
          </button>
        </div>

        {batchMode && (
          <BatchActionBar
            compact
            selectedCount={selectedFiles.length}
            totalCount={savedFiles.length}
            allSelected={allFilesSelected}
            onToggleSelectAll={handleToggleSelectAll}
            onInvertSelection={handleInvertSelection}
            onClearSelection={() => setSelectedFids(new Set())}
            onExit={exitBatchMode}
            busy={deletingFids}
            hint={selectedFiles.length > 0 ? `约 ${formatBytes(selectedBytes)}` : undefined}
          >
            <button
              type="button"
              disabled={deletingFids || selectedFiles.length === 0}
              onClick={() => setConfirmDeleteSelected(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-45 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>删除所选</span>
            </button>
          </BatchActionBar>
        )}

        {savedFiles.length > 0 && (
          <div className="max-h-56 overflow-y-auto divide-y divide-gray-200/60 dark:divide-gray-800 rounded-xl border border-gray-200/60 dark:border-gray-800">
            {savedFiles.map((f) => {
              const isSelected = batchMode && selectedFids.has(f.savedFid);
              return (
                <div
                  key={f.savedFid}
                  onClick={batchMode ? () => toggleFid(f.savedFid) : undefined}
                  className={`px-3 py-2 flex items-center justify-between gap-3 text-xs transition-colors ${
                    batchMode ? 'cursor-pointer' : ''
                  } ${isSelected ? 'bg-brand-500/12' : ''}`}
                >
                  {batchMode && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={deletingFids}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleFid(f.savedFid)}
                      aria-label={`选择文件 ${f.fileName}`}
                      className="accent-brand-500 w-4 h-4 flex-shrink-0 cursor-pointer"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate">{f.fileName}</div>
                    <div className="text-[10px] text-gray-400 truncate">
                      {f.folderPath} · {formatBytes(f.fileSize)} · 最近播放{' '}
                      {formatRelativeTime(f.lastPlayedAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={deletingFids}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setDeletingFids(true);
                      try {
                        await api.quarkDeleteSavedFiles([f.savedFid]);
                        await loadSavedFiles();
                        showToast(`已删除 ${f.fileName}`, 'info');
                      } catch (err) {
                        showToast(getErrorMessage(err, '删除失败'), 'error');
                      } finally {
                        setDeletingFids(false);
                      }
                    }}
                    className="p-1.5 rounded text-gray-400 hover:text-red-500"
                    title="从夸克网盘删除"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <MultiNetdiskSection
        draft={draft}
        setDraft={setDraft}
        testing={testing}
        setTesting={setTesting}
      />

      <ConfirmDialog
        open={confirmClearAll}
        title="清空全部夸克临时转存文件"
        description={`将从你的夸克网盘删除已追踪的 ${savedFiles.length} 个临时文件（约 ${formatBytes(totalSavedBytes)}），确认继续？`}
        confirmLabel="确认删除"
        variant="danger"
        loading={deletingFids}
        onConfirm={async () => {
          setDeletingFids(true);
          try {
            const fids = savedFiles.map((f) => f.savedFid);
            const n = await api.quarkDeleteSavedFiles(fids);
            await loadSavedFiles();
            exitBatchMode();
            setConfirmClearAll(false);
            showToast(`已从夸克网盘删除全部 ${n} 个临时文件`, 'success');
          } catch (e) {
            showToast(getErrorMessage(e, '删除失败'), 'error');
          } finally {
            setDeletingFids(false);
          }
        }}
        onCancel={() => setConfirmClearAll(false)}
      />

      <ConfirmDialog
        open={confirmDeleteSelected}
        title="删除所选夸克临时文件"
        description={`将从你的夸克网盘删除选中的 ${selectedFiles.length} 个临时文件（约 ${formatBytes(selectedBytes)}），确认继续？`}
        confirmLabel="确认删除"
        variant="danger"
        loading={deletingFids}
        onConfirm={async () => {
          const ids = selectedFiles.map((f) => f.savedFid);
          if (ids.length === 0) {
            setConfirmDeleteSelected(false);
            return;
          }
          setDeletingFids(true);
          try {
            const n = await api.quarkDeleteSavedFiles(ids);
            await loadSavedFiles();
            setSelectedFids(new Set());
            setConfirmDeleteSelected(false);
            showToast(`已从夸克网盘删除 ${n} 个临时文件`, 'success');
          } catch (e) {
            showToast(getErrorMessage(e, '批量删除失败'), 'error');
          } finally {
            setDeletingFids(false);
          }
        }}
        onCancel={() => setConfirmDeleteSelected(false)}
      />
    </div>
  );
};
