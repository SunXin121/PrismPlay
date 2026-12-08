import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Ban,
  CheckCircle2,
  CheckSquare,
  Clock,
  Edit3,
  EyeOff,
  GripVertical,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type {
  AppSettings,
  SourceValidationProgressEvent,
  SourceValidationResult,
  UnifiedSourceListItem,
  VideoSourceConfig,
} from '@/types';
import { SETTINGS_CARD_CLS, SETTINGS_INPUT_CLS, SETTINGS_LABEL_CLS } from './shared';

interface CmsSourcesTabProps {
  draft: AppSettings;
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
}

interface SourceFormState {
  isEdit: boolean;
  key: string;
  name: string;
  api: string;
  detail: string;
  weight: number;
  proxyMode: boolean;
  disabled: boolean;
  from: 'config' | 'custom' | string;
}

const EMPTY_FORM: SourceFormState = {
  isEdit: false,
  key: '',
  name: '',
  api: '',
  detail: '',
  weight: 50,
  proxyMode: false,
  disabled: false,
  from: 'custom',
};

const STATUS_BADGE: Record<
  string,
  { label: string; cls: string; icon: React.ComponentType<{ className?: string }> }
> = {
  searchable: {
    label: '可搜索',
    cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    icon: CheckCircle2,
  },
  accessible: {
    label: '可访问',
    cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
    icon: Activity,
  },
  timeout: {
    label: '超时',
    cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    icon: Clock,
  },
  failed: {
    label: '失败',
    cls: 'bg-red-500/15 text-red-600 dark:text-red-300 border-red-500/30',
    icon: XCircle,
  },
};

