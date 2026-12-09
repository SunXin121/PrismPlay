import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckSquare,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Settings,
  Square,
  Trash2,
  Video,
} from 'lucide-react';
import { BatchActionBar } from '@/components/BatchActionBar';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmbeddedPlayerOverlay } from '@/components/EmbeddedPlayerOverlay';
import { Select } from '@/components/Select';
import { useImmersivePlayer } from '@/hooks/useImmersivePlayer';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { buildLivePlayRecord } from '@/lib/playRecordService';
import { useApp, useMpvState, useProxyStats } from '@/store/appStore';
import type { WebLiveSourceRecord, WebLiveStreamInfo } from '@/types';

interface WebLivePageProps {
  initialPlatform?: string;
  initialRoomId?: string;
}

const PLATFORMS = [
  { id: 'all', label: '全部平台' },
  { id: 'bilibili', label: 'Bilibili' },
  { id: 'huya', label: '虎牙' },
  { id: 'douyin', label: '抖音' },
];

const PLATFORM_STYLE: Record<string, string> = {
  bilibili: 'bg-pink-500/15 text-pink-600 dark:text-pink-300 border-pink-500/30',
  huya: 'bg-amber-500/15 text-amber-600 dark:text-amber-300 border-amber-500/30',
  douyin: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-300 border-cyan-500/30',
};

