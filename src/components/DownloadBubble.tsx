import React, { useEffect, useMemo, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Download, Loader2 } from 'lucide-react';
import { api, isTauriRuntime } from '@/lib/api';
import { formatSpeed } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type { DownloadTaskRecord } from '@/types';

/** Phase 6 (T6.3): Floating bottom-right progress bubble shown while offline downloads are running. */
export const DownloadBubble: React.FC = () => {
  const { route, navigate, hideNavigation } = useApp();
  const [tasks, setTasks] = useState<DownloadTaskRecord[]>([]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    api
      .downloadList()
      .then((list) => {
        if (active) setTasks(list);
      })
      .catch(() => {});

    let unlisten: (() => void) | null = null;
    listen<DownloadTaskRecord>('download:progress', (ev) => {
      const updated = ev.payload;
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === updated.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = updated;
          return next;
        }
        return [updated, ...prev];
      });
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const summary = useMemo(() => {
    const running = tasks.filter((t) =>
      t.status === 'downloading' || t.status === 'queued' || t.status === 'merging'
    );
    if (running.length === 0) return null;
    const totalSpeed = running.reduce((s, t) => s + (t.speedBps || 0), 0);
    const avgPct = running.reduce((s, t) => s + (t.progress || 0), 0) / running.length;
    return { count: running.length, totalSpeed, avgPct };
  }, [tasks]);

  if (!summary || route.name === 'downloads' || hideNavigation) return null;

  return (
    <button
      type="button"
      onClick={() => navigate({ name: 'downloads' })}
      className="fixed bottom-20 md:bottom-6 right-5 z-40 flex items-center gap-2.5 px-3.5 py-2.5 rounded-2xl bg-gray-900/92 dark:bg-gray-800/95 text-white border border-brand-500/40 shadow-2xl shadow-brand-950/40 backdrop-blur-md hover:scale-[1.03] transition-transform"
      title="查看离线下载中心"
    >
      <div className="relative w-7 h-7 rounded-xl bg-brand-500/20 text-brand-400 flex items-center justify-center">
        <Loader2 className="w-4 h-4 animate-spin" />
        <Download className="w-2.5 h-2.5 absolute" />
      </div>
      <div className="text-left leading-tight">
        <div className="text-xs font-bold tabular-nums">
          下载中 {summary.count} 项 · {summary.avgPct.toFixed(0)}%
        </div>
        <div className="text-[10px] font-mono text-brand-300 tabular-nums">
          {summary.totalSpeed > 0 ? formatSpeed(summary.totalSpeed) : '排队 / 合并中...'}
        </div>
      </div>
    </button>
  );
};
