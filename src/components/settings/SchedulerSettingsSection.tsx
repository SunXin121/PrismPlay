import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  CheckCircle2,
  CheckSquare,
  Clock,
  Loader2,
  Play,
  RefreshCw,
  Trash2,
  XCircle,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { ScheduledTaskInfo, ScheduledTaskLogEntry } from '@/types';
import { SETTINGS_CARD_CLS } from './shared';

const INTERVAL_OPTIONS: Array<{ label: string; value: number }> = [
  { label: '每 15 分钟', value: 900 },
  { label: '每 30 分钟', value: 1800 },
  { label: '每 1 小时', value: 3600 },
  { label: '每 6 小时', value: 6 * 3600 },
  { label: '每 12 小时', value: 12 * 3600 },
  { label: '每 24 小时', value: 24 * 3600 },
];

export const SchedulerSettingsSection: React.FC = () => {
  const { showToast } = useApp();
  const [tasks, setTasks] = useState<ScheduledTaskInfo[]>([]);
  const [logs, setLogs] = useState<ScheduledTaskLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [triggeringId, setTriggeringId] = useState<string | null>(null);

  // Multi-select batch state for tasks & clear-logs confirm
  const [batchMode, setBatchMode] = useState(false);
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchRunProgress, setBatchRunProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [confirmClearLogs, setConfirmClearLogs] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);

  const loadAll = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    try {
      const [t, l] = await Promise.all([
        api.schedulerListTasks(),
        api.schedulerListLogs(undefined, 40),
      ]);
      setTasks(t);
      setLogs(l);
    } catch (e) {
      showToast(getErrorMessage(e, '加载定时任务失败'), 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAll();
    if (!isTauriRuntime()) return;

    const unsubs: Array<() => void> = [];
    listen<ScheduledTaskInfo[]>('scheduler:tasks', (ev) => {
      setTasks(ev.payload);
    }).then((u) => unsubs.push(u));
    listen<ScheduledTaskLogEntry>('scheduler:event', (ev) => {
      setLogs((prev) => [ev.payload, ...prev].slice(0, 60));
    }).then((u) => unsubs.push(u));

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [loadAll]);

  const handleToggle = async (task: ScheduledTaskInfo, enabled: boolean) => {
    try {
      const updated = await api.schedulerUpdateTask({ taskId: task.id, enabled });
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      showToast(`${task.name} 已${enabled ? '启用' : '停用'}`, 'info');
    } catch (e) {
      showToast(getErrorMessage(e, '更新任务开关失败'), 'error');
    }
  };

  const handleIntervalChange = async (task: ScheduledTaskInfo, intervalSecs: number) => {
    try {
      const updated = await api.schedulerUpdateTask({ taskId: task.id, intervalSecs });
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      showToast(`已更新「${task.name}」执行周期`, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '更新执行周期失败'), 'error');
    }
  };

  const handleTrigger = async (task: ScheduledTaskInfo, force = false) => {
    setTriggeringId(task.id);
    try {
      const res = await api.schedulerTriggerTask(task.id, force);
      if (res.status === 'success') {
        showToast(`${task.name}：${res.message}`, 'success');
      } else if (res.status === 'skipped') {
        showToast(`${task.name}：${res.message}`, 'info');
      } else {
        showToast(`${task.name} 失败：${res.message}`, 'error');
      }
      await loadAll();
    } catch (e) {
      showToast(getErrorMessage(e, '手动触发任务失败'), 'error');
    } finally {
      setTriggeringId(null);
    }
  };

  const taskIds = useMemo(() => tasks.map((t) => t.id), [tasks]);

  useEffect(() => {
    if (selectedTaskIds.size === 0) return;
    const valid = new Set(taskIds);
    setSelectedTaskIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [taskIds, selectedTaskIds.size]);

  const selectedTasks = useMemo(
    () => tasks.filter((t) => selectedTaskIds.has(t.id)),
    [tasks, selectedTaskIds]
  );
  const allTasksSelected =
    taskIds.length > 0 && taskIds.every((id) => selectedTaskIds.has(id));

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedTaskIds(new Set());
  }, []);

  const toggleTaskId = useCallback((id: string) => {
    setSelectedTaskIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    setSelectedTaskIds(allTasksSelected ? new Set() : new Set(taskIds));
  }, [allTasksSelected, taskIds]);

  const handleInvertSelection = useCallback(() => {
    setSelectedTaskIds((prev) => {
      const next = new Set<string>();
      for (const id of taskIds) {
        if (!prev.has(id)) next.add(id);
      }
      return next;
    });
  }, [taskIds]);

  const handleBatchSetEnabled = async (targetEnabled: boolean) => {
    if (selectedTasks.length === 0) return;
    const toUpdate = selectedTasks.filter((t) => t.enabled !== targetEnabled);
    const alreadyIds = selectedTasks
      .filter((t) => t.enabled === targetEnabled)
      .map((t) => t.id);
    const verb = targetEnabled ? '启用' : '停用';
    if (toUpdate.length === 0) {
      setSelectedTaskIds(new Set());
      showToast(`所选 ${selectedTasks.length} 个任务已全部${verb}`, 'info');
      return;
    }
    setBatchBusy(true);
    const succeeded: string[] = [...alreadyIds];
    let updatedCount = 0;
    let failed = 0;
    try {
      for (const task of toUpdate) {
        try {
          await api.schedulerUpdateTask({
            taskId: task.id,
            enabled: targetEnabled,
            intervalSecs: task.intervalSecs,
          });
          succeeded.push(task.id);
          updatedCount += 1;
        } catch {
          failed += 1;
        }
      }
      await loadAll();
      const okSet = new Set(succeeded);
      setSelectedTaskIds((prev) => new Set([...prev].filter((id) => !okSet.has(id))));
      const alreadyNote = alreadyIds.length > 0 ? `（${alreadyIds.length} 个原本已${verb}）` : '';
      showToast(
        `批量${verb}任务：成功 ${updatedCount} 个${alreadyNote}${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (updatedCount > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchTrigger = async () => {
    if (selectedTasks.length === 0) return;
    setBatchBusy(true);
    setBatchRunProgress({ completed: 0, total: selectedTasks.length });
    const clearedIds: string[] = [];
    let successCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    try {
      for (let i = 0; i < selectedTasks.length; i += 1) {
        const task = selectedTasks[i];
        setTriggeringId(task.id);
        try {
          const res = await api.schedulerTriggerTask(task.id, false);
          if (res.status === 'success') {
            successCount += 1;
            clearedIds.push(task.id);
          } else if (res.status === 'skipped') {
            skippedCount += 1;
            clearedIds.push(task.id);
          } else {
            failedCount += 1;
          }
        } catch {
          failedCount += 1;
        }
        setBatchRunProgress({ completed: i + 1, total: selectedTasks.length });
      }
      await loadAll();
      if (clearedIds.length > 0) {
        const okSet = new Set(clearedIds);
        setSelectedTaskIds((prev) => new Set([...prev].filter((id) => !okSet.has(id))));
      }
      showToast(
        `批量执行完成：成功 ${successCount}${skippedCount > 0 ? ` · 跳过 ${skippedCount}` : ''}${failedCount > 0 ? ` · 失败 ${failedCount}` : ''}`,
        failedCount > 0
          ? successCount > 0 || skippedCount > 0
            ? 'info'
            : 'error'
          : successCount > 0
            ? 'success'
            : 'info'
      );
    } finally {
      setTriggeringId(null);
      setBatchRunProgress(null);
      setBatchBusy(false);
    }
  };

  const handleConfirmClearLogs = async () => {
    setClearingLogs(true);
    try {
      await api.schedulerClearLogs();
      setLogs([]);
      setConfirmClearLogs(false);
      showToast('已清空执行日志', 'info');
    } catch (e) {
      showToast(getErrorMessage(e, '清空日志失败'), 'error');
    } finally {
      setClearingLogs(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Clock className="w-4 h-4 text-brand-500" />
            <span>定时任务</span>
          </h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={tasks.length === 0 && !batchMode}
              onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors disabled:opacity-45 ${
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
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        {batchMode && (
          <BatchActionBar
            selectedCount={selectedTasks.length}
            totalCount={tasks.length}
            allSelected={allTasksSelected}
            onToggleSelectAll={handleToggleSelectAll}
            onInvertSelection={handleInvertSelection}
            onClearSelection={() => setSelectedTaskIds(new Set())}
            onExit={exitBatchMode}
            busy={batchBusy}
          >
            <button
              type="button"
              disabled={batchBusy || selectedTasks.length === 0}
              onClick={() => void handleBatchSetEnabled(true)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-45 transition-colors"
            >
              启用
            </button>
            <button
              type="button"
              disabled={batchBusy || selectedTasks.length === 0}
              onClick={() => void handleBatchSetEnabled(false)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
            >
              禁用
            </button>
            <button
              type="button"
              disabled={batchBusy || selectedTasks.length === 0}
              onClick={() => void handleBatchTrigger()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-45 transition-colors"
            >
              {batchRunProgress ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Play className="w-3 h-3 fill-white" />
              )}
              <span>
                {batchRunProgress
                  ? `执行中 ${batchRunProgress.completed}/${batchRunProgress.total}`
                  : '立即执行'}
              </span>
            </button>
          </BatchActionBar>
        )}

        <div className="space-y-3">
          {tasks.length === 0 ? (
            <div className="py-10 text-center text-xs text-gray-400">
              {isTauriRuntime() ? '暂无已注册任务' : '请在 Tauri 桌面客户端中查看后台任务调度器'}
            </div>
          ) : (
            tasks.map((task) => {
              const isRunning = task.running || triggeringId === task.id;
              const statusBadge =
                task.lastStatus === 'success'
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                  : task.lastStatus === 'error'
                    ? 'bg-red-500/15 text-red-500'
                    : task.lastStatus === 'running'
                      ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                      : task.lastStatus === 'skipped'
                        ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                        : 'bg-gray-200/80 dark:bg-gray-800 text-gray-500';

              const isSelected = batchMode && selectedTaskIds.has(task.id);
              return (
                <div
                  key={task.id}
                  onClick={batchMode ? () => toggleTaskId(task.id) : undefined}
                  className={`p-4 rounded-xl border space-y-2.5 transition-colors ${
                    batchMode ? 'cursor-pointer' : ''
                  } ${
                    isSelected
                      ? 'border-brand-500 bg-brand-500/8'
                      : 'bg-gray-50/90 dark:bg-gray-800/50 border-gray-200/70 dark:border-gray-700/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      {batchMode && (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={batchBusy}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleTaskId(task.id)}
                          aria-label={`选择任务 ${task.name}`}
                          className="accent-brand-500 w-4 h-4 mt-0.5 flex-shrink-0 cursor-pointer"
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold">{task.name}</span>
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${statusBadge}`}>
                            {task.lastStatus}
                          </span>
                        </div>
                        <p className="text-xs text-gray-500 dark:text-gray-400">{task.description}</p>
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-2 flex-shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Select
                        size="sm"
                        variant="subtle"
                        fullWidth={false}
                        value={String(task.intervalSecs)}
                        onChange={(v) => void handleIntervalChange(task, Number(v))}
                        title="执行周期"
                        className="rounded-lg min-w-[116px]"
                        options={[
                          ...(!INTERVAL_OPTIONS.some((o) => o.value === task.intervalSecs)
                            ? [{ value: String(task.intervalSecs), label: `${task.intervalSecs} 秒` }]
                            : []),
                          ...INTERVAL_OPTIONS.map((o) => ({
                            value: String(o.value),
                            label: o.label,
                          })),
                        ]}
                      />

                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => void handleTrigger(task, false)}
                        title={
                          task.cooldownRemainingSecs > 0
                            ? `冷却中（剩余 ${task.cooldownRemainingSecs}s）`
                            : '立即手动执行'
                        }
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50 transition-colors"
                      >
                        {isRunning ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className="w-3 h-3 fill-white" />
                        )}
                        <span>立即执行</span>
                      </button>

                      <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer pl-1">
                        <input
                          type="checkbox"
                          checked={task.enabled}
                          onChange={(e) => void handleToggle(task, e.target.checked)}
                          className="accent-brand-500 w-4 h-4"
                        />
                        <span>自动</span>
                      </label>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 flex-wrap text-[11px] text-gray-500 dark:text-gray-400 pt-1 border-t border-gray-200/50 dark:border-gray-700/40">
                    <div className="flex items-center gap-3 flex-wrap">
                      <span>冷却: {task.cooldownSecs}s</span>
                      <span>累计成功: {task.runCount} 次</span>
                      <span>
                        上次执行: {task.lastRunAt ? formatRelativeTime(task.lastRunAt) : '从未'}
                      </span>
                      {task.lastDurationMs != null && <span>耗时: {task.lastDurationMs} ms</span>}
                      {task.cooldownRemainingSecs > 0 && (
                        <span className="text-amber-500 font-medium">
                          冷却剩余 {task.cooldownRemainingSecs}s
                        </span>
                      )}
                    </div>
                    {task.lastMessage && (
                      <span className="truncate max-w-md text-gray-600 dark:text-gray-300">
                        {task.lastMessage}
                      </span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Live Execution Log Feed */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-bold">执行日志 ({logs.length})</h3>
          {logs.length > 0 && (
            <button
              type="button"
              disabled={clearingLogs}
              onClick={() => setConfirmClearLogs(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs text-gray-500 hover:text-red-500 hover:bg-red-500/10 disabled:opacity-45 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              清空日志
            </button>
          )}
        </div>

        {logs.length === 0 ? (
          <div className="py-6 text-center text-xs text-gray-400">
            暂无运行日志
          </div>
        ) : (
          <div className="max-h-56 overflow-y-auto divide-y divide-gray-200/50 dark:divide-gray-800 rounded-xl border border-gray-200/60 dark:border-gray-800 font-mono text-[11px]">
            {logs.map((entry) => (
              <div key={entry.id} className="px-3 py-2 flex items-start gap-2">
                {entry.status === 'success' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 flex-shrink-0 mt-0.5" />
                ) : entry.status === 'error' ? (
                  <XCircle className="w-3.5 h-3.5 text-red-500 flex-shrink-0 mt-0.5" />
                ) : (
                  <Clock className="w-3.5 h-3.5 text-sky-400 flex-shrink-0 mt-0.5" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-gray-800 dark:text-gray-100">
                      {entry.taskName}
                    </span>
                    <span className="text-[10px] text-gray-400">
                      [{entry.trigger} · {entry.status}]
                    </span>
                    {entry.progress != null && (
                      <span className="text-[10px] text-brand-500">
                        {Math.round(entry.progress * 100)}%
                      </span>
                    )}
                    <span className="text-[10px] text-gray-400 ml-auto">
                      {new Date(entry.timestamp * 1000).toLocaleTimeString('zh-CN')}
                    </span>
                  </div>
                  <div className="text-gray-600 dark:text-gray-300 break-words mt-0.5">
                    {entry.message}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirmClearLogs}
        title="清空执行日志"
        description={`确定要清空全部 ${logs.length} 条定时任务执行日志吗？此操作无法撤销。`}
        confirmLabel="确认清空"
        variant="danger"
        loading={clearingLogs}
        onConfirm={() => void handleConfirmClearLogs()}
        onCancel={() => setConfirmClearLogs(false)}
      />
    </div>
  );
};
