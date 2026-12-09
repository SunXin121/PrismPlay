import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  Filter,
  HardDrive,
  Layers,
  LayoutGrid,
  List as ListIcon,
  Loader2,
} from 'lucide-react';
import { DanmakuPanel } from '@/components/DanmakuPanel';
import { EpisodeFilterSettings } from '@/components/EpisodeFilterSettings';
import { PansouPanel } from '@/components/PansouPanel';
import { SourceSwitchPanel } from '@/components/SourceSwitchPanel';
import { isEpisodeHiddenByFilter } from '@/lib/episodeUtils';
import { formatBytes } from '@/lib/format';
import { getActiveEpisodes } from '@/lib/session';
import { Z_LAYERS } from '@/lib/zIndex';
import type {
  DanmakuLoadedInfo,
  EpisodeFilterConfig,
  EpisodeProgressEntry,
  EpisodeTitleCorrection,
  MediaEpisodeItem,
  MediaSubtitleItem,
  PlayContextMeta,
  UnifiedPlaySession,
} from '@/types';

const EPISODES_PER_PAGE = 50;

export type RightPanelTab = 'episodes' | 'sources' | 'danmaku';

interface EpisodeSelectorPanelProps {
  session: UnifiedPlaySession;
  activeLineId: string;
  onSelectLine?: (lineId: string) => void;
  episodeIndex: number;
  activeTab: RightPanelTab;
  onTabChange: (tab: RightPanelTab) => void;
  onSelectEpisode: (index: number) => void;
  displayTitle: string;
  meta: PlayContextMeta;
  isCurrentMpv: boolean;
  useLightTextOnBackdrop: boolean;
  danmakuStatus: 'idle' | 'matching' | 'loaded' | 'empty' | 'error';
  danmakuNote: string;
  danmakuInfo: DanmakuLoadedInfo | null;
  onDanmakuLoaded: (info: DanmakuLoadedInfo) => void;
  loadingSubId: string | null;
  onLoadExternalSub: (sub: MediaSubtitleItem) => void;
  // ── Phase 3 & 6 optional props ──
  filterConfig?: EpisodeFilterConfig | null;
  onSaveFilterConfig?: (next: EpisodeFilterConfig) => void;
  episodeProgress?: Record<string, EpisodeProgressEntry>;
  episodeTitleCorrection?: EpisodeTitleCorrection | null;
  currentTimePos?: number;
  onSwitchSession?: (next: UnifiedPlaySession, preservePosSec: number, lineId?: string) => void;
  offlineEpisodeIndices?: Set<number>;
}

function getShortEpisodeLabel(ep: MediaEpisodeItem, index: number): string {
  if (ep.isOva) {
    return ep.episode != null ? `SP${ep.episode}` : `SP${index + 1}`;
  }
  if (ep.episode != null) {
    return String(ep.episode);
  }
  return String(index + 1);
}

/**
 * Replica of MoonTVPlus `EpisodeSelector` layout upgraded for `UnifiedPlaySession`:
 * - Seamless 3-tab header: 选集 | 换源 | 弹幕
 * - Optional multi-line switcher strip when `session.lines.length > 1` (TVBox / multi-group CMS)
 * - Batch range strip (1-50, 51-100...) + reverse sort + grid/list toggle
 * - Compact green-highlighted episode grid buttons (right-click shows full filename/URL)
 * - Collapsible external subtitles tray (supports both netdisk lazy-download & direct/local subs)
 */
