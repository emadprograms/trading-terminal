import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent, screen, cleanup, act } from '@testing-library/react';

vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ChartCanvas } from './ChartCanvas';
import { useAlertStore } from '../store/useAlertStore';
import { toast } from 'sonner';

type SeriesRef = { current: any };

const makeSeries = (priceAt: (y: number) => number | null) => ({
  coordinateToPrice: vi.fn(priceAt),
});

function renderCanvas(ticker: string, priceSeriesRef: SeriesRef, chartRef: { current: any } = { current: null }) {
  const chartContainerRef = React.createRef<HTMLDivElement>();
  const utils = render(
    <ChartCanvas
      chartContainerRef={chartContainerRef}
      chartRef={chartRef}
      priceSeriesRef={priceSeriesRef as any}
      ticker={ticker}
      isDrawingMode={false}
      isViewModified={false}
      resetView={() => {}}
      markers={[]}
      onRegisterBadge={() => {}}
      isHydrated={true}
    />,
  );
  // jsdom has no layout: give the chart a 400px wide box. With the default
  // 50px price axis, the axis starts at x=350 and the '+' shows from x=286.
  chartContainerRef.current!.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  return { ...utils, container: chartContainerRef };
}

const button = (root: HTMLElement) =>
  root.querySelector('[data-testid="crosshair-alert-btn"]') as HTMLButtonElement;

