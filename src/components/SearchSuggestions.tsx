import React, { useEffect, useState } from 'react';
import { Clock, Film, Globe, Loader2, Search, Sparkles } from 'lucide-react';
import { api, isTauriRuntime } from '@/lib/api';
import type { SearchSuggestionItem } from '@/types';

interface SearchSuggestionsProps {
  query: string;
  open: boolean;
  activeIndex: number;
  onActiveIndexChange: (idx: number) => void;
  onItemsChange?: (items: SearchSuggestionItem[]) => void;
  onSelect: (item: SearchSuggestionItem) => void;
  onClose: () => void;
}

const SOURCE_META: Record<string, { label: string; cls: string }> = {
  history: {
    label: '历史',
    cls: 'bg-gray-200/80 dark:bg-gray-800 text-gray-600 dark:text-gray-300',
  },
  douban: {
    label: '豆瓣',
    cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  tmdb: {
    label: 'TMDB',
    cls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  },
  cms: {
    label: '源站',
    cls: 'bg-purple-500/15 text-purple-700 dark:text-purple-300',
  },
};

function highlightMatch(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span className="text-brand-600 dark:text-brand-400 font-bold">
        {text.slice(idx, idx + q.length)}
      </span>
      {text.slice(idx + q.length)}
    </>
  );
}

export const SearchSuggestions: React.FC<SearchSuggestionsProps> = ({
  query,
  open,
  activeIndex,
  onActiveIndexChange,
  onItemsChange,
  onSelect,
}) => {
  const [items, setItems] = useState<SearchSuggestionItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (!open || !trimmed || trimmed.length < 1 || !isTauriRuntime()) {
      setItems([]);
      onItemsChange?.([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchSuggestions(trimmed);
        if (cancelled) return;
        setItems(res);
        onItemsChange?.(res);
        onActiveIndexChange(-1);
      } catch {
        if (!cancelled) {
          setItems([]);
          onItemsChange?.([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, open]);

  if (!open || !query.trim() || (!loading && items.length === 0)) {
    return null;
  }

  return (
    <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 rounded-2xl bg-white/95 dark:bg-gray-900/95 border border-gray-200 dark:border-gray-700/80 shadow-2xl backdrop-blur-xl overflow-hidden animate-fade-in">
      {loading && items.length === 0 ? (
        <div className="px-4 py-3 flex items-center gap-2 text-xs text-gray-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-500" />
          <span>正在联想推荐...</span>
        </div>
      ) : (
        <ul className="py-1.5 max-h-80 overflow-y-auto divide-y divide-gray-100/80 dark:divide-gray-800/70">
          {items.map((item, idx) => {
            const active = idx === activeIndex;
            const meta = SOURCE_META[item.source] || SOURCE_META.cms;
            const Icon =
              item.source === 'history'
                ? Clock
                : item.source === 'douban' || item.source === 'tmdb'
                  ? Film
                  : item.type === 'exact'
                    ? Sparkles
                    : item.source === 'cms'
                      ? Globe
                      : Search;
            return (
              <li key={`${item.source}-${item.text}-${idx}`}>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onSelect(item);
                  }}
                  onMouseEnter={() => onActiveIndexChange(idx)}
                  className={`w-full flex items-center gap-2.5 px-4 py-2 text-left text-xs sm:text-sm transition-colors ${
                    active
                      ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300'
                      : 'text-gray-800 dark:text-gray-100 hover:bg-gray-100/80 dark:hover:bg-gray-800/70'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 text-gray-400 flex-shrink-0" />
                  <span className="flex-1 truncate">{highlightMatch(item.text, query)}</span>
                  {item.year && (
                    <span className="text-[11px] font-mono text-gray-400 flex-shrink-0">
                      {item.year}
                    </span>
                  )}
                  {item.mediaType && (
                    <span className="text-[10px] text-gray-400 flex-shrink-0">
                      {item.mediaType === 'tv' ? '剧集' : '电影'}
                    </span>
                  )}
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold flex-shrink-0 ${meta.cls}`}
                  >
                    {meta.label}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
