import React, { useEffect, useRef } from 'react';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { useAlertStore } from '../store/useAlertStore';
import { useInstrumentStore, selectKnownPrecision } from '../store/useInstrumentStore';
import type { ISeriesApi } from 'lightweight-charts';

interface CrosshairAlertButtonProps {
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  priceSeriesRef: React.RefObject<ISeriesApi<"Candlestick"> | null>;
  /** Ticker actually displayed by this chart; the alert is created for it. */
  ticker: string;
}

/**
 * Crosshair prices are raw floats: round to the instrument's precision, or keep
 * 6 significant digits (1.08123, 5012.25, 151.234) while that is unknown.
 */
export const roundAlertPrice = (price: number, precision?: number): number =>
  Number(precision === undefined ? price.toPrecision(6) : price.toFixed(precision));

export const CrosshairAlertButton: React.FC<CrosshairAlertButtonProps> = ({ chartContainerRef, priceSeriesRef, ticker }) => {
  const addAlert = useAlertStore(state => state.addAlert);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const priceRef = useRef<number | null>(null);

  // Listeners are attached unconditionally and the series is read inside the
  // handler. The parent creates the series in an effect that runs after this
  // child effect (and again after every remount), so gating on
  // priceSeriesRef.current here would never attach in production.
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return;

    const hide = () => {
      priceRef.current = null;
      if (buttonRef.current) buttonRef.current.style.display = 'none';
    };

    const handleMouseMove = (e: MouseEvent) => {
      const btn = buttonRef.current;
      if (!btn) return;
      // Over an alert's bell/X marker the '+' gets out of the way: no second
      // alert at the same level, and nothing covering the X.
      const target = e.target as Element | null;
      if (target && typeof target.closest === 'function' && target.closest('[data-alert-marker]')) {
        hide();
        return;
      }
      const series = priceSeriesRef.current;
      const y = e.clientY - container.getBoundingClientRect().top;
      const raw = series ? series.coordinateToPrice(y) : null;
      if (raw === null || raw === undefined || !Number.isFinite(raw as number)) {
        hide();
        return;
      }
      priceRef.current = raw as number;
      btn.style.display = 'flex';
      btn.style.top = `${y}px`;
    };

    // mouseleave is NOT captured: only leaving the container hides the button,
    // not moving from the chart canvas onto the button itself.
    container.addEventListener('mousemove', handleMouseMove, true);
    container.addEventListener('mouseleave', hide);

    return () => {
      container.removeEventListener('mousemove', handleMouseMove, true);
      container.removeEventListener('mouseleave', hide);
    };
  }, [chartContainerRef, priceSeriesRef]);

  // One click creates the alert at the crosshair price; no form, no second
  // confirmation. The Alerts panel form stays for typing a level by hand.
  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    const price = priceRef.current;
    if (price === null || !ticker) return;
    const precision = selectKnownPrecision(useInstrumentStore.getState(), ticker);
    const level = roundAlertPrice(price, precision);
    const alert = addAlert(ticker, level);
    if (alert) {
      const shown = precision === undefined ? String(level) : level.toFixed(precision);
      toast.success(`Alert set on ${ticker} at ${shown}`);
    }
  };

  return (
    <button
      ref={buttonRef}
      data-testid="crosshair-alert-btn"
      onClick={handleClick}
      style={{
        display: 'none',
        position: 'absolute',
        right: '50px', // Right before the Y-axis
        top: 0,
        transform: 'translateY(-50%)',
        width: '24px',
        height: '24px',
        padding: '2px',
        backgroundColor: '#ff9800', // same orange as the alert line and its marker
        color: '#000',
        borderRadius: '4px 0 0 4px',
        zIndex: 50,
        alignItems: 'center',
        justifyContent: 'center',
        cursor: 'pointer',
        border: 'none'
      }}
      title={`Set alert on ${ticker} at this price`}
    >
      <Plus size={16} />
    </button>
  );
};
