import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  AudioLines,
  Check,
  Cpu,
  Eye,
  EyeOff,
  FastForward,
  FileText,
  FolderOpen,
  Layers,
  Loader2,
  Maximize,
  Maximize2,
  Minimize,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Subtitles,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { CustomHeatmap } from '@/components/CustomHeatmap';
import { DanmakuCanvas } from '@/components/DanmakuCanvas';
import { LoadingStyle } from '@/components/LoadingStyle';
import { hasActiveEscapeOverlay } from '@/components/Modal';
import { api, getErrorMessage, isTauriRuntime } from '@/lib/api';
import { getSubtitlePriority } from '@/lib/episodeUtils';
import {
  exitWindowFullscreen,
  pickOpenFile,
  subscribeWindowFullscreen,
  toggleWindowFullscreen,
} from '@/lib/tauri';
import { formatDuration, formatSpeed } from '@/lib/format';
import { useApp, useMpvState, useProxyStats } from '@/store/appStore';
import type {
  DanmakuHeatmapData,
  DanmakuLoadedInfo,
  DanmakuRenderItem,
  DanmakuSettings,
  MpvState,
  MpvTrack,
  ProxyStats,
  QuarkPlayUrlItem,
  QuarkSubtitleFile,
  ShaderPresetInfo,
  SkipConfig,
} from '@/types';

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const SHADER_SCALE_OPTIONS = [1.5, 2, 3, 4] as const;
const FALLBACK_SHADER_PRESETS: ShaderPresetInfo[] = [
  {
    id: 'off',
    name: '关闭超分',
    shortName: '关闭',
    description: '使用 mpv 默认缩放器，零额外 GPU 开销',
    category: 'none',
    recommendedFor: '原生 4K / 低功耗设备',
  },
  {
    id: 'mode_a',
    name: 'Anime4K Mode A',
    shortName: 'Mode A',
    description: '重建+去模糊+超分，强力修复低清/糊片与压缩伪影',
    category: 'fast',
    recommendedFor: '480p/720p 动漫、老番',
  },
  {
    id: 'mode_b',
    name: 'Anime4K Mode B',
    shortName: 'Mode B',
    description: '柔和降噪+轻微锐化+超分，保留更多原生线条与质感',
    category: 'fast',
    recommendedFor: '720p/1080p 现代新番',
  },
  {
    id: 'mode_c',
    name: 'Anime4K Mode C',
    shortName: 'Mode C',
    description: '高光钳制+纯边缘自适应超分，最小化画面改动',
    category: 'fast',
    recommendedFor: '高质量 1080p 蓝光 / 实拍',
  },
  {
    id: 'mode_aa',
    name: 'Anime4K Mode A+A',
    shortName: 'Mode A+A',
    description: '双重重建+线条加深+去光晕+超分，极致线条锐利度',
    category: 'hq',
    recommendedFor: '独显 · 糊片/老番极致修复',
  },
  {
    id: 'mode_bb',
    name: 'Anime4K Mode B+B',
    shortName: 'Mode B+B',
    description: '双重柔和降噪+线条优化+去光晕+超分，兼顾锐度与观感',
    category: 'hq',
    recommendedFor: '独显 · 高码率新番推荐',
  },
  {
    id: 'mode_ca',
    name: 'Anime4K Mode C+A',
    shortName: 'Mode C+A',
    description: '先边缘超分再轻量重建与去光晕，细节通透自然',
    category: 'hq',
    recommendedFor: '独显 · 1080p→4K 综合优选',
  },
];
const RECOMMENDED_SEEK_STEP = 5;
const RECOMMENDED_QUICK_FORWARD = 30;
const RECOMMENDED_LONG_PRESS_SPEED = 3;
const MAX_THUMB_CACHE = 40;

type ActivePopover =
  | null
  | 'danmaku'
  | 'quality'
  | 'shader'
  | 'audio'
  | 'subtitle'
  | 'speed'
  | 'skip';

const DM_FONT_PRESETS = [
  { label: '小', value: 28 },
  { label: '中', value: 38 },
  { label: '大', value: 48 },
  { label: '特大', value: 58 },
];

const DM_SPEED_PRESETS = [
  { label: '慢', value: 16 },
  { label: '适中', value: 12 },
  { label: '较快', value: 9 },
  { label: '快', value: 6.5 },
];

const DM_AREA_PRESETS = [
  { label: '1/4屏', value: 0.25 },
  { label: '半屏', value: 0.5 },
  { label: '3/4屏', value: 0.75 },
  { label: '全屏', value: 1.0 },
];

const DM_POSITION_OPTIONS: Array<{ label: string; value: 'top' | 'middle' | 'bottom' }> = [
  { label: '上方', value: 'top' },
  { label: '居中', value: 'middle' },
  { label: '下方', value: 'bottom' },
];

function formatDanmakuSpeedLabel(durationSec: number): string {
  if (durationSec <= 7.5) return `快 (${durationSec.toFixed(1)}s)`;
  if (durationSec <= 10.5) return `较快 (${durationSec.toFixed(1)}s)`;
  if (durationSec <= 13.5) return `适中 (${durationSec.toFixed(1)}s)`;
  if (durationSec <= 16.5) return `较慢 (${durationSec.toFixed(1)}s)`;
  return `慢 (${durationSec.toFixed(1)}s)`;
}

const MAX_VOLUME = 100;

interface EmbeddedPlayerOverlayProps {
  title: string;
  episodeLabel?: string;
  posterUrl?: string;
  backdropUrl?: string;
  mpvState?: MpvState;
  proxyStats?: ProxyStats;
  isCurrentMpv: boolean;
  launching: boolean;
  errorMessage: string | null;
  qualities: QuarkPlayUrlItem[];
  activeQuality: string;
  audioTracks: MpvTrack[];
  subtitleTracks: MpvTrack[];
  shareSubtitles: QuarkSubtitleFile[];
  currentFileFid?: string;
  loadingSubFid: string | null;
  danmakuInfo: DanmakuLoadedInfo | null;
  danmakuStatus: 'idle' | 'matching' | 'loaded' | 'empty' | 'error';
  hasPrev: boolean;
  hasNext: boolean;
  shortcutsDisabled?: boolean;
  layoutSignal: string;
  isFullscreen: boolean;
  onFullscreenChange: (fullscreen: boolean) => void;
  isWebFullscreen: boolean;
  onToggleWebFullscreen: () => void;
  onStartPlay: () => void;
  onSelectQuality: (qualityName: string) => void;
  onPrevEpisode: () => void;
  onNextEpisode: () => void;
  onToggleDanmaku: () => void;
  onDanmakuLoaded?: (info: DanmakuLoadedInfo) => void;
  onLoadShareSubtitle: (sub: QuarkSubtitleFile) => void;
  // ── Phase 3 optional props ──
  streamUrl?: string;
  isLive?: boolean;
  skipConfig?: SkipConfig | null;
  onUpdateSkipConfig?: (next: Partial<SkipConfig>) => void;
  heatmap?: DanmakuHeatmapData | null;
  verticalArrowMode?: 'volume' | 'episode';
}

