import React, { useState } from 'react';
import {
  CloudDownload,
  FileCode2,
  Globe,
  Scissors,
  Tv,
} from 'lucide-react';
import { AdFilterTab } from './AdFilterTab';
import { CmsSourcesTab } from './CmsSourcesTab';
import { ConfigSubscriptionTab } from './ConfigSubscriptionTab';
import { SourceScriptsTab } from './SourceScriptsTab';
import { TvBoxBridgeTab } from './TvBoxBridgeTab';
import type { SettingsSectionProps } from './shared';

type SourcesSubTab = 'cms' | 'subscription' | 'scripts' | 'tvbox' | 'adfilter';

const SUB_TABS: Array<{
  id: SourcesSubTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'cms', label: '视频源', icon: Globe },
  { id: 'subscription', label: '配置订阅', icon: CloudDownload },
  { id: 'scripts', label: '脚本源', icon: FileCode2 },
  { id: 'tvbox', label: 'TVBox', icon: Tv },
  { id: 'adfilter', label: '去广告', icon: Scissors },
];

export const SourcesSettingsSection: React.FC<SettingsSectionProps> = ({
  draft,
  setDraft,
}) => {
  const [subTab, setSubTab] = useState<SourcesSubTab>('cms');

  return (
    <div className="space-y-4">
      {/* Sub-tab Pill Bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide p-1.5 rounded-2xl bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800 shadow-sm">
        {SUB_TABS.map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all ${
                active
                  ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 ring-1 ring-brand-500/30 shadow-sm'
                  : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800/80'
              }`}
            >
              <Icon className="w-3.5 h-3.5 flex-shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {subTab === 'cms' && <CmsSourcesTab draft={draft} setDraft={setDraft} />}
      {subTab === 'subscription' && <ConfigSubscriptionTab />}
      {subTab === 'scripts' && <SourceScriptsTab />}
      {subTab === 'tvbox' && <TvBoxBridgeTab setDraft={setDraft} />}
      {subTab === 'adfilter' && <AdFilterTab setDraft={setDraft} />}
    </div>
  );
};