describe('CrosshairAlertButton (A1: listeners in production, A2: own chart ticker)', () => {
  beforeEach(() => {
    cleanup();
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, openRequestId: 0 });
    vi.mocked(toast.success).mockClear();
  });

  it('shows the + button even though the price series is only created after the button mounted (prod mount order, no StrictMode)', () => {
    // As in ChartUnit: the parent fills priceSeriesRef in an effect that runs AFTER child effects.
    const priceSeriesRef: SeriesRef = { current: null };
    const { container } = renderCanvas('EURUSD', priceSeriesRef);
    priceSeriesRef.current = makeSeries(() => 1.0812345678);

    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 120 });

    const btn = button(container.current!);
    expect(btn.style.display).toBe('flex');
    // Same box as the crosshair's price label: 17px tall at 1x, from y-8.
    expect(btn.style.top).toBe('112px');
    expect(btn.style.height).toBe('17px');
    expect(priceSeriesRef.current.coordinateToPrice).toHaveBeenCalledWith(120);
  });

  it('one click on + creates the alert for THIS chart ticker at the crosshair price, without opening the form', () => {
    const priceSeriesRef: SeriesRef = { current: null };
    const { container } = renderCanvas('EURUSD', priceSeriesRef);
    priceSeriesRef.current = makeSeries(() => 1.0812345678);

    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 120 });
    fireEvent.click(button(container.current!));

    const s = useAlertStore.getState();
    expect(s.alerts).toHaveLength(1);
    expect(s.alerts[0].epic).toBe('EURUSD');
    expect(s.alerts[0].targetPrice).toBe(1.08123); // 6 significant digits
    expect(s.alerts[0].triggered).toBe(false);
    // No price form: nothing is prefilled and no open request is issued.
    expect(s.prefilledPrice).toBeNull();
    expect(s.prefilledEpic).toBeNull();
    expect(s.openRequestId).toBe(0);
    expect(toast.success).toHaveBeenCalledWith('Alert set on EURUSD at 1.08123 (bid)');
  });

  it('+ makes an alert on the side picked last (ask)', () => {
    useAlertStore.setState({ defaultSide: 'ask' });
    try {
      const priceSeriesRef: SeriesRef = { current: null };
      const { container } = renderCanvas('EURUSD', priceSeriesRef);
      priceSeriesRef.current = makeSeries(() => 1.0812345678);
      fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 120 });
      expect(button(container.current!).title).toMatch(/\(ask\)$/);
      fireEvent.click(button(container.current!));
      expect(useAlertStore.getState().alerts[0].side).toBe('ask');
      expect(toast.success).toHaveBeenCalledWith('Alert set on EURUSD at 1.08123 (ask)');
    } finally {
      useAlertStore.setState({ defaultSide: 'bid' });
    }
  });

  it('each click adds one alert at the price under the pointer', () => {
    const y2p = (y: number) => (y === 40 ? 1.2 : 1.1);
    const ref: SeriesRef = { current: null };
    const { container } = renderCanvas('EURUSD', ref);
    ref.current = makeSeries((y) => y2p(y));

    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 40 });
    fireEvent.click(button(container.current!));
    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 80 });
    fireEvent.click(button(container.current!));

    expect(useAlertStore.getState().alerts.map((a) => a.targetPrice)).toEqual([1.2, 1.1]);
  });

  it('is the same dull orange as the alert line', () => {
    const ref: SeriesRef = { current: makeSeries(() => 1.1) };
    const { container } = renderCanvas('EURUSD', ref);
    expect(button(container.current!).style.backgroundColor).toBe('rgb(176, 109, 42)');
  });

  it("hides while the pointer is over an alert's bell/X marker, and comes back off it", () => {
    useAlertStore.getState().addAlert('EURUSD', 1.1, 1.0);
    const ref: SeriesRef = { current: { coordinateToPrice: vi.fn(() => 1.1), priceToCoordinate: vi.fn(() => 120) } };
    const { container } = renderCanvas('EURUSD', ref);

    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 120 });
    expect(button(container.current!).style.display).toBe('flex');

    const close = container.current!.querySelector('[data-testid="alert-line-close"]') as HTMLButtonElement;
    fireEvent.mouseMove(close, { clientX: 300, clientY: 120 });
    expect(button(container.current!).style.display).toBe('none');

    // Clicking the X deletes the alert and creates none.
    fireEvent.click(close);
    expect(useAlertStore.getState().alerts).toHaveLength(0);

    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 150 });
    expect(button(container.current!).style.display).toBe('flex');
  });

  it('keeps the crosshair at the + price while the pointer is on +, and lets the chart take it back after', () => {
    const handlers: Array<(p: any) => void> = [];
    const chart = {
      subscribeCrosshairMove: vi.fn((h: (p: any) => void) => handlers.push(h)),
      unsubscribeCrosshairMove: vi.fn(),
      setCrosshairPosition: vi.fn(),
      clearCrosshairPosition: vi.fn(),
    };
    const series = { coordinateToPrice: vi.fn(() => 1.0812345678), data: () => [{ time: 50 }, { time: 60 }] };
    const ref: SeriesRef = { current: null };
    const { container, unmount } = renderCanvas('EURUSD', ref, { current: chart });
    ref.current = series;

    // On the chart: the chart draws its own crosshair; we only note its time.
    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 120 });
    expect(chart.setCrosshairPosition).not.toHaveBeenCalled();
    act(() => handlers.forEach((h) => h({ time: 55 })));

    // On the '+': crosshair held at the button's price and the last crosshair time.
    const btn = button(container.current!);
    fireEvent.mouseMove(btn, { clientX: 300, clientY: 120 });
    expect(chart.setCrosshairPosition).toHaveBeenLastCalledWith(1.0812345678, 55, series);
    expect(btn.style.display).toBe('flex');

    // Leaving the chart area clears the held crosshair.
    fireEvent.mouseLeave(container.current!);
    expect(chart.clearCrosshairPosition).toHaveBeenCalledTimes(1);

    unmount();
    expect(chart.unsubscribeCrosshairMove).toHaveBeenCalled();
  });

  it('uses the last bar time when the crosshair has not reported one yet', () => {
    const chart = {
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      setCrosshairPosition: vi.fn(),
      clearCrosshairPosition: vi.fn(),
    };
    const series = { coordinateToPrice: vi.fn(() => 2), data: () => [{ time: 50 }, { time: 60 }] };
    const ref: SeriesRef = { current: series };
    const { container } = renderCanvas('EURUSD', ref, { current: chart });
    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 10 });
    fireEvent.mouseMove(button(container.current!), { clientX: 300, clientY: 10 });
    expect(chart.setCrosshairPosition).toHaveBeenLastCalledWith(2, 60, series);
  });

  it('targets the chart that was clicked, not another one', () => {
    const refA: SeriesRef = { current: null };
    const refB: SeriesRef = { current: null };
    const a = renderCanvas('EURUSD', refA);
    const b = renderCanvas('US500', refB);
    refA.current = makeSeries(() => 1.1);
    refB.current = makeSeries(() => 5012.25);

    fireEvent.mouseMove(b.container.current!, { clientX: 300, clientY: 50 });
    fireEvent.click(button(b.container.current!));
    const alerts = useAlertStore.getState().alerts;
    expect(alerts).toHaveLength(1);
    expect(alerts[0].epic).toBe('US500');
    expect(alerts[0].targetPrice).toBe(5012.25);
    expect(a.container.current).not.toBe(b.container.current);
  });

  it('still works after the chart is remounted (layout change gives a fresh, empty ref)', () => {
    const first: SeriesRef = { current: makeSeries(() => 10) };
    const r1 = renderCanvas('US500', first);
    r1.unmount();

    const second: SeriesRef = { current: null };
    const r2 = renderCanvas('US500', second);
    second.current = makeSeries(() => 20);
    fireEvent.mouseMove(r2.container.current!, { clientX: 300, clientY: 5 });
    expect(button(r2.container.current!).style.display).toBe('flex');
  });

  it('stays hidden when there is no price at the pointer and hides on mouse leave', () => {
    const ref: SeriesRef = { current: makeSeries(() => null) };
    const { container } = renderCanvas('EURUSD', ref);
    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 400 });
    expect(button(container.current!).style.display).toBe('none');

    ref.current = makeSeries(() => 1.2);
    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 40 });
    expect(button(container.current!).style.display).toBe('flex');
    fireEvent.mouseLeave(container.current!);
    expect(button(container.current!).style.display).toBe('none');
    fireEvent.click(button(container.current!));
    expect(screen.queryByText('nothing')).toBeNull();
    // A click with no price under the pointer creates nothing.
    expect(useAlertStore.getState().alerts).toHaveLength(0);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('stays hidden over most of the chart and shows only near or on the price axis', () => {
    const ref: SeriesRef = { current: makeSeries(() => 1.1) };
    const { container } = renderCanvas('EURUSD', ref);
    const btn = button(container.current!);

    fireEvent.mouseMove(container.current!, { clientX: 100, clientY: 120 });
    expect(btn.style.display).toBe('none');
    fireEvent.mouseMove(container.current!, { clientX: 285, clientY: 120 });
    expect(btn.style.display).toBe('none');

    // Just left of the axis, where the BID/ASK titles sit.
    fireEvent.mouseMove(container.current!, { clientX: 290, clientY: 120 });
    expect(btn.style.display).toBe('flex');
    // On the axis itself.
    fireEvent.mouseMove(container.current!, { clientX: 380, clientY: 130 });
    expect(btn.style.display).toBe('flex');
    expect(btn.style.top).toBe('122px');

    // Back toward the middle of the chart: gone again, and a click does nothing.
    fireEvent.mouseMove(container.current!, { clientX: 150, clientY: 130 });
    expect(btn.style.display).toBe('none');
    fireEvent.click(btn);
    expect(useAlertStore.getState().alerts).toHaveLength(0);
  });

  it("follows the chart's real price axis width", () => {
    const chart = {
      priceScale: () => ({ width: () => 80 }),
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      setCrosshairPosition: vi.fn(),
      clearCrosshairPosition: vi.fn(),
    };
    const ref: SeriesRef = { current: makeSeries(() => 1.1) };
    const { container } = renderCanvas('EURUSD', ref, { current: chart });
    const btn = button(container.current!);

    // Axis starts at 320, so the '+' shows from 256.
    fireEvent.mouseMove(container.current!, { clientX: 250, clientY: 50 });
    expect(btn.style.display).toBe('none');
    fireEvent.mouseMove(container.current!, { clientX: 260, clientY: 50 });
    expect(btn.style.display).toBe('flex');
    expect(btn.style.right).toBe('80px');
  });

  it('holds the crosshair at the pointer price while the pointer is on the axis', () => {
    const chart = {
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      setCrosshairPosition: vi.fn(),
      clearCrosshairPosition: vi.fn(),
    };
    const series = { coordinateToPrice: vi.fn(() => 1.25), data: () => [{ time: 60 }] };
    const ref: SeriesRef = { current: series };
    const { container } = renderCanvas('EURUSD', ref, { current: chart });

    fireEvent.mouseMove(container.current!, { clientX: 300, clientY: 40 });
    expect(chart.setCrosshairPosition).not.toHaveBeenCalled();
    fireEvent.mouseMove(container.current!, { clientX: 370, clientY: 40 });
    expect(chart.setCrosshairPosition).toHaveBeenLastCalledWith(1.25, 60, series);

    // Moving away to the left hides the '+' and gives the crosshair back.
    fireEvent.mouseMove(container.current!, { clientX: 100, clientY: 40 });
    expect(chart.clearCrosshairPosition).toHaveBeenCalledTimes(1);
  });

  it('is a small tab: half circle on the chart side, flat against the axis, outlined in the crosshair label grey', () => {
    const ref: SeriesRef = { current: makeSeries(() => 1.1) };
    const { container } = renderCanvas('EURUSD', ref);
    const btn = button(container.current!);
    expect(btn.style.width).toBe('22px');
    expect(btn.style.borderRadius).toBe('9999px 0 0 9999px'); // half circle at any height
    // Outline in the crosshair price label's grey, none on the axis side.
    expect(btn.style.borderColor).toBe('rgb(30, 41, 59)'); // #1e293b
    expect(btn.style.borderWidth).toBe('1px 0px 1px 1px');
    // The + is the same visual size and weight as the alert tab's X.
    const plus = btn.querySelector('svg')!;
    expect(plus.getAttribute('width')).toBe('11');
    expect(plus.getAttribute('stroke-width')).toBe('3.5');
  });
});
