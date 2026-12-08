import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudDownload,
  Download,
  FileJson,
  Loader2,
  Save,
  Upload,
} from 'lucide-react';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import type { ConfigFileBundle, ConfigMergeSummary } from '@/types';
import { SETTINGS_CARD_CLS, SETTINGS_INPUT_CLS, SETTINGS_LABEL_CLS } from './shared';

const SAMPLE_CONFIG_JSON = JSON.stringify(
  {
    cache_time: 7200,
    api_site: {
      example_vod: {
        api: 'https://example.com/api.php/provide/vod',
        name: '示例采集源',
      },
    },
  },
  null,
  2
);

export const ConfigSubscriptionTab: React.FC = () => {
  const { showToast, refreshSourceMeta } = useApp();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [bundle, setBundle] = useState<ConfigFileBundle | null>(null);
  const [configText, setConfigText] = useState('');
  const [subUrl, setSubUrl] = useState('');
  const [proxyUrl, setProxyUrl] = useState('');
  const [autoUpdate, setAutoUpdate] = useState(false);
  const [pruneRemoved, setPruneRemoved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [pulling, setPulling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastSummary, setLastSummary] = useState<ConfigMergeSummary | null>(null);
  const [jsonError, setJsonError] = useState('');

  const loadBundle = useCallback(async () => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await api.configFileGet();
      setBundle(data);
      setConfigText(data.configFile || SAMPLE_CONFIG_JSON);
      setSubUrl(data.subscription.url || '');
      setProxyUrl(data.subscription.proxy || '');
      setAutoUpdate(Boolean(data.subscription.autoUpdate));
    } catch (e) {
      showToast(getErrorMessage(e, '读取配置文件失败'), 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadBundle();
  }, [loadBundle]);

  const handlePullNow = async () => {
    if (!subUrl.trim()) {
      showToast('请先填写远程配置订阅 URL', 'error');
      return;
    }
    setPulling(true);
    setJsonError('');
    try {
      const summary = await api.configSubscriptionPull({
        url: subUrl.trim(),
        proxy: proxyUrl.trim(),
        autoUpdate,
        pruneRemoved,
      });
      setLastSummary(summary);
      setConfigText(summary.configFile);
      await loadBundle();
      await refreshSourceMeta();
      showToast(
        `订阅拉取成功（${summary.decodedFrom.toUpperCase()}）：新增 ${summary.added} · 更新 ${summary.updated} · 保留 custom ${summary.preservedCustom}`,
        'success'
      );
    } catch (e) {
      showToast(getErrorMessage(e, '拉取订阅失败'), 'error');
    } finally {
      setPulling(false);
    }
  };

  const handleSaveConfig = async () => {
    const trimmed = configText.trim();
    if (!trimmed) {
      setJsonError('配置内容不能为空');
      return;
    }
    if (trimmed.startsWith('{')) {
      try {
        JSON.parse(trimmed);
      } catch (e) {
        setJsonError(`JSON 语法错误: ${(e as Error).message}`);
        return;
      }
    }
    setJsonError('');
    setSaving(true);
    try {
      const summary = await api.configFileSave({
        configFile: trimmed,
        subscriptionUrl: subUrl.trim(),
        autoUpdate,
        proxy: proxyUrl.trim(),
        pruneRemoved,
      });
      setLastSummary(summary);
      setConfigText(summary.configFile);
      await loadBundle();
      await refreshSourceMeta();
      showToast(
        `配置合并完成：新增 ${summary.added} · 更新 ${summary.updated} · 保留本地 custom ${summary.preservedCustom}`,
        'success'
      );
    } catch (e) {
      const msg = getErrorMessage(e, '保存配置失败');
      setJsonError(msg);
      showToast(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      setConfigText(text);
      setJsonError('');
      showToast(`已载入文件 ${file.name}，点击「保存并增量合并」生效`, 'info');
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleExportFile = () => {
    const blob = new Blob([configText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'config.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const formatLastCheck = (raw?: string) => {
    if (!raw) return '从未拉取';
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? raw : d.toLocaleString();
  };

  if (loading) {
    return (
      <div className={`${SETTINGS_CARD_CLS} py-12 flex items-center justify-center gap-2 text-xs text-gray-400`}>
        <Loader2 className="w-4 h-4 animate-spin" />
        加载配置与订阅信息...
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Subscription Settings Card */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <h3 className="text-sm sm:text-base font-bold">配置订阅</h3>
          {bundle && (
            <div className="flex items-center gap-2 text-[11px] font-mono">
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                config: {bundle.configOriginCount}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-purple-500/12 text-purple-600 dark:text-purple-300">
                custom: {bundle.customOriginCount}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-sky-500/12 text-sky-600 dark:text-sky-300">
                lives: {bundle.liveCount}
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="md:col-span-2">
            <label className={SETTINGS_LABEL_CLS}>订阅地址</label>
            <div className="flex gap-2">
              <input
                type="url"
                value={subUrl}
                onChange={(e) => setSubUrl(e.target.value)}
                placeholder="https://raw.githubusercontent.com/.../config.json"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs flex-1`}
              />
              <button
                type="button"
                disabled={pulling || !subUrl.trim()}
                onClick={() => void handlePullNow()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50 whitespace-nowrap shadow-sm"
              >
                {pulling ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudDownload className="w-3.5 h-3.5" />
                )}
                立即拉取
              </button>
            </div>
          </div>

          <div>
            <label className={SETTINGS_LABEL_CLS}>代理地址（可选）</label>
            <input
              type="text"
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
          </div>

          <div className="flex flex-col justify-center gap-2 pt-4">
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={autoUpdate}
                onChange={(e) => setAutoUpdate(e.target.checked)}
                className="accent-brand-500 w-4 h-4"
              />
              <span className="font-medium">自动更新</span>
            </label>
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={pruneRemoved}
                onChange={(e) => setPruneRemoved(e.target.checked)}
                className="accent-amber-500 w-4 h-4"
              />
              <span className="text-gray-600 dark:text-gray-400">
                移除已下线的订阅源
              </span>
            </label>
          </div>
        </div>

        <div className="text-[11px] text-gray-500 dark:text-gray-400 pt-2 border-t border-gray-200/60 dark:border-gray-800">
          上次检查：{formatLastCheck(bundle?.subscription.lastCheck)}
        </div>

        {lastSummary && (
          <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2 flex-wrap">
            <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
            <span>
              合并完成（格式: {lastSummary.decodedFrom.toUpperCase()}）· 新增 {lastSummary.added} · 更新{' '}
              {lastSummary.updated} · 保留 custom {lastSummary.preservedCustom}
              {lastSummary.demotedToCustom > 0 ? ` · 降级保留 ${lastSummary.demotedToCustom}` : ''}
              {lastSummary.removedConfig > 0 ? ` · 移除旧订阅 ${lastSummary.removedConfig}` : ''}
              {lastSummary.liveAddedOrUpdated > 0
                ? ` · 直播源 ${lastSummary.liveAddedOrUpdated}`
                : ''}
            </span>
          </div>
        )}
      </div>

      {/* Config.json Editor Card */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <FileJson className="w-4 h-4 text-brand-500" />
            <h3 className="text-sm font-bold">配置文件 (config.json)</h3>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.txt"
              onChange={handleImportFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <Upload className="w-3.5 h-3.5" />
              导入文件
            </button>
            <button
              type="button"
              onClick={handleExportFile}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <Download className="w-3.5 h-3.5" />
              导出 JSON
            </button>
            <button
              type="button"
              onClick={() => {
                try {
                  const formatted = JSON.stringify(JSON.parse(configText), null, 2);
                  setConfigText(formatted);
                  setJsonError('');
                } catch (e) {
                  setJsonError(`无法格式化: ${(e as Error).message}`);
                }
              }}
              className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              格式化
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSaveConfig()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              保存配置
            </button>
          </div>
        </div>

        <textarea
          value={configText}
          onChange={(e) => {
            setConfigText(e.target.value);
            if (jsonError) setJsonError('');
          }}
          rows={15}
          spellCheck={false}
          placeholder="粘贴 MoonTV config.json 或 Base58 编码的订阅文本..."
          className="w-full p-3.5 rounded-xl font-mono text-xs leading-relaxed bg-gray-950 text-emerald-200 border border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500"
        />

        {jsonError && (
          <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-500">
            {jsonError}
          </div>
        )}
      </div>
    </div>
  );
};
