import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CheckSquare, Database, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatBytes, formatRelativeTime } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { NetdiskSavedFileRecord } from '@/types';
import {
  SETTINGS_CARD_CLS,
  SETTINGS_INPUT_CLS,
  SETTINGS_LABEL_CLS,
  type SettingsSectionProps,
} from './shared';

/** Phase 4 (T4.1 ~ T4.8): 6 additional native netdisk provider configurations + UC temp file ledger. */
export const MultiNetdiskSection: React.FC<SettingsSectionProps> = ({
  draft,
  setDraft,
  testing,
  setTesting,
}) => {
  const { showToast } = useApp();
  const [ucFiles, setUcFiles] = useState<NetdiskSavedFileRecord[]>([]);
  const [loadingUcFiles, setLoadingUcFiles] = useState(false);
  const [ucBatchMode, setUcBatchMode] = useState(false);
  const [selectedUcFids, setSelectedUcFids] = useState<Set<string>>(() => new Set());
  const [deletingUcFiles, setDeletingUcFiles] = useState(false);
  const [ucConfirmAction, setUcConfirmAction] = useState<'selected' | 'all' | null>(null);

  const loadUcFiles = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoadingUcFiles(true);
    try {
      setUcFiles(await api.netdiskListSavedFiles('uc'));
    } catch {
      // ignore
    } finally {
      setLoadingUcFiles(false);
    }
  }, []);

  useEffect(() => {
    void loadUcFiles();
  }, [loadUcFiles]);

  const validate = async (provider: string, label: string) => {
    setTesting(`nd:${provider}`);
    try {
      const msg = await api.netdiskValidateProvider(provider, draft);
      showToast(`${label}：${msg}`, 'success');
    } catch (e) {
      showToast(`${label}校验失败：${getErrorMessage(e)}`, 'error');
    } finally {
      setTesting(null);
    }
  };

  const nd = draft.netdisk;
  const ucTotalBytes = ucFiles.reduce((acc, f) => acc + f.size, 0);

  const ucFileIds = useMemo(() => ucFiles.map((f) => f.savedFid), [ucFiles]);

  useEffect(() => {
    if (selectedUcFids.size === 0) return;
    const valid = new Set(ucFileIds);
    setSelectedUcFids((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [ucFileIds, selectedUcFids.size]);

  const selectedUcFiles = useMemo(
    () => ucFiles.filter((f) => selectedUcFids.has(f.savedFid)),
    [ucFiles, selectedUcFids]
  );
  const selectedUcBytes = useMemo(
    () => selectedUcFiles.reduce((acc, f) => acc + f.size, 0),
    [selectedUcFiles]
  );
  const allUcSelected =
    ucFileIds.length > 0 && ucFileIds.every((id) => selectedUcFids.has(id));

  const exitUcBatchMode = useCallback(() => {
    setUcBatchMode(false);
    setSelectedUcFids(new Set());
  }, []);

  const toggleUcFid = useCallback((fid: string) => {
    setSelectedUcFids((prev) => {
      const next = new Set(prev);
      if (next.has(fid)) next.delete(fid);
      else next.add(fid);
      return next;
    });
  }, []);

  const handleToggleSelectAllUc = useCallback(() => {
    setSelectedUcFids(allUcSelected ? new Set() : new Set(ucFileIds));
  }, [allUcSelected, ucFileIds]);

  const handleInvertSelectUc = useCallback(() => {
    setSelectedUcFids((prev) => {
      const next = new Set<string>();
      for (const id of ucFileIds) {
        if (!prev.has(id)) next.add(id);
      }
      return next;
    });
  }, [ucFileIds]);

  const handleConfirmUcDelete = async () => {
    const isAll = ucConfirmAction === 'all';
    const ids = isAll ? ucFiles.map((f) => f.savedFid) : selectedUcFiles.map((f) => f.savedFid);
    if (ids.length === 0) {
      setUcConfirmAction(null);
      return;
    }
    setDeletingUcFiles(true);
    try {
      const n = await api.netdiskDeleteSavedFiles('uc', ids);
      await loadUcFiles();
      if (isAll) {
        exitUcBatchMode();
      } else {
        setSelectedUcFids(new Set());
      }
      setUcConfirmAction(null);
      showToast(
        isAll ? `已从 UC 网盘清空 ${n} 个临时文件` : `已从 UC 网盘删除 ${n} 个临时文件`,
        'success'
      );
    } catch (e) {
      showToast(getErrorMessage(e, '删除失败'), 'error');
    } finally {
      setDeletingUcFiles(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="pt-1">
        <h3 className="text-sm font-bold text-gray-800 dark:text-gray-100">
          其他网盘
        </h3>
      </div>

      {/* 1. UC 网盘 */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold flex items-center gap-2">
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-orange-500/15 text-orange-600 dark:text-orange-300 border border-orange-500/30">
              UC
            </span>
            UC 网盘
          </h4>
          <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={nd.uc.enabled}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: { ...prev.netdisk, uc: { ...prev.netdisk.uc, enabled: e.target.checked } },
                }))
              }
              className="accent-brand-500 w-4 h-4"
            />
            <span>启用</span>
          </label>
        </div>

        <div>
          <label className={SETTINGS_LABEL_CLS}>UC Cookie</label>
          <textarea
            rows={2}
            value={nd.uc.cookie}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                netdisk: { ...prev.netdisk, uc: { ...prev.netdisk.uc, cookie: e.target.value } },
              }))
            }
            placeholder="粘贴 UC 网盘 Cookie"
            className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={SETTINGS_LABEL_CLS}>Open API Token（可选）</label>
            <input
              type="password"
              value={nd.uc.token}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: { ...prev.netdisk, uc: { ...prev.netdisk.uc, token: e.target.value } },
                }))
              }
              placeholder="可选：open-api-drive access token"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>转存目录</label>
            <input
              type="text"
              value={nd.uc.savePath}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: { ...prev.netdisk, uc: { ...prev.netdisk.uc, savePath: e.target.value } },
                }))
              }
              placeholder="/PrismPlay_Temp"
              className={SETTINGS_INPUT_CLS}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
          <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              checked={nd.uc.autoCleanup}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: {
                    ...prev.netdisk,
                    uc: { ...prev.netdisk.uc, autoCleanup: e.target.checked },
                  },
                }))
              }
              className="accent-brand-500 w-4 h-4"
            />
            <span>自动清理临时文件</span>
          </label>
          <div>
            <label className={SETTINGS_LABEL_CLS}>最多保留文件数</label>
            <input
              type="number"
              min={1}
              max={200}
              value={nd.uc.maxTempFiles}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: {
                    ...prev.netdisk,
                    uc: { ...prev.netdisk.uc, maxTempFiles: Math.max(1, Number(e.target.value) || 12) },
                  },
                }))
              }
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>容量上限 (GB)</label>
            <input
              type="number"
              min={1}
              max={2000}
              value={nd.uc.maxTempSizeGb}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: {
                    ...prev.netdisk,
                    uc: {
                      ...prev.netdisk.uc,
                      maxTempSizeGb: Math.max(1, Number(e.target.value) || 80),
                    },
                  },
                }))
              }
              className={SETTINGS_INPUT_CLS}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={testing === 'nd:uc'}
            onClick={() => void validate('uc', 'UC 网盘')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {testing === 'nd:uc' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>校验凭证</span>
          </button>
          <button
            type="button"
            disabled={deletingUcFiles || ucFiles.length === 0}
            onClick={async () => {
              setDeletingUcFiles(true);
              try {
                const n = await api.netdiskRunLruCleanup('uc');
                await loadUcFiles();
                showToast(`UC 临时目录 LRU 清理完成，删除 ${n} 项`, 'success');
              } catch (e) {
                showToast(getErrorMessage(e, 'LRU 清理失败'), 'error');
              } finally {
                setDeletingUcFiles(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>立即清理</span>
          </button>
          <button
            type="button"
            disabled={deletingUcFiles || (ucFiles.length === 0 && !ucBatchMode)}
            onClick={() => (ucBatchMode ? exitUcBatchMode() : setUcBatchMode(true))}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors disabled:opacity-40 ${
              ucBatchMode
                ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            <span>{ucBatchMode ? '退出批量' : '批量操作'}</span>
          </button>
          <button
            type="button"
            disabled={deletingUcFiles || ucFiles.length === 0}
            onClick={() => setUcConfirmAction('all')}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-red-500/15 hover:bg-red-500/25 text-red-500 disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>清空全部</span>
          </button>
          <button
            type="button"
            onClick={() => void loadUcFiles()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs text-gray-500 hover:text-gray-800 dark:hover:text-gray-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingUcFiles ? 'animate-spin' : ''}`} />
            <span>
              <Database className="w-3 h-3 inline mr-0.5" />
              {ucFiles.length} 项 / {formatBytes(ucTotalBytes)}
            </span>
          </button>
        </div>

        {ucBatchMode && (
          <BatchActionBar
            compact
            selectedCount={selectedUcFiles.length}
            totalCount={ucFiles.length}
            allSelected={allUcSelected}
            onToggleSelectAll={handleToggleSelectAllUc}
            onInvertSelection={handleInvertSelectUc}
            onClearSelection={() => setSelectedUcFids(new Set())}
            onExit={exitUcBatchMode}
            busy={deletingUcFiles}
            hint={selectedUcFiles.length > 0 ? `约 ${formatBytes(selectedUcBytes)}` : undefined}
          >
            <button
              type="button"
              disabled={deletingUcFiles || selectedUcFiles.length === 0}
              onClick={() => setUcConfirmAction('selected')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-45 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>删除所选</span>
            </button>
            <button
              type="button"
              disabled={deletingUcFiles || ucFiles.length === 0}
              onClick={() => setUcConfirmAction('all')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-300 disabled:opacity-45 transition-colors"
            >
              <span>清空全部</span>
            </button>
          </BatchActionBar>
        )}

        {ucFiles.length > 0 && (
          <div className="max-h-40 overflow-y-auto space-y-1.5 pt-2 border-t border-gray-200/60 dark:border-gray-800">
            {ucFiles.map((f) => {
              const isSelected = ucBatchMode && selectedUcFids.has(f.savedFid);
              return (
                <div
                  key={f.savedFid}
                  onClick={ucBatchMode ? () => toggleUcFid(f.savedFid) : undefined}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs border transition-colors ${
                    ucBatchMode ? 'cursor-pointer' : ''
                  } ${
                    isSelected
                      ? 'bg-brand-500/12 border-brand-500'
                      : 'bg-gray-50 dark:bg-gray-800/50 border-transparent'
                  }`}
                >
                  {ucBatchMode && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={deletingUcFiles}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleUcFid(f.savedFid)}
                      aria-label={`选择文件 ${f.fileName}`}
                      className="accent-brand-500 w-4 h-4 flex-shrink-0 cursor-pointer"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{f.fileName}</div>
                    <div className="text-[10px] text-gray-400">
                      {formatBytes(f.size)} · 最近访问 {formatRelativeTime(f.lastAccessedAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={deletingUcFiles}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setDeletingUcFiles(true);
                      try {
                        await api.netdiskDeleteSavedFiles('uc', [f.savedFid]);
                        await loadUcFiles();
                        showToast(`已删除 ${f.fileName}`, 'info');
                      } catch (err) {
                        showToast(getErrorMessage(err, '删除失败'), 'error');
                      } finally {
                        setDeletingUcFiles(false);
                      }
                    }}
                    className="p-1 text-gray-400 hover:text-red-500 disabled:opacity-40"
                    title="从 UC 网盘删除"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 2. 百度网盘 */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold flex items-center gap-2">
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-blue-500/15 text-blue-600 dark:text-blue-300 border border-blue-500/30">
              百度
            </span>
            百度网盘
          </h4>
          <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={nd.baidu.enabled}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: {
                    ...prev.netdisk,
                    baidu: { ...prev.netdisk.baidu, enabled: e.target.checked },
                  },
                }))
              }
              className="accent-brand-500 w-4 h-4"
            />
            <span>启用</span>
          </label>
        </div>
        <textarea
          rows={2}
          value={nd.baidu.cookie}
          onChange={(e) =>
            setDraft((prev) => ({
              ...prev,
              netdisk: {
                ...prev.netdisk,
                baidu: { ...prev.netdisk.baidu, cookie: e.target.value },
              },
            }))
          }
          placeholder="BDUSS=...; STOKEN=..."
          className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
        />
        <button
          type="button"
          disabled={testing === 'nd:baidu'}
          onClick={() => void validate('baidu', '百度网盘')}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
        >
          {testing === 'nd:baidu' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
          <span>校验凭证</span>
        </button>
      </div>

      {/* 3. 天翼云盘 & 4. 123 云盘 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className={SETTINGS_CARD_CLS}>
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold flex items-center gap-2">
              <span className="px-1.5 py-0.5 rounded text-[10px] bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/30">
                天翼
              </span>
              天翼云盘
            </h4>
            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={nd.tianyi.enabled}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    netdisk: {
                      ...prev.netdisk,
                      tianyi: { ...prev.netdisk.tianyi, enabled: e.target.checked },
                    },
                  }))
                }
                className="accent-brand-500 w-4 h-4"
              />
              <span>启用</span>
            </label>
          </div>
          <div className="space-y-2.5">
            <input
              type="text"
              value={nd.tianyi.account}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: {
                    ...prev.netdisk,
                    tianyi: { ...prev.netdisk.tianyi, account: e.target.value },
                  },
                }))
              }
              placeholder="手机号 / 189 邮箱"
              className={SETTINGS_INPUT_CLS}
            />
            <input
              type="password"
              value={nd.tianyi.password}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: {
                    ...prev.netdisk,
                    tianyi: { ...prev.netdisk.tianyi, password: e.target.value },
                  },
                }))
              }
              placeholder="登录密码"
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <button
            type="button"
            disabled={testing === 'nd:tianyi'}
            onClick={() => void validate('tianyi', '天翼云盘')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {testing === 'nd:tianyi' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            <span>测试登录</span>
          </button>
        </div>

        <div className={SETTINGS_CARD_CLS}>
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold flex items-center gap-2">
              <span className="px-1.5 py-0.5 rounded text-[10px] bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border border-cyan-500/30">
                123
              </span>
              123 云盘
            </h4>
            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={nd.pan123.enabled}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    netdisk: {
                      ...prev.netdisk,
                      pan123: { ...prev.netdisk.pan123, enabled: e.target.checked },
                    },
                  }))
                }
                className="accent-brand-500 w-4 h-4"
              />
              <span>启用</span>
            </label>
          </div>
          <div className="space-y-2.5">
            <input
              type="text"
              value={nd.pan123.account}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: {
                    ...prev.netdisk,
                    pan123: { ...prev.netdisk.pan123, account: e.target.value },
                  },
                }))
              }
              placeholder="手机号 / 邮箱"
              className={SETTINGS_INPUT_CLS}
            />
            <input
              type="password"
              value={nd.pan123.password}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: {
                    ...prev.netdisk,
                    pan123: { ...prev.netdisk.pan123, password: e.target.value },
                  },
                }))
              }
              placeholder="登录密码"
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <button
            type="button"
            disabled={testing === 'nd:pan123'}
            onClick={() => void validate('pan123', '123 云盘')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {testing === 'nd:pan123' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            <span>测试登录</span>
          </button>
        </div>
      </div>

      {/* 5. 移动云盘 (139) & 6. 115 网盘 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className={SETTINGS_CARD_CLS}>
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold flex items-center gap-2">
              <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30">
                移动
              </span>
              移动云盘
            </h4>
            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={nd.cmcc.enabled}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    netdisk: {
                      ...prev.netdisk,
                      cmcc: { ...prev.netdisk.cmcc, enabled: e.target.checked },
                    },
                  }))
                }
                className="accent-brand-500 w-4 h-4"
              />
              <span>启用</span>
            </label>
          </div>
          <textarea
            rows={2}
            value={nd.cmcc.authorization}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                netdisk: {
                  ...prev.netdisk,
                  cmcc: { ...prev.netdisk.cmcc, authorization: e.target.value },
                },
              }))
            }
            placeholder="粘贴 Authorization"
            className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
          />
          <button
            type="button"
            disabled={testing === 'nd:cmcc'}
            onClick={() => void validate('cmcc', '移动云盘')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {testing === 'nd:cmcc' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            <span>校验凭证</span>
          </button>
        </div>

        <div className={SETTINGS_CARD_CLS}>
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-bold flex items-center gap-2">
              <span className="px-1.5 py-0.5 rounded text-[10px] bg-sky-500/15 text-sky-600 dark:text-sky-300 border border-sky-500/30">
                115
              </span>
              115 网盘
            </h4>
            <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={nd.pan115.enabled}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    netdisk: {
                      ...prev.netdisk,
                      pan115: { ...prev.netdisk.pan115, enabled: e.target.checked },
                    },
                  }))
                }
                className="accent-brand-500 w-4 h-4"
              />
              <span>启用</span>
            </label>
          </div>
          <textarea
            rows={2}
            value={nd.pan115.cookie}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                netdisk: {
                  ...prev.netdisk,
                  pan115: { ...prev.netdisk.pan115, cookie: e.target.value },
                },
              }))
            }
            placeholder="UID=...; CID=...; SEID=...; KID=..."
            className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
          />
          <button
            type="button"
            disabled={testing === 'nd:pan115'}
            onClick={() => void validate('pan115', '115 网盘')}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {testing === 'nd:pan115' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            <span>校验凭证</span>
          </button>
        </div>
      </div>
      <ConfirmDialog
        open={ucConfirmAction !== null}
        title={ucConfirmAction === 'all' ? '清空全部 UC 临时转存文件' : '删除所选 UC 临时文件'}
        description={
          ucConfirmAction === 'all'
            ? `将从你的 UC 网盘删除已追踪的全部 ${ucFiles.length} 个临时文件（约 ${formatBytes(ucTotalBytes)}），确认继续？`
            : `将从你的 UC 网盘删除选中的 ${selectedUcFiles.length} 个临时文件（约 ${formatBytes(selectedUcBytes)}），确认继续？`
        }
        confirmLabel={ucConfirmAction === 'all' ? '确认清空' : '确认删除'}
        variant="danger"
        loading={deletingUcFiles}
        onConfirm={() => void handleConfirmUcDelete()}
        onCancel={() => setUcConfirmAction(null)}
      />
    </div>
  );
};
