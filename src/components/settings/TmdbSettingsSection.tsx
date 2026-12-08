import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CheckSquare, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { CapsuleSwitch } from '@/components/CapsuleSwitch';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { useApp } from '@/store/appStore';
import {
  SETTINGS_CARD_CLS,
  SETTINGS_INPUT_CLS,
  SETTINGS_LABEL_CLS,
  type SettingsSectionProps,
} from './shared';

type MetaSubTab = 'douban' | 'anime' | 'tmdb' | 'custom';

const DOUBAN_PROXY_OPTIONS = [
  { value: 'direct', label: '直连' },
  { value: 'cmliussss-cdn-tencent', label: '腾讯云 CDN' },
  { value: 'cmliussss-cdn-ali', label: '阿里云 CDN' },
  { value: 'cors-proxy-zwei', label: 'CORS 代理' },
  { value: 'custom', label: '自定义代理' },
];

const DOUBAN_IMG_OPTIONS = [
  { value: 'local', label: '本地代理（推荐）' },
  { value: 'cdn-tencent', label: '腾讯云 CDN' },
  { value: 'cdn-ali', label: '阿里云 CDN' },
  { value: 'direct', label: '直连' },
  { value: 'custom', label: '自定义地址' },
];

const BANGUMI_SOURCE_OPTIONS = [
  { value: 'direct', label: '官方直连' },
  { value: 'sakura', label: '镜像站' },
  { value: 'proxy', label: '代理' },
  { value: 'custom-baseurl', label: '自定义地址' },
];

const PRESET_CUSTOM_CATEGORIES: Array<{ name: string; type: 'movie' | 'tv'; query: string }> = [
  { name: '豆瓣 Top250', type: 'movie', query: 'top250' },
  { name: '经典高分', type: 'movie', query: '经典' },
  { name: '热门科幻', type: 'movie', query: '科幻' },
  { name: '热门悬疑', type: 'tv', query: '悬疑' },
  { name: '国产短剧', type: 'tv', query: '短剧' },
];