const EpisodeSelectorPanelInner: React.FC<EpisodeSelectorPanelProps> = ({
  session,
  activeLineId,
  onSelectLine,
  episodeIndex,
  activeTab,
  onTabChange,
  onSelectEpisode,
  displayTitle,
  meta,
  isCurrentMpv,
  useLightTextOnBackdrop,
  danmakuStatus,
  danmakuNote,
  danmakuInfo,
  onDanmakuLoaded,
  loadingSubId,
  onLoadExternalSub,
  filterConfig = null,
  onSaveFilterConfig,
  episodeProgress = {},
  episodeTitleCorrection = null,
  currentTimePos = 0,
  onSwitchSession,
  offlineEpisodeIndices,
}) => {
  const episodes = useMemo(
    () => getActiveEpisodes(session, activeLineId),
    [session, activeLineId]
  );
  const total = episodes.length;
  const [filterOpen, setFilterOpen] = useState(false);

  const activeFilterCount = useMemo(
    () => (filterConfig?.rules || []).filter((r) => r.enabled && r.keyword.trim()).length,
    [filterConfig]
  );

  const filteredAllIndices = useMemo(() => {
    const arr: number[] = [];
    for (let i = 0; i < total; i++) {
      const ep = episodes[i];
      const titleForFilter = `${ep.displayTitle || ''} ${ep.name || ''}`.trim();
      if (i === episodeIndex || !isEpisodeHiddenByFilter(titleForFilter, filterConfig)) {
        arr.push(i);
      }
    }
    return arr;
  }, [episodes, total, filterConfig, episodeIndex]);

  const hiddenCount = total - filteredAllIndices.length;
  const pageCount = Math.max(1, Math.ceil(total / EPISODES_PER_PAGE));

  const defaultViewMode = useMemo<'grid' | 'list'>(() => {
    if (total <= 1) return 'list';
    const numbered = episodes.filter((f) => f.episode != null).length;
    return numbered >= Math.ceil(total * 0.5) || total >= 6 ? 'grid' : 'list';
  }, [episodes, total]);

  const [viewMode, setViewMode] = useState<'grid' | 'list'>(defaultViewMode);
  const [descending, setDescending] = useState(false);
  const [currentPage, setCurrentPage] = useState(() =>
    Math.floor(episodeIndex / EPISODES_PER_PAGE)
  );
  const [subsExpanded, setSubsExpanded] = useState(false);
  const [playSourcesExpanded, setPlaySourcesExpanded] = useState(true);
  const [playSourceCount, setPlaySourceCount] = useState(0);
  const [namePopup, setNamePopup] = useState<{
    ep: MediaEpisodeItem;
    top: number;
    left: number;
  } | null>(null);

  const popupRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setViewMode(defaultViewMode);
  }, [session.id, activeLineId, defaultViewMode]);

  useEffect(() => {
    if (activeTab !== 'sources') {
      setPlaySourceCount(0);
    }
  }, [session.id, activeTab]);

  useEffect(() => {
    setCurrentPage(Math.floor(episodeIndex / EPISODES_PER_PAGE));
  }, [episodeIndex]);

  useEffect(() => {
    if (!namePopup) return;
    const dismiss = () => setNamePopup(null);
    window.addEventListener('click', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('click', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [namePopup]);

  const categories = useMemo(() => {
    const list: string[] = [];
    for (let i = 0; i < pageCount; i++) {
      const start = i * EPISODES_PER_PAGE + 1;
      const end = Math.min(total, (i + 1) * EPISODES_PER_PAGE);
      list.push(total === 0 ? '0' : `${start}-${end}`);
    }
    return list;
  }, [pageCount, total]);

  const visibleIndices = useMemo(() => {
    const start = currentPage * EPISODES_PER_PAGE;
    const end = Math.min(total, start + EPISODES_PER_PAGE);
    const arr = filteredAllIndices.filter((i) => i >= start && i < end);
    return descending ? [...arr].reverse() : arr;
  }, [currentPage, total, descending, filteredAllIndices]);

  const getCorrectedSubtitle = (ep: MediaEpisodeItem, idx: number): string | undefined => {
    const map = episodeTitleCorrection?.titles;
    if (!map) return undefined;
    const epNum = ep.episode ?? idx + 1;
    return map[String(epNum)] || map[String(idx + 1)] || map[ep.id] || undefined;
  };

  const currentEp = episodes[episodeIndex];

  const pansouKeyword = useMemo(() => {
    const raw =
      displayTitle && displayTitle !== 'PrismPlay 播放'
        ? displayTitle
        : meta.title || session.searchTitle || '';
    return raw.trim();
  }, [displayTitle, meta.title, session.searchTitle]);

  const canAutoSearchPansou = Boolean(
    session.origin !== 'live' &&
      pansouKeyword &&
      !pansouKeyword.startsWith('夸克分享 ') &&
      !pansouKeyword.includes('://')
  );

  const panelSurfaceClass = useLightTextOnBackdrop
    ? 'bg-black/62 dark:bg-gray-950/68 border-white/20 text-white'
    : 'bg-white/88 dark:bg-gray-900/85 border-gray-200/70 dark:border-white/15 text-gray-900 dark:text-gray-100 shadow-sm';

  const inactiveTabClass = useLightTextOnBackdrop
    ? 'text-white/75 hover:text-white'
    : 'text-gray-700 hover:text-brand-600 dark:text-gray-300 dark:hover:text-brand-400';

  const inactiveActionTextClass = useLightTextOnBackdrop
    ? 'text-white/70 hover:text-white'
    : 'text-gray-600 hover:text-brand-600 dark:text-gray-400 dark:hover:text-brand-400';

  const iconButtonClass = useLightTextOnBackdrop
    ? 'text-white/80 hover:text-white hover:bg-white/15'
    : 'text-gray-600 hover:text-gray-900 hover:bg-gray-200/60 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-white/10';

  const inactiveEpisodeClass = useLightTextOnBackdrop
    ? 'bg-white/12 text-white border-white/15 hover:bg-white/22 hover:scale-105'
    : 'bg-gray-100/90 text-gray-800 border-gray-200/80 hover:bg-brand-50 hover:text-brand-700 hover:border-brand-300 hover:scale-105 dark:bg-white/10 dark:text-gray-200 dark:border-white/10 dark:hover:bg-white/20';

  const inactiveRowClass = useLightTextOnBackdrop
    ? 'bg-white/10 text-white border-white/12 hover:bg-white/20'
    : 'bg-white/70 text-gray-800 border-gray-200/70 hover:bg-brand-50/80 hover:border-brand-300 dark:bg-white/8 dark:text-gray-200 dark:border-white/10 dark:hover:bg-white/15';

  const dividerClass = useLightTextOnBackdrop
    ? 'border-white/20'
    : 'border-gray-300/80 dark:border-gray-700';

  return (
    <div
      className={`md:ml-2 px-4 py-0 h-full rounded-xl flex flex-col border overflow-hidden ${panelSurfaceClass}`}
    >
      {/* Seamless 3-Tab Header matching MoonTVPlus (选集 | 换源 | 弹幕) */}
      <div className={`flex mb-1 -mx-4 flex-shrink-0 border-b ${dividerClass}`}>
        {(
          [
            { id: 'episodes', label: session.origin === 'live' ? '频道' : '选集', count: total > 1 ? total : undefined },
            { id: 'sources', label: '换源' },
            {
              id: 'danmaku',
              label: '弹幕',
              count: danmakuInfo ? danmakuInfo.renderedCount : undefined,
            },
          ] as Array<{ id: RightPanelTab; label: string; count?: number }>
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`flex-1 py-3 px-2 text-center text-sm font-medium transition-all duration-200 relative cursor-pointer ${
                active ? 'text-brand-500 dark:text-brand-400' : inactiveTabClass
              }`}
            >
              <span>{tab.label}</span>
              {tab.count != null && (
                <span className="ml-1 text-[10px] opacity-75 font-mono">{tab.count}</span>
              )}
              {active && (
                <div className="absolute bottom-0 left-4 right-4 h-0.5 rounded-full bg-brand-500 dark:bg-brand-400" />
              )}
            </button>
          );
        })}
      </div>

      {/* Tab 1: 选集 */}
      {activeTab === 'episodes' && (
        <>
          {/* Multi-Line Switcher (shown for TVBox / multi-play-group CMS sources) */}
          {session.lines.length > 1 && onSelectLine && (
            <div
              className={`flex items-center gap-1.5 py-2 -mx-4 px-4 border-b ${dividerClass} overflow-x-auto scrollbar-hide flex-shrink-0`}
            >
              <Layers className="w-3.5 h-3.5 text-brand-500 flex-shrink-0" />
              {session.lines.map((line) => {
                const active = line.id === activeLineId;
                return (
                  <button
                    key={line.id}
                    type="button"
                    onClick={() => onSelectLine(line.id)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors border ${
                      active
                        ? 'bg-brand-500 text-white border-brand-400'
                        : useLightTextOnBackdrop
                          ? 'bg-white/10 text-white/85 border-white/15 hover:bg-white/20'
                          : 'bg-white/60 dark:bg-white/10 text-gray-700 dark:text-gray-200 border-gray-200/70 dark:border-white/10 hover:bg-brand-500/10'
                    }`}
                  >
                    {line.name}
                    <span className="ml-1 opacity-70 font-mono text-[10px]">
                      {line.episodes.length}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Batch Range Tabs + Sort + Grid/List Toggle */}
          <div
            className={`relative z-20 flex items-center gap-2 mb-3 border-b ${dividerClass} -mx-4 px-4 flex-shrink-0`}
          >
            <div className="flex-1 overflow-x-auto scrollbar-hide">
              <div className="flex gap-1 min-w-max">
                {categories.map((label, idx) => {
                  const isActive = idx === currentPage;
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => setCurrentPage(idx)}
                      className={`px-3 relative py-2 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap flex-shrink-0 text-center ${
                        isActive
                          ? 'text-brand-500 dark:text-brand-400'
                          : inactiveActionTextClass
                      }`}
                    >
                      {label}
                      {isActive && (
                        <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-brand-500 dark:bg-brand-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {onSaveFilterConfig && session.origin !== 'live' && (
              <button
                type="button"
                onClick={() => setFilterOpen(true)}
                title={
                  activeFilterCount > 0
                    ? `选集过滤（${activeFilterCount} 条规则，已隐藏 ${hiddenCount} 集）`
                    : '选集过滤规则'
                }
                className={`relative flex-shrink-0 w-7 h-7 rounded-md flex items-center justify-center transition-colors ${
                  activeFilterCount > 0
                    ? 'text-brand-400 bg-brand-500/15'
                    : iconButtonClass
                }`}
              >
                <Filter className="w-3.5 h-3.5" />
                {activeFilterCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-brand-500 text-white text-[9px] font-bold flex items-center justify-center">
                    {activeFilterCount}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => setDescending((prev) => !prev)}
              title={descending ? '切换正序' : '切换倒序'}
              className={`flex-shrink-0 w-7 h-7 rounded-md flex items-center justify-center transition-colors ${iconButtonClass}`}
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setViewMode((m) => (m === 'grid' ? 'list' : 'grid'))}
              title={viewMode === 'grid' ? '切换列表视图' : '切换网格视图'}
              className={`flex-shrink-0 w-7 h-7 rounded-md flex items-center justify-center transition-colors ${iconButtonClass}`}
            >
              {viewMode === 'grid' ? (
                <ListIcon className="w-3.5 h-3.5" />
              ) : (
                <LayoutGrid className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {/* Episode Items */}
          {viewMode === 'grid' ? (
            <div className="flex flex-wrap gap-2.5 overflow-y-auto flex-1 content-start pb-4 pr-0.5">
              {visibleIndices.map((idx) => {
                const ep = episodes[idx];
                const isActive = idx === episodeIndex;
                const label = getShortEpisodeLabel(ep, idx);
                const sizeText = ep.size != null && ep.size > 0 ? ` (${formatBytes(ep.size)})` : '';
                const prog = episodeProgress[String(idx)];
                const progPct =
                  prog && prog.durationSec > 0
                    ? Math.min(100, Math.max(0, (prog.positionSec / prog.durationSec) * 100))
                    : 0;
                const watched = progPct >= 90;
                const correctedSub = getCorrectedSubtitle(ep, idx);
                const isOffline = Boolean(offlineEpisodeIndices?.has(idx));
                return (
                  <button
                    key={ep.id}
                    type="button"
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => {
                      if (!isActive) onSelectEpisode(idx);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      setNamePopup({
                        ep,
                        top: Math.max(12, rect.top - 64),
                        left: Math.min(window.innerWidth - 280, Math.max(12, rect.left)),
                      });
                    }}
                    title={`${correctedSub ? `${correctedSub} · ` : ''}${ep.name}${sizeText}${isOffline ? ' · 已离线' : ''}${progPct > 0 ? ` · 已看 ${Math.round(progPct)}%` : ''} · 右键查看详情`}
                    style={
                      visibleIndices.length > 120
                        ? { contentVisibility: 'auto', containIntrinsicSize: '48px 40px' }
                        : undefined
                    }
                    className={`relative overflow-hidden h-10 min-w-10 px-3 py-2 flex items-center justify-center text-sm font-medium rounded-md transition-all duration-200 whitespace-nowrap font-mono border select-none ${
                      isActive
                        ? 'bg-brand-500 text-white border-brand-400 shadow-lg shadow-brand-500/25 dark:bg-brand-600 cursor-default'
                        : inactiveEpisodeClass
                    }`}
                  >
                    {label}
                    {isActive && isCurrentMpv && (
                      <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-white" />
                    )}
                    {!isActive && watched && (
                      <Check className="absolute top-0.5 right-0.5 w-2.5 h-2.5 text-emerald-500" />
                    )}
                    {isOffline && (
                      <HardDrive className="absolute top-0.5 left-0.5 w-2.5 h-2.5 text-sky-400" />
                    )}
                    {progPct > 2 && !isActive && (
                      <span
                        className="absolute bottom-0 left-0 h-0.5 bg-brand-500/85"
                        style={{ width: `${progPct}%` }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col gap-2 overflow-y-auto flex-1 content-start pb-4 pr-0.5">
              {visibleIndices.map((idx) => {
                const ep = episodes[idx];
                const isActive = idx === episodeIndex;
                const badge = getShortEpisodeLabel(ep, idx);
                const prog = episodeProgress[String(idx)];
                const progPct =
                  prog && prog.durationSec > 0
                    ? Math.min(100, Math.max(0, (prog.positionSec / prog.durationSec) * 100))
                    : 0;
                const watched = progPct >= 90;
                const correctedSub = getCorrectedSubtitle(ep, idx);
                const isOffline = Boolean(offlineEpisodeIndices?.has(idx));
                return (
                  <button
                    key={ep.id}
                    type="button"
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => {
                      if (!isActive) onSelectEpisode(idx);
                    }}
                    title={ep.url || ep.name}
                    style={
                      visibleIndices.length > 60
                        ? { contentVisibility: 'auto', containIntrinsicSize: '280px 64px' }
                        : undefined
                    }
                    className={`relative overflow-hidden flex items-start gap-2.5 w-full px-3 py-2.5 rounded-lg border text-left transition-all duration-200 ${
                      isActive
                        ? 'bg-brand-500 text-white border-brand-400 shadow-lg shadow-brand-500/25 dark:bg-brand-600 cursor-default'
                        : inactiveRowClass
                    }`}
                  >
                    <span
                      className={`flex-shrink-0 h-6 min-w-[1.6rem] px-1.5 flex items-center justify-center rounded-md text-xs font-mono font-semibold mt-0.5 ${
                        isActive
                          ? 'bg-white/20 text-white'
                          : useLightTextOnBackdrop
                            ? 'bg-white/15 text-white'
                            : 'bg-black/5 dark:bg-white/10'
                      }`}
                    >
                      {badge}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate text-xs sm:text-sm font-medium">
                          {correctedSub || ep.displayTitle || ep.name}
                        </span>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          {isOffline && (
                            <span className="px-1 py-0.2 rounded text-[9px] bg-sky-500/25 text-sky-300 border border-sky-400/30">
                              已离线
                            </span>
                          )}
                          {!isActive && watched && (
                            <span className="px-1 py-0.2 rounded text-[9px] bg-emerald-500/20 text-emerald-500 dark:text-emerald-300">
                              已看
                            </span>
                          )}
                          {isActive && isCurrentMpv && (
                            <span className="w-1.5 h-1.5 rounded-full bg-white" />
                          )}
                        </div>
                      </div>
                      {correctedSub && ep.displayTitle && correctedSub !== ep.displayTitle && (
                        <div className="text-[10px] opacity-65 truncate">{ep.displayTitle}</div>
                      )}
                      {progPct > 2 && !isActive && (
                        <div className="mt-1 h-1 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                          <div
                            className="h-full bg-brand-500"
                            style={{ width: `${progPct}%` }}
                          />
                        </div>
                      )}
                      <div
                        className={`mt-0.5 flex items-center gap-1.5 flex-wrap text-[10px] ${
                          isActive
                            ? 'text-white/85'
                            : useLightTextOnBackdrop
                              ? 'text-white/65'
                              : 'text-gray-500 dark:text-gray-400'
                        }`}
                      >
                        {ep.size != null && ep.size > 0 && <span>{formatBytes(ep.size)}</span>}
                        {ep.qualityTags.slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className={`px-1 rounded ${
                              isActive
                                ? 'bg-white/20 text-white'
                                : useLightTextOnBackdrop
                                  ? 'bg-white/15 text-white/90'
                                  : 'bg-black/5 dark:bg-white/10'
                            }`}
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Collapsible External Subtitles Tray */}
          {session.subtitles.length > 0 && (
            <div className={`border-t ${dividerClass} -mx-4 px-4 py-2 flex-shrink-0`}>
              <button
                type="button"
                onClick={() => setSubsExpanded((v) => !v)}
                className={`w-full flex items-center justify-between text-xs font-medium py-0.5 ${
                  useLightTextOnBackdrop ? 'text-white/90' : 'text-gray-700 dark:text-gray-200'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-amber-400" />
                  <span>外挂字幕 ({session.subtitles.length})</span>
                </span>
                {subsExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 opacity-70" />
                ) : (
                  <ChevronUp className="w-3.5 h-3.5 opacity-70" />
                )}
              </button>
              {subsExpanded && (
                <div className="mt-2 max-h-32 overflow-y-auto space-y-1 pr-0.5">
                  {session.subtitles.map((sub) => {
                    const matched = currentEp && sub.matchedEpisodeId === currentEp.id;
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        disabled={loadingSubId === sub.id || !isCurrentMpv}
                        onClick={() => onLoadExternalSub(sub)}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg text-[11px] flex items-center justify-between gap-2 disabled:opacity-45 transition-colors ${
                          useLightTextOnBackdrop
                            ? 'bg-white/10 hover:bg-amber-500/25 text-white'
                            : 'bg-white/70 dark:bg-white/10 hover:bg-amber-500/20'
                        }`}
                        title="点击挂载到当前播放器"
                      >
                        <span className="truncate">
                          {matched && <span className="text-brand-400 mr-1">★</span>}
                          {sub.name}
                        </span>
                        {loadingSubId === sub.id && (
                          <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Tab 2: 换源 (Multi-Source Speed Test & Auto-Optimization + PanSou Netdisk Search) */}
      {activeTab === 'sources' && (
        <div className="flex-1 min-h-0 overflow-y-auto py-2 pr-0.5 space-y-3">
          {onSwitchSession && session.origin !== 'live' && (
            <div
              className={`rounded-xl border transition-colors ${
                useLightTextOnBackdrop
                  ? 'bg-white/5 border-white/12'
                  : 'bg-gray-50/70 dark:bg-white/[0.03] border-gray-200/70 dark:border-white/10'
              }`}
            >
              <button
                type="button"
                onClick={() => setPlaySourcesExpanded((v) => !v)}
                aria-expanded={playSourcesExpanded}
                className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors ${
                  playSourcesExpanded
                    ? useLightTextOnBackdrop
                      ? 'border-b border-white/10 rounded-t-xl'
                      : 'border-b border-gray-200/60 dark:border-white/10 rounded-t-xl'
                    : 'rounded-xl'
                } ${
                  useLightTextOnBackdrop
                    ? 'text-white/90 hover:bg-white/8'
                    : 'text-gray-800 dark:text-gray-100 hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="text-xs font-semibold truncate">多源测速与智能换源</span>
                  {playSourceCount > 0 && (
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                        useLightTextOnBackdrop
                          ? 'bg-white/15 text-white/85'
                          : 'bg-brand-500/12 text-brand-600 dark:text-brand-400'
                      }`}
                    >
                      {playSourceCount}
                    </span>
                  )}
                </span>
                <span
                  className={`inline-flex items-center gap-0.5 text-[11px] flex-shrink-0 ${
                    useLightTextOnBackdrop
                      ? 'text-white/70'
                      : 'text-gray-500 dark:text-gray-400'
                  }`}
                >
                  <span>{playSourcesExpanded ? '收起' : '展开'}</span>
                  {playSourcesExpanded ? (
                    <ChevronUp className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5" />
                  )}
                </span>
              </button>
              <div className={playSourcesExpanded ? 'p-2.5' : 'hidden'}>
                <SourceSwitchPanel
                  currentSession={session}
                  displayTitle={displayTitle}
                  episodeIndex={episodeIndex}
                  currentTimePos={currentTimePos}
                  meta={meta}
                  useLightTextOnBackdrop={useLightTextOnBackdrop}
                  onSwitchSession={onSwitchSession}
                  onResultCountChange={setPlaySourceCount}
                />
              </div>
            </div>
          )}
          <div
            className={`rounded-xl p-2.5 border ${
              useLightTextOnBackdrop
                ? 'bg-gray-950/70 border-white/10 text-gray-100'
                : 'bg-gray-50/90 dark:bg-gray-900/75 border-gray-200/70 dark:border-white/10 text-gray-900 dark:text-gray-100'
            }`}
          >
            <PansouPanel
              keyword={pansouKeyword}
              autoSearch={canAutoSearchPansou}
              compact
              mediaMeta={(() => {
                const savedPos =
                  episodeProgress[String(episodeIndex)]?.positionSec ??
                  meta.initialPositionSec ??
                  0;
                const effectivePos = currentTimePos >= 5 ? currentTimePos : savedPos;
                const carryResume =
                  session.origin !== 'live' && (effectivePos >= 5 || episodeIndex > 0);
                return {
                  title: displayTitle,
                  poster: meta.poster,
                  backdrop: meta.backdrop,
                  year: meta.year,
                  overview: meta.overview,
                  tmdbId: meta.tmdbId,
                  mediaType: meta.mediaType,
                  voteAverage: meta.voteAverage,
                  initialEpisodeIndex: carryResume ? episodeIndex : undefined,
                  initialEpisodeNumber: carryResume ? (currentEp?.episode ?? null) : undefined,
                  initialSeasonNumber: carryResume ? (currentEp?.season ?? null) : undefined,
                  initialPositionSec:
                    carryResume && effectivePos >= 5 ? effectivePos : undefined,
                  initialDurationSec: carryResume
                    ? (episodeProgress[String(episodeIndex)]?.durationSec ??
                      meta.initialDurationSec)
                    : undefined,
                  inheritedProgressJson:
                    session.origin !== 'live' && Object.keys(episodeProgress).length > 0
                      ? JSON.stringify(episodeProgress)
                      : meta.inheritedProgressJson,
                };
              })()}
            />
          </div>
        </div>
      )}

      {/* Tab 3: 弹幕 (DanmakuPanel) */}
      {activeTab === 'danmaku' && (
        <div className="flex-1 min-h-0 overflow-y-auto py-2 pr-0.5">
          <div
            className={`rounded-xl p-2.5 border ${
              useLightTextOnBackdrop
                ? 'bg-gray-950/70 border-white/10 text-gray-100'
                : 'bg-gray-50/90 dark:bg-gray-900/75 border-gray-200/70 dark:border-white/10 text-gray-900 dark:text-gray-100'
            }`}
          >
            <DanmakuPanel
              mediaKey={session.id}
              title={displayTitle}
              fileName={currentEp?.name || ''}
              seasonNumber={currentEp?.season}
              episodeNumber={currentEp?.episode}
              episodeIndex={episodeIndex}
              totalFiles={total}
              year={meta.year}
              autoStatus={danmakuStatus}
              autoNote={danmakuNote}
              loadedInfo={danmakuInfo}
              onLoaded={onDanmakuLoaded}
            />
          </div>
        </div>
      )}

      {/* Right-click Original Filename / URL Popup */}
      {namePopup && (
        <div
          ref={popupRef}
          onClick={(e) => e.stopPropagation()}
          style={{ top: namePopup.top, left: namePopup.left }}
          className={`fixed ${Z_LAYERS.TOOLTIP} w-64 p-2.5 rounded-xl bg-gray-900/95 text-white text-xs shadow-2xl border border-white/15 backdrop-blur-md space-y-1`}
        >
          <div className="font-medium break-all leading-snug">{namePopup.ep.name}</div>
          {namePopup.ep.url && (
            <div className="text-[10px] text-gray-400 font-mono break-all line-clamp-2">
              {namePopup.ep.url}
            </div>
          )}
          <div className="text-[10px] text-gray-300 flex items-center gap-1.5 flex-wrap">
            {namePopup.ep.size != null && namePopup.ep.size > 0 && (
              <span>{formatBytes(namePopup.ep.size)}</span>
            )}
            {namePopup.ep.qualityTags.map((t) => (
              <span key={t} className="px-1 rounded bg-green-500/25 text-green-300">
                {t}
              </span>
            ))}
          </div>
        </div>
      )}
      {/* Episode Filter Settings Modal (T3.8) */}
      {onSaveFilterConfig && (
        <EpisodeFilterSettings
          open={filterOpen}
          onClose={() => setFilterOpen(false)}
          config={
            filterConfig || {
              key: session.id,
              rules: [],
              reverseMode: false,
              updatedAt: 0,
            }
          }
          onSave={onSaveFilterConfig}
          totalCount={total}
          hiddenCount={hiddenCount}
        />
      )}
    </div>
  );
};

export const EpisodeSelectorPanel = React.memo(EpisodeSelectorPanelInner);
