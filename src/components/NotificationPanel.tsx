import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  CheckCheck,
  CheckSquare,
  Circle,
  Info,
  Loader2,
  Megaphone,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Drawer } from '@/components/Drawer';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { NotificationRecord, SettingsSectionId } from '@/types';

interface NotificationPanelProps {
  open: boolean;
  onClose: () => void;
}

/** Phase 7 (T7.2): Persistent notification center drawer with jump links & OS desktop notification test. */
export const NotificationPanel: React.FC<NotificationPanelProps> = ({ open, onClose }) => {
  const { navigate, refreshUnreadNotifications, showToast } = useApp();
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmBatchDeleteOpen, setConfirmBatchDeleteOpen] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  const load = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    try {
      const list = await api.notificationList(80);
      setItems(list);
      const existing = new Set(list.map((x) => x.id));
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
      await refreshUnreadNotifications();
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [refreshUnreadNotifications]);

  useEffect(() => {
    if (open) {
      void load();
    } else {
      setBatchMode(false);
      setSelectedIds(new Set());
      setConfirmBatchDeleteOpen(false);
      setConfirmClearOpen(false);
    }
  }, [open, load]);

  const selectedItems = useMemo(
    () => items.filter((x) => selectedIds.has(x.id)),
    [items, selectedIds]
  );
  const selectedUnread = useMemo(
    () => selectedItems.filter((x) => !x.isRead),
    [selectedItems]
  );
  const selectedRead = useMemo(
    () => selectedItems.filter((x) => x.isRead),
    [selectedItems]
  );
  const allSelected = items.length > 0 && selectedItems.length === items.length;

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
      setSelectedIds(new Set(items.map((x) => x.id)));
    }
  };

  const handleInvertSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set<string>();
      for (const item of items) {
        if (!prev.has(item.id)) next.add(item.id);
      }
      return next;
    });
  };

  const handleExitBatch = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
    setConfirmBatchDeleteOpen(false);
  };

  const handleBatchMarkRead = async (read: boolean) => {
    const targets = read ? selectedUnread : selectedRead;
    if (targets.length === 0 || batchBusy) return;
    setBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const item of targets) {
        try {
          await api.notificationMarkRead(item.id, read);
          succeeded.push(item.id);
        } catch {
          failed += 1;
        }
      }
      if (succeeded.length > 0) {
        const doneSet = new Set(succeeded);
        setItems((prev) => prev.map((x) => (doneSet.has(x.id) ? { ...x, isRead: read } : x)));
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of succeeded) next.delete(id);
          return next;
        });
      }
      await refreshUnreadNotifications();
      const label = read ? '已读' : '未读';
      if (failed === 0) {
        showToast(`已将 ${succeeded.length} 条通知标为${label}`, 'info');
      } else if (succeeded.length === 0) {
        showToast(`标为${label}失败（${failed} 条）`, 'error');
      } else {
        showToast(`已标为${label} ${succeeded.length} 条，失败 ${failed} 条`, 'info');
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDelete = async () => {
    const targets = selectedItems;
    if (targets.length === 0 || batchBusy) return;
    setBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const item of targets) {
        try {
          await api.notificationDelete(item.id);
          succeeded.push(item.id);
        } catch {
          failed += 1;
        }
      }
      if (succeeded.length > 0) {
        const doneSet = new Set(succeeded);
        setItems((prev) => prev.filter((x) => !doneSet.has(x.id)));
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of succeeded) next.delete(id);
          return next;
        });
      }
      await refreshUnreadNotifications();
      setConfirmBatchDeleteOpen(false);
      if (failed === 0 && succeeded.length >= items.length) {
        setBatchMode(false);
      }
      if (failed === 0) {
        showToast(`已删除 ${succeeded.length} 条通知`, 'info');
      } else if (succeeded.length === 0) {
        showToast(`批量删除失败（${failed} 条）`, 'error');
      } else {
        showToast(`已删除 ${succeeded.length} 条通知，失败 ${failed} 条`, 'info');
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const handleClearAll = async () => {
    if (clearingAll) return;
    setClearingAll(true);
    try {
      await api.notificationClear();
      setItems([]);
      setSelectedIds(new Set());
      setBatchMode(false);
      await refreshUnreadNotifications();
      setConfirmClearOpen(false);
      showToast('已清空通知列表', 'info');
    } catch (e) {
      showToast(getErrorMessage(e, '清空通知失败'), 'error');
    } finally {
      setClearingAll(false);
    }
  };

  const handleOpenItem = async (item: NotificationRecord) => {
    if (!item.isRead) {
      await api.notificationMarkRead(item.id, true).catch(() => {});
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, isRead: true } : x)));
      await refreshUnreadNotifications();
    }
    if (item.linkJson?.trim()) {
      try {
        const link = JSON.parse(item.linkJson) as {
          route?: string;
          tab?: string;
          query?: string;
        };
        if (link.route === 'library') {
          onClose();
          navigate({
            name: 'library',
            tab: link.tab === 'history' ? 'history' : 'favorites',
          });
        } else if (link.route === 'settings') {
          onClose();
          navigate({
            name: 'settings',
            tab: (link.tab as SettingsSectionId) || 'general',
          });
        } else if (link.route === 'search' && link.query) {
          onClose();
          navigate({ name: 'search', query: link.query, tab: 'sources' });
        } else if (link.route === 'downloads') {
          onClose();
          navigate({ name: 'downloads' });
        }
      } catch {
        // ignore invalid linkJson
      }
    }
  };

  const renderIcon = (kind: string) => {
    if (kind === 'favorite_update') return <Sparkles className="w-4 h-4 text-brand-500" />;
    if (kind === 'announcement') return <Megaphone className="w-4 h-4 text-sky-500" />;
    return <Info className="w-4 h-4 text-indigo-400" />;
  };

  return (
    <>
      <Drawer
        open={open}
        onClose={() => {
          if (confirmClearOpen || confirmBatchDeleteOpen || batchBusy || clearingAll) return;
          onClose();
        }}
        title="通知"
        placement="right"
        widthClass="w-full max-w-md"
      >
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                disabled={batchBusy || clearingAll}
                onClick={async () => {
                  try {
                    await api.notificationMarkAllRead();
                    setItems((prev) => prev.map((x) => ({ ...x, isRead: true })));
                    await refreshUnreadNotifications();
                    showToast('已全部标记为已读', 'info');
                  } catch (e) {
                    showToast(getErrorMessage(e), 'error');
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-brand-500/15 text-brand-600 dark:text-brand-300 hover:bg-brand-500/25 disabled:opacity-45"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>全部已读</span>
              </button>
              {items.length > 0 && (
                <>
                  <button
                    type="button"
                    disabled={batchBusy || clearingAll}
                    onClick={() => {
                      if (batchMode) {
                        handleExitBatch();
                      } else {
                        setBatchMode(true);
                        setSelectedIds(new Set());
                      }
                    }}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors disabled:opacity-45 ${
                      batchMode
                        ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400 border-brand-500/40'
                        : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-transparent hover:text-brand-600 dark:hover:text-brand-400'
                    }`}
                  >
                    <CheckSquare className="w-3.5 h-3.5" />
                    <span>{batchMode ? '退出批量' : '批量操作'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={batchBusy || clearingAll}
                    onClick={() => setConfirmClearOpen(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:text-red-500 disabled:opacity-45"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>清空</span>
                  </button>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={async () => {
                try {
                  await api.notificationSendTest();
                  await load();
                } catch (e) {
                  showToast(getErrorMessage(e, '发送测试通知失败'), 'error');
                }
              }}
              className="px-2.5 py-1 rounded-lg text-[11px] bg-sky-500/15 text-sky-600 dark:text-sky-300 hover:bg-sky-500/25"
            >
              测试桌面通知
            </button>
          </div>

          {batchMode && (
            <BatchActionBar
              compact
              selectedCount={selectedItems.length}
              totalCount={items.length}
              allSelected={allSelected}
              onToggleSelectAll={handleToggleSelectAll}
              onInvertSelection={handleInvertSelection}
              onClearSelection={() => setSelectedIds(new Set())}
              onExit={handleExitBatch}
              busy={batchBusy}
            >
              <button
                type="button"
                disabled={batchBusy || selectedUnread.length === 0}
                onClick={() => void handleBatchMarkRead(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-brand-600 hover:bg-brand-500 text-white transition-colors disabled:opacity-45"
              >
                {batchBusy ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <CheckCheck className="w-3 h-3" />
                )}
                <span>标为已读</span>
              </button>
              <button
                type="button"
                disabled={batchBusy || selectedRead.length === 0}
                onClick={() => void handleBatchMarkRead(false)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border bg-white/80 dark:bg-gray-900/75 border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 hover:text-brand-600 dark:hover:text-brand-400 transition-colors disabled:opacity-45"
              >
                <Circle className="w-3 h-3" />
                <span>标为未读</span>
              </button>
              <button
                type="button"
                disabled={batchBusy || selectedItems.length === 0}
                onClick={() => setConfirmBatchDeleteOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-45"
              >
                <Trash2 className="w-3 h-3" />
                <span>删除所选 ({selectedItems.length})</span>
              </button>
            </BatchActionBar>
          )}

          {loading ? (
            <div className="py-12 text-center text-xs text-gray-400">加载通知中...</div>
          ) : items.length === 0 ? (
            <div className="py-16 text-center text-xs text-gray-400 space-y-2">
              <Bell className="w-8 h-8 mx-auto opacity-35" />
              <p>暂无通知</p>
            </div>
          ) : (
            <div className="space-y-2">
              {items.map((item) => {
                const isSelected = selectedIds.has(item.id);
                return (
                  <div
                    key={item.id}
                    onClick={() => {
                      if (batchMode) {
                        toggleSelectId(item.id);
                        return;
                      }
                      void handleOpenItem(item);
                    }}
                    className={`p-3 rounded-xl border cursor-pointer transition-all ${
                      batchMode && isSelected
                        ? 'bg-brand-500/10 dark:bg-brand-500/15 border-brand-500 ring-1 ring-brand-500/35'
                        : item.isRead
                          ? 'bg-gray-50/70 dark:bg-gray-800/35 border-gray-200/60 dark:border-gray-800 opacity-75'
                          : 'bg-white dark:bg-gray-800/80 border-brand-500/35 shadow-sm'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      {batchMode && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelectId(item.id);
                          }}
                          aria-label={isSelected ? '取消选择通知' : '选择通知'}
                          className="mt-0.5 flex-shrink-0 text-gray-400 hover:text-brand-500 transition-colors"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-brand-500" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      )}
                      <div className="mt-0.5 flex-shrink-0">{renderIcon(item.kind)}</div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold truncate flex items-center gap-1.5">
                            {!item.isRead && (
                              <span className="w-1.5 h-1.5 rounded-full bg-brand-500 flex-shrink-0" />
                            )}
                            {item.title}
                          </span>
                          <span className="text-[10px] text-gray-400 flex-shrink-0">
                            {formatRelativeTime(item.createdAt)}
                          </span>
                        </div>
                        {item.content && (
                          <p className="text-[11px] text-gray-600 dark:text-gray-300 leading-relaxed break-words">
                            {item.content}
                          </p>
                        )}
                      </div>
                      {!batchMode && (
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            try {
                              await api.notificationDelete(item.id);
                              setItems((prev) => prev.filter((x) => x.id !== item.id));
                              setSelectedIds((prev) => {
                                if (!prev.has(item.id)) return prev;
                                const next = new Set(prev);
                                next.delete(item.id);
                                return next;
                              });
                              await refreshUnreadNotifications();
                            } catch (err) {
                              showToast(getErrorMessage(err, '删除通知失败'), 'error');
                            }
                          }}
                          className="p-1 text-gray-400 hover:text-red-500 flex-shrink-0"
                          title="删除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Drawer>

      <ConfirmDialog
        open={confirmBatchDeleteOpen}
        variant="danger"
        loading={batchBusy}
        title="批量删除通知"
        description={`确定删除已选中的 ${selectedItems.length} 条通知吗？此操作无法撤销。`}
        confirmLabel={`删除 (${selectedItems.length})`}
        onCancel={() => setConfirmBatchDeleteOpen(false)}
        onConfirm={handleBatchDelete}
      />

      <ConfirmDialog
        open={confirmClearOpen}
        variant="danger"
        loading={clearingAll}
        title="清空全部通知"
        description={`确定清空全部 ${items.length} 条通知吗？此操作无法撤销。`}
        confirmLabel="确认清空"
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={handleClearAll}
      />
    </>
  );
};
