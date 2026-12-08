import React, { useEffect, useRef, useState } from 'react';

interface VirtualScrollableGridProps {
  children: React.ReactNode[];
  gridClassName: string;
  /** Extra rows kept mounted above/below viewport */
  overscanRows?: number;
  /** Only activate virtualization when item count exceeds threshold */
  virtualizeThreshold?: number;
  mobileColumns?: number;
  minItemWidth?: number;
}

const DEFAULT_ROW_HEIGHT = 290;
const MAX_MEASURE_ITEMS = 16;

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

/**
 * Window-scrolled responsive virtual grid (modeled after MoonTVPlus VirtualScrollableGrid, T2.6).
 * Auto-measures live Tailwind grid columns & row height so thousands of search results scroll at 60fps.
 */
export const VirtualScrollableGrid: React.FC<VirtualScrollableGridProps> = ({
  children,
  gridClassName,
  overscanRows = 3,
  virtualizeThreshold = 42,
  mobileColumns = 2,
  minItemWidth = 172,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);
  const countRef = useRef(children.length);
  countRef.current = children.length;

  const shouldVirtualize = children.length > virtualizeThreshold;

  const [metrics, setMetrics] = useState({
    columns: Math.max(1, mobileColumns),
    rowHeight: DEFAULT_ROW_HEIGHT,
  });
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;

  const [range, setRange] = useState({ startRow: 0, endRow: 10 });

  useEffect(() => {
    if (!shouldVirtualize || typeof window === 'undefined') return;

    const measureLayout = () => {
      const total = countRef.current;
      let columns = mobileColumns;
      let rowHeight = DEFAULT_ROW_HEIGHT;

      const mg = measureRef.current;
      const items = mg
        ? Array.from(mg.querySelectorAll<HTMLElement>('[data-vgrid-measure]'))
        : [];
      if (items.length > 0) {
        const firstTop = items[0].offsetTop;
        let cols = 0;
        let secondTop: number | null = null;
        for (const el of items) {
          if (Math.abs(el.offsetTop - firstTop) <= 1.5) {
            cols += 1;
          } else {
            secondTop = el.offsetTop;
            break;
          }
        }
        if (cols > 0) columns = cols;
        const gap = mg ? Number.parseFloat(window.getComputedStyle(mg).rowGap || '16') || 16 : 16;
        const h = items[0].getBoundingClientRect().height;
        if (secondTop != null && secondTop > firstTop) {
          rowHeight = Math.max(120, Math.round(secondTop - firstTop));
        } else if (h > 0) {
          rowHeight = Math.max(120, Math.round(h + gap));
        }
      } else if (containerRef.current) {
        columns = Math.max(
          mobileColumns,
          Math.floor(containerRef.current.clientWidth / minItemWidth)
        );
      }

      const nextMetrics = { columns: Math.max(1, columns), rowHeight };
      metricsRef.current = nextMetrics;
      setMetrics((prev) =>
        prev.columns === nextMetrics.columns && prev.rowHeight === nextMetrics.rowHeight
          ? prev
          : nextMetrics
      );

      updateRange(nextMetrics, total);
    };

    const updateRange = (m: { columns: number; rowHeight: number }, total: number) => {
      const totalRows = Math.ceil(total / m.columns);
      if (totalRows <= 0) {
        setRange({ startRow: 0, endRow: 0 });
        return;
      }
      const el = containerRef.current;
      if (!el) return;
      const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
      const topOffset = el.getBoundingClientRect().top + scrollTop;
      const startRow = clamp(
        Math.floor((scrollTop - topOffset) / m.rowHeight) - overscanRows,
        0,
        Math.max(0, totalRows - 1)
      );
      const endRow = clamp(
        Math.ceil((scrollTop + window.innerHeight - topOffset) / m.rowHeight) + overscanRows,
        startRow,
        Math.max(0, totalRows - 1)
      );
      setRange((prev) =>
        prev.startRow === startRow && prev.endRow === endRow ? prev : { startRow, endRow }
      );
    };

    const schedule = (remeasure: boolean) => {
      if (rafRef.current != null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        if (remeasure) measureLayout();
        else updateRange(metricsRef.current, countRef.current);
      });
    };

    measureLayout();

    const onScroll = () => schedule(false);
    const onResize = () => schedule(true);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && containerRef.current) {
      ro = new ResizeObserver(() => schedule(true));
      ro.observe(containerRef.current);
    }

    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
      if (rafRef.current != null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [shouldVirtualize, children.length, mobileColumns, minItemWidth, overscanRows]);

  if (!shouldVirtualize) {
    return <div className={gridClassName}>{children}</div>;
  }

  const totalRows = Math.ceil(children.length / metrics.columns);
  const startRow = clamp(range.startRow, 0, Math.max(0, totalRows - 1));
  const endRow = clamp(range.endRow, startRow, Math.max(0, totalRows - 1));
  const startIdx = startRow * metrics.columns;
  const endIdx = Math.min(children.length, (endRow + 1) * metrics.columns);
  const topSpacer = startRow * metrics.rowHeight;
  const bottomSpacer = Math.max(0, (totalRows - 1 - endRow) * metrics.rowHeight);

  return (
    <div ref={containerRef} className="relative w-full">
      {/* Hidden lightweight row-sizer matching the exact Tailwind responsive columns */}
      <div
        ref={measureRef}
        aria-hidden="true"
        className={`${gridClassName} pointer-events-none invisible absolute top-0 left-0 right-0 -z-10`}
      >
        {Array.from({ length: Math.min(MAX_MEASURE_ITEMS, children.length) }).map((_, i) => (
          <div key={i} data-vgrid-measure="">
            <div className="aspect-[2/3] w-full rounded-xl" />
            <div className="mt-2 h-5 w-3/4" />
          </div>
        ))}
      </div>

      {topSpacer > 0 && <div style={{ height: topSpacer }} />}
      <div className={gridClassName}>{children.slice(startIdx, endIdx)}</div>
      {bottomSpacer > 0 && <div style={{ height: bottomSpacer }} />}
    </div>
  );
};
