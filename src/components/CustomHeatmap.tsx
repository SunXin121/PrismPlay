import React, { useId, useMemo, useState } from 'react';
import { formatDuration } from '@/lib/format';
import type { DanmakuHeatmapData } from '@/types';

interface CustomHeatmapProps {
  heatmap: DanmakuHeatmapData | null;
  duration: number;
  currentTime: number;
  enabled: boolean;
  onSeek?: (timeSec: number) => void;
  className?: string;
}

/**
 * SVG smooth-curve danmaku density heatmap displayed directly above the progress bar (T3.7).
 * Clears immediately when `heatmap` resets on episode change.
 */
const CustomHeatmapInner: React.FC<CustomHeatmapProps> = ({
  heatmap,
  duration,
  currentTime,
  enabled,
  onSeek,
  className = '',
}) => {
  const uid = useId().replace(/:/g, '');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const buckets = heatmap?.buckets ?? [];
  const rawCounts = heatmap?.rawCounts ?? [];
  const effectiveDuration = duration > 1 ? duration : heatmap?.durationSec ?? 0;

  const { areaPath, linePath } = useMemo(() => {
    const n = buckets.length;
    if (n < 2) return { areaPath: '', linePath: '' };
    const w = 1000;
    const h = 28;
    const pts: Array<[number, number]> = buckets.map((v, i) => {
      const clamped = Math.max(0, Math.min(1, v));
      const x = (i / (n - 1)) * w;
      const y = h - (clamped > 0 ? Math.max(1.5, clamped * (h - 2)) : 0);
      return [x, y];
    });
    let dLine = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      const cx = ((x0 + x1) / 2).toFixed(1);
      dLine += ` Q ${x0.toFixed(1)} ${y0.toFixed(1)}, ${cx} ${((y0 + y1) / 2).toFixed(1)}`;
    }
    const last = pts[pts.length - 1];
    dLine += ` L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
    const dArea = `${dLine} L ${w} ${h} L 0 ${h} Z`;
    return { areaPath: dArea, linePath: dLine };
  }, [buckets]);

  if (!enabled || !heatmap || heatmap.maxCount === 0 || buckets.length < 2) {
    return null;
  }

  const playedPct =
    effectiveDuration > 0 ? Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100)) : 0;

  const handlePointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const idx = Math.min(buckets.length - 1, Math.floor(ratio * buckets.length));
    setHoverIdx(idx);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onSeek || effectiveDuration <= 0) return;
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(ratio * effectiveDuration);
  };

  const hoverDensity = hoverIdx != null ? buckets[hoverIdx] ?? 0 : 0;
  const hoverCount = hoverIdx != null ? rawCounts[hoverIdx] ?? 0 : 0;
  const hoverRatio = hoverIdx != null ? (hoverIdx + 0.5) / buckets.length : 0;
  const hoverLabel =
    hoverDensity >= 0.8 ? '高能' : hoverDensity >= 0.5 ? '密集' : hoverDensity >= 0.2 ? '适中' : '平稳';

  return (
    <div
      onMouseMove={handlePointerMove}
      onMouseLeave={() => setHoverIdx(null)}
      onClick={handleClick}
      className={`relative w-full h-7 select-none cursor-pointer group/hm ${className}`}
      title="弹幕热力图（点击可跳转）"
    >
      <svg
        viewBox="0 0 1000 28"
        preserveAspectRatio="none"
        className="w-full h-full block overflow-visible opacity-75 group-hover/hm:opacity-100 transition-opacity"
      >
        <defs>
          <clipPath id={`hm-played-${uid}`}>
            <rect x="0" y="0" width={(playedPct * 10).toFixed(1)} height="28" />
          </clipPath>
          <clipPath id={`hm-rest-${uid}`}>
            <rect
              x={(playedPct * 10).toFixed(1)}
              y="0"
              width={(1000 - playedPct * 10).toFixed(1)}
              height="28"
            />
          </clipPath>
          <linearGradient id={`hm-grad-played-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: 'rgb(var(--brand-500))', stopOpacity: 0.72 }} />
            <stop offset="100%" style={{ stopColor: 'rgb(var(--brand-500))', stopOpacity: 0.12 }} />
          </linearGradient>
          <linearGradient id={`hm-grad-rest-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(255,255,255,0.45)" />
            <stop offset="100%" stopColor="rgba(255,255,255,0.06)" />
          </linearGradient>
        </defs>

        <path d={areaPath} fill={`url(#hm-grad-rest-${uid})`} clipPath={`url(#hm-rest-${uid})`} />
        <path
          d={linePath}
          fill="none"
          stroke="rgba(255,255,255,0.45)"
          strokeWidth="1.2"
          clipPath={`url(#hm-rest-${uid})`}
        />
        <path
          d={areaPath}
          fill={`url(#hm-grad-played-${uid})`}
          clipPath={`url(#hm-played-${uid})`}
        />
        <path
          d={linePath}
          fill="none"
          style={{ stroke: 'rgb(var(--brand-400))', strokeOpacity: 0.9 }}
          strokeWidth="1.5"
          clipPath={`url(#hm-played-${uid})`}
        />
      </svg>

      {hoverIdx != null && effectiveDuration > 0 && (
        <div
          className="absolute -top-6 -translate-x-1/2 px-2 py-0.5 rounded bg-black/85 border border-white/15 text-[10px] font-mono text-white whitespace-nowrap pointer-events-none shadow"
          style={{ left: `${Math.min(92, Math.max(8, hoverRatio * 100))}%` }}
        >
          {formatDuration(hoverRatio * effectiveDuration)} · {hoverLabel}
          {hoverCount > 0 ? ` (${hoverCount}条)` : ''}
        </div>
      )}
    </div>
  );
};

export const CustomHeatmap = React.memo(CustomHeatmapInner);
