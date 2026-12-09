import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { DanmakuRenderItem, DanmakuSettings } from '@/types';

const FIXED_DURATION_SEC = 4.2;
// Cap continuous danmaku redraws around 60fps: hits every vsync on 60Hz, every 2nd on 120Hz,
// and every 3rd (~55fps) on 165Hz displays to cut WebKitGTK DMA-BUF swaps by ~3x.
const MIN_FRAME_INTERVAL_MS = 15.5;
// Strictly bounded active-only sprite cache: rasterizes stroked CJK glyphs once upon screen entry
// and blits via GPU `drawImage` across the remaining ~700 frames, recycling slots on screen exit.
const MAX_SPRITE_SLOTS = 224;
const MAX_SPRITE_POOL_BYTES = 8 * 1024 * 1024; // 8 MiB hard RGBA cap

interface ActiveSpriteSlot {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  w: number;
  h: number;
  padX: number;
  padY: number;
  bytes: number;
  lastFrame: number;
}

interface PlacedDanmaku {
  id: number;
  start: number;
  end: number;
  mode: 1 | 4 | 5;
  y: number;
  xStart: number;
  speed: number;
  text: string;
  colorHex: string;
  darkText: boolean;
}

interface LayoutResult {
  placed: PlacedDanmaku[];
  prefixMaxEnd: Float64Array;
  scaledFont: number;
  lineHeight: number;
  bandTop: number;
  bandHeight: number;
}

interface DanmakuCanvasProps {
  items: DanmakuRenderItem[];
  visible: boolean;
  timePos: number;
  seekPreviewSec?: number | null;
  paused: boolean;
  speed: number;
  settings: DanmakuSettings;
  episodeKey?: string | number | null;
}

const COLOR_HEX_CACHE = new Map<number, string>();

function rgbToHex(rgb: number): string {
  const c = rgb & 0xffffff;
  if (c === 0xffffff) return '#ffffff';
  if (c === 0x000000) return '#000000';
  let hex = COLOR_HEX_CACHE.get(c);
  if (!hex) {
    hex = `#${c.toString(16).padStart(6, '0')}`;
    if (COLOR_HEX_CACHE.size > 512) {
      COLOR_HEX_CACHE.clear();
    }
    COLOR_HEX_CACHE.set(c, hex);
  }
  return hex;
}

function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      units += code >= 65 && code <= 90 ? 0.64 : 0.54;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // Surrogate pair (emoji)
      units += 1.15;
      i++;
    } else {
      units += 1.03;
    }
  }
  return Math.max(fontSize, units * fontSize);
}

function isDarkRgb(rgb: number): boolean {
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return 0.299 * r + 0.587 * g + 0.114 * b < 34;
}

