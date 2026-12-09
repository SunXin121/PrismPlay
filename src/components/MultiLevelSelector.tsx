import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, RotateCcw } from 'lucide-react';
import { Z_LAYERS } from '@/lib/zIndex';

export type MultiLevelContentType = 'movie' | 'tv' | 'show' | 'anime-tv' | 'anime-movie';

export interface MultiLevelSelection {
  type: string;
  label: string;
  region: string;
  year: string;
  platform: string;
  sort: string;
}

export const DEFAULT_MULTI_LEVEL: MultiLevelSelection = {
  type: 'all',
  label: 'all',
  region: 'all',
  year: 'all',
  platform: 'all',
  sort: 'T',
};

interface Option {
  label: string;
  value: string;
}

interface CategoryDef {
  key: keyof MultiLevelSelection;
  label: string;
  options: Option[];
}

function getTypeOptions(ct: MultiLevelContentType): Option[] {
  const base = [{ label: '全部', value: 'all' }];
  switch (ct) {
    case 'movie':
      return [
        ...base,
        ...[
          '喜剧',
          '爱情',
          '动作',
          '科幻',
          '悬疑',
          '犯罪',
          '惊悚',
          '冒险',
          '音乐',
          '历史',
          '奇幻',
          '恐怖',
          '战争',
          '传记',
          '歌舞',
          '武侠',
          '灾难',
          '西部',
          '纪录片',
          '短片',
        ].map((l) => ({ label: l, value: l })),
      ];
    case 'tv':
      return [
        ...base,
        ...[
          '喜剧',
          '爱情',
          '悬疑',
          '武侠',
          '古装',
          '家庭',
          '犯罪',
          '科幻',
          '恐怖',
          '历史',
          '战争',
          '动作',
          '冒险',
          '传记',
          '剧情',
          '奇幻',
          '惊悚',
          '灾难',
          '歌舞',
          '音乐',
        ].map((l) => ({ label: l, value: l })),
      ];
    case 'show':
      return [
        ...base,
        ...['真人秀', '脱口秀', '音乐', '歌舞'].map((l) => ({ label: l, value: l })),
      ];
    default:
      return base;
  }
}

function getLabelOptions(ct: MultiLevelContentType): Option[] {
  const base = [{ label: '全部', value: 'all' }];
  if (ct === 'anime-movie') {
    return [
      ...base,
      ...[
        '定格动画',
        '传记',
        '美国动画',
        '爱情',
        '黑色幽默',
        '歌舞',
        '儿童',
        '二次元',
        '动物',
        '青春',
        '历史',
        '励志',
        '恶搞',
        '治愈',
        '运动',
        '后宫',
        '人性',
        '悬疑',
        '恋爱',
        '魔幻',
        '科幻',
      ].map((l) => ({ label: l, value: l })),
    ];
  }
  if (ct === 'anime-tv') {
    return [
      ...base,
      ...[
        '国漫',
        '黑色幽默',
        '历史',
        '歌舞',
        '励志',
        '恶搞',
        '治愈',
        '运动',
        '后宫',
        '人性',
        '悬疑',
        '恋爱',
        '魔幻',
        '科幻',
      ].map((l) => ({ label: l, value: l })),
    ];
  }
  return base;
}

function getRegionOptions(ct: MultiLevelContentType): Option[] {
  const base = [{ label: '全部', value: 'all' }];
  const list =
    ct === 'movie' || ct === 'anime-movie'
      ? [
          '华语',
          '欧美',
          '韩国',
          '日本',
          '中国大陆',
          '美国',
          '中国香港',
          '中国台湾',
          '英国',
          '法国',
          '德国',
          '意大利',
          '西班牙',
          '印度',
          '泰国',
          '俄罗斯',
          '加拿大',
          '澳大利亚',
        ]
      : [
          '华语',
          '欧美',
          '国外',
          '韩国',
          '日本',
          '中国大陆',
          '中国香港',
          '美国',
          '英国',
          '泰国',
          '中国台湾',
          '法国',
          '德国',
          '意大利',
          '西班牙',
          '俄罗斯',
          '印度',
          '加拿大',
        ];
  return [...base, ...list.map((l) => ({ label: l, value: l }))];
}

function getPlatformOptions(): Option[] {
  return [
    { label: '全部', value: 'all' },
    ...[
      '腾讯视频',
      '爱奇艺',
      '优酷',
      '芒果TV',
      '哔哩哔哩',
      '湖南卫视',
      'Netflix',
      'HBO',
      'BBC',
      'NHK',
      'Apple TV+',
      'Disney+',
      'tvN',
    ].map((l) => ({ label: l, value: l })),
  ];
}

function getYearOptions(): Option[] {
  const nowYear = new Date().getFullYear();
  const decade = Math.floor(nowYear / 10) * 10;
  const opts: Option[] = [
    { label: '全部', value: 'all' },
    { label: `${decade}年代`, value: `${decade}年代` },
  ];
  for (let y = nowYear; y >= decade; y--) {
    opts.push({ label: String(y), value: String(y) });
  }
  for (let d = decade - 10; d >= 1960; d -= 10) {
    opts.push({ label: `${d}年代`, value: `${d}年代` });
  }
  opts.push({ label: '更早', value: '更早' });
  return opts;
}