/** Phase 5 (T5.5): Huya / Bilibili / Douyin WebLive aggregator & inline mpv player. */
export const WebLivePage: React.FC<WebLivePageProps> = ({ initialPlatform, initialRoomId }) => {
  const {
    settings,
    refreshPlayRecords,
    navigate,
    sidebarCollapsed,
    setHideNavigation,
    showToast,
  } = useApp();
  const mpvState = useMpvState();
  const proxyStats = useProxyStats();
  const [rooms, setRooms] = useState<WebLiveSourceRecord[]>([]);
  const [statusMap, setStatusMap] = useState<Record<string, WebLiveStreamInfo>>({});
  const [platformFilter, setPlatformFilter] = useState('all');
  const [quickPlatform, setQuickPlatform] = useState(initialPlatform || 'bilibili');
  const [quickRoomId, setQuickRoomId] = useState(initialRoomId || '');
  const [quickName, setQuickName] = useState('');
  const [activeInfo, setActiveInfo] = useState<WebLiveStreamInfo | null>(null);
  const [activeQualityIdx, setActiveQualityIdx] = useState(0);
  const [streamUrl, setStreamUrl] = useState('');
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);
  const [confirmBatchDeleteOpen, setConfirmBatchDeleteOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isWebFullscreen, setIsWebFullscreen] = useState(false);

  const sessionId = activeInfo ? `weblive:${activeInfo.platform}:${activeInfo.roomId}` : '';

  useImmersivePlayer({
    immersive: isFullscreen || isWebFullscreen,
    ownedSessionId: sessionId,
    activeMpvSessionId: mpvState.sessionId,
    setHideNavigation,
  });

  const loadRooms = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const enabled = (await api.webLiveListSources()).filter((r) => r.enabled);
      setRooms(enabled);
      const existing = new Set(enabled.map((r) => r.id));
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Set<string>();
        for (const id of prev) {
          if (existing.has(id)) next.add(id);
          else changed = true;
        }
        return changed ? next : prev;
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  const refreshStatuses = useCallback(async (list: WebLiveSourceRecord[]) => {
    if (!isTauriRuntime() || list.length === 0) return;
    setRefreshingAll(true);
    try {
      await Promise.all(
        list.map(async (r) => {
          try {
            const info = await api.webLiveResolve(r.platform, r.roomId);
            setStatusMap((prev) => ({ ...prev, [r.id]: info }));
          } catch {
            // ignore individual room failures
          }
        })
      );
    } finally {
      setRefreshingAll(false);
    }
  }, []);

  const openRoom = useCallback(
    async (platform: string, roomId: string, opts?: { qualityIdx?: number }) => {
      const rid = roomId.trim();
      if (!rid || !isTauriRuntime()) return;
      setLaunching(true);
      setLaunchError(null);
      try {
        const info = await api.webLiveResolve(platform, rid);
        setActiveInfo(info);
        setStatusMap((prev) => ({ ...prev, [`wl_${platform}_${rid}`]: info }));
        if (!info.isLive || info.qualities.length === 0) {
          const msg = info.message || '主播当前未开播';
          setLaunchError(msg);
          showToast(msg, 'info');
          return;
        }
        const qIdx = Math.min(opts?.qualityIdx ?? 0, info.qualities.length - 1);
        setActiveQualityIdx(qIdx);
        const picked = info.qualities[qIdx];
        const title = info.anchorName
          ? `${info.anchorName} · ${info.title || rid}`
          : info.title || `${platform.toUpperCase()} #${rid}`;
        const res = await api.webLivePlay({
          platform,
          roomId: rid,
          overrideUrl: picked.url,
          overrideFormat: picked.format,
          title,
        });
        setStreamUrl(res.streamUrl);
        if (res.fallbackNotice) {
          showToast(res.fallbackNotice, 'info');
        }
        if (settings.site.saveLivePlayRecords) {
          void api
            .savePlayRecord(
              buildLivePlayRecord({
                id: `weblive:${info.platform}:${info.roomId}`,
                title: title || `${info.platform.toUpperCase()} #${info.roomId}`,
                streamUrl: picked.url,
                poster: info.cover || info.avatar || '',
                lineName: picked.label || '原画',
                totalLines: info.qualities.length,
                qualityLabel: picked.label || '原画',
                sourceKind: 'weblive',
                sourceName: info.platform.toUpperCase(),
              })
            )
            .then(() => refreshPlayRecords())
            .catch(() => {});
        }
      } catch (e) {
        const msg = getErrorMessage(e, '解析直播流失败');
        setLaunchError(msg);
        showToast(msg, 'error');
      } finally {
        setLaunching(false);
      }
    },
    [refreshPlayRecords, settings.site.saveLivePlayRecords, showToast]
  );

  useEffect(() => {
    if (initialPlatform && initialRoomId) {
      void openRoom(initialPlatform, initialRoomId);
    }
  }, [initialPlatform, initialRoomId, openRoom]);

  const handleSaveQuickRoom = async () => {
    if (!quickRoomId.trim()) {
      showToast('请输入房间号', 'error');
      return;
    }
    try {
      await api.webLiveSaveSource({
        id: '',
        platform: quickPlatform,
        roomId: quickRoomId.trim(),
        name: quickName.trim() || `${quickPlatform.toUpperCase()} #${quickRoomId.trim()}`,
        category: '默认',
        avatar: '',
        enabled: true,
        sortOrder: 0,
        createdAt: 0,
        updatedAt: 0,
      });
      setQuickName('');
      await loadRooms();
      showToast('已添加到收藏直播间', 'success');
    } catch (e) {
      showToast(getErrorMessage(e, '保存失败'), 'error');
    }
  };

  const visibleRooms = useMemo(() => {
    if (platformFilter === 'all') return rooms;
    return rooms.filter((r) => r.platform === platformFilter);
  }, [rooms, platformFilter]);

  const visibleRoomIds = useMemo(() => visibleRooms.map((r) => r.id), [visibleRooms]);

  const selectedVisibleRooms = useMemo(
    () => visibleRooms.filter((r) => selectedIds.has(r.id)),
    [visibleRooms, selectedIds]
  );

  const allVisibleSelected =
    visibleRooms.length > 0 && selectedVisibleRooms.length === visibleRooms.length;

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const id of visibleRoomIds) next.delete(id);
      } else {
        for (const id of visibleRoomIds) next.add(id);
      }
      return next;
    });
  };

  const handleInvertSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleRoomIds) {
        if (next.has(id)) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of visibleRoomIds) next.delete(id);
      return next;
    });
  };

  const handleExitBatch = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
    setConfirmBatchDeleteOpen(false);
  };

  const handleBatchResolve = async () => {
    if (!isTauriRuntime() || selectedVisibleRooms.length === 0 || batchBusy) return;
    setBatchBusy(true);
    const succeeded: string[] = [];
    let liveCount = 0;
    let failed = 0;
    try {
      for (const r of selectedVisibleRooms) {
        try {
          const info = await api.webLiveResolve(r.platform, r.roomId);
          setStatusMap((prev) => ({ ...prev, [r.id]: info }));
          if (info.isLive) liveCount += 1;
          succeeded.push(r.id);
        } catch {
          failed += 1;
        }
      }
      if (succeeded.length > 0) {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of succeeded) next.delete(id);
          return next;
        });
      }
      if (failed === 0) {
        showToast(
          `已检测 ${succeeded.length} 个直播间（${liveCount} 个直播中）`,
          liveCount > 0 ? 'success' : 'info'
        );
      } else if (succeeded.length === 0) {
        showToast(`检测开播状态失败（${failed} 个）`, 'error');
      } else {
        showToast(
          `已检测 ${succeeded.length} 个直播间（${liveCount} 个直播中），失败 ${failed} 个`,
          'info'
        );
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDelete = async () => {
    if (!isTauriRuntime() || selectedVisibleRooms.length === 0 || batchBusy) return;
    setBatchBusy(true);
    const targets = selectedVisibleRooms;
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const r of targets) {
        try {
          await api.webLiveDeleteSource(r.id);
          succeeded.push(r.id);
        } catch {
          failed += 1;
        }
      }
      if (succeeded.length > 0) {
        setStatusMap((prev) => {
          const next = { ...prev };
          for (const id of succeeded) delete next[id];
          return next;
        });
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of succeeded) next.delete(id);
          return next;
        });
      }
      await loadRooms();
      setConfirmBatchDeleteOpen(false);
      if (failed === 0 && succeeded.length >= visibleRooms.length) {
        setBatchMode(false);
      }
      if (failed === 0) {
        showToast(`已移除 ${succeeded.length} 个直播间`, 'info');
      } else if (succeeded.length === 0) {
        showToast(`批量移除失败（${failed} 个）`, 'error');
      } else {
        showToast(`已移除 ${succeeded.length} 个直播间，失败 ${failed} 个`, 'info');
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const isCurrentMpv = Boolean(sessionId && mpvState.running && mpvState.sessionId === sessionId);
  const visibleMpvError =
    launchError ||
    (mpvState.lastError && sessionId && (!mpvState.sessionId || mpvState.sessionId === sessionId)
      ? mpvState.lastError
      : null);

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header & quick open bar */}
      {!(isFullscreen || isWebFullscreen) && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-xl font-extrabold flex items-center gap-2">
              <Video className="w-5 h-5 text-sky-500" />
              <span>网络直播</span>
            </h1>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={refreshingAll || rooms.length === 0}
                onClick={() => void refreshStatuses(rooms)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingAll ? 'animate-spin' : ''}`} />
                <span>检测开播状态</span>
              </button>
              <button
                type="button"
                onClick={() => navigate({ name: 'settings', tab: 'live' })}
                className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
                title="直播设置"
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void openRoom(quickPlatform, quickRoomId);
            }}
            className="flex flex-wrap items-center gap-2 p-3 rounded-2xl bg-white/80 dark:bg-gray-900/70 border border-gray-200/70 dark:border-gray-800"
          >
            <Select
              size="sm"
              fullWidth={false}
              value={quickPlatform}
              onChange={(v) => setQuickPlatform(v)}
              className="font-semibold py-2 min-w-[104px]"
              options={[
                { value: 'bilibili', label: 'Bilibili' },
                { value: 'huya', label: '虎牙' },
                { value: 'douyin', label: '抖音' },
              ]}
            />
            <input
              type="text"
              value={quickRoomId}
              onChange={(e) => setQuickRoomId(e.target.value)}
              placeholder="输入房间号"
              className="flex-1 min-w-[180px] px-3 py-2 rounded-xl text-xs bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 font-mono"
            />
            <input
              type="text"
              value={quickName}
              onChange={(e) => setQuickName(e.target.value)}
              placeholder="备注名（收藏时可选）"
              className="w-40 px-3 py-2 rounded-xl text-xs bg-gray-50 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
            />
            <button
              type="submit"
              disabled={launching || !quickRoomId.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:opacity-50"
            >
              {launching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-white" />}
              <span>播放</span>
            </button>
            <button
              type="button"
              onClick={() => void handleSaveQuickRoom()}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-medium bg-sky-500/15 hover:bg-sky-500/25 text-sky-600 dark:text-sky-300"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>收藏</span>
            </button>
          </form>
        </div>
      )}

      {/* Active Player */}
      {(activeInfo || launching) && (
        <div className="space-y-2.5">
          {/* Video Player Container (transparent punch-through when libmpv is active) */}
          <div
            className={
              isFullscreen || isWebFullscreen
                ? ''
                : 'relative w-full max-w-5xl mx-auto aspect-video'
            }
          >
            <EmbeddedPlayerOverlay
              title={
                activeInfo
                  ? `${activeInfo.anchorName || activeInfo.platform.toUpperCase()} · ${activeInfo.title || activeInfo.roomId}`
                  : '正在解析直播流...'
              }
              episodeLabel={activeInfo?.qualities[activeQualityIdx]?.label}
              posterUrl={activeInfo?.cover}
              mpvState={mpvState}
              proxyStats={proxyStats}
              isCurrentMpv={isCurrentMpv}
              launching={launching}
              errorMessage={visibleMpvError}
              qualities={
                activeInfo?.qualities.map((q, i) => ({
                  name: q.label,
                  resolution: q.format.toUpperCase(),
                  url: q.url,
                  isDirect: false,
                  priority: 100 - i,
                })) || []
              }
              activeQuality={activeInfo?.qualities[activeQualityIdx]?.label || '原画'}
              audioTracks={
                isCurrentMpv ? mpvState.tracks.filter((t) => t.trackType === 'audio') : []
              }
              subtitleTracks={
                isCurrentMpv ? mpvState.tracks.filter((t) => t.trackType === 'sub') : []
              }
              shareSubtitles={[]}
              loadingSubFid={null}
              danmakuInfo={null}
              danmakuStatus="idle"
              hasPrev={false}
              hasNext={false}
              layoutSignal={`weblive-${sessionId}-${sidebarCollapsed}-${isFullscreen}-${isWebFullscreen}`}
              isFullscreen={isFullscreen}
              onFullscreenChange={setIsFullscreen}
              isWebFullscreen={isWebFullscreen}
              onToggleWebFullscreen={() => setIsWebFullscreen((v) => !v)}
              onStartPlay={() => {
                if (activeInfo) {
                  void openRoom(activeInfo.platform, activeInfo.roomId, {
                    qualityIdx: activeQualityIdx,
                  });
                }
              }}
              onSelectQuality={(label) => {
                if (!activeInfo) return;
                const idx = activeInfo.qualities.findIndex((q) => q.label === label);
                if (idx >= 0) {
                  void openRoom(activeInfo.platform, activeInfo.roomId, { qualityIdx: idx });
                }
              }}
              onPrevEpisode={() => {}}
              onNextEpisode={() => {}}
              onToggleDanmaku={() => {}}
              onLoadShareSubtitle={() => {}}
              streamUrl={streamUrl}
              isLive
            />
          </div>
          {activeInfo && activeInfo.qualities.length > 1 && !(isFullscreen || isWebFullscreen) && (
            <div className="max-w-5xl mx-auto flex flex-wrap gap-1.5">
              {activeInfo.qualities.map((q, i) => (
                <button
                  key={`${q.label}-${i}`}
                  type="button"
                  onClick={() =>
                    void openRoom(activeInfo.platform, activeInfo.roomId, { qualityIdx: i })
                  }
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border ${
                    i === activeQualityIdx
                      ? 'bg-brand-600 text-white border-brand-600'
                      : 'bg-white/75 dark:bg-gray-900/65 border-gray-200 dark:border-gray-700'
                  }`}
                >
                  {q.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Platform Filter + Saved Rooms Grid */}
      {!(isFullscreen || isWebFullscreen) && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 flex-wrap">
              {PLATFORMS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPlatformFilter(p.id)}
                  className={`px-3 py-1 rounded-full text-xs font-medium transition-colors ${
                    platformFilter === p.id
                      ? 'bg-brand-500 text-white'
                      : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
            {rooms.length > 0 && (
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => {
                  if (batchMode) {
                    handleExitBatch();
                  } else {
                    setBatchMode(true);
                    setSelectedIds(new Set());
                  }
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-medium border transition-colors disabled:opacity-45 ${
                  batchMode
                    ? 'bg-brand-500/15 text-brand-600 dark:text-brand-400 border-brand-500/40'
                    : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 border-transparent text-gray-700 dark:text-gray-200'
                }`}
              >
                <CheckSquare className="w-3.5 h-3.5" />
                <span>{batchMode ? '退出批量' : '批量操作'}</span>
              </button>
            )}
          </div>

          {batchMode && (
            <BatchActionBar
              selectedCount={selectedVisibleRooms.length}
              totalCount={visibleRooms.length}
              allSelected={allVisibleSelected}
              onToggleSelectAll={handleToggleSelectAll}
              onInvertSelection={handleInvertSelection}
              onClearSelection={handleClearSelection}
              onExit={handleExitBatch}
              busy={batchBusy}
            >
              <button
                type="button"
                disabled={batchBusy || selectedVisibleRooms.length === 0}
                onClick={() => void handleBatchResolve()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-brand-600 hover:bg-brand-500 text-white transition-colors disabled:opacity-45"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${batchBusy ? 'animate-spin' : ''}`} />
                <span>检测开播</span>
              </button>
              <button
                type="button"
                disabled={batchBusy || selectedVisibleRooms.length === 0}
                onClick={() => setConfirmBatchDeleteOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-45"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>移除所选 ({selectedVisibleRooms.length})</span>
              </button>
            </BatchActionBar>
          )}

          {visibleRooms.length === 0 ? (
            <div className="py-12 text-center text-xs text-gray-400 rounded-2xl border border-dashed border-gray-300 dark:border-gray-800">
              暂无收藏直播间。在上方输入房间号即可直接播放或点击「收藏」。
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
              {visibleRooms.map((r) => {
                const st = statusMap[r.id];
                const isSelected = selectedIds.has(r.id);
                const badge =
                  PLATFORM_STYLE[r.platform] || 'bg-gray-500/15 text-gray-500 border-gray-500/30';
                return (
                  <div
                    key={r.id}
                    onClick={() => {
                      if (batchMode) {
                        toggleSelectId(r.id);
                        return;
                      }
                      void openRoom(r.platform, r.roomId);
                    }}
                    className={`cursor-pointer rounded-2xl overflow-hidden bg-white/80 dark:bg-gray-900/70 border shadow-sm transition-all group ${
                      batchMode && isSelected
                        ? 'border-brand-500 ring-2 ring-brand-500/40'
                        : 'border-gray-200/70 dark:border-gray-800 hover:border-brand-500/50'
                    }`}
                  >
                    <div className="aspect-video bg-gray-900 relative overflow-hidden">
                      {st?.cover ? (
                        <img
                          src={st.cover}
                          alt={r.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-gray-600">
                          <Video className="w-8 h-8" />
                        </div>
                      )}
                      {batchMode && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelectId(r.id);
                          }}
                          aria-label={isSelected ? '取消选择直播间' : '选择直播间'}
                          className={`absolute top-2 left-2 z-20 w-6 h-6 rounded-lg flex items-center justify-center border transition-colors ${
                            isSelected
                              ? 'bg-brand-600 text-white border-brand-400 shadow-sm'
                              : 'bg-black/70 text-white border-white/25 hover:border-brand-400'
                          }`}
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      )}
                      <span
                        className={`absolute top-2 ${
                          batchMode ? 'left-10' : 'left-2'
                        } px-1.5 py-0.5 rounded text-[10px] font-bold uppercase border backdrop-blur-sm ${badge}`}
                      >
                        {r.platform}
                      </span>
                      {st && (
                        <span
                          className={`absolute top-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            st.isLive ? 'bg-emerald-500 text-white' : 'bg-black/60 text-gray-300'
                          }`}
                        >
                          {st.isLive ? '直播中' : '未开播'}
                        </span>
                      )}
                    </div>
                    <div className="p-3 flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-bold truncate">
                          {st?.title || r.name}
                        </div>
                        <div className="text-[11px] text-gray-500 truncate mt-0.5">
                          {st?.anchorName || r.name} · #{r.roomId}
                        </div>
                      </div>
                      {!batchMode && (
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            try {
                              await api.webLiveDeleteSource(r.id);
                              await loadRooms();
                              showToast(`已移除 ${r.name}`, 'info');
                            } catch (err) {
                              showToast(getErrorMessage(err, '移除直播间失败'), 'error');
                            }
                          }}
                          className="p-1 text-gray-400 hover:text-red-500"
                          title="移除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirmBatchDeleteOpen}
        variant="danger"
        loading={batchBusy}
        title="批量移除收藏直播间"
        description={`确定移除已选中的 ${selectedVisibleRooms.length} 个收藏直播间吗？此操作无法撤销。`}
        confirmLabel={`移除 (${selectedVisibleRooms.length})`}
        onCancel={() => setConfirmBatchDeleteOpen(false)}
        onConfirm={handleBatchDelete}
      />
    </div>
  );
};
