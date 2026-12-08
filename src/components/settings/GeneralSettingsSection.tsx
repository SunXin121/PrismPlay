import React from 'react';
import { Select } from '@/components/Select';
import {
  SETTINGS_CARD_CLS,
  SETTINGS_INPUT_CLS,
  SETTINGS_LABEL_CLS,
  type SettingsSectionProps,
} from './shared';
import type { NavFeatureFlags } from '@/types';

const NAV_TOGGLE_ITEMS: Array<{
  key: keyof NavFeatureFlags;
  label: string;
}> = [
  { key: 'discover', label: '影视分类' },
  { key: 'pansou', label: '网盘搜索' },
  { key: 'sourceSearch', label: '源站寻片' },
  { key: 'advancedRecommendation', label: '高级推荐' },
  { key: 'live', label: '电视直播' },
  { key: 'webLive', label: '网络直播' },
  { key: 'duanju', label: '热门短剧' },
  { key: 'downloads', label: '离线下载' },
];

export const GeneralSettingsSection: React.FC<SettingsSectionProps> = ({ draft, setDraft }) => {
  const site = draft.site;

  const updateSite = (patch: Partial<typeof site>) => {
    setDraft((prev) => ({
      ...prev,
      site: { ...prev.site, ...patch },
    }));
  };

  const toggleNav = (key: keyof NavFeatureFlags, checked: boolean) => {
    setDraft((prev) => ({
      ...prev,
      site: {
        ...prev.site,
        navFeatures: {
          ...prev.site.navFeatures,
          [key]: checked,
        },
      },
    }));
  };

  return (
    <div className="space-y-5">
      <div className={SETTINGS_CARD_CLS}>
        <h2 className="text-base font-bold">观看历史</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
          <div>
            <label className={SETTINGS_LABEL_CLS}>最大保留条数</label>
            <input
              type="number"
              min={20}
              max={2000}
              step={20}
              value={site.maxPlayRecords}
              onChange={(e) =>
                updateSite({ maxPlayRecords: Math.max(20, Number(e.target.value) || 200) })
              }
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <label className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/60 cursor-pointer min-h-[38px]">
            <span className="text-xs font-semibold">保存直播观看记录</span>
            <input
              type="checkbox"
              checked={site.saveLivePlayRecords}
              onChange={(e) => updateSite({ saveLivePlayRecords: e.target.checked })}
              className="accent-brand-500 w-4 h-4 flex-shrink-0"
            />
          </label>
        </div>
      </div>

      <div className={SETTINGS_CARD_CLS}>
        <h2 className="text-base font-bold">首页与发现</h2>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className={SETTINGS_LABEL_CLS}>轮播图数据源</label>
            <Select
              value={draft.home.bannerDataSource}
              onChange={(v) =>
                setDraft((prev) => ({
                  ...prev,
                  home: { ...prev.home, bannerDataSource: v },
                }))
              }
              options={[
                { value: 'douban', label: '豆瓣热门' },
                { value: 'tx', label: '腾讯视频' },
                { value: 'tmdb', label: 'TMDB' },
              ]}
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>
              轮播图高度 ({Math.round(draft.home.bannerHeightScale * 100)}%)
            </label>
            <input
              type="range"
              min={0.6}
              max={1.5}
              step={0.05}
              value={draft.home.bannerHeightScale}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  home: { ...prev.home, bannerHeightScale: Number(e.target.value) },
                }))
              }
              className="prism-slider w-full mt-2.5"
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>发现页默认数据源</label>
            <Select
              value={draft.home.discoverDefaultSource}
              onChange={(v) =>
                setDraft((prev) => ({
                  ...prev,
                  home: { ...prev.home, discoverDefaultSource: v },
                }))
              }
              options={[
                { value: 'douban', label: '豆瓣' },
                { value: 'tmdb', label: 'TMDB' },
              ]}
            />
          </div>
        </div>
      </div>

      <div className={SETTINGS_CARD_CLS}>
        <h2 className="text-base font-bold">导航入口</h2>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {NAV_TOGGLE_ITEMS.map((item) => (
            <label
              key={item.key}
              className="flex items-center justify-between gap-3 px-3.5 py-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50 cursor-pointer hover:border-brand-500/40 transition-colors"
            >
              <span className="text-xs font-semibold truncate">{item.label}</span>
              <input
                type="checkbox"
                checked={Boolean(site.navFeatures[item.key])}
                onChange={(e) => toggleNav(item.key, e.target.checked)}
                className="accent-brand-500 w-4 h-4 flex-shrink-0"
              />
            </label>
          ))}
        </div>
      </div>
    </div>
  );
};
