import React, { useEffect } from 'react';
import { usePriceStore } from '../store/usePriceStore';
import { ChartMarker } from '../lib/TradePlugin';
import { useInstrumentCurrency } from '../hooks/useInstrumentCurrency';
import { formatPnl } from '../lib/accountMetrics';

interface TradeBadgeProps {
  marker: ChartMarker;
  badgeRef: React.RefObject<HTMLDivElement | null>;
  onClose?: () => void;
  /** Position badges: move the stop loss to the entry price. */
  onBreakeven?: () => void;
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>, suffix?: string) => void;
  onPointerMove?: React.PointerEventHandler<HTMLDivElement>;
  onPointerUp?: React.PointerEventHandler<HTMLDivElement>;
  onPointerCancel?: React.PointerEventHandler<HTMLDivElement>;
  onPointerEnter?: React.PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: React.PointerEventHandler<HTMLDivElement>;
  cursor?: string;
  /** Size multiplier from the chart's size (1 = full size). */
  scale?: number;
  /** Chart too small for text: draw only small coloured markers on the lines. */
  compact?: boolean;
  /** Not the selected chart: the compact markers are drawn faint. */
  dimmed?: boolean;
  /** Compact marker on a chart with room: larger marker, scaled with the chart. */
  largeMarker?: boolean;
}

