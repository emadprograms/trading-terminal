import React, { useEffect, useMemo, useRef } from 'react';
import { Bell, X } from 'lucide-react';
import { useAlertStore } from '../store/useAlertStore';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';

interface ChartAlertCloseButtonsProps {
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  priceSeriesRef: React.RefObject<ISeriesApi<"Candlestick"> | null>;
  /** Used to read the price axis width, so markers sit flush against it. */
  chartRef?: React.RefObject<IChartApi | null>;
  /** Ticker displayed by this chart; only its active alerts get a button. */
  ticker: string;
}

const CHIP_HEIGHT = 20;
/** The X is a bit wider than the bell so it is easy to hit. */
const CLOSE_WIDTH = 24;
/** Fallback price axis width until the chart reports it. */
const DEFAULT_AXIS_WIDTH = 50;

const axisWidth = (chart: IChartApi | null | undefined): number => {
  try {
    const w = chart?.priceScale('right').width();
    return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : DEFAULT_AXIS_WIDTH;
  } catch {
    return DEFAULT_AXIS_WIDTH; // chart already removed
  }
};

/**
 * One small marker per active alert line of this chart, sitting on the line
 * flush against the price axis: a bell (in place of a text label), then an X.
 * Clicking the X deletes the alert (and so its line).
 *
 * The chart pans and rescales without telling React, so the buttons are
 * positioned imperatively: on every alert change and on each animation frame
 * while this chart has alerts.
 */
export const ChartAlertCloseButtons: React.FC<ChartAlertCloseButtonsProps> = ({ chartContainerRef, priceSeriesRef, chartRef, ticker }) => {
  // Select a plain string so live ticks (which rewrite every alert's lastPrice)
  // don't re-render the markers, e.g. while the user is clicking an X.
  const levels = useAlertStore((s) =>
    s.alerts
      .filter((a) => !a.triggered && a.epic === ticker)
      .map((a) => `${a.id}:${a.targetPrice}`)
      .join('|'),
  );
  const removeAlert = useAlertStore((s) => s.removeAlert);
  const chipsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const active = useMemo(
    () => useAlertStore.getState().alerts.filter((a) => !a.triggered && a.epic === ticker),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [levels, ticker],
  );

  useEffect(() => {
    if (!levels) return;
    const byId = new Map(active.map((a) => [a.id, a.targetPrice]));

    const place = () => {
      const series = priceSeriesRef.current;
      const height = chartContainerRef.current?.clientHeight ?? 0;
      const right = `${axisWidth(chartRef?.current)}px`;
      for (const [id, chip] of chipsRef.current) {
        const price = byId.get(id);
        const y = price !== undefined && typeof series?.priceToCoordinate === 'function' ? series.priceToCoordinate(price) : null;
        const visible = y !== null && y !== undefined && Number.isFinite(y) && y >= 0 && (height === 0 || y <= height);
        chip.style.display = visible ? 'flex' : 'none';
        if (visible) {
          chip.style.top = `${y}px`;
          chip.style.right = right;
        }
      }
    };

    place();
    let frame = 0;
    const raf = typeof window !== 'undefined' ? window.requestAnimationFrame : undefined;
    const tick = () => {
      place();
      frame = raf!(tick);
    };
    if (raf) frame = raf(tick);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
    };
    // `levels` captures every id/price that `active` would.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levels, chartContainerRef, priceSeriesRef, chartRef]);

  return (
    <>
      {active.map((a) => (
        <div
          key={a.id}
          ref={(el) => {
            if (el) chipsRef.current.set(a.id, el);
            else chipsRef.current.delete(a.id);
          }}
          data-testid="alert-line-marker"
          data-alert-marker=""
          title={`Alert ${a.epic} ${a.targetPrice}`}
          style={{
            display: 'none',
            position: 'absolute',
            right: `${DEFAULT_AXIS_WIDTH}px`, // set to the real axis width when placed
            top: 0,
            transform: 'translateY(-50%)',
            height: `${CHIP_HEIGHT}px`,
            gap: '1px',
            zIndex: 51, // above the '+' button when both sit on the same price
            alignItems: 'stretch',
          }}
        >
          <span
            data-testid="alert-line-bell"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: `${CHIP_HEIGHT}px`,
              backgroundColor: '#ff9800', // same orange as the alert line
              color: '#000',
              borderRadius: '3px 0 0 3px',
            }}
          >
            <Bell size={12} strokeWidth={2.5} aria-hidden="true" />
          </span>
          <button
            type="button"
            data-testid="alert-line-close"
            aria-label={`Delete alert ${a.epic} ${a.targetPrice}`}
            title="Delete alert"
            onClick={(e) => {
              e.stopPropagation();
              removeAlert(a.id);
            }}
            onMouseDown={(e) => e.stopPropagation()}
            onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = '#e68900'; }}
            onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = '#ff9800'; }}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: `${CLOSE_WIDTH}px`,
              padding: 0,
              backgroundColor: '#ff9800',
              color: '#000',
              border: 'none',
              borderRadius: 0, // square edge against the price axis
              cursor: 'pointer',
            }}
          >
            <X size={14} strokeWidth={3} />
          </button>
        </div>
      ))}
    </>
  );
};
