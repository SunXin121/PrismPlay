import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { Loader2, Menu, RotateCcw, Save } from 'lucide-react';
import { Drawer } from '@/components/Drawer';
import {
  ALL_SETTINGS_ITEMS,
  SETTINGS_NAV_GROUPS,
  findSettingsNavItem,
} from '@/components/settings/shared';
import { useApp } from '@/store/appStore';
import type { AppSettings, SettingsSectionId } from '@/types';

const AppearanceSettingsSection = lazy(() =>
  import('@/components/settings/AppearanceSettingsSection').then((m) => ({
    default: m.AppearanceSettingsSection,
  }))
);
const DanmakuSettingsSection = lazy(() =>
  import('@/components/settings/DanmakuSettingsSection').then((m) => ({
    default: m.DanmakuSettingsSection,
  }))
);
const GeneralSettingsSection = lazy(() =>
  import('@/components/settings/GeneralSettingsSection').then((m) => ({
    default: m.GeneralSettingsSection,
  }))
);
const LiveSettingsSection = lazy(() =>
  import('@/components/settings/LiveSettingsSection').then((m) => ({
    default: m.LiveSettingsSection,
  }))
);
const PansouSettingsSection = lazy(() =>
  import('@/components/settings/PansouSettingsSection').then((m) => ({
    default: m.PansouSettingsSection,
  }))
);
const NetdiskSettingsSection = lazy(() =>
  import('@/components/settings/NetdiskSettingsSection').then((m) => ({
    default: m.NetdiskSettingsSection,
  }))
);
const SchedulerSettingsSection = lazy(() =>
  import('@/components/settings/SchedulerSettingsSection').then((m) => ({
    default: m.SchedulerSettingsSection,
  }))
);
const SourcesSettingsSection = lazy(() =>
  import('@/components/settings/SourcesSettingsSection').then((m) => ({
    default: m.SourcesSettingsSection,
  }))
);
const SystemSettingsSection = lazy(() =>
  import('@/components/settings/SystemSettingsSection').then((m) => ({
    default: m.SystemSettingsSection,
  }))
);
const TmdbSettingsSection = lazy(() =>
  import('@/components/settings/TmdbSettingsSection').then((m) => ({
    default: m.TmdbSettingsSection,
  }))
);

interface SettingsPageProps {
  initialTab?: SettingsSectionId;
}

/**
 * Left-right split Management & Settings Center (modeled after MoonTVPlus v226.0.0 admin layout).
 * Each section lives in its own modular component under `src/components/settings/`.
 */
