import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { DanmakuCacheStats } from '@/types';
import {
  SETTINGS_CARD_CLS,
  SETTINGS_INPUT_CLS,
  SETTINGS_LABEL_CLS,
  type SettingsSectionProps,
} from './shared';

export const DanmakuSettingsSection: React.FC<SettingsSectionProps> = ({
  draft,
  setDraft,
  testing,
  setTesting,
}) => {
  const { showToast } = useApp();
  const [dmCacheStats, setDmCacheStats] = useState<DanmakuCacheStats | null>(null);

  const loadDmStats = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      setDmCacheStats(await api.danmakuCacheStats());
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadDmStats();
  }, [loadDmStats]);

  return (
    <div className={SETTINGS_CARD_CLS}>
      <div className="flex items-center justify-between">
        <h2 className="text-base font-bold">弹幕配置</h2>
        <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
          <input
            type="checkbox"
            checked={draft.danmaku.enabled}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                danmaku: { ...prev.danmaku, enabled: e.target.checked },
              }))
            }
            className="accent-brand-500 w-4 h-4"
          />
          <span>启用</span>
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
        <div>
          <label className={SETTINGS_LABEL_CLS}>弹幕源</label>
          <Select
            value={draft.danmaku.sourceType}
            onChange={(v) =>
              setDraft((prev) => ({
                ...prev,
                danmaku: { ...prev.danmaku, sourceType: v },
              }))
            }
            options={[
              { value: 'builtin', label: '内置弹幕源' },
              { value: 'custom', label: '自定义弹幕源' },
            ]}
          />
        </div>
        <label className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/60 cursor-pointer min-h-[38px]">
          <span className="text-xs font-semibold">自动匹配弹幕</span>
          <input
            type="checkbox"
            checked={draft.danmaku.autoMatch}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                danmaku: { ...prev.danmaku, autoMatch: e.target.checked },
              }))
            }
            className="accent-brand-500 w-4 h-4"
          />
        </label>
      </div>

      {draft.danmaku.sourceType === 'custom' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className={SETTINGS_LABEL_CLS}>自定义 API 地址</label>
            <input
              type="text"
              value={draft.danmaku.apiBase}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  danmaku: { ...prev.danmaku, apiBase: e.target.value },
                }))
              }
              placeholder="http://localhost:9321"
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>API Token（可选）</label>
            <input
              type="text"
              value={draft.danmaku.apiToken}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  danmaku: { ...prev.danmaku, apiToken: e.target.value },
                }))
              }
              placeholder="87654321"
              className={SETTINGS_INPUT_CLS}
            />
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
        <div>
          <label className={SETTINGS_LABEL_CLS}>单集弹幕上限</label>
          <input
            type="number"
            min={200}
            max={30000}
            step={500}
            value={draft.danmaku.maxCount}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                danmaku: { ...prev.danmaku, maxCount: Number(e.target.value) },
              }))
            }
            className={SETTINGS_INPUT_CLS}
          />
        </div>
        <div className="px-3.5 py-2.5 rounded-xl bg-brand-500/8 border border-brand-500/20 text-[11px] text-gray-600 dark:text-gray-300 leading-relaxed">
          字体大小、速度、位置、显示区域、透明度、描边与字体等样式设置已移至播放器控制栏的「弹幕设置」中，支持实时调节。
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {(
          [
            { key: 'heatmapEnabled', label: '弹幕热力图' },
            { key: 'traditionalToSimplified', label: '弹幕繁转简' },
            { key: 'preloadNext', label: '预加载下一集' },
            { key: 'defaultAutoLoad', label: '自动加载弹幕' },
          ] as const
        ).map((item) => (
          <label
            key={item.key}
            className="flex items-center justify-between gap-2 px-3.5 py-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50 cursor-pointer"
          >
            <span className="text-xs font-semibold truncate">{item.label}</span>
            <input
              type="checkbox"
              checked={Boolean(draft.danmaku[item.key])}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  danmaku: { ...prev.danmaku, [item.key]: e.target.checked },
                }))
              }
              className="accent-brand-500 w-4 h-4 flex-shrink-0"
            />
          </label>
        ))}
      </div>

      <div className="flex items-center justify-between flex-wrap gap-3 pt-2 border-t border-gray-200/60 dark:border-gray-800">
        <button
          type="button"
          disabled={testing === 'danmaku'}
          onClick={async () => {
            setTesting('danmaku');
            try {
              const msg = await api.danmakuTestConnection(draft.danmaku);
              showToast(msg, 'success');
            } catch (e) {
              showToast(getErrorMessage(e, '弹幕源连接失败'), 'error');
            } finally {
              setTesting(null);
            }
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
        >
          {testing === 'danmaku' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5" />
          )}
          <span>测试弹幕源</span>
        </button>

        <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
          {dmCacheStats && (
            <span>
              本地缓存: {dmCacheStats.count} 集 ({formatBytes(dmCacheStats.totalBytes)})
            </span>
          )}
          <button
            type="button"
            onClick={async () => {
              const n = await api.danmakuClearCache(false);
              await loadDmStats();
              showToast(`已清理 ${n} 条弹幕缓存`, 'info');
            }}
            className="px-3 py-1.5 rounded-lg bg-red-500/12 hover:bg-red-500/20 text-red-500 font-medium"
          >
            清空弹幕缓存
          </button>
        </div>
      </div>
    </div>
  );
};
