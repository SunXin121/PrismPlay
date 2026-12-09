import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CheckSquare, Database, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Select } from '@/components/Select';
import { useBatchSelection } from '@/hooks/useBatchSelection';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import {
  CLOUD_TYPE_COLORS,
  formatBytes,
  formatRelativeTime,
  type PlayableNetdiskProvider,
} from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { AppSettings, NetdiskCleanupSettings, NetdiskSavedFileRecord } from '@/types';
import {
  SETTINGS_CARD_CLS,
  SETTINGS_INPUT_CLS,
  SETTINGS_LABEL_CLS,
  type SettingsSectionProps,
} from './shared';

interface ProviderMeta {
  id: PlayableNetdiskProvider;
  label: string;
  shortLabel: string;
  validateLabel: string;
  usesTransferPlay: boolean;
}

const NETDISK_PROVIDERS: ProviderMeta[] = [
  {
    id: 'quark',
    label: '夸克网盘',
    shortLabel: '夸克',
    validateLabel: '校验凭证',
    usesTransferPlay: true,
  },
  {
    id: 'uc',
    label: 'UC 网盘',
    shortLabel: 'UC',
    validateLabel: '校验凭证',
    usesTransferPlay: true,
  },
  {
    id: 'baidu',
    label: '百度网盘',
    shortLabel: '百度',
    validateLabel: '校验凭证',
    usesTransferPlay: false,
  },
  {
    id: 'tianyi',
    label: '天翼云盘',
    shortLabel: '天翼',
    validateLabel: '测试登录',
    usesTransferPlay: false,
  },
  {
    id: 'pan123',
    label: '123 云盘',
    shortLabel: '123',
    validateLabel: '测试登录',
    usesTransferPlay: false,
  },
  {
    id: 'cmcc',
    label: '移动云盘',
    shortLabel: '移动',
    validateLabel: '校验凭证',
    usesTransferPlay: false,
  },
  {
    id: 'pan115',
    label: '115 网盘',
    shortLabel: '115',
    validateLabel: '校验凭证',
    usesTransferPlay: false,
  },
];

const PROVIDER_META_MAP = new Map<string, ProviderMeta>(
  NETDISK_PROVIDERS.map((p) => [p.id, p])
);

function getProviderEnabled(draft: AppSettings, id: PlayableNetdiskProvider): boolean {
  if (id === 'quark') return draft.quark.enabled;
  return draft.netdisk[id].enabled;
}

function getProviderHasCredentials(draft: AppSettings, id: PlayableNetdiskProvider): boolean {
  switch (id) {
    case 'quark':
      return Boolean(draft.quark.cookie.trim());
    case 'uc':
      return Boolean(draft.netdisk.uc.cookie.trim() || draft.netdisk.uc.token.trim());
    case 'baidu':
      return Boolean(draft.netdisk.baidu.cookie.trim());
    case 'tianyi':
      return Boolean(draft.netdisk.tianyi.account.trim() && draft.netdisk.tianyi.password.trim());
    case 'pan123':
      return Boolean(draft.netdisk.pan123.account.trim() && draft.netdisk.pan123.password.trim());
    case 'cmcc':
      return Boolean(draft.netdisk.cmcc.authorization.trim());
    case 'pan115':
      return Boolean(draft.netdisk.pan115.cookie.trim());
  }
}

function getProviderCleanupSettings(
  draft: AppSettings,
  id: PlayableNetdiskProvider
): NetdiskCleanupSettings {
  if (id === 'quark') {
    return {
      savePath: draft.quark.savePath,
      autoCleanup: draft.quark.autoCleanup,
      maxTempFiles: draft.quark.maxTempFiles,
      maxTempSizeGb: draft.quark.maxTempSizeGb,
    };
  }
  const cfg = draft.netdisk[id];
  return {
    savePath: cfg.savePath,
    autoCleanup: cfg.autoCleanup,
    maxTempFiles: cfg.maxTempFiles,
    maxTempSizeGb: cfg.maxTempSizeGb,
  };
}