export const CmsSourcesTab: React.FC<CmsSourcesTabProps> = ({ draft, setDraft }) => {
  const { showToast } = useApp();
  const [sources, setSources] = useState<UnifiedSourceListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'cms' | 'tvbox'>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<SourceFormState>(EMPTY_FORM);
  const [savingForm, setSavingForm] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<UnifiedSourceListItem | null>(null);

  // Batch validation state
  const [testKeyword, setTestKeyword] = useState('斗罗');
  const [validating, setValidating] = useState(false);
  const [valProgress, setValProgress] = useState<{ completed: number; total: number } | null>(null);
  const [valResults, setValResults] = useState<Record<string, SourceValidationResult>>({});

  // Drag-and-drop state
  const dragKeyRef = useRef<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  // Multi-select batch state
  const [batchMode, setBatchMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchWeight, setBatchWeight] = useState('50');
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);

  const loadSources = useCallback(async () => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const list = await api.sourcesListAdmin();
      setSources(list);
    } catch (e) {
      showToast(getErrorMessage(e, '加载视频源列表失败'), 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | undefined;
    listen<SourceValidationProgressEvent>('sources:validate_progress', (ev) => {
      const { completed, total, result } = ev.payload;
      setValProgress({ completed, total });
      setValResults((prev) => ({ ...prev, [result.key]: result }));
    }).then((u) => {
      unlisten = u;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const filteredSources = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return sources.filter((item) => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.key.toLowerCase().includes(q) ||
        item.api.toLowerCase().includes(q)
      );
    });
  }, [sources, filter, kindFilter]);

  const visibleKeys = useMemo(() => filteredSources.map((s) => s.key), [filteredSources]);

  useEffect(() => {
    if (selectedKeys.size === 0) return;
    const valid = new Set(visibleKeys);
    setSelectedKeys((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (valid.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [visibleKeys, selectedKeys.size]);

  const selectedItems = useMemo(
    () => filteredSources.filter((s) => selectedKeys.has(s.key)),
    [filteredSources, selectedKeys]
  );
  const selectedCmsItems = useMemo(
    () => selectedItems.filter((s) => s.kind === 'cms'),
    [selectedItems]
  );
  const selectedCmsKeys = useMemo(() => selectedCmsItems.map((s) => s.key), [selectedCmsItems]);
  const selectedTvboxCount = useMemo(
    () => selectedItems.filter((s) => s.kind === 'tvbox').length,
    [selectedItems]
  );
  const allVisibleSelected =
    visibleKeys.length > 0 && visibleKeys.every((k) => selectedKeys.has(k));

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedKeys(new Set());
  }, []);

  const toggleSelectKey = useCallback((key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    setSelectedKeys(allVisibleSelected ? new Set() : new Set(visibleKeys));
  }, [allVisibleSelected, visibleKeys]);

  const handleInvertSelection = useCallback(() => {
    setSelectedKeys((prev) => {
      const next = new Set<string>();
      for (const k of visibleKeys) {
        if (!prev.has(k)) next.add(k);
      }
      return next;
    });
  }, [visibleKeys]);

  const validationStats = useMemo(() => {
    const list = Object.values(valResults);
    const searchable = list.filter((r) => r.status === 'searchable');
    const accessible = list.filter((r) => r.status === 'accessible');
    const timeout = list.filter((r) => r.status === 'timeout');
    const failed = list.filter((r) => r.status === 'failed');
    return {
      total: list.length,
      searchable: searchable.length,
      accessible: accessible.length,
      timeout: timeout.length,
      failed: failed.length,
      invalidKeys: [...timeout, ...failed].map((r) => r.key),
      unsearchableKeys: [...accessible, ...timeout, ...failed].map((r) => r.key),
    };
  }, [valResults]);

  const handleOpenAdd = () => {
    setForm(EMPTY_FORM);
    setFormOpen(true);
  };

  const handleOpenEdit = (item: UnifiedSourceListItem) => {
    if (item.kind !== 'cms') return;
    setForm({
      isEdit: true,
      key: item.key,
      name: item.name,
      api: item.api,
      detail: item.detail || '',
      weight: item.weight ?? 0,
      proxyMode: item.proxyMode,
      disabled: item.disabled,
      from: item.from,
    });
    setFormOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.key.trim() || !form.name.trim() || !form.api.trim()) {
      showToast('请完整填写 Key、名称与 API 地址', 'error');
      return;
    }
    setSavingForm(true);
    try {
      const payload: VideoSourceConfig = {
        key: form.key.trim(),
        name: form.name.trim(),
        api: form.api.trim(),
        detail: form.detail.trim(),
        from: form.isEdit ? form.from : 'custom',
        disabled: form.disabled,
        proxyMode: form.proxyMode,
        weight: Math.max(0, Math.min(100, Math.round(Number(form.weight) || 0))),
        sortOrder: 0,
        updatedAt: 0,
      };
      await api.sourcesSaveCms(payload);
      setFormOpen(false);
      await loadSources();
      showToast(form.isEdit ? `已更新视频源「${payload.name}」` : `已添加视频源「${payload.name}」`, 'success');
    } catch (err) {
      showToast(getErrorMessage(err, '保存视频源失败'), 'error');
    } finally {
      setSavingForm(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await api.sourcesDeleteCms(deleteTarget.key);
      setDeleteTarget(null);
      await loadSources();
      showToast(`已删除「${deleteTarget.name}」`, 'info');
    } catch (err) {
      showToast(getErrorMessage(err, '删除失败'), 'error');
    }
  };

  const handleToggleDisabled = async (item: UnifiedSourceListItem) => {
    try {
      const nextDisabled = !item.disabled;
      await api.sourcesToggleEnabled(item.key, nextDisabled);
      setSources((prev) =>
        prev.map((s) => (s.key === item.key ? { ...s, disabled: nextDisabled } : s))
      );
    } catch (err) {
      showToast(getErrorMessage(err, '切换状态失败'), 'error');
    }
  };

  const handleToggleProxy = async (item: UnifiedSourceListItem) => {
    if (item.kind !== 'cms') return;
    try {
      const next = !item.proxyMode;
      await api.sourcesSetProxyMode(item.key, next);
      setSources((prev) => prev.map((s) => (s.key === item.key ? { ...s, proxyMode: next } : s)));
    } catch (err) {
      showToast(getErrorMessage(err, '切换代理模式失败'), 'error');
    }
  };

  const handleWeightChange = async (item: UnifiedSourceListItem, nextWeight: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextWeight || 0)));
    setSources((prev) => prev.map((s) => (s.key === item.key ? { ...s, weight: clamped } : s)));
    try {
      await api.sourcesUpdateWeight(item.key, clamped);
    } catch (err) {
      showToast(getErrorMessage(err, '更新权重失败'), 'error');
      void loadSources();
    }
  };

  const commitReorder = async (nextList: UnifiedSourceListItem[]) => {
    setSources(nextList);
    const orderedKeys = nextList.map((s) => s.key);
    try {
      await api.sourcesReorder(orderedKeys);
      setDraft((prev) => ({
        ...prev,
        sources: { ...prev.sources, videoSourceOrder: orderedKeys },
      }));
    } catch (err) {
      showToast(getErrorMessage(err, '保存排序失败'), 'error');
      void loadSources();
    }
  };

  const moveItem = (key: string, delta: -1 | 1) => {
    const idx = sources.findIndex((s) => s.key === key);
    if (idx < 0) return;
    const target = idx + delta;
    if (target < 0 || target >= sources.length) return;
    const copy = [...sources];
    const [moved] = copy.splice(idx, 1);
    copy.splice(target, 0, moved);
    void commitReorder(copy);
  };

  const handleDropOn = (targetKey: string) => {
    const fromKey = dragKeyRef.current;
    dragKeyRef.current = null;
    setDragOverKey(null);
    if (!fromKey || fromKey === targetKey) return;
    const fromIdx = sources.findIndex((s) => s.key === fromKey);
    const toIdx = sources.findIndex((s) => s.key === targetKey);
    if (fromIdx < 0 || toIdx < 0) return;
    const copy = [...sources];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    void commitReorder(copy);
  };

  const handleValidateAll = async (target?: string | string[]) => {
    const isSingle = typeof target === 'string';
    const isSubset = Array.isArray(target);
    const totalCmsCount = sources.filter((s) => s.kind === 'cms').length;
    const keysToValidate = isSingle ? [target] : isSubset ? target : undefined;
    const targetCount = keysToValidate ? keysToValidate.length : totalCmsCount;
    if (targetCount === 0) {
      showToast('暂无可测活的 CMS 采集源', 'info');
      return;
    }
    setValidating(true);
    if (!isSingle) {
      if (!isSubset) {
        setValResults({});
      }
      setValProgress({ completed: 0, total: targetCount });
    }
    try {
      const results = await api.sourcesValidateBatch({
        keyword: testKeyword.trim() || '斗罗',
        keys: keysToValidate,
        timeoutMs: 10000,
      });
      setValResults((prev) => {
        const next = { ...prev };
        for (const r of results) next[r.key] = r;
        return next;
      });
      if (!isSingle) {
        const ok = results.filter((r) => r.status === 'searchable').length;
        const acc = results.filter((r) => r.status === 'accessible').length;
        const prefix = isSubset ? `已测活 ${results.length} 个所选 CMS` : '测活完成';
        showToast(`${prefix}：可搜索 ${ok} · 仅可访问 ${acc} · 异常 ${results.length - ok - acc}`, 'info');
      }
    } catch (err) {
      showToast(getErrorMessage(err, '批量测活失败'), 'error');
    } finally {
      setValidating(false);
      setValProgress(null);
    }
  };

  const handleBatchDisable = async (keys: string[], label: string) => {
    if (keys.length === 0) {
      showToast(`没有需要禁用的${label}`, 'info');
      return;
    }
    try {
      const affected = await api.sourcesSetDisabledBatch(keys, true);
      await loadSources();
      showToast(`已一键禁用 ${affected} 个${label}`, 'success');
    } catch (err) {
      showToast(getErrorMessage(err, '批量禁用失败'), 'error');
    }
  };

  const handleBatchSetDisabled = async (disabled: boolean) => {
    const keys = selectedItems.map((s) => s.key);
    if (keys.length === 0) return;
    setBatchBusy(true);
    try {
      const affected = await api.sourcesSetDisabledBatch(keys, disabled);
      await loadSources();
      setSelectedKeys(new Set());
      showToast(`已${disabled ? '禁用' : '启用'} ${affected} 个视频源`, 'success');
    } catch (err) {
      showToast(getErrorMessage(err, `批量${disabled ? '禁用' : '启用'}失败`), 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchSetProxy = async (proxyMode: boolean) => {
    if (selectedCmsKeys.length === 0) return;
    setBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const key of selectedCmsKeys) {
        try {
          await api.sourcesSetProxyMode(key, proxyMode);
          succeeded.push(key);
        } catch {
          failed += 1;
        }
      }
      await loadSources();
      if (succeeded.length > 0) {
        const okSet = new Set(succeeded);
        setSelectedKeys((prev) => new Set([...prev].filter((k) => !okSet.has(k))));
      }
      const skipNote = selectedTvboxCount > 0 ? `（跳过 ${selectedTvboxCount} 个 TVBox）` : '';
      showToast(
        `批量${proxyMode ? '开启' : '关闭'}代理：成功 ${succeeded.length} 个${failed > 0 ? `，失败 ${failed} 个` : ''}${skipNote}`,
        failed > 0 ? (succeeded.length > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchApplyWeight = async () => {
    const keys = selectedItems.map((s) => s.key);
    if (keys.length === 0) return;
    const clamped = Math.max(0, Math.min(100, Math.round(Number(batchWeight) || 0)));
    setBatchWeight(String(clamped));
    setBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const key of keys) {
        try {
          await api.sourcesUpdateWeight(key, clamped);
          succeeded.push(key);
        } catch {
          failed += 1;
        }
      }
      await loadSources();
      if (succeeded.length > 0) {
        const okSet = new Set(succeeded);
        setSelectedKeys((prev) => new Set([...prev].filter((k) => !okSet.has(k))));
      }
      showToast(
        `批量设置权重为 ${clamped}：成功 ${succeeded.length} 个${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (succeeded.length > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const handleConfirmBatchDelete = async () => {
    if (selectedCmsKeys.length === 0) {
      setConfirmBatchDelete(false);
      return;
    }
    const skippedTvbox = selectedTvboxCount;
    setBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const key of selectedCmsKeys) {
        try {
          await api.sourcesDeleteCms(key);
          succeeded.push(key);
        } catch {
          failed += 1;
        }
      }
      setConfirmBatchDelete(false);
      await loadSources();
      if (succeeded.length > 0) {
        const okSet = new Set(succeeded);
        setSelectedKeys((prev) => new Set([...prev].filter((k) => !okSet.has(k))));
      }
      const skipNote = skippedTvbox > 0 ? `，已跳过 ${skippedTvbox} 个 TVBox` : '';
      showToast(
        `批量删除完成：成功 ${succeeded.length} 个${failed > 0 ? `，失败 ${failed} 个` : ''}${skipNote}`,
        failed > 0 ? (succeeded.length > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const enabledCount = sources.filter((s) => !s.disabled).length;
  const cmsCount = sources.filter((s) => s.kind === 'cms').length;
  const tvboxCount = sources.filter((s) => s.kind === 'tvbox').length;
  const canDrag = !batchMode && !filter.trim() && kindFilter === 'all';

  return (
    <div className="space-y-4">
      {/* Global Filter / Yellow Filter Card */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h3 className="text-sm sm:text-base font-bold">视频源管理</h3>
            <span className="text-xs text-gray-400 font-mono">
              共 {sources.length} · 启用 {enabledCount}
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={sources.length === 0 && !batchMode}
              onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors disabled:opacity-45 ${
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
              onClick={() => void loadSources()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
            <button
              type="button"
              onClick={handleOpenAdd}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white shadow-sm"
            >
              <Plus className="w-3.5 h-3.5" />
              添加视频源
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-gray-200/60 dark:border-gray-800">
          <label className="flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50 cursor-pointer">
            <span className="text-xs font-semibold">禁用黄色过滤</span>
            <input
              type="checkbox"
              checked={draft.sources.disableYellowFilter}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  sources: { ...prev.sources, disableYellowFilter: e.target.checked },
                }))
              }
              className="accent-brand-500 w-4 h-4 flex-shrink-0"
            />
          </label>

          <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50 flex items-center gap-2">
            <input
              type="text"
              value={testKeyword}
              onChange={(e) => setTestKeyword(e.target.value)}
              placeholder="测活关键词（如 斗罗）"
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
            <button
              type="button"
              disabled={validating || cmsCount === 0}
              onClick={() => void handleValidateAll()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white whitespace-nowrap"
            >
              {validating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Activity className="w-3.5 h-3.5" />
              )}
              <span>
                {valProgress ? `测活中 ${valProgress.completed}/${valProgress.total}` : '批量测活'}
              </span>
            </button>
          </div>
        </div>

        {/* Validation progress & one-click cleanup bar */}
        {(valProgress || validationStats.total > 0) && (
          <div className="p-3 rounded-xl bg-gray-100/80 dark:bg-gray-800/80 border border-gray-200/70 dark:border-gray-700/70 space-y-2">
            {valProgress && valProgress.total > 0 && (
              <div className="w-full h-1.5 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden">
                <div
                  className="h-full bg-sky-500 transition-all duration-200"
                  style={{ width: `${Math.round((valProgress.completed / valProgress.total) * 100)}%` }}
                />
              </div>
            )}
            <div className="flex items-center justify-between flex-wrap gap-2 text-[11px]">
              <div className="flex items-center gap-3 flex-wrap font-medium">
                <span className="text-emerald-600 dark:text-emerald-400">
                  可搜索: {validationStats.searchable}
                </span>
                <span className="text-sky-600 dark:text-sky-400">
                  可访问(无命中): {validationStats.accessible}
                </span>
                <span className="text-amber-600 dark:text-amber-400">
                  超时: {validationStats.timeout}
                </span>
                <span className="text-red-500">失败: {validationStats.failed}</span>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  disabled={validating || validationStats.invalidKeys.length === 0}
                  onClick={() => void handleBatchDisable(validationStats.invalidKeys, '无效/超时源')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-300 disabled:opacity-40"
                >
                  <Ban className="w-3 h-3" />
                  一键禁用无效源 ({validationStats.invalidKeys.length})
                </button>
                <button
                  type="button"
                  disabled={validating || validationStats.unsearchableKeys.length === 0}
                  onClick={() =>
                    void handleBatchDisable(validationStats.unsearchableKeys, '无法搜索源')
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 disabled:opacity-40"
                >
                  <EyeOff className="w-3 h-3" />
                  一键禁用无法搜索源 ({validationStats.unsearchableKeys.length})
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit Inline Modal Card */}
      {formOpen && (
        <form onSubmit={handleSaveForm} className={`${SETTINGS_CARD_CLS} ring-1 ring-brand-500/40`}>
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">
              {form.isEdit ? `编辑 CMS 源：${form.key}` : '新增苹果 CMS 采集源'}
            </h3>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={SETTINGS_LABEL_CLS}>源 Key（唯一标识）*</label>
              <input
                type="text"
                value={form.key}
                disabled={form.isEdit}
                onChange={(e) => setForm((p) => ({ ...p, key: e.target.value }))}
                placeholder="例如 bfzy / ffzy（字母数字下划线）"
                className={`${SETTINGS_INPUT_CLS} disabled:opacity-60 font-mono text-xs`}
                required
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>显示名称 *</label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="例如 暴风资源"
                className={SETTINGS_INPUT_CLS}
                required
              />
            </div>
            <div className="sm:col-span-2">
              <label className={SETTINGS_LABEL_CLS}>API 接口地址（JSON 或 XML 均可）*</label>
              <input
                type="url"
                value={form.api}
                onChange={(e) => setForm((p) => ({ ...p, api: e.target.value }))}
                placeholder="https://example.com/api.php/provide/vod"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
                required
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>详情页域名（可选，HTML 兜底抓取）</label>
              <input
                type="text"
                value={form.detail}
                onChange={(e) => setForm((p) => ({ ...p, detail: e.target.value }))}
                placeholder="https://example.com（留空则走标准 API）"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>权重（0 ~ 100，越高越靠前）</label>
              <input
                type="number"
                min={0}
                max={100}
                value={form.weight}
                onChange={(e) => setForm((p) => ({ ...p, weight: Number(e.target.value) }))}
                className={SETTINGS_INPUT_CLS}
              />
            </div>
          </div>
          <div className="flex items-center gap-5 flex-wrap text-xs">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.proxyMode}
                onChange={(e) => setForm((p) => ({ ...p, proxyMode: e.target.checked }))}
                className="accent-brand-500 w-4 h-4"
              />
              <span>本地代理播放</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={!form.disabled}
                onChange={(e) => setForm((p) => ({ ...p, disabled: !e.target.checked }))}
                className="accent-brand-500 w-4 h-4"
              />
              <span>立即启用</span>
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-3.5 py-1.5 rounded-xl text-xs font-medium bg-gray-100 dark:bg-gray-800"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={savingForm}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
            >
              {savingForm && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              保存视频源
            </button>
          </div>
        </form>
      )}

      {/* Source List Card */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="过滤名称 / Key / API..."
              className="w-full pl-8 pr-3 py-1.5 rounded-xl text-xs bg-gray-50 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <div className="flex items-center gap-1 text-xs">
            {(
              [
                { id: 'all', label: `全部 (${sources.length})` },
                { id: 'cms', label: `CMS (${cmsCount})` },
                { id: 'tvbox', label: `TVBox (${tvboxCount})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setKindFilter(opt.id)}
                className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                  kindFilter === opt.id
                    ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300'
                    : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {batchMode && (
          <BatchActionBar
            selectedCount={selectedItems.length}
            totalCount={filteredSources.length}
            allSelected={allVisibleSelected}
            onToggleSelectAll={handleToggleSelectAll}
            onInvertSelection={handleInvertSelection}
            onClearSelection={() => setSelectedKeys(new Set())}
            onExit={exitBatchMode}
            busy={batchBusy || validating}
            hint={
              selectedItems.length > 0 && selectedTvboxCount > 0
                ? `其中 ${selectedCmsItems.length} 个 CMS`
                : undefined
            }
          >
            <button
              type="button"
              disabled={batchBusy || validating || selectedItems.length === 0}
              onClick={() => void handleBatchSetDisabled(false)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-45 transition-colors"
            >
              启用
            </button>
            <button
              type="button"
              disabled={batchBusy || validating || selectedItems.length === 0}
              onClick={() => void handleBatchSetDisabled(true)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
            >
              禁用
            </button>
            <button
              type="button"
              disabled={batchBusy || validating || selectedCmsKeys.length === 0}
              onClick={() => void handleBatchSetProxy(true)}
              title="仅对所选 CMS 源生效"
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
            >
              开代理
            </button>
            <button
              type="button"
              disabled={batchBusy || validating || selectedCmsKeys.length === 0}
              onClick={() => void handleBatchSetProxy(false)}
              title="仅对所选 CMS 源生效"
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
            >
              关代理
            </button>
            <button
              type="button"
              disabled={batchBusy || validating || selectedCmsKeys.length === 0}
              onClick={() => void handleValidateAll(selectedCmsKeys)}
              title="仅对所选 CMS 源测活"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-45 transition-colors"
            >
              {validating ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Activity className="w-3 h-3" />
              )}
              <span>测活所选</span>
            </button>
            <div className="inline-flex items-center gap-1 pl-1">
              <input
                type="number"
                min={0}
                max={100}
                disabled={batchBusy || validating}
                value={batchWeight}
                onChange={(e) => setBatchWeight(e.target.value)}
                aria-label="批量权重"
                className="w-14 px-1.5 py-1 rounded-lg text-xs text-center font-mono bg-white/90 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:opacity-45"
              />
              <button
                type="button"
                disabled={batchBusy || validating || selectedItems.length === 0}
                onClick={() => void handleBatchApplyWeight()}
                className="px-2 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
              >
                设权重
              </button>
            </div>
            <button
              type="button"
              disabled={batchBusy || validating || selectedCmsKeys.length === 0}
              onClick={() => setConfirmBatchDelete(true)}
              title="仅删除所选 CMS 源（TVBox 站点将自动跳过）"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-45 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>删除所选</span>
            </button>
          </BatchActionBar>
        )}

        {!canDrag && sources.length > 1 && (
          <p className="text-[11px] text-gray-400">
            {batchMode
              ? '批量操作模式下已暂停拖拽排序，点击「完成」即可恢复'
              : '切换到「全部」并清空搜索词可拖拽排序'}
          </p>
        )}

        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-gray-400">
            <Loader2 className="w-4 h-4 animate-spin" />
            加载视频源中...
          </div>
        ) : filteredSources.length === 0 ? (
          <div className="py-12 text-center text-xs text-gray-400 space-y-2 border border-dashed border-gray-200 dark:border-gray-800 rounded-xl">
            <p>{sources.length === 0 ? '尚未配置任何视频源' : '没有匹配的视频源'}</p>
            {sources.length === 0 && (
              <p className="text-[11px]">
                点击上方「添加 CMS 源」，或前往「配置与订阅」导入 MoonTV config.json / 订阅链接
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            {filteredSources.map((item, idx) => {
              const val = valResults[item.key];
              const badgeMeta = val ? STATUS_BADGE[val.status] : null;
              const BadgeIcon = badgeMeta?.icon;
              const isSelected = batchMode && selectedKeys.has(item.key);
              return (
                <div
                  key={item.key}
                  draggable={canDrag}
                  onClick={batchMode ? () => toggleSelectKey(item.key) : undefined}
                  onDragStart={() => {
                    if (!canDrag) return;
                    dragKeyRef.current = item.key;
                  }}
                  onDragOver={(e) => {
                    if (!canDrag) return;
                    e.preventDefault();
                    setDragOverKey(item.key);
                  }}
                  onDragLeave={() => {
                    if (dragOverKey === item.key) setDragOverKey(null);
                  }}
                  onDrop={(e) => {
                    if (!canDrag) return;
                    e.preventDefault();
                    handleDropOn(item.key);
                  }}
                  className={`flex items-center gap-2.5 p-3 rounded-xl border transition-all ${
                    batchMode ? 'cursor-pointer' : ''
                  } ${
                    dragOverKey === item.key || isSelected
                      ? 'border-brand-500 bg-brand-500/8'
                      : item.disabled
                        ? 'bg-gray-50/60 dark:bg-gray-900/40 border-gray-200/60 dark:border-gray-800/60 opacity-65'
                        : 'bg-white/75 dark:bg-gray-800/50 border-gray-200/80 dark:border-gray-700/70'
                  }`}
                >
                  {batchMode && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={batchBusy}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleSelectKey(item.key)}
                      aria-label={`选择 ${item.name}`}
                      className="accent-brand-500 w-4 h-4 flex-shrink-0 cursor-pointer"
                    />
                  )}

                  {canDrag && (
                    <div className="flex items-center gap-0.5 text-gray-400 flex-shrink-0">
                      <GripVertical className="w-4 h-4 cursor-grab" />
                      <div className="flex flex-col">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveItem(item.key, -1)}
                          className="hover:text-brand-500 disabled:opacity-25"
                          title="上移"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === filteredSources.length - 1}
                          onClick={() => moveItem(item.key, 1)}
                          className="hover:text-brand-500 disabled:opacity-25"
                          title="下移"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs sm:text-sm font-bold truncate">{item.name}</span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-gray-100 dark:bg-gray-800 text-gray-500">
                        {item.key}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          item.kind === 'tvbox'
                            ? 'bg-blue-500/15 text-blue-600 dark:text-blue-300'
                            : item.from === 'config'
                              ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                              : 'bg-purple-500/12 text-purple-600 dark:text-purple-300'
                        }`}
                      >
                        {item.kind === 'tvbox' ? 'TVBox' : item.from === 'config' ? '订阅' : '自定义'}
                      </span>
                      {badgeMeta && BadgeIcon && (
                        <span
                          title={val.message}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium border ${badgeMeta.cls}`}
                        >
                          <BadgeIcon className="w-2.5 h-2.5" />
                          {badgeMeta.label}
                          {val.latencyMs > 0 ? ` ${val.latencyMs}ms` : ''}
                        </span>
                      )}
                    </div>
                    {item.api && (
                      <div className="text-[11px] font-mono text-gray-400 truncate">{item.api}</div>
                    )}
                    {val && (
                      <div className="text-[10px] text-gray-500 dark:text-gray-400 truncate">
                        {val.message}
                      </div>
                    )}
                  </div>

                  {/* Weight 0~100 */}
                  <div
                    className="hidden sm:flex items-center gap-1 text-[11px] text-gray-500 flex-shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span>权重</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={item.weight}
                      onChange={(e) => void handleWeightChange(item, Number(e.target.value))}
                      className="w-14 px-1.5 py-1 rounded-lg text-xs text-center font-mono bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700"
                    />
                  </div>

                  {/* Actions */}
                  <div
                    className="flex items-center gap-1 flex-shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {item.kind === 'cms' && (
                      <button
                        type="button"
                        onClick={() => void handleToggleProxy(item)}
                        title="切换本地代理模式 (proxyMode)"
                        className={`px-2 py-1 rounded-lg text-[10px] font-semibold border transition-colors ${
                          item.proxyMode
                            ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                            : 'bg-gray-100 dark:bg-gray-800 text-gray-500 border-transparent hover:border-gray-300 dark:hover:border-gray-600'
                        }`}
                      >
                        代理
                      </button>
                    )}

                    {item.kind === 'cms' && (
                      <>
                        <button
                          type="button"
                          disabled={validating}
                          onClick={() => void handleValidateAll(item.key)}
                          title="单独测活"
                          className="p-1.5 rounded-lg text-gray-400 hover:text-sky-500 hover:bg-sky-500/10 disabled:opacity-40"
                        >
                          <Activity className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenEdit(item)}
                          title="编辑"
                          className="p-1.5 rounded-lg text-gray-400 hover:text-brand-500 hover:bg-brand-500/10"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(item)}
                          title="删除"
                          className="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-500/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      role="switch"
                      aria-checked={!item.disabled}
                      onClick={() => void handleToggleDisabled(item)}
                      title={item.disabled ? '点击启用' : '点击禁用'}
                      className={`ml-1 relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                        !item.disabled ? 'bg-brand-500' : 'bg-gray-300 dark:bg-gray-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                          !item.disabled ? 'translate-x-4.5' : 'translate-x-1'
                        }`}
                        style={{ transform: !item.disabled ? 'translateX(18px)' : 'translateX(3px)' }}
                      />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除视频源"
        description={`确定要永久删除「${deleteTarget?.name || ''} (${deleteTarget?.key || ''})」吗？`}
        confirmLabel="确认删除"
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmDialog
        open={confirmBatchDelete}
        title="批量删除视频源"
        description={
          <>
            确定要永久删除选中的 <strong>{selectedCmsKeys.length}</strong> 个 CMS 视频源吗？此操作无法撤销。
            {selectedTvboxCount > 0 && (
              <span className="block mt-1 text-amber-600 dark:text-amber-400">
                提示：当前同时选中了 {selectedTvboxCount} 个 TVBox 站点，TVBox 站点将自动跳过不会被删除。
              </span>
            )}
          </>
        }
        confirmLabel="确认删除"
        variant="danger"
        loading={batchBusy}
        onConfirm={() => void handleConfirmBatchDelete()}
        onCancel={() => setConfirmBatchDelete(false)}
      />
    </div>
  );
};