export const TmdbSettingsSection: React.FC<SettingsSectionProps> = ({
  draft,
  setDraft,
  testing,
  setTesting,
}) => {
  const { showToast } = useApp();
  const [subTab, setSubTab] = useState<MetaSubTab>('douban');
  const [newCatName, setNewCatName] = useState('');
  const [newCatType, setNewCatType] = useState<'movie' | 'tv'>('movie');
  const [newCatQuery, setNewCatQuery] = useState('');
  const [clearingCache, setClearingCache] = useState(false);

  // Multi-select batch state for custom categories
  const [batchMode, setBatchMode] = useState(false);
  const [selectedCatKeys, setSelectedCatKeys] = useState<Set<string>>(() => new Set());
  const [confirmCatAction, setConfirmCatAction] = useState<'selected' | 'all' | null>(null);

  const getCatKey = (cat: { type: string; query: string }) => `${cat.type}::${cat.query}`;

  const customCatKeys = useMemo(
    () => Array.from(new Set(draft.customCategories.map((c) => getCatKey(c)))),
    [draft.customCategories]
  );

  const unaddedPresets = useMemo(
    () =>
      PRESET_CUSTOM_CATEGORIES.filter(
        (p) => !draft.customCategories.some((c) => c.type === p.type && c.query.trim() === p.query)
      ),
    [draft.customCategories]
  );

  useEffect(() => {
    if (subTab !== 'custom') {
      setBatchMode(false);
      setSelectedCatKeys(new Set());
    }
  }, [subTab]);

  useEffect(() => {
    if (selectedCatKeys.size === 0) return;
    const valid = new Set(customCatKeys);
    setSelectedCatKeys((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (valid.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [customCatKeys, selectedCatKeys.size]);

  const selectedCatCount = useMemo(
    () => customCatKeys.filter((k) => selectedCatKeys.has(k)).length,
    [customCatKeys, selectedCatKeys]
  );
  const allCatsSelected =
    customCatKeys.length > 0 && customCatKeys.every((k) => selectedCatKeys.has(k));

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedCatKeys(new Set());
  }, []);

  const toggleCatKey = useCallback((key: string) => {
    setSelectedCatKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const handleToggleSelectAll = useCallback(() => {
    setSelectedCatKeys(allCatsSelected ? new Set() : new Set(customCatKeys));
  }, [allCatsSelected, customCatKeys]);

  const handleInvertSelection = useCallback(() => {
    setSelectedCatKeys((prev) => {
      const next = new Set<string>();
      for (const k of customCatKeys) {
        if (!prev.has(k)) next.add(k);
      }
      return next;
    });
  }, [customCatKeys]);

  const handleAddAllPresets = () => {
    if (unaddedPresets.length === 0) {
      showToast('全部预设分类均已添加', 'info');
      return;
    }
    const addedCount = unaddedPresets.length;
    setDraft((prev) => ({
      ...prev,
      customCategories: [
        ...prev.customCategories,
        ...unaddedPresets.map((p) => ({
          name: p.name,
          type: p.type,
          query: p.query,
          from: 'custom' as const,
        })),
      ],
    }));
    showToast(`已批量添加 ${addedCount} 个预设分类，记得保存设置`, 'success');
  };

  const handleConfirmCatDelete = () => {
    if (confirmCatAction === 'selected') {
      const toRemove = new Set(selectedCatKeys);
      const removedCount = draft.customCategories.filter((c) => toRemove.has(getCatKey(c))).length;
      if (removedCount > 0) {
        setDraft((prev) => ({
          ...prev,
          customCategories: prev.customCategories.filter((c) => !toRemove.has(getCatKey(c))),
        }));
        setSelectedCatKeys(new Set());
        showToast(`已移除 ${removedCount} 个自定义分类，记得保存设置`, 'info');
      }
    } else if (confirmCatAction === 'all') {
      const total = draft.customCategories.length;
      if (total > 0) {
        setDraft((prev) => ({ ...prev, customCategories: [] }));
        exitBatchMode();
        showToast(`已清空全部 ${total} 个自定义分类，记得保存设置`, 'info');
      }
    }
    setConfirmCatAction(null);
  };

  // Merge any config.json imported custom categories when first opening tab
  useEffect(() => {
    if (!isTauriRuntime() || subTab !== 'custom') return;
    api
      .listCustomCategories()
      .then((merged) => {
        if (merged.length > draft.customCategories.length) {
          setDraft((prev) => ({ ...prev, customCategories: merged }));
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab]);

  const addCategory = (item: { name: string; type: 'movie' | 'tv'; query: string }) => {
    const name = item.name.trim();
    const query = item.query.trim();
    if (!name || !query) {
      showToast('请填写分类名称与豆瓣标签关键词', 'error');
      return;
    }
    const exists = draft.customCategories.some(
      (c) => c.type === item.type && c.query.trim() === query
    );
    if (exists) {
      showToast('该类型与标签已存在', 'info');
      return;
    }
    setDraft((prev) => ({
      ...prev,
      customCategories: [
        ...prev.customCategories,
        { name, type: item.type, query, from: 'custom' },
      ],
    }));
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <CapsuleSwitch
          size="sm"
          active={subTab}
          onChange={(v) => setSubTab(v as MetaSubTab)}
          options={[
            { label: '豆瓣', value: 'douban' },
            { label: '动漫时刻表', value: 'anime' },
            { label: 'TMDB', value: 'tmdb' },
            {
              label: '自定义分类',
              value: 'custom',
              badge: draft.customCategories.length || undefined,
            },
          ]}
        />

        <button
          type="button"
          disabled={clearingCache}
          onClick={async () => {
            setClearingCache(true);
            try {
              await api.doubanClearCache();
              showToast('已清空豆瓣 / 动漫 / TMDB 内存缓存', 'success');
            } catch (e) {
              showToast(getErrorMessage(e, '清理缓存失败'), 'error');
            } finally {
              setClearingCache(false);
            }
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${clearingCache ? 'animate-spin' : ''}`} />
          <span>清空缓存</span>
        </button>
      </div>

      {subTab === 'douban' && (
        <div className={SETTINGS_CARD_CLS}>
          <h2 className="text-base font-bold">豆瓣数据源</h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={SETTINGS_LABEL_CLS}>主数据代理</label>
              <Select
                value={draft.douban.primaryProxyType}
                onChange={(v) =>
                  setDraft((prev) => ({
                    ...prev,
                    douban: { ...prev.douban, primaryProxyType: v },
                  }))
                }
                options={DOUBAN_PROXY_OPTIONS}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>备用数据代理</label>
              <Select
                value={draft.douban.backupProxyType}
                onChange={(v) =>
                  setDraft((prev) => ({
                    ...prev,
                    douban: { ...prev.douban, backupProxyType: v },
                  }))
                }
                options={DOUBAN_PROXY_OPTIONS}
              />
            </div>
          </div>

          {(draft.douban.primaryProxyType === 'custom' ||
            draft.douban.backupProxyType === 'custom') && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={SETTINGS_LABEL_CLS}>主自定义代理 / 反代 URL</label>
                <input
                  type="text"
                  value={draft.douban.primaryProxyUrl}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      douban: { ...prev.douban, primaryProxyUrl: e.target.value },
                    }))
                  }
                  placeholder="https://proxy.example/?url= 或 socks5://127.0.0.1:1080"
                  className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
                />
              </div>
              <div>
                <label className={SETTINGS_LABEL_CLS}>备用自定义代理 / 反代 URL</label>
                <input
                  type="text"
                  value={draft.douban.backupProxyUrl}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      douban: { ...prev.douban, backupProxyUrl: e.target.value },
                    }))
                  }
                  placeholder="https://backup.example/?url= 或 http://127.0.0.1:7890"
                  className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={SETTINGS_LABEL_CLS}>图片代理</label>
              <Select
                value={draft.douban.imageProxyMode}
                onChange={(v) =>
                  setDraft((prev) => ({
                    ...prev,
                    douban: { ...prev.douban, imageProxyMode: v },
                  }))
                }
                options={DOUBAN_IMG_OPTIONS}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>请求间隔 (ms)</label>
              <input
                type="number"
                min={0}
                max={3000}
                step={50}
                value={draft.douban.minIntervalMs}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    douban: {
                      ...prev.douban,
                      minIntervalMs: Math.max(0, Number(e.target.value) || 0),
                    },
                  }))
                }
                className={SETTINGS_INPUT_CLS}
              />
            </div>
          </div>

          {draft.douban.imageProxyMode === 'custom' && (
            <div>
              <label className={SETTINGS_LABEL_CLS}>自定义豆瓣图片反代地址</label>
              <input
                type="text"
                value={draft.douban.imageCustomBaseUrl}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    douban: { ...prev.douban, imageCustomBaseUrl: e.target.value },
                  }))
                }
                placeholder="https://img.mycdn.com 或 https://proxy.example/?url={url}"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
              />
            </div>
          )}

          <div>
            <label className={SETTINGS_LABEL_CLS}>豆瓣 Cookie（可选）</label>
            <input
              type="password"
              value={draft.douban.cookie}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  douban: { ...prev.douban, cookie: e.target.value },
                }))
              }
              placeholder="留空即可使用公开接口"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end pt-2 border-t border-gray-200/60 dark:border-gray-800">
            <label className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/60 cursor-pointer min-h-[38px]">
              <span className="text-xs font-semibold">启用豆瓣短评</span>
              <input
                type="checkbox"
                checked={draft.douban.enableComments}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    douban: { ...prev.douban, enableComments: e.target.checked },
                  }))
                }
                className="accent-brand-500 w-4 h-4 flex-shrink-0"
              />
            </label>

            <div>
              <label className={SETTINGS_LABEL_CLS}>相关推荐数据源</label>
              <Select
                value={draft.douban.recommendationSource}
                onChange={(v) =>
                  setDraft((prev) => ({
                    ...prev,
                    douban: { ...prev.douban, recommendationSource: v },
                  }))
                }
                options={[
                  { value: 'mixed', label: '混合推荐' },
                  { value: 'douban', label: '豆瓣' },
                  { value: 'tmdb', label: 'TMDB' },
                ]}
              />
            </div>
          </div>

          <button
            type="button"
            disabled={testing === 'douban'}
            onClick={async () => {
              setTesting('douban');
              try {
                const msg = await api.doubanTestConnection(draft.douban);
                showToast(msg, 'success');
              } catch (e) {
                showToast(getErrorMessage(e, '豆瓣连接失败'), 'error');
              } finally {
                setTesting(null);
              }
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
          >
            {testing === 'douban' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>测试连接</span>
          </button>
        </div>
      )}

      {subTab === 'anime' && (
        <div className={SETTINGS_CARD_CLS}>
          <h2 className="text-base font-bold">动漫时刻表</h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={SETTINGS_LABEL_CLS}>Bangumi 主源</label>
              <Select
                value={draft.anime.bangumiSource}
                onChange={(v) =>
                  setDraft((prev) => ({
                    ...prev,
                    anime: { ...prev.anime, bangumiSource: v },
                  }))
                }
                options={BANGUMI_SOURCE_OPTIONS}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>Bangumi 备用源</label>
              <Select
                value={draft.anime.bangumiBackupSource}
                onChange={(v) =>
                  setDraft((prev) => ({
                    ...prev,
                    anime: { ...prev.anime, bangumiBackupSource: v },
                  }))
                }
                options={[...BANGUMI_SOURCE_OPTIONS, { value: 'none', label: '禁用' }]}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={SETTINGS_LABEL_CLS}>默认时刻表源</label>
              <Select
                value={draft.anime.scheduleSource}
                onChange={(v) =>
                  setDraft((prev) => ({
                    ...prev,
                    anime: { ...prev.anime, scheduleSource: v },
                  }))
                }
                options={[
                  { value: 'auto', label: '自动' },
                  { value: 'anilist', label: 'AniList' },
                  { value: 'bangumi', label: 'Bangumi' },
                  { value: 'yuc', label: "YuC's Anime List" },
                ]}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>图片代理</label>
              <Select
                value={draft.anime.bangumiImageMode}
                onChange={(v) =>
                  setDraft((prev) => ({
                    ...prev,
                    anime: { ...prev.anime, bangumiImageMode: v },
                  }))
                }
                options={[
                  { value: 'local', label: '本地代理（推荐）' },
                  { value: 'direct', label: '直连' },
                  { value: 'custom', label: '自定义地址' },
                ]}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={SETTINGS_LABEL_CLS}>自定义 Bangumi API BaseURL（可选）</label>
              <input
                type="text"
                value={draft.anime.bangumiCustomBaseUrl}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    anime: { ...prev.anime, bangumiCustomBaseUrl: e.target.value },
                  }))
                }
                placeholder="https://api.bgm.tv"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>HTTP / SOCKS5 代理（可选，供三源共用）</label>
              <input
                type="text"
                value={draft.anime.bangumiProxyUrl}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    anime: { ...prev.anime, bangumiProxyUrl: e.target.value },
                  }))
                }
                placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
              />
            </div>
          </div>

          {draft.anime.bangumiImageMode === 'custom' && (
            <div>
              <label className={SETTINGS_LABEL_CLS}>自定义 Bangumi 图片源 BaseURL</label>
              <input
                type="text"
                value={draft.anime.bangumiImageCustomBaseUrl}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    anime: { ...prev.anime, bangumiImageCustomBaseUrl: e.target.value },
                  }))
                }
                placeholder="https://lain.bgm.lat 或 https://proxy.example/?url={url}"
                className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
              />
            </div>
          )}

          <button
            type="button"
            disabled={testing === 'anime'}
            onClick={async () => {
              setTesting('anime');
              try {
                const msg = await api.animeTestConnection(draft.anime);
                showToast(msg, 'success');
              } catch (e) {
                showToast(getErrorMessage(e, 'Bangumi 连接失败'), 'error');
              } finally {
                setTesting(null);
              }
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-pink-600 hover:bg-pink-500 text-white disabled:opacity-50"
          >
            {testing === 'anime' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>测试连接</span>
          </button>
        </div>
      )}

      {subTab === 'tmdb' && (
        <div className={SETTINGS_CARD_CLS}>
          <h2 className="text-base font-bold">TMDB</h2>

          <div>
            <label className={SETTINGS_LABEL_CLS}>TMDB API Key / Bearer Token</label>
            <textarea
              rows={2}
              value={draft.tmdb.apiKey}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, tmdb: { ...prev.tmdb, apiKey: e.target.value } }))
              }
              placeholder="填入 TMDB API Key，多个 Key 可用英文逗号分隔自动轮询"
              className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={SETTINGS_LABEL_CLS}>API Base URL（可填反代）</label>
              <input
                type="text"
                value={draft.tmdb.apiBaseUrl}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    tmdb: { ...prev.tmdb, apiBaseUrl: e.target.value },
                  }))
                }
                placeholder="https://api.themoviedb.org"
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>图片 CDN Base URL（可填反代）</label>
              <input
                type="text"
                value={draft.tmdb.imageBaseUrl}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    tmdb: { ...prev.tmdb, imageBaseUrl: e.target.value },
                  }))
                }
                placeholder="https://image.tmdb.org"
                className={SETTINGS_INPUT_CLS}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={SETTINGS_LABEL_CLS}>HTTP / SOCKS5 代理（可选）</label>
              <input
                type="text"
                value={draft.tmdb.proxyUrl}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    tmdb: { ...prev.tmdb, proxyUrl: e.target.value },
                  }))
                }
                placeholder="例如：http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div>
              <label className={SETTINGS_LABEL_CLS}>语言</label>
              <Select
                value={draft.tmdb.language}
                onChange={(v) =>
                  setDraft((prev) => ({
                    ...prev,
                    tmdb: { ...prev.tmdb, language: v },
                  }))
                }
                options={[
                  { value: 'zh-CN', label: '简体中文' },
                  { value: 'zh-TW', label: '繁體中文' },
                  { value: 'en-US', label: 'English' },
                  { value: 'ja-JP', label: '日本語' },
                ]}
              />
            </div>
          </div>

          <button
            type="button"
            disabled={testing === 'tmdb'}
            onClick={async () => {
              setTesting('tmdb');
              try {
                const msg = await api.tmdbTestConnection(draft.tmdb);
                showToast(msg, 'success');
              } catch (e) {
                showToast(getErrorMessage(e, 'TMDB 连接失败'), 'error');
              } finally {
                setTesting(null);
              }
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
          >
            {testing === 'tmdb' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" />
            )}
            <span>测试连接</span>
          </button>
        </div>
      )}

      {subTab === 'custom' && (
        <div className={SETTINGS_CARD_CLS}>
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-base font-bold">自定义分类</h2>
            <button
              type="button"
              disabled={draft.customCategories.length === 0 && !batchMode}
              onClick={() => (batchMode ? exitBatchMode() : setBatchMode(true))}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors disabled:opacity-45 ${
                batchMode
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                  : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 border-transparent'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>{batchMode ? '退出批量' : '批量操作'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-gray-400 mr-1">快捷添加：</span>
            {PRESET_CUSTOM_CATEGORIES.map((p) => {
              const alreadyAdded = draft.customCategories.some(
                (c) => c.type === p.type && c.query.trim() === p.query
              );
              return (
                <button
                  key={`${p.type}-${p.query}`}
                  type="button"
                  disabled={alreadyAdded}
                  onClick={() => addCategory(p)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
                    alreadyAdded
                      ? 'bg-gray-100 dark:bg-gray-800/70 text-gray-400 border-gray-200 dark:border-gray-700 opacity-60 cursor-default'
                      : 'bg-brand-500/10 hover:bg-brand-500/20 text-brand-700 dark:text-brand-300 border-brand-500/25'
                  }`}
                >
                  {alreadyAdded ? `✓ ${p.name}` : `+ ${p.name}`}
                </button>
              );
            })}
            {unaddedPresets.length > 0 && (
              <button
                type="button"
                onClick={handleAddAllPresets}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-brand-600 hover:bg-brand-500 text-white transition-colors"
              >
                <Plus className="w-3 h-3" />
                <span>批量添加预设 ({unaddedPresets.length})</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
            <div className="sm:col-span-4">
              <label className={SETTINGS_LABEL_CLS}>显示名称</label>
              <input
                type="text"
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder="例如：华语佳片"
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={SETTINGS_LABEL_CLS}>类型</label>
              <Select
                value={newCatType}
                onChange={(v) => setNewCatType(v)}
                options={[
                  { value: 'movie' as const, label: '电影' },
                  { value: 'tv' as const, label: '剧集' },
                ]}
              />
            </div>
            <div className="sm:col-span-4">
              <label className={SETTINGS_LABEL_CLS}>豆瓣标签</label>
              <input
                type="text"
                value={newCatQuery}
                onChange={(e) => setNewCatQuery(e.target.value)}
                placeholder="例如：华语 / top250 / 纪录片"
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div className="sm:col-span-2">
              <button
                type="button"
                onClick={() => {
                  addCategory({ name: newCatName, type: newCatType, query: newCatQuery });
                  setNewCatName('');
                  setNewCatQuery('');
                }}
                className="w-full inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>添加</span>
              </button>
            </div>
          </div>

          {batchMode && (
            <BatchActionBar
              selectedCount={selectedCatCount}
              totalCount={customCatKeys.length}
              allSelected={allCatsSelected}
              onToggleSelectAll={handleToggleSelectAll}
              onInvertSelection={handleInvertSelection}
              onClearSelection={() => setSelectedCatKeys(new Set())}
              onExit={exitBatchMode}
            >
              <button
                type="button"
                disabled={selectedCatCount === 0}
                onClick={() => setConfirmCatAction('selected')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-red-600 hover:bg-red-500 text-white disabled:opacity-45 transition-colors"
              >
                <Trash2 className="w-3 h-3" />
                <span>删除所选</span>
              </button>
              <button
                type="button"
                disabled={draft.customCategories.length === 0}
                onClick={() => setConfirmCatAction('all')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-red-500/15 hover:bg-red-500/25 text-red-600 dark:text-red-300 disabled:opacity-45 transition-colors"
              >
                <span>清空全部</span>
              </button>
            </BatchActionBar>
          )}

          {draft.customCategories.length === 0 ? (
            <div className="py-8 text-center text-xs text-gray-400 rounded-xl border border-dashed border-gray-300 dark:border-gray-700">
              暂无自定义分类
            </div>
          ) : (
            <div className="divide-y divide-gray-200/60 dark:divide-gray-800 rounded-xl border border-gray-200/70 dark:border-gray-800 overflow-hidden">
              {draft.customCategories.map((cat, idx) => {
                const catKey = getCatKey(cat);
                const isSelected = batchMode && selectedCatKeys.has(catKey);
                return (
                  <div
                    key={`${catKey}-${idx}`}
                    onClick={batchMode ? () => toggleCatKey(catKey) : undefined}
                    className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs transition-colors ${
                      batchMode ? 'cursor-pointer' : ''
                    } ${
                      isSelected
                        ? 'bg-brand-500/12'
                        : 'bg-gray-50/70 dark:bg-gray-800/40'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {batchMode && (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleCatKey(catKey)}
                          aria-label={`选择分类 ${cat.name}`}
                          className="accent-brand-500 w-4 h-4 flex-shrink-0 cursor-pointer"
                        />
                      )}
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          cat.type === 'movie'
                            ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                            : 'bg-purple-500/15 text-purple-600 dark:text-purple-300'
                        }`}
                      >
                        {cat.type === 'movie' ? '电影' : '剧集'}
                      </span>
                      <span className="font-semibold truncate">{cat.name}</span>
                      <span className="text-gray-400 font-mono truncate">tag={cat.query}</span>
                      {cat.from === 'config' && (
                        <span className="px-1.5 py-0.5 rounded bg-gray-200 dark:bg-gray-700 text-[10px]">
                          订阅导入
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDraft((prev) => ({
                          ...prev,
                          customCategories: prev.customCategories.filter((_, i) => i !== idx),
                        }));
                      }}
                      className="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-500/10"
                      title="删除分类"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmCatAction !== null}
        title={confirmCatAction === 'all' ? '清空全部自定义分类' : '删除所选自定义分类'}
        description={
          confirmCatAction === 'all'
            ? `确定要移除全部 ${draft.customCategories.length} 个自定义分类吗？移除后请保存设置以持久化生效。`
            : `确定要移除选中的 ${selectedCatCount} 个自定义分类吗？移除后请保存设置以持久化生效。`
        }
        confirmLabel={confirmCatAction === 'all' ? '确认清空' : '确认删除'}
        variant="danger"
        onConfirm={handleConfirmCatDelete}
        onCancel={() => setConfirmCatAction(null)}
      />
    </div>
  );
};