export const EmbeddedPlayerOverlay: React.FC<EmbeddedPlayerOverlayProps> = ({
  title,
  episodeLabel,
  posterUrl,
  backdropUrl,
  mpvState: mpvStateProp,
  proxyStats: proxyStatsProp,
  isCurrentMpv,
  launching,
  errorMessage,
  qualities,
  activeQuality,
  audioTracks,
  subtitleTracks,
  shareSubtitles,
  currentFileFid,
  loadingSubFid,
  danmakuInfo,
  danmakuStatus,
  hasPrev,
  hasNext,
  shortcutsDisabled = false,
  layoutSignal,
  isFullscreen,
  onFullscreenChange,
  isWebFullscreen,
  onToggleWebFullscreen,
  onStartPlay,
  onSelectQuality,
  onPrevEpisode,
  onNextEpisode,
  onToggleDanmaku,
  onLoadShareSubtitle,
  streamUrl = '',
  isLive = false,
  skipConfig = null,
  onUpdateSkipConfig,
  heatmap = null,
  verticalArrowMode = 'volume',
}) => {
  const { settings, updateSettings, syncSettingsState, setVideoCutout, showToast } = useApp();
  const liveMpvState = useMpvState();
  const liveProxyStats = useProxyStats();
  const mpvState = mpvStateProp ?? liveMpvState;
  const proxyStats = proxyStatsProp ?? liveProxyStats;

  const seekStep = Math.max(1, Number(settings.mpv.seekStepSeconds) || RECOMMENDED_SEEK_STEP);
  const quickForward = Math.max(
    seekStep,
    Number(settings.mpv.quickForwardSeconds) || RECOMMENDED_QUICK_FORWARD
  );
  const longPressSpeed = Math.max(
    1.25,
    Number(settings.mpv.longPressSpeed) || RECOMMENDED_LONG_PRESS_SPEED
  );
  const loadingStyle = settings.mpv.loadingStyle || 'classic';
  const heatmapEnabled = settings.danmaku.heatmapEnabled !== false;
  const thumbDisabled = isLive || Boolean(settings.mpv.disablePlaybackThumbnail);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const osdTimerRef = useRef<number | null>(null);
  const dmBannerTimerRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressActiveRef = useRef(false);
  const preLongPressSpeedRef = useRef(1);
  const thumbTimerRef = useRef<number | null>(null);
  const thumbCacheRef = useRef<Map<string, string>>(new Map());
  const lastRectRef = useRef<string>('');
  const lastDmKeyRef = useRef<string>('');

  const [controlsVisible, setControlsVisible] = useState(true);
  const [popover, setPopover] = useState<ActivePopover>(null);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const [hoverSeek, setHoverSeek] = useState<{ ratio: number; sec: number } | null>(null);
  const [hoverThumb, setHoverThumb] = useState<string | null>(null);
  const [draggingSeek, setDraggingSeek] = useState(false);
  const volumeBarRef = useRef<HTMLDivElement | null>(null);
  const volumeTrackRef = useRef<HTMLDivElement | null>(null);
  const lastNonZeroVolRef = useRef<number>(100);
  const lastSentVolRef = useRef<number | null>(null);
  const volReleaseTimerRef = useRef<number | null>(null);
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const [draggingVolume, setDraggingVolume] = useState(false);
  const draggingVolumeRef = useRef(false);
  const [osdText, setOsdText] = useState<string | null>(null);
  const [dmToastText, setDmToastText] = useState<string | null>(null);
  const [longPressBoost, setLongPressBoost] = useState(false);
  const [pickingLocalSub, setPickingLocalSub] = useState(false);
  const [shaderPresets, setShaderPresets] =
    useState<ShaderPresetInfo[]>(FALLBACK_SHADER_PRESETS);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    api
      .mpvListShaderPresets()
      .then((list) => {
        if (!cancelled && list.length > 0) setShaderPresets(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Live danmaku settings draft (updates embedded Canvas immediately at display refresh rate)
  const [dmDraft, setDmDraft] = useState<DanmakuSettings>(settings.danmaku);
  const [dmItems, setDmItems] = useState<DanmakuRenderItem[]>([]);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const dmSaveTimerRef = useRef<number | null>(null);
  const pendingDmDraftRef = useRef<DanmakuSettings | null>(null);

  useEffect(() => {
    // Only sync from global store when no local slider save is in flight
    if (!pendingDmDraftRef.current) {
      setDmDraft(settings.danmaku);
    }
  }, [settings.danmaku]);

  // Clear cached base64 hover thumbnails whenever active stream changes
  useEffect(() => {
    thumbCacheRef.current.clear();
    setHoverThumb(null);
  }, [streamUrl]);

  const isEmbeddedLive = isCurrentMpv && mpvState.embeddedActive;

  // Load parsed comments from local SQLite cache for ghost-free high-refresh Canvas overlay
  useEffect(() => {
    if (!isTauriRuntime() || isLive || !isEmbeddedLive || !danmakuInfo) {
      setDmItems([]);
      return;
    }
    let cancelled = false;
    api
      .danmakuGetComments(
        danmakuInfo.episodeId,
        dmDraft.traditionalToSimplified,
        dmDraft.maxCount
      )
      .then((list) => {
        if (!cancelled) setDmItems(list);
      })
      .catch(() => {
        if (!cancelled) setDmItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [
    isLive,
    isEmbeddedLive,
    danmakuInfo,
    dmDraft.traditionalToSimplified,
    dmDraft.maxCount,
  ]);

  const patchDanmaku = useCallback(
    (patch: Partial<DanmakuSettings>) => {
      setDmDraft((prev) => {
        const next: DanmakuSettings = { ...prev, ...patch };
        pendingDmDraftRef.current = next;

        if (dmSaveTimerRef.current) window.clearTimeout(dmSaveTimerRef.current);
        dmSaveTimerRef.current = window.setTimeout(() => {
          dmSaveTimerRef.current = null;
          const toSave = pendingDmDraftRef.current;
          pendingDmDraftRef.current = null;
          if (toSave) {
            void updateSettings({ ...settingsRef.current, danmaku: toSave }, true).catch(() => {});
          }
        }, 280);

        return next;
      });
    },
    [updateSettings]
  );

  const isImmersive = isWebFullscreen || isFullscreen;
  const isPaused = !isCurrentMpv || mpvState.paused;

  const duration = isCurrentMpv ? mpvState.duration : 0;
  const effectivePos = seekDraft ?? (isCurrentMpv ? mpvState.timePos : 0);
  const cacheEnd = duration > 0 ? Math.min(duration, effectivePos + mpvState.cacheDuration) : 0;
  const playedPct = duration > 0 ? Math.min(100, Math.max(0, (effectivePos / duration) * 100)) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, Math.max(0, (cacheEnd / duration) * 100)) : 0;

  const hdrLabel = useMemo(() => {
    const cm = (mpvState.videoParams.colormatrix || '').toLowerCase();
    const g = (mpvState.videoParams.gamma || '').toLowerCase();
    const p = (mpvState.videoParams.primaries || '').toLowerCase();
    const dvProfile = mpvState.videoParams.dolbyVisionProfile;
    if (
      cm.includes('dolby') ||
      cm.includes('dovi') ||
      g.includes('dovi') ||
      p.includes('dovi') ||
      (typeof dvProfile === 'number' && dvProfile > 0)
    ) {
      return 'Dolby Vision';
    }
    if (g === 'pq') return 'HDR10';
    if (g === 'hlg') return 'HLG';
    if (p.includes('2020')) return 'BT.2020';
    return null;
  }, [mpvState.videoParams]);

  const showOsd = useCallback((text: string) => {
    setOsdText(text);
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => setOsdText(null), 1150);
  }, []);

  const resetDanmakuStyle = useCallback(() => {
    patchDanmaku({
      fontSize: 40,
      durationSec: 12,
      displayArea: 0.55,
      displayPosition: 'top',
      opacity: 0.82,
      outline: 1.8,
      bold: true,
      fontName: 'Noto Sans CJK SC',
      timeShiftSec: 0,
      blockScroll: false,
      blockTop: false,
      blockBottom: false,
      blockColor: false,
    });
    showOsd('已重置弹幕样式');
  }, [patchDanmaku, showOsd]);

  // Show MoonTVPlus-style brief danmaku loaded banner inside player
  useEffect(() => {
    if (danmakuStatus === 'matching') {
      setDmToastText('加载弹幕中...');
      if (dmBannerTimerRef.current) window.clearTimeout(dmBannerTimerRef.current);
      return;
    }
    if (danmakuStatus === 'loaded' && danmakuInfo) {
      const key = `${danmakuInfo.episodeId}:${danmakuInfo.renderedCount}:${danmakuInfo.totalCount}`;
      if (lastDmKeyRef.current !== key) {
        lastDmKeyRef.current = key;
        const msg =
          danmakuInfo.totalCount > danmakuInfo.renderedCount
            ? `已加载 ${danmakuInfo.renderedCount} 条弹幕（原始 ${danmakuInfo.totalCount} 条）`
            : `已加载 ${danmakuInfo.renderedCount} 条弹幕`;
        setDmToastText(msg);
        if (dmBannerTimerRef.current) window.clearTimeout(dmBannerTimerRef.current);
        dmBannerTimerRef.current = window.setTimeout(() => setDmToastText(null), 3200);
      }
      return;
    }
    setDmToastText(null);
  }, [danmakuStatus, danmakuInfo]);

  // Sync Tauri window fullscreen state
  const toggleSystemFullscreen = useCallback(async () => {
    try {
      const next = await toggleWindowFullscreen();
      if (next === null) {
        onToggleWebFullscreen();
        return;
      }
      onFullscreenChange(next);
      showOsd(next ? '已进入全屏' : '已退出全屏');
    } catch {
      onToggleWebFullscreen();
    }
  }, [onFullscreenChange, onToggleWebFullscreen, showOsd]);

  // Exit OS fullscreen on unmount if still active
  useEffect(() => {
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
      if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
      if (dmBannerTimerRef.current) window.clearTimeout(dmBannerTimerRef.current);
      if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
      if (thumbTimerRef.current) window.clearTimeout(thumbTimerRef.current);
      if (dmSaveTimerRef.current) {
        window.clearTimeout(dmSaveTimerRef.current);
        dmSaveTimerRef.current = null;
        const unsaved = pendingDmDraftRef.current;
        pendingDmDraftRef.current = null;
        if (unsaved) {
          void updateSettings({ ...settingsRef.current, danmaku: unsaved }, true).catch(() => {});
        }
      }
      thumbCacheRef.current.clear();
      void exitWindowFullscreen();
    };
  }, []);

  // Push exact bounding rect to BOTH CSS cutout (PageLayout) and Rust GtkGLArea renderer
  const syncViewport = useCallback(
    (force = false) => {
      const el = containerRef.current;
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;

      if (!el || !isEmbeddedLive) {
        const key = `hidden:${vw}:${vh}`;
        if (force || lastRectRef.current !== key) {
          lastRectRef.current = key;
          setVideoCutout(null);
          if (isTauriRuntime()) {
            void api
              .mpvSetViewport({
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                viewportWidth: vw,
                viewportHeight: vh,
                visible: false,
              })
              .catch(() => {});
          }
        }
        return;
      }

      const r = el.getBoundingClientRect();
      const radius = isImmersive ? 0 : 12; // matches Tailwind rounded-xl
      const q = (n: number) => Math.round(n * 2) / 2;
      const rx = q(r.left);
      const ry = q(r.top);
      const rw = q(r.width);
      const rh = q(r.height);
      const visible = rw >= 2 && rh >= 2 && ry + rh > 0 && ry < vh && rx + rw > 0 && rx < vw;
      const key = `${visible}:${rx}:${ry}:${rw}:${rh}:${vw}:${vh}:${radius}`;

      if (!force && lastRectRef.current === key) return;
      lastRectRef.current = key;

      const cutout = {
        x: rx,
        y: ry,
        width: rw,
        height: rh,
        viewportWidth: vw,
        viewportHeight: vh,
        visible,
        radius,
      };
      setVideoCutout(visible ? cutout : null);

      if (isTauriRuntime()) {
        void api
          .mpvSetViewport({
            x: rx,
            y: ry,
            width: rw,
            height: rh,
            viewportWidth: vw,
            viewportHeight: vh,
            visible,
          })
          .catch(() => {});
      }
    },
    [isEmbeddedLive, isImmersive, setVideoCutout]
  );

  // Observe container resize, window resize, and scroll
  useEffect(() => {
    syncViewport(true);

    let rafId: number | null = null;
    const schedule = () => {
      if (rafId != null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncViewport(false);
      });
    };

    const el = containerRef.current;
    const ro = el ? new ResizeObserver(schedule) : null;
    if (el && ro) ro.observe(el);

    window.addEventListener('resize', schedule, { passive: true });
    window.addEventListener('scroll', schedule, { passive: true, capture: true });

    return () => {
      if (rafId != null) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule, true);
    };
  }, [syncViewport]);

  // Continuously track rect during 300ms CSS sidebar / episode-panel collapse transitions
  useEffect(() => {
    if (!isEmbeddedLive) return;
    const start = performance.now();
    let rafId = 0;
    const tick = (now: number) => {
      syncViewport(false);
      if (now - start < 420) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        syncViewport(true);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [layoutSignal, isImmersive, isEmbeddedLive, syncViewport]);

  // Clear cutout on unmount
  useEffect(() => {
    return () => {
      setVideoCutout(null);
      if (isTauriRuntime()) {
        void api
          .mpvSetViewport({
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            viewportWidth: window.innerWidth || 1,
            viewportHeight: window.innerHeight || 1,
            visible: false,
          })
          .catch(() => {});
      }
    };
  }, [setVideoCutout]);

  // Track last audible volume and clear local drag draft once mpv state catches up
  useEffect(() => {
    if (mpvState.volume > 0) {
      lastNonZeroVolRef.current = Math.min(MAX_VOLUME, Math.round(mpvState.volume));
    }
    if (!draggingVolume && volumeDraft !== null) {
      const actual = mpvState.muted ? 0 : Math.round(mpvState.volume);
      if (actual === volumeDraft) {
        if (volReleaseTimerRef.current) {
          window.clearTimeout(volReleaseTimerRef.current);
          volReleaseTimerRef.current = null;
        }
        setVolumeDraft(null);
      }
    }
  }, [mpvState.volume, mpvState.muted, draggingVolume, volumeDraft]);

  useEffect(() => {
    return () => {
      if (volReleaseTimerRef.current) window.clearTimeout(volReleaseTimerRef.current);
    };
  }, []);

  // Auto-hide controls while playing
  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (isCurrentMpv && !mpvState.paused && !popover && !draggingSeek && !draggingVolume) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 2800);
    }
  }, [isCurrentMpv, mpvState.paused, popover, draggingSeek, draggingVolume]);

  useEffect(() => {
    if (isPaused || popover || draggingSeek || draggingVolume || launching || errorMessage) {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      setControlsVisible(true);
    } else {
      bumpControls();
    }
  }, [isPaused, popover, draggingSeek, draggingVolume, launching, errorMessage, bumpControls]);

  const scheduleVolumeDraftClear = useCallback(() => {
    if (volReleaseTimerRef.current) window.clearTimeout(volReleaseTimerRef.current);
    volReleaseTimerRef.current = window.setTimeout(() => {
      volReleaseTimerRef.current = null;
      setVolumeDraft(null);
    }, 220);
  }, []);

  const handleToggleMute = useCallback(() => {
    if (!isCurrentMpv) return;
    const isEffectivelyMuted = mpvState.muted || mpvState.volume <= 0;
    if (isEffectivelyMuted && mpvState.volume <= 0) {
      const restore = lastNonZeroVolRef.current > 0 ? lastNonZeroVolRef.current : 100;
      setVolumeDraft(restore);
      lastSentVolRef.current = restore;
      scheduleVolumeDraftClear();
      void api.mpvSetVolume(restore);
      showOsd(`音量 ${restore}%`);
      return;
    }
    if (volReleaseTimerRef.current) {
      window.clearTimeout(volReleaseTimerRef.current);
      volReleaseTimerRef.current = null;
    }
    setVolumeDraft(null);
    void api.mpvToggleMute();
    showOsd(mpvState.muted ? `音量 ${Math.round(mpvState.volume)}%` : '已静音');
  }, [isCurrentMpv, mpvState.muted, mpvState.volume, scheduleVolumeDraftClear, showOsd]);

  // Keyboard shortcuts (ArtPlayer / MoonTVPlus style)
  useEffect(() => {
    if (shortcutsDisabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || hasActiveEscapeOverlay()) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      switch (e.key) {
        case ' ':
        case 'k':
        case 'K':
          e.preventDefault();
          bumpControls();
          if (isCurrentMpv) {
            void api.mpvTogglePause();
            showOsd(mpvState.paused ? '播放' : '暂停');
          } else if (!launching) {
            onStartPlay();
          }
          break;
        case 'ArrowLeft':
          if (!isCurrentMpv) return;
          e.preventDefault();
          bumpControls();
          {
            const delta = e.shiftKey ? -quickForward : -seekStep;
            void api.mpvSeek(delta, true);
            showOsd(`快退 ${Math.abs(delta)} 秒`);
          }
          break;
        case 'ArrowRight':
          if (!isCurrentMpv) return;
          e.preventDefault();
          bumpControls();
          {
            const delta = e.shiftKey ? quickForward : seekStep;
            void api.mpvSeek(delta, true);
            showOsd(`快进 ${delta} 秒`);
          }
          break;
        case 'ArrowUp':
          if (verticalArrowMode === 'episode') {
            if (hasPrev && !launching) {
              e.preventDefault();
              onPrevEpisode();
            }
            break;
          }
          if (!isCurrentMpv) return;
          e.preventDefault();
          bumpControls();
          {
            const next = Math.min(MAX_VOLUME, Math.round(mpvState.volume) + 5);
            void api.mpvSetVolume(next);
            showOsd(`音量 ${next}%`);
          }
          break;
        case 'ArrowDown':
          if (verticalArrowMode === 'episode') {
            if (hasNext && !launching) {
              e.preventDefault();
              onNextEpisode();
            }
            break;
          }
          if (!isCurrentMpv) return;
          e.preventDefault();
          bumpControls();
          {
            const next = Math.max(0, Math.round(mpvState.volume) - 5);
            void api.mpvSetVolume(next);
            showOsd(`音量 ${next}%`);
          }
          break;
        case 'm':
        case 'M':
          if (!isCurrentMpv) return;
          e.preventDefault();
          bumpControls();
          handleToggleMute();
          break;
        case 'd':
        case 'D':
          e.preventDefault();
          bumpControls();
          onToggleDanmaku();
          if (danmakuInfo) {
            showOsd(mpvState.danmakuVisible ? '弹幕: 关闭' : '弹幕: 开启');
          }
          break;
        case 'f':
        case 'F':
          e.preventDefault();
          bumpControls();
          void toggleSystemFullscreen();
          break;
        case 'w':
        case 'W':
          e.preventDefault();
          bumpControls();
          onToggleWebFullscreen();
          showOsd(isWebFullscreen ? '退出网页全屏' : '网页全屏');
          break;
        case 'n':
        case 'N':
        case ']':
          if (hasNext && !launching) {
            e.preventDefault();
            onNextEpisode();
          }
          break;
        case 'p':
        case 'P':
        case '[':
          if (hasPrev && !launching) {
            e.preventDefault();
            onPrevEpisode();
          }
          break;
        case 'Escape':
          if (popover) {
            e.preventDefault();
            setPopover(null);
            return;
          }
          if (isFullscreen && isTauriRuntime()) {
            e.preventDefault();
            void exitWindowFullscreen().then(() => onFullscreenChange(false));
          } else if (isWebFullscreen) {
            e.preventDefault();
            onToggleWebFullscreen();
          }
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    bumpControls,
    danmakuInfo,
    handleToggleMute,
    hasNext,
    hasPrev,
    isCurrentMpv,
    isFullscreen,
    isWebFullscreen,
    launching,
    mpvState.danmakuVisible,
    mpvState.muted,
    mpvState.paused,
    mpvState.volume,
    onFullscreenChange,
    onNextEpisode,
    onPrevEpisode,
    onStartPlay,
    onToggleDanmaku,
    onToggleWebFullscreen,
    popover,
    quickForward,
    seekStep,
    shortcutsDisabled,
    showOsd,
    toggleSystemFullscreen,
    verticalArrowMode,
  ]);

  // Keep OS fullscreen state synchronized when toggled externally via WM/compositor hotkey
  useEffect(() => {
    return subscribeWindowFullscreen(onFullscreenChange);
  }, [onFullscreenChange]);

  // Progress bar pointer helpers
  const calcRatio = (clientX: number) => {
    const bar = progressRef.current;
    if (!bar) return 0;
    const rect = bar.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
  };

  const handleProgressPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isCurrentMpv || duration <= 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const ratio = calcRatio(e.clientX);
    setDraggingSeek(true);
    setSeekDraft(ratio * duration);
  };

  const handleProgressPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    const ratio = calcRatio(e.clientX);
    const sec = ratio * duration;
    setHoverSeek({ ratio, sec });
    if (draggingSeek) {
      setSeekDraft(sec);
    }
    if (!thumbDisabled && streamUrl && isTauriRuntime()) {
      const bucket = Math.round(sec / 5) * 5;
      const key = `${streamUrl}:${bucket}`;
      const hit = thumbCacheRef.current.get(key);
      if (hit) {
        setHoverThumb(hit);
      } else {
        if (thumbTimerRef.current) window.clearTimeout(thumbTimerRef.current);
        thumbTimerRef.current = window.setTimeout(() => {
          void api
            .playerExtractThumbnail(streamUrl, bucket, 176)
            .then((dataUrl) => {
              if (dataUrl) {
                if (thumbCacheRef.current.size >= MAX_THUMB_CACHE) {
                  const oldest = thumbCacheRef.current.keys().next().value;
                  if (oldest !== undefined) thumbCacheRef.current.delete(oldest);
                }
                thumbCacheRef.current.set(key, dataUrl);
                setHoverThumb(dataUrl);
              }
            })
            .catch(() => {});
        }, 220);
      }
    } else {
      setHoverThumb(null);
    }
  };

  const endLongPressSpeed = useCallback(() => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (longPressActiveRef.current) {
      longPressActiveRef.current = false;
      setLongPressBoost(false);
      const restore = preLongPressSpeedRef.current || 1;
      void api.mpvSetSpeed(restore).catch(() => {});
      showOsd(`恢复 ${restore}x 倍速`);
    }
  }, [showOsd]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !isCurrentMpv || isPaused || isLive || launching || errorMessage || popover) {
      return;
    }
    if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      preLongPressSpeedRef.current = mpvState.speed || 1;
      longPressActiveRef.current = true;
      setLongPressBoost(true);
      void api.mpvSetSpeed(longPressSpeed).catch(() => {});
    }, 420);
  };

  const handlePickLocalSubtitle = async () => {
    if (!isTauriRuntime() || !isCurrentMpv) return;
    setPickingLocalSub(true);
    try {
      const selected = await pickOpenFile({
        title: '选择本地外挂字幕文件',
        filters: [
          {
            name: '字幕文件',
            extensions: [
              'ass',
              'ssa',
              'srt',
              'vtt',
              'sup',
              'pgs',
              'ttml',
              'dfxp',
              'xml',
              'sbv',
              'lrc',
              'sub',
            ],
          },
        ],
      });
      if (selected) {
        const res = await api.subtitlePrepareAndLoad(selected, true);
        showOsd(`已加载字幕: ${res.title}`);
        showToast(
          `已挂载本地字幕「${res.title}」(${res.encoding}${res.converted ? ' → UTF-8' : ''})`,
          'success'
        );
      }
    } catch (e) {
      showToast(getErrorMessage(e, '加载本地字幕失败'), 'error');
    } finally {
      setPickingLocalSub(false);
    }
  };

  const handleProgressPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSeek) return;
    e.stopPropagation();
    const ratio = calcRatio(e.clientX);
    const target = ratio * duration;
    setDraggingSeek(false);
    setSeekDraft(null);
    void api.mpvSeek(target, false);
  };

  // Volume bar pointer helpers (matches seek bar pointer-capture drag without native range jitter)
  const calcVolumeFromClientX = (clientX: number) => {
    const track = volumeTrackRef.current ?? volumeBarRef.current;
    if (!track) return 0;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(ratio * MAX_VOLUME);
  };

  const commitVolume = (nextVol: number, force = false) => {
    const clamped = Math.min(MAX_VOLUME, Math.max(0, Math.round(nextVol)));
    setVolumeDraft(clamped);
    if (clamped > 0) {
      lastNonZeroVolRef.current = clamped;
    }
    if (force || lastSentVolRef.current !== clamped) {
      lastSentVolRef.current = clamped;
      void api.mpvSetVolume(clamped);
    }
    showOsd(clamped === 0 ? '音量 0%' : `音量 ${clamped}%`);
  };

  const handleVolumePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !isCurrentMpv) return;
    e.preventDefault();
    e.stopPropagation();
    if (volReleaseTimerRef.current) {
      window.clearTimeout(volReleaseTimerRef.current);
      volReleaseTimerRef.current = null;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingVolumeRef.current = true;
    setDraggingVolume(true);
    bumpControls();
    commitVolume(calcVolumeFromClientX(e.clientX), true);
  };

  const handleVolumePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingVolumeRef.current || !isCurrentMpv) return;
    e.stopPropagation();
    commitVolume(calcVolumeFromClientX(e.clientX));
  };

  const handleVolumePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingVolumeRef.current) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    commitVolume(calcVolumeFromClientX(e.clientX), true);
    draggingVolumeRef.current = false;
    setDraggingVolume(false);
    scheduleVolumeDraftClear();
    e.currentTarget.blur();
  };

  const handleVolumePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingVolumeRef.current) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    draggingVolumeRef.current = false;
    setDraggingVolume(false);
    scheduleVolumeDraftClear();
    e.currentTarget.blur();
  };

  const handleVolumeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isCurrentMpv) return;
    const base = volumeDraft ?? (mpvState.muted ? 0 : Math.round(mpvState.volume));
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = base + 5;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = base - 5;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = MAX_VOLUME;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    bumpControls();
    commitVolume(next, true);
    scheduleVolumeDraftClear();
  };

  const handleStageClick = () => {
    if (longPressActiveRef.current) {
      endLongPressSpeed();
      return;
    }
    if (popover) {
      setPopover(null);
      return;
    }
    if (launching || errorMessage) return;
    if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      if (isCurrentMpv) {
        void api.mpvTogglePause();
        showOsd(mpvState.paused ? '播放' : '暂停');
      } else {
        onStartPlay();
      }
      bumpControls();
    }, 200);
  };

  const handleStageDoubleClick = () => {
    if (clickTimerRef.current) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    if (launching || errorMessage) return;
    void toggleSystemFullscreen();
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    // Only adjust volume on scroll when fullscreen (and not in vertical-episode short-drama mode)
    if (!isImmersive || !isCurrentMpv || verticalArrowMode === 'episode') return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 5 : -5;
    const next = Math.min(MAX_VOLUME, Math.max(0, Math.round(mpvState.volume) + delta));
    void api.mpvSetVolume(next);
    showOsd(`音量 ${next}%`);
    bumpControls();
  };

  const handleHeatmapSeek = useCallback(
    (t: number) => {
      if (isCurrentMpv) void api.mpvSeek(t, false);
    },
    [isCurrentMpv]
  );

  const hasDanmaku = Boolean(danmakuInfo);
  const danmakuOn = hasDanmaku && mpvState.danmakuVisible;
  const selectedAudioId = audioTracks.find((t) => t.selected)?.id;
  const selectedSubId = subtitleTracks.find((t) => t.selected)?.id ?? null;

  const sortedSubtitleTracks = useMemo(
    () =>
      [...subtitleTracks].sort(
        (a, b) =>
          getSubtitlePriority(b.title || b.lang || '') -
          getSubtitlePriority(a.title || a.lang || '')
      ),
    [subtitleTracks]
  );
  const sortedShareSubtitles = useMemo(
    () =>
      [...shareSubtitles].sort((a, b) => {
        const am = currentFileFid && a.matchedVideoFid === currentFileFid ? 1 : 0;
        const bm = currentFileFid && b.matchedVideoFid === currentFileFid ? 1 : 0;
        return bm - am || getSubtitlePriority(b.name) - getSubtitlePriority(a.name);
      }),
    [shareSubtitles, currentFileFid]
  );
  const subDelay = mpvState.subDelay ?? 0;
  const subScale = mpvState.subScale ?? 1;
  const subPos = mpvState.subPos ?? 100;
  const activeShaderPreset =
    (isCurrentMpv ? mpvState.activeShaderPreset : settings.mpv.shaderPreset) || 'off';
  const activeShaderScale =
    (isCurrentMpv ? mpvState.activeShaderScale : settings.mpv.shaderScale) || 2;
  const activeShaderMeta = useMemo(
    () => shaderPresets.find((p) => p.id === activeShaderPreset) ?? shaderPresets[0],
    [shaderPresets, activeShaderPreset]
  );
  const formatShaderScale = (scale: number) =>
    Math.abs(scale - 1.5) < 0.05 ? '1.5x' : `${Math.round(scale)}x`;

  const handleApplyShader = useCallback(
    async (nextPreset: string, nextScale: number) => {
      try {
        let appliedPreset = nextPreset;
        let appliedScale = nextScale;
        if (isTauriRuntime()) {
          const snap = await api.mpvSetShader(nextPreset, nextScale, true);
          appliedPreset = snap.activeShaderPreset || nextPreset;
          appliedScale = snap.activeShaderScale || nextScale;
          syncSettingsState({
            ...settingsRef.current,
            mpv: {
              ...settingsRef.current.mpv,
              shaderPreset: appliedPreset,
              shaderScale: appliedScale,
            },
          });
        } else {
          void updateSettings(
            {
              ...settingsRef.current,
              mpv: {
                ...settingsRef.current.mpv,
                shaderPreset: appliedPreset,
                shaderScale: appliedScale,
              },
            },
            true
          ).catch(() => {});
        }
        const matched = shaderPresets.find((p) => p.id === appliedPreset);
        showOsd(
          appliedPreset === 'off'
            ? '超分: 已关闭'
            : `${matched?.name || appliedPreset} · ${formatShaderScale(appliedScale)}`
        );
      } catch (err) {
        showToast(getErrorMessage(err, '切换超分着色器失败'), 'error');
      }
    },
    [shaderPresets, showOsd, showToast, syncSettingsState, updateSettings]
  );
  const effectiveHeatmap = heatmap ?? danmakuInfo?.heatmap ?? null;

  const shouldHideCursor = isEmbeddedLive && !controlsVisible && !isPaused && !launching && !errorMessage;

  return (
    <div
      ref={containerRef}
      onMouseMove={bumpControls}
      onMouseLeave={() => {
        setHoverSeek(null);
        if (!isPaused && !popover && !draggingSeek && !draggingVolume) {
          setControlsVisible(false);
        }
      }}
      onWheel={handleWheel}
      className={`${
        isImmersive
          ? 'fixed inset-0 z-50 rounded-none'
          : 'relative w-full h-full rounded-xl shadow-lg ring-1 ring-white/10'
      } overflow-hidden select-none text-white ${
        isEmbeddedLive ? 'bg-transparent' : 'bg-black'
      } ${shouldHideCursor ? 'cursor-none' : ''}`}
    >
      {/* Idle / External Standalone Window Backdrop */}
      {!isEmbeddedLive && (
        <>
          {(backdropUrl || posterUrl) && (
            <img
              src={backdropUrl || posterUrl}
              alt={title}
              referrerPolicy="no-referrer"
              className="absolute inset-0 w-full h-full object-cover opacity-35 blur-[2px] scale-105 pointer-events-none"
            />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/55 to-black/45 pointer-events-none" />
        </>
      )}

      {/* Display-refresh-rate (60/120/144Hz) ghost-free Canvas danmaku layer (embedded mode) */}
      {isEmbeddedLive && !isLive && danmakuInfo && (
        <DanmakuCanvas
          items={dmItems}
          visible={danmakuOn}
          timePos={mpvState.timePos}
          seekPreviewSec={seekDraft}
          paused={isPaused || (mpvState.duration <= 0 && !mpvState.videoParams.width)}
          speed={mpvState.speed || 1}
          settings={dmDraft}
          episodeKey={danmakuInfo.episodeId}
        />
      )}

      {/* Clickable video canvas hit target (supports long-press temporary speed boost) */}
      <div
        onClick={handleStageClick}
        onDoubleClick={handleStageDoubleClick}
        onPointerDown={handleStagePointerDown}
        onPointerUp={endLongPressSpeed}
        onPointerCancel={endLongPressSpeed}
        onPointerLeave={endLongPressSpeed}
        className="absolute inset-0 z-10 flex items-center justify-center"
      >
        {longPressBoost && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 px-3.5 py-1 rounded-full bg-black/75 border border-brand-400/50 text-xs font-mono font-semibold text-brand-300 shadow-xl pointer-events-none inline-flex items-center gap-1.5 animate-pulse">
            <FastForward className="w-3.5 h-3.5" />
            <span>{longPressSpeed}x 快进播放中 · 松手恢复</span>
          </div>
        )}
        {/* Idle Big Play Button */}
        {!isCurrentMpv && !launching && !errorMessage && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onStartPlay();
            }}
            className="group flex flex-col items-center gap-3 focus:outline-none"
          >
            <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-brand-500/90 group-hover:bg-brand-400 group-hover:scale-105 text-white flex items-center justify-center shadow-2xl shadow-brand-600/40 transition-all duration-200 ring-4 ring-white/15">
              <Play className="w-8 h-8 sm:w-9 sm:h-9 fill-white ml-1" />
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-medium bg-black/55 backdrop-blur-sm text-gray-200 border border-white/10">
              点击播放
            </span>
          </button>
        )}

        {/* Paused Center Icon (Embedded Mode) */}
        {isEmbeddedLive &&
          mpvState.paused &&
          !launching &&
          !errorMessage &&
          (mpvState.duration > 0 || Boolean(mpvState.videoParams.width)) && (
            <div className="w-16 h-16 rounded-full bg-black/50 backdrop-blur-sm border border-white/20 flex items-center justify-center shadow-2xl pointer-events-none transition-transform duration-150">
              <Play className="w-8 h-8 fill-white text-white ml-1" />
            </div>
          )}

        {/* Initial Stream Buffering Indicator (between loadfile and first decoded video frame) */}
        {isEmbeddedLive &&
          !launching &&
          !errorMessage &&
          mpvState.duration <= 0 &&
          !mpvState.videoParams.width && (
            <div className="absolute inset-0 bg-black/80 flex flex-col items-center justify-center pointer-events-none">
              <LoadingStyle
                style={loadingStyle}
                mode={isLive ? 'live' : 'vod'}
                activeStep={1}
                message={
                  isLive
                    ? '正在连接直播流首帧...'
                    : `正在缓冲首帧...${
                        proxyStats.speedBytesPerSec > 0
                          ? ` (${formatSpeed(proxyStats.speedBytesPerSec)})`
                          : ''
                      }`
                }
              />
            </div>
          )}

        {/* Transient Center OSD Pill */}
        {osdText && !launching && !errorMessage && (
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 px-4 py-2 rounded-xl bg-black/75 backdrop-blur-md border border-white/15 text-sm font-medium text-white shadow-xl pointer-events-none">
            {osdText}
          </div>
        )}
      </div>

      {/* Top Hover Gradient Bar (Title + 4K Telemetry Pills) */}
      <div
        className={`absolute top-0 left-0 right-0 z-20 px-4 pt-3 pb-10 bg-gradient-to-b from-black/80 via-black/35 to-transparent pointer-events-none transition-opacity duration-200 ${
          controlsVisible && !errorMessage ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold truncate drop-shadow">
              {title}
              {episodeLabel ? ` · ${episodeLabel}` : ''}
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono">
            {isCurrentMpv && mpvState.videoParams.width && mpvState.videoParams.height && (
              <span className="px-2 py-0.5 rounded-full bg-black/55 border border-white/15">
                {mpvState.videoParams.width}×{mpvState.videoParams.height}
              </span>
            )}
            {isCurrentMpv && mpvState.videoParams.videoCodec && (
              <span className="px-2 py-0.5 rounded-full bg-black/55 border border-white/15 uppercase">
                {mpvState.videoParams.videoCodec.split(' ')[0]}
              </span>
            )}
            {isCurrentMpv && hdrLabel && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/30 text-amber-200 border border-amber-400/40 font-semibold font-sans">
                {hdrLabel}
              </span>
            )}
            {isCurrentMpv && mpvState.videoParams.hwdecCurrent && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/25 text-sky-200 border border-sky-400/35">
                <Cpu className="w-2.5 h-2.5" />
                {mpvState.videoParams.hwdecCurrent}
              </span>
            )}
            {isCurrentMpv && activeShaderPreset !== 'off' && activeShaderMeta && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-500/30 text-violet-200 border border-violet-400/40 font-semibold font-sans">
                <Sparkles className="w-2.5 h-2.5" />
                {activeShaderMeta.shortName} · {formatShaderScale(activeShaderScale)}
              </span>
            )}
            {isCurrentMpv && mpvState.videoParams.fps ? (
              <span className="hidden sm:inline px-2 py-0.5 rounded-full bg-black/55 border border-white/15">
                {mpvState.videoParams.fps.toFixed(1)}fps
              </span>
            ) : null}
            {proxyStats.speedBytesPerSec > 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/60 text-green-300 border border-green-400/25">
                <Activity className="w-2.5 h-2.5" />
                {formatSpeed(proxyStats.speedBytesPerSec)}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* MoonTVPlus-style Brief Danmaku Notification Pill */}
      {dmToastText && !launching && !errorMessage && (
        <div className="absolute top-12 left-4 z-20 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-black/65 backdrop-blur-sm border border-brand-500/35 text-xs font-medium text-brand-400 pointer-events-none shadow-lg">
          {danmakuStatus === 'matching' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Check className="w-3.5 h-3.5" />
          )}
          <span>{dmToastText}</span>
        </div>
      )}

      {/* MoonTVPlus-style Loading / Error Overlay */}
      {(launching || errorMessage) && (
        <div className="absolute inset-0 z-40 bg-black/85 backdrop-blur-sm flex items-center justify-center p-6 transition-all duration-200">
          {errorMessage && !launching ? (
            <div className="text-center max-w-md space-y-3">
              <div className="mx-auto w-14 h-14 rounded-2xl bg-gradient-to-br from-red-500 to-rose-600 flex items-center justify-center shadow-xl">
                <AlertTriangle className="w-7 h-7 text-white" />
              </div>
              <p className="text-lg font-semibold text-white">播放失败</p>
              <p className="text-xs sm:text-sm text-gray-300 break-all leading-relaxed bg-white/5 rounded-xl px-3.5 py-2.5 border border-white/10">
                {errorMessage}
              </p>
              <div className="flex items-center justify-center gap-2.5 pt-1 flex-wrap">
                <button
                  type="button"
                  onClick={() => onStartPlay()}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-lg bg-gradient-to-r from-brand-500 to-brand-600 hover:from-brand-600 hover:to-brand-700 text-white text-xs font-semibold shadow-md transition-all"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>重试</span>
                </button>
              </div>
            </div>
          ) : (
            <LoadingStyle
              style={loadingStyle}
              mode={isLive ? 'live' : 'vod'}
              activeStep={0}
              message={isLive ? '正在解析直播频道...' : '正在解析并缓冲视频流...'}
              subtitle={`${title}${episodeLabel ? ` · ${episodeLabel}` : ''}`}
            />
          )}
        </div>
      )}

      {/* Bottom ArtPlayer-style Floating Control Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute bottom-0 left-0 right-0 z-30 px-3 sm:px-4 pt-10 pb-2.5 bg-gradient-to-t from-black/90 via-black/55 to-transparent transition-opacity duration-200 ${
          controlsVisible && !errorMessage ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* SVG Danmaku Density Heatmap (T3.7) */}
        {!isLive && (
          <CustomHeatmap
            heatmap={effectiveHeatmap}
            duration={duration}
            currentTime={
              controlsVisible
                ? Math.round(effectivePos * 2) / 2
                : Math.floor(effectivePos / 5) * 5
            }
            enabled={heatmapEnabled && hasDanmaku}
            onSeek={handleHeatmapSeek}
            className="mb-0.5"
          />
        )}

        {/* Seek Progress Bar */}
        <div
          ref={progressRef}
          onPointerDown={handleProgressPointerDown}
          onPointerMove={handleProgressPointerMove}
          onPointerUp={handleProgressPointerUp}
          onPointerCancel={() => {
            setDraggingSeek(false);
            setSeekDraft(null);
          }}
          onMouseLeave={() => {
            setHoverSeek(null);
            setHoverThumb(null);
          }}
          className={`group/bar relative h-4 flex items-center ${
            isCurrentMpv && duration > 0 ? 'cursor-pointer' : 'cursor-default opacity-60'
          }`}
        >
          {/* Hover Timestamp + Optional Thumbnail Preview Tooltip (T3.4) */}
          {hoverSeek && duration > 0 && (
            <div
              className="absolute bottom-6 -translate-x-1/2 flex flex-col items-center gap-1 pointer-events-none z-40"
              style={{ left: `${Math.min(92, Math.max(8, hoverSeek.ratio * 100))}%` }}
            >
              {hoverThumb && !thumbDisabled && (
                <div className="w-36 aspect-video rounded-lg overflow-hidden bg-black border border-white/25 shadow-2xl">
                  <img src={hoverThumb} alt="" className="w-full h-full object-cover" />
                </div>
              )}
              <div className="px-2 py-0.5 rounded bg-black/85 border border-white/15 text-[11px] font-mono tabular-nums text-white shadow-lg">
                {formatDuration(hoverSeek.sec)}
              </div>
            </div>
          )}

          <div className="relative w-full h-1 group-hover/bar:h-1.5 rounded-full bg-white/25 transition-all duration-150 overflow-hidden">
            {duration > 0 && (
              <div
                className="absolute inset-y-0 left-0 bg-white/35"
                style={{ width: `${bufferedPct}%` }}
              />
            )}
            {/* Skip Intro / Outro visual markers (T3.3) */}
            {duration > 0 && skipConfig?.enable && skipConfig.introTime > 0 && (
              <div
                className="absolute inset-y-0 left-0 bg-amber-400/65 z-10"
                style={{ width: `${Math.min(40, (skipConfig.introTime / duration) * 100)}%` }}
              />
            )}
            {duration > 0 && skipConfig?.enable && skipConfig.outroTime > 0 && (
              <div
                className="absolute inset-y-0 right-0 bg-sky-400/65 z-10"
                style={{ width: `${Math.min(40, (skipConfig.outroTime / duration) * 100)}%` }}
              />
            )}
            {duration > 0 && (
              <div
                className="absolute inset-y-0 left-0 bg-brand-500"
                style={{ width: `${playedPct}%` }}
              />
            )}
          </div>

          {duration > 0 && (
            <div
              className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-white shadow-[0_0_8px_rgb(var(--brand-500)/0.9)] ring-2 ring-brand-500 transition-transform duration-150 pointer-events-none ${
                draggingSeek ? 'scale-125' : 'scale-0 group-hover/bar:scale-100'
              }`}
              style={{ left: `${playedPct}%` }}
            />
          )}
        </div>

        {/* Buttons Row */}
        <div className="flex items-center justify-between gap-2 mt-0.5">
          {/* Left Transport Controls */}
          <div className="flex items-center gap-1 sm:gap-1.5 min-w-0">
            <button
              type="button"
              disabled={launching}
              onClick={() => {
                if (isCurrentMpv) void api.mpvTogglePause();
                else onStartPlay();
              }}
              title={isPaused ? '播放 (Space)' : '暂停 (Space)'}
              className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 disabled:opacity-40 transition-colors"
            >
              {isPaused ? (
                <Play className="w-4 h-4 fill-white ml-0.5" />
              ) : (
                <Pause className="w-4 h-4 fill-white" />
              )}
            </button>

            {hasPrev && (
              <button
                type="button"
                disabled={launching}
                onClick={onPrevEpisode}
                title="上一集 (P)"
                className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 disabled:opacity-40 transition-colors"
              >
                <SkipBack className="w-4 h-4" />
              </button>
            )}

            {hasNext && (
              <button
                type="button"
                disabled={launching}
                onClick={onNextEpisode}
                title="下一集 (N)"
                className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 disabled:opacity-40 transition-colors"
              >
                <SkipForward className="w-4 h-4" />
              </button>
            )}

            {/* Quick Forward Button (T3.4) */}
            {!isLive && isCurrentMpv && duration > 0 && (
              <button
                type="button"
                onClick={() => {
                  void api.mpvSeek(quickForward, true);
                  showOsd(`快进 ${quickForward} 秒`);
                }}
                title={`快进 ${quickForward} 秒 (Shift+→)`}
                className="hidden md:inline-flex items-center gap-0.5 h-7 px-1.5 rounded-lg text-[10px] font-mono text-white/80 hover:text-white hover:bg-white/15 transition-colors"
              >
                <FastForward className="w-3 h-3" />
                <span>+{quickForward}</span>
              </button>
            )}

            {/* Volume */}
            {(() => {
              const displayVolume =
                volumeDraft ??
                (mpvState.muted
                  ? 0
                  : Math.min(MAX_VOLUME, Math.max(0, Math.round(mpvState.volume))));
              const volumePct = (displayVolume / MAX_VOLUME) * 100;
              return (
                <div className="group/vol flex items-center gap-0.5 flex-shrink-0">
                  <button
                    type="button"
                    disabled={!isCurrentMpv}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      handleToggleMute();
                    }}
                    title={displayVolume <= 0 ? '取消静音 (M)' : `静音 · 当前 ${displayVolume}% (M)`}
                    className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 disabled:opacity-40 transition-colors"
                  >
                    {displayVolume <= 0 ? (
                      <VolumeX className="w-4 h-4 text-rose-400" />
                    ) : displayVolume < 50 ? (
                      <Volume1 className="w-4 h-4" />
                    ) : (
                      <Volume2 className="w-4 h-4" />
                    )}
                  </button>
                  <div
                    ref={volumeBarRef}
                    role="slider"
                    tabIndex={isCurrentMpv ? 0 : -1}
                    aria-label="音量"
                    aria-valuemin={0}
                    aria-valuemax={MAX_VOLUME}
                    aria-valuenow={displayVolume}
                    aria-valuetext={`${displayVolume}%`}
                    aria-disabled={!isCurrentMpv}
                    onPointerDown={handleVolumePointerDown}
                    onPointerMove={handleVolumePointerMove}
                    onPointerUp={handleVolumePointerUp}
                    onPointerCancel={handleVolumePointerCancel}
                    onKeyDown={handleVolumeKeyDown}
                    className={`hidden sm:flex relative w-24 h-8 px-1.5 items-center rounded-md outline-none focus-visible:ring-1 focus-visible:ring-brand-400 touch-none ${
                      isCurrentMpv ? 'cursor-pointer' : 'cursor-default opacity-40'
                    }`}
                  >
                    <div
                      ref={volumeTrackRef}
                      className="relative w-full h-1 group-hover/vol:h-1.5 rounded-full bg-white/25 transition-[height] duration-150"
                    >
                      {/* Filled active track */}
                      <div
                        className="absolute inset-y-0 left-0 rounded-full bg-brand-500"
                        style={{ width: `${volumePct}%` }}
                      />
                      {/* Thumb */}
                      <div
                        className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-white shadow-[0_0_6px_rgb(var(--brand-500)/0.85)] ring-2 ring-brand-500 transition-transform duration-100 pointer-events-none ${
                          draggingVolume
                            ? 'scale-125'
                            : 'scale-100 group-hover/vol:scale-110'
                        }`}
                        style={{ left: `${volumePct}%` }}
                      />
                      {/* Live percentage tooltip on hover or drag */}
                      <div
                        className={`absolute bottom-3.5 z-40 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/85 border border-white/15 text-[10px] font-mono tabular-nums text-white shadow-lg pointer-events-none whitespace-nowrap transition-opacity duration-100 ${
                          draggingVolume
                            ? 'opacity-100'
                            : 'opacity-0 group-hover/vol:opacity-100'
                        }`}
                        style={{ left: `${Math.min(92, Math.max(8, volumePct))}%` }}
                      >
                        {displayVolume}%
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Time */}
            <span className="ml-1 text-[11px] sm:text-xs font-mono tabular-nums text-white/90 whitespace-nowrap">
              {formatDuration(effectivePos)}
              <span className="text-white/45 mx-1">/</span>
              <span className="text-white/70">{formatDuration(duration)}</span>
            </span>

            {isCurrentMpv && mpvState.cacheDuration > 0 && (
              <span className="hidden xl:inline text-[10px] font-mono text-white/50 ml-1">
                +{Math.round(mpvState.cacheDuration)}s
              </span>
            )}
          </div>

          {/* Right ArtPlayer Settings Controls */}
          <div className="flex items-center gap-0.5 sm:gap-1 relative flex-shrink-0">
            {/* Danmaku Quick Toggle + In-Player Settings Popover */}
            <div className="relative flex items-center">
              <button
                type="button"
                onClick={onToggleDanmaku}
                title={
                  danmakuStatus === 'matching'
                    ? '正在匹配弹幕'
                    : hasDanmaku
                      ? danmakuOn
                        ? '关闭弹幕 (D)'
                        : '开启弹幕 (D)'
                      : '点击自动匹配弹幕'
                }
                className={`inline-flex items-center gap-1 h-8 px-2 rounded-lg text-xs font-medium transition-colors ${
                  danmakuStatus === 'matching'
                    ? 'text-cyan-300 bg-cyan-500/20'
                    : danmakuOn
                      ? 'text-brand-400 hover:bg-white/15'
                      : 'text-white/70 hover:text-white hover:bg-white/15'
                }`}
              >
                {danmakuStatus === 'matching' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : danmakuOn ? (
                  <Eye className="w-3.5 h-3.5" />
                ) : (
                  <EyeOff className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">{hasDanmaku ? '弹幕' : '载弹幕'}</span>
              </button>

              {!isLive && (
                <button
                  type="button"
                  onClick={() => setPopover(popover === 'danmaku' ? null : 'danmaku')}
                  title="弹幕设置（字号 / 速度 / 位置 / 透明度 / 屏蔽）"
                  className={`w-7 h-8 rounded-lg flex items-center justify-center transition-colors ${
                    popover === 'danmaku'
                      ? 'bg-white/20 text-brand-400'
                      : 'text-white/70 hover:text-white hover:bg-white/15'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                </button>
              )}

              {popover === 'danmaku' && !isLive && (
                <div className="absolute bottom-10 right-0 w-80 max-h-[72vh] overflow-y-auto p-3.5 rounded-xl bg-gray-950/95 backdrop-blur-md border border-white/15 shadow-2xl z-50 space-y-3 text-xs text-gray-200">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-semibold text-white">弹幕设置</span>
                      {danmakuInfo ? (
                        <span className="text-[10px] font-mono text-brand-400 truncate">
                          {isEmbeddedLive ? dmItems.length : danmakuInfo.renderedCount} 条
                        </span>
                      ) : (
                        <span className="text-[10px] text-gray-400">未加载</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-shrink-0">
                      <button
                        type="button"
                        onClick={resetDanmakuStyle}
                        className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[10px] text-gray-300"
                        title="恢复默认弹幕样式"
                      >
                        重置
                      </button>
                      <button
                        type="button"
                        onClick={onToggleDanmaku}
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold transition-colors ${
                          danmakuOn
                            ? 'bg-brand-500/25 text-brand-300 border border-brand-400/40'
                            : 'bg-white/10 text-gray-300 hover:bg-white/20'
                        }`}
                      >
                        {!hasDanmaku ? '匹配' : danmakuOn ? '已开启' : '已关闭'}
                      </button>
                    </div>
                  </div>

                  {/* Font Size */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-gray-300">字体大小</span>
                      <span className="font-mono tabular-nums text-brand-300">
                        {dmDraft.fontSize}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={22}
                      max={72}
                      step={2}
                      value={dmDraft.fontSize}
                      onChange={(e) => patchDanmaku({ fontSize: Number(e.target.value) })}
                      className="w-full prism-slider"
                    />
                    <div className="grid grid-cols-4 gap-1">
                      {DM_FONT_PRESETS.map((p) => (
                        <button
                          key={p.value}
                          type="button"
                          onClick={() => patchDanmaku({ fontSize: p.value })}
                          className={`py-0.5 rounded text-[10px] border transition-colors ${
                            dmDraft.fontSize === p.value
                              ? 'bg-brand-500/25 border-brand-400/60 text-brand-200 font-semibold'
                              : 'bg-white/5 border-white/10 text-gray-300 hover:bg-white/15'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Scroll Speed (left = slow 20s, right = fast 6s) */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-gray-300">弹幕速度</span>
                      <span className="font-mono tabular-nums text-brand-300">
                        {formatDanmakuSpeedLabel(dmDraft.durationSec)}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={6}
                      max={20}
                      step={0.5}
                      value={Number((26 - dmDraft.durationSec).toFixed(1))}
                      onChange={(e) =>
                        patchDanmaku({
                          durationSec: Number((26 - Number(e.target.value)).toFixed(1)),
                        })
                      }
                      className="w-full prism-slider"
                    />
                    <div className="grid grid-cols-4 gap-1">
                      {DM_SPEED_PRESETS.map((p) => (
                        <button
                          key={p.value}
                          type="button"
                          onClick={() => patchDanmaku({ durationSec: p.value })}
                          className={`py-0.5 rounded text-[10px] border transition-colors ${
                            Math.abs(dmDraft.durationSec - p.value) < 0.3
                              ? 'bg-brand-500/25 border-brand-400/60 text-brand-200 font-semibold'
                              : 'bg-white/5 border-white/10 text-gray-300 hover:bg-white/15'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Display Position */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-gray-300">显示位置</span>
                      <span className="text-[10px] text-gray-400">滚动区域对齐</span>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {DM_POSITION_OPTIONS.map((opt) => {
                        const activePos = (dmDraft.displayPosition || 'top') === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => patchDanmaku({ displayPosition: opt.value })}
                            className={`py-1 rounded-lg text-[11px] border transition-colors ${
                              activePos
                                ? 'bg-brand-500/25 border-brand-400/60 text-brand-200 font-semibold'
                                : 'bg-white/5 border-white/10 text-gray-300 hover:bg-white/15'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Display Area */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-gray-300">显示区域</span>
                      <span className="font-mono tabular-nums text-brand-300">
                        {Math.round(dmDraft.displayArea * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.2}
                      max={1}
                      step={0.05}
                      value={dmDraft.displayArea}
                      onChange={(e) => patchDanmaku({ displayArea: Number(e.target.value) })}
                      className="w-full prism-slider"
                    />
                    <div className="grid grid-cols-4 gap-1">
                      {DM_AREA_PRESETS.map((p) => (
                        <button
                          key={p.value}
                          type="button"
                          onClick={() => patchDanmaku({ displayArea: p.value })}
                          className={`py-0.5 rounded text-[10px] border transition-colors ${
                            Math.abs(dmDraft.displayArea - p.value) < 0.03
                              ? 'bg-brand-500/25 border-brand-400/60 text-brand-200 font-semibold'
                              : 'bg-white/5 border-white/10 text-gray-300 hover:bg-white/15'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Opacity */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-gray-300">不透明度</span>
                      <span className="font-mono tabular-nums text-brand-300">
                        {Math.round(dmDraft.opacity * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={1}
                      step={0.05}
                      value={dmDraft.opacity}
                      onChange={(e) => patchDanmaku({ opacity: Number(e.target.value) })}
                      className="w-full prism-slider"
                    />
                  </div>

                  {/* Outline + Bold */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-gray-300">
                        描边宽度{' '}
                        <span className="font-mono text-brand-300">
                          {dmDraft.outline.toFixed(1)}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => patchDanmaku({ bold: !dmDraft.bold })}
                        className={`px-2 py-0.5 rounded text-[10px] border transition-colors ${
                          dmDraft.bold
                            ? 'bg-brand-500/25 border-brand-400/60 text-brand-200 font-bold'
                            : 'bg-white/5 border-white/10 text-gray-400 hover:bg-white/15'
                        }`}
                      >
                        粗体
                      </button>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={4}
                      step={0.2}
                      value={dmDraft.outline}
                      onChange={(e) => patchDanmaku({ outline: Number(e.target.value) })}
                      className="w-full prism-slider"
                    />
                  </div>

                  {/* Time Shift */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-gray-300">时间偏移</span>
                      <span className="font-mono tabular-nums text-brand-300">
                        {dmDraft.timeShiftSec >= 0
                          ? `+${dmDraft.timeShiftSec.toFixed(1)}s`
                          : `${dmDraft.timeShiftSec.toFixed(1)}s`}
                      </span>
                    </div>
                    <div className="grid grid-cols-7 gap-1">
                      {[-5, -1, -0.5, 0, 0.5, 1, 5].map((delta) => (
                        <button
                          key={delta}
                          type="button"
                          onClick={() =>
                            patchDanmaku({
                              timeShiftSec:
                                delta === 0
                                  ? 0
                                  : Number((dmDraft.timeShiftSec + delta).toFixed(1)),
                            })
                          }
                          className="py-1 rounded bg-white/10 hover:bg-white/20 text-[10px] font-mono text-gray-200"
                        >
                          {delta === 0 ? '0' : delta > 0 ? `+${delta}` : delta}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Block Toggles */}
                  <div className="space-y-1.5 pt-1 border-t border-white/10">
                    <div className="text-[11px] text-gray-300">屏蔽与显示</div>
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          { key: 'blockScroll', label: '屏蔽滚动' },
                          { key: 'blockTop', label: '屏蔽顶部' },
                          { key: 'blockBottom', label: '屏蔽底部' },
                          { key: 'blockColor', label: '仅留白色' },
                          { key: 'traditionalToSimplified', label: '繁转简' },
                        ] as const
                      ).map((item) => {
                        const active = Boolean(dmDraft[item.key]);
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => patchDanmaku({ [item.key]: !active })}
                            className={`px-2 py-1 rounded-lg text-[10px] border transition-colors ${
                              active
                                ? 'bg-brand-500/25 border-brand-400/60 text-brand-200 font-semibold'
                                : 'bg-white/5 border-white/10 text-gray-300 hover:bg-white/15'
                            }`}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Font Family */}
                  <div className="space-y-1 pt-1 border-t border-white/10">
                    <label className="block text-[11px] text-gray-300">字体名称</label>
                    <input
                      type="text"
                      value={dmDraft.fontName}
                      onChange={(e) => patchDanmaku({ fontName: e.target.value })}
                      placeholder="Noto Sans CJK SC"
                      className="w-full px-2.5 py-1.5 rounded-lg text-[11px] bg-white/10 border border-white/15 text-white placeholder-gray-500 focus:outline-none focus:ring-1 focus:ring-brand-400"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Quality Selector */}
            {qualities.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setPopover(popover === 'quality' ? null : 'quality')}
                  className={`inline-flex items-center gap-1 h-8 px-2 rounded-lg text-xs font-medium transition-colors ${
                    popover === 'quality'
                      ? 'bg-white/20 text-brand-400'
                      : 'text-white/90 hover:bg-white/15'
                  }`}
                  title="切换清晰度"
                >
                  <Layers className="w-3.5 h-3.5 sm:hidden" />
                  <span>{activeQuality || '原画'}</span>
                </button>
                {popover === 'quality' && (
                  <div className="absolute bottom-10 right-0 min-w-[110px] py-1 rounded-xl bg-gray-950/95 backdrop-blur-md border border-white/15 shadow-2xl z-50">
                    <div className="px-3 py-1 text-[10px] font-semibold text-gray-400 border-b border-white/10">
                      清晰度
                    </div>
                    {qualities.map((q) => (
                      <button
                        key={q.name}
                        type="button"
                        onClick={() => {
                          setPopover(null);
                          if (q.name !== activeQuality) onSelectQuality(q.name);
                        }}
                        className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 hover:bg-white/10 transition-colors ${
                          q.name === activeQuality ? 'text-brand-400 font-semibold' : 'text-gray-200'
                        }`}
                      >
                        <span>{q.name}</span>
                        {q.name === activeQuality && <Check className="w-3 h-3" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Anime4K GLSL Super-Resolution Switcher */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setPopover(popover === 'shader' ? null : 'shader')}
                className={`inline-flex items-center gap-1 h-8 px-2 rounded-lg text-xs font-medium transition-colors ${
                  popover === 'shader'
                    ? 'bg-white/20 text-brand-400'
                    : activeShaderPreset !== 'off'
                      ? 'text-violet-300 bg-violet-500/15 hover:bg-violet-500/25'
                      : 'text-white/85 hover:bg-white/15'
                }`}
                title={
                  activeShaderPreset !== 'off' && activeShaderMeta
                    ? `Anime4K 实时超分: ${activeShaderMeta.name} (${formatShaderScale(activeShaderScale)})`
                    : 'Anime4K 实时超分着色器'
                }
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span className="hidden md:inline">
                  {activeShaderPreset !== 'off' && activeShaderMeta
                    ? activeShaderMeta.shortName
                    : '超分'}
                </span>
              </button>
              {popover === 'shader' && (
                <div className="absolute bottom-10 right-0 w-76 sm:w-80 max-h-[72vh] overflow-y-auto p-3 rounded-xl bg-gray-950/95 backdrop-blur-md border border-white/15 shadow-2xl z-50 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Sparkles className="w-3.5 h-3.5 text-violet-300 flex-shrink-0" />
                      <span className="font-semibold text-white">Anime4K 实时超分</span>
                    </div>
                    {activeShaderPreset !== 'off' ? (
                      <button
                        type="button"
                        onClick={() => void handleApplyShader('off', activeShaderScale)}
                        className="px-2 py-0.5 rounded bg-violet-500/25 hover:bg-violet-500/35 text-[10px] font-semibold text-violet-200 border border-violet-400/40 transition-colors"
                      >
                        关闭超分
                      </button>
                    ) : (
                      <span className="text-[10px] text-gray-400">已关闭</span>
                    )}
                  </div>

                  {/* Target Upscale Multiplier */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-gray-300">超分目标倍率</span>
                      <span className="font-mono text-violet-300">
                        {formatShaderScale(activeShaderScale)}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {SHADER_SCALE_OPTIONS.map((sc) => {
                        const selectedScale = Math.abs(activeShaderScale - sc) < 0.05;
                        return (
                          <button
                            key={sc}
                            type="button"
                            onClick={() => void handleApplyShader(activeShaderPreset, sc)}
                            className={`py-1 rounded-lg text-[11px] font-mono border transition-colors ${
                              selectedScale
                                ? 'bg-violet-500/25 border-violet-400/60 text-violet-200 font-semibold'
                                : 'bg-white/5 border-white/10 text-gray-300 hover:bg-white/15'
                            }`}
                          >
                            {formatShaderScale(sc)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Preset Cards */}
                  <div className="space-y-1 pt-1 border-t border-white/10">
                    {shaderPresets.map((preset) => {
                      const active = preset.id === activeShaderPreset;
                      const badge =
                        preset.category === 'fast'
                          ? { text: '均衡', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/30' }
                          : preset.category === 'hq'
                            ? { text: '独显高画质', cls: 'bg-amber-500/20 text-amber-300 border-amber-400/30' }
                            : null;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setPopover(null);
                            void handleApplyShader(preset.id, activeShaderScale);
                          }}
                          className={`w-full p-2 rounded-lg text-left border transition-colors ${
                            active
                              ? 'bg-violet-500/20 border-violet-400/50 text-white'
                              : 'bg-white/[0.03] border-white/10 text-gray-200 hover:bg-white/10'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span
                                className={`text-xs font-semibold truncate ${
                                  active ? 'text-violet-200' : 'text-white'
                                }`}
                              >
                                {preset.name}
                              </span>
                              {badge && (
                                <span
                                  className={`px-1.5 py-0.2 rounded text-[9px] font-medium border flex-shrink-0 ${badge.cls}`}
                                >
                                  {badge.text}
                                </span>
                              )}
                            </div>
                            {active && <Check className="w-3.5 h-3.5 text-violet-300 flex-shrink-0" />}
                          </div>
                          <div className="mt-0.5 text-[10px] text-gray-400 leading-snug">
                            {preset.description}
                          </div>
                          <div className="mt-0.5 text-[10px] text-violet-300/80">
                            适用：{preset.recommendedFor}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Audio Track Selector */}
            {isCurrentMpv && audioTracks.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setPopover(popover === 'audio' ? null : 'audio')}
                  className={`inline-flex items-center gap-1 h-8 px-2 rounded-lg text-xs font-medium transition-colors ${
                    popover === 'audio'
                      ? 'bg-white/20 text-brand-400'
                      : 'text-white/85 hover:bg-white/15'
                  }`}
                  title="切换音轨"
                >
                  <AudioLines className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">音轨</span>
                </button>
                {popover === 'audio' && (
                  <div className="absolute bottom-10 right-0 w-60 max-h-60 overflow-y-auto py-1 rounded-xl bg-gray-950/95 backdrop-blur-md border border-white/15 shadow-2xl z-50">
                    <div className="px-3 py-1 text-[10px] font-semibold text-gray-400 border-b border-white/10">
                      音轨 ({audioTracks.length})
                    </div>
                    {audioTracks.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          setPopover(null);
                          void api.mpvSetAudioTrack(t.id);
                          showOsd(`音轨: ${t.title || t.lang || `#${t.id}`}`);
                        }}
                        className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 hover:bg-white/10 transition-colors ${
                          t.id === selectedAudioId ? 'text-brand-400 font-semibold' : 'text-gray-200'
                        }`}
                      >
                        <span className="truncate">
                          #{t.id} {t.title || t.lang || '默认音轨'}
                          {t.codec ? ` [${t.codec}]` : ''}
                        </span>
                        {t.id === selectedAudioId && <Check className="w-3 h-3 flex-shrink-0" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Subtitle Track Selector + Local Import + Delay/Scale/Pos (T3.5) */}
            {isCurrentMpv && !isLive && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setPopover(popover === 'subtitle' ? null : 'subtitle')}
                  className={`inline-flex items-center gap-1 h-8 px-2 rounded-lg text-xs font-medium transition-colors ${
                    popover === 'subtitle'
                      ? 'bg-white/20 text-brand-400'
                      : selectedSubId != null
                        ? 'text-brand-400 hover:bg-white/15'
                        : 'text-white/80 hover:bg-white/15'
                  }`}
                  title="对白字幕 / 外挂字幕"
                >
                  <Subtitles className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">字幕</span>
                </button>
                {popover === 'subtitle' && (
                  <div className="absolute bottom-10 right-0 w-72 max-h-80 overflow-y-auto py-1.5 rounded-xl bg-gray-950/95 backdrop-blur-md border border-white/15 shadow-2xl z-50">
                    <div className="px-3 py-1 text-[10px] font-semibold text-gray-400 border-b border-white/10 flex items-center justify-between">
                      <span>对白字幕（与弹幕共存）</span>
                      <button
                        type="button"
                        disabled={pickingLocalSub}
                        onClick={() => void handlePickLocalSubtitle()}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-brand-500/20 text-brand-300 hover:bg-brand-500/30 border border-brand-400/30"
                      >
                        {pickingLocalSub ? (
                          <Loader2 className="w-2.5 h-2.5 animate-spin" />
                        ) : (
                          <FolderOpen className="w-2.5 h-2.5" />
                        )}
                        本地字幕
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPopover(null);
                        void api.mpvSetSubtitleTrack(null);
                        showOsd('字幕: 关闭');
                      }}
                      className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 hover:bg-white/10 ${
                        selectedSubId == null ? 'text-brand-400 font-semibold' : 'text-gray-200'
                      }`}
                    >
                      <span>关闭对白字幕</span>
                      {selectedSubId == null && <Check className="w-3 h-3" />}
                    </button>
                    {sortedSubtitleTracks.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          setPopover(null);
                          void api.mpvSetSubtitleTrack(t.id);
                          showOsd(`字幕: ${t.title || t.lang || `#${t.id}`}`);
                        }}
                        className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-2 hover:bg-white/10 ${
                          t.id === selectedSubId ? 'text-brand-400 font-semibold' : 'text-gray-200'
                        }`}
                      >
                        <span className="truncate">
                          #{t.id} {t.title || t.lang || '字幕'}{' '}
                          {t.external ? '(外挂)' : t.codec ? `[${t.codec}]` : ''}
                        </span>
                        {t.id === selectedSubId && <Check className="w-3 h-3 flex-shrink-0" />}
                      </button>
                    ))}
                    {sortedShareSubtitles.length > 0 && (
                      <>
                        <div className="px-3 py-1 mt-1 text-[10px] font-semibold text-amber-300 border-t border-white/10 flex items-center gap-1">
                          <FileText className="w-3 h-3" />
                          <span>挂载分享内字幕</span>
                        </div>
                        {sortedShareSubtitles.map((sub) => {
                          const matched = currentFileFid && sub.matchedVideoFid === currentFileFid;
                          return (
                            <button
                              key={sub.fid}
                              type="button"
                              disabled={loadingSubFid === sub.fid}
                              onClick={() => {
                                setPopover(null);
                                onLoadShareSubtitle(sub);
                              }}
                              className="w-full px-3 py-1.5 text-left text-[11px] text-gray-200 hover:bg-amber-500/20 flex items-center justify-between gap-2 disabled:opacity-50"
                            >
                              <span className="truncate">
                                {matched ? '★ ' : ''}
                                {sub.name}
                              </span>
                              {loadingSubFid === sub.fid && (
                                <Loader2 className="w-3 h-3 animate-spin flex-shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </>
                    )}
                    {/* Subtitle timing & style controls */}
                    <div className="px-3 pt-2 pb-1 mt-1 border-t border-white/10 space-y-2 text-[10px] text-gray-300">
                      <div className="flex items-center justify-between gap-1">
                        <span>偏移 {subDelay >= 0 ? `+${subDelay.toFixed(1)}s` : `${subDelay.toFixed(1)}s`}</span>
                        <div className="flex items-center gap-1 font-mono">
                          {[-0.5, 0, 0.5].map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() =>
                                void api.mpvSetSubDelay(
                                  d === 0 ? 0 : Number((subDelay + d).toFixed(1))
                                )
                              }
                              className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20"
                            >
                              {d === 0 ? '0' : d > 0 ? `+${d}` : d}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-12">字号 {Math.round(subScale * 100)}%</span>
                        <input
                          type="range"
                          min={0.5}
                          max={2.0}
                          step={0.1}
                          value={subScale}
                          onChange={(e) => void api.mpvSetSubScale(Number(e.target.value))}
                          className="flex-1 prism-slider"
                        />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-12">位置 {Math.round(subPos)}%</span>
                        <input
                          type="range"
                          min={50}
                          max={100}
                          step={2}
                          value={subPos}
                          onChange={(e) => void api.mpvSetSubPos(Number(e.target.value))}
                          className="flex-1 prism-slider"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Skip Intro / Outro Quick Popover (T3.3) */}
            {!isLive && onUpdateSkipConfig && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setPopover(popover === 'skip' ? null : 'skip')}
                  className={`inline-flex items-center gap-1 h-8 px-2 rounded-lg text-xs font-medium transition-colors ${
                    popover === 'skip' ||
                    (skipConfig?.enable &&
                      ((skipConfig.introTime || 0) > 0 || (skipConfig.outroTime || 0) > 0))
                      ? 'text-amber-300 hover:bg-white/15'
                      : 'text-white/75 hover:text-white hover:bg-white/15'
                  }`}
                  title="跳过片头 / 片尾"
                >
                  <Scissors className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">片头尾</span>
                </button>
                {popover === 'skip' && (
                  <div className="absolute bottom-10 right-0 w-64 p-3 rounded-xl bg-gray-950/95 backdrop-blur-md border border-white/15 shadow-2xl z-50 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
                      <span className="font-semibold text-white">跳过片头 / 片尾</span>
                      <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={skipConfig?.enable !== false}
                          onChange={(e) => onUpdateSkipConfig({ enable: e.target.checked })}
                          className="accent-amber-400"
                        />
                        <span>启用</span>
                      </label>
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-amber-300">
                          片头: {formatDuration(skipConfig?.introTime || 0)}
                        </span>
                        <button
                          type="button"
                          disabled={!isCurrentMpv || effectivePos <= 0}
                          onClick={() => {
                            const sec = Math.max(0, Math.round(effectivePos));
                            onUpdateSkipConfig({ enable: true, introTime: sec });
                            showOsd(`已设片头 ${formatDuration(sec)}`);
                          }}
                          className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 hover:bg-amber-500/35 disabled:opacity-40"
                        >
                          设为当前时间
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          min={0}
                          max={600}
                          value={skipConfig?.introTime || 0}
                          onChange={(e) =>
                            onUpdateSkipConfig({
                              introTime: Math.max(0, Math.round(Number(e.target.value) || 0)),
                            })
                          }
                          className="w-20 px-2 py-1 rounded bg-white/10 border border-white/15 font-mono text-[11px]"
                        />
                        <span className="text-[10px] text-gray-400">秒（切集自动跳过）</span>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-sky-300">
                          片尾剩余: {formatDuration(skipConfig?.outroTime || 0)}
                        </span>
                        <button
                          type="button"
                          disabled={!isCurrentMpv || duration <= 0 || effectivePos >= duration}
                          onClick={() => {
                            const rem = Math.max(0, Math.round(duration - effectivePos));
                            onUpdateSkipConfig({ enable: true, outroTime: rem });
                            showOsd(`已设片尾剩余 ${formatDuration(rem)}`);
                          }}
                          className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-200 hover:bg-sky-500/35 disabled:opacity-40"
                        >
                          设为当前剩余
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          min={0}
                          max={600}
                          value={skipConfig?.outroTime || 0}
                          onChange={(e) =>
                            onUpdateSkipConfig({
                              outroTime: Math.max(0, Math.round(Number(e.target.value) || 0)),
                            })
                          }
                          className="w-20 px-2 py-1 rounded bg-white/10 border border-white/15 font-mono text-[11px]"
                        />
                        <span className="text-[10px] text-gray-400">秒（自动连播下集）</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSkipConfig({ introTime: 0, outroTime: 0, enable: false });
                        showOsd('已清除片头片尾设置');
                      }}
                      className="w-full py-1 rounded bg-white/10 hover:bg-white/15 text-[11px] text-gray-300"
                    >
                      重置清除
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Playback Speed */}
            <div className="relative">
              <button
                type="button"
                disabled={!isCurrentMpv}
                onClick={() => setPopover(popover === 'speed' ? null : 'speed')}
                className={`h-8 px-2 rounded-lg text-xs font-mono font-medium disabled:opacity-40 transition-colors ${
                  popover === 'speed' || mpvState.speed !== 1
                    ? 'text-brand-400 hover:bg-white/15'
                    : 'text-white/85 hover:bg-white/15'
                }`}
                title="播放倍速"
              >
                {mpvState.speed === 1 ? '倍速' : `${mpvState.speed}x`}
              </button>
              {popover === 'speed' && (
                <div className="absolute bottom-10 right-0 min-w-[84px] py-1 rounded-xl bg-gray-950/95 backdrop-blur-md border border-white/15 shadow-2xl z-50">
                  {SPEED_OPTIONS.map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => {
                        setPopover(null);
                        void api.mpvSetSpeed(sp);
                        showOsd(`${sp}x 倍速`);
                      }}
                      className={`w-full px-3 py-1.5 text-left text-xs font-mono flex items-center justify-between gap-2 hover:bg-white/10 ${
                        Math.abs(mpvState.speed - sp) < 0.01
                          ? 'text-brand-400 font-semibold'
                          : 'text-gray-200'
                      }`}
                    >
                      <span>{sp}x</span>
                      {Math.abs(mpvState.speed - sp) < 0.01 && <Check className="w-3 h-3" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Web Fullscreen */}
            <button
              type="button"
              onClick={() => {
                onToggleWebFullscreen();
                showOsd(isWebFullscreen ? '退出网页全屏' : '网页全屏');
              }}
              title={isWebFullscreen ? '退出网页全屏 (W)' : '网页全屏 (W)'}
              className={`w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 transition-colors ${
                isWebFullscreen ? 'text-brand-400' : 'text-white/85'
              }`}
            >
              {isWebFullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>

            {/* System Fullscreen */}
            <button
              type="button"
              onClick={() => void toggleSystemFullscreen()}
              title={isFullscreen ? '退出全屏 (F)' : '全屏 (F)'}
              className={`w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/15 transition-colors ${
                isFullscreen ? 'text-brand-400' : 'text-white/85'
              }`}
            >
              {isFullscreen ? (
                <Minimize className="w-4 h-4" />
              ) : (
                <Maximize className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
