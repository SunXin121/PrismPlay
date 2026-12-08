import React from 'react';
import { CheckSquare, Shuffle, Square, X } from 'lucide-react';

export interface BatchActionBarProps {
  /** Number of currently selected items (typically intersection with visible items or total selected). */
  selectedCount: number;
  /** Number of selectable items in the current view/filter. */
  totalCount: number;
  /** Whether all selectable items in the current view are selected. */
  allSelected: boolean;
  /** Toggle select-all / clear-visible. */
  onToggleSelectAll: () => void;
  /** Invert selection among currently selectable items. */
  onInvertSelection?: () => void;
  /** Clear selection without exiting batch mode. */
  onClearSelection?: () => void;
  /** Exit batch mode (if provided, shows a close button). */
  onExit?: () => void;
  /** Disable selection toggles while a batch action is running. */
  busy?: boolean;
  /** Compact variant for narrow drawers/panels. */
  compact?: boolean;
  /** Optional status/hint label shown next to the count badge. */
  hint?: string;
  /** Context-specific batch action buttons. */
  children?: React.ReactNode;
  className?: string;
}

/**
 * Shared theme-aware toolbar for multi-select batch operations across management views.
 */
export const BatchActionBar: React.FC<BatchActionBarProps> = ({
  selectedCount,
  totalCount,
  allSelected,
  onToggleSelectAll,
  onInvertSelection,
  onClearSelection,
  onExit,
  busy = false,
  compact = false,
  hint,
  children,
  className = '',
}) => {
  return (
    <div
      className={`rounded-xl border border-brand-500/35 bg-brand-500/10 dark:bg-brand-500/12 flex flex-wrap items-center justify-between gap-2 ${
        compact ? 'px-2.5 py-2 text-[11px]' : 'px-3.5 py-2.5 text-xs'
      } ${className}`}
    >
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          disabled={busy || totalCount === 0}
          onClick={onToggleSelectAll}
          className={`inline-flex items-center gap-1 rounded-lg font-medium border transition-colors disabled:opacity-45 ${
            compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1 text-xs'
          } bg-white/85 dark:bg-gray-900/80 border-gray-200/80 dark:border-gray-700 text-gray-800 dark:text-gray-100 hover:border-brand-500/60 hover:text-brand-600 dark:hover:text-brand-400`}
        >
          {allSelected && totalCount > 0 ? (
            <CheckSquare className="w-3.5 h-3.5 text-brand-500" />
          ) : (
            <Square className="w-3.5 h-3.5 text-gray-400" />
          )}
          <span>{allSelected && totalCount > 0 ? '取消全选' : '全选当前'}</span>
        </button>

        {onInvertSelection && totalCount > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={onInvertSelection}
            className={`inline-flex items-center gap-1 rounded-lg font-medium border transition-colors disabled:opacity-45 ${
              compact ? 'px-2 py-1 text-[11px]' : 'px-2 py-1 text-xs'
            } bg-white/75 dark:bg-gray-900/70 border-gray-200/70 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-500/60 hover:text-brand-600 dark:hover:text-brand-400`}
            title="反选当前列表"
          >
            <Shuffle className="w-3 h-3" />
            <span>反选</span>
          </button>
        )}

        <span className="font-medium text-brand-700 dark:text-brand-300 tabular-nums px-1">
          已选 <strong className="font-bold">{selectedCount}</strong> / {totalCount}
        </span>

        {selectedCount > 0 && onClearSelection && (
          <button
            type="button"
            disabled={busy}
            onClick={onClearSelection}
            className="text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-gray-100 underline underline-offset-2 disabled:opacity-45"
          >
            清空
          </button>
        )}

        {hint && (
          <span className="text-[11px] text-gray-500 dark:text-gray-400 hidden sm:inline">
            {hint}
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {children}
        {onExit && (
          <button
            type="button"
            disabled={busy}
            onClick={onExit}
            title="退出批量操作"
            className={`inline-flex items-center gap-1 rounded-lg font-medium border transition-colors disabled:opacity-45 ${
              compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1 text-xs'
            } bg-white/75 dark:bg-gray-900/70 border-gray-200/70 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white`}
          >
            <X className="w-3.5 h-3.5" />
            <span>完成</span>
          </button>
        )}
      </div>
    </div>
  );
};
