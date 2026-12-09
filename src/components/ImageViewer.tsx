import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Copy, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useStackedEscape } from '@/components/Modal';
import { Z_LAYERS } from '@/lib/zIndex';
import { useApp } from '@/store/appStore';

export interface ViewerImage {
  src: string;
  thumb?: string;
  caption?: string;
  meta?: string;
}

interface ImageViewerProps {
  images: ViewerImage[];
  index: number | null;
  onClose: () => void;
  onIndexChange: (next: number) => void;
}

/** Full-screen lightbox image viewer with keyboard nav, zoom & thumbnail strip (T2.7). */
export const ImageViewer: React.FC<ImageViewerProps> = ({
  images,
  index,
  onClose,
  onIndexChange,
}) => {
  const { showToast } = useApp();
  const [zoom, setZoom] = useState(1);

  const isOpen = index !== null && index >= 0 && index < images.length;
  const safeIdx = isOpen ? index : 0;
  const current = isOpen ? images[safeIdx] : null;

  useStackedEscape(isOpen, onClose);

  useEffect(() => {
    setZoom(1);
  }, [index]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && images.length > 1) {
        e.preventDefault();
        onIndexChange((safeIdx - 1 + images.length) % images.length);
      } else if (e.key === 'ArrowRight' && images.length > 1) {
        e.preventDefault();
        onIndexChange((safeIdx + 1) % images.length);
      } else if (e.key === '+' || e.key === '=') {
        setZoom((z) => Math.min(3.5, Math.round((z + 0.25) * 100) / 100));
      } else if (e.key === '-') {
        setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100));
      } else if (e.key === '0') {
        setZoom(1);
      }
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [images.length, isOpen, onClose, onIndexChange, safeIdx]);

  if (!isOpen || !current || typeof document === 'undefined') return null;

  return createPortal(
    <div
      onClick={onClose}
      onWheel={(e) => {
        if (e.ctrlKey || e.metaKey || zoom !== 1) {
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.2 : -0.2;
          setZoom((z) => Math.min(3.5, Math.max(0.5, Math.round((z + delta) * 100) / 100)));
        }
      }}
      className={`fixed inset-0 ${Z_LAYERS.LIGHTBOX} bg-black/92 backdrop-blur-md flex flex-col text-white select-none animate-fade-in`}
    >
      {/* Top Toolbar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 bg-gradient-to-b from-black/80 to-transparent"
      >
        <div className="min-w-0 flex items-center gap-3 text-xs">
          <span className="px-2 py-0.5 rounded-full bg-white/15 font-mono tabular-nums">
            {safeIdx + 1} / {images.length}
          </span>
          {current.caption && <span className="font-medium truncate">{current.caption}</span>}
          {current.meta && (
            <span className="text-gray-400 font-mono hidden sm:inline">{current.meta}</span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
            title="缩小 (-)"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-xs font-mono w-11 text-center tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3.5, z + 0.25))}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
            title="放大 (+)"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          {zoom !== 1 && (
            <button
              type="button"
              onClick={() => setZoom(1)}
              className="p-2 rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
              title="重置缩放 (0)"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(current.src);
                showToast('已复制图片链接', 'success');
              } catch {
                showToast('复制失败', 'error');
              }
            }}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
            title="复制原图 URL"
          >
            <Copy className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg bg-white/10 hover:bg-red-500/80 transition-colors ml-1"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Main Image Stage */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center overflow-auto p-4">
        {images.length > 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onIndexChange((safeIdx - 1 + images.length) % images.length);
            }}
            className="absolute left-3 sm:left-5 z-20 w-10 h-10 rounded-full bg-black/55 hover:bg-brand-500 text-white border border-white/20 flex items-center justify-center transition-colors"
            aria-label="上一张"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        <img
          src={current.src}
          alt={current.caption || `Image ${safeIdx + 1}`}
          referrerPolicy="no-referrer"
          onClick={(e) => {
            e.stopPropagation();
            setZoom((z) => (z === 1 ? 1.75 : 1));
          }}
          style={{ transform: `scale(${zoom})` }}
          className="max-h-full max-w-full object-contain rounded-lg shadow-2xl transition-transform duration-200 cursor-zoom-in"
        />

        {images.length > 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onIndexChange((safeIdx + 1) % images.length);
            }}
            className="absolute right-3 sm:right-5 z-20 w-10 h-10 rounded-full bg-black/55 hover:bg-brand-500 text-white border border-white/20 flex items-center justify-center transition-colors"
            aria-label="下一张"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Bottom Thumbnail Strip */}
      {images.length > 1 && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="px-4 py-3 bg-gradient-to-t from-black/85 to-transparent flex items-center justify-start sm:justify-center gap-2 overflow-x-auto scrollbar-hide"
        >
          {images.map((img, i) => (
            <button
              key={`${img.src}-${i}`}
              type="button"
              onClick={() => onIndexChange(i)}
              className={`h-12 w-20 flex-shrink-0 rounded-lg overflow-hidden border-2 transition-all ${
                i === safeIdx
                  ? 'border-brand-400 scale-105 opacity-100'
                  : 'border-transparent opacity-50 hover:opacity-85'
              }`}
            >
              <img
                src={img.thumb || img.src}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body
  );
};
