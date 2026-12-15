import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, X } from 'lucide-react';
import { useAlertStore, type Alert } from '../store/useAlertStore';
import { alertTabStyle, priceLabelBox, TAB_HEIGHT } from '../lib/alertStyle';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';

interface ChartAlertCloseButtonsProps {
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  priceSeriesRef: React.RefObject<ISeriesApi<"Candlestick"> | null>;
  /** Used to read the price axis width, so markers sit flush against it. */
  chartRef?: React.RefObject<IChartApi | null>;
  /** Ticker displayed by this chart; only its active alerts get a button. */
  ticker: string;
}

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
 * One small tab per active alert line of this chart, sitting on the line flush
 * against the price axis, the same size and shape as the '+' tab. It shows a
 * bell (in place of a text label) that turns into an X on hover; clicking the
 * X deletes the alert (and so its line).
 *
 * The chart pans and rescales without telling React, so the buttons are
 * positioned imperatively: on every alert change and after each chart paint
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

    // Last styles written to each tab, so an unchanged tab is not touched again.
    const written = new WeakMap<HTMLDivElement, { display: string; top: string; height: string; right: string }>();
    const place = () => {
      const series = priceSeriesRef.current;
      const height = chartContainerRef.current?.clientHeight ?? 0;
      const right = `${axisWidth(chartRef?.current)}px`;
      for (const [id, chip] of chipsRef.current) {
        const price = byId.get(id);
        const y = price !== undefined && typeof series?.priceToCoordinate === 'function' ? series.priceToCoordinate(price) : null;
        const visible = y !== null && y !== undefined && Number.isFinite(y) && y >= 0 && (height === 0 || y <= height);
        const prev = written.get(chip);
        const next = { display: visible ? 'flex' : 'none', top: prev?.top ?? '', height: prev?.height ?? '', right: prev?.right ?? '' };
        if (visible) {
          // Same box as the alert's price label on the axis.
          const box = priceLabelBox(y);
          next.top = `${box.top}px`;
          next.height = `${box.height}px`;
          next.right = right;
        }
        if (prev?.display !== next.display) chip.style.display = next.display;
        if (visible) {
          if (prev?.top !== next.top) chip.style.top = next.top;
          if (prev?.height !== next.height) chip.style.height = next.height;
          if (prev?.right !== next.right) chip.style.right = next.right;
        }
        written.set(chip, next);
      }
    };

    place();

    // Follow the chart: re-place the tabs each time the chart paints (pan, zoom, rescale,
    // resize, a new price). This used to run on every animation frame, 60 times a second per
    // chart with an alert, even with nothing moving.
    let detach: (() => void) | null = null;
    const follow = (): boolean => {
      const series = priceSeriesRef.current;
      if (!series || typeof series.attachPrimitive !== 'function') return false;
      let queued = false;
      const follower = {
        // Called inside the chart's paint: place right after it, once the scale is final.
        updateAllViews: () => {
          if (queued) return;
          queued = true;
          queueMicrotask(() => {
            queued = false;
            place();
          });
        },
        paneViews: () => [],
      };
      series.attachPrimitive(follower);
      detach = () => {
        try {
          series.detachPrimitive(follower);
        } catch {
          // chart already removed
        }
      };
      return true;
    };

    // The chart's series may not exist yet (this effect runs before the chart is created when
    // alerts are already saved at load): place the tabs each frame only until it does, then
    // follow its paints. A test double without primitives keeps the frame loop.
    let frame = 0;
    const raf = typeof window !== 'undefined' ? window.requestAnimationFrame : undefined;
    if (!follow() && raf) {
      const tick = () => {
        place();
        if (follow()) {
          frame = 0;
          place();
          return;
        }
        frame = raf(tick);
      };
      frame = raf(tick);
    }
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      detach?.();
    };
    // `levels` captures every id/price that `active` would.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levels, chartContainerRef, priceSeriesRef, chartRef]);

  return (
    <>
      {active.map((a) => (
        <AlertTab
          key={a.id}
          alert={a}
          onRemove={removeAlert}
          tabRef={(el) => {
            if (el) chipsRef.current.set(a.id, el);
            else chipsRef.current.delete(a.id);
          }}
        />
      ))}
    </>
  );
};

/** One alert's tab: a bell, or an X while hovered or focused. */
const AlertTab: React.FC<{
  alert: Alert;
  onRemove: (id: string) => void;
  tabRef: (el: HTMLDivElement | null) => void;
}> = ({ alert: a, onRemove, tabRef }) => {
  const [armed, setArmed] = useState(false);
  return (
    <div
      ref={tabRef}
      data-testid="alert-line-marker"
      data-alert-marker=""
      style={{
        display: 'none',
        position: 'absolute',
        right: `${DEFAULT_AXIS_WIDTH}px`, // set to the real axis width when placed
        top: 0,
        height: `${TAB_HEIGHT}px`, // set to the price label's height when placed
        zIndex: 51, // above the '+' button when both sit on the same price
      }}
    >
      <button
        type="button"
        data-testid="alert-line-close"
        aria-label={`Delete alert ${a.epic} ${a.targetPrice}`}
        title={armed ? 'Delete alert' : `Alert ${a.epic} ${a.targetPrice}`}
        onClick={(e) => {
          e.stopPropagation();
          onRemove(a.id);
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onMouseEnter={() => setArmed(true)}
        onMouseLeave={() => setArmed(false)}
        onFocus={() => setArmed(true)}
        onBlur={() => setArmed(false)}
        style={{ ...alertTabStyle(), height: '100%', cursor: 'pointer' }}
      >
        {armed ? (
          <X size={13} strokeWidth={3} aria-hidden="true" />
        ) : (
          <Bell size={11} strokeWidth={2.5} aria-hidden="true" />
        )}
      </button>
    </div>
  );
};
