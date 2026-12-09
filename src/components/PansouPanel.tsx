import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  FolderDown,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  Play,
  RefreshCw,
} from 'lucide-react';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { openExternalUrl } from '@/lib/tauri';
import {
  buildPancheckBatchInputs,
  CLOUD_TYPE_COLORS,
  CLOUD_TYPE_LABELS,
  detectNetdiskLinkLocal,
  extractNoteTags,
  filterHealthyPansouLinks,
  getEnabledNetdiskProviders,
  getEnabledPansouCloudTypes,
  isPancheckResultHealthy,
  normalizeCloudToProvider,
} from '@/lib/format';
import { filterPansouResultByKeyword } from '@/lib/pansouRelevance';
import { useApp } from '@/store/appStore';
import type {
  PancheckLinkResult,
  PansouLink,
  PansouSearchResult,
  PlayContextMeta,
} from '@/types';
import { CapsuleSwitch } from './CapsuleSwitch';
import { ImageViewer, type ViewerImage } from './ImageViewer';

interface PansouPanelProps {
  keyword: string;
  autoSearch?: boolean;
  compact?: boolean;
  mediaMeta?: PlayContextMeta;
}

const QUALITY_FILTERS = ['全部', '4K', 'Remux', '杜比视界', 'HDR', '高帧率', '中字'];

