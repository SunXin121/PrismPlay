import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Image as ImageIcon,
  RotateCcw,
  Save,
  Sparkles,
} from 'lucide-react';
import { Drawer } from '@/components/Drawer';
import { Select } from '@/components/Select';
import { useApp } from '@/store/appStore';
import type { HomeModuleConfig, HomeSettings } from '@/types';

const DEFAULT_MODULES: HomeModuleConfig[] = [
  { id: 'movies', label: '热门电影', enabled: true },
  { id: 'duanju', label: '热播短剧', enabled: true },
  { id: 'bangumi', label: '新番放送', enabled: true },
  { id: 'tvs', label: '热门剧集', enabled: true },
  { id: 'shows', label: '热门综艺', enabled: true },
  { id: 'upcoming', label: '即将上映', enabled: true },
];

interface HomeCustomizeDrawerProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (prevBannerSource: string, nextBannerSource: string) => void;
}

export const HomeCustomizeDrawer: React.FC<HomeCustomizeDrawerProps> = ({
  open,
  onClose,
  onSaved,
}) => {
  const { settings, updateSettings } = useApp();
  const [draft, setDraft] = useState<HomeSettings>(settings.home);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setDraft(settings.home);
  }, [open, settings.home]);

  const moveModule = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0) return;
    setDraft((prev) => {
      const next = [...prev.modules];
      if (from >= next.length || to >= next.length) return prev;
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return { ...prev, modules: next };
    });
  };

  const toggleModule = (id: string, enabled: boolean) => {
    setDraft((prev) => ({
      ...prev,
      modules: prev.modules.map((m) => (m.id === id ? { ...m, enabled } : m)),
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    const prevSource = settings.home.bannerDataSource;
    try {
      await updateSettings({ ...settings, home: draft });
      onSaved?.(prevSource, draft.bannerDataSource);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="首页设置"
      placement="right"
      widthClass="w-full max-w-md"
    >
      <div className="space-y-5 text-xs pb-6">
        {/* Banner Controls */}
        <section className="space-y-3 p-3.5 rounded-2xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/70 dark:border-gray-700/70">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sm">顶部轮播图</span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={draft.bannerEnabled}
                onChange={(e) => setDraft({ ...draft, bannerEnabled: e.target.checked })}
                className="accent-brand-500 w-4 h-4"
              />
              <span>显示</span>
            </label>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {[
              { id: 'douban', label: '豆瓣热门' },
              { id: 'tx', label: '腾讯视频' },
              { id: 'tmdb', label: 'TMDB' },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setDraft({ ...draft, bannerDataSource: s.id })}
                className={`py-2 rounded-xl font-semibold border transition-colors ${
                  draft.bannerDataSource === s.id
                    ? 'bg-brand-500 text-white border-brand-400 shadow-sm'
                    : 'bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-700'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div>
            <div className="flex justify-between text-[11px] text-gray-500 dark:text-gray-400 mb-1">
              <span>轮播图高度</span>
              <span className="font-mono">{Math.round(draft.bannerHeightScale * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.6}
              max={1.5}
              step={0.05}
              value={draft.bannerHeightScale}
              onChange={(e) => setDraft({ ...draft, bannerHeightScale: Number(e.target.value) })}
              className="prism-slider w-full"
            />
          </div>
        </section>

        {/* 6 Modules Drag & Drop Sort */}
        <section className="space-y-2.5 p-3.5 rounded-2xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/70 dark:border-gray-700/70">
          <div className="flex items-center justify-between">
            <div className="font-bold text-sm">首页模块</div>
            <button
              type="button"
              onClick={() =>
                setDraft({ ...draft, modules: DEFAULT_MODULES.map((m) => ({ ...m })) })
              }
              className="inline-flex items-center gap-1 text-[11px] text-gray-500 hover:text-brand-500"
            >
              <RotateCcw className="w-3 h-3" />
              重置
            </button>
          </div>

          <div className="space-y-1.5">
            {draft.modules.map((mod, idx) => (
              <div
                key={mod.id}
                draggable
                onDragStart={() => setDragIndex(idx)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOverIndex(idx);
                }}
                onDragLeave={() => {
                  if (overIndex === idx) setOverIndex(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragIndex !== null && dragIndex !== idx) {
                    moveModule(dragIndex, idx);
                  }
                  setDragIndex(null);
                  setOverIndex(null);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setOverIndex(null);
                }}
                className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl border bg-white dark:bg-gray-900 transition-all cursor-grab active:cursor-grabbing ${
                  overIndex === idx && dragIndex !== idx
                    ? 'border-brand-500 ring-2 ring-brand-500/25'
                    : 'border-gray-200/80 dark:border-gray-700/80'
                } ${!mod.enabled ? 'opacity-55' : ''}`}
              >
                <GripVertical className="w-4 h-4 text-gray-400 flex-shrink-0" />
                <span className="font-mono text-[10px] text-gray-400 w-4">{idx + 1}</span>
                <span className="font-semibold flex-1 truncate">{mod.label}</span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveModule(idx, idx - 1)}
                    className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-30"
                    title="上移"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === draft.modules.length - 1}
                    onClick={() => moveModule(idx, idx + 1)}
                    className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-30"
                    title="下移"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                </div>
                <input
                  type="checkbox"
                  checked={mod.enabled}
                  onChange={(e) => toggleModule(mod.id, e.target.checked)}
                  className="accent-brand-500 w-4 h-4 ml-1 cursor-pointer"
                />
              </div>
            ))}
          </div>
        </section>

        {/* Visual Extras: Badge style, Fireworks, Background */}
        <section className="space-y-3 p-3.5 rounded-2xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/70 dark:border-gray-700/70">
          <div className="font-bold text-sm flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-brand-500" />
            <span>氛围与徽章</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-gray-500 dark:text-gray-400 mb-1">
                评分徽章样式
              </label>
              <Select
                size="sm"
                variant="subtle"
                value={draft.rateBadgeStyle}
                onChange={(v) => setDraft({ ...draft, rateBadgeStyle: v })}
                options={[
                  { value: 'flag', label: '锦旗' },
                  { value: 'medal', label: '勋章' },
                  { value: 'default', label: '默认' },
                ]}
              />
            </div>
            <div>
              <label className="block text-[11px] text-gray-500 dark:text-gray-400 mb-1">
                节日烟花
              </label>
              <Select
                size="sm"
                variant="subtle"
                value={draft.festiveFireworks}
                onChange={(v) => setDraft({ ...draft, festiveFireworks: v })}
                options={[
                  { value: 'auto', label: '自动' },
                  { value: 'on', label: '开启' },
                  { value: 'off', label: '关闭' },
                ]}
              />
            </div>
          </div>

          <div>
            <label className="flex items-center gap-1 text-[11px] text-gray-500 dark:text-gray-400 mb-1">
              <ImageIcon className="w-3.5 h-3.5" />
              首页自定义背景图 URL
            </label>
            <input
              type="text"
              value={draft.customBackgroundUrl}
              onChange={(e) => setDraft({ ...draft, customBackgroundUrl: e.target.value })}
              placeholder="留空则使用默认渐变背景"
              className="w-full px-3 py-1.5 rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 font-mono text-[11px]"
            />
          </div>

          {draft.customBackgroundUrl.trim() && (
            <div>
              <div className="flex justify-between text-[11px] text-gray-500 dark:text-gray-400 mb-1">
                <span>背景图不透明度</span>
                <span className="font-mono">
                  {Math.round(draft.customBackgroundOpacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.85}
                step={0.05}
                value={draft.customBackgroundOpacity}
                onChange={(e) =>
                  setDraft({ ...draft, customBackgroundOpacity: Number(e.target.value) })
                }
                className="prism-slider w-full"
              />
            </div>
          )}
        </section>

        <div className="flex items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 font-medium"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white font-semibold shadow-sm disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? '保存中...' : '保存'}</span>
          </button>
        </div>
      </div>
    </Drawer>
  );
};
