import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Copy,
  Film,
  HardDrive,
  Heart,
  Image as ImageIcon,
  Layers,
  Play,
  Search,
  Star,
  Trash2,
} from 'lucide-react';
import { Z_LAYERS } from '@/lib/zIndex';
import { useApp } from '@/store/appStore';
import type { RateBadgeStyle } from '@/types';

export interface VideoCardContextAction {
  label: string;
  onClick: () => void;
  danger?: boolean;
}

interface VideoCardProps {
  title: string;
  originalTitle?: string;
  posterUrl?: string;
  fallbackPosterUrl?: string;
  /** Use 'high' for visible above-the-fold cards so browsers fetch them eagerly ahead of off-screen rows. */
  priority?: 'high' | 'auto';
  year?: string;
  rating?: number;
  badge?: string;
  subText?: string;
  posterCaption?: string;
  sourceCount?: number;
  sourceNames?: string[];
  newEpisodes?: number;
  isInvalid?: boolean;
  rateBadgeStyle?: RateBadgeStyle;
  progress?: number; // 0-100
  isFavorited?: boolean;
  onToggleFavorite?: (e: React.MouseEvent) => void;
  onClick: () => void;
  onRemove?: (e: React.MouseEvent) => void;
  contextActions?: VideoCardContextAction[];
}

const STAR_PATH =
  'M12 2l2.9 6.3 6.9.7-5.1 4.6 1.4 6.8L12 17.8 5.9 20.4l1.4-6.8L2.2 9l6.9-.7z';

const CONTEXT_CLOSE_EVENT = 'prism:close-card-context-menu';

/**
 * MoonTVPlus-aligned 2:3 vertical poster VideoCard (T2.9):
 * - 3 rating badge styles (`default` / `flag` / `medal`) with hi/mid/lo color tiers
 * - Aggregated source-count badge with high-layer popup (`createPortal`)
 * - Title hover popup (`createPortal`) so adjacent cards or overflow-hidden never clip it
 * - New-episodes red dot/pill & invalid (`已失效`) badge
 * - PC right-click context menu showing original title, copy actions, quick search & favorite
 */
