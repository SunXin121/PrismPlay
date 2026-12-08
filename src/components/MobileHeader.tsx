import React from 'react';
import { ArrowLeft, Bell, Link2, Moon, Search, Settings, Sun } from 'lucide-react';
import { useApp } from '@/store/appStore';

interface MobileHeaderProps {
  showBackButton?: boolean;
}

/**
 * Narrow-screen top floating glass header (inspired by MoonTVPlus MobileHeader).
 * Visible below the `md` breakpoint (`md:hidden`).
 */
export const MobileHeader: React.FC<MobileHeaderProps> = ({ showBackButton = false }) => {
  const {
    settings,
    toggleTheme,
    goBack,
    navigate,
    setQuickPlayOpen,
    setNotificationPanelOpen,
    unreadNotificationCount,
  } = useApp();

  return (
    <header
      data-app-chrome="header"
      className="md:hidden sticky top-0 z-30 w-full bg-white/75 dark:bg-gray-900/75 backdrop-blur-xl border-b border-gray-200/50 dark:border-gray-800/60 shadow-sm"
    >
      <div className="relative h-12 flex items-center justify-between px-3">
        {/* Left: Back + Search */}
        <div className="flex items-center gap-1">
          {showBackButton && (
            <button
              type="button"
              onClick={goBack}
              aria-label="返回"
              className="w-9 h-9 rounded-full flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-200/60 dark:hover:bg-gray-800/70 transition-colors"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate({ name: 'search', tab: 'sources' })}
            aria-label="搜索"
            className="w-9 h-9 rounded-full flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-200/60 dark:hover:bg-gray-800/70 transition-colors"
          >
            <Search className="w-4 h-4" />
          </button>
        </div>

        {/* Center Logo */}
        <button
          type="button"
          onClick={() => navigate({ name: 'home' })}
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center gap-1.5"
        >
          <span className="text-lg font-extrabold tracking-tight bg-gradient-to-r from-brand-500 via-brand-400 to-brand2-400 bg-clip-text text-transparent">
            PrismPlay
          </span>
        </button>

        {/* Right: Quick Play + Theme + Settings */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setQuickPlayOpen(true)}
            aria-label="链接播放"
            title="链接播放"
            className="w-8 h-8 rounded-full flex items-center justify-center bg-brand-600 text-white shadow-sm"
          >
            <Link2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setNotificationPanelOpen(true)}
            aria-label="通知"
            className="relative w-8 h-8 rounded-full flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-200/60 dark:hover:bg-gray-800/70 transition-colors"
          >
            <Bell className="w-4 h-4" />
            {unreadNotificationCount > 0 && (
              <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-rose-500" />
            )}
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="切换主题"
            className="w-8 h-8 rounded-full flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-200/60 dark:hover:bg-gray-800/70 transition-colors"
          >
            {settings.theme === 'dark' ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'settings', tab: 'general' })}
            aria-label="设置"
            className="w-8 h-8 rounded-full flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-gray-200/60 dark:hover:bg-gray-800/70 transition-colors"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
};
