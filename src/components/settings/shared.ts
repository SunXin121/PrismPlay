import type React from 'react';
import {
  Clock,
  Cloud,
  Database,
  Film,
  Globe,
  HardDrive,
  MessageSquareText,
  Palette,
  Radio,
  SlidersHorizontal,
} from 'lucide-react';
import type { AppSettings, SettingsSectionId } from '@/types';

export const SETTINGS_INPUT_CLS =
  'w-full px-3.5 py-2 rounded-xl text-sm bg-gray-50 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-brand-500 text-gray-900 dark:text-gray-100';

export const SETTINGS_LABEL_CLS =
  'block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5';

export const SETTINGS_CARD_CLS =
  'rounded-2xl p-5 bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 space-y-4 shadow-sm';

export interface SettingsSectionProps {
  draft: AppSettings;
  setDraft: React.Dispatch<React.SetStateAction<AppSettings>>;
  testing: string | null;
  setTesting: React.Dispatch<React.SetStateAction<string | null>>;
}

export interface SettingsNavItem {
  id: SettingsSectionId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

export interface SettingsNavGroup {
  id: string;
  label: string;
  items: SettingsNavItem[];
}

export const SETTINGS_NAV_GROUPS: SettingsNavGroup[] = [
  {
    id: 'general-group',
    label: '常规',
    items: [
      {
        id: 'general',
        label: '常规设置',
        icon: SlidersHorizontal,
      },
      {
        id: 'tmdb',
        label: '数据源与分类',
        icon: Film,
      },
    ],
  },
  {
    id: 'sources-group',
    label: '视频源',
    items: [
      {
        id: 'sources',
        label: '视频源管理',
        icon: Globe,
      },
    ],
  },
  {
    id: 'netdisk-group',
    label: '网盘',
    items: [
      {
        id: 'quark',
        label: '网盘配置',
        icon: Cloud,
      },
      {
        id: 'pansou',
        label: '网盘搜索',
        icon: HardDrive,
      },
    ],
  },
  {
    id: 'live-group',
    label: '直播',
    items: [
      {
        id: 'live',
        label: '直播配置',
        icon: Radio,
      },
    ],
  },
  {
    id: 'player-group',
    label: '弹幕',
    items: [
      {
        id: 'danmaku',
        label: '弹幕设置',
        icon: MessageSquareText,
      },
    ],
  },
  {
    id: 'theme-group',
    label: '外观',
    items: [
      {
        id: 'appearance',
        label: '主题与外观',
        icon: Palette,
      },
    ],
  },
  {
    id: 'system-group',
    label: '系统',
    items: [
      {
        id: 'scheduler',
        label: '定时任务',
        icon: Clock,
      },
      {
        id: 'system',
        label: '数据与系统',
        icon: Database,
      },
    ],
  },
];

export const ALL_SETTINGS_ITEMS: SettingsNavItem[] = SETTINGS_NAV_GROUPS.flatMap((g) => g.items);

export function findSettingsNavItem(id: SettingsSectionId): SettingsNavItem {
  return ALL_SETTINGS_ITEMS.find((item) => item.id === id) || ALL_SETTINGS_ITEMS[0];
}