function buildFontFamily(fontName: string): string {
  const clean = (fontName || '').trim().replace(/"/g, '');
  const fallback = '"Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", "WenQuanYi Micro Hei", sans-serif';
  return clean ? `"${clean}", ${fallback}` : fallback;
}

function upperBoundStart(placed: PlacedDanmaku[], t: number): number {
  let lo = 0;
  let hi = placed.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (placed[mid].start <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function layoutDanmaku(
  items: DanmakuRenderItem[],
  width: number,
  height: number,
  cfg: Pick<
    DanmakuSettings,
    | 'fontSize'
    | 'durationSec'
    | 'displayArea'
    | 'displayPosition'
    | 'timeShiftSec'
    | 'blockScroll'
    | 'blockTop'
    | 'blockBottom'
    | 'blockColor'
  >
): LayoutResult {
  if (width < 40 || height < 40 || items.length === 0) {
    return {
      placed: [],
      prefixMaxEnd: new Float64Array(0),
      scaledFont: 24,
      lineHeight: 30,
      bandTop: 0,
      bandHeight: 0,
    };
  }

  const baseFont = Math.max(18, Math.min(96, cfg.fontSize || 40));
  // Scale proportionally from 1080p reference height while staying readable in compact windows
  const scaledFont = Math.max(13, Math.round(baseFont * (height / 1080) * 2) / 2);
  const lineHeight = Math.round(scaledFont * 1.28);
  const scrollDur = Math.max(4, Math.min(24, cfg.durationSec || 12));
  const displayArea = Math.max(0.15, Math.min(1, cfg.displayArea || 0.55));
  const position = (cfg.displayPosition || 'top').trim().toLowerCase();
  const shift = Number.isFinite(cfg.timeShiftSec) ? cfg.timeShiftSec : 0;

  const topMargin = Math.max(10, Math.round(height * 0.02));
  const bottomMargin = Math.max(24, Math.round(height * 0.05));
  const fullH = Math.max(lineHeight * 2, height - topMargin - bottomMargin);
  const usableH = fullH * displayArea;
  const scrollRows = Math.max(2, Math.floor(usableH / lineHeight));
  const blockH = scrollRows * lineHeight;

  let scrollStartY = topMargin;
  if (position === 'middle' || position === 'center') {
    scrollStartY = topMargin + Math.max(0, Math.round((fullH - blockH) / 2));
  } else if (position === 'bottom') {
    scrollStartY = Math.max(topMargin, Math.round(height - bottomMargin - blockH));
  }

  const fixedRows = Math.max(2, Math.floor((height * 0.42) / lineHeight));
  const scrollTrackFreeAt = new Float64Array(scrollRows);
  const topTrackFreeAt = new Float64Array(fixedRows);
  const bottomTrackFreeAt = new Float64Array(fixedRows);

  // Uniform pixel velocity for ALL scrolling danmaku so adjacent lines glide together smoothly
  const refSpan = width + scaledFont * 6;
  const pxPerSec = refSpan / scrollDur;
  const gapPx = scaledFont * 1.15;

  const placed: PlacedDanmaku[] = [];
  let minY = height;
  let maxY = 0;

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const start = it.t + shift;
    if (!Number.isFinite(start) || start < 0) continue;

    const rawMode = it.m;
    if (rawMode === 4 && cfg.blockBottom) continue;
    if (rawMode === 5 && cfg.blockTop) continue;
    if (rawMode !== 4 && rawMode !== 5 && cfg.blockScroll) continue;

    const rgb = it.c & 0xffffff;
    if (cfg.blockColor && rgb !== 0xffffff) continue;

    if (rawMode === 5) {
      let row = -1;
      for (let r = 0; r < fixedRows; r++) {
        if (start >= topTrackFreeAt[r]) {
          row = r;
          break;
        }
      }
      if (row < 0) continue;
      const end = start + FIXED_DURATION_SEC;
      topTrackFreeAt[row] = end;
      const y = topMargin + row * lineHeight + lineHeight / 2;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      placed.push({
        id: i,
        start,
        end,
        mode: 5,
        y,
        xStart: width / 2,
        speed: 0,
        text: it.s,
        colorHex: rgbToHex(rgb),
        darkText: isDarkRgb(rgb),
      });
    } else if (rawMode === 4) {
      let row = -1;
      for (let r = 0; r < fixedRows; r++) {
        if (start >= bottomTrackFreeAt[r]) {
          row = r;
          break;
        }
      }
      if (row < 0) continue;
      const end = start + FIXED_DURATION_SEC;
      bottomTrackFreeAt[row] = end;
      const y = height - bottomMargin - row * lineHeight - lineHeight / 2;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      placed.push({
        id: i,
        start,
        end,
        mode: 4,
        y,
        xStart: width / 2,
        speed: 0,
        text: it.s,
        colorHex: rgbToHex(rgb),
        darkText: isDarkRgb(rgb),
      });
    } else {
      const estW = estimateTextWidth(it.s, scaledFont);
      const tailEnterDur = (estW + gapPx) / pxPerSec;
      let row = -1;
      for (let r = 0; r < scrollRows; r++) {
        if (start >= scrollTrackFreeAt[r]) {
          row = r;
          break;
        }
      }
      if (row < 0) continue;
      scrollTrackFreeAt[row] = start + tailEnterDur;
      // Extra margin ensures wide bold/emoji glyphs fully exit the left edge before culling
      const safeW = estW * 1.2 + scaledFont * 2;
      const end = start + (width + safeW) / pxPerSec;
      const y = scrollStartY + row * lineHeight + lineHeight / 2;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      placed.push({
        id: i,
        start,
        end,
        mode: 1,
        y,
        xStart: width + 4,
        speed: pxPerSec,
        text: it.s,
        colorHex: rgbToHex(rgb),
        darkText: isDarkRgb(rgb),
      });
    }
  }

  const prefixMaxEnd = new Float64Array(placed.length);
  let runningMax = 0;
  for (let i = 0; i < placed.length; i++) {
    if (placed[i].end > runningMax) runningMax = placed[i].end;
    prefixMaxEnd[i] = runningMax;
  }

  if (placed.length === 0) {
    return { placed, prefixMaxEnd, scaledFont, lineHeight, bandTop: 0, bandHeight: 0 };
  }

  // Size the canvas vertically to the actual occupied comment band (e.g. ~25% height when
  // displayArea=0.25 with no bottom comments) so WebKit allocates a smaller RGBA texture.
  const vertPad = Math.ceil(Math.max(lineHeight * 0.7, scaledFont * 0.9) + 14);
  const bandTop = Math.max(0, Math.floor(minY - vertPad));
  const bandBottom = Math.min(height, Math.ceil(maxY + vertPad));
  const bandHeight = Math.max(0, bandBottom - bandTop);

  return { placed, prefixMaxEnd, scaledFont, lineHeight, bandTop, bandHeight };
}

/**
 * Single-canvas direct HTML5 2D danmaku renderer (~60fps throttled).
 * Draws opaque stroke underneath opaque fill onto a tightly-sized canvas element whose opacity
 * is applied once by the compositor (CSS `opacity`), eliminating inner-stroke bleed without
 * creating/destroying per-comment offscreen canvases (which triggers Skia/WKFastMalloc bloat
 * and VRAM spikes on WebKitGTK).
 */
const DanmakuCanvasInner: React.FC<DanmakuCanvasProps> = ({
  items,
  visible,
  timePos,
  seekPreviewSec = null,
  paused,
  speed,
  settings,
  episodeKey,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number; dpr: number }>({
    w: 0,
    h: 0,
    dpr: 1,
  });

  // Track container dimensions + capped HiDPI devicePixelRatio
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const parent = canvas.parentElement;
    if (!parent) return;

    const update = () => {
      const rect = parent.getBoundingClientRect();
      const w = Math.max(0, Math.round(rect.width));
      const h = Math.max(0, Math.round(rect.height));
      const rawDpr = window.devicePixelRatio || 1;
      const dpr = Math.min(rawDpr, w * h > 2_000_000 ? 1.5 : 2);
      setSize((prev) =>
        prev.w === w && prev.h === h && Math.abs(prev.dpr - dpr) < 0.01
          ? prev
          : { w, h, dpr }
      );
    };

    update();
    const ro = new ResizeObserver(update);
    ro.observe(parent);
    window.addEventListener('resize', update, { passive: true });
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  // Pre-compute collision-free track schedule & occupied vertical band
  const layout = useMemo(
    () =>
      layoutDanmaku(items, size.w, size.h, {
        fontSize: settings.fontSize,
        durationSec: settings.durationSec,
        displayArea: settings.displayArea,
        displayPosition: settings.displayPosition,
        timeShiftSec: settings.timeShiftSec,
        blockScroll: settings.blockScroll,
        blockTop: settings.blockTop,
        blockBottom: settings.blockBottom,
        blockColor: settings.blockColor,
      }),
    [
      items,
      size.w,
      size.h,
      settings.fontSize,
      settings.durationSec,
      settings.displayArea,
      settings.displayPosition,
      settings.timeShiftSec,
      settings.blockScroll,
      settings.blockTop,
      settings.blockBottom,
      settings.blockColor,
    ]
  );

  // Compute font/outline style synchronously so drawFrame never observes stale empty fontSpec
  const drawStyle = useMemo(() => {
    const dpr = size.dpr;
    const fontPx = layout.scaledFont * dpr;
    const weight = settings.bold ? 700 : 500;
    const family = buildFontFamily(settings.fontName);
    const rawOutline = Math.max(0, Math.min(5, settings.outline ?? 1.8));
    const outlineCss = rawOutline > 0 ? Math.max(0.75, rawOutline * (size.h / 1080)) : 0;
    const outlinePx = outlineCss * dpr;
    const key = `${dpr}:${layout.scaledFont}:${settings.fontName}:${weight}:${rawOutline.toFixed(2)}:${size.h}`;
    return {
      key,
      fontSpec: `${weight} ${fontPx.toFixed(2)}px ${family}`,
      outlinePx,
      fontPx,
    };
  }, [size.dpr, size.h, layout.scaledFont, settings.bold, settings.fontName, settings.outline]);

  const effectiveOpacity = Math.max(0.05, Math.min(1, settings.opacity ?? 0.82));
  const active = visible && layout.placed.length > 0 && size.w >= 40 && layout.bandHeight >= 16;

  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const styleRef = useRef(drawStyle);
  styleRef.current = drawStyle;

  const sizeRef = useRef(size);
  sizeRef.current = size;

  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const seekPreviewRef = useRef(seekPreviewSec);
  seekPreviewRef.current = seekPreviewSec;

  // Single 2D context + lazy width cache + reusable frame index buffers (zero offscreen canvases)
  const mainCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const ctxStyleKeyRef = useRef('');
  const widthsRef = useRef<Float32Array>(new Float32Array(0));
  const widthsMetaRef = useRef<{ layout: LayoutResult | null; styleKey: string }>({
    layout: null,
    styleKey: '',
  });
  const scrollIdxRef = useRef<number[]>([]);
  const fixedIdxRef = useRef<number[]>([]);
  const dirtyRangeRef = useRef({ top: 0, bottom: 0, hasPixels: false });
  const lastPaintedTimeRef = useRef(Number.NaN);
  const lastFixedSigRef = useRef('');
  const forceRepaintRef = useRef(true);
  const lastFramePerfRef = useRef(0);
  const activeSpritesRef = useRef<Map<number, ActiveSpriteSlot>>(new Map());
  const freeSpritesRef = useRef<Array<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }>>([]);
  const spritePoolBytesRef = useRef(0);
  const spriteMetaRef = useRef<{ layout: LayoutResult | null; styleKey: string }>({
    layout: null,
    styleKey: '',
  });
  const frameSeqRef = useRef(0);

  const releaseAllSprites = () => {
    for (const slot of activeSpritesRef.current.values()) {
      slot.canvas.width = 0;
      slot.canvas.height = 0;
    }
    activeSpritesRef.current.clear();
    for (const free of freeSpritesRef.current) {
      free.canvas.width = 0;
      free.canvas.height = 0;
    }
    freeSpritesRef.current.length = 0;
    spritePoolBytesRef.current = 0;
  };

  // Release canvas GPU/bitmap backing store immediately on unmount
  useEffect(() => {
    const canvas = canvasRef.current;
    return () => {
      releaseAllSprites();
      widthsRef.current = new Float32Array(0);
      scrollIdxRef.current.length = 0;
      fixedIdxRef.current.length = 0;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      mainCtxRef.current = null;
    };
  }, []);

  // Monotonic high-precision playback clock synced to mpv IPC `time-pos`
  const clockRef = useRef({
    anchorTime: timePos || 0,
    anchorPerf: performance.now(),
    lastReportedTime: timePos || 0,
    lastProgressPerf: performance.now(),
    lastDrawnTime: timePos || 0,
    speed: speed > 0 ? speed : 1,
    initialized: false,
  });

  // Reset clock on episode switch
  useEffect(() => {
    const now = performance.now();
    const t = Math.max(0, timePos || 0);
    clockRef.current = {
      anchorTime: t,
      anchorPerf: now,
      lastReportedTime: t,
      lastProgressPerf: now,
      lastDrawnTime: t,
      speed: speed > 0 ? speed : 1,
      initialized: true,
    };
    forceRepaintRef.current = true;
    lastFixedSigRef.current = '';
    lastPaintedTimeRef.current = Number.NaN;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodeKey]);

  // Synchronize playback speed changes continuously
  useEffect(() => {
    const nextSpeed = speed > 0 && Number.isFinite(speed) ? speed : 1;
    const clk = clockRef.current;
    if (Math.abs(clk.speed - nextSpeed) > 0.001) {
      const now = performance.now();
      if (!pausedRef.current) {
        const cur = clk.anchorTime + ((now - clk.anchorPerf) / 1000) * clk.speed;
        clk.anchorTime = Math.max(clk.lastDrawnTime, cur);
        clk.anchorPerf = now;
      }
      clk.speed = nextSpeed;
    }
  }, [speed]);

  // Synchronize pause/resume without jump
  useEffect(() => {
    const clk = clockRef.current;
    const now = performance.now();
    if (paused) {
      const cur = clk.anchorTime + ((now - clk.anchorPerf) / 1000) * clk.speed;
      const frozen = Math.abs(timePos - cur) > 0.45 ? timePos : Math.max(clk.lastDrawnTime, cur);
      clk.anchorTime = frozen;
      clk.lastDrawnTime = frozen;
      clk.anchorPerf = now;
    } else {
      clk.anchorTime = Math.abs(timePos - clk.anchorTime) > 0.4 ? timePos : clk.anchorTime;
      clk.lastDrawnTime = clk.anchorTime;
      clk.anchorPerf = now;
      clk.lastProgressPerf = now;
    }
    forceRepaintRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused]);

  // Synchronize incoming mpv `timePos` ONLY when it actually changes
  useEffect(() => {
    if (!Number.isFinite(timePos)) return;
    const clk = clockRef.current;
    const now = performance.now();
    if (!clk.initialized) {
      clk.anchorTime = timePos;
      clk.anchorPerf = now;
      clk.lastReportedTime = timePos;
      clk.lastProgressPerf = now;
      clk.lastDrawnTime = timePos;
      clk.initialized = true;
      forceRepaintRef.current = true;
      return;
    }

    const deltaReported = timePos - clk.lastReportedTime;
    if (Math.abs(deltaReported) < 0.0005) return;

    clk.lastReportedTime = timePos;
    clk.lastProgressPerf = now;

    if (pausedRef.current) {
      clk.anchorTime = timePos;
      clk.lastDrawnTime = timePos;
      clk.anchorPerf = now;
      forceRepaintRef.current = true;
      return;
    }

    const predicted = clk.anchorTime + ((now - clk.anchorPerf) / 1000) * clk.speed;
    const err = timePos - predicted;

    if (Math.abs(err) > 0.42) {
      // Genuine seek / stream loop / resume after long stall
      clk.anchorTime = timePos;
      clk.lastDrawnTime = timePos;
      clk.anchorPerf = now;
      forceRepaintRef.current = true;
    } else if (Math.abs(err) > 0.04) {
      // Gentle proportional nudge to absorb IPC scheduling jitter with zero backward buzz
      const nudged = predicted + err * 0.18;
      clk.anchorTime = err < 0 ? Math.max(clk.lastDrawnTime, nudged) : nudged;
      clk.anchorPerf = now;
    }
  }, [timePos]);

  // Resize canvas backing store strictly to the occupied danmaku band; shrink to 1x1 when inactive
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const bw = active ? Math.max(1, Math.round(size.w * size.dpr)) : 1;
    const bh = active ? Math.max(1, Math.round(layout.bandHeight * size.dpr)) : 1;
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
      // Resizing clears the buffer and resets 2D context attributes
      ctxStyleKeyRef.current = '';
      dirtyRangeRef.current = { top: 0, bottom: 0, hasPixels: false };
      lastFixedSigRef.current = '';
      lastPaintedTimeRef.current = Number.NaN;
      forceRepaintRef.current = true;
    }
  }, [active, size.w, size.dpr, layout.bandHeight]);

  // Mark dirty when layout/style/visibility/preview changes (opacity is pure CSS)
  useEffect(() => {
    forceRepaintRef.current = true;
  }, [layout, drawStyle.key, visible, seekPreviewSec]);

  // Render helper stored in ref so both rAF and instant settings/seek updates draw identically
  const drawFrameRef = useRef<(now: number, force?: boolean) => void>(() => {});

  drawFrameRef.current = (now: number, force = false) => {
    if (document.hidden) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!mainCtxRef.current) {
      mainCtxRef.current = canvas.getContext('2d', { alpha: true });
      ctxStyleKeyRef.current = '';
    }
    const ctx = mainCtxRef.current;
    if (!ctx) return;

    const mustPaint = force || forceRepaintRef.current;
    const dirty = dirtyRangeRef.current;
    const cw = canvas.width;
    const ch = canvas.height;
    const { w, h, dpr } = sizeRef.current;
    const curLayout = layoutRef.current;
    const { placed, prefixMaxEnd, bandTop, bandHeight } = curLayout;

    if (!visibleRef.current || w < 40 || h < 40 || bandHeight < 16 || placed.length === 0) {
      if (spritePoolBytesRef.current > 0) {
        releaseAllSprites();
      }
      if (dirty.hasPixels) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, cw, ch);
        dirty.top = 0;
        dirty.bottom = 0;
        dirty.hasPixels = false;
      }
      lastFixedSigRef.current = '';
      lastPaintedTimeRef.current = Number.NaN;
      forceRepaintRef.current = false;
      return;
    }

    const clk = clockRef.current;
    let t: number;
    let stalled = false;
    const preview = seekPreviewRef.current;
    if (preview != null && Number.isFinite(preview)) {
      t = preview;
    } else if (pausedRef.current) {
      t = clk.anchorTime;
    } else if (now - clk.lastProgressPerf > 900) {
      // Video appears stalled/buffering: freeze clock & skip redundant GPU swaps
      t = clk.lastDrawnTime;
      clk.anchorTime = t;
      clk.anchorPerf = now;
      stalled = true;
    } else {
      const raw = clk.anchorTime + ((now - clk.anchorPerf) / 1000) * clk.speed;
      // Strictly non-decreasing during continuous forward playback
      t = raw >= clk.lastDrawnTime ? raw : clk.lastDrawnTime;
      clk.lastDrawnTime = t;
    }

    if (stalled && !mustPaint && t === lastPaintedTimeRef.current) {
      return;
    }

    const scrollIdx = scrollIdxRef.current;
    const fixedIdx = fixedIdxRef.current;
    scrollIdx.length = 0;
    fixedIdx.length = 0;

    const hi = upperBoundStart(placed, t);
    if (hi >= 0) {
      for (let i = hi; i >= 0; i--) {
        if (prefixMaxEnd[i] < t) break;
        const item = placed[i];
        if (item.end > t) {
          if (item.mode === 1) scrollIdx.push(i);
          else fixedIdx.push(i);
        }
      }
    }

    // Fast path: nothing on screen — clear at most once, then skip completely on subsequent frames
    if (scrollIdx.length === 0 && fixedIdx.length === 0) {
      if (dirty.hasPixels) {
        const ct = Math.max(0, Math.min(ch, dirty.top));
        const cb = Math.max(ct, Math.min(ch, dirty.bottom));
        if (cb > ct) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, ct, cw, cb - ct);
        }
        dirty.top = 0;
        dirty.bottom = 0;
        dirty.hasPixels = false;
      }
      lastFixedSigRef.current = '';
      lastPaintedTimeRef.current = t;
      forceRepaintRef.current = false;
      return;
    }

    // Fast path: only static top/bottom comments and the exact same set is already on canvas
    let fixedSig = '';
    if (scrollIdx.length === 0) {
      for (let i = fixedIdx.length - 1; i >= 0; i--) {
        fixedSig += i === fixedIdx.length - 1 ? `${fixedIdx[i]}` : `,${fixedIdx[i]}`;
      }
      if (!mustPaint && dirty.hasPixels && fixedSig === lastFixedSigRef.current) {
        lastPaintedTimeRef.current = t;
        return;
      }
    }

    // Clear ONLY the previous frame's dirty vertical slice
    if (dirty.hasPixels) {
      const ct = Math.max(0, Math.min(ch, dirty.top));
      const cb = Math.max(ct, Math.min(ch, dirty.bottom));
      if (cb > ct) {
        ctx.clearRect(0, ct, cw, cb - ct);
      }
    }

    const style = styleRef.current;
    if (ctxStyleKeyRef.current !== style.key) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.font = style.fontSpec;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.miterLimit = 2;
      if (style.outlinePx > 0.2) {
        ctx.lineWidth = style.outlinePx * 2;
      }
      ctxStyleKeyRef.current = style.key;
    }

    // Synchronize lazy text-width cache with current layout & font metrics
    if (widthsMetaRef.current.layout !== curLayout || widthsMetaRef.current.styleKey !== style.key) {
      const nextWidths =
        widthsRef.current.length === placed.length
          ? widthsRef.current
          : new Float32Array(placed.length);
      nextWidths.fill(-1);
      widthsRef.current = nextWidths;
      widthsMetaRef.current = { layout: curLayout, styleKey: style.key };
    }
    const widths = widthsRef.current;

    const getWidth = (idx: number, text: string): number => {
      let tw = widths[idx];
      if (tw < 0) {
        tw = Math.ceil(ctx.measureText(text).width);
        widths[idx] = tw;
      }
      return tw;
    };

    const drawStroke = style.outlinePx > 0.2;
    const strokePad = drawStroke ? Math.ceil(style.outlinePx) + 1 : 0;
    const halfGlyphH = Math.ceil(style.fontPx * 0.72 + style.outlinePx + 4);
    let nextTop = ch;
    let nextBottom = 0;
    let lastStroke = '';
    let lastFill = '';

    // Flush active sprite pool if layout or font/outline style changed
    if (
      spriteMetaRef.current.layout !== curLayout ||
      spriteMetaRef.current.styleKey !== style.key
    ) {
      for (const slot of activeSpritesRef.current.values()) {
        if (freeSpritesRef.current.length < 64) {
          slot.canvas.width = 1;
          slot.canvas.height = 1;
          freeSpritesRef.current.push({ canvas: slot.canvas, ctx: slot.ctx });
        } else {
          slot.canvas.width = 0;
          slot.canvas.height = 0;
        }
      }
      activeSpritesRef.current.clear();
      spritePoolBytesRef.current = 0;
      spriteMetaRef.current = { layout: curLayout, styleKey: style.key };
    }

    const frameSeq = (frameSeqRef.current = (frameSeqRef.current + 1) | 0);
    const activeSprites = activeSpritesRef.current;
    const freeSprites = freeSpritesRef.current;
    const padX = strokePad + 2;
    const padY = halfGlyphH;
    const spriteH = Math.max(4, padY * 2);

    const drawCommentOrSprite = (
      idx: number,
      item: PlacedDanmaku,
      textW: number,
      xDev: number,
      yDev: number
    ) => {
      let slot = activeSprites.get(idx);
      if (!slot && activeSprites.size < MAX_SPRITE_SLOTS && textW > 0 && textW <= 2048) {
        const spriteW = textW + padX * 2;
        const neededBytes = spriteW * spriteH * 4;
        if (spritePoolBytesRef.current + neededBytes <= MAX_SPRITE_POOL_BYTES) {
          let holder = freeSprites.pop();
          if (!holder) {
            const c = document.createElement('canvas');
            const c2d = c.getContext('2d', { alpha: true });
            if (c2d) holder = { canvas: c, ctx: c2d };
          }
          if (holder) {
            const { canvas: sc, ctx: sctx } = holder;
            if (sc.width !== spriteW || sc.height !== spriteH) {
              sc.width = spriteW;
              sc.height = spriteH;
            } else {
              sctx.clearRect(0, 0, spriteW, spriteH);
            }
            sctx.font = style.fontSpec;
            sctx.textBaseline = 'middle';
            sctx.textAlign = 'left';
            if (drawStroke) {
              sctx.lineJoin = 'round';
              sctx.lineCap = 'round';
              sctx.miterLimit = 2;
              sctx.lineWidth = style.outlinePx * 2;
              sctx.strokeStyle = item.darkText ? '#ffffff' : '#000000';
              sctx.strokeText(item.text, padX, padY);
            }
            sctx.fillStyle = item.colorHex;
            sctx.fillText(item.text, padX, padY);

            slot = {
              canvas: sc,
              ctx: sctx,
              w: spriteW,
              h: spriteH,
              padX,
              padY,
              bytes: neededBytes,
              lastFrame: frameSeq,
            };
            activeSprites.set(idx, slot);
            spritePoolBytesRef.current += neededBytes;
          }
        }
      }

      if (slot) {
        slot.lastFrame = frameSeq;
        ctx.drawImage(slot.canvas, xDev - slot.padX, yDev - slot.padY);
        return;
      }

      // Graceful direct fallback when pool hits 8 MiB safety ceiling
      if (drawStroke) {
        const sc = item.darkText ? '#ffffff' : '#000000';
        if (sc !== lastStroke) {
          ctx.strokeStyle = sc;
          lastStroke = sc;
        }
        ctx.strokeText(item.text, xDev, yDev);
      }
      if (item.colorHex !== lastFill) {
        ctx.fillStyle = item.colorHex;
        lastFill = item.colorHex;
      }
      ctx.fillText(item.text, xDev, yDev);
    };

    // Layer 1: Scrolling R2L danmaku (drawn in chronological order)
    for (let i = scrollIdx.length - 1; i >= 0; i--) {
      const idx = scrollIdx[i];
      const item = placed[idx];
      const elapsed = t - item.start;
      const xCss = item.xStart - elapsed * item.speed;
      if (xCss > w + 16) continue;
      const xDev = Math.round(xCss * dpr);
      if (xDev - strokePad >= cw) continue;
      const textW = getWidth(idx, item.text);
      if (xDev + textW + strokePad <= 0) continue;

      const yDev = Math.round((item.y - bandTop) * dpr);
      drawCommentOrSprite(idx, item, textW, xDev, yDev);

      const top = yDev - halfGlyphH;
      const bottom = yDev + halfGlyphH;
      if (top < nextTop) nextTop = top;
      if (bottom > nextBottom) nextBottom = bottom;
    }

    // Layer 2: Fixed TOP / BOTTOM danmaku on top
    for (let i = fixedIdx.length - 1; i >= 0; i--) {
      const idx = fixedIdx[i];
      const item = placed[idx];
      const textW = getWidth(idx, item.text);
      const xDev = Math.round((cw - textW) / 2);
      const yDev = Math.round((item.y - bandTop) * dpr);

      drawCommentOrSprite(idx, item, textW, xDev, yDev);

      const top = yDev - halfGlyphH;
      const bottom = yDev + halfGlyphH;
      if (top < nextTop) nextTop = top;
      if (bottom > nextBottom) nextBottom = bottom;
    }

    // Recycle exited danmaku sprite slots immediately so pool bytes stay minimal
    if (activeSprites.size > 0) {
      for (const [k, slot] of activeSprites) {
        if (slot.lastFrame !== frameSeq) {
          activeSprites.delete(k);
          spritePoolBytesRef.current = Math.max(0, spritePoolBytesRef.current - slot.bytes);
          if (freeSprites.length < 64) {
            slot.canvas.width = 1;
            slot.canvas.height = 1;
            freeSprites.push({ canvas: slot.canvas, ctx: slot.ctx });
          } else {
            slot.canvas.width = 0;
            slot.canvas.height = 0;
          }
        }
      }
    }

    if (nextBottom > nextTop) {
      dirty.top = Math.max(0, nextTop);
      dirty.bottom = Math.min(ch, nextBottom);
      dirty.hasPixels = true;
      lastFixedSigRef.current = scrollIdx.length === 0 ? fixedSig : '';
    } else {
      dirty.top = 0;
      dirty.bottom = 0;
      dirty.hasPixels = false;
      lastFixedSigRef.current = '';
    }
    lastPaintedTimeRef.current = t;
    forceRepaintRef.current = false;
  };

  // Repaint cleanly when window/tab returns from background
  useEffect(() => {
    const onVisibility = () => {
      if (!document.hidden) {
        forceRepaintRef.current = true;
        lastFramePerfRef.current = 0;
        if (pausedRef.current || seekPreviewRef.current != null) {
          drawFrameRef.current(performance.now(), true);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Drive ~60fps rAF loop ONLY while visible, active, and playing
  useEffect(() => {
    if (!active) {
      drawFrameRef.current(performance.now(), true);
      return;
    }

    if (paused || seekPreviewSec != null) {
      drawFrameRef.current(performance.now(), true);
      return;
    }

    let rafId = 0;
    lastFramePerfRef.current = 0;
    forceRepaintRef.current = true;
    const tick = (now: number) => {
      if (
        forceRepaintRef.current ||
        lastFramePerfRef.current === 0 ||
        now - lastFramePerfRef.current >= MIN_FRAME_INTERVAL_MS
      ) {
        lastFramePerfRef.current = now;
        drawFrameRef.current(now);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [active, paused, seekPreviewSec != null]);

  // Immediately repaint single static frame on style/seek changes while paused
  useEffect(() => {
    if (paused || seekPreviewSec != null) {
      drawFrameRef.current(performance.now(), true);
    }
  }, [paused, seekPreviewSec, timePos, layout, drawStyle.key, visible]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="absolute left-0 right-0 w-full pointer-events-none z-[5]"
      style={{
        top: active ? `${layout.bandTop}px` : 0,
        height: active ? `${layout.bandHeight}px` : '1px',
        opacity: effectiveOpacity,
        visibility: active ? 'visible' : 'hidden',
      }}
    />
  );
};

export const DanmakuCanvas = React.memo(DanmakuCanvasInner);
