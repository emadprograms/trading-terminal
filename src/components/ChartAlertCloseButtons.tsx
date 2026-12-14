import React, { useEffect, useRef } from 'react';
import { Bell, X } from 'lucide-react';
import { useAlertStore } from '../store/useAlertStore';
import type { ISeriesApi } from 'lightweight-charts';

interface ChartAlertCloseButtonsProps {
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  priceSeriesRef: React.RefObject<ISeriesApi<"Candlestick"> | null>;
  /** Ticker displayed by this chart; only its active alerts get a button. */
  ticker: string;
}

const CHIP_HEIGHT = 18;

/**
 * One small marker per active alert line of this chart, sitting on the line
 * just left of the '+' button: a bell (in place of a text label) and an X.
 * Clicking the X deletes the alert (and so its line).
 *
 * The chart pans and rescales without telling React, so the buttons are
 * positioned imperatively: on every alert change and on each animation frame
 * while this chart has alerts.
 */
export const ChartAlertCloseButtons: React.FC<ChartAlertCloseButtonsProps> = ({ chartContainerRef, priceSeriesRef, ticker }) => {
  const alerts = useAlertStore((s) => s.alerts);
  const removeAlert = useAlertStore((s) => s.removeAlert);
  const chipsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  const active = alerts.filter((a) => !a.triggered && a.epic === ticker);
  const levels = active.map((a) => `${a.id}:${a.targetPrice}`).join('|');

  useEffect(() => {
    if (!levels) return;
    const byId = new Map(active.map((a) => [a.id, a.targetPrice]));

    const place = () => {
      const series = priceSeriesRef.current;
      const height = chartContainerRef.current?.clientHeight ?? 0;
      for (const [id, chip] of chipsRef.current) {
        const price = byId.get(id);
        const y = price !== undefined && typeof series?.priceToCoordinate === 'function' ? series.priceToCoordinate(price) : null;
        const visible = y !== null && y !== undefined && Number.isFinite(y) && y >= 0 && (height === 0 || y <= height);
        chip.style.display = visible ? 'flex' : 'none';
        if (visible) chip.style.top = `${y}px`;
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
  }, [levels, chartContainerRef, priceSeriesRef]);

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
          title={`Alert ${a.epic} ${a.targetPrice}`}
          style={{
            display: 'none',
            position: 'absolute',
            right: '78px', // just left of the '+' button
            top: 0,
            transform: 'translateY(-50%)',
            height: `${CHIP_HEIGHT}px`,
            padding: '0 1px 0 3px',
            gap: '1px',
            backgroundColor: '#ff9800', // same orange as the alert line
            color: '#000',
            borderRadius: '3px',
            zIndex: 49,
            alignItems: 'center',
          }}
        >
          <Bell size={11} strokeWidth={2.5} aria-hidden="true" />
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
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '14px',
              height: '14px',
              padding: 0,
              background: 'transparent',
              color: 'inherit',
              border: 'none',
              cursor: 'pointer',
            }}
          >
            <X size={11} strokeWidth={3} />
          </button>
        </div>
      ))}
    </>
  );
};
