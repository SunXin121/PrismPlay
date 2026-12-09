import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, isTauriRuntime } from '@/lib/api';
import { subscribeTauriEvent } from '@/lib/tauri';
import type { DownloadTaskRecord } from '@/types';

export interface DownloadStoreValue {
  tasks: DownloadTaskRecord[];
  setTasks: React.Dispatch<React.SetStateAction<DownloadTaskRecord[]>>;
  refreshDownloads: () => Promise<DownloadTaskRecord[]>;
}

const DownloadStoreContext = createContext<DownloadStoreValue>({
  tasks: [],
  setTasks: () => {},
  refreshDownloads: async () => [],
});

/**
 * Canonical single-subscription download task store shared between
 * `DownloadBubble` and `DownloadsPage`, eliminating duplicate `downloadList` IPC calls
 * and duplicate `download:progress` event listeners.
 */
export const DownloadStoreProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [tasks, setTasks] = useState<DownloadTaskRecord[]>([]);

  const refreshDownloads = useCallback(async () => {
    if (!isTauriRuntime()) return [];
    const list = await api.downloadList();
    setTasks(list);
    return list;
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    api
      .downloadList()
      .then((list) => {
        if (active) setTasks(list);
      })
      .catch(() => {});

    const unsub = subscribeTauriEvent<DownloadTaskRecord>('download:progress', (updated) => {
      setTasks((prev) => {
        const idx = prev.findIndex((t) => t.id === updated.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = updated;
          return next;
        }
        return [updated, ...prev];
      });
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  const value = useMemo<DownloadStoreValue>(
    () => ({ tasks, setTasks, refreshDownloads }),
    [refreshDownloads, tasks]
  );

  return <DownloadStoreContext.Provider value={value}>{children}</DownloadStoreContext.Provider>;
};

export function useDownloads(): DownloadStoreValue {
  return useContext(DownloadStoreContext);
}
