import React, { useMemo } from 'react';
import {
  Bell,
  Cat,
  Clock,
  Clover,
  Compass,
  Download,
  Film,
  FolderHeart,
  HardDrive,
  Heart,
  Home,
  Link2,
  Menu,
  Radio,
  Search,
  Settings,
  Smartphone,
  Sparkles,
  Tv,
  Video,
} from 'lucide-react';
import { useApp, useVideoCutout } from '@/store/appStore';
import type { AppRoute } from '@/types';

interface NavItem {
  key: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  route: AppRoute;
  badge?: string;
  isActive: (r: AppRoute) => boolean;
}

const CATEGORY_ITEMS: NavItem[] = [
  {
    key: 'movie',
    label: '电影',
    icon: Film,
    route: { name: 'discover', category: 'movie' },
    isActive: (r) => r.name === 'discover' && r.category === 'movie',
  },
  {
    key: 'tv',
    label: '剧集',
    icon: Tv,
    route: { name: 'discover', category: 'tv' },
    isActive: (r) => r.name === 'discover' && r.category === 'tv',
  },
  {
    key: 'anime',
    label: '动漫',
    icon: Cat,
    route: { name: 'discover', category: 'anime' },
    isActive: (r) => r.name === 'discover' && r.category === 'anime',
  },
  {
    key: 'show',
    label: '综艺',
    icon: Clover,
    route: { name: 'discover', category: 'show' },
    isActive: (r) => r.name === 'discover' && r.category === 'show',
  },
  {
    key: 'custom',
    label: '自定义分类',
    icon: FolderHeart,
    route: { name: 'discover', category: 'custom' },
    isActive: (r) => r.name === 'discover' && r.category === 'custom',
  },
];

const LIBRARY_ITEMS: NavItem[] = [
  {
    key: 'favorites',
    label: '收藏夹',
    icon: Heart,
    route: { name: 'library', tab: 'favorites' },
    isActive: (r) => r.name === 'library' && r.tab !== 'history',
  },
  {
    key: 'history',
    label: '观看历史',
    icon: Clock,
    route: { name: 'library', tab: 'history' },
    isActive: (r) => r.name === 'library' && r.tab === 'history',
  },
];

