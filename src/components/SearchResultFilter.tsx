import React from 'react';
import { Filter, RotateCcw } from 'lucide-react';
import { Select } from './Select';

export type SearchSortKey = 'relevance' | 'sources' | 'year' | 'episodes' | 'title';

export interface SearchFilterState {
  year: string;
  typeName: string;
  source: string;
  sortBy: SearchSortKey;
}

export const DEFAULT_SEARCH_FILTER: SearchFilterState = {
  year: '',
  typeName: '',
  source: '',
  sortBy: 'relevance',
};

export interface FilterBucket {
  value: string;
  label: string;
  count: number;
}

interface SearchResultFilterProps {
  value: SearchFilterState;
  onChange: (next: SearchFilterState) => void;
  years: FilterBucket[];
  types: FilterBucket[];
  sources: FilterBucket[];
  aggregated: boolean;
  totalBefore: number;
  totalAfter: number;
}

export const SearchResultFilter: React.FC<SearchResultFilterProps> = ({
  value,
  onChange,
  years,
  types,
  sources,
  aggregated,
  totalBefore,
  totalAfter,
}) => {
  const hasFilter = Boolean(value.year || value.typeName || value.source || value.sortBy !== 'relevance');

  const sortOptions: Array<{ value: SearchSortKey; label: string }> = [
    { value: 'relevance', label: '综合排序' },
    ...(aggregated ? [{ value: 'sources' as const, label: '源数量' }] : []),
    { value: 'year', label: '按年份' },
    { value: 'episodes', label: '按集数' },
    { value: 'title', label: '按标题' },
  ];

  return (
    <div className="rounded-2xl px-3.5 py-2.5 bg-white/75 dark:bg-gray-900/65 border border-gray-200/70 dark:border-gray-800 flex flex-wrap items-center gap-2 text-xs">
      <span className="inline-flex items-center gap-1 text-gray-500 dark:text-gray-400 font-medium">
        <Filter className="w-3.5 h-3.5 text-brand-500" />
        <span>筛选</span>
      </span>

      <Select
        size="xs"
        fullWidth={false}
        value={value.source}
        onChange={(v) => onChange({ ...value, source: v })}
        className="max-w-[170px]"
        options={[
          { value: '', label: `全部来源 (${sources.length})` },
          ...sources.map((s) => ({ value: s.value, label: `${s.label} (${s.count})` })),
        ]}
      />

      <Select
        size="xs"
        fullWidth={false}
        value={value.typeName}
        onChange={(v) => onChange({ ...value, typeName: v })}
        className="max-w-[160px]"
        options={[
          { value: '', label: `全部类型 (${types.length})` },
          ...types.map((t) => ({ value: t.value, label: `${t.label} (${t.count})` })),
        ]}
      />

      <Select
        size="xs"
        fullWidth={false}
        value={value.year}
        onChange={(v) => onChange({ ...value, year: v })}
        className="max-w-[130px]"
        options={[
          { value: '', label: '全部年份' },
          ...years.map((y) => ({ value: y.value, label: `${y.label} (${y.count})` })),
        ]}
      />

      <Select
        size="xs"
        fullWidth={false}
        value={value.sortBy}
        onChange={(v) => onChange({ ...value, sortBy: v })}
        options={sortOptions}
      />

      {hasFilter && (
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_SEARCH_FILTER })}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-gray-500 hover:text-brand-600 dark:hover:text-brand-400 hover:bg-gray-100 dark:hover:bg-gray-800"
        >
          <RotateCcw className="w-3 h-3" />
          <span>重置</span>
        </button>
      )}

      <span className="ml-auto text-[11px] font-mono text-gray-400 tabular-nums">
        {totalAfter === totalBefore ? `${totalAfter} 项` : `${totalAfter} / ${totalBefore} 项`}
      </span>
    </div>
  );
};