export const PansouPanel: React.FC<PansouPanelProps> = ({
  keyword,
  autoSearch = false,
  compact = false,
  mediaMeta,
}) => {
  const { settings, navigate, openNetdiskAndPlay, showToast } = useApp();
  const [result, setResult] = useState<PansouSearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [activeCloud, setActiveCloud] = useState<string>('');
  const [qualityFilter, setQualityFilter] = useState<string>('全部');
  const [playingUrl, setPlayingUrl] = useState<string | null>(null);
  const [transferringUrl, setTransferringUrl] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [checkProgress, setCheckProgress] = useState<{ completed: number; total: number } | null>(
    null
  );
  const [checkMap, setCheckMap] = useState<Record<string, PancheckLinkResult>>({});
  const [filteredIrrelevantCount, setFilteredIrrelevantCount] = useState(0);
  const [viewerImages, setViewerImages] = useState<ViewerImage[]>([]);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);

  const mountedRef = useRef(true);
  const searchSeqRef = useRef(0);
  const activeTaskIdRef = useRef<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const lastAutoSearchKeyRef = useRef<string>('');

  const hasConfig = Boolean(settings.pansou.enabled && settings.pansou.apiUrl.trim());

  const enabledProviders = useMemo(
    () => getEnabledNetdiskProviders(settings),
    [settings.netdisk, settings.quark]
  );

  const enabledProviderSet = useMemo(
    () => new Set<string>(enabledProviders),
    [enabledProviders]
  );

  const enabledCloudTypes = useMemo(
    () => getEnabledPansouCloudTypes(settings),
    [settings.netdisk, settings.quark]
  );

  const enabledCloudSig = useMemo(() => enabledCloudTypes.join(','), [enabledCloudTypes]);

  const configuredProviderSet = useMemo(() => {
    const s = new Set<string>();
    if (settings.quark.enabled && settings.quark.cookie.trim()) s.add('quark');
    const nd = settings.netdisk;
    if (nd?.uc?.enabled && (nd.uc.cookie.trim() || nd.uc.token.trim())) s.add('uc');
    if (nd?.baidu?.enabled && nd.baidu.cookie.trim()) s.add('baidu');
    if (nd?.tianyi?.enabled && nd.tianyi.account.trim() && nd.tianyi.password.trim()) {
      s.add('tianyi');
    }
    if (nd?.pan123?.enabled && nd.pan123.account.trim() && nd.pan123.password.trim()) {
      s.add('pan123');
    }
    if (nd?.cmcc?.enabled && nd.cmcc.authorization.trim()) s.add('cmcc');
    if (nd?.pan115?.enabled && nd.pan115.cookie.trim()) s.add('pan115');
    return s;
  }, [settings.netdisk, settings.quark]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      searchSeqRef.current += 1;
      lastAutoSearchKeyRef.current = '';
      stopPolling();
      if (activeTaskIdRef.current && isTauriRuntime()) {
        void api.pancheckCancel(activeTaskIdRef.current).catch(() => {});
        activeTaskIdRef.current = null;
      }
    };
  }, [stopPolling]);

  const sortCloudKeys = useCallback(
    (merged: Record<string, PansouLink[]>) => {
      const prioritize = settings.pansou.prioritizeConfigured !== false;
      return Object.keys(merged)
        .filter((k) => {
          const prov = normalizeCloudToProvider(k);
          return prov !== null && enabledProviderSet.has(prov);
        })
        .sort((a, b) => {
          if (prioritize) {
            const pa = normalizeCloudToProvider(a);
            const pb = normalizeCloudToProvider(b);
            const ca = pa ? configuredProviderSet.has(pa) : false;
            const cb = pb ? configuredProviderSet.has(pb) : false;
            if (ca !== cb) return ca ? -1 : 1;
          }
          return (merged[b]?.length || 0) - (merged[a]?.length || 0);
        });
    },
    [configuredProviderSet, enabledProviderSet, settings.pansou.prioritizeConfigured]
  );

  const startAutoCheck = useCallback(
    async (
      res: PansouSearchResult,
      orderedCloudKeys: string[],
      seq: number,
      force: boolean
    ) => {
      const inputs = buildPancheckBatchInputs(res.mergedByType || {}, orderedCloudKeys);
      if (inputs.length === 0) {
        setChecking(false);
        setCheckProgress(null);
        return;
      }

      setChecking(true);
      setCheckError('');
      setCheckProgress({ completed: 0, total: inputs.length });

      try {
        const task = await api.pancheckStart(inputs, force);
        if (!mountedRef.current || seq !== searchSeqRef.current) {
          void api.pancheckCancel(task.taskId).catch(() => {});
          return;
        }
        activeTaskIdRef.current = task.taskId;
        let lastCompleted = -1;

        const applyStatus = (st: typeof task) => {
          if (!mountedRef.current || seq !== searchSeqRef.current) return;
          if (st.completed !== lastCompleted || st.state !== 'running') {
            lastCompleted = st.completed;
            setCheckProgress({ completed: st.completed, total: st.total });
            if (st.results.length > 0) {
              setCheckMap((prev) => {
                const next = { ...prev };
                for (const r of st.results) {
                  next[r.url.trim()] = r;
                }
                return next;
              });
            }
          }
          if (st.state !== 'running') {
            stopPolling();
            if (activeTaskIdRef.current === st.taskId) {
              activeTaskIdRef.current = null;
            }
            setChecking(false);
          }
        };

        applyStatus(task);
        if (task.state === 'running') {
          pollTimerRef.current = window.setInterval(() => {
            const tid = activeTaskIdRef.current;
            if (!tid || !mountedRef.current || seq !== searchSeqRef.current) {
              stopPolling();
              return;
            }
            api
              .pancheckStatus(tid)
              .then((st) => {
                if (!mountedRef.current || seq !== searchSeqRef.current) return;
                if (st) {
                  applyStatus(st);
                } else {
                  stopPolling();
                  if (activeTaskIdRef.current === tid) {
                    activeTaskIdRef.current = null;
                  }
                  setChecking(false);
                }
              })
              .catch(() => {});
          }, 550);
        }
      } catch (e) {
        if (!mountedRef.current || seq !== searchSeqRef.current) return;
        setChecking(false);
        setCheckProgress(null);
        setCheckError(getErrorMessage(e, '自动测活失败'));
      }
    },
    [stopPolling]
  );

  const runSearch = useCallback(
    async (kw: string, refresh = false) => {
      const clean = kw.trim();
      if (!clean) return;
      if (!isTauriRuntime() || !hasConfig || enabledCloudTypes.length === 0) return;

      const seq = ++searchSeqRef.current;
      stopPolling();
      if (activeTaskIdRef.current) {
        void api.pancheckCancel(activeTaskIdRef.current).catch(() => {});
        activeTaskIdRef.current = null;
      }
      setChecking(false);
      setCheckError('');
      setCheckProgress(null);
      setLoading(true);
      setError('');
      setResult(null);
      setCheckMap({});
      setFilteredIrrelevantCount(0);
      setActiveCloud('');

      try {
        const rawRes = await api.pansouSearch(clean, enabledCloudTypes, refresh);
        if (!mountedRef.current || seq !== searchSeqRef.current) return;
        const { result: res, filteredCount: irrelevantCount } = await filterPansouResultByKeyword(
          rawRes,
          clean
        );
        if (!mountedRef.current || seq !== searchSeqRef.current) return;
        setFilteredIrrelevantCount(irrelevantCount);
        setResult(res);
        const keys = sortCloudKeys(res.mergedByType || {});
        setActiveCloud(keys[0] || '');
        setLoading(false);
        void startAutoCheck(res, keys, seq, refresh);
      } catch (e) {
        if (!mountedRef.current || seq !== searchSeqRef.current) return;
        setError(getErrorMessage(e, '盘搜请求失败'));
        setLoading(false);
      }
    },
    [enabledCloudTypes, hasConfig, sortCloudKeys, startAutoCheck, stopPolling]
  );

  useEffect(() => {
    setQualityFilter('全部');
  }, [keyword]);

  useEffect(() => {
    const clean = keyword.trim();
    if (!autoSearch || !clean || !hasConfig || enabledCloudTypes.length === 0) return;
    const autoKey = `${clean}|${enabledCloudSig}`;
    if (lastAutoSearchKeyRef.current === autoKey) return;
    lastAutoSearchKeyRef.current = autoKey;
    void runSearch(clean, false);
  }, [autoSearch, keyword, hasConfig, enabledCloudTypes.length, enabledCloudSig, runSearch]);

  const allEnabledRawLinks = useMemo(() => {
    const merged = result?.mergedByType || {};
    const keys = sortCloudKeys(merged);
    const seen = new Set<string>();
    const all: PansouLink[] = [];
    for (const k of keys) {
      for (const item of merged[k] || []) {
        const cleanUrl = (item.url || '').trim();
        if (!cleanUrl || seen.has(cleanUrl)) continue;
        seen.add(cleanUrl);
        all.push(item);
      }
    }
    return all;
  }, [result, sortCloudKeys]);

  const cloudTabs = useMemo(() => {
    const merged = result?.mergedByType || {};
    const keys = sortCloudKeys(merged);
    const tabs: Array<{ value: string; label: string; badge: number }> = [];
    for (const k of keys) {
      const remaining = filterHealthyPansouLinks(merged[k] || [], checkMap).length;
      if (remaining <= 0) continue;
      const prov = normalizeCloudToProvider(k);
      const isConfigured = prov ? configuredProviderSet.has(prov) : false;
      tabs.push({
        value: k,
        label: `${isConfigured ? '★ ' : ''}${CLOUD_TYPE_LABELS[k] || k.toUpperCase()}`,
        badge: remaining,
      });
    }
    return tabs;
  }, [result, sortCloudKeys, configuredProviderSet, checkMap]);

  const effectiveActiveCloud = useMemo(() => {
    if (cloudTabs.some((t) => t.value === activeCloud)) return activeCloud;
    return cloudTabs[0]?.value || '';
  }, [cloudTabs, activeCloud]);

  useEffect(() => {
    if (effectiveActiveCloud && effectiveActiveCloud !== activeCloud) {
      setActiveCloud(effectiveActiveCloud);
    }
  }, [effectiveActiveCloud, activeCloud]);

  const totalRemainingLinks = useMemo(
    () => cloudTabs.reduce((acc, t) => acc + (t.badge || 0), 0),
    [cloudTabs]
  );

  const filteredOutCount = useMemo(() => {
    let count = 0;
    for (const item of allEnabledRawLinks) {
      const st = checkMap[item.url.trim()];
      if (st && !isPancheckResultHealthy(st)) {
        count += 1;
      }
    }
    return count;
  }, [allEnabledRawLinks, checkMap]);

  const totalFilteredOutCount = filteredIrrelevantCount + filteredOutCount;

  const activeRawLinks = useMemo(
    () => (effectiveActiveCloud ? result?.mergedByType?.[effectiveActiveCloud] || [] : []),
    [result, effectiveActiveCloud]
  );

  const activeHealthyLinks = useMemo(
    () => filterHealthyPansouLinks(activeRawLinks, checkMap),
    [activeRawLinks, checkMap]
  );

  const visibleLinks = useMemo(() => {
    return activeHealthyLinks.filter((item) => {
      if (qualityFilter !== '全部') {
        const tags = extractNoteTags(`${item.note} ${item.source}`);
        if (!tags.includes(qualityFilter)) return false;
      }
      return true;
    });
  }, [activeHealthyLinks, qualityFilter]);

  const handlePlay = async (link: PansouLink, providerHint: string) => {
    setPlayingUrl(link.url);
    try {
      await openNetdiskAndPlay(
        link.url,
        link.password || '',
        {
          ...mediaMeta,
          title: mediaMeta?.title || keyword || link.note,
          autoStart: true,
        },
        providerHint
      );
    } catch {
      // toast handled in store
    } finally {
      setPlayingUrl(null);
    }
  };

  const handleTransfer = async (link: PansouLink) => {
    setTransferringUrl(link.url);
    try {
      const res = await api.quarkTransferShare(link.url, link.password || '');
      if (res.skipped) {
        showToast(`文件已存在于 ${res.targetPath}`, 'info');
      } else {
        showToast(`已转存 ${res.fileCount} 项到 ${res.targetPath}`, 'success');
      }
    } catch (e) {
      showToast(getErrorMessage(e, '转存失败'), 'error');
    } finally {
      setTransferringUrl(null);
    }
  };

  const handleCopy = async (link: PansouLink) => {
    const text = link.password ? `${link.url} 提取码: ${link.password}` : link.url;
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制分享链接', 'success');
    } catch {
      showToast('复制失败', 'error');
    }
  };

  if (!hasConfig) {
    return (
      <div className="rounded-2xl border border-dashed border-gray-300 dark:border-gray-700 bg-gray-50/60 dark:bg-gray-900/50 p-6 text-center">
        <HardDrive className="w-8 h-8 mx-auto mb-2 text-purple-500/80" />
        <p className="text-sm font-medium text-gray-800 dark:text-gray-200 mb-3">
          尚未配置网盘搜索服务
        </p>
        <button
          type="button"
          onClick={() => navigate({ name: 'settings', tab: 'pansou' })}
          className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white transition-colors"
        >
          前往设置
        </button>
      </div>
    );
  }

  if (enabledProviders.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-gray-300 dark:border-gray-700 bg-gray-50/60 dark:bg-gray-900/50 p-6 text-center">
        <HardDrive className="w-8 h-8 mx-auto mb-2 text-brand-500/80" />
        <p className="text-sm font-medium text-gray-800 dark:text-gray-200 mb-3">
          尚未启用任何网盘，请先在网盘配置中启用需要搜索的网盘
        </p>
        <button
          type="button"
          onClick={() => navigate({ name: 'settings', tab: 'quark' })}
          className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white transition-colors"
        >
          前往网盘配置
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">
            网盘资源
          </span>
          {result && (!checking || totalRemainingLinks > 0) && (
            <span className="px-2 py-0.5 rounded-full text-[11px] bg-brand-500/15 text-brand-600 dark:text-brand-400 font-medium">
              共 {totalRemainingLinks} 条
            </span>
          )}
          {checking && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] bg-sky-500/15 text-sky-600 dark:text-sky-300 font-medium">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>
                自动测活中 {checkProgress?.completed || 0}/{checkProgress?.total || 0}
              </span>
            </span>
          )}
          {totalFilteredOutCount > 0 && (
            <span
              className="px-2 py-0.5 rounded-full text-[10px] bg-gray-100 dark:bg-gray-800 text-gray-500 dark:text-gray-400"
              title={[
                filteredIrrelevantCount > 0 ? `不相关结果 ${filteredIrrelevantCount} 条` : '',
                filteredOutCount > 0 ? `失效或异常链接 ${filteredOutCount} 条` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              {filteredIrrelevantCount > 0 && filteredOutCount > 0
                ? `已过滤 ${totalFilteredOutCount} 条`
                : filteredIrrelevantCount > 0
                  ? `已过滤 ${filteredIrrelevantCount} 条无关`
                  : `已过滤 ${filteredOutCount} 条异常`}
            </span>
          )}
          {settings.pansou.keywordBlacklist?.length > 0 && (
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-gray-100 dark:bg-gray-800 text-gray-500">
              黑名单 {settings.pansou.keywordBlacklist.length} 词
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => void runSearch(keyword, true)}
            disabled={loading || !keyword.trim()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 disabled:opacity-50 transition-colors"
            title="强制刷新盘搜并重新测活"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{result || checking ? '刷新' : '开始搜盘'}</span>
          </button>
        </div>
      </div>

      {/* Cloud Type Tabs */}
      {cloudTabs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CapsuleSwitch
            options={cloudTabs}
            active={effectiveActiveCloud}
            onChange={setActiveCloud}
            size="sm"
          />

          <div className="flex items-center gap-1 overflow-x-auto scrollbar-hide">
            {QUALITY_FILTERS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => setQualityFilter(tag)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors ${
                  qualityFilter === tag
                    ? 'bg-brand-500 text-white'
                    : 'bg-gray-100 dark:bg-gray-800/80 text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                }`}
              >
                {tag}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* States */}
      {loading && (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-gray-500 dark:text-gray-400">
          <Loader2 className="w-5 h-5 animate-spin text-brand-500" />
          <span>正在搜索「{keyword}」的网盘资源...</span>
        </div>
      )}

      {!loading && error && (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-red-300">
          {error}
        </div>
      )}

      {!loading && !error && checkError && (
        <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300">
          {checkError}
        </div>
      )}

      {!loading && !error && result && checking && totalRemainingLinks === 0 && (
        <div className="flex items-center justify-center gap-2 py-10 text-xs sm:text-sm text-gray-500 dark:text-gray-400">
          <Loader2 className="w-4 h-4 animate-spin text-sky-500" />
          <span>
            正在自动测活网盘资源 ({checkProgress?.completed || 0}/{checkProgress?.total || 0}
            )，仅展示可用选项...
          </span>
        </div>
      )}

      {!loading && !error && !checking && !checkError && result && totalRemainingLinks === 0 && (
        <div className="py-8 text-center text-xs text-gray-500 dark:text-gray-400">
          {allEnabledRawLinks.length === 0
            ? filteredIrrelevantCount > 0
              ? `未搜索到与「${keyword}」相关的可用网盘资源（已过滤 ${filteredIrrelevantCount} 条不相关结果）`
              : `未搜索到「${keyword}」的可用网盘资源`
            : `自动测活完成，暂无正常可用网盘资源（已过滤 ${filteredOutCount || allEnabledRawLinks.length} 条失效或异常记录）`}
        </div>
      )}

      {!loading && !error && result && totalRemainingLinks > 0 && visibleLinks.length === 0 && (
        <div className="py-8 text-center text-xs text-gray-500 dark:text-gray-400">
          {checking ? '自动测活中，当前筛选条件下暂无可用记录...' : '没有符合当前筛选条件的资源'}
        </div>
      )}

      {/* Results List */}
      {!loading && visibleLinks.length > 0 && (
        <div className="space-y-2">
          {visibleLinks.map((link, idx) => {
            const tags = extractNoteTags(`${link.note} ${link.source}`);
            const check = checkMap[link.url.trim()];
            const playableProvider =
              normalizeCloudToProvider(effectiveActiveCloud) ||
              detectNetdiskLinkLocal(link.url)?.provider ||
              null;
            const isQuark = playableProvider === 'quark';
            const isConfigured = playableProvider
              ? configuredProviderSet.has(playableProvider)
              : false;
            const badgeCls =
              CLOUD_TYPE_COLORS[effectiveActiveCloud] ||
              'bg-gray-500/15 text-gray-600 dark:text-gray-300 border-gray-500/30';
            const imgs = Array.isArray(link.images) ? link.images.filter(Boolean) : [];

            return (
              <div
                key={`${link.url}-${idx}`}
                className="rounded-xl border p-3 transition-all border-gray-200/70 dark:border-gray-800 bg-white/75 dark:bg-gray-900/65 hover:border-brand-500/45"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${badgeCls}`}
                      >
                        {CLOUD_TYPE_LABELS[effectiveActiveCloud] || effectiveActiveCloud}
                      </span>
                      {tags.map((t) => (
                        <span
                          key={t}
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            t === '4K' || t === 'Remux'
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                              : t === '杜比视界' || t === 'HDR' || t === 'HDR10+'
                                ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                                : 'bg-gray-200/70 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                          }`}
                        >
                          {t}
                        </span>
                      ))}
                      {check &&
                        (() => {
                          const epCnt = check.episodeCount;
                          const verCnt = check.versionCount ?? 1;
                          const rawCnt = check.videoFileCount;
                          const isSingleMovieShare = epCnt === 1 && !check.episodeRange;
                          const epSummary =
                            epCnt != null && epCnt > 0
                              ? isSingleMovieShare
                                ? verCnt > 1
                                  ? `1部 · ${verCnt}画质`
                                  : ''
                                : `${epCnt}${check.truncated ? '+' : ''}集${verCnt > 1 ? ` · ${verCnt}画质` : ''}`
                              : '';
                          const detailTip = [
                            check.episodeRange ? `范围: ${check.episodeRange}` : '',
                            rawCnt != null && verCnt > 1
                              ? `共 ${rawCnt} 个视频，去重后 ${epCnt ?? 0} 集（${verCnt} 个版本）`
                              : rawCnt != null
                                ? `共 ${rawCnt} 个视频`
                                : '',
                            check.truncated ? '目录较大，仅扫描部分内容' : '',
                          ]
                            .filter(Boolean)
                            .join(' | ');

                          return (
                            <span
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                              title={detailTip || check.reason || '有效'}
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              {epSummary
                                ? `有效 · ${epSummary}`
                                : check.reason
                                  ? `有效 (${check.reason})`
                                  : '有效'}
                            </span>
                          );
                        })()}
                    </div>

                    <p className="text-xs sm:text-sm font-medium text-gray-800 dark:text-gray-100 leading-snug break-words line-clamp-2">
                      {link.note || link.url}
                    </p>

                    {imgs.length > 0 && (
                      <div className="flex items-center gap-1.5 pt-0.5 overflow-x-auto scrollbar-hide">
                        {imgs.slice(0, 4).map((src, imgIdx) => (
                          <button
                            key={`${src}-${imgIdx}`}
                            type="button"
                            onClick={() => {
                              setViewerImages(
                                imgs.map((u, i) => ({
                                  src: u,
                                  thumb: u,
                                  caption: `${link.note || '资源附图'} (${i + 1}/${imgs.length})`,
                                }))
                              );
                              setViewerIndex(imgIdx);
                            }}
                            className="w-12 h-12 rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700 bg-gray-100 dark:bg-gray-800 flex-shrink-0 hover:ring-2 hover:ring-brand-500 transition-all"
                            title="点击放大查看附图"
                          >
                            <img
                              src={src}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          </button>
                        ))}
                        {imgs.length > 4 && (
                          <button
                            type="button"
                            onClick={() => {
                              setViewerImages(
                                imgs.map((u, i) => ({
                                  src: u,
                                  thumb: u,
                                  caption: `${link.note || '资源附图'} (${i + 1}/${imgs.length})`,
                                }))
                              );
                              setViewerIndex(4);
                            }}
                            className="inline-flex items-center gap-0.5 px-2 py-1 rounded-lg text-[10px] bg-gray-100 dark:bg-gray-800 text-gray-500"
                          >
                            <ImageIcon className="w-3 h-3" />+{imgs.length - 4}
                          </button>
                        )}
                      </div>
                    )}

                    <div className="flex items-center gap-2.5 text-[11px] text-gray-500 dark:text-gray-400 flex-wrap">
                      {link.password && (
                        <span className="font-mono bg-gray-100 dark:bg-gray-800 px-1.5 py-0.5 rounded">
                          码: {link.password}
                        </span>
                      )}
                      {link.source && <span className="truncate max-w-[160px]">{link.source}</span>}
                      {link.datetime && <span>{link.datetime.slice(0, 10)}</span>}
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex items-center gap-1.5 flex-shrink-0 flex-wrap justify-end">
                    {playableProvider && (
                      <button
                        type="button"
                        onClick={() => void handlePlay(link, playableProvider)}
                        disabled={playingUrl === link.url}
                        title={
                          isConfigured
                            ? `使用 ${CLOUD_TYPE_LABELS[playableProvider]} 直连播放`
                            : `尚未配置 ${CLOUD_TYPE_LABELS[playableProvider]} 凭证，点击可尝试或前往设置`
                        }
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold shadow-sm disabled:opacity-60 transition-colors ${
                          isConfigured
                            ? 'bg-brand-600 hover:bg-brand-500 text-white'
                            : 'bg-brand-600/15 hover:bg-brand-600/25 text-brand-700 dark:text-brand-300 border border-brand-500/30'
                        }`}
                      >
                        {playingUrl === link.url ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Play className={`w-3.5 h-3.5 ${isConfigured ? 'fill-white' : ''}`} />
                        )}
                        <span>播放</span>
                      </button>
                    )}
                    {isQuark && (
                      <button
                        type="button"
                        onClick={() => void handleTransfer(link)}
                        disabled={transferringUrl === link.url}
                        title="转存到配置的夸克目录"
                        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium bg-purple-600/15 hover:bg-purple-600/25 text-purple-600 dark:text-purple-300 border border-purple-500/25 disabled:opacity-60 transition-colors"
                      >
                        {transferringUrl === link.url ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FolderDown className="w-3.5 h-3.5" />
                        )}
                        {!compact && <span>转存</span>}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopy(link)}
                      title="复制链接"
                      className="p-1.5 rounded-lg text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-white bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 transition-colors"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void openExternalUrl(link.url)}
                      title="浏览器打开"
                      className="p-1.5 rounded-lg text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-white bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ImageViewer
        images={viewerImages}
        index={viewerIndex}
        onClose={() => setViewerIndex(null)}
        onIndexChange={setViewerIndex}
      />
    </div>
  );
};
