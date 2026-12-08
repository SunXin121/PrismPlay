import React from 'react';
import { Film, Play, Radio, Sparkles, Zap } from 'lucide-react';

export type LoadingStyleVariant = 'classic' | 'grid' | 'talisman';

interface LoadingStyleProps {
  style?: LoadingStyleVariant | string;
  message: string;
  subtitle?: string;
  steps?: string[];
  activeStep?: number;
  mode?: 'vod' | 'live';
}

const RUNES = '光影银幕片源剧集播放流媒综艺动漫'.split('');

/**
 * Port of MoonTVPlus initialization loading animation styles (`classic` | `grid` | `talisman`) (T3.4).
 */
export const LoadingStyle: React.FC<LoadingStyleProps> = ({
  style = 'classic',
  message,
  subtitle,
  steps,
  activeStep = 1,
  mode = 'vod',
}) => {
  const variant: LoadingStyleVariant =
    style === 'grid' || style === 'talisman' ? style : 'classic';
  const resolvedSteps =
    steps && steps.length > 0
      ? steps
      : mode === 'live'
        ? ['解析频道', '缓冲流', '就绪']
        : ['解析源', '缓冲首帧', '播放'];
  const idx = Math.min(Math.max(0, activeStep), resolvedSteps.length - 1);

  if (variant === 'grid') {
    const stepIcons =
      mode === 'live'
        ? [<Radio key="0" className="w-4 h-4" />, <Zap key="1" className="w-4 h-4" />, <Play key="2" className="w-4 h-4" />]
        : [<Film key="0" className="w-4 h-4" />, <Sparkles key="1" className="w-4 h-4" />, <Play key="2" className="w-4 h-4" />];
    return (
      <div className="flex flex-col items-center gap-4 text-center select-none">
        <div className="flex items-center gap-2.5">
          {resolvedSteps.map((label, i) => {
            const on = i <= idx;
            const cur = i === idx;
            return (
              <div
                key={label}
                className={`w-20 h-20 rounded-xl border-2 flex flex-col items-center justify-center gap-1.5 transition-all duration-300 ${
                  cur
                    ? 'bg-brand-500/25 border-brand-400 text-brand-200 scale-105 shadow-[0_0_24px_rgb(var(--brand-500)/0.45)] animate-pulse'
                    : on
                      ? 'bg-brand-500/15 border-brand-500/60 text-brand-300'
                      : 'bg-white/5 border-white/15 text-white/40'
                }`}
              >
                {stepIcons[i % stepIcons.length]}
                <span className="text-[11px] font-semibold tracking-tight">{label}</span>
              </div>
            );
          })}
        </div>
        <div className="space-y-1">
          <div className="inline-block px-3.5 py-1 rounded-full bg-white/10 border border-white/15 text-xs font-medium text-white">
            {message}
          </div>
          {subtitle && <p className="text-[11px] text-gray-400">{subtitle}</p>}
        </div>
      </div>
    );
  }

  if (variant === 'talisman') {
    const litCount = Math.round(((idx + 1) / resolvedSteps.length) * RUNES.length);
    return (
      <div className="flex flex-col items-center gap-4 text-center select-none">
        <div className="relative w-32 h-32 flex items-center justify-center">
          <div className="absolute inset-0 rounded-full border border-brand-400/35 animate-[spin_10s_linear_infinite]" />
          <div className="absolute inset-2 rounded-full border border-dashed border-brand2-400/45 animate-[spin_7s_linear_infinite_reverse]" />
          <div className="absolute inset-4 rounded-full bg-brand-500/10 blur-md" />
          <svg
            viewBox="0 0 100 100"
            className="absolute inset-3 w-[calc(100%-1.5rem)] h-[calc(100%-1.5rem)] stroke-brand-400/55 fill-none animate-[spin_14s_linear_infinite]"
            strokeWidth="1.2"
          >
            <polygon points="50,7 88,72 12,72" />
            <polygon points="50,93 12,28 88,28" />
          </svg>
          {RUNES.map((ch, i) => {
            const angle = (i / RUNES.length) * Math.PI * 2 - Math.PI / 2;
            const r = 54;
            const x = 64 + Math.cos(angle) * r;
            const y = 64 + Math.sin(angle) * r;
            const lit = i < litCount;
            return (
              <span
                key={`${ch}-${i}`}
                style={{ left: `${x}px`, top: `${y}px` }}
                className={`absolute -translate-x-1/2 -translate-y-1/2 text-[9px] font-bold transition-colors ${
                  lit ? 'text-brand-300 drop-shadow-[0_0_6px_rgb(var(--brand-400)/0.9)]' : 'text-white/25'
                }`}
              >
                {ch}
              </span>
            );
          })}
          <div className="relative z-10 w-10 h-10 rounded-full bg-brand-500/20 border border-brand-300/50 flex items-center justify-center text-brand-200 shadow-lg">
            {mode === 'live' ? (
              <Radio className="w-5 h-5 animate-pulse" />
            ) : (
              <Sparkles className="w-5 h-5 animate-pulse" />
            )}
          </div>
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-brand-100 tracking-wide">{message}</p>
          {subtitle && <p className="text-[11px] text-gray-400">{subtitle}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="text-center space-y-3 select-none">
      <div className="mx-auto w-12 h-12 rounded-full border-[3px] border-brand-500/30 border-t-brand-500 animate-spin" />
      <div className="space-y-1">
        <p className="text-sm font-medium text-white">{message}</p>
        {subtitle && <p className="text-xs text-gray-400">{subtitle}</p>}
      </div>
    </div>
  );
};
