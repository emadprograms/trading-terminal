import React from 'react';
import { RefreshCcw } from 'lucide-react';
import { TradeBadge } from './TradeBadge';
import { CrosshairAlertButton } from './CrosshairAlertButton';
import { ChartAlertCloseButtons } from './ChartAlertCloseButtons';
import type { ChartMarker } from '../lib/TradePlugin';
import { getBadgeScale, FULL_SIZE_BADGE, type BadgeScale } from '../lib/badgeScale';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import type { Timeframe } from '../types';

interface ChartCanvasProps {
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  chartRef: React.RefObject<IChartApi | null>;
  priceSeriesRef: React.RefObject<ISeriesApi<"Candlestick"> | null>;
  /** Ticker displayed by this chart (alerts created with the '+' button target it). */
  ticker: string;
  /** This chart's timeframe: candle-close alerts set with its '+' button use it. */
  timeframe?: Timeframe;
  isDrawingMode: boolean;
  isViewModified: boolean;
  resetView: () => void;
  markers: ChartMarker[];
  onRegisterBadge: (id: string, ref: React.RefObject<HTMLDivElement | null>) => void;
  onCloseTrade?: (id: string) => void;
  /** Position badges: move the stop loss to the entry price. */
  onBreakevenTrade?: (id: string) => void;
  onDragMarker?: (id: string, y: number) => void;
  onDropMarker?: (id: string) => void;
  onHoverMarker?: (id: string | null) => void;
  isHydrated: boolean;
  theme?: 'light' | 'dark' | 'oled';
  /** Not the selected chart: badges become small markers (lines are dimmed by TradePlugin). */
  dimmed?: boolean;
}

export function ChartCanvas({
  chartContainerRef,
  chartRef,
  priceSeriesRef,
  ticker,
  timeframe,
  isDrawingMode,
  isViewModified,
  resetView,
  markers = [],
  onRegisterBadge,
  onCloseTrade,
  onBreakevenTrade,
  onDragMarker,
  onDropMarker,
  onHoverMarker,
  isHydrated,
  theme = 'oled',
  dimmed = false
}: ChartCanvasProps) {
  const measuredBadgeScale = useBadgeScale(chartContainerRef);
  // Not the selected chart: markers only. They are drawn larger when the chart has room for a
  // full-size badge, and stay small when it doesn't.
  const badgeScale = React.useMemo<BadgeScale>(
    () => dimmed
      ? { scale: measuredBadgeScale.scale, compact: true, dimmed: true, largeMarker: !measuredBadgeScale.compact }
      : measuredBadgeScale,
    [dimmed, measuredBadgeScale]
  );
  return (
    <div data-testid="chart-container" ref={chartContainerRef} style={{ flex: 1, position: 'relative', minHeight: 0, minWidth: 0, overflow: 'hidden', cursor: isDrawingMode ? 'crosshair' : 'default' }}>
      
      {!isHydrated && (
        <div style={{ 
          position: 'absolute', 
          inset: 0, 
          backgroundColor: theme === 'light' ? '#cccccc' : 'var(--bg-dark)', 
          zIndex: 10,
          pointerEvents: 'none' 
        }} />
      )}

      {isViewModified && (
        <button 
          className="scroll-to-end-btn"
          onClick={resetView}
          title="Reset View"
        >
          <RefreshCcw size={16} />
        </button>
      )}

      {/* Badges (zIndex 20) would float above the loading overlay (zIndex 10), e.g. showing the previous
          symbol's positions while the chart reloads, so they are hidden until the chart is hydrated.
          They stay mounted (display: contents keeps the chart container as their containing block). */}
      <div
        data-testid="trade-badges"
        style={{ display: 'contents', visibility: isHydrated ? undefined : 'hidden' }}
      >
        {markers.filter(m => m.type !== 'EXECUTION').map((marker) => (
          <BadgeWrapper
            key={marker.id}
            marker={marker}
            onRegister={onRegisterBadge}
            onClose={onCloseTrade ? () => onCloseTrade(marker.id) : undefined}
            onBreakeven={onBreakevenTrade && marker.type === 'POSITION' ? () => onBreakevenTrade(marker.id) : undefined}
            onDragMarker={onDragMarker}
            onDropMarker={onDropMarker}
            onHoverMarker={onHoverMarker}
            badgeScale={badgeScale}
          />
        ))}
      </div>
      
      <ChartAlertCloseButtons chartContainerRef={chartContainerRef} priceSeriesRef={priceSeriesRef} chartRef={chartRef} ticker={ticker} />
      <CrosshairAlertButton chartContainerRef={chartContainerRef} priceSeriesRef={priceSeriesRef} chartRef={chartRef} ticker={ticker} theme={theme} timeframe={timeframe} />
    </div>
  );
}

/** Badge size for this chart: smaller charts get smaller badges (see lib/badgeScale). */
function useBadgeScale(containerRef: React.RefObject<HTMLDivElement | null>): BadgeScale {
  const [badgeScale, setBadgeScale] = React.useState<BadgeScale>(FULL_SIZE_BADGE);
  React.useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = getBadgeScale(el.clientWidth, el.clientHeight);
      setBadgeScale(prev => (prev.scale === next.scale && prev.compact === next.compact ? prev : next));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);
  return badgeScale;
}

// Internal wrapper to manage individual badge refs
function BadgeWrapper({ 
  marker, 
  onRegister, 
  onClose,
  onBreakeven,
  onDragMarker,
  onDropMarker,
  onHoverMarker,
  badgeScale = FULL_SIZE_BADGE
}: { 
  marker: ChartMarker, 
  onRegister: (id: string, ref: React.RefObject<HTMLDivElement | null>) => void,
  onClose?: () => void,
  onBreakeven?: () => void,
  onDragMarker?: (id: string, y: number) => void,
  onDropMarker?: (id: string) => void,
  onHoverMarker?: (id: string | null) => void,
  badgeScale?: BadgeScale
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const isDragging = React.useRef(false);
  const draggedId = React.useRef<string | null>(null);
  
  React.useEffect(() => {
    onRegister(marker.id, ref);
  }, [marker.id, onRegister]);

  const handlePointerDown = (e: React.PointerEvent, suffix?: string) => {
    let targetId = marker.id;
    if (suffix) {
        targetId = marker.id + suffix;
    } else if (!marker.id.endsWith('_SL') && !marker.id.endsWith('_TP') && !marker.workingOrder) {
        return;
    }
    
    if (e.button !== 0) return; // Only left click
    draggedId.current = targetId;
    isDragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.stopPropagation();
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!isDragging.current || !onDragMarker || !draggedId.current) return;
    onDragMarker(draggedId.current, e.clientY);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!isDragging.current) return;
    isDragging.current = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
    if (onDropMarker && draggedId.current) {
        onDropMarker(draggedId.current);
    }
    draggedId.current = null;
  };

  return (
    <TradeBadge 
      marker={marker} 
      badgeRef={ref} 
      onClose={onClose}
      onBreakeven={onBreakeven}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerEnter={() => onHoverMarker?.(marker.id)}
      onPointerLeave={() => onHoverMarker?.(null)}
      cursor={(marker.id.endsWith('_SL') || marker.id.endsWith('_TP') || marker.workingOrder) ? 'ns-resize' : 'default'}
      scale={badgeScale.scale}
      compact={badgeScale.compact}
      dimmed={badgeScale.dimmed}
      largeMarker={badgeScale.largeMarker}
    />
  );
}