export const VideoCard: React.FC<VideoCardProps> = React.memo(({
  title,
  originalTitle,
  posterUrl,
  fallbackPosterUrl,
  priority = 'auto',
  year,
  rating,
  badge,
  subText,
  posterCaption,
  sourceCount,
  sourceNames,
  newEpisodes,
  isInvalid,
  rateBadgeStyle,
  progress,
  isFavorited,
  onToggleFavorite,
  onClick,
  onRemove,
  contextActions,
}) => {
  const { settings, navigate, showToast } = useApp();
  const [useFallback, setUseFallback] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [titlePopup, setTitlePopup] = useState<{ x: number; y: number; text: string; sub?: string } | null>(
    null
  );
  const titleRef = useRef<HTMLHeadingElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setUseFallback(false);
    setImgError(false);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0 && posterUrl && el.src === posterUrl) {
      setImgLoaded(true);
    } else {
      setImgLoaded(false);
    }
  }, [posterUrl]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener(CONTEXT_CLOSE_EVENT, close);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener(CONTEXT_CLOSE_EVENT, close);
    };
  }, [ctxMenu]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current != null) window.clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const effectiveSrc = useFallback && fallbackPosterUrl ? fallbackPosterUrl : posterUrl;
  const showImg = Boolean(effectiveSrc) && !imgError;

  const styleRaw = rateBadgeStyle || settings.home?.rateBadgeStyle || 'flag';
  const effectiveBadgeStyle: RateBadgeStyle =
    styleRaw === 'default' || styleRaw === 'medal' || styleRaw === 'flag' ? styleRaw : 'flag';

  const hasRating = typeof rating === 'number' && Number.isFinite(rating) && rating > 0;
  const rateText = hasRating ? rating.toFixed(1) : '';
  const rateTier = !hasRating ? 'mid' : rating >= 8.0 ? 'hi' : rating >= 6.0 ? 'mid' : 'lo';
  const hasSourceCount = typeof sourceCount === 'number' && sourceCount > 1;
  const hasNewEps = typeof newEpisodes === 'number' && newEpisodes > 0;

  const showCleanOrig =
    originalTitle && originalTitle.trim() && originalTitle.trim() !== title.trim()
      ? originalTitle.trim()
      : '';

  const openTitlePopup = (anchor: HTMLElement, text: string, sub?: string) => {
    if (hoverTimerRef.current != null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      const rect = anchor.getBoundingClientRect();
      const x = Math.min(Math.max(rect.left + rect.width / 2, 110), window.innerWidth - 110);
      const y = rect.top > 72 ? rect.top - 8 : rect.bottom + 8;
      setTitlePopup({ x, y, text, sub });
    }, 260);
  };

  const closeTitlePopup = () => {
    if (hoverTimerRef.current != null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setTitlePopup(null);
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    closeTitlePopup();
    window.dispatchEvent(new CustomEvent(CONTEXT_CLOSE_EVENT));
    const menuW = 228;
    const menuH = 260;
    const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuW - 10));
    const y = Math.min(e.clientY, Math.max(8, window.innerHeight - menuH - 10));
    setCtxMenu({ x, y });
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`已复制${label}`, 'success');
    } catch {
      showToast('复制失败，请手动复制', 'error');
    }
    setCtxMenu(null);
  };

  const hideRatingOnHover = Boolean(onRemove);

  return (
    <div
      onClick={onClick}
      onContextMenu={handleContextMenu}
      className="group relative flex flex-col cursor-pointer select-none focus:outline-none hover:z-20"
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
    >
      {/* 2:3 Poster Frame */}
      <div
        className={`relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-gray-200 dark:bg-gray-800/90 shadow-sm ring-1 ring-black/5 dark:ring-white/10 transition-[transform,box-shadow] duration-200 group-hover:scale-[1.03] group-hover:shadow-xl ${
          isInvalid
            ? 'grayscale-[55%] opacity-80 group-hover:ring-red-500/50'
            : 'group-hover:ring-brand-500/50'
        }`}
      >
        {showImg ? (
          <>
            {!imgLoaded && (
              <div className="absolute inset-0 animate-pulse bg-gradient-to-br from-gray-200 via-gray-300 to-gray-200 dark:from-gray-800 dark:via-gray-700/80 dark:to-gray-800" />
            )}
            <img
              ref={imgRef}
              src={effectiveSrc}
              alt={title}
              loading={priority === 'high' ? 'eager' : 'lazy'}
              decoding="async"
              fetchPriority={priority === 'high' ? 'high' : 'low'}
              referrerPolicy="no-referrer"
              onLoad={() => setImgLoaded(true)}
              onError={() => {
                if (!useFallback && fallbackPosterUrl && fallbackPosterUrl !== posterUrl) {
                  setUseFallback(true);
                } else {
                  setImgError(true);
                }
              }}
              className={`h-full w-full object-cover transition-[opacity,transform] duration-150 group-hover:scale-105 ${
                imgLoaded ? 'opacity-100' : 'opacity-0'
              }`}
            />
          </>
        ) : (
          <div className="h-full w-full flex flex-col items-center justify-center p-3 text-center bg-gradient-to-br from-brand-950/80 via-gray-900 to-slate-900 text-gray-300">
            <Film className="w-8 h-8 text-brand-400/70 mb-2" />
            <span className="text-xs font-medium line-clamp-3 leading-snug opacity-85">
              {title}
            </span>
          </div>
        )}

        {/* Top-left stack: media badge, source count badge, update red dot, invalid badge */}
        <div className="absolute top-2 left-2 z-20 flex flex-col items-start gap-1 max-w-[calc(100%-48px)]">
          {isInvalid && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-red-600/90 text-white shadow border border-red-300/40">
              <AlertTriangle className="w-2.5 h-2.5" />
              已失效
            </span>
          )}
          {hasSourceCount ? (
            <span
              onMouseEnter={(e) => {
                if (sourceNames && sourceNames.length > 0) {
                  openTitlePopup(
                    e.currentTarget,
                    `聚合 ${sourceCount} 个视频源`,
                    sourceNames.slice(0, 8).join(' · ') +
                      (sourceNames.length > 8 ? ` 等 ${sourceNames.length} 源` : '')
                  );
                }
              }}
              onMouseLeave={closeTitlePopup}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold tracking-wide bg-brand-600/95 text-white shadow border border-brand-300/40"
            >
              <Layers className="w-2.5 h-2.5" />
              {sourceCount} 源
            </span>
          ) : badge ? (
            <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold tracking-wide bg-black/78 text-white border border-white/15 truncate max-w-full">
              {badge}
            </span>
          ) : null}

          {hasNewEps && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-500 text-white shadow-md shadow-rose-500/40">
              <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
              +{newEpisodes}
            </span>
          )}
        </div>

        {/* Top-right rating badge: default / flag / medal */}
        {hasRating && (
          <div className={hideRatingOnHover ? 'transition-opacity group-hover:opacity-0' : ''}>
            {effectiveBadgeStyle === 'flag' ? (
              <div className={`mtv-rate mtv-rate-flag ${rateTier}`}>
                <span className="mtv-rate-stars">
                  {[0, 1, 2].map((i) => (
                    <svg key={i} viewBox="0 0 24 24">
                      <path d={STAR_PATH} />
                    </svg>
                  ))}
                </span>
                {rateText}
              </div>
            ) : effectiveBadgeStyle === 'medal' ? (
              <div className={`mtv-rate mtv-rate-medal ${rateTier}`}>
                <span className="mtv-rate-ribbons">
                  <i className="l" />
                  <i className="r" />
                </span>
                <span className="mtv-rate-disc">
                  <span className="mtv-rate-stars">
                    <span className="srow">
                      <svg viewBox="0 0 24 24">
                        <path d={STAR_PATH} />
                      </svg>
                    </span>
                    <span className="srow">
                      {[0, 1].map((i) => (
                        <svg key={i} viewBox="0 0 24 24">
                          <path d={STAR_PATH} />
                        </svg>
                      ))}
                    </span>
                  </span>
                  {rateText}
                </span>
              </div>
            ) : (
              <span
                className={`absolute top-2 right-2 z-10 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[11px] font-bold shadow border border-white/15 ${
                  rateTier === 'hi'
                    ? 'bg-amber-500/90 text-amber-950'
                    : rateTier === 'mid'
                      ? 'bg-pink-500/90 text-white'
                      : 'bg-slate-600/85 text-slate-100'
                }`}
              >
                <Star className="w-2.5 h-2.5 fill-current" />
                {rateText}
              </span>
            )}
          </div>
        )}

        {/* Hover gradient & emerald play icon */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/78 via-black/20 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center justify-center pointer-events-none z-10">
          <div className="w-11 h-11 rounded-full bg-brand-500/95 text-white shadow-lg shadow-brand-500/30 flex items-center justify-center transform scale-75 group-hover:scale-100 transition-transform duration-300">
            <Play className="w-5 h-5 fill-white ml-0.5" />
          </div>
        </div>

        {/* Bottom-right favorite hover action */}
        {onToggleFavorite && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(e);
            }}
            title={isFavorited ? '取消收藏' : '加入收藏'}
            className={`absolute bottom-2.5 right-2 z-30 p-1.5 rounded-full transition-all duration-200 ${
              isFavorited
                ? 'bg-rose-500/95 text-white opacity-100'
                : 'bg-black/75 text-white/90 opacity-0 group-hover:opacity-100 hover:bg-brand-500'
            }`}
          >
            <Heart className={`w-3.5 h-3.5 ${isFavorited ? 'fill-white' : ''}`} />
          </button>
        )}

        {onRemove && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRemove(e);
            }}
            title="移除记录"
            className="absolute top-2 right-2 z-30 w-6 h-6 rounded-full bg-black/75 hover:bg-red-500 text-white text-xs flex items-center justify-center opacity-0 group-hover:opacity-100 transition-all shadow"
          >
            ×
          </button>
        )}

        {/* Bottom poster caption (anime schedule episode status) OR year / subtext chip */}
        {posterCaption ? (
          <div className="absolute bottom-0 left-0 right-0 z-10 px-2 py-1.5 bg-gradient-to-t from-black/85 via-black/60 to-transparent text-[10px] font-medium text-brand-200 truncate pointer-events-none">
            {posterCaption}
          </div>
        ) : (
          (year || subText) && (
            <div className="absolute bottom-2 left-2 right-9 z-10 flex items-center gap-1.5 pointer-events-none">
              {year && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-black/78 text-gray-100 flex-shrink-0">
                  {year}
                </span>
              )}
              {subText && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-brand-600/95 text-white truncate">
                  {subText}
                </span>
              )}
            </div>
          )
        )}

        {/* Continue watching progress bar */}
        {typeof progress === 'number' && progress > 0 && (
          <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/50 z-20">
            <div
              className="h-full bg-brand-500 transition-all"
              style={{ width: `${Math.min(100, Math.max(2, progress))}%` }}
            />
          </div>
        )}
      </div>

      {/* Title below card with elevated Portal popup on hover */}
      <h3
        ref={titleRef}
        onMouseEnter={(e) => {
          const el = e.currentTarget;
          if (el.scrollWidth > el.clientWidth + 1 || showCleanOrig) {
            openTitlePopup(el, title, showCleanOrig || undefined);
          }
        }}
        onMouseLeave={closeTitlePopup}
        className="mt-2 text-sm font-medium text-gray-800 dark:text-gray-200 group-hover:text-brand-600 dark:group-hover:text-brand-400 transition-colors truncate"
      >
        {title}
      </h3>

      {/* Elevated Tooltip Portal (fixes clipping behind sibling cards / sticky headers) */}
      {titlePopup &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={`fixed ${Z_LAYERS.TOOLTIP} pointer-events-none max-w-xs px-2.5 py-1.5 rounded-lg bg-gray-950/95 text-white text-xs shadow-xl border border-white/15 backdrop-blur-md`}
            style={{
              left: titlePopup.x,
              top: titlePopup.y,
              transform: titlePopup.y < 72 ? 'translateX(-50%)' : 'translate(-50%, -100%)',
            }}
          >
            <div className="font-semibold leading-snug break-words">{titlePopup.text}</div>
            {titlePopup.sub && (
              <div className="text-[10px] text-gray-300 mt-0.5 leading-snug break-words">
                {titlePopup.sub}
              </div>
            )}
          </div>,
          document.body
        )}

      {/* PC Desktop Right-Click Context Menu Portal */}
      {ctxMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            className={`fixed ${Z_LAYERS.CONTEXT_MENU} w-56 rounded-xl bg-white/95 dark:bg-gray-900/95 border border-gray-200 dark:border-gray-700/80 shadow-2xl backdrop-blur-xl py-1.5 text-xs text-gray-800 dark:text-gray-100`}
            style={{ left: ctxMenu.x, top: ctxMenu.y }}
          >
            <div className="px-3 py-1.5 border-b border-gray-200/70 dark:border-gray-800">
              <div className="font-bold leading-snug break-words">{title}</div>
              {showCleanOrig && (
                <div className="text-[10px] text-gray-500 dark:text-gray-400 mt-0.5 break-words">
                  原名：{showCleanOrig}
                </div>
              )}
              {(year || hasRating || hasSourceCount) && (
                <div className="flex flex-wrap gap-1.5 mt-1 text-[10px] text-gray-400">
                  {year && <span>{year}</span>}
                  {hasRating && <span className="text-amber-500">★ {rateText}</span>}
                  {hasSourceCount && <span className="text-brand-500">{sourceCount} 个源</span>}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setCtxMenu(null);
                onClick();
              }}
              className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-brand-500/12 hover:text-brand-600 dark:hover:text-brand-400 text-left"
            >
              <Play className="w-3.5 h-3.5" />
              <span>打开 / 播放</span>
            </button>

            <button
              type="button"
              onClick={() => void copyText(title, '片名')}
              className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-left"
            >
              <Copy className="w-3.5 h-3.5 text-gray-400" />
              <span>复制片名</span>
            </button>

            {showCleanOrig && (
              <button
                type="button"
                onClick={() => void copyText(showCleanOrig, '原名')}
                className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-left"
              >
                <Copy className="w-3.5 h-3.5 text-gray-400" />
                <span>复制原名</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setCtxMenu(null);
                navigate({ name: 'search', query: title, tab: 'sources' });
              }}
              className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-left"
            >
              <Search className="w-3.5 h-3.5 text-brand-500" />
              <span>聚合搜索视频源</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setCtxMenu(null);
                navigate({ name: 'search', query: title, tab: 'pansou' });
              }}
              className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-left"
            >
              <HardDrive className="w-3.5 h-3.5 text-purple-500" />
              <span>PanSou 搜网盘</span>
            </button>

            {onToggleFavorite && (
              <button
                type="button"
                onClick={(e) => {
                  setCtxMenu(null);
                  onToggleFavorite(e);
                }}
                className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-left"
              >
                <Heart
                  className={`w-3.5 h-3.5 ${isFavorited ? 'fill-rose-500 text-rose-500' : 'text-gray-400'}`}
                />
                <span>{isFavorited ? '取消收藏' : '加入收藏'}</span>
              </button>
            )}

            {posterUrl && (
              <button
                type="button"
                onClick={() => void copyText(posterUrl, '海报链接')}
                className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-800 text-left"
              >
                <ImageIcon className="w-3.5 h-3.5 text-gray-400" />
                <span>复制海报地址</span>
              </button>
            )}

            {contextActions?.map((act) => (
              <button
                key={act.label}
                type="button"
                onClick={() => {
                  setCtxMenu(null);
                  act.onClick();
                }}
                className={`w-full flex items-center gap-2 px-3 py-1.5 text-left ${
                  act.danger
                    ? 'text-red-500 hover:bg-red-500/10'
                    : 'hover:bg-gray-100 dark:hover:bg-gray-800'
                }`}
              >
                <span>{act.label}</span>
              </button>
            ))}

            {onRemove && (
              <div className="mt-1 pt-1 border-t border-gray-200/70 dark:border-gray-800">
                <button
                  type="button"
                  onClick={(e) => {
                    setCtxMenu(null);
                    onRemove(e);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-red-500 hover:bg-red-500/10 text-left"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>移除记录</span>
                </button>
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
});