export const Sidebar: React.FC = () => {
  const {
    settings,
    route,
    navigate,
    sidebarCollapsed,
    setSidebarCollapsed,
    setQuickPlayOpen,
    setNotificationPanelOpen,
    unreadNotificationCount,
    mpvDetect,
    recommendScriptCount,
  } = useApp();
  const videoCutout = useVideoCutout();

  const isVideoPlaying = Boolean(videoCutout?.visible);

  const flags = settings.site?.navFeatures;

  const primaryItems = useMemo<NavItem[]>(() => {
    const items: NavItem[] = [
      {
        key: 'home',
        label: '首页',
        icon: Home,
        route: { name: 'home' },
        isActive: (r) => r.name === 'home',
      },
      {
        key: 'search',
        label: '搜索',
        icon: Search,
        route: { name: 'search', tab: 'sources' },
        isActive: (r) => r.name === 'search' && r.tab !== 'pansou',
      },
    ];
    if (flags?.pansou !== false) {
      items.push({
        key: 'pansou',
        label: '网盘搜索',
        icon: HardDrive,
        route: { name: 'search', tab: 'pansou' },
        isActive: (r) => r.name === 'search' && r.tab === 'pansou',
      });
    }
    if (flags?.sourceSearch) {
      items.push({
        key: 'source-search',
        label: '源站寻片',
        icon: Compass,
        route: { name: 'source-search' },
        isActive: (r) => r.name === 'source-search',
      });
    }
    if (recommendScriptCount > 0 || flags?.advancedRecommendation) {
      items.push({
        key: 'advanced-recommendation',
        label: '高级推荐',
        icon: Sparkles,
        route: { name: 'advanced-recommendation' },
        isActive: (r) => r.name === 'advanced-recommendation',
      });
    }
    return items;
  }, [flags, recommendScriptCount]);

  const channelItems = useMemo<NavItem[]>(() => {
    const items: NavItem[] = [];
    if (flags?.live) {
      items.push({
        key: 'live',
        label: '电视直播',
        icon: Radio,
        route: { name: 'live' },
        isActive: (r) => r.name === 'live',
      });
    }
    if (flags?.webLive) {
      items.push({
        key: 'web-live',
        label: '网络直播',
        icon: Video,
        route: { name: 'web-live' },
        isActive: (r) => r.name === 'web-live',
      });
    }
    if (flags?.duanju) {
      items.push({
        key: 'duanju',
        label: '热门短剧',
        icon: Smartphone,
        route: { name: 'duanju' },
        isActive: (r) => r.name === 'duanju' || r.name === 'duanju-play',
      });
    }
    return items;
  }, [flags]);

  const libraryItems = useMemo<NavItem[]>(() => {
    const items = [...LIBRARY_ITEMS];
    if (flags?.downloads) {
      items.push({
        key: 'downloads',
        label: '离线下载',
        icon: Download,
        route: { name: 'downloads' },
        isActive: (r) => r.name === 'downloads',
      });
    }
    return items;
  }, [flags?.downloads]);

  const renderItem = (item: NavItem) => {
    const Icon = item.icon;
    const active = item.isActive(route);
    return (
      <button
        key={item.key}
        type="button"
        onClick={() => navigate(item.route)}
        title={sidebarCollapsed ? item.label : undefined}
        className={`w-full flex items-center gap-3 rounded-xl text-sm font-medium transition-all duration-200 ${
          sidebarCollapsed ? 'justify-center px-0 py-2.5' : 'px-3.5 py-2.5'
        } ${
          active
            ? 'bg-brand-500/20 text-brand-700 dark:bg-brand-500/15 dark:text-brand-400 shadow-sm ring-1 ring-brand-500/20'
            : 'text-gray-700 hover:bg-gray-100/50 hover:text-brand-600 dark:text-gray-300 dark:hover:bg-gray-800/70 dark:hover:text-brand-400'
        }`}
      >
        <Icon className="w-[18px] h-[18px] flex-shrink-0" />
        {!sidebarCollapsed && (
          <>
            <span className="truncate flex-1 text-left">{item.label}</span>
            {item.badge && (
              <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-semibold bg-gray-200/80 dark:bg-gray-800 text-gray-500 dark:text-gray-400">
                {item.badge}
              </span>
            )}
          </>
        )}
      </button>
    );
  };

  return (
    <aside
      data-app-chrome="sidebar"
      data-solid-chrome={isVideoPlaying ? 'true' : 'false'}
      className={`hidden md:flex fixed top-0 left-0 h-screen z-30 flex-col border-r border-gray-200/50 dark:border-gray-700/50 shadow-lg transition-all duration-300 ${
        isVideoPlaying
          ? 'bg-white/90 dark:bg-gray-900/92'
          : 'bg-white/45 dark:bg-gray-900/70'
      } ${sidebarCollapsed ? 'w-16' : 'w-64'}`}
      style={
        isVideoPlaying
          ? undefined
          : { backdropFilter: 'blur(20px)', WebkitBackdropFilter: 'blur(20px)' }
      }
    >
      {/* Top PrismPlay Logo + Collapse Button */}
      <div className="relative h-16 flex items-center px-3 border-b border-gray-200/40 dark:border-gray-800/50">
        {!sidebarCollapsed && (
          <button
            type="button"
            onClick={() => navigate({ name: 'home' })}
            className="flex items-center gap-2 pl-1.5 group min-w-0"
          >
            <span className="text-2xl font-extrabold tracking-tight bg-gradient-to-r from-brand-500 via-brand-400 to-brand2-400 bg-clip-text text-transparent truncate">
              PrismPlay
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
          title={sidebarCollapsed ? '展开侧边栏' : '折叠侧边栏'}
          className={`flex items-center justify-center w-8 h-8 rounded-lg text-gray-500 hover:text-gray-800 hover:bg-gray-200/60 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-800/70 transition-colors flex-shrink-0 ${
            sidebarCollapsed ? 'mx-auto' : 'ml-auto'
          }`}
        >
          <Menu className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation Sections */}
      <div className="flex-1 overflow-y-auto scrollbar-hide px-2.5 py-3.5 space-y-5">
        <nav className="space-y-1">{primaryItems.map(renderItem)}</nav>

        {flags?.discover !== false && (
          <div className="space-y-1 pt-2 border-t border-gray-200/40 dark:border-gray-800/50">
            {CATEGORY_ITEMS.map(renderItem)}
          </div>
        )}

        {channelItems.length > 0 && (
          <div className="space-y-1 pt-2 border-t border-gray-200/40 dark:border-gray-800/50">
            {channelItems.map(renderItem)}
          </div>
        )}

        <div className="space-y-1 pt-2 border-t border-gray-200/40 dark:border-gray-800/50">
          {libraryItems.map(renderItem)}
          <button
            type="button"
            onClick={() => setQuickPlayOpen(true)}
            title={sidebarCollapsed ? '链接播放' : undefined}
            className={`w-full flex items-center gap-3 rounded-xl text-sm font-medium transition-all duration-200 text-brand-600 dark:text-brand-400 hover:bg-brand-500/12 ${
              sidebarCollapsed ? 'justify-center px-0 py-2.5' : 'px-3.5 py-2.5'
            }`}
          >
            <Link2 className="w-[18px] h-[18px] flex-shrink-0" />
            {!sidebarCollapsed && <span className="truncate">链接播放</span>}
          </button>
        </div>
      </div>

      {/* Bottom Settings & MPV Status */}
      <div className="p-2.5 border-t border-gray-200/50 dark:border-gray-800/60 space-y-1.5">
        <button
          type="button"
          onClick={() => setNotificationPanelOpen(true)}
          title={sidebarCollapsed ? '通知' : undefined}
          className={`relative w-full flex items-center gap-3 rounded-xl text-sm font-medium transition-all duration-200 text-gray-700 hover:bg-gray-200/60 dark:text-gray-300 dark:hover:bg-gray-800/70 ${
            sidebarCollapsed ? 'justify-center px-0 py-2.5' : 'px-3.5 py-2.5'
          }`}
        >
          <Bell className="w-[18px] h-[18px] flex-shrink-0" />
          {!sidebarCollapsed && <span className="flex-1 text-left">通知</span>}
          {unreadNotificationCount > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500 text-white leading-none ${
                sidebarCollapsed ? 'absolute top-1.5 right-2.5' : ''
              }`}
            >
              {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => navigate({ name: 'settings', tab: 'general' })}
          title={sidebarCollapsed ? '设置' : undefined}
          className={`w-full flex items-center gap-3 rounded-xl text-sm font-medium transition-all duration-200 ${
            sidebarCollapsed ? 'justify-center px-0 py-2.5' : 'px-3.5 py-2.5'
          } ${
            route.name === 'settings'
              ? 'bg-brand-500/15 text-brand-600 dark:bg-brand-500/20 dark:text-brand-400'
              : 'text-gray-700 hover:bg-gray-200/60 dark:text-gray-300 dark:hover:bg-gray-800/70'
          }`}
        >
          <Settings className="w-[18px] h-[18px] flex-shrink-0" />
          {!sidebarCollapsed && <span>设置</span>}
        </button>

        {!sidebarCollapsed && mpvDetect && !mpvDetect.embeddedSupported && (
          <div
            className="px-3 py-1.5 rounded-lg bg-amber-500/10 flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400"
            title={mpvDetect.embeddedReason || undefined}
          >
            <span className="w-2 h-2 rounded-full bg-amber-500 flex-shrink-0" />
            <span className="truncate">内嵌播放器未就绪</span>
          </div>
        )}
      </div>
    </aside>
  );
};