export const SettingsPage: React.FC<SettingsPageProps> = ({ initialTab = 'general' }) => {
  const { settings, updateSettings, replaceRoute } = useApp();
  const [section, setSection] = useState<SettingsSectionId>(initialTab);
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    setSection(initialTab);
  }, [initialTab]);

  const selectSection = (next: SettingsSectionId) => {
    setSection(next);
    replaceRoute({ name: 'settings', tab: next });
    setMobileMenuOpen(false);
  };

  const isDirty = useMemo(
    () => JSON.stringify(draft) !== JSON.stringify(settings),
    [draft, settings]
  );

  const activeMeta = useMemo(() => findSettingsNavItem(section), [section]);
  const ActiveIcon = activeMeta.icon;

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateSettings(draft);
    } finally {
      setSaving(false);
    }
  };

  const renderNavGroups = () => (
    <div className="space-y-4">
      {SETTINGS_NAV_GROUPS.map((group) => (
        <div key={group.id} className="space-y-1">
          <div className="px-3 text-[11px] font-semibold uppercase tracking-wider text-gray-400 dark:text-gray-500">
            {group.label}
          </div>
          {group.items.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectSection(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs sm:text-sm font-medium transition-all text-left ${
                  active
                    ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 ring-1 ring-brand-500/30 shadow-sm'
                    : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100/80 dark:hover:bg-gray-800/70 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 flex-shrink-0" />
                <span className="truncate flex-1">{item.label}</span>
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );

  const renderContent = () => {
    const commonProps = { draft, setDraft, testing, setTesting };
    switch (section) {
      case 'general':
        return <GeneralSettingsSection {...commonProps} />;
      case 'tmdb':
        return <TmdbSettingsSection {...commonProps} />;
      case 'quark':
        return <NetdiskSettingsSection {...commonProps} />;
      case 'pansou':
        return <PansouSettingsSection {...commonProps} />;
      case 'danmaku':
        return <DanmakuSettingsSection {...commonProps} />;
      case 'appearance':
        return <AppearanceSettingsSection {...commonProps} />;
      case 'scheduler':
        return <SchedulerSettingsSection />;
      case 'system':
        return <SystemSettingsSection />;
      case 'sources':
        return <SourcesSettingsSection {...commonProps} />;
      case 'live':
        return <LiveSettingsSection {...commonProps} />;
      default:
        return <GeneralSettingsSection {...commonProps} />;
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-5 animate-fade-in">
      {/* Page Title & Global Save Bar */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="lg:hidden w-9 h-9 rounded-xl flex items-center justify-center bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 text-gray-600 dark:text-gray-300"
            title="打开设置分组导航"
          >
            <Menu className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight flex items-center gap-2.5">
              <span className="w-1.5 h-6 rounded-full bg-brand-500 hidden sm:inline-block" />
              <span>设置</span>
              {isDirty && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/30">
                  未保存
                </span>
              )}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isDirty && (
            <button
              type="button"
              disabled={saving}
              onClick={() => setDraft(settings)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>还原</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 sm:px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-brand-600 hover:bg-brand-500 text-white shadow-md shadow-brand-600/25 disabled:opacity-50 transition-colors"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>保存设置</span>
          </button>
        </div>
      </div>

      {/* Narrow-screen quick horizontal pill strip */}
      <div className="lg:hidden flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-1">
        {ALL_SETTINGS_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => selectSection(item.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium whitespace-nowrap border transition-all ${
                active
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                  : 'bg-white/60 dark:bg-gray-900/50 text-gray-600 dark:text-gray-400 border-gray-200/70 dark:border-gray-800'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Desktop Left-Right Split Pane */}
      <div className="flex flex-col lg:flex-row gap-6 items-start">
        <aside className="hidden lg:block w-60 flex-shrink-0 sticky top-20 rounded-2xl p-3 bg-white/75 dark:bg-gray-900/65 border border-gray-200/70 dark:border-gray-800 backdrop-blur-md shadow-sm max-h-[calc(100vh-6.5rem)] overflow-y-auto scrollbar-hide">
          {renderNavGroups()}
        </aside>

        <section className="flex-1 min-w-0 w-full space-y-4">
          {/* Active Section Context Strip */}
          <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-2xl bg-white/60 dark:bg-gray-900/50 border border-gray-200/60 dark:border-gray-800/80">
            <div className="w-8 h-8 rounded-xl bg-brand-500/15 text-brand-600 dark:text-brand-400 flex items-center justify-center flex-shrink-0">
              <ActiveIcon className="w-4 h-4" />
            </div>
            <h2 className="text-sm sm:text-base font-bold truncate">{activeMeta.label}</h2>
          </div>

          <Suspense
            fallback={
              <div className="flex items-center justify-center py-16 text-xs text-gray-500 dark:text-gray-400">
                <Loader2 className="w-4 h-4 animate-spin text-brand-500 mr-2" />
                <span>加载设置分区中...</span>
              </div>
            }
          >
            {renderContent()}
          </Suspense>
        </section>
      </div>

      {/* Narrow-screen grouped navigation drawer */}
      <Drawer
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        title="设置"
        placement="left"
        widthClass="w-72"
      >
        {renderNavGroups()}
      </Drawer>
    </div>
  );
};
