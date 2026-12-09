import { useCallback, useEffect, useMemo, useState } from 'react';

export interface BatchSelectionController<K extends string | number> {
  batchMode: boolean;
  setBatchMode: React.Dispatch<React.SetStateAction<boolean>>;
  selectedKeys: Set<K>;
  setSelectedKeys: React.Dispatch<React.SetStateAction<Set<K>>>;
  selectedVisibleKeys: K[];
  selectedCount: number;
  allVisibleSelected: boolean;
  isSelected: (key: K) => boolean;
  toggleSelect: (key: K) => void;
  toggleSelectAll: () => void;
  invertSelection: () => void;
  clearSelection: () => void;
  unselectMany: (keys: Iterable<K>) => void;
  enterBatchMode: () => void;
  exitBatchMode: () => void;
  toggleBatchMode: () => void;
}

/**
 * Canonical multi-select batch controller hook shared across list/grid pages and settings tabs.
 * Automatically prunes removed keys when `validKeys` changes and keeps selection computations memoized.
 */
export function useBatchSelection<K extends string | number>(
  visibleKeys: readonly K[],
  allValidKeys?: readonly K[]
): BatchSelectionController<K> {
  const [batchMode, setBatchMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<K>>(() => new Set());

  const validSource = allValidKeys ?? visibleKeys;

  useEffect(() => {
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      const validSet = new Set(validSource);
      let changed = false;
      const next = new Set<K>();
      for (const k of prev) {
        if (validSet.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [validSource]);

  const selectedVisibleKeys = useMemo(
    () => visibleKeys.filter((k) => selectedKeys.has(k)),
    [selectedKeys, visibleKeys]
  );

  const allVisibleSelected =
    visibleKeys.length > 0 && selectedVisibleKeys.length === visibleKeys.length;

  const isSelected = useCallback((key: K) => selectedKeys.has(key), [selectedKeys]);

  const toggleSelect = useCallback((key: K) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      const everySelected =
        visibleKeys.length > 0 && visibleKeys.every((k) => prev.has(k));
      if (everySelected) {
        for (const k of visibleKeys) next.delete(k);
      } else {
        for (const k of visibleKeys) next.add(k);
      }
      return next;
    });
  }, [visibleKeys]);

  const invertSelection = useCallback(() => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const k of visibleKeys) {
        if (next.has(k)) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }, [visibleKeys]);

  const clearSelection = useCallback(() => {
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      for (const k of visibleKeys) next.delete(k);
      return next.size === prev.size ? prev : next;
    });
  }, [visibleKeys]);

  const unselectMany = useCallback((keys: Iterable<K>) => {
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      let changed = false;
      for (const k of keys) {
        if (next.delete(k)) changed = true;
      }
      return changed ? next : prev;
    });
  }, []);

  const enterBatchMode = useCallback(() => {
    setBatchMode(true);
    setSelectedKeys(new Set());
  }, []);

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedKeys(new Set());
  }, []);

  const toggleBatchMode = useCallback(() => {
    setBatchMode((prev) => {
      if (prev) setSelectedKeys(new Set());
      else setSelectedKeys(new Set());
      return !prev;
    });
  }, []);

  return {
    batchMode,
    setBatchMode,
    selectedKeys,
    setSelectedKeys,
    selectedVisibleKeys,
    selectedCount: selectedKeys.size,
    allVisibleSelected,
    isSelected,
    toggleSelect,
    toggleSelectAll,
    invertSelection,
    clearSelection,
    unselectMany,
    enterBatchMode,
    exitBatchMode,
    toggleBatchMode,
  };
}