function fileCompositeKey(f: Pick<NetdiskSavedFileRecord, 'provider' | 'savedFid'>): string {
  return `${f.provider}::${f.savedFid}`;
}

export const NetdiskSettingsSection: React.FC<SettingsSectionProps> = ({
  draft,
  setDraft,
  testing,
  setTesting,
}) => {
  const { showToast } = useApp();
  const [activeProvider, setActiveProvider] = useState<PlayableNetdiskProvider>('quark');
  const [cleanupScope, setCleanupScope] = useState<'current' | 'all'>('current');
  const [allSavedFiles, setAllSavedFiles] = useState<NetdiskSavedFileRecord[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [deletingFiles, setDeletingFiles] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'selected' | 'all' | null>(null);

  const loadAllSavedFiles = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoadingFiles(true);
    try {
      const list = await api.netdiskListSavedFiles();
      setAllSavedFiles([...list].sort((a, b) => b.lastAccessedAt - a.lastAccessedAt));
    } catch {
      // ignore
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    void loadAllSavedFiles();
  }, [loadAllSavedFiles]);

  const savedCountByProvider = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const f of allSavedFiles) {
      counts[f.provider] = (counts[f.provider] || 0) + 1;
    }
    return counts;
  }, [allSavedFiles]);

  const displayedFiles = useMemo(() => {
    if (cleanupScope === 'all') return allSavedFiles;
    return allSavedFiles.filter((f) => f.provider === activeProvider);
  }, [allSavedFiles, activeProvider, cleanupScope]);

  const displayedTotalBytes = useMemo(
    () => displayedFiles.reduce((acc, f) => acc + f.size, 0),
    [displayedFiles]
  );

  const displayedFileKeys = useMemo(
    () => displayedFiles.map((f) => fileCompositeKey(f)),
    [displayedFiles]
  );

  const batch = useBatchSelection(displayedFileKeys);
  const {
    batchMode,
    selectedKeys,
    allVisibleSelected,
    toggleSelect,
    toggleSelectAll,
    invertSelection,
    clearSelection,
    enterBatchMode,
    exitBatchMode,
  } = batch;

  useEffect(() => {
    exitBatchMode();
    setConfirmAction(null);
  }, [activeProvider, cleanupScope, exitBatchMode]);

  const selectedFiles = useMemo(
    () => displayedFiles.filter((f) => selectedKeys.has(fileCompositeKey(f))),
    [displayedFiles, selectedKeys]
  );

  const selectedBytes = useMemo(
    () => selectedFiles.reduce((acc, f) => acc + f.size, 0),
    [selectedFiles]
  );

  const activeMeta = PROVIDER_META_MAP.get(activeProvider) || NETDISK_PROVIDERS[0];
  const activeEnabled = getProviderEnabled(draft, activeProvider);
  const activeCleanup = getProviderCleanupSettings(draft, activeProvider);
  const activeBadgeCls =
    CLOUD_TYPE_COLORS[activeProvider] ||
    'bg-gray-500/15 text-gray-600 dark:text-gray-300 border-gray-500/30';

  const setProviderEnabled = (id: PlayableNetdiskProvider, enabled: boolean) => {
    setDraft((prev) => {
      if (id === 'quark') {
        return { ...prev, quark: { ...prev.quark, enabled } };
      }
      return {
        ...prev,
        netdisk: {
          ...prev.netdisk,
          [id]: { ...prev.netdisk[id], enabled },
        },
      };
    });
  };

  const patchProviderCleanup = (
    id: PlayableNetdiskProvider,
    patch: Partial<NetdiskCleanupSettings>
  ) => {
    setDraft((prev) => {
      if (id === 'quark') {
        return { ...prev, quark: { ...prev.quark, ...patch } };
      }
      return {
        ...prev,
        netdisk: {
          ...prev.netdisk,
          [id]: { ...prev.netdisk[id], ...patch },
        },
      };
    });
  };

  const handleValidate = async () => {
    const key = `nd:${activeProvider}`;
    setTesting(key);
    try {
      const msg = await api.netdiskValidateProvider(activeProvider, draft);
      showToast(`${activeMeta.label}：${msg}`, 'success');
    } catch (e) {
      showToast(`${activeMeta.label}校验失败：${getErrorMessage(e)}`, 'error');
    } finally {
      setTesting(null);
    }
  };

  const deleteFileList = async (files: NetdiskSavedFileRecord[]) => {
    const grouped = new Map<string, string[]>();
    for (const f of files) {
      const list = grouped.get(f.provider) || [];
      list.push(f.savedFid);
      grouped.set(f.provider, list);
    }
    let totalDeleted = 0;
    for (const [provider, fids] of grouped) {
      totalDeleted += await api.netdiskDeleteSavedFiles(provider, fids);
    }
    return totalDeleted;
  };

  const handleConfirmDelete = async () => {
    const isAll = confirmAction === 'all';
    const target = isAll ? displayedFiles : selectedFiles;
    if (target.length === 0) {
      setConfirmAction(null);
      return;
    }
    setDeletingFiles(true);
    try {
      const n = await deleteFileList(target);
      await loadAllSavedFiles();
      if (isAll) {
        exitBatchMode();
      } else {
        clearSelection();
      }
      setConfirmAction(null);
      const scopeLabel = cleanupScope === 'all' ? '全部网盘' : activeMeta.label;
      showToast(
        isAll
          ? `已从${scopeLabel}清空 ${n} 个临时文件`
          : `已从${scopeLabel}删除 ${n} 个临时文件`,
        'success'
      );
    } catch (e) {
      showToast(getErrorMessage(e, '删除失败'), 'error');
    } finally {
      setDeletingFiles(false);
    }
  };

  const handleRunLruCleanup = async () => {
    setDeletingFiles(true);
    try {
      const targetProvider = cleanupScope === 'all' ? 'all' : activeProvider;
      const n = await api.netdiskRunLruCleanup(targetProvider);
      await loadAllSavedFiles();
      const scopeLabel = cleanupScope === 'all' ? '全部网盘' : activeMeta.label;
      showToast(
        n > 0 ? `已从${scopeLabel}按 LRU 清理 ${n} 个旧临时文件` : `${scopeLabel}未超过清理阈值，无需清理`,
        'success'
      );
    } catch (e) {
      showToast(getErrorMessage(e, '临时文件清理失败'), 'error');
    } finally {
      setDeletingFiles(false);
    }
  };

  const enabledCount = NETDISK_PROVIDERS.filter((p) => getProviderEnabled(draft, p.id)).length;

  return (
    <div className="space-y-4">
      {/* Equal Peer Provider Selector Bar (all 7 netdisks at the same hierarchy level) */}
      <div className="p-2 rounded-2xl bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 shadow-sm space-y-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          {NETDISK_PROVIDERS.map((p) => {
            const isSelected = activeProvider === p.id;
            const isEnabled = getProviderEnabled(draft, p.id);
            const hasCred = getProviderHasCredentials(draft, p.id);
            const tempCount = savedCountByProvider[p.id] || 0;
            const dotCls = isEnabled
              ? hasCred
                ? 'bg-emerald-500'
                : 'bg-amber-500'
              : 'bg-gray-400/50';
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setActiveProvider(p.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all ${
                  isSelected
                    ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 ring-1 ring-brand-500/30 shadow-sm'
                    : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800/80'
                }`}
              >
                <span className={`w-2 h-2 rounded-full flex-shrink-0 ${dotCls}`} />
                <span>{p.label}</span>
                {tempCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono bg-gray-200/80 dark:bg-gray-700/80 text-gray-600 dark:text-gray-300">
                    {tempCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between px-1.5 text-[11px] text-gray-500 dark:text-gray-400 flex-wrap gap-2">
          <span>
            已启用 {enabledCount} / {NETDISK_PROVIDERS.length} 个网盘（网盘搜索仅检索已启用网盘）
          </span>
          <span className="inline-flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              已启用并配置
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
              已启用待配置
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-gray-400/50" />
              未启用
            </span>
          </span>
        </div>
      </div>

      {/* Card 1: Active Netdisk Provider Configuration */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border ${activeBadgeCls}`}>
              {activeMeta.shortLabel}
            </span>
            <h3 className="text-base font-bold">{activeMeta.label}</h3>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={activeEnabled}
              onChange={(e) => setProviderEnabled(activeProvider, e.target.checked)}
              className="accent-brand-500 w-4 h-4"
            />
            <span>启用</span>
          </label>
        </div>

        {/* Provider-specific credentials */}
        {activeProvider === 'quark' && (
          <div>
            <label className={SETTINGS_LABEL_CLS}>Cookie</label>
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
        )}

        {activeProvider === 'uc' && (
          <>
            <div>
              <label className={SETTINGS_LABEL_CLS}>Cookie</label>
              <textarea
                rows={3}
                value={draft.netdisk.uc.cookie}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    netdisk: {
                      ...prev.netdisk,
                      uc: { ...prev.netdisk.uc, cookie: e.target.value },
                    },
                  }))
                }
                placeholder="粘贴 UC 网盘 Cookie"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>Open API Token（可选）</label>
              <input
                type="password"
                value={draft.netdisk.uc.token}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    netdisk: {
                      ...prev.netdisk,
                      uc: { ...prev.netdisk.uc, token: e.target.value },
                    },
                  }))
                }
                placeholder="可选：open-api-drive access token"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
              />
            </div>
          </>
        )}

        {activeProvider === 'baidu' && (
          <div>
            <label className={SETTINGS_LABEL_CLS}>Cookie</label>
            <textarea
              rows={3}
              value={draft.netdisk.baidu.cookie}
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
          </div>
        )}

        {(activeProvider === 'tianyi' || activeProvider === 'pan123') && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={SETTINGS_LABEL_CLS}>账号</label>
              <input
                type="text"
                value={draft.netdisk[activeProvider].account}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    netdisk: {
                      ...prev.netdisk,
                      [activeProvider]: {
                        ...prev.netdisk[activeProvider],
                        account: e.target.value,
                      },
                    },
                  }))
                }
                placeholder={activeProvider === 'tianyi' ? '手机号 / 189 邮箱' : '手机号 / 邮箱'}
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>密码</label>
              <input
                type="password"
                value={draft.netdisk[activeProvider].password}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    netdisk: {
                      ...prev.netdisk,
                      [activeProvider]: {
                        ...prev.netdisk[activeProvider],
                        password: e.target.value,
                      },
                    },
                  }))
                }
                placeholder="登录密码"
                className={SETTINGS_INPUT_CLS}
              />
            </div>
          </div>
        )}

        {activeProvider === 'cmcc' && (
          <div>
            <label className={SETTINGS_LABEL_CLS}>Authorization</label>
            <textarea
              rows={3}
              value={draft.netdisk.cmcc.authorization}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  netdisk: {
                    ...prev.netdisk,
                    cmcc: { ...prev.netdisk.cmcc, authorization: e.target.value },
                  },
                }))
              }
              placeholder="粘贴移动云盘 Authorization"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
          </div>
        )}

        {activeProvider === 'pan115' && (
          <div>
            <label className={SETTINGS_LABEL_CLS}>Cookie</label>
            <textarea
              rows={3}
              value={draft.netdisk.pan115.cookie}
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
          </div>
        )}

        {/* Transfer directory (common across all 7 providers) + Quark-specific playback options */}
        <div
          className={`grid grid-cols-1 ${
            activeProvider === 'quark' ? 'sm:grid-cols-2' : ''
          } gap-4`}
        >
          <div>
            <label className={SETTINGS_LABEL_CLS}>临时转存目录</label>
            <input
              type="text"
              value={activeCleanup.savePath}
              onChange={(e) =>
                patchProviderCleanup(activeProvider, { savePath: e.target.value })
              }
              placeholder="/PrismPlay_Temp"
              className={SETTINGS_INPUT_CLS}
            />
          </div>

          {activeProvider === 'quark' && (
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
          )}
        </div>

        {activeProvider === 'quark' && (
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
              <label className={SETTINGS_LABEL_CLS}>
                并发连接数 ({draft.quark.concurrency})
              </label>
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
        )}

        <div className="flex items-center gap-2.5 pt-1">
          <button
            type="button"
            disabled={testing === `nd:${activeProvider}`}
            onClick={() => void handleValidate()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {testing === `nd:${activeProvider}` ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>{activeMeta.validateLabel}</span>
          </button>
        </div>
      </div>

      {/* Card 2: Unified Temporary File Cleanup (supported for ALL 7 netdisks) */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h3 className="text-base font-bold flex items-center gap-2">
              <Database className="w-4 h-4 text-brand-500" />
              <span>临时文件清理</span>
            </h3>
            <span className="text-xs text-gray-400 font-mono">
              {displayedFiles.length} 个 · {formatBytes(displayedTotalBytes)}
            </span>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <div className="inline-flex items-center rounded-xl bg-gray-100 dark:bg-gray-800 p-0.5 text-[11px] font-medium">
              <button
                type="button"
                onClick={() => setCleanupScope('current')}
                className={`px-2.5 py-1 rounded-lg transition-colors ${
                  cleanupScope === 'current'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'
                }`}
              >
                {activeMeta.label}
              </button>
              <button
                type="button"
                onClick={() => setCleanupScope('all')}
                className={`px-2.5 py-1 rounded-lg transition-colors ${
                  cleanupScope === 'all'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                    : 'text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-200'
                }`}
              >
                全部网盘 ({allSavedFiles.length})
              </button>
            </div>

            {cleanupScope === 'current' && (
              <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeCleanup.autoCleanup}
                  onChange={(e) =>
                    patchProviderCleanup(activeProvider, { autoCleanup: e.target.checked })
                  }
                  className="accent-brand-500 w-4 h-4"
                />
                <span>自动清理</span>
              </label>
            )}
          </div>
        </div>

        {cleanupScope === 'current' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={SETTINGS_LABEL_CLS}>最多保留临时文件数</label>
              <input
                type="number"
                min={1}
                max={200}
                value={activeCleanup.maxTempFiles}
                onChange={(e) =>
                  patchProviderCleanup(activeProvider, {
                    maxTempFiles: Math.max(1, Number(e.target.value) || 12),
                  })
                }
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>临时文件总容量上限 (GB)</label>
              <input
                type="number"
                min={1}
                max={5000}
                value={activeCleanup.maxTempSizeGb}
                onChange={(e) =>
                  patchProviderCleanup(activeProvider, {
                    maxTempSizeGb: Math.max(1, Number(e.target.value) || 80),
                  })
                }
                className={SETTINGS_INPUT_CLS}
              />
            </div>
          </div>
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void loadAllSavedFiles()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingFiles ? 'animate-spin' : ''}`} />
            <span>刷新列表</span>
          </button>
          <button
            type="button"
            disabled={deletingFiles || displayedFiles.length === 0}
            onClick={() => void handleRunLruCleanup()}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-300 disabled:opacity-40"
          >
            立即清理
          </button>
          <button
            type="button"
            disabled={deletingFiles || (displayedFiles.length === 0 && !batchMode)}
            onClick={() => (batchMode ? exitBatchMode() : enterBatchMode())}
            className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors disabled:opacity-40 ${
              batchMode
                ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent'
            }`}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            <span>{batchMode ? '退出批量' : '批量操作'}</span>
          </button>
          <button
            type="button"
            disabled={deletingFiles || displayedFiles.length === 0}
            onClick={() => setConfirmAction('all')}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-red-500/15 hover:bg-red-500/25 text-red-500 disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>清空全部临时文件</span>
          </button>
        </div>

        {batchMode && (
          <BatchActionBar
            compact
            selectedCount={selectedFiles.length}
            totalCount={displayedFiles.length}
            allSelected={allVisibleSelected}
            onToggleSelectAll={toggleSelectAll}
            onInvertSelection={invertSelection}
            onClearSelection={clearSelection}
            onExit={exitBatchMode}
            busy={deletingFiles}
            hint={selectedFiles.length > 0 ? `约 ${formatBytes(selectedBytes)}` : undefined}
          >
            <button
              type="button"
              disabled={deletingFiles || selectedFiles.length === 0}
              onClick={() => setConfirmAction('selected')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-45 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>删除所选</span>
            </button>
          </BatchActionBar>
        )}

        {displayedFiles.length === 0 ? (
          <div className="px-3.5 py-4 rounded-xl bg-gray-50/70 dark:bg-gray-800/40 border border-dashed border-gray-200/80 dark:border-gray-700/70 text-xs text-gray-500 dark:text-gray-400">
            {cleanupScope === 'all'
              ? '当前各网盘暂无已追踪的临时转存文件。'
              : activeMeta.usesTransferPlay
                ? `${activeMeta.label}当前暂无已追踪的临时转存文件，播放分享时按需转存的文件将在此统一追踪与清理。`
                : `${activeMeta.label}当前暂无已追踪的临时文件（默认优先免转存直连播放，如有临时转存记录将在此统一管理与清理）。`}
          </div>
        ) : (
          <div className="max-h-56 overflow-y-auto divide-y divide-gray-200/60 dark:divide-gray-800 rounded-xl border border-gray-200/60 dark:border-gray-800">
            {displayedFiles.map((f) => {
              const key = fileCompositeKey(f);
              const isSelected = batchMode && selectedKeys.has(key);
              const pMeta = PROVIDER_META_MAP.get(f.provider);
              const pBadgeCls =
                CLOUD_TYPE_COLORS[f.provider] ||
                'bg-gray-500/15 text-gray-600 dark:text-gray-300 border-gray-500/30';
              return (
                <div
                  key={key}
                  onClick={batchMode ? () => toggleSelect(key) : undefined}
                  className={`px-3 py-2 flex items-center justify-between gap-3 text-xs transition-colors ${
                    batchMode ? 'cursor-pointer' : ''
                  } ${isSelected ? 'bg-brand-500/12' : ''}`}
                >
                  {batchMode && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={deletingFiles}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleSelect(key)}
                      aria-label={`选择文件 ${f.fileName}`}
                      className="accent-brand-500 w-4 h-4 flex-shrink-0 cursor-pointer"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {cleanupScope === 'all' && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border flex-shrink-0 ${pBadgeCls}`}
                        >
                          {pMeta?.shortLabel || f.provider}
                        </span>
                      )}
                      <span className="font-medium truncate">{f.fileName}</span>
                    </div>
                    <div className="text-[10px] text-gray-400 truncate mt-0.5">
                      {f.folderPath || activeCleanup.savePath || '/PrismPlay_Temp'} ·{' '}
                      {formatBytes(f.size)} · 最近访问 {formatRelativeTime(f.lastAccessedAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={deletingFiles}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setDeletingFiles(true);
                      try {
                        await api.netdiskDeleteSavedFiles(f.provider, [f.savedFid]);
                        await loadAllSavedFiles();
                        showToast(`已删除 ${f.fileName}`, 'info');
                      } catch (err) {
                        showToast(getErrorMessage(err, '删除失败'), 'error');
                      } finally {
                        setDeletingFiles(false);
                      }
                    }}
                    className="p-1.5 rounded text-gray-400 hover:text-red-500 disabled:opacity-40"
                    title={`从${pMeta?.label || '网盘'}删除`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction === 'all'
            ? `清空${cleanupScope === 'all' ? '全部网盘' : activeMeta.label}临时转存文件`
            : `删除所选${cleanupScope === 'all' ? '' : activeMeta.label}临时文件`
        }
        description={
          confirmAction === 'all'
            ? `将删除已追踪的全部 ${displayedFiles.length} 个临时文件（约 ${formatBytes(displayedTotalBytes)}），确认继续？`
            : `将删除选中的 ${selectedFiles.length} 个临时文件（约 ${formatBytes(selectedBytes)}），确认继续？`
        }
        confirmLabel={confirmAction === 'all' ? '确认清空' : '确认删除'}
        variant="danger"
        loading={deletingFiles}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
};
