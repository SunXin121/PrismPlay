import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  Download,
  Edit3,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Trash2,
  Video,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { IptvSourceRecord, WebLiveSourceRecord } from '@/types';
import {
  SETTINGS_CARD_CLS,
  SETTINGS_INPUT_CLS,
  SETTINGS_LABEL_CLS,
  type SettingsSectionProps,
} from './shared';

const EMPTY_IPTV: IptvSourceRecord = {
  key: '',
  name: '',
  url: '',
  epgUrl: '',
  ua: '',
  proxyMode: 'm3u8-only',
  allowHttp: true,
  cfEnhance: false,
  enabled: true,
  from: 'custom',
  channelCount: 0,
  tvboxChannelsJson: null,
  lastRefreshAt: null,
  lastError: '',
  updatedAt: 0,
};

const EMPTY_WEBLIVE: WebLiveSourceRecord = {
  id: '',
  platform: 'bilibili',
  roomId: '',
  name: '',
  category: '游戏',
  avatar: '',
  enabled: true,
  sortOrder: 0,
  createdAt: 0,
  updatedAt: 0,
};

/** Phase 5 (T5.1 ~ T5.5): IPTV M3U/TXT/EPG sources + TVBox live import + WebLive room manager. */
export const LiveSettingsSection: React.FC<SettingsSectionProps> = ({ draft, setDraft }) => {
  const { showToast, navigate } = useApp();
  const [iptvList, setIptvList] = useState<IptvSourceRecord[]>([]);
  const [webList, setWebList] = useState<WebLiveSourceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshingKey, setRefreshingKey] = useState<string | null>(null);
  const [iptvForm, setIptvForm] = useState<IptvSourceRecord | null>(null);
  const [webForm, setWebForm] = useState<WebLiveSourceRecord | null>(null);
  const [deleteIptv, setDeleteIptv] = useState<IptvSourceRecord | null>(null);
  const [deleteWeb, setDeleteWeb] = useState<WebLiveSourceRecord | null>(null);
  const [togglingIptvKey, setTogglingIptvKey] = useState<string | null>(null);

  // IPTV multi-select batch state
  const [iptvBatchMode, setIptvBatchMode] = useState(false);
  const [selectedIptvKeys, setSelectedIptvKeys] = useState<Set<string>>(() => new Set());
  const [iptvBatchBusy, setIptvBatchBusy] = useState(false);
  const [iptvRefreshProgress, setIptvRefreshProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [confirmBatchDeleteIptv, setConfirmBatchDeleteIptv] = useState(false);

  // WebLive multi-select batch state
  const [webBatchMode, setWebBatchMode] = useState(false);
  const [selectedWebIds, setSelectedWebIds] = useState<Set<string>>(() => new Set());
  const [webBatchBusy, setWebBatchBusy] = useState(false);
  const [confirmBatchDeleteWeb, setConfirmBatchDeleteWeb] = useState(false);

  const loadAll = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    try {
      const [isrc, wsrc] = await Promise.all([api.iptvListSources(), api.webLiveListSources()]);
      setIptvList(isrc);
      setWebList(wsrc);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveIptv = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!iptvForm) return;
    try {
      const saved = await api.iptvSaveSource(iptvForm);
      setIptvForm(null);
      await loadAll();
      showToast(`已保存直播源「${saved.name}」`, 'success');
    } catch (err) {
      showToast(getErrorMessage(err, '保存直播源失败'), 'error');
    }
  };

  const handleSaveWeb = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!webForm) return;
    try {
      const saved = await api.webLiveSaveSource(webForm);
      setWebForm(null);
      await loadAll();
      showToast(`已保存直播间「${saved.name}」`, 'success');
    } catch (err) {
      showToast(getErrorMessage(err, '保存直播间失败'), 'error');
    }
  };

  const handleToggleIptvEnabled = async (src: IptvSourceRecord) => {
    setTogglingIptvKey(src.key);
    try {
      const nextEnabled = !src.enabled;
      const saved = await api.iptvSaveSource({ ...src, enabled: nextEnabled });
      setIptvList((prev) => prev.map((item) => (item.key === saved.key ? saved : item)));
      showToast(`直播源「${saved.name}」已${saved.enabled ? '启用' : '禁用'}`, 'info');
    } catch (err) {
      showToast(getErrorMessage(err, '切换直播源状态失败'), 'error');
    } finally {
      setTogglingIptvKey(null);
    }
  };

  // IPTV batch selection helpers
  const iptvKeys = useMemo(() => iptvList.map((s) => s.key), [iptvList]);

  useEffect(() => {
    if (selectedIptvKeys.size === 0) return;
    const valid = new Set(iptvKeys);
    setSelectedIptvKeys((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (valid.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [iptvKeys, selectedIptvKeys.size]);

  const selectedIptvItems = useMemo(
    () => iptvList.filter((s) => selectedIptvKeys.has(s.key)),
    [iptvList, selectedIptvKeys]
  );
  const allIptvSelected =
    iptvKeys.length > 0 && iptvKeys.every((k) => selectedIptvKeys.has(k));

  const exitIptvBatchMode = useCallback(() => {
    setIptvBatchMode(false);
    setSelectedIptvKeys(new Set());
  }, []);

  const toggleIptvKey = useCallback((key: string) => {
    setSelectedIptvKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleToggleSelectAllIptv = useCallback(() => {
    setSelectedIptvKeys(allIptvSelected ? new Set() : new Set(iptvKeys));
  }, [allIptvSelected, iptvKeys]);

  const handleInvertSelectIptv = useCallback(() => {
    setSelectedIptvKeys((prev) => {
      const next = new Set<string>();
      for (const k of iptvKeys) {
        if (!prev.has(k)) next.add(k);
      }
      return next;
    });
  }, [iptvKeys]);

  const handleBatchIptvSetEnabled = async (targetEnabled: boolean) => {
    if (selectedIptvItems.length === 0) return;
    const toUpdate = selectedIptvItems.filter((s) => s.enabled !== targetEnabled);
    const alreadyKeys = selectedIptvItems
      .filter((s) => s.enabled === targetEnabled)
      .map((s) => s.key);
    const verb = targetEnabled ? '启用' : '禁用';
    if (toUpdate.length === 0) {
      setSelectedIptvKeys(new Set());
      showToast(`所选 ${selectedIptvItems.length} 个直播源已全部${verb}`, 'info');
      return;
    }
    setIptvBatchBusy(true);
    const succeeded: string[] = [...alreadyKeys];
    let updatedCount = 0;
    let failed = 0;
    try {
      for (const src of toUpdate) {
        try {
          await api.iptvSaveSource({ ...src, enabled: targetEnabled });
          succeeded.push(src.key);
          updatedCount += 1;
        } catch {
          failed += 1;
        }
      }
      await loadAll();
      const okSet = new Set(succeeded);
      setSelectedIptvKeys((prev) => new Set([...prev].filter((k) => !okSet.has(k))));
      const alreadyNote = alreadyKeys.length > 0 ? `（${alreadyKeys.length} 个原本已${verb}）` : '';
      showToast(
        `批量${verb}直播源：成功 ${updatedCount} 个${alreadyNote}${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (updatedCount > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setIptvBatchBusy(false);
    }
  };

  const handleBatchIptvRefresh = async () => {
    if (selectedIptvItems.length === 0) return;
    setIptvBatchBusy(true);
    setIptvRefreshProgress({ completed: 0, total: selectedIptvItems.length });
    const succeeded: string[] = [];
    let failed = 0;
    let totalChannels = 0;
    try {
      for (let i = 0; i < selectedIptvItems.length; i += 1) {
        const src = selectedIptvItems[i];
        setRefreshingKey(src.key);
        try {
          const res = await api.iptvRefreshSource(src.key);
          succeeded.push(src.key);
          totalChannels += res.channels.length;
        } catch {
          failed += 1;
        }
        setIptvRefreshProgress({ completed: i + 1, total: selectedIptvItems.length });
      }
      await loadAll();
      if (succeeded.length > 0) {
        const okSet = new Set(succeeded);
        setSelectedIptvKeys((prev) => new Set([...prev].filter((k) => !okSet.has(k))));
      }
      showToast(
        `批量刷新完成：成功 ${succeeded.length} 个（共 ${totalChannels} 频道）${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (succeeded.length > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setRefreshingKey(null);
      setIptvRefreshProgress(null);
      setIptvBatchBusy(false);
    }
  };

  const handleConfirmBatchDeleteIptv = async () => {
    const keys = selectedIptvItems.map((s) => s.key);
    if (keys.length === 0) {
      setConfirmBatchDeleteIptv(false);
      return;
    }
    setIptvBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const key of keys) {
        try {
          await api.iptvDeleteSource(key);
          succeeded.push(key);
        } catch {
          failed += 1;
        }
      }
      setConfirmBatchDeleteIptv(false);
      await loadAll();
      if (succeeded.length > 0) {
        const okSet = new Set(succeeded);
        setSelectedIptvKeys((prev) => new Set([...prev].filter((k) => !okSet.has(k))));
      }
      showToast(
        `批量删除直播源完成：成功 ${succeeded.length} 个${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (succeeded.length > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setIptvBatchBusy(false);
    }
  };

  // WebLive batch selection helpers
  const webIds = useMemo(() => webList.map((r) => r.id), [webList]);

  useEffect(() => {
    if (selectedWebIds.size === 0) return;
    const valid = new Set(webIds);
    setSelectedWebIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [webIds, selectedWebIds.size]);

  const selectedWebItems = useMemo(
    () => webList.filter((r) => selectedWebIds.has(r.id)),
    [webList, selectedWebIds]
  );
  const allWebSelected =
    webIds.length > 0 && webIds.every((id) => selectedWebIds.has(id));

  const exitWebBatchMode = useCallback(() => {
    setWebBatchMode(false);
    setSelectedWebIds(new Set());
  }, []);

  const toggleWebId = useCallback((id: string) => {
    setSelectedWebIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleToggleSelectAllWeb = useCallback(() => {
    setSelectedWebIds(allWebSelected ? new Set() : new Set(webIds));
  }, [allWebSelected, webIds]);

  const handleInvertSelectWeb = useCallback(() => {
    setSelectedWebIds((prev) => {
      const next = new Set<string>();
      for (const id of webIds) {
        if (!prev.has(id)) next.add(id);
      }
      return next;
    });
  }, [webIds]);

  const handleBatchWebSetEnabled = async (targetEnabled: boolean) => {
    if (selectedWebItems.length === 0) return;
    const toUpdate = selectedWebItems.filter((r) => r.enabled !== targetEnabled);
    const alreadyIds = selectedWebItems
      .filter((r) => r.enabled === targetEnabled)
      .map((r) => r.id);
    const verb = targetEnabled ? '启用' : '禁用';
    if (toUpdate.length === 0) {
      setSelectedWebIds(new Set());
      showToast(`所选 ${selectedWebItems.length} 个直播间已全部${verb}`, 'info');
      return;
    }
    setWebBatchBusy(true);
    const succeeded: string[] = [...alreadyIds];
    let updatedCount = 0;
    let failed = 0;
    try {
      for (const room of toUpdate) {
        try {
          await api.webLiveSaveSource({ ...room, enabled: targetEnabled });
          succeeded.push(room.id);
          updatedCount += 1;
        } catch {
          failed += 1;
        }
      }
      await loadAll();
      const okSet = new Set(succeeded);
      setSelectedWebIds((prev) => new Set([...prev].filter((id) => !okSet.has(id))));
      const alreadyNote = alreadyIds.length > 0 ? `（${alreadyIds.length} 个原本已${verb}）` : '';
      showToast(
        `批量${verb}直播间：成功 ${updatedCount} 个${alreadyNote}${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (updatedCount > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setWebBatchBusy(false);
    }
  };

  const handleConfirmBatchDeleteWeb = async () => {
    const ids = selectedWebItems.map((r) => r.id);
    if (ids.length === 0) {
      setConfirmBatchDeleteWeb(false);
      return;
    }
    setWebBatchBusy(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const id of ids) {
        try {
          await api.webLiveDeleteSource(id);
          succeeded.push(id);
        } catch {
          failed += 1;
        }
      }
      setConfirmBatchDeleteWeb(false);
      await loadAll();
      if (succeeded.length > 0) {
        const okSet = new Set(succeeded);
        setSelectedWebIds((prev) => new Set([...prev].filter((id) => !okSet.has(id))));
      }
      showToast(
        `批量删除直播间完成：成功 ${succeeded.length} 个${failed > 0 ? `，失败 ${failed} 个` : ''}`,
        failed > 0 ? (succeeded.length > 0 ? 'info' : 'error') : 'success'
      );
    } finally {
      setWebBatchBusy(false);
    }
  };

  const live = draft.live;
  const updateLive = (patch: Partial<typeof live>) =>
    setDraft((prev) => ({ ...prev, live: { ...prev.live, ...patch } }));

  return (
    <div className="space-y-5">
      {/* Global Live Settings */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold">直播设置</h2>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => navigate({ name: 'live' })}
              className="px-3 py-1.5 rounded-xl bg-brand-500/15 text-brand-600 dark:text-brand-300 font-medium hover:bg-brand-500/25"
            >
              打开电视直播
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'web-live' })}
              className="px-3 py-1.5 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-300 font-medium hover:bg-sky-500/25"
            >
              打开网络直播
            </button>
            <button
              type="button"
              onClick={() => navigate({ name: 'duanju' })}
              className="px-3 py-1.5 rounded-xl bg-purple-500/15 text-purple-600 dark:text-purple-300 font-medium hover:bg-purple-500/25"
            >
              打开短剧
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className={SETTINGS_LABEL_CLS}>默认请求 User-Agent</label>
            <input
              type="text"
              value={live.defaultUa}
              onChange={(e) => updateLive({ defaultUa: e.target.value })}
              placeholder="AptvPlayer/1.4.10"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>自动刷新周期（小时）</label>
            <input
              type="number"
              min={1}
              max={168}
              value={live.refreshIntervalHours}
              onChange={(e) =>
                updateLive({ refreshIntervalHours: Math.max(1, Number(e.target.value) || 12) })
              }
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <div className="flex flex-col justify-center gap-2 text-xs pt-2">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={live.webLiveEnabled}
                onChange={(e) => updateLive({ webLiveEnabled: e.target.checked })}
                className="accent-brand-500 w-4 h-4"
              />
              <span>启用网络直播解析（虎牙/B站/抖音）</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={live.allowHttp}
                onChange={(e) => updateLive({ allowHttp: e.target.checked })}
                className="accent-brand-500 w-4 h-4"
              />
              <span>允许明文 HTTP 直播流</span>
            </label>
          </div>
        </div>

        <div>
          <label className={SETTINGS_LABEL_CLS}>抖音直播 Cookie（可选）</label>
          <input
            type="text"
            value={live.douyinCookie}
            onChange={(e) => updateLive({ douyinCookie: e.target.value })}
            placeholder="ttwid=..."
            className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
          />
        </div>
      </div>

      {/* IPTV Sources CRUD */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Radio className="w-4 h-4 text-brand-500" />
            直播源管理 ({iptvList.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={iptvList.length === 0 && !iptvBatchMode}
              onClick={() => (iptvBatchMode ? exitIptvBatchMode() : setIptvBatchMode(true))}
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors disabled:opacity-45 ${
                iptvBatchMode
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>{iptvBatchMode ? '退出批量' : '批量操作'}</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  const n = await api.iptvImportStubs();
                  await loadAll();
                  showToast(
                    n > 0 ? `已从订阅配置 / TVBox 同步 ${n} 个直播源` : '未发现新的 TVBox / 配置直播源',
                    'info'
                  );
                } catch (e) {
                  showToast(getErrorMessage(e, '同步失败'), 'error');
                }
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <Download className="w-3.5 h-3.5" />
              <span>同步配置/TVBox直播</span>
            </button>
            <button
              type="button"
              disabled={refreshingKey !== null || iptvList.length === 0}
              onClick={async () => {
                setRefreshingKey('__all__');
                try {
                  const sum = await api.iptvRefreshAll();
                  await loadAll();
                  showToast(sum.message, sum.failedCount > 0 ? 'info' : 'success');
                } catch (e) {
                  showToast(getErrorMessage(e, '刷新失败'), 'error');
                } finally {
                  setRefreshingKey(null);
                }
              }}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-sky-500/15 text-sky-600 dark:text-sky-300 border border-sky-500/25 disabled:opacity-50"
            >
              {refreshingKey === '__all__' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>全部刷新</span>
            </button>
            <button
              type="button"
              onClick={() => setIptvForm({ ...EMPTY_IPTV })}
              className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新增 IPTV 源</span>
            </button>
          </div>
        </div>

        {iptvForm && (
          <form
            onSubmit={(e) => void handleSaveIptv(e)}
            className="p-4 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-brand-500/30 space-y-3"
          >
            <div className="text-xs font-bold text-brand-600 dark:text-brand-400">
              {iptvForm.key ? `编辑直播源：${iptvForm.name}` : '新增 IPTV 直播源'}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                value={iptvForm.name}
                onChange={(e) => setIptvForm({ ...iptvForm, name: e.target.value })}
                placeholder="名称 *，例如：央视卫视高清"
                className={SETTINGS_INPUT_CLS}
              />
              <Select
                value={iptvForm.proxyMode}
                onChange={(v) => setIptvForm({ ...iptvForm, proxyMode: v })}
                options={[
                  { value: 'm3u8-only', label: '仅 M3U8 代理（推荐）' },
                  { value: 'full', label: '全程代理' },
                  { value: 'direct', label: '直连' },
                ]}
              />
            </div>
            <input
              type="text"
              value={iptvForm.url}
              onChange={(e) => setIptvForm({ ...iptvForm, url: e.target.value })}
              placeholder="M3U / M3U8 / TXT 订阅 URL 或本地文件路径 *"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                value={iptvForm.epgUrl}
                onChange={(e) => setIptvForm({ ...iptvForm, epgUrl: e.target.value })}
                placeholder="XMLTV EPG 地址（可选，支持 .xml / .xml.gz，留空读 M3U x-tvg-url）"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
              />
              <input
                type="text"
                value={iptvForm.ua}
                onChange={(e) => setIptvForm({ ...iptvForm, ua: e.target.value })}
                placeholder="自定义 User-Agent（留空用全局默认）"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
              />
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={iptvForm.allowHttp}
                  onChange={(e) => setIptvForm({ ...iptvForm, allowHttp: e.target.checked })}
                  className="accent-brand-500 w-4 h-4"
                />
                <span>允许 HTTP</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={iptvForm.cfEnhance}
                  onChange={(e) => setIptvForm({ ...iptvForm, cfEnhance: e.target.checked })}
                  className="accent-brand-500 w-4 h-4"
                />
                <span>浏览器请求头增强 (CF)</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={iptvForm.enabled}
                  onChange={(e) => setIptvForm({ ...iptvForm, enabled: e.target.checked })}
                  className="accent-brand-500 w-4 h-4"
                />
                <span>启用</span>
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIptvForm(null)}
                className="px-3.5 py-1.5 rounded-xl text-xs bg-gray-200 dark:bg-gray-700"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
              >
                保存
              </button>
            </div>
          </form>
        )}

        {iptvBatchMode && (
          <BatchActionBar
            selectedCount={selectedIptvItems.length}
            totalCount={iptvList.length}
            allSelected={allIptvSelected}
            onToggleSelectAll={handleToggleSelectAllIptv}
            onInvertSelection={handleInvertSelectIptv}
            onClearSelection={() => setSelectedIptvKeys(new Set())}
            onExit={exitIptvBatchMode}
            busy={iptvBatchBusy || refreshingKey !== null}
          >
            <button
              type="button"
              disabled={iptvBatchBusy || refreshingKey !== null || selectedIptvItems.length === 0}
              onClick={() => void handleBatchIptvSetEnabled(true)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-45 transition-colors"
            >
              启用
            </button>
            <button
              type="button"
              disabled={iptvBatchBusy || refreshingKey !== null || selectedIptvItems.length === 0}
              onClick={() => void handleBatchIptvSetEnabled(false)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
            >
              禁用
            </button>
            <button
              type="button"
              disabled={iptvBatchBusy || refreshingKey !== null || selectedIptvItems.length === 0}
              onClick={() => void handleBatchIptvRefresh()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-45 transition-colors"
            >
              {iptvRefreshProgress ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              <span>
                {iptvRefreshProgress
                  ? `刷新中 ${iptvRefreshProgress.completed}/${iptvRefreshProgress.total}`
                  : '刷新所选'}
              </span>
            </button>
            <button
              type="button"
              disabled={iptvBatchBusy || refreshingKey !== null || selectedIptvItems.length === 0}
              onClick={() => setConfirmBatchDeleteIptv(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-45 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>删除所选</span>
            </button>
          </BatchActionBar>
        )}

        {loading ? (
          <div className="py-6 text-center text-xs text-gray-400">加载中...</div>
        ) : iptvList.length === 0 ? (
          <div className="py-8 text-center text-xs text-gray-400 rounded-xl border border-dashed border-gray-300 dark:border-gray-800">
            暂无直播源
          </div>
        ) : (
          <div className="space-y-2">
            {iptvList.map((src) => {
              const isSelected = iptvBatchMode && selectedIptvKeys.has(src.key);
              return (
                <div
                  key={src.key}
                  onClick={iptvBatchMode ? () => toggleIptvKey(src.key) : undefined}
                  className={`p-3 rounded-xl border flex items-start justify-between gap-3 transition-colors ${
                    iptvBatchMode ? 'cursor-pointer' : ''
                  } ${
                    isSelected
                      ? 'border-brand-500 bg-brand-500/8'
                      : src.enabled
                        ? 'bg-gray-50/80 dark:bg-gray-800/45 border-gray-200/70 dark:border-gray-700/70'
                        : 'opacity-55 border-gray-200/40 dark:border-gray-800'
                  }`}
                >
                  {iptvBatchMode && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={iptvBatchBusy}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleIptvKey(src.key)}
                      aria-label={`选择直播源 ${src.name}`}
                      className="accent-brand-500 w-4 h-4 mt-1 flex-shrink-0 cursor-pointer"
                    />
                  )}
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold">{src.name}</span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-brand-500/15 text-brand-600 dark:text-brand-300">
                        {src.channelCount} 频道
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-gray-200 dark:bg-gray-700">
                        {src.proxyMode}
                      </span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-gray-100 dark:bg-gray-800 text-gray-500">
                        {src.from}
                      </span>
                      {src.lastRefreshAt && (
                        <span className="text-[10px] text-gray-400">
                          刷新于 {formatRelativeTime(src.lastRefreshAt)}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-gray-500 truncate">
                      {src.url || '(TVBox 内嵌频道分组)'}
                    </div>
                    {src.lastError && (
                      <div className="text-[11px] text-red-500 truncate">错误：{src.lastError}</div>
                    )}
                  </div>
                  <div
                    className="flex items-center gap-1 flex-shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={refreshingKey !== null || iptvBatchBusy}
                      onClick={async () => {
                        setRefreshingKey(src.key);
                        try {
                          const res = await api.iptvRefreshSource(src.key);
                          await loadAll();
                          showToast(`「${src.name}」已刷新：${res.channels.length} 个频道`, 'success');
                        } catch (e) {
                          await loadAll();
                          showToast(getErrorMessage(e, '刷新失败'), 'error');
                        } finally {
                          setRefreshingKey(null);
                        }
                      }}
                      className="p-1.5 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-300 hover:bg-sky-500/25 disabled:opacity-50"
                      title="拉取/刷新频道与 EPG"
                    >
                      {refreshingKey === src.key ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setIptvForm(src)}
                      className="p-1.5 rounded-lg bg-gray-200/70 dark:bg-gray-700/70"
                      title="编辑"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteIptv(src)}
                      className="p-1.5 rounded-lg text-gray-400 hover:text-red-500"
                      title="删除"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={src.enabled}
                      disabled={togglingIptvKey === src.key || iptvBatchBusy}
                      onClick={() => void handleToggleIptvEnabled(src)}
                      title={src.enabled ? '点击禁用' : '点击启用'}
                      className={`ml-1 relative inline-flex h-5 w-9 items-center rounded-full transition-colors disabled:opacity-50 ${
                        src.enabled ? 'bg-brand-500' : 'bg-gray-300 dark:bg-gray-700'
                      }`}
                    >
                      <span
                        className="inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform"
                        style={{ transform: src.enabled ? 'translateX(18px)' : 'translateX(3px)' }}
                      />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* WebLive Rooms CRUD */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Video className="w-4 h-4 text-sky-500" />
            网络直播间 ({webList.length})
          </h2>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={webList.length === 0 && !webBatchMode}
              onClick={() => (webBatchMode ? exitWebBatchMode() : setWebBatchMode(true))}
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors disabled:opacity-45 ${
                webBatchMode
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>{webBatchMode ? '退出批量' : '批量操作'}</span>
            </button>
            <button
              type="button"
              onClick={() => setWebForm({ ...EMPTY_WEBLIVE })}
              className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>添加直播间</span>
            </button>
          </div>
        </div>

        {webForm && (
          <form
            onSubmit={(e) => void handleSaveWeb(e)}
            className="p-4 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-sky-500/30 space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <Select
                value={webForm.platform}
                onChange={(v) => setWebForm({ ...webForm, platform: v })}
                options={[
                  { value: 'bilibili', label: 'Bilibili' },
                  { value: 'huya', label: '虎牙' },
                  { value: 'douyin', label: '抖音' },
                ]}
              />
              <input
                type="text"
                value={webForm.roomId}
                onChange={(e) => setWebForm({ ...webForm, roomId: e.target.value })}
                placeholder="房间号 *"
                className={`${SETTINGS_INPUT_CLS} font-mono`}
              />
              <input
                type="text"
                value={webForm.name}
                onChange={(e) => setWebForm({ ...webForm, name: e.target.value })}
                placeholder="备注名（可选）"
                className={SETTINGS_INPUT_CLS}
              />
              <input
                type="text"
                value={webForm.category}
                onChange={(e) => setWebForm({ ...webForm, category: e.target.value })}
                placeholder="分组（如 游戏/娱乐）"
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setWebForm(null)}
                className="px-3.5 py-1.5 rounded-xl text-xs bg-gray-200 dark:bg-gray-700"
              >
                取消
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white"
              >
                保存直播间
              </button>
            </div>
          </form>
        )}

        {webBatchMode && (
          <BatchActionBar
            compact
            selectedCount={selectedWebItems.length}
            totalCount={webList.length}
            allSelected={allWebSelected}
            onToggleSelectAll={handleToggleSelectAllWeb}
            onInvertSelection={handleInvertSelectWeb}
            onClearSelection={() => setSelectedWebIds(new Set())}
            onExit={exitWebBatchMode}
            busy={webBatchBusy}
          >
            <button
              type="button"
              disabled={webBatchBusy || selectedWebItems.length === 0}
              onClick={() => void handleBatchWebSetEnabled(true)}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-45 transition-colors"
            >
              启用
            </button>
            <button
              type="button"
              disabled={webBatchBusy || selectedWebItems.length === 0}
              onClick={() => void handleBatchWebSetEnabled(false)}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/85 dark:bg-gray-900/80 border border-gray-200/80 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 disabled:opacity-45 transition-colors"
            >
              禁用
            </button>
            <button
              type="button"
              disabled={webBatchBusy || selectedWebItems.length === 0}
              onClick={() => setConfirmBatchDeleteWeb(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-45 transition-colors"
            >
              <Trash2 className="w-3 h-3" />
              <span>删除所选</span>
            </button>
          </BatchActionBar>
        )}

        {webList.length === 0 ? (
          <div className="py-6 text-center text-xs text-gray-400 rounded-xl border border-dashed border-gray-300 dark:border-gray-800">
            暂无收藏的直播间
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {webList.map((room) => {
              const isSelected = webBatchMode && selectedWebIds.has(room.id);
              return (
                <div
                  key={room.id}
                  onClick={webBatchMode ? () => toggleWebId(room.id) : undefined}
                  className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-xs transition-colors ${
                    webBatchMode ? 'cursor-pointer' : ''
                  } ${
                    isSelected
                      ? 'border-brand-500 bg-brand-500/8'
                      : room.enabled
                        ? 'bg-gray-50/80 dark:bg-gray-800/45 border-gray-200/70 dark:border-gray-700/70'
                        : 'bg-gray-50/50 dark:bg-gray-900/40 border-gray-200/40 dark:border-gray-800 opacity-55'
                  }`}
                >
                  {webBatchMode && (
                    <input
                      type="checkbox"
                      checked={isSelected}
                      disabled={webBatchBusy}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleWebId(room.id)}
                      aria-label={`选择直播间 ${room.name}`}
                      className="accent-brand-500 w-4 h-4 flex-shrink-0 cursor-pointer"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-sky-500/15 text-sky-600 dark:text-sky-300">
                        {room.platform}
                      </span>
                      <span className="font-semibold truncate">{room.name}</span>
                      {!room.enabled && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] bg-gray-200 dark:bg-gray-700 text-gray-500 dark:text-gray-400">
                          已禁用
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-gray-400 font-mono">
                      房间 {room.roomId} · {room.category}
                    </div>
                  </div>
                  <div
                    className="flex items-center gap-1 flex-shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => setWebForm(room)}
                      className="p-1 text-gray-400 hover:text-gray-800 dark:hover:text-white"
                      title="编辑"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteWeb(room)}
                      className="p-1 text-gray-400 hover:text-red-500"
                      title="删除"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(deleteIptv)}
        title="删除 IPTV 直播源"
        description={`确定删除「${deleteIptv?.name || ''}」及其频道缓存吗？`}
        confirmLabel="删除"
        onCancel={() => setDeleteIptv(null)}
        onConfirm={async () => {
          if (!deleteIptv) return;
          await api.iptvDeleteSource(deleteIptv.key);
          setDeleteIptv(null);
          await loadAll();
          showToast('已删除直播源', 'info');
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteWeb)}
        title="删除网络直播间"
        description={`确定删除「${deleteWeb?.name || ''}」吗？`}
        confirmLabel="删除"
        onCancel={() => setDeleteWeb(null)}
        onConfirm={async () => {
          if (!deleteWeb) return;
          await api.webLiveDeleteSource(deleteWeb.id);
          setDeleteWeb(null);
          await loadAll();
          showToast('已删除直播间', 'info');
        }}
      />

      <ConfirmDialog
        open={confirmBatchDeleteIptv}
        title="批量删除 IPTV 直播源"
        description={`确定永久删除选中的 ${selectedIptvItems.length} 个 IPTV 直播源及其频道缓存吗？此操作无法撤销。`}
        confirmLabel="确认删除"
        variant="danger"
        loading={iptvBatchBusy}
        onCancel={() => setConfirmBatchDeleteIptv(false)}
        onConfirm={() => void handleConfirmBatchDeleteIptv()}
      />

      <ConfirmDialog
        open={confirmBatchDeleteWeb}
        title="批量删除网络直播间"
        description={`确定永久删除选中的 ${selectedWebItems.length} 个网络直播间吗？此操作无法撤销。`}
        confirmLabel="确认删除"
        variant="danger"
        loading={webBatchBusy}
        onCancel={() => setConfirmBatchDeleteWeb(false)}
        onConfirm={() => void handleConfirmBatchDeleteWeb()}
      />
    </div>
  );
};