interface MultiLevelSelectorProps {
  contentType: MultiLevelContentType;
  value: MultiLevelSelection;
  onChange: (next: MultiLevelSelection) => void;
}

export const MultiLevelSelector: React.FC<MultiLevelSelectorProps> = ({
  contentType,
  value,
  onChange,
}) => {
  const [openKey, setOpenKey] = useState<keyof MultiLevelSelection | null>(null);
  const [panelPos, setPanelPos] = useState<{ left: number; top: number; width: number }>({
    left: 0,
    top: 0,
    width: 340,
  });
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const panelRef = useRef<HTMLDivElement>(null);

  const categories = useMemo<CategoryDef[]>(() => {
    const isAnime = contentType === 'anime-tv' || contentType === 'anime-movie';
    const list: CategoryDef[] = [
      isAnime
        ? { key: 'label', label: '类型', options: getLabelOptions(contentType) }
        : { key: 'type', label: '类型', options: getTypeOptions(contentType) },
      { key: 'region', label: '地区', options: getRegionOptions(contentType) },
      { key: 'year', label: '年代', options: getYearOptions() },
    ];
    if (contentType === 'tv' || contentType === 'show' || contentType === 'anime-tv') {
      list.push({ key: 'platform', label: '平台', options: getPlatformOptions() });
    }
    list.push({
      key: 'sort',
      label: '排序',
      options: [
        { label: '综合排序', value: 'T' },
        { label: '近期热度', value: 'U' },
        {
          label: contentType === 'tv' || contentType === 'show' ? '首播时间' : '首映时间',
          value: 'R',
        },
        { label: '高分优先', value: 'S' },
      ],
    });
    return list;
  }, [contentType]);

  useEffect(() => {
    if (!openKey) return;
    const close = () => setOpenKey(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      const btn = btnRefs.current[openKey];
      if (btn?.contains(target)) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [openKey]);

  const toggleOpen = (key: keyof MultiLevelSelection) => {
    if (openKey === key) {
      setOpenKey(null);
      return;
    }
    const btn = btnRefs.current[key];
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const width = Math.min(420, window.innerWidth - 24);
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12);
    const top = Math.min(rect.bottom + 8, window.innerHeight - 240);
    setPanelPos({ left, top, width });
    setOpenKey(key);
  };

  const hasCustom =
    value.type !== 'all' ||
    value.label !== 'all' ||
    value.region !== 'all' ||
    value.year !== 'all' ||
    value.platform !== 'all' ||
    value.sort !== 'T';

  const activeCategory = categories.find((c) => c.key === openKey);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {categories.map((cat) => {
        const curVal = value[cat.key];
        const isDefault = cat.key === 'sort' ? curVal === 'T' || !curVal : curVal === 'all' || !curVal;
        const optLabel = cat.options.find((o) => o.value === curVal)?.label || cat.label;
        const isOpen = openKey === cat.key;
        return (
          <button
            key={cat.key}
            ref={(el) => {
              btnRefs.current[cat.key] = el;
            }}
            type="button"
            onClick={() => toggleOpen(cat.key)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
              !isDefault || isOpen
                ? 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border-brand-500/40'
                : 'bg-white/75 dark:bg-gray-900/70 text-gray-700 dark:text-gray-200 border-gray-200/80 dark:border-gray-700/80 hover:border-brand-500/40'
            }`}
          >
            <span>{isDefault ? cat.label : `${cat.label}: ${optLabel}`}</span>
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`}
            />
          </button>
        );
      })}

      {hasCustom && (
        <button
          type="button"
          onClick={() => {
            setOpenKey(null);
            onChange({ ...DEFAULT_MULTI_LEVEL });
          }}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs text-gray-500 hover:text-brand-600 dark:text-gray-400 dark:hover:text-brand-400 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
        >
          <RotateCcw className="w-3 h-3" />
          <span>重置</span>
        </button>
      )}

      {activeCategory &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            className={`fixed ${Z_LAYERS.CONTEXT_MENU} rounded-2xl bg-white/95 dark:bg-gray-900/95 border border-gray-200 dark:border-gray-700 shadow-2xl backdrop-blur-xl p-3 max-h-72 overflow-y-auto`}
            style={{ left: panelPos.left, top: panelPos.top, width: panelPos.width }}
          >
            <div className="text-[11px] font-semibold text-gray-400 mb-2 px-1">
              选择{activeCategory.label}
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5">
              {activeCategory.options.map((opt) => {
                const selected = value[activeCategory.key] === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      onChange({ ...value, [activeCategory.key]: opt.value });
                      setOpenKey(null);
                    }}
                    className={`px-2 py-1.5 rounded-xl text-xs truncate transition-colors ${
                      selected
                        ? 'bg-brand-500 text-white font-semibold shadow-sm'
                        : 'bg-gray-100/80 dark:bg-gray-800/70 text-gray-700 dark:text-gray-200 hover:bg-brand-500/15 hover:text-brand-600 dark:hover:text-brand-300'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
