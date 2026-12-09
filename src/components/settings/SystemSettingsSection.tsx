import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import {
  applyLocalPrefsToSettings,
  applyLocalSettingsSnapshot,
  extractLocalPrefsFromSettings,
  readLocalSettingsSnapshot,
} from '@/lib/localSettings';
import { openExternalUrl, pickOpenFile, pickSaveFile } from '@/lib/tauri';
import { useApp } from '@/store/appStore';
import type { AppMetaInfo, MigrationImportResult, VersionCheckResult } from '@/types';
import { SETTINGS_CARD_CLS } from './shared';

export const SystemSettingsSection: React.FC = () => {
  const { settings, updateSettings, reloadAllData, showToast } = useApp();

  const [appMeta, setAppMeta] = useState<AppMetaInfo | null>(null);
  const [conflictStrategy, setConflictStrategy] = useState<'merge' | 'overwrite' | 'skip'>('merge');
  const [migrating, setMigrating] = useState(false);
  const [importSummary, setImportSummary] = useState<MigrationImportResult | null>(null);

  const [checkingVer, setCheckingVer] = useState(false);
  const [verResult, setVerResult] = useState<VersionCheckResult | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    api
      .systemGetAppMeta()
      .then((meta) => {
        if (active) setAppMeta(meta);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleExportConfig = async () => {
    if (!isTauriRuntime()) return;
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const path = await pickSaveFile({
        title: '配置导出',
        defaultPath: `prismplay-backup-${stamp}.json`,
        filters: [{ name: 'JSON Backup', extensions: ['json'] }],
      });
      if (!path) return;
      setMigrating(true);
      const bytes = await api.migrationExportToFile(
        path,
        extractLocalPrefsFromSettings(settings, readLocalSettingsSnapshot())
      );
      showToast(`导出成功（${formatBytes(bytes)}）：${path}`, 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '导出失败'), 'error');
    } finally {
      setMigrating(false);
    }
  };

  const handleImportConfig = async () => {
    if (!isTauriRuntime()) return;
    try {
      const path = await pickOpenFile({
        title: '配置导入',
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
      }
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
      const res = await api.systemCheckVersion();
      setVerResult(res);
      showToast(res.message, res.status === 'fetch_failed' ? 'error' : 'info');
    } catch (e) {
      showToast(getErrorMessage(e, '检查更新失败'), 'error');
    } finally {
      setCheckingVer(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* 1. Configuration Export & Import */}
      <div className={SETTINGS_CARD_CLS}>
        <h2 className="text-base font-bold flex items-center gap-2">
          <ArrowUpFromLine className="w-4 h-4 text-brand-500" />
          <span>配置导出与导入</span>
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
            onClick={() => void handleExportConfig()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
          >
            {migrating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ArrowUpFromLine className="w-3.5 h-3.5" />
            )}
            <span>配置导出</span>
          </button>

          <button
            type="button"
            disabled={migrating}
            onClick={() => void handleImportConfig()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {migrating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ArrowDownToLine className="w-3.5 h-3.5" />
            )}
            <span>配置导入</span>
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

      {/* 2. Version Update Check (compares against default GitHub repo latest tag) */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-base font-bold flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-500" />
              <span>版本更新</span>
            </h2>
            <span className="text-xs font-mono text-gray-400">
              v{appMeta?.version || '0.1.0'}
            </span>
          </div>

          <button
            type="button"
            disabled={checkingVer}
            onClick={() => void handleCheckVersion()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
          >
            {checkingVer ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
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
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-semibold flex items-center gap-1.5">
                {verResult.hasUpdate ? (
                  <AlertTriangle className="w-4 h-4 text-amber-500 flex-shrink-0" />
                ) : verResult.status === 'fetch_failed' ? (
                  <AlertTriangle className="w-4 h-4 text-red-500 flex-shrink-0" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                )}
                <span>{verResult.message}</span>
              </span>
              {verResult.releaseUrl && (
                <button
                  type="button"
                  onClick={() => void openExternalUrl(verResult.releaseUrl)}
                  className="inline-flex items-center gap-1 text-[11px] text-sky-600 dark:text-sky-400 hover:underline"
                >
                  <span>查看发布页</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
            {verResult.changelog && (
              <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap font-mono text-[11px] p-2.5 rounded-lg bg-black/5 dark:bg-black/30">
                {verResult.changelog.slice(0, 2000)}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
