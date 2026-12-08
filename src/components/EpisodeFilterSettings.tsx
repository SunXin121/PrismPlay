import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CheckSquare,
  Filter,
  Plus,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { getErrorMessage } from '@/lib/api';
import { useApp } from '@/store/appStore';
import { Select } from './Select';
import type { EpisodeFilterConfig, EpisodeFilterRule } from '@/types';

interface EpisodeFilterSettingsProps {
  open: boolean;
  onClose: () => void;
  config: EpisodeFilterConfig;
  onSave: (next: EpisodeFilterConfig) => Promise<void> | void;
  totalCount: number;
  hiddenCount: number;
}

const QUICK_PRESETS = ['预告', '花絮', 'PV', 'CM', '彩蛋', '抢先', '特辑', '解说', '采访'];

/**
 * Modal for configuring normal/regex episode filter rules and reverse (only-show) mode (T3.8).
 */
export const EpisodeFilterSettings: React.FC<EpisodeFilterSettingsProps> = ({
  open,
  onClose,
  config,
  onSave,
  totalCount,
  hiddenCount,
}) => {
  const { showToast } = useApp();
  const [keyword, setKeyword] = useState('');
  const [ruleType, setRuleType] = useState<'normal' | 'regex'>('normal');
  const [error, setError] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [confirmDeleteSelectedOpen, setConfirmDeleteSelectedOpen] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  useEffect(() => {
    if (!open) {
      setBatchMode(false);
      setSelectedIds(new Set());
      setConfirmDeleteSelectedOpen(false);
      setConfirmClearOpen(false);
    }
  }, [open]);

  useEffect(() => {
    const existing = new Set(config.rules.map((r) => r.id));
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
  }, [config.rules]);

  const missingPresets = useMemo(
    () =>
      QUICK_PRESETS.filter(
        (p) => !config.rules.some((r) => r.keyword === p && r.type === 'normal')
      ),
    [config.rules]
  );

  const selectedRules = useMemo(
    () => config.rules.filter((r) => selectedIds.has(r.id)),
    [config.rules, selectedIds]
  );

  const selectedDisabledRules = useMemo(
    () => selectedRules.filter((r) => !r.enabled),
    [selectedRules]
  );

  const selectedEnabledRules = useMemo(
    () => selectedRules.filter((r) => r.enabled),
    [selectedRules]
  );

  const allSelected =
    config.rules.length > 0 && selectedRules.length === config.rules.length;

  if (!open) return null;

  const commitSave = async (
    next: EpisodeFilterConfig,
    toastMsg?: string,
    tone: 'success' | 'info' = 'info'
  ): Promise<boolean> => {
    setSaving(true);
    try {
      await onSave(next);
      if (toastMsg) showToast(toastMsg, tone);
      return true;
    } catch (e) {
      showToast(getErrorMessage(e, '保存过滤规则失败'), 'error');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(config.rules.map((r) => r.id)));
    }
  };

  const handleInvertSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set<string>();
      for (const r of config.rules) {
        if (!prev.has(r.id)) next.add(r.id);
      }
      return next;
    });
  };

  const handleExitBatch = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
    setConfirmDeleteSelectedOpen(false);
  };

  const addMissingPresets = async () => {
    if (missingPresets.length === 0 || saving) return;
    const now = Date.now();
    const newRules: EpisodeFilterRule[] = missingPresets.map((p, idx) => ({
      id: `${now}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      keyword: p,
      type: 'normal',
      enabled: true,
    }));
    await commitSave(
      {
        ...config,
        rules: [...config.rules, ...newRules],
        updatedAt: Math.floor(now / 1000),
      },
      `已批量添加 ${newRules.length} 条预设过滤规则`,
      'success'
    );
  };

  const handleBatchSetEnabled = async (enabled: boolean) => {
    const targets = enabled ? selectedDisabledRules : selectedEnabledRules;
    if (targets.length === 0 || saving) return;
    const targetIds = new Set(targets.map((r) => r.id));
    const ok = await commitSave(
      {
        ...config,
        rules: config.rules.map((r) => (targetIds.has(r.id) ? { ...r, enabled } : r)),
        updatedAt: Math.floor(Date.now() / 1000),
      },
      `已${enabled ? '启用' : '禁用'} ${targets.length} 条过滤规则`,
      'success'
    );
    if (ok) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of targetIds) next.delete(id);
        return next;
      });
    }
  };

  const handleBatchDelete = async () => {
    const targets = selectedRules;
    if (targets.length === 0 || saving) return;
    const targetIds = new Set(targets.map((r) => r.id));
    const remaining = config.rules.filter((r) => !targetIds.has(r.id));
    const ok = await commitSave(
      {
        ...config,
        rules: remaining,
        updatedAt: Math.floor(Date.now() / 1000),
      },
      `已删除 ${targets.length} 条过滤规则`,
      'info'
    );
    if (ok) {
      setSelectedIds(new Set());
      setConfirmDeleteSelectedOpen(false);
      if (remaining.length === 0) setBatchMode(false);
    }
  };

  const addRule = (kw = keyword, type: 'normal' | 'regex' = ruleType) => {
    const clean = kw.trim();
    if (!clean) return;
    if (type === 'regex') {
      try {
        new RegExp(clean);
      } catch (e) {
        setError(`正则表达式无效: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    }
    setError('');
    if (config.rules.some((r) => r.keyword === clean && r.type === type)) {
      setKeyword('');
      return;
    }
    const nextRule: EpisodeFilterRule = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      keyword: clean,
      type,
      enabled: true,
    };
    void onSave({
      ...config,
      rules: [...config.rules, nextRule],
      updatedAt: Math.floor(Date.now() / 1000),
    });
    setKeyword('');
  };

  const toggleRule = (id: string) => {
    void onSave({
      ...config,
      rules: config.rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r)),
      updatedAt: Math.floor(Date.now() / 1000),
    });
  };

  const removeRule = (id: string) => {
    void onSave({
      ...config,
      rules: config.rules.filter((r) => r.id !== id),
      updatedAt: Math.floor(Date.now() / 1000),
    });
  };

  const toggleReverse = () => {
    void onSave({
      ...config,
      reverseMode: !config.reverseMode,
      updatedAt: Math.floor(Date.now() / 1000),
    });
  };

  const clearAll = async () => {
    if (saving) return;
    const ok = await commitSave(
      {
        ...config,
        rules: [],
        reverseMode: false,
        updatedAt: Math.floor(Date.now() / 1000),
      },
      '已清空全部过滤规则',
      'info'
    );
    if (ok) {
      setSelectedIds(new Set());
      setBatchMode(false);
      setConfirmClearOpen(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
        onClick={() => {
          if (confirmDeleteSelectedOpen || confirmClearOpen || saving) return;
          onClose();
        }}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-lg rounded-2xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 shadow-2xl overflow-hidden text-gray-900 dark:text-gray-100"
        >
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200/80 dark:border-gray-800">
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-brand-500" />
            <h3 className="text-sm font-bold">选集过滤规则</h3>
            <span className="text-[11px] text-gray-500">
              共 {totalCount} 集 · 已隐藏 {hiddenCount} 集
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg flex items-center justify-center hover:bg-gray-100 dark:hover:bg-gray-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <label className="flex items-center justify-between p-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/70 border border-gray-200/70 dark:border-gray-700/60 cursor-pointer">
            <div>
              <div className="text-xs font-semibold">反向模式（仅看匹配集数）</div>
              <div className="text-[11px] text-gray-500 dark:text-gray-400">
                关闭时隐藏命中项；开启时仅保留命中项
              </div>
            </div>
            <input
              type="checkbox"
              checked={config.reverseMode}
              onChange={toggleReverse}
              className="accent-brand-500 w-4 h-4"
            />
          </label>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              addRule();
            }}
            className="flex items-center gap-2"
          >
            <Select
              size="sm"
              fullWidth={false}
              value={ruleType}
              onChange={(v) => setRuleType(v)}
              className="rounded-lg py-2"
              options={[
                { value: 'normal' as const, label: '关键词' },
                { value: 'regex' as const, label: '正则' },
              ]}
            />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder={ruleType === 'regex' ? '例如: ^(SP|OVA)|预告' : '输入关键词，如 预告'}
              className="flex-1 px-3 py-2 rounded-lg text-xs bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500/40"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              添加
            </button>
          </form>

          {error && <p className="text-[11px] text-rose-500">{error}</p>}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-gray-500">常用一键屏蔽：</span>
              {missingPresets.length > 0 && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void addMissingPresets()}
                  className="text-[11px] font-medium text-brand-600 dark:text-brand-400 hover:underline disabled:opacity-45"
                >
                  + 批量添加预设 ({missingPresets.length})
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PRESETS.map((p) => {
                const exists = config.rules.some((r) => r.keyword === p && r.type === 'normal');
                return (
                  <button
                    key={p}
                    type="button"
                    disabled={exists}
                    onClick={() => addRule(p, 'normal')}
                    className={`px-2 py-0.5 rounded-md text-[11px] border transition-colors ${
                      exists
                        ? 'opacity-40 cursor-default border-gray-200 dark:border-gray-700'
                        : 'border-gray-200 dark:border-gray-700 hover:border-brand-500 hover:text-brand-600 dark:hover:text-brand-400'
                    }`}
                  >
                    + {p}
                  </button>
                );
              })}
            </div>
          </div>

          {config.rules.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-gray-500">
                  已添加规则 ({config.rules.length})
                </span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    if (batchMode) {
                      handleExitBatch();
                    } else {
                      setBatchMode(true);
                      setSelectedIds(new Set());
                    }
                  }}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-medium border transition-colors disabled:opacity-45 ${
                    batchMode
                      ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400 border-brand-500/40'
                      : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent text-gray-600 dark:text-gray-300'
                  }`}
                >
                  <CheckSquare className="w-3 h-3" />
                  <span>{batchMode ? '退出批量' : '批量操作'}</span>
                </button>
              </div>

              {batchMode && (
                <BatchActionBar
                  compact
                  selectedCount={selectedRules.length}
                  totalCount={config.rules.length}
                  allSelected={allSelected}
                  onToggleSelectAll={handleToggleSelectAll}
                  onInvertSelection={handleInvertSelection}
                  onClearSelection={() => setSelectedIds(new Set())}
                  onExit={handleExitBatch}
                  busy={saving}
                >
                  <button
                    type="button"
                    disabled={saving || selectedDisabledRules.length === 0}
                    onClick={() => void handleBatchSetEnabled(true)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-brand-600 hover:bg-brand-500 text-white transition-colors disabled:opacity-45"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    <span>启用所选</span>
                  </button>
                  <button
                    type="button"
                    disabled={saving || selectedEnabledRules.length === 0}
                    onClick={() => void handleBatchSetEnabled(false)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border bg-white/80 dark:bg-gray-900/75 border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 hover:text-brand-600 dark:hover:text-brand-400 transition-colors disabled:opacity-45"
                  >
                    <XCircle className="w-3 h-3" />
                    <span>禁用所选</span>
                  </button>
                  <button
                    type="button"
                    disabled={saving || selectedRules.length === 0}
                    onClick={() => setConfirmDeleteSelectedOpen(true)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-45"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>删除所选 ({selectedRules.length})</span>
                  </button>
                </BatchActionBar>
              )}
            </div>
          )}

          <div className="max-h-52 overflow-y-auto space-y-1.5">
            {config.rules.length === 0 ? (
              <div className="py-6 text-center text-xs text-gray-400">暂无过滤规则</div>
            ) : (
              config.rules.map((r) => {
                const isSelected = selectedIds.has(r.id);
                if (batchMode) {
                  return (
                    <div
                      key={r.id}
                      onClick={() => toggleSelectId(r.id)}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border cursor-pointer transition-all ${
                        isSelected
                          ? 'bg-brand-500/10 dark:bg-brand-500/15 border-brand-500 ring-1 ring-brand-500/30'
                          : 'bg-gray-50 dark:bg-gray-800/60 border-gray-200/60 dark:border-gray-700/60 hover:border-brand-500/45'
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
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-gray-200/80 dark:bg-gray-700 text-gray-600 dark:text-gray-300 flex-shrink-0">
                          {r.type === 'regex' ? 'REG' : 'TXT'}
                        </span>
                        <span
                          className={`text-xs truncate font-mono ${
                            r.enabled ? '' : 'line-through opacity-50'
                          }`}
                        >
                          {r.keyword}
                        </span>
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
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/60"
                  >
                    <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={r.enabled}
                        onChange={() => toggleRule(r.id)}
                        className="accent-brand-500"
                      />
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-gray-200/80 dark:bg-gray-700 text-gray-600 dark:text-gray-300">
                        {r.type === 'regex' ? 'REG' : 'TXT'}
                      </span>
                      <span
                        className={`text-xs truncate font-mono ${
                          r.enabled ? '' : 'line-through opacity-50'
                        }`}
                      >
                        {r.keyword}
                      </span>
                    </label>
                    <button
                      type="button"
                      onClick={() => removeRule(r.id)}
                      className="p-1 rounded text-gray-400 hover:text-rose-500 hover:bg-rose-500/10"
                      title="删除规则"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="flex items-center justify-between px-4 py-2.5 border-t border-gray-200/80 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-950/40">
          {config.rules.length > 0 ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => setConfirmClearOpen(true)}
              className="text-xs text-red-500 hover:underline disabled:opacity-45"
            >
              清空规则
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
          >
            完成
          </button>
        </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDeleteSelectedOpen}
        variant="danger"
        loading={saving}
        title="批量删除选集过滤规则"
        description={`确定删除已选中的 ${selectedRules.length} 条选集过滤规则吗？`}
        confirmLabel={`删除 (${selectedRules.length})`}
        onCancel={() => setConfirmDeleteSelectedOpen(false)}
        onConfirm={handleBatchDelete}
      />

      <ConfirmDialog
        open={confirmClearOpen}
        variant="danger"
        loading={saving}
        title="清空全部选集过滤规则"
        description={`确定清空全部 ${config.rules.length} 条选集过滤规则并关闭反向模式吗？`}
        confirmLabel="确认清空"
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={clearAll}
      />
    </>
  );
};
