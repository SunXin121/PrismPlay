import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Database,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sliders,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatBytes, formatSpeed } from '@/lib/format';
import {
  LOCAL_PREF_DEFS,
  LOCAL_SETTINGS_KEYS,
  applyLocalPrefsToSettings,
  applyLocalSettingsSnapshot,
  clearLocalPrefsStorage,
  extractLocalPrefsFromSettings,
  readLocalSettingsSnapshot,
} from '@/lib/localSettings';
import { openExternalUrl, pickOpenFile, pickSaveFile } from '@/lib/tauri';
import { useApp, useProxyStats } from '@/store/appStore';
import type {
  AppMetaInfo,
  DatabaseInfo,
  MigrationImportResult,
  VersionCheckResult,
} from '@/types';
import { SETTINGS_CARD_CLS, SETTINGS_INPUT_CLS } from './shared';

const PREF_GROUPS: Array<{ id: string; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'player', label: '播放与测速' },
  { id: 'search', label: '搜索' },
  { id: 'danmaku', label: '弹幕' },
  { id: 'discover', label: '发现与备源' },
  { id: 'download', label: '下载' },
  { id: 'live', label: '直播' },
  { id: 'home', label: '首页与通知' },
];

export const SystemSettingsSection: React.FC = () => {
  const {
    settings,
    updateSettings,
    reloadAllData,
    executeDeepLink,
    navigate,
    showToast,
  } = useApp();
  const proxyStats = useProxyStats();

  const [dbInfo, setDbInfo] = useState<DatabaseInfo | null>(null);
  const [appMeta, setAppMeta] = useState<AppMetaInfo | null>(null);
  const [loading, setLoading] = useState(false);

  // T7.3 Local Prefs 47-key whitelist panel (synced bidirectionally with AppSettings SSoT)
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [prefGroup, setPrefGroup] = useState('all');
  const [auxLocalPrefs, setAuxLocalPrefs] = useState<Record<string, string>>(() =>
    readLocalSettingsSnapshot()
  );
  const [prefDrafts, setPrefDrafts] = useState<Record<string, string>>({});
  const localPrefs = extractLocalPrefsFromSettings(settings, auxLocalPrefs);

  // T7.4 Migration & Reset
  const [conflictStrategy, setConflictStrategy] = useState<'merge' | 'overwrite' | 'skip'>('merge');
  const [migrating, setMigrating] = useState(false);
  const [importSummary, setImportSummary] = useState<MigrationImportResult | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  // Version Check & prismplay:// protocol
  const [repoOverride, setRepoOverride] = useState(settings.appearance?.updateRepoUrl || '');
  const [checkingVer, setCheckingVer] = useState(false);
  const [verResult, setVerResult] = useState<VersionCheckResult | null>(null);
  const [deepLinkTest, setDeepLinkTest] = useState('prismplay://search?q=三体');

  const loadInfo = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    try {
      const [info, meta] = await Promise.all([api.getDbInfo(), api.systemGetAppMeta()]);
      setDbInfo(info);
      setAppMeta(meta);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const setPrefValue = (key: string, val: string) => {
    setPrefDrafts((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    const { nextSettings } = applyLocalPrefsToSettings(settings, { [key]: val });
    setAuxLocalPrefs(readLocalSettingsSnapshot());
    void updateSettings(nextSettings, true);
  };

  const handleExportBackup = async () => {
    if (!isTauriRuntime()) return;
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const path = await pickSaveFile({
        title: '导出备份',
        defaultPath: `prismplay-backup-${stamp}.json`,
        filters: [{ name: 'JSON Backup', extensions: ['json'] }],
      });
      if (!path) return;
      setMigrating(true);
      const bytes = await api.migrationExportToFile(
        path,
        extractLocalPrefsFromSettings(settings, auxLocalPrefs)
      );
      showToast(`导出成功（${formatBytes(bytes)}）：${path}`, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '导出失败'), 'error');
    } finally {
      setMigrating(false);
    }
  };

  const handleImportBackup = async () => {
    if (!isTauriRuntime()) return;
    try {
      const path = await pickOpenFile({
        title: '导入备份',
        filters: [{ name: 'JSON Files', extensions: ['json'] }],
      });
      if (!path) return;
      setMigrating(true);
      const res = await api.migrationImportFromFile(path, conflictStrategy);
      setImportSummary(res);
      await reloadAllData();
      if (res.localPrefsImported > 0) {
        const synced = await api.localPrefsLoad().catch(() => ({}));
        const freshSettings = await api.getSettings().catch(() => settings);
        if (!res.settingsImported && conflictStrategy !== 'skip') {
          const { nextSettings } = applyLocalPrefsToSettings(freshSettings, synced);
          await updateSettings(nextSettings, true);
        } else {
          applyLocalSettingsSnapshot({
            ...synced,
            ...extractLocalPrefsFromSettings(freshSettings, synced),
          });
        }
        setAuxLocalPrefs(readLocalSettingsSnapshot());
        setPrefDrafts({});
      }
      await loadInfo();
      showToast(res.message, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '导入失败'), 'error');
    } finally {
      setMigrating(false);
    }
  };

  const handleCheckVersion = async () => {
    if (!isTauriRuntime()) return;
    setCheckingVer(true);
    try {
      const res = await api.systemCheckVersion(repoOverride.trim() || undefined);
      setVerResult(res);
      if (repoOverride.trim() !== (settings.appearance?.updateRepoUrl || '').trim()) {
        await updateSettings({
          ...settings,
          appearance: { ...settings.appearance, updateRepoUrl: repoOverride.trim() },
        });
      }
      showToast(res.message, res.status === 'fetch_failed' ? 'error' : 'info');
    } catch (e) {
      showToast(getErrorMessage(e, '检查更新失败'), 'error');
    } finally {
      setCheckingVer(false);
    }
  };

  const hitTotal = proxyStats.cacheHits + proxyStats.cacheMisses;
  const hitRate = hitTotal > 0 ? `${Math.round((proxyStats.cacheHits / hitTotal) * 100)}%` : '0%';
  const visiblePrefDefs =
    prefGroup === 'all'
      ? LOCAL_PREF_DEFS
      : LOCAL_PREF_DEFS.filter((d) => d.group === prefGroup);

  return (
    <div className="space-y-5">
      {/* 1. SQLite Versioned Database Info */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Database className="w-4 h-4 text-brand-500" />
            <span>本地数据</span>
          </h2>
          <button
            type="button"
            onClick={() => void loadInfo()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>

        {dbInfo ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50">
                <div className="text-gray-400 text-[11px]">Schema 版本</div>
                <div className="text-lg font-extrabold font-mono text-brand-500 mt-0.5">
                  v{dbInfo.schemaVersion} / v{dbInfo.latestSchemaVersion}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50">
                <div className="text-gray-400 text-[11px]">数据库体积</div>
                <div className="text-lg font-extrabold font-mono mt-0.5">
                  {formatBytes(dbInfo.sizeBytes)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50">
                <div className="text-gray-400 text-[11px]">播放记录 / 收藏</div>
                <div className="text-lg font-extrabold font-mono mt-0.5">
                  {dbInfo.playRecordsCount} / {dbInfo.favoritesCount}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50">
                <div className="text-gray-400 text-[11px]">跳过配置 / KV</div>
                <div className="text-lg font-extrabold font-mono mt-0.5">
                  {dbInfo.skipConfigsCount} / {dbInfo.globalKvCount}
                </div>
              </div>
            </div>
            <div className="text-[11px] font-mono text-gray-500 dark:text-gray-400 break-all px-3 py-2 rounded-lg bg-gray-100/70 dark:bg-gray-800/40">
              {dbInfo.path}
            </div>
          </div>
        ) : (
          <div className="text-xs text-gray-400 py-4">仅在桌面客户端中可用</div>
        )}
      </div>

      {/* 2. Data Migration & MoonTVPlus Export Compatibility (T7.4) */}
      <div className={SETTINGS_CARD_CLS}>
        <h2 className="text-base font-bold flex items-center gap-2">
          <ArrowUpFromLine className="w-4 h-4 text-brand-500" />
          <span>数据备份与恢复</span>
        </h2>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <Select
            size="sm"
            fullWidth={false}
            value={conflictStrategy}
            onChange={(v) => setConflictStrategy(v)}
            className="font-medium py-2 min-w-[144px]"
            options={[
              { value: 'merge' as const, label: '导入：智能合并' },
              { value: 'skip' as const, label: '导入：跳过已存在' },
              { value: 'overwrite' as const, label: '导入：覆盖全部' },
            ]}
          />

          <button
            type="button"
            disabled={migrating}
            onClick={() => void handleExportBackup()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
          >
            {migrating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUpFromLine className="w-3.5 h-3.5" />}
            <span>导出备份</span>
          </button>

          <button
            type="button"
            disabled={migrating}
            onClick={() => void handleImportBackup()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {migrating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowDownToLine className="w-3.5 h-3.5" />}
            <span>导入备份</span>
          </button>

          <button
            type="button"
            onClick={() => setConfirmReset(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl font-medium bg-red-500/12 hover:bg-red-500/20 text-red-600 dark:text-red-400 border border-red-500/25 ml-auto"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>重置数据</span>
          </button>
        </div>

        {importSummary && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs space-y-1">
            <div className="font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" />
              <span>{importSummary.message}</span>
            </div>
            <div className="text-[11px] font-mono text-gray-600 dark:text-gray-300 flex flex-wrap gap-x-3 gap-y-0.5">
              <span>格式: {importSummary.detectedFormat}</span>
              <span>脚本: {importSummary.scriptsImported}</span>
              <span>跳过配置: {importSummary.skipConfigsImported}</span>
              <span>过滤规则: {importSummary.episodeFiltersImported}</span>
              <span>纠错: {importSummary.correctionsImported}</span>
              <span>弹幕规则: {importSummary.danmakuFiltersImported}</span>
              <span>网络直播: {importSummary.webLiveSourcesImported}</span>
              <span>本地偏好: {importSummary.localPrefsImported}</span>
            </div>
          </div>
        )}
      </div>

      {/* 3. Local Preferences 47-Key Whitelist Sync Panel (T7.3) */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Sliders className="w-4 h-4 text-purple-500" />
            <span>本地偏好 ({LOCAL_SETTINGS_KEYS.length})</span>
          </h2>
          <div className="flex items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={async () => {
                try {
                  const snapshot = extractLocalPrefsFromSettings(settings, auxLocalPrefs);
                  const n = await api.localPrefsSave(snapshot);
                  showToast(`已保存 ${n} 项本地偏好`, 'success');
                } catch (e) {
                  showToast(getErrorMessage(e), 'error');
                }
              }}
              className="px-3 py-1.5 rounded-xl bg-brand-500/15 text-brand-600 dark:text-brand-300 font-medium hover:bg-brand-500/25"
            >
              保存
            </button>
            <button
              type="button"
              onClick={async () => {
                try {
                  const data = await api.localPrefsLoad();
                  const { nextSettings, appliedCount } = applyLocalPrefsToSettings(settings, data);
                  await updateSettings(nextSettings, true);
                  setAuxLocalPrefs(readLocalSettingsSnapshot());
                  showToast(`已恢复 ${appliedCount} 项本地偏好`, 'success');
                } catch (e) {
                  showToast(getErrorMessage(e), 'error');
                }
              }}
              className="px-3 py-1.5 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-300 font-medium hover:bg-sky-500/25"
            >
              恢复
            </button>
            <button
              type="button"
              onClick={() => {
                const payload = JSON.stringify(
                  {
                    version: 1,
                    updatedAt: Date.now(),
                    data: extractLocalPrefsFromSettings(settings, auxLocalPrefs),
                  },
                  null,
                  2
                );
                const blob = new Blob([payload], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `prismplay-local-prefs-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                URL.revokeObjectURL(url);
                showToast('已导出本地偏好 JSON', 'success');
              }}
              className="px-2.5 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 font-medium"
            >
              导出 JSON
            </button>
            <label className="px-2.5 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 font-medium cursor-pointer">
              <span>导入 JSON</span>
              <input
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  try {
                    const parsed = JSON.parse(await file.text()) as {
                      data?: Record<string, unknown>;
                    } & Record<string, unknown>;
                    const src =
                      parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
                    const { nextSettings, appliedCount } = applyLocalPrefsToSettings(settings, src);
                    await updateSettings(nextSettings, true);
                    setAuxLocalPrefs(readLocalSettingsSnapshot());
                    showToast(`已导入 ${appliedCount} 项白名单本地偏好`, 'success');
                  } catch (err) {
                    showToast(getErrorMessage(err, 'JSON 解析失败'), 'error');
                  }
                }}
              />
            </label>
            <button
              type="button"
              onClick={() => setPrefsOpen((v) => !v)}
              className="px-3 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 font-medium"
            >
              {prefsOpen ? '收起列表' : '展开全部'}
            </button>
          </div>
        </div>

        {prefsOpen && (
          <div className="space-y-3 pt-2 border-t border-gray-200/60 dark:border-gray-800">
            <div className="flex flex-wrap gap-1">
              {PREF_GROUPS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setPrefGroup(g.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                    prefGroup === g.id
                      ? 'bg-brand-600 text-white'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-80 overflow-y-auto pr-1 text-xs">
              {visiblePrefDefs.map((def) => {
                const cur = localPrefs[def.key] ?? def.defaultValue;
                return (
                  <div
                    key={def.key}
                    className="p-2.5 rounded-xl bg-gray-50/90 dark:bg-gray-800/45 border border-gray-200/60 dark:border-gray-700/50 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">{def.label}</div>
                      <div className="text-[10px] font-mono text-gray-400 truncate">
                        {def.key}
                        {def.hint ? ` · ${def.hint}` : ''}
                      </div>
                    </div>
                    {def.kind === 'boolean' ? (
                      <input
                        type="checkbox"
                        checked={cur === 'true'}
                        onChange={(e) => setPrefValue(def.key, e.target.checked ? 'true' : 'false')}
                        className="accent-brand-500 w-4 h-4 cursor-pointer flex-shrink-0"
                      />
                    ) : (
                      <input
                        type={def.kind === 'number' ? 'number' : 'text'}
                        value={prefDrafts[def.key] ?? cur}
                        onChange={(e) => {
                          const v = e.target.value;
                          setPrefDrafts((prev) => ({ ...prev, [def.key]: v }));
                        }}
                        onBlur={() => {
                          if (def.key in prefDrafts) {
                            setPrefValue(def.key, prefDrafts[def.key]);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && def.key in prefDrafts) {
                            e.currentTarget.blur();
                          }
                        }}
                        className="w-32 px-2 py-1 rounded-lg text-[11px] font-mono bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* 4. Version Check, Changelog & prismplay:// Protocol (T7.5) */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-base font-bold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-500" />
              <span>版本与更新</span>
            </h2>
            <span className="text-xs font-mono text-gray-400">
              v{appMeta?.version || '0.1.0'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => navigate({ name: 'warning' })}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>免责声明</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={repoOverride}
            onChange={(e) => setRepoOverride(e.target.value)}
            placeholder="留空使用默认仓库，或填 owner/repo"
            className={`${SETTINGS_INPUT_CLS} flex-1 min-w-[240px] font-mono text-xs`}
          />
          <button
            type="button"
            disabled={checkingVer}
            onClick={() => void handleCheckVersion()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
          >
            {checkingVer ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>检查更新</span>
          </button>
        </div>

        {verResult && (
          <div
            className={`p-3 rounded-xl border text-xs space-y-2 ${
              verResult.hasUpdate
                ? 'bg-amber-500/10 border-amber-500/30'
                : verResult.status === 'fetch_failed'
                  ? 'bg-red-500/10 border-red-500/30'
                  : 'bg-emerald-500/10 border-emerald-500/30'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold flex items-center gap-1.5">
                {verResult.hasUpdate ? (
                  <AlertTriangle className="w-4 h-4 text-amber-500" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                )}
                {verResult.message}
              </span>
              <button
                type="button"
                onClick={() => void openExternalUrl(verResult.releaseUrl)}
                className="inline-flex items-center gap-1 text-[11px] text-sky-600 dark:text-sky-400 hover:underline"
              >
                <span>查看 Release</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
            {verResult.changelog && (
              <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] p-2.5 rounded-lg bg-black/5 dark:bg-black/30">
                {verResult.changelog.slice(0, 2000)}
              </pre>
            )}
          </div>
        )}

        <div className="pt-2 border-t border-gray-200/60 dark:border-gray-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-sky-500" />
              自定义协议 <code>prismplay://</code>（支持 play / search / open）
            </span>
            <button
              type="button"
              onClick={async () => {
                try {
                  const msg = await api.systemRegisterUrlScheme();
                  showToast(msg, 'success');
                } catch (e) {
                  showToast(getErrorMessage(e, '注册失败'), 'error');
                }
              }}
              className="px-3 py-1.5 rounded-xl text-xs font-medium bg-sky-500/15 hover:bg-sky-500/25 text-sky-600 dark:text-sky-300"
            >
              注册系统 prismplay:// 协议
            </button>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={deepLinkTest}
              onChange={(e) => setDeepLinkTest(e.target.value)}
              placeholder="prismplay://play?url=... 或 prismplay://search?q=三体"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
            <button
              type="button"
              onClick={async () => {
                const ok = await executeDeepLink(deepLinkTest);
                if (!ok) showToast('无法识别该 prismplay:// 链接', 'error');
              }}
              className="px-3.5 py-2 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 whitespace-nowrap"
            >
              测试唤起
            </button>
          </div>
        </div>
      </div>

      {/* 5. Local Proxy */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-base font-bold flex items-center gap-2">
              <Activity className="w-4 h-4 text-sky-500" />
              <span>本地代理</span>
            </h2>
            {proxyStats.port > 0 && (
              <span className="text-xs font-mono text-gray-400">
                127.0.0.1:{proxyStats.port}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={async () => {
              await api.clearProxyCache();
              showToast('已清空代理缓存', 'info');
            }}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500/15 hover:bg-amber-500/25 text-amber-600 dark:text-amber-300"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            清空缓存
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60">
            <div className="text-gray-400 text-[11px]">实时速率</div>
            <div className="font-bold font-mono text-emerald-500 mt-0.5">
              {formatSpeed(proxyStats.speedBytesPerSec)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60">
            <div className="text-gray-400 text-[11px]">累计传输</div>
            <div className="font-bold font-mono mt-0.5">
              {formatBytes(proxyStats.totalBytesDownloaded)}
            </div>
          </div>
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60">
            <div className="text-gray-400 text-[11px]">缓存占用</div>
            <div className="font-bold font-mono mt-0.5">
              {formatBytes(proxyStats.cacheBytes)} ({hitRate})
            </div>
          </div>
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/60">
            <div className="text-gray-400 text-[11px]">活跃流</div>
            <div className="font-bold font-mono mt-0.5">
              {proxyStats.activeStreams}
            </div>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmReset}
        title="重置全部数据"
        description="将清空所有设置、视频源、脚本、播放记录、收藏、直播源与通知（已下载的视频文件会保留），确认继续？"
        confirmLabel="确认重置"
        loading={resetting}
        onCancel={() => setConfirmReset(false)}
        onConfirm={async () => {
          setResetting(true);
          try {
            await api.systemFactoryReset(true);
            clearLocalPrefsStorage();
            setAuxLocalPrefs({});
            await reloadAllData();
            await loadInfo();
            setConfirmReset(false);
            showToast('已重置为出厂默认状态', 'success');
          } catch (e) {
            showToast(getErrorMessage(e, '重置失败'), 'error');
          } finally {
            setResetting(false);
          }
        }}
      />
    </div>
  );
};
