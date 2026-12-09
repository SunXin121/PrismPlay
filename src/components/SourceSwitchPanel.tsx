import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Gauge,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  WifiOff,
  Zap,
} from 'lucide-react';
import { Select } from '@/components/Select';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { formatSpeed } from '@/lib/format';
import { useApp } from '@/store/appStore';
import type {
  CmsVideoItem,
  PlayContextMeta,
  SourceProbeCandidate,
  SourceProbeResult,
  UnifiedPlaySession,
} from '@/types';

interface SourceSwitchPanelProps {
  currentSession: UnifiedPlaySession;
  displayTitle: string;
  episodeIndex: number;
  currentTimePos: number;
  meta: PlayContextMeta;
  useLightTextOnBackdrop: boolean;
  onSwitchSession: (next: UnifiedPlaySession, preservePosSec: number, lineId?: string) => void;
  onResultCountChange?: (count: number) => void;
}

/**
 * Multi-source smart speed test, deduplication, auto-optimization & TVBox in-card line switch (T3.2).
 */
export const SourceSwitchPanel: React.FC<SourceSwitchPanelProps> = ({
  currentSession,
  displayTitle,
  episodeIndex,
  currentTimePos,
  meta,
  useLightTextOnBackdrop,
  onSwitchSession,
  onResultCountChange,
}) => {
  const { showToast } = useApp();
  const [query, setQuery] = useState(() => meta.title || currentSession.searchTitle || displayTitle);
  const [searching, setSearching] = useState(false);
  const [probing, setProbing] = useState(false);
  const [switchingKey, setSwitchingKey] = useState<string | null>(null);
  const [items, setItems] = useState<CmsVideoItem[]>([]);
  const [probes, setProbes] = useState<Record<string, SourceProbeResult>>({});
  const [dedupe, setDedupe] = useState(true);
  const [strategy, setStrategy] = useState<string>('balanced');
  const [expandedDetail, setExpandedDetail] = useState<Record<string, UnifiedPlaySession>>({});
  const fetchedForRef = useRef<string>('');

  const itemKey = (it: CmsVideoItem) => `${it.source}+${it.id}`;

  const pickProbeUrl = (it: CmsVideoItem): string => {
    const eps = it.episodes || [];
    if (eps.length === 0) return '';
    return eps[Math.min(episodeIndex, eps.length - 1)] || eps[0] || '';
  };

  const runProbe = useCallback(
    async (list: CmsVideoItem[], force = false, stratOverride?: string) => {
      if (!isTauriRuntime() || list.length === 0) return;
      const candidates: SourceProbeCandidate[] = list
        .map((it) => ({
          key: itemKey(it),
          url: pickProbeUrl(it),
        }))
        .filter((c) => c.url.startsWith('http://') || c.url.startsWith('https://'));

      if (candidates.length === 0) return;
      setProbing(true);
      try {
        const res = await api.playerProbeSources({
          candidates,
          strategy: stratOverride || strategy,
          mode: 'fast',
          timeoutMs: 6000,
          force,
        });
        setProbes((prev) => {
          const next = { ...prev };
          for (const r of res) next[r.key] = r;
          return next;
        });
      } catch (e) {
        showToast(getErrorMessage(e, '测速失败'), 'error');
      } finally {
        setProbing(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [episodeIndex, strategy]
  );

  const runSearch = useCallback(
    async (kw: string, autoProbe = true) => {
      const clean = kw.trim();
      if (!clean || !isTauriRuntime()) return;
      setSearching(true);
      try {
        const resp = await api.sourcesSearchMulti(clean);
        const normTarget = clean.toLowerCase().replace(/\s+/g, '');
        const sorted = [...(resp.results || [])].sort((a, b) => {
          const ae = a.title.toLowerCase().replace(/\s+/g, '') === normTarget ? 1 : 0;
          const be = b.title.toLowerCase().replace(/\s+/g, '') === normTarget ? 1 : 0;
          return be - ae || b.episodeCount - a.episodeCount;
        });
        setItems(sorted);
        if (autoProbe && sorted.length > 0) {
          void runProbe(sorted.slice(0, 16), false);
        }
      } catch (e) {
        showToast(getErrorMessage(e, '搜索备用片源失败'), 'error');
      } finally {
        setSearching(false);
      }
    },
    [runProbe, showToast]
  );

  useEffect(() => {
    const clean = (meta.title || currentSession.searchTitle || displayTitle || '').trim();
    if (!clean || clean.startsWith('夸克分享 ') || clean.includes('://')) return;
    if (fetchedForRef.current === `${currentSession.id}:${clean}`) return;
    fetchedForRef.current = `${currentSession.id}:${clean}`;
    setQuery(clean);
    void runSearch(clean, true);
  }, [currentSession.id, currentSession.searchTitle, displayTitle, meta.title, runSearch]);

  const displayedItems = useMemo(() => {
    let list = items;
    if (dedupe) {
      const seen = new Set<string>();
      list = list.filter((it) => {
        const k = `${it.source}::${it.title.trim().toLowerCase()}`;
        const url = pickProbeUrl(it);
        const uk = url ? `url::${url}` : '';
        if (seen.has(k) || (uk && seen.has(uk))) return false;
        seen.add(k);
        if (uk) seen.add(uk);
        return true;
      });
    }
    return [...list].sort((a, b) => {
      const ka = itemKey(a);
      const kb = itemKey(b);
      if (ka === currentSession.id) return -1;
      if (kb === currentSession.id) return 1;
      const pa = probes[ka];
      const pb = probes[kb];
      const sa = pa ? pa.score : -0.5;
      const sb = pb ? pb.score : -0.5;
      return sb - sa || b.episodeCount - a.episodeCount;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, dedupe, probes, currentSession.id, episodeIndex]);

  useEffect(() => {
    onResultCountChange?.(displayedItems.length);
  }, [displayedItems.length, onResultCountChange]);

  const handleSelectItem = async (it: CmsVideoItem, lineId?: string) => {
    const key = itemKey(it);
    setSwitchingKey(key);
    try {
      const cached = expandedDetail[key];
      const unified =
        cached || (await api.sourceGetDetailSession(it.source, it.id));
      setExpandedDetail((prev) => ({ ...prev, [key]: unified }));
      onSwitchSession(unified, currentTimePos, lineId);
    } catch (e) {
      showToast(getErrorMessage(e, `切换到 ${it.sourceName} 失败`), 'error');
    } finally {
      setSwitchingKey(null);
    }
  };

  const handleExpandLines = async (it: CmsVideoItem) => {
    const key = itemKey(it);
    if (expandedDetail[key]) return;
    try {
      const unified = await api.sourceGetDetailSession(it.source, it.id);
      setExpandedDetail((prev) => ({ ...prev, [key]: unified }));
    } catch {
      // ignore
    }
  };

  const handleAutoPickBest = async () => {
    const okItems = displayedItems.filter((it) => probes[itemKey(it)]?.status === 'ok');
    if (okItems.length === 0) {
      await runProbe(displayedItems.slice(0, 16), true);
      showToast('已重新测速，请查看结果或再次点击优选', 'info');
      return;
    }
    const best = [...okItems].sort(
      (a, b) => (probes[itemKey(b)]?.score ?? 0) - (probes[itemKey(a)]?.score ?? 0)
    )[0];
    if (!best) return;
    const bestKey = itemKey(best);
    if (bestKey === currentSession.id) {
      showToast(`当前源「${best.sourceName}」已是最优线路`, 'success');
      return;
    }
    const p = probes[bestKey];
    showToast(
      `已自动优选「${best.sourceName}」(${p.quality} · ${p.pingTimeMs}ms)`,
      'success'
    );
    await handleSelectItem(best);
  };

  const cardBase = useLightTextOnBackdrop
    ? 'bg-white/10 border-white/15 text-white hover:bg-white/18'
    : 'bg-white/75 dark:bg-white/8 border-gray-200/70 dark:border-white/10 text-gray-800 dark:text-gray-100 hover:border-brand-400/60';

  return (
    <div className="space-y-2.5">
      {/* Search + Strategy Controls */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runSearch(query, true);
        }}
        className="flex items-center gap-1.5"
      >
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索同名视频源..."
          className={`flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-xs border focus:outline-none ${
            useLightTextOnBackdrop
              ? 'bg-white/10 border-white/20 text-white placeholder:text-white/50'
              : 'bg-white/80 dark:bg-gray-900/60 border-gray-200 dark:border-gray-700'
          }`}
        />
        <button
          type="submit"
          disabled={searching}
          className="px-2.5 py-1.5 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
          title="搜索多源"
        >
          {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
        </button>
      </form>

      <div className="flex items-center justify-between gap-1.5 flex-wrap text-[11px]">
        <div className="flex items-center gap-1">
          <Select
            size="xs"
            fullWidth={false}
            variant={useLightTextOnBackdrop ? 'backdrop' : 'subtle'}
            value={strategy}
            onChange={(next) => {
              setStrategy(next);
              if (items.length > 0) void runProbe(items.slice(0, 16), false, next);
            }}
            className="text-[11px] min-h-[26px]"
            options={[
              { value: 'balanced', label: '综合优选' },
              { value: 'quality', label: '画质优先' },
              { value: 'speed', label: '速度优先' },
            ]}
          />
          <label className="inline-flex items-center gap-1 cursor-pointer opacity-80 px-1">
            <input
              type="checkbox"
              checked={dedupe}
              onChange={(e) => setDedupe(e.target.checked)}
              className="accent-brand-500"
            />
            去重
          </label>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={probing || displayedItems.length === 0}
            onClick={() => void runProbe(displayedItems.slice(0, 16), true)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border disabled:opacity-40 transition-colors ${
              useLightTextOnBackdrop
                ? 'bg-white/10 hover:bg-white/20 border-white/15 text-white'
                : 'bg-gray-100 hover:bg-gray-200 dark:bg-white/10 dark:hover:bg-white/20 border-gray-200/80 dark:border-white/15 text-gray-700 dark:text-gray-200'
            }`}
            title="全部复测"
          >
            <RefreshCw className={`w-3 h-3 ${probing ? 'animate-spin' : ''}`} />
            测速
          </button>
          <button
            type="button"
            disabled={probing || displayedItems.length === 0}
            onClick={() => void handleAutoPickBest()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-brand-500/20 text-brand-500 dark:text-brand-300 border border-brand-500/35 hover:bg-brand-500/30 disabled:opacity-40 font-medium"
          >
            <Sparkles className="w-3 h-3" />
            优选
          </button>
        </div>
      </div>

      {/* Candidate Source Cards */}
      {searching && displayedItems.length === 0 ? (
        <div className="py-6 text-center text-xs opacity-70 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" />
          正在并发搜索可用视频源...
        </div>
      ) : displayedItems.length === 0 ? (
        <div className="py-4 text-center text-[11px] opacity-65">
          暂无匹配的 CMS / 脚本 / TVBox 备用源
        </div>
      ) : (
        <div className="space-y-1.5">
          {displayedItems.map((it) => {
            const key = itemKey(it);
            const isCurrent = key === currentSession.id;
            const probe = probes[key];
            const isBusy = switchingKey === key;
            const detail = expandedDetail[key];
            const isTvbox = it.sourceKind === 'tvbox' || it.source.startsWith('tvbox:');
            const inlineLines = detail?.lines || (isCurrent ? currentSession.lines : []);

            return (
              <div
                key={key}
                className={`rounded-xl border p-2.5 transition-all ${
                  isCurrent
                    ? 'bg-brand-500/20 border-brand-400/70 shadow-sm'
                    : cardBase
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleSelectItem(it)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-semibold truncate">{it.sourceName}</span>
                      {isCurrent && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded text-[9px] font-bold bg-brand-500 text-white">
                          <Check className="w-2.5 h-2.5" />
                          当前
                        </span>
                      )}
                      {isTvbox && (
                        <span className="px-1 rounded text-[9px] bg-violet-500/25 text-violet-300 border border-violet-400/30">
                          TVBox
                        </span>
                      )}
                      <span className="text-[10px] opacity-65 font-mono">
                        {it.episodeCount}集
                      </span>
                    </div>
                    <div className="text-[10px] opacity-70 truncate mt-0.5">
                      {it.title}
                      {it.vodRemarks ? ` · ${it.vodRemarks}` : ''}
                    </div>
                  </button>

                  <div className="flex items-center gap-1 flex-shrink-0">
                    {isBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-brand-400" />
                    ) : (
                      <button
                        type="button"
                        onClick={() => void runProbe([it], true)}
                        title="单独复测此源"
                        className="p-1 rounded hover:bg-black/10 dark:hover:bg-white/10 opacity-70 hover:opacity-100"
                      >
                        <Gauge className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(isTvbox || it.playGroups.length > 1) && inlineLines.length <= 1 && (
                      <button
                        type="button"
                        onClick={() => void handleExpandLines(it)}
                        title="展开多线路"
                        className="p-1 rounded hover:bg-black/10 dark:hover:bg-white/10 opacity-70 hover:opacity-100"
                      >
                        <Layers className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Speed probe badges */}
                {probe && (
                  <div className="mt-1.5 flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
                    {probe.status === 'ok' ? (
                      <>
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-500 dark:text-emerald-300 font-semibold">
                          {probe.quality}
                        </span>
                        {probe.loadSpeedBps > 0 && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-300">
                            <Zap className="w-2.5 h-2.5" />
                            {formatSpeed(probe.loadSpeedBps)}
                          </span>
                        )}
                        <span className="opacity-75">{probe.pingTimeMs}ms</span>
                        <span className="opacity-60">分 {probe.score.toFixed(0)}</span>
                      </>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-500 dark:text-rose-300">
                        <WifiOff className="w-2.5 h-2.5" />
                        {probe.status === 'timeout'
                          ? '超时'
                          : probe.status === 'unsupported'
                            ? '不支持'
                            : '不可达'}
                      </span>
                    )}
                  </div>
                )}

                {/* In-card line switcher (TVBox / multi-group CMS) */}
                {inlineLines.length > 1 && (
                  <div className="mt-1.5 flex items-center gap-1 flex-wrap pt-1.5 border-t border-current/10">
                    {inlineLines.map((ln) => (
                      <button
                        key={ln.id}
                        type="button"
                        onClick={() => void handleSelectItem(it, ln.id)}
                        className="px-2 py-0.5 rounded-full text-[10px] bg-black/10 dark:bg-white/10 hover:bg-brand-500 hover:text-white transition-colors"
                      >
                        {ln.name} ({ln.episodes.length})
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