export function TradeBadge({ 
  marker, 
  badgeRef, 
  onClose,
  onBreakeven,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onPointerEnter,
  onPointerLeave,
  cursor,
  scale = 1,
  compact = false,
  dimmed = false,
  largeMarker = false
}: TradeBadgeProps) {
  const px = (n: number) => `${Math.round(n * scale * 10) / 10}px`;
  // Only a position's badge shows a live figure (its P&L). Order, SL and TP badges don't read the
  // price, so they no longer re-render on every tick. Selecting the side's number (not the quote)
  // also skips ticks that only moved the other side.
  const tracksPrice = marker.type === 'POSITION';
  const currentPrice = usePriceStore((state) => {
    if (!tracksPrice) return undefined;
    const quote = state.prices[marker.epic];
    return marker.direction === 'BUY' ? quote?.bid : quote?.ask;
  });
  // The P&L below is price difference x size: in the instrument's currency. The
  // chart showing the badge has already asked for its market details.
  const currency = useInstrumentCurrency(marker.epic);

  const pnl = currentPrice !== undefined 
    ? (marker.direction === 'BUY' ? (currentPrice - marker.price) : (marker.price - currentPrice)) * marker.size
    : 0;

  const isPosition = marker.type === 'POSITION';

  const tvBlue = '#007aff';
  const tvRed = '#ff3b30';
  const tvGreen = '#089981';
  const tvOrange = '#ff9800';

  const isBuy = marker.direction === 'BUY';
  const isSL = marker.label === 'SL' || marker.id.endsWith('_SL');
  const isTP = marker.label === 'TP';
  const isPendingMarket = marker.type === 'ORDER' && marker.label?.startsWith('✓');

  let borderColor = tvBlue;
  let sizeBg = tvBlue;
  let sizeText = '#ffffff';
  let textColor = '#333';
  let closeColor = tvBlue;

  if (isSL) {
     borderColor = tvOrange;
     sizeBg = '#f8f9fa';
     sizeText = tvOrange;
     closeColor = tvOrange;
     textColor = tvOrange;
  } else if (isTP) {
     borderColor = tvGreen;
     sizeBg = '#f8f9fa';
     sizeText = tvGreen;
     closeColor = tvGreen;
     textColor = tvGreen;
  } else if (isPosition || marker.type === 'ORDER') {
     borderColor = isBuy ? tvBlue : tvRed;
     sizeBg = isBuy ? tvBlue : tvRed;
     closeColor = isBuy ? tvBlue : tvRed;
     textColor = isPosition ? (pnl >= 0 ? tvGreen : tvRed) : (isBuy ? tvBlue : tvRed);
  } else {
     borderColor = tvOrange;
     sizeBg = '#f8f9fa';
     sizeText = tvOrange;
     closeColor = tvOrange;
     textColor = tvOrange;
  }

  let valueText = marker.label || 'ORDER';
  if (isPosition) {
     valueText = formatPnl(pnl, currency, 'code');
  } else if (marker.parentPrice !== undefined) {
     const isSlBuy = marker.direction === 'BUY';
     const hitPnl = (marker.price - marker.parentPrice) * marker.size * (isSlBuy ? -1 : 1);
     valueText = formatPnl(hitPnl, currency, 'code');
  }

  if (compact) {
    // No room for text: a small marker in the line's colour. It keeps the same pointer handlers,
    // so SL/TP can still be dragged and a position's SL/TP can still be pulled out of it.
    const dot = (color: string, dashed: boolean): React.CSSProperties => ({
      width: largeMarker ? px(30) : '12px',
      height: largeMarker ? px(14) : '7px',
      borderRadius: '2px',
      boxSizing: 'border-box',
      background: dashed ? '#ffffff' : color,
      border: dashed ? `1px dashed ${color}` : `1px solid ${color}`,
      boxShadow: dimmed ? 'none' : '0 1px 2px rgba(0,0,0,0.15)',
    });
    return (
      <div
        ref={badgeRef}
        data-compact="true"
        data-dimmed={dimmed ? 'true' : undefined}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        style={{
          position: 'absolute',
          transform: 'translateY(-50%)',
          right: '106px', // TradePlugin keeps it clear of the price axis and BID/ASK titles
          zIndex: 20,
          display: 'none', // shown and positioned by TradePlugin (see below)
          alignItems: 'center',
          gap: '3px',
          opacity: dimmed ? 0.45 : 1
        }}>
        {isPosition && !marker.hasTP && (
          <div data-testid="badge-add-tp" onPointerDown={(e) => onPointerDown?.(e, '_TP')} style={{ ...dot(tvGreen, true), cursor: 'ns-resize' }} />
        )}
        {isPosition && !marker.hasSL && (
          <div data-testid="badge-add-sl" onPointerDown={(e) => onPointerDown?.(e, '_SL')} style={{ ...dot(tvOrange, true), cursor: 'ns-resize' }} />
        )}
        <div
          className="trade-badge-tv"
          onPointerDown={(e) => onPointerDown?.(e)}
          style={{ ...dot(borderColor, false), cursor: cursor || 'default' }}
        />
      </div>
    );
  }

  return (
    <div 
      ref={badgeRef}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      style={{
      position: 'absolute',
      transform: 'translateY(-50%)',
      right: '106px', // TradePlugin keeps it clear of the price axis and BID/ASK titles
      zIndex: 20,
      // Hidden until TradePlugin has positioned it (it sets top and display:flex on the next paint);
      // otherwise a newly mounted badge flashes at the top of the chart. React leaves the plugin's
      // display value alone because this prop value never changes between renders.
      display: 'none',
      alignItems: 'center',
      gap: px(4)
    }}>
      {isPosition && !marker.hasTP && (
        <div 
          onPointerDown={(e) => onPointerDown?.(e, '_TP')}
          style={{
            cursor: 'ns-resize',
            background: '#ffffff',
            border: `1px dashed ${tvGreen}`,
            color: tvGreen,
            borderRadius: '4px',
            fontSize: px(11),
            fontWeight: '600',
            padding: `0 ${px(4)}`,
            height: px(18),
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 1px 2px rgba(0,0,0,0.15)',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif'
          }}
        >
          TP
        </div>
      )}
      
      {isPosition && !marker.hasSL && (
        <div 
          onPointerDown={(e) => onPointerDown?.(e, '_SL')}
          style={{
            cursor: 'ns-resize',
            background: '#ffffff',
            border: `1px dashed ${tvOrange}`,
            color: tvOrange,
            borderRadius: '4px',
            fontSize: px(11),
            fontWeight: '600',
            padding: `0 ${px(4)}`,
            height: px(18),
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 1px 2px rgba(0,0,0,0.15)',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif'
          }}
        >
          SL
        </div>
      )}

      <div 
        onPointerDown={(e) => onPointerDown?.(e)}
        className="trade-badge-tv" 
        style={{
          cursor: cursor || 'default',
          background: '#f8f9fa',
          border: `1px solid ${borderColor}`,
          borderRadius: '4px',
          display: 'flex', 
          alignItems: 'stretch',
          boxShadow: '0 1px 2px rgba(0,0,0,0.15)',
          overflow: 'hidden',
          height: px(18),
          fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif'
        }}>
        
        {/* Size segment */}
      <div style={{ 
        background: sizeBg,
        color: sizeText, 
        padding: `0 ${px(6)}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: px(11),
        fontWeight: '600'
      }}>
        {marker.size}
      </div>
      
      {/* Value segment */}
      <div style={{
         padding: `0 ${px(8)}`,
         display: 'flex',
         alignItems: 'center',
         justifyContent: 'center',
         fontSize: px(11),
         fontWeight: '600',
         color: textColor,
         whiteSpace: 'nowrap',
         borderLeft: sizeBg === '#f8f9fa' ? `1px solid #e0e3eb` : 'none'
      }}>
        {valueText}
      </div>

      {/* Breakeven button: stop loss to the entry price */}
      {isPosition && onBreakeven && (
        <div style={{
          display: 'flex',
          borderLeft: `1px solid #e0e3eb`,
          background: '#f8f9fa'
        }}>
          <button
            data-testid="badge-breakeven"
            title="Stop to breakeven (Alt+B)"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onBreakeven}
            style={{
              background: 'transparent',
              border: 'none',
              color: tvOrange,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: `0 ${px(5)}`,
              fontSize: px(10),
              lineHeight: 1,
              fontWeight: '600'
            }}
          >
            BE
          </button>
        </div>
      )}

      {/* Close button */}
      {onClose && (
        <div style={{
          display: 'flex',
          borderLeft: `1px solid #e0e3eb`,
          background: '#f8f9fa'
        }}>
          <button 
            onPointerDown={(e) => e.stopPropagation()}
            onClick={onClose}
            style={{ 
              background: 'transparent', 
              border: 'none', 
              color: closeColor, 
              cursor: 'pointer', 
              display: 'flex', 
              alignItems: 'center', 
              justifyContent: 'center',
              padding: `0 ${px(6)}`,
              fontSize: px(15),
              lineHeight: 1,
              fontWeight: 'normal'
            }}
          >
            ×
          </button>
        </div>
      )}
    </div>
    </div>
  );
}

