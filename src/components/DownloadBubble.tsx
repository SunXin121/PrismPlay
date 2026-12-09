import React, { useMemo } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { formatSpeed } from '@/lib/format';
import { useApp, useDownloads } from '@/store/appStore';

/** Phase 6 (T6.3): Floating bottom-right progress bubble shown while offline downloads are running. */
export const DownloadBubble: React.FC = () => {
  const { route, navigate, hideNavigation } = useApp();
  const { tasks } = useDownloads();

  const summary = useMemo(() => {
    const active = tasks.filter(
      (t) => t.status === 'downloading' || t.status === 'merging' || t.status === 'queued'
    );
    const totalSpeed = active.reduce((acc, t) => acc + (t.speedBps || 0), 0);
    const avgProgress =
      active.length > 0
        ? active.reduce((acc, t) => acc + (t.progress || 0), 0) / active.length
        : 0;
    return { count: active.length, totalSpeed, avgProgress };
  }, [tasks]);

  if (hideNavigation || route.name === 'downloads' || summary.count === 0) {
    return null;
  }

  return (
    <button
      type="button"
      onClick={() => navigate({ name: 'downloads' })}
      className="fixed bottom-6 right-6 z-50 flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-gray-900/95 text-white border border-brand-500/40 shadow-2xl shadow-brand-500/15 hover:border-brand-400 transition-all group"
      title="查看离线下载任务"
    >
      <div className="relative w-7 h-7 rounded-xl bg-brand-500/20 flex items-center justify-center">
        <Loader2 className="w-4 h-4 text-brand-400 animate-spin" />
      </div>
      <div className="text-left">
        <div className="text-xs font-bold flex items-center gap-1.5">
          <Download className="w-3 h-3 text-brand-400" />
          <span>{summary.count} 个离线任务进行中</span>
        </div>
        <div className="text-[11px] text-gray-300 font-mono">
          {Math.round(summary.avgProgress)}%
          {summary.totalSpeed > 0 ? ` · ${formatSpeed(summary.totalSpeed)}` : ''}
        </div>
      </div>
    </button>
  );
};
