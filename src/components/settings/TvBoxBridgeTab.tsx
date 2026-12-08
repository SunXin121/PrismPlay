import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Flame,
  FolderGit2,
  KeyRound,
  Loader2,
  Radio,
  RefreshCw,
  Save,
  Server,
  Tv,
  XCircle,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type {
  AppSettings,
  TvBoxBridgeOverview,
  TvBoxBridgeSiteInfo,
  TvBoxCredentialsSnapshot,
} from '@/types';
import { SETTINGS_CARD_CLS, SETTINGS_INPUT_CLS, SETTINGS_LABEL_CLS } from './shared';

interface TvBoxBridgeTabProps {
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
}

export const TvBoxBridgeTab: React.FC<TvBoxBridgeTabProps> = ({ setDraft }) => {
  const { showToast, refreshSourceMeta } = useApp();

  const [overview, setOverview] = useState<TvBoxBridgeOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [token, setToken] = useState('');
  const [configUrl, setConfigUrl] = useState('');

  const [saving, setSaving] = useState(false);
  const [confirmDisableOpen, setConfirmDisableOpen] = useState(false);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [pickingDepotUrl, setPickingDepotUrl] = useState<string | null>(null);
  const [warmingSiteKey, setWarmingSiteKey] = useState<string | null>(null);
  const [syncingLives, setSyncingLives] = useState(false);
  const [siteFilter, setSiteFilter] = useState('');

  // Multi-select batch state for discovered sites
  const [batchMode, setBatchMode] = useState(false);
  const [selectedSiteKeys, setSelectedSiteKeys] = useState<Set<string>>(() => new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchWarmProgress, setBatchWarmProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [batchWeight, setBatchWeight] = useState('50');

  // Credentials passthrough panel (never stored locally)
  const [credsOpen, setCredsOpen] = useState(false);
  const [credSiteKey, setCredSiteKey] = useState('');
  const [credsLoading, setCredsLoading] = useState(false);
  const [credsStatus, setCredsStatus] = useState<TvBoxCredentialsSnapshot | null>(null);
  const [quarkCookie, setQuarkCookie] = useState('');
  const [ucCookie, setUcCookie] = useState('');
  const [aliToken, setAliToken] = useState('');
  const [biliCookie, setBiliCookie] = useState('');
  const [savingCred, setSavingCred] = useState<string | null>(null);

  const syncDraftConfig = useCallback(
    (ov: TvBoxBridgeOverview) => {
      setDraft((prev) => ({
        ...prev,
        sources: {
          ...prev.sources,
          tvboxBridge: ov.config,
        },
      }));
    },
    [setDraft]
  );

  const loadOverview = useCallback(
    async (probeRemote = true) => {
      if (!isTauriRuntime()) {
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const ov = await api.tvboxGetOverview(probeRemote);
        setOverview(ov);
        setEnabled(ov.config.enabled);
        setBaseUrl(ov.config.baseUrl || '');
        setToken(ov.config.token || '');
        setConfigUrl(ov.config.configUrl || '');
        syncDraftConfig(ov);
        if (!credSiteKey && ov.sites.length > 0) {
          const firstUsable = ov.sites.find((s) => !s.blocked && !s.unsupported) || ov.sites[0];
          setCredSiteKey(firstUsable.key);
        }
      } catch (e) {
        showToast(getErrorMessage(e, '获取 TVBox 桥接状态失败'), 'error');
      } finally {
        setLoading(false);
      }
    },
    [credSiteKey, showToast, syncDraftConfig]
  );

  useEffect(() => {
    void loadOverview(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commitSaveConfig = async (nextEnabled: boolean) => {
    setSaving(true);
    try {
      const ov = await api.tvboxSaveConfig({
        enabled: nextEnabled,
        baseUrl: baseUrl.trim(),
        token: token.trim(),
        configUrl: configUrl.trim(),
      });
      setOverview(ov);
      setEnabled(ov.config.enabled);
      setBaseUrl(ov.config.baseUrl || '');
      setToken(ov.config.token || '');
      setConfigUrl(ov.config.configUrl || '');
      syncDraftConfig(ov);
      await refreshSourceMeta();
      showToast(
        nextEnabled
          ? 'TVBox 桥接配置已保存并完成状态检测'
          : '已关闭 TVBox 桥接，并自动清理关联视频源、排序/置顶引用与 TVBox 直播源',
        'success'
      );
    } catch (e) {
      showToast(getErrorMessage(e, '保存 TVBox 桥接配置失败'), 'error');
    } finally {
      setSaving(false);
      setConfirmDisableOpen(false);
    }
  };

  const handleSaveClick = () => {
    const wasEnabled = Boolean(overview?.config.enabled);
    const hasAssociations =
      (overview?.sites.length ?? 0) > 0 || (overview?.syncedLiveCount ?? 0) > 0;
    if (wasEnabled && !enabled && hasAssociations) {
      setConfirmDisableOpen(true);
      return;
    }
    void commitSaveConfig(enabled);
  };

  const handleLoadConfig = async () => {
    const target = configUrl.trim();
    if (!target) {
      showToast('请先填写 TVBox 单仓或多仓配置 URL', 'error');
      return;
    }
    setLoadingConfig(true);
    try {
      // Save endpoint settings first if changed
      if (
        !overview?.config.enabled ||
        overview.config.baseUrl !== baseUrl.trim().replace(/\/+$/, '') ||
        overview.config.token !== token.trim()
      ) {
        await api.tvboxSaveConfig({
          enabled: true,
          baseUrl: baseUrl.trim(),
          token: token.trim(),
          configUrl: target,
        });
        setEnabled(true);
      }
      const res = await api.tvboxLoadConfig(target);
      await loadOverview(true);
      await refreshSourceMeta();
      if (res.kind === 'depot') {
        showToast(
          `识别为多仓订阅，共 ${res.entries.length} 个仓库，请在下方选择要启用的仓库`,
          'info'
        );
      } else {
        showToast(
          `已加载 TVBox 订阅：发现 ${res.siteCount} 个站点 · 同步直播 ${res.syncedLiveCount} 条${
            res.liveSyncError ? `（直播同步提示: ${res.liveSyncError}）` : ''
          }`,
          'success'
        );
      }
    } catch (e) {
      showToast(getErrorMessage(e, '加载 TVBox 订阅失败'), 'error');
    } finally {
      setLoadingConfig(false);
    }
  };

  const handlePickDepot = async (url: string, name: string) => {
    setPickingDepotUrl(url);
    try {
      const res = await api.tvboxPickDepot(url);
      await loadOverview(true);
      await refreshSourceMeta();
      if (res.kind === 'depot') {
        showToast(
          `「${name}」为嵌套多仓，包含 ${res.entries.length} 个子仓库，请继续选择`,
          'info'
        );
      } else {
        showToast(
          `已切换至仓库「${name}」：发现 ${res.siteCount} 个站点 · 同步直播 ${res.syncedLiveCount} 条`,
          'success'
        );
      }
    } catch (e) {
      showToast(getErrorMessage(e, `切换仓库「${name}」失败`), 'error');
    } finally {
      setPickingDepotUrl(null);
    }
  };

  const handleToggleSite = async (site: TvBoxBridgeSiteInfo) => {
    try {
      await api.sourcesToggleEnabled(`tvbox:${site.key}`, site.enabled);
      await loadOverview(false);
      await refreshSourceMeta();
    } catch (e) {
      showToast(getErrorMessage(e, '切换站点状态失败'), 'error');
    }
  };

  const handleUpdateSiteWeight = async (site: TvBoxBridgeSiteInfo, weight: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(weight)));
    try {
      await api.sourcesUpdateWeight(`tvbox:${site.key}`, clamped);
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              sites: prev.sites.map((s) =>
                s.key === site.key ? { ...s, weight: clamped } : s
              ),
            }
          : prev
      );
    } catch (e) {
      showToast(getErrorMessage(e, '更新权重失败'), 'error');
    }
  };

  const handleWarmSite = async (site: TvBoxBridgeSiteInfo) => {
    setWarmingSiteKey(site.key);
    try {
      const res = await api.tvboxLoadSite(site.key);
      if (res.ok) {
        showToast(`Spider「${site.name || site.key}」预热成功`, 'success');
      } else {
        showToast(`Spider 预热失败: ${res.error || '未知错误'}`, 'error');
      }
      await loadOverview(true);
    } catch (e) {
      showToast(getErrorMessage(e, '预热 Spider 失败'), 'error');
    } finally {
      setWarmingSiteKey(null);
    }
  };

  const handleSyncLives = async () => {
    setSyncingLives(true);
    try {
      const count = await api.tvboxSyncLives();
      await loadOverview(false);
      showToast(`已同步 ${count} 个 TVBox 直播源（不影响用户普通 IPTV）`, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '同步 TVBox 直播源失败'), 'error');
    } finally {
      setSyncingLives(false);
    }
  };

  const loadCredentials = useCallback(
    async (siteKey: string) => {
      if (!overview?.config.enabled) return;
      setCredsLoading(true);
      try {
        const snap = await api.tvboxGetCredentials(siteKey || undefined);
        setCredsStatus(snap);
      } catch (e) {
        showToast(getErrorMessage(e, '查询桥接凭据状态失败'), 'error');
      } finally {
        setCredsLoading(false);
      }
    },
    [overview?.config.enabled, showToast]
  );

  useEffect(() => {
    if (credsOpen && overview?.config.enabled) {
      void loadCredentials(credSiteKey);
    }
  }, [credsOpen, credSiteKey, overview?.config.enabled, loadCredentials]);

  const handlePushNetdiskCred = async (provider: 'quark' | 'uc' | 'ali') => {
    if (!credSiteKey) {
      showToast('请先选择目标 TVBox 站点', 'error');
      return;
    }
    setSavingCred(provider);
    try {
      if (provider === 'quark') {
        await api.tvboxSetNetdiskCredential({
          siteKey: credSiteKey,
          provider: 'quark',
          cookie: quarkCookie.trim(),
        });
        setQuarkCookie('');
      } else if (provider === 'uc') {
        await api.tvboxSetNetdiskCredential({
          siteKey: credSiteKey,
          provider: 'uc',
          cookie: ucCookie.trim(),
        });
        setUcCookie('');
      } else {
        await api.tvboxSetNetdiskCredential({
          siteKey: credSiteKey,
          provider: 'ali',
          token: aliToken.trim(),
        });
        setAliToken('');
      }
      await loadCredentials(credSiteKey);
      showToast(`已透传 ${provider.toUpperCase()} 凭据至桥接服务（本机未落库）`, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, `推送 ${provider} 凭据失败`), 'error');
    } finally {
      setSavingCred(null);
    }
  };

  const handlePushBiliCred = async () => {
    setSavingCred('bili');
    try {
      const res = await api.tvboxSetBiliCredential(biliCookie.trim());
      setBiliCookie('');
      await loadCredentials(credSiteKey);
      showToast(
        res.configured
          ? '已透传 B 站 Cookie 至桥接服务（本机未落库）'
          : '已清空桥接端 B 站 Cookie',
        'success'
      );
    } catch (e) {
      showToast(getErrorMessage(e, '推送 B 站 Cookie 失败'), 'error');
    } finally {
      setSavingCred(null);
    }
  };

  const filteredSites = useMemo(() => {
    const list = overview?.sites ?? [];
    const q = siteFilter.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.key.toLowerCase().includes(q) ||
        (s.engine || '').toLowerCase().includes(q) ||
        s.api.toLowerCase().includes(q)
    );
  }, [overview?.sites, siteFilter]);

  const selectableSiteKeys = useMemo(
    () =>
      filteredSites
        .filter((s) => !s.blocked && !s.isLocal && !s.unsupported)
        .map((s) => s.key),
    [filteredSites]
  );

  useEffect(() => {
    if (selectedSiteKeys.size === 0) return;
    const valid = new Set(selectableSiteKeys);
    setSelectedSiteKeys((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (valid.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [selectableSiteKeys, selectedSiteKeys.size]);

  const selectedKeysList = useMemo(
    () => selectableSiteKeys.filter((k) => selectedSiteKeys.has(k)),
    [selectableSiteKeys, selectedSiteKeys]
  );
  const allSelectableSelected =
    selectableSiteKeys.length > 0 && selectableSiteKeys.every((k) => selectedSiteKeys.has(k));

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedSiteKeys(new Set());
  }, []);

  const toggleSiteKey = useCallback((key: string) => {
    setSelectedSiteKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    setSelectedSiteKeys(allSelectableSelected ? new Set() : new Set(selectableSiteKeys));
  }, [allSelectableSelected, selectableSiteKeys]);

  const handleInvertSelection = useCallback(() => {
    setSelectedSiteKeys((prev) => {
      const next = new Set<string>();
      for (const k of selectableSiteKeys) {
        if (!prev.has(k)) next.add(k);
      }
      return next;
    });
  }, [selectableSiteKeys]);

  const handleBatchSetDisabled = async (disabled: boolean) => {
    if (selectedKeysList.length === 0) return;
    setBatchBusy(true);
    try {
      const affected = await api.sourcesSetDisabledBatch(
        selectedKeysList.map((k) => `tvbox:${k}`),
        disabled
      );
      await loadOverview(false);
      await refreshSourceMeta();
      setSelectedSiteKeys(new Set());
      showToast(`已${disabled ? '禁用' : '启用'} ${affected} 个 TVBox 站点`, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, `批量${disabled ? '禁用' : '启用'}站点失败`), 'error');
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchWarmSites = async () => {
    if (selectedKeysList.length === 0) return;
    setBatchBusy(true);
    setBatchWarmProgress({ completed: 0, total: selectedKeysList.length });
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (let i = 0; i < selectedKeysList.length; i += 1) {
        const key = selectedKeysList[i];
        setWarmingSiteKey(key);
        try {
          const res = await api.tvboxLoadSite(key);
          if (res.ok) succeeded.push(key);
          else failed += 1;
        } catch {
          failed += 1;
        }
        setBatchWarmProgress({ completed: i + 1, total: selectedKeysList.length });
      }
      await loadOverview(true);
      if (succeeded.length > 0) {
        const okSet = new Set(succeeded);
        setSelectedSiteKeys((prev) => new Set([...prev].filter((k) => !okSet.has(k))));
      }
      showToast(
        `Spider 批量预热完成：成功 ${succeeded.length} 个${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (succeeded.length > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setWarmingSiteKey(null);
      setBatchWarmProgress(null);
      setBatchBusy(false);
    }
  };

  const handleBatchApplyWeight = async () => {
    if (selectedKeysList.length === 0) return;
    const clamped = Math.max(0, Math.min(100, Math.round(Number(batchWeight) || 0)));
    setBatchWeight(String(clamped));
    setBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const key of selectedKeysList) {
        try {
          await api.sourcesUpdateWeight(`tvbox:${key}`, clamped);
          succeeded.push(key);
        } catch {
          failed += 1;
        }
      }
      await loadOverview(false);
      if (succeeded.length > 0) {
        const okSet = new Set(succeeded);
        setSelectedSiteKeys((prev) => new Set([...prev].filter((k) => !okSet.has(k))));
      }
      showToast(
        `批量设置权重为 ${clamped}：成功 ${succeeded.length} 个${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (succeeded.length > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const blockedCount = useMemo(
    () => (overview?.sites ?? []).filter((s) => s.blocked || s.isLocal).length,
    [overview?.sites]
  );

  const depotEntries = overview?.config.depot?.entries ?? [];

  if (loading && !overview) {
    return (
      <div className={`${SETTINGS_CARD_CLS} py-12 flex items-center justify-center gap-2 text-xs text-gray-400`}>
        <Loader2 className="w-4 h-4 animate-spin" />
        检测 TVBox 桥接服务...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Bridge Connection Card */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <div className="flex items-center gap-2">
              <Tv className="w-4 h-4 text-brand-500" />
              <h3 className="text-sm sm:text-base font-bold">TVBox 桥接</h3>
              {overview?.status ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-3 h-3" />
                  已连接 v{overview.status.version}
                </span>
              ) : overview?.config.enabled ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-500/15 text-red-600 dark:text-red-300">
                  <XCircle className="w-3 h-3" />
                  未连接
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full text-[10px] bg-gray-200 dark:bg-gray-800 text-gray-500">
                  未启用
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadOverview(true)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新状态
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveClick}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50 shadow-sm"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              保存连接配置
            </button>
          </div>
        </div>

        <label className="flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50 cursor-pointer">
          <span className="text-xs font-semibold">启用 TVBox 桥接</span>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="accent-brand-500 w-4 h-4"
          />
        </label>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className={SETTINGS_LABEL_CLS}>桥接服务地址 (baseUrl)</label>
            <input
              type="text"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="例如: http://127.0.0.1:7788"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>Bearer Token（可选）</label>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="若桥接开启鉴权则填写"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
          </div>
        </div>

        {/* Status Bar */}
        {(overview?.status || overview?.statusError) && (
          <div className="rounded-xl p-3 bg-gray-50 dark:bg-gray-800/50 border border-gray-200/70 dark:border-gray-700/60 text-xs space-y-2">
            {overview.statusError ? (
              <div className="flex items-center gap-2 text-red-500">
                <AlertTriangle className="w-4 h-4 flex-shrink-0" />
                <span className="break-all">连接错误：{overview.statusError}</span>
              </div>
            ) : (
              overview.status && (
                <div className="flex items-center gap-3 flex-wrap text-gray-600 dark:text-gray-300">
                  <span className="inline-flex items-center gap-1">
                    <Server className="w-3.5 h-3.5 text-brand-500" />
                    版本 <strong className="font-mono">{overview.status.version}</strong>
                  </span>
                  <span>
                    鉴权：<strong>{overview.status.auth ? '已开启' : '未开启'}</strong>
                  </span>
                  <span>
                    订阅状态：
                    <strong className={overview.status.configLoaded ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-500'}>
                      {overview.status.configLoaded ? '已加载' : '未加载'}
                    </strong>
                  </span>
                  <span>
                    站点数：<strong className="font-mono">{overview.sites.length}</strong>
                  </span>
                  {blockedCount > 0 && (
                    <span className="text-amber-600 dark:text-amber-400">
                      已自动屏蔽本地源 <strong className="font-mono">{blockedCount}</strong>
                    </span>
                  )}
                  <span>
                    已同步直播：<strong className="font-mono">{overview.syncedLiveCount}</strong>
                  </span>
                  {overview.status.companion && (
                    <span className="inline-flex items-center gap-1">
                      Companion：
                      <strong
                        className={
                          overview.status.companion.running
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-gray-400'
                        }
                      >
                        {overview.status.companion.running
                          ? `运行中 (:${overview.status.companion.port})`
                          : '未运行'}
                      </strong>
                    </span>
                  )}
                </div>
              )
            )}
          </div>
        )}
      </div>

      {/* Config / Multi-Repo Depot Card */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <FolderGit2 className="w-4 h-4 text-brand-500" />
            <h4 className="text-sm font-bold">单仓 / 多仓 (Depot) 订阅配置</h4>
          </div>
          {overview?.activeConfigUrl && (
            <button
              type="button"
              disabled={syncingLives}
              onClick={() => void handleSyncLives()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-50"
            >
              {syncingLives ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Radio className="w-3.5 h-3.5 text-brand-500" />
              )}
              重新同步直播源 ({overview.syncedLiveCount})
            </button>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={configUrl}
            onChange={(e) => setConfigUrl(e.target.value)}
            placeholder="输入 TVBox 单仓 JSON 或多仓 Depot 订阅 URL..."
            className={`${SETTINGS_INPUT_CLS} font-mono text-xs flex-1`}
          />
          <button
            type="button"
            disabled={loadingConfig || !baseUrl.trim()}
            onClick={() => void handleLoadConfig()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50 whitespace-nowrap"
          >
            {loadingConfig ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CloudDownload className="w-3.5 h-3.5" />
            )}
            加载 / 更新配置
          </button>
        </div>

        {overview?.activeConfigUrl && (
          <div className="text-[11px] text-gray-500 dark:text-gray-400 break-all">
            当前生效配置：<code className="font-mono text-brand-600 dark:text-brand-400">{overview.activeConfigUrl}</code>
          </div>
        )}

        {/* Depot Selector */}
        {depotEntries.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-gray-200/70 dark:border-gray-800">
            <div className="text-xs font-semibold text-gray-700 dark:text-gray-300">
              多仓列表（共 {depotEntries.length} 个仓库，支持嵌套多仓）
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {depotEntries.map((entry) => {
                const isSelected = overview?.config.selectedDepotUrl === entry.url;
                const isPicking = pickingDepotUrl === entry.url;
                return (
                  <button
                    key={entry.url}
                    type="button"
                    disabled={Boolean(pickingDepotUrl)}
                    onClick={() => void handlePickDepot(entry.url, entry.name || entry.url)}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      isSelected
                        ? 'bg-brand-500/12 border-brand-500/40 ring-1 ring-brand-500/30'
                        : 'bg-gray-50 dark:bg-gray-800/50 border-gray-200/70 dark:border-gray-700/60 hover:border-brand-500/40'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate text-gray-900 dark:text-gray-100">
                        {entry.name || '未命名仓库'}
                      </span>
                      {isPicking ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-500 flex-shrink-0" />
                      ) : isSelected ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-brand-500 flex-shrink-0" />
                      ) : null}
                    </div>
                    <div className="text-[10px] font-mono text-gray-400 truncate mt-1">
                      {entry.url}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Discovered Sites List */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="text-sm font-bold">
            已发现站点 ({filteredSites.length} / {overview?.sites.length ?? 0})
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={(overview?.sites.length ?? 0) === 0 && !batchMode}
              onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors disabled:opacity-45 ${
                batchMode
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>{batchMode ? '退出批量' : '批量操作'}</span>
            </button>
            <input
              type="text"
              value={siteFilter}
              onChange={(e) => setSiteFilter(e.target.value)}
              placeholder="过滤站点名称 / key / engine..."
              className="px-3 py-1.5 rounded-xl text-xs bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500 w-56"
            />
          </div>
        </div>

        {batchMode && (
          <BatchActionBar
            selectedCount={selectedKeysList.length}
            totalCount={selectableSiteKeys.length}
            allSelected={allSelectableSelected}
            onToggleSelectAll={handleToggleSelectAll}
            onInvertSelection={handleInvertSelection}
            onClearSelection={() => setSelectedSiteKeys(new Set())}
            onExit={exitBatchMode}
            busy={batchBusy}
            hint={
              filteredSites.length > selectableSiteKeys.length
                ? `已排除 ${filteredSites.length - selectableSiteKeys.length} 个屏蔽/不支持站点`
                : undefined
            }
          >
            <button
              type="button"
              disabled={batchBusy || selectedKeysList.length === 0}
              onClick={() => void handleBatchSetDisabled(false)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-45 transition-colors"
            >
              启用
            </button>
            <button
              type="button"
              disabled={batchBusy || selectedKeysList.length === 0}
              onClick={() => void handleBatchSetDisabled(true)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
            >
              禁用
            </button>
            <button
              type="button"
              disabled={batchBusy || selectedKeysList.length === 0}
              onClick={() => void handleBatchWarmSites()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-amber-600 hover:bg-amber-500 text-white disabled:opacity-45 transition-colors"
            >
              {batchWarmProgress ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Flame className="w-3 h-3" />
              )}
              <span>
                {batchWarmProgress
                  ? `预热中 ${batchWarmProgress.completed}/${batchWarmProgress.total}`
                  : '预热所选'}
              </span>
            </button>
            <div className="inline-flex items-center gap-1 pl-1">
              <span className="text-[11px] text-gray-500 dark:text-gray-400">权重</span>
              <input
                type="number"
                min={0}
                max={100}
                disabled={batchBusy}
                value={batchWeight}
                onChange={(e) => setBatchWeight(e.target.value)}
                aria-label="批量权重"
                className="w-14 px-1.5 py-1 rounded-lg text-xs text-center font-mono bg-white/90 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:opacity-45"
              />
              <button
                type="button"
                disabled={batchBusy || selectedKeysList.length === 0}
                onClick={() => void handleBatchApplyWeight()}
                className="px-2 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
              >
                应用
              </button>
            </div>
          </BatchActionBar>
        )}

        {(overview?.sites.length ?? 0) === 0 ? (
          <div className="py-8 text-center text-xs text-gray-400 rounded-xl border border-dashed border-gray-300 dark:border-gray-700">
            尚未加载 TVBox 站点。请先配置桥接地址并加载单仓或多仓订阅。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="text-[11px] text-gray-500 dark:text-gray-400 border-b border-gray-200 dark:border-gray-800">
                <tr>
                  {batchMode && (
                    <th className="py-2 pr-2 w-8">
                      <input
                        type="checkbox"
                        checked={allSelectableSelected}
                        disabled={batchBusy || selectableSiteKeys.length === 0}
                        onChange={handleToggleSelectAll}
                        aria-label="全选当前可用站点"
                        className="accent-brand-500 w-4 h-4 cursor-pointer"
                      />
                    </th>
                  )}
                  <th className="py-2 pr-3 font-semibold">站点</th>
                  <th className="py-2 px-2 font-semibold">引擎 / 类型</th>
                  <th className="py-2 px-2 font-semibold">状态</th>
                  <th className="py-2 px-2 font-semibold w-24">权重</th>
                  <th className="py-2 pl-2 font-semibold text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800/80">
                {filteredSites.map((site) => {
                  const isBlocked = site.blocked || site.isLocal;
                  const selectable = !isBlocked && !site.unsupported;
                  const isSelected = batchMode && selectable && selectedSiteKeys.has(site.key);
                  return (
                    <tr
                      key={site.key}
                      onClick={batchMode && selectable ? () => toggleSiteKey(site.key) : undefined}
                      className={`${
                        isBlocked || site.unsupported ? 'opacity-60' : ''
                      } ${batchMode && selectable ? 'cursor-pointer' : ''} ${
                        isSelected ? 'bg-brand-500/8' : ''
                      }`}
                    >
                      {batchMode && (
                        <td className="py-2.5 pr-2" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={batchBusy || !selectable}
                            onChange={() => toggleSiteKey(site.key)}
                            aria-label={`选择站点 ${site.name || site.key}`}
                            className="accent-brand-500 w-4 h-4 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                          />
                        </td>
                      )}
                      <td className="py-2.5 pr-3">
                        <div className="font-semibold text-gray-900 dark:text-gray-100">
                          {site.name || site.key}
                        </div>
                        <div className="text-[10px] font-mono text-gray-400 truncate max-w-[260px]">
                          tvbox:{site.key}
                          {site.api ? ` · ${site.api}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap">
                        <span className="px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 font-mono text-[10px]">
                          {site.engine || `type:${site.type}`}
                        </span>
                        {site.searchable === 0 && (
                          <span className="ml-1 px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-600 dark:text-amber-300 text-[10px]">
                            不可搜
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-2 whitespace-nowrap">
                        {isBlocked ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/15 text-red-600 dark:text-red-300 text-[10px]">
                            <Ban className="w-3 h-3" />
                            本地源已屏蔽
                          </span>
                        ) : site.unsupported ? (
                          <span className="px-1.5 py-0.5 rounded bg-gray-200 dark:bg-gray-700 text-gray-500 text-[10px]">
                            暂不支持
                          </span>
                        ) : site.loaded ? (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px]">
                            Spider 已就绪
                          </span>
                        ) : (
                          <span className="text-gray-400 text-[10px]">按需加载</span>
                        )}
                      </td>
                      <td className="py-2.5 px-2" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          disabled={isBlocked || Boolean(site.unsupported)}
                          value={site.weight}
                          onChange={(e) =>
                            void handleUpdateSiteWeight(site, Number(e.target.value) || 0)
                          }
                          className="w-16 px-2 py-1 rounded-lg font-mono text-xs bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 disabled:opacity-40"
                        />
                      </td>
                      <td
                        className="py-2.5 pl-2 text-right whitespace-nowrap space-x-1.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {!isBlocked && !site.unsupported && (
                          <>
                            <button
                              type="button"
                              disabled={warmingSiteKey === site.key}
                              onClick={() => void handleWarmSite(site)}
                              title="预热 Spider"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-40"
                            >
                              {warmingSiteKey === site.key ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Flame className="w-3 h-3 text-amber-500" />
                              )}
                              预热
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleSite(site)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                                site.enabled
                                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 hover:bg-brand-500/25'
                                  : 'bg-gray-200 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-300 dark:hover:bg-gray-600'
                              }`}
                            >
                              {site.enabled ? '已启用' : '已禁用'}
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Collapsible Credentials Passthrough */}
      <div className={SETTINGS_CARD_CLS}>
        <button
          type="button"
          onClick={() => setCredsOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-2 text-left"
        >
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-brand-500" />
            <span className="text-sm font-bold">网盘与 B 站凭据透传</span>
          </div>
          {credsOpen ? (
            <ChevronUp className="w-4 h-4 text-gray-400" />
          ) : (
            <ChevronDown className="w-4 h-4 text-gray-400" />
          )}
        </button>

        {credsOpen && (
          <div className="space-y-4 pt-3 border-t border-gray-200/70 dark:border-gray-800">
            {!overview?.config.enabled ? (
              <div className="text-xs text-amber-600 dark:text-amber-400">
                请先启用并保存 TVBox 桥接服务后再透传凭据。
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 flex-wrap">
                  <label className="text-xs font-semibold text-gray-600 dark:text-gray-300">
                    目标站点：
                  </label>
                  <Select
                    size="sm"
                    fullWidth={false}
                    value={credSiteKey}
                    onChange={(v) => setCredSiteKey(v)}
                    className="min-w-[180px]"
                    options={(overview.sites || [])
                      .filter((s) => !s.blocked)
                      .map((s) => ({
                        value: s.key,
                        label: `${s.name || s.key} (${s.key})`,
                      }))}
                  />
                  <button
                    type="button"
                    disabled={credsLoading}
                    onClick={() => void loadCredentials(credSiteKey)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
                  >
                    <RefreshCw className={`w-3 h-3 ${credsLoading ? 'animate-spin' : ''}`} />
                    检查状态
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Quark */}
                  <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/50 border border-gray-200/70 dark:border-gray-700/60 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">夸克网盘 Cookie (quark)</span>
                      <span
                        className={
                          credsStatus?.netdisk?.quark?.configured
                            ? 'text-emerald-600 dark:text-emerald-400 text-[11px]'
                            : 'text-gray-400 text-[11px]'
                        }
                      >
                        {credsStatus?.netdisk?.quark?.configured ? '桥接已配置' : '未配置'}
                      </span>
                    </div>
                    <input
                      type="password"
                      value={quarkCookie}
                      onChange={(e) => setQuarkCookie(e.target.value)}
                      placeholder="粘贴 Cookie（留空提交则清空）"
                      className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                    />
                    <button
                      type="button"
                      disabled={savingCred === 'quark'}
                      onClick={() => void handlePushNetdiskCred('quark')}
                      className="px-3 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
                    >
                      {savingCred === 'quark' ? '透传中...' : '推送 Quark Cookie'}
                    </button>
                  </div>

                  {/* UC */}
                  <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/50 border border-gray-200/70 dark:border-gray-700/60 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">UC 网盘 Cookie (uc)</span>
                      <span
                        className={
                          credsStatus?.netdisk?.uc?.configured
                            ? 'text-emerald-600 dark:text-emerald-400 text-[11px]'
                            : 'text-gray-400 text-[11px]'
                        }
                      >
                        {credsStatus?.netdisk?.uc?.configured ? '桥接已配置' : '未配置'}
                      </span>
                    </div>
                    <input
                      type="password"
                      value={ucCookie}
                      onChange={(e) => setUcCookie(e.target.value)}
                      placeholder="粘贴 Cookie（留空提交则清空）"
                      className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                    />
                    <button
                      type="button"
                      disabled={savingCred === 'uc'}
                      onClick={() => void handlePushNetdiskCred('uc')}
                      className="px-3 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
                    >
                      {savingCred === 'uc' ? '透传中...' : '推送 UC Cookie'}
                    </button>
                  </div>

                  {/* Ali */}
                  <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/50 border border-gray-200/70 dark:border-gray-700/60 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">阿里云盘 refresh_token (ali)</span>
                      <span
                        className={
                          credsStatus?.netdisk?.ali?.configured
                            ? 'text-emerald-600 dark:text-emerald-400 text-[11px]'
                            : 'text-gray-400 text-[11px]'
                        }
                      >
                        {credsStatus?.netdisk?.ali?.configured ? '桥接已配置' : '未配置'}
                      </span>
                    </div>
                    <input
                      type="password"
                      value={aliToken}
                      onChange={(e) => setAliToken(e.target.value)}
                      placeholder="粘贴 32 位 refresh_token"
                      className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                    />
                    <button
                      type="button"
                      disabled={savingCred === 'ali'}
                      onClick={() => void handlePushNetdiskCred('ali')}
                      className="px-3 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
                    >
                      {savingCred === 'ali' ? '透传中...' : '推送 Ali Token'}
                    </button>
                  </div>

                  {/* Bili */}
                  <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/50 border border-gray-200/70 dark:border-gray-700/60 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold">B 站全局 Cookie (bilibili)</span>
                      <span
                        className={
                          credsStatus?.bili?.configured
                            ? 'text-emerald-600 dark:text-emerald-400 text-[11px]'
                            : 'text-gray-400 text-[11px]'
                        }
                      >
                        {credsStatus?.bili?.configured ? '桥接已配置' : '未配置'}
                      </span>
                    </div>
                    <input
                      type="password"
                      value={biliCookie}
                      onChange={(e) => setBiliCookie(e.target.value)}
                      placeholder="粘贴 SESSDATA=... Cookie"
                      className={`${SETTINGS_INPUT_CLS} font-mono text-xs py-1.5`}
                    />
                    <button
                      type="button"
                      disabled={savingCred === 'bili'}
                      onClick={() => void handlePushBiliCred()}
                      className="px-3 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
                    >
                      {savingCred === 'bili' ? '透传中...' : '推送 B 站 Cookie'}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Disable Confirmation */}
      <ConfirmDialog
        open={confirmDisableOpen}
        title="关闭 TVBox 桥接并清理关联源？"
        description="关闭后将自动移除所有已同步的 TVBox 视频源、排序/置顶引用以及 TVBox 直播源（不会删除你手动添加的普通 IPTV 直播源）。"
        confirmLabel="关闭并清理"
        variant="warning"
        loading={saving}
        onConfirm={() => commitSaveConfig(false)}
        onCancel={() => setConfirmDisableOpen(false)}
      />
    </div>
  );
};
