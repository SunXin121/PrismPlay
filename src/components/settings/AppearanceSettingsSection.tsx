import React, { useEffect, useRef } from 'react';
import { Bell, Check, Code2, Moon, Sparkles, Sun } from 'lucide-react';
import { Select } from '@/components/Select';
import { api, isTauriRuntime } from '@/lib/api';
import { BUILT_IN_THEMES, applyRuntimeTheme, resolveThemeBgRgb } from '@/lib/themes';
import { useApp } from '@/store/appStore';
import { SETTINGS_CARD_CLS, SETTINGS_INPUT_CLS, SETTINGS_LABEL_CLS, type SettingsSectionProps } from './shared';

export const AppearanceSettingsSection: React.FC<SettingsSectionProps> = ({ draft, setDraft }) => {
  const { settings } = useApp();
  const persistedRef = useRef(settings);
  persistedRef.current = settings;

  // Real-time preview while editing light/dark mode, built-in theme, or custom CSS
  useEffect(() => {
    const root = document.documentElement;
    if (draft.theme === 'light') {
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
    }
    const builtInTheme = draft.appearance?.builtInTheme || 'default';
    const enableBuiltInTheme = draft.appearance?.enableBuiltInTheme !== false;
    applyRuntimeTheme({
      builtInTheme,
      enableBuiltInTheme,
      customCss: draft.appearance?.customCss || '',
    });
    if (isTauriRuntime()) {
      const [r, g, b] = resolveThemeBgRgb({
        theme: draft.theme,
        builtInTheme,
        enableBuiltInTheme,
      });
      void api.setWebviewBackground(r, g, b).catch(() => {});
    }
  }, [
    draft.theme,
    draft.appearance?.builtInTheme,
    draft.appearance?.enableBuiltInTheme,
    draft.appearance?.customCss,
  ]);

  // Restore persisted theme if user leaves Settings without saving
  useEffect(() => {
    return () => {
      const saved = persistedRef.current;
      const root = document.documentElement;
      if (saved.theme === 'light') {
        root.classList.remove('dark');
      } else {
        root.classList.add('dark');
      }
      const builtInTheme = saved.appearance?.builtInTheme || 'default';
      const enableBuiltInTheme = saved.appearance?.enableBuiltInTheme !== false;
      applyRuntimeTheme({
        builtInTheme,
        enableBuiltInTheme,
        customCss: saved.appearance?.customCss || '',
      });
      if (isTauriRuntime()) {
        const [r, g, b] = resolveThemeBgRgb({
          theme: saved.theme,
          builtInTheme,
          enableBuiltInTheme,
        });
        void api.setWebviewBackground(r, g, b).catch(() => {});
      }
    };
  }, []);

  const appCfg = draft.appearance || {
    builtInTheme: 'default',
    enableBuiltInTheme: true,
    customCss: '',
    desktopNotificationsEnabled: true,
    autoCheckUpdates: true,
    updateRepoUrl: '',
  };

  const updateAppearance = (patch: Partial<typeof appCfg>) =>
    setDraft((prev) => ({
      ...prev,
      appearance: { ...appCfg, ...(prev.appearance || {}), ...patch },
    }));
  return (
    <div className="space-y-5">
      <div className={SETTINGS_CARD_CLS}>
        <h2 className="text-base font-bold">外观模式</h2>

        <div className="grid grid-cols-2 gap-3 max-w-md">
          <button
            type="button"
            onClick={() => setDraft((prev) => ({ ...prev, theme: 'dark' }))}
            className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-all ${
              draft.theme !== 'light'
                ? 'bg-brand-500/15 border-brand-500/50 text-brand-700 dark:text-brand-300 shadow-sm'
                : 'bg-gray-50 dark:bg-gray-800/60 border-gray-200 dark:border-gray-700 hover:border-gray-400'
            }`}
          >
            <Moon className="w-4 h-4 text-indigo-400" />
            <span className="text-xs font-bold">深色模式</span>
          </button>

          <button
            type="button"
            onClick={() => setDraft((prev) => ({ ...prev, theme: 'light' }))}
            className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-left transition-all ${
              draft.theme === 'light'
                ? 'bg-brand-500/15 border-brand-500/50 text-brand-700 dark:text-brand-300 shadow-sm'
                : 'bg-gray-50 dark:bg-gray-800/60 border-gray-200 dark:border-gray-700 hover:border-gray-400'
            }`}
          >
            <Sun className="w-4 h-4 text-amber-400" />
            <span className="text-xs font-bold">浅色模式</span>
          </button>
        </div>
      </div>

      <div className={SETTINGS_CARD_CLS}>
        <h2 className="text-base font-bold">评分角标样式</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(
            [
              { id: 'flag', label: '锦旗' },
              { id: 'medal', label: '勋章' },
              { id: 'default', label: '默认' },
            ] as const
          ).map((opt) => {
            const active = (draft.home.rateBadgeStyle || 'flag') === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    home: { ...prev.home, rateBadgeStyle: opt.id },
                  }))
                }
                className={`relative px-4 py-3.5 rounded-xl border text-left transition-all overflow-hidden min-h-[56px] flex items-center ${
                  active
                    ? 'bg-brand-500/15 border-brand-500/50 text-brand-700 dark:text-brand-300 shadow-sm'
                    : 'bg-gray-50 dark:bg-gray-800/60 border-gray-200 dark:border-gray-700 hover:border-gray-400'
                }`}
              >
                <div className="text-xs font-bold pr-10">{opt.label}</div>
                {opt.id === 'flag' ? (
                  <div className="mtv-rate mtv-rate-flag hi scale-75 origin-top-right">
                    <span className="mtv-rate-stars">
                      {[0, 1, 2].map((i) => (
                        <svg key={i} viewBox="0 0 24 24">
                          <path d="M12 2l2.9 6.3 6.9.7-5.1 4.6 1.4 6.8L12 17.8 5.9 20.4l1.4-6.8L2.2 9l6.9-.7z" />
                        </svg>
                      ))}
                    </span>
                    8.9
                  </div>
                ) : opt.id === 'medal' ? (
                  <div className="mtv-rate mtv-rate-medal hi scale-75 origin-top-right">
                    <span className="mtv-rate-ribbons">
                      <i className="l" />
                      <i className="r" />
                    </span>
                    <span className="mtv-rate-disc">8.9</span>
                  </div>
                ) : (
                  <span className="absolute top-2.5 right-2.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-pink-500 text-white shadow">
                    8.9
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className={SETTINGS_CARD_CLS}>
        <h2 className="text-base font-bold">首页背景与特效</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="sm:col-span-2">
            <label className={SETTINGS_LABEL_CLS}>
              背景图 URL
            </label>
            <input
              type="text"
              value={draft.home.customBackgroundUrl}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  home: { ...prev.home, customBackgroundUrl: e.target.value },
                }))
              }
              placeholder="留空使用默认背景"
              className={SETTINGS_INPUT_CLS}
            />
          </div>
          <div>
            <label className={SETTINGS_LABEL_CLS}>
              节日烟花
            </label>
            <Select
              value={draft.home.festiveFireworks}
              onChange={(v) =>
                setDraft((prev) => ({
                  ...prev,
                  home: { ...prev.home, festiveFireworks: v },
                }))
              }
              options={[
                { value: 'auto', label: '自动' },
                { value: 'on', label: '开启' },
                { value: 'off', label: '关闭' },
              ]}
            />
          </div>
        </div>
        {draft.home.customBackgroundUrl.trim() && (
          <div className="max-w-sm">
            <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1">
              背景图透明度 ({Math.round(draft.home.customBackgroundOpacity * 100)}%)
            </label>
            <input
              type="range"
              min={0.05}
              max={0.85}
              step={0.05}
              value={draft.home.customBackgroundOpacity}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  home: { ...prev.home, customBackgroundOpacity: Number(e.target.value) },
                }))
              }
              className="prism-slider w-full"
            />
          </div>
        )}
      </div>

      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-brand-500" />
            <span>主题配色</span>
          </h2>
          <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={appCfg.enableBuiltInTheme !== false}
              onChange={(e) => updateAppearance({ enableBuiltInTheme: e.target.checked })}
              className="accent-brand-500 w-4 h-4"
            />
            <span>启用内置主题</span>
          </label>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {BUILT_IN_THEMES.map((t) => {
            const active = appCfg.enableBuiltInTheme !== false && (appCfg.builtInTheme || 'default') === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() =>
                  updateAppearance({ enableBuiltInTheme: true, builtInTheme: t.id })
                }
                className={`p-3 rounded-xl border text-left text-xs flex items-center gap-2.5 transition-all ${
                  active
                    ? 'border-brand-500 bg-brand-500/15 ring-1 ring-brand-500/40 shadow-sm'
                    : 'border-gray-200/70 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-800/40 hover:border-gray-400'
                }`}
              >
                <span
                  className={`w-7 h-7 rounded-lg bg-gradient-to-br ${t.swatch} flex-shrink-0 flex items-center justify-center text-white shadow-sm`}
                >
                  {active && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                </span>
                <span className="font-bold truncate">{t.name}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom CSS Runtime Injection */}
      <div className={SETTINGS_CARD_CLS}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Code2 className="w-4 h-4 text-sky-500" />
            <span>自定义 CSS</span>
          </h2>
          {appCfg.customCss.trim() && (
            <button
              type="button"
              onClick={() => updateAppearance({ customCss: '' })}
              className="px-2.5 py-1 rounded-lg text-xs bg-gray-100 dark:bg-gray-800 hover:text-red-500"
            >
              清空 CSS
            </button>
          )}
        </div>
        <textarea
          rows={5}
          value={appCfg.customCss}
          onChange={(e) => updateAppearance({ customCss: e.target.value })}
          placeholder={`:root { --theme-radius: 16px; }\n/* 输入任意 CSS 规则将实时生效 */`}
          className={`${SETTINGS_INPUT_CLS} font-mono text-xs`}
        />
      </div>

      {/* Notifications */}
      <div className={SETTINGS_CARD_CLS}>
        <h2 className="text-base font-bold flex items-center gap-2">
          <Bell className="w-4 h-4 text-amber-500" />
          <span>通知</span>
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end text-xs">
          <label className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/60 cursor-pointer min-h-[38px]">
            <span className="font-semibold">桌面通知</span>
            <input
              type="checkbox"
              checked={appCfg.desktopNotificationsEnabled !== false}
              onChange={(e) =>
                updateAppearance({ desktopNotificationsEnabled: e.target.checked })
              }
              className="accent-brand-500 w-4 h-4"
            />
          </label>
        </div>
      </div>
    </div>
  );
};
