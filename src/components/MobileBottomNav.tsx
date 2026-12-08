import React, { useMemo } from 'react';
import {
  Cat,
  Compass,
  Film,
  Heart,
  Home,
  Radio,
  Search,
  Smartphone,
  Tv,
} from 'lucide-react';
import { useApp } from '@/store/appStore';
import type { AppRoute } from '@/types';

interface BottomNavItem {
  key: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  route: AppRoute;
  isActive: (r: AppRoute) => boolean;
}

/**
 * Narrow-screen fixed bottom navigation bar (matching MoonTVPlus MobileBottomNav).
 * Adapts dynamically to enabled `settings.site.navFeatures`.
 */
export const MobileBottomNav: React.FC = () => {
  const { route, navigate, settings } = useApp();
  const flags = settings.site?.navFeatures;

  const items = useMemo<BottomNavItem[]>(() => {
    const list: BottomNavItem[] = [
      {
        key: 'home',
        label: '首页',
        icon: Home,
        route: { name: 'home' },
        isActive: (r) => r.name === 'home',
      },
    ];

    if (flags?.discover !== false) {
      list.push(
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
        }
      );
    } else {
      list.push({
        key: 'search',
        label: '搜索',
        icon: Search,
        route: { name: 'search', tab: 'sources' },
        isActive: (r) => r.name === 'search',
      });
    }

    if (flags?.sourceSearch) {
      list.push({
        key: 'source-search',
        label: '寻片',
        icon: Compass,
        route: { name: 'source-search' },
        isActive: (r) => r.name === 'source-search',
      });
    }
    if (flags?.live) {
      list.push({
        key: 'live',
        label: '直播',
        icon: Radio,
        route: { name: 'live' },
        isActive: (r) => r.name === 'live',
      });
    }
    if (flags?.duanju) {
      list.push({
        key: 'duanju',
        label: '短剧',
        icon: Smartphone,
        route: { name: 'duanju' },
        isActive: (r) => r.name === 'duanju' || r.name === 'duanju-play',
      });
    }

    list.push({
      key: 'library',
      label: '媒体库',
      icon: Heart,
      route: { name: 'library', tab: 'favorites' },
      isActive: (r) => r.name === 'library',
    });

    return list;
  }, [flags]);

  return (
    <nav
      data-app-chrome="bottom-nav"
      aria-label="底部导航"
      className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/85 dark:bg-gray-900/88 backdrop-blur-xl border-t border-gray-200/60 dark:border-gray-800/70 shadow-[0_-4px_20px_rgba(0,0,0,0.06)]"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div className="flex items-center overflow-x-auto scrollbar-hide h-14 px-1">
        {items.map((item) => {
          const Icon = item.icon;
          const active = item.isActive(route);
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => navigate(item.route)}
              className={`flex-1 min-w-[60px] h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                active
                  ? 'text-brand-600 dark:text-brand-400'
                  : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-100'
              }`}
            >
              <Icon className={`w-[18px] h-[18px] ${active ? 'scale-105' : ''} transition-transform`} />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
