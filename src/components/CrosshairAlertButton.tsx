import React, { useEffect, useRef } from 'react';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { useAlertStore } from '../store/useAlertStore';
import { useInstrumentStore, selectKnownPrecision } from '../store/useInstrumentStore';
import type { IChartApi, ISeriesApi, MouseEventParams, Time } from 'lightweight-charts';

interface CrosshairAlertButtonProps {
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  priceSeriesRef: React.RefObject<ISeriesApi<"Candlestick"> | null>;
  /** Used to keep the crosshair (and its price label) shown while the pointer is on '+'. */
  chartRef?: React.RefObject<IChartApi | null>;
  /** Ticker actually displayed by this chart; the alert is created for it. */
  ticker: string;
}

/**
 * Crosshair prices are raw floats: round to the instrument's precision, or keep
 * 6 significant digits (1.08123, 5012.25, 151.234) while that is unknown.
 */
export const roundAlertPrice = (price: number, precision?: number): number =>
  Number(precision === undefined ? price.toPrecision(6) : price.toFixed(precision));

export const CrosshairAlertButton: React.FC<CrosshairAlertButtonProps> = ({ chartContainerRef, priceSeriesRef, chartRef, ticker }) => {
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

    // The '+' sits on top of the chart canvas, so the chart sees the pointer
    // leave and drops its crosshair. While the pointer is on '+', we put the
    // crosshair back ourselves at the button's price, at the last bar time the
    // crosshair was on (or the last bar), so the exact price stays readable.
    let lastTime: Time | null = null;
    let subscribed: { chart: IChartApi; handler: (p: MouseEventParams<Time>) => void } | null = null;
    let holding = false;

    const watchCrosshair = () => {
      const chart = chartRef?.current;
      if (!chart || subscribed?.chart === chart) return;
      unwatchCrosshair();
      const handler = (p: MouseEventParams<Time>) => {
        if (!holding && p.time !== undefined) lastTime = p.time;
      };
      try {
        chart.subscribeCrosshairMove(handler);
        subscribed = { chart, handler };
      } catch {
        // chart already removed
      }
    };

    const unwatchCrosshair = () => {
      if (!subscribed) return;
      try {
        subscribed.chart.unsubscribeCrosshairMove(subscribed.handler);
      } catch {
        // chart already removed
      }
      subscribed = null;
    };

    const holdCrosshair = (price: number) => {
      const chart = chartRef?.current;
      const series = priceSeriesRef.current;
      if (!chart || !series || typeof chart.setCrosshairPosition !== 'function') return;
      let time = lastTime;
      if (time === null && typeof series.data === 'function') {
        const bars = series.data();
        time = bars.length ? bars[bars.length - 1].time : null;
      }
      if (time === null) return;
      try {
        chart.setCrosshairPosition(price, time, series);
        holding = true;
      } catch {
        // chart already removed
      }
    };

    const releaseCrosshair = () => {
      if (!holding) return;
      holding = false;
      try {
        chartRef?.current?.clearCrosshairPosition();
      } catch {
        // chart already removed
      }
    };

    const hide = () => {
      priceRef.current = null;
      if (buttonRef.current) buttonRef.current.style.display = 'none';
      releaseCrosshair();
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
      watchCrosshair();
      if (target && btn.contains(target)) {
        holdCrosshair(raw as number);
      } else {
        // Back on the chart: it draws its own crosshair again.
        holding = false;
      }
    };

    // mouseleave is NOT captured: only leaving the container hides the button,
    // not moving from the chart canvas onto the button itself.
    container.addEventListener('mousemove', handleMouseMove, true);
    container.addEventListener('mouseleave', hide);

    return () => {
      container.removeEventListener('mousemove', handleMouseMove, true);
      container.removeEventListener('mouseleave', hide);
      unwatchCrosshair();
    };
  }, [chartContainerRef, priceSeriesRef, chartRef]);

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
