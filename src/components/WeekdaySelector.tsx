import React from 'react';

export const WEEKDAY_OPTIONS = [
  { value: 'Mon', label: '周一', short: '一' },
  { value: 'Tue', label: '周二', short: '二' },
  { value: 'Wed', label: '周三', short: '三' },
  { value: 'Thu', label: '周四', short: '四' },
  { value: 'Fri', label: '周五', short: '五' },
  { value: 'Sat', label: '周六', short: '六' },
  { value: 'Sun', label: '周日', short: '日' },
] as const;

export function getTodayWeekdayKey(): string {
  const map = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return map[new Date().getDay()] || 'Mon';
}

interface WeekdaySelectorProps {
  value: string;
  onChange: (weekday: string) => void;
  counts?: Record<string, number>;
}

export const WeekdaySelector: React.FC<WeekdaySelectorProps> = ({ value, onChange, counts }) => {
  const today = getTodayWeekdayKey();

  return (
    <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide pb-0.5">
      {WEEKDAY_OPTIONS.map((opt) => {
        const active = value === opt.value;
        const isToday = opt.value === today;
        const cnt = counts?.[opt.value];
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            className={`relative inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-all ${
              active
                ? 'bg-brand-500 text-white shadow-sm shadow-brand-500/25'
                : 'bg-white/75 dark:bg-gray-900/70 text-gray-700 dark:text-gray-300 border border-gray-200/70 dark:border-gray-800 hover:border-brand-500/40'
            }`}
          >
            <span>{opt.label}</span>
            {isToday && (
              <span
                className={`px-1 py-0 rounded text-[9px] font-bold ${
                  active
                    ? 'bg-white/25 text-white'
                    : 'bg-brand-500/15 text-brand-600 dark:text-brand-400'
                }`}
              >
                今
              </span>
            )}
            {typeof cnt === 'number' && cnt > 0 && (
              <span className={`text-[10px] tabular-nums ${active ? 'opacity-90' : 'opacity-60'}`}>
                {cnt}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};
