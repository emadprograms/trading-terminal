import React, { Profiler } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, cleanup, screen } from '@testing-library/react';

vi.mock('../../src/lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock('../../src/services/market', () => ({
  marketApi: { searchMarkets: vi.fn(async () => []) },
}));
vi.mock('../../src/services/watchlist', () => ({
  watchlistApi: { fetchWatchlist: vi.fn(), getWatchlist: vi.fn(), addEpicToWatchlist: vi.fn(), removeEpicFromWatchlist: vi.fn() },
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { HorizontalRayPlugin } from '../../src/lib/HorizontalRayPlugin';
import { RectanglePlugin } from '../../src/lib/RectanglePlugin';
import { SessionShadingPlugin } from '../../src/lib/SessionShading';
import { seriesIndexRange } from '../../src/lib/seriesBars';
import { chartTimeFormatters } from '../../src/lib/chartTimeFormat';
import { ChartAlertCloseButtons } from '../../src/components/ChartAlertCloseButtons';
import { TradeBadge } from '../../src/components/TradeBadge';
import { Watchlist } from '../../src/components/Watchlist';
import { useAlertStore } from '../../src/store/useAlertStore';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useWatchlistStore } from '../../src/store/useWatchlistStore';
import type { ChartMarker } from '../../src/lib/TradePlugin';
import { BAR, T0, makeBars, makeEnv, xOfBar } from '../helpers/primitive-env';

/**
 * Each path the CPU fix changed, checked against what it did before: the chart extras read bars by
 * index (not a copy of every bar) and give the same answer, alert tabs follow chart paints even
 * when the chart is created after them, badges and watchlist rows update for their own price only,
 * and the cached time formatters print what toLocaleString printed.
 */

/** makeEnv's series, answering by index like lightweight-charts, with data() watched. */
function indexEnv(bars = makeBars(40), range = { from: 0, to: bars.length - 1 }) {
  const e = makeEnv(bars, range);
  const data = vi.fn(() => e.env.bars);
  e.series.data = data;
  e.series.dataByIndex = (i: number) => e.env.bars[i] ?? null;
  e.series.barsInLogicalRange = (r: { from: number; to: number }) =>
    e.env.bars.length === 0 ? null : { barsBefore: r.from, barsAfter: e.env.bars.length - 1 - r.to };
  return { ...e, data };
}

describe('chart extras read bars by index and draw where they did before', () => {
  const rayX = (time: number, chart: any, series: any) => {
    const p = new HorizontalRayPlugin();
    p.attached({ chart, series, requestUpdate: vi.fn() });
    p.setRays([{ price: 151, time: time as any }]);
    return p._getViewData()!.rays[0].x;
  };
  const rectX = (time: number, chart: any, series: any) => {
    const p = new RectanglePlugin();
    p.attached({ chart, series, requestUpdate: vi.fn() });
    p.setRects([{ p1: { price: 150, time: time as any }, p2: { price: 152, time: time as any } }]);
    return p._getViewData()!.rects[0].x1;
  };

  it.each([['ray', rayX], ['rectangle', rectX]])('%s: same x as the old full copy, without copying the bars', (_name, xFor) => {
    const times = [T0 + 5 * BAR + 600, T0, T0 + 39 * BAR, T0 + 50 * BAR];
    for (const t of times) {
      const old = makeEnv(makeBars(40));
      const now = indexEnv();
      expect(xFor(t, now.chart, now.series)).toBe(xFor(t, old.chart, old.series));
      expect(now.data).not.toHaveBeenCalled();
    }
    // Before the first bar: drawn off screen to the left, as before.
    const now = indexEnv();
    expect(xFor(T0 - BAR, now.chart, now.series)).toBe(-10000);
    expect(xFor(T0 + 5 * BAR, now.chart, now.series)).toBe(xOfBar(5));
  });

  it('session shading shades the same bars, without copying the bars', () => {
    const old = makeEnv(makeBars(40), { from: 10, to: 30 });
    const oldPlugin = new SessionShadingPlugin('15min', true);
    oldPlugin.attached({ chart: old.chart, series: old.series, requestUpdate: vi.fn() });

    const now = indexEnv(makeBars(40), { from: 10, to: 30 });
    const plugin = new SessionShadingPlugin('15min', true);
    plugin.attached({ chart: now.chart, series: now.series, requestUpdate: vi.fn() });

    expect(plugin._getViewData()).toEqual(oldPlugin._getViewData());
    expect(now.data).not.toHaveBeenCalled();
  });

  it('counts bars correctly when the series does not start at index 0', () => {
    const series = {
      data: vi.fn(),
      barsInLogicalRange: (r: { from: number; to: number }) => ({ barsBefore: r.from - 3, barsAfter: 12 - r.to }),
    };
    expect(seriesIndexRange(series as any)).toEqual({ first: 3, last: 12 });
  });
});

describe('alert tabs when the chart is created after them', () => {
  beforeEach(() => {
    cleanup();
    document.body.innerHTML = '';
    useAlertStore.setState({ alerts: [] });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('stops the frame loop and follows paints once the chart series exists', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    act(() => { useAlertStore.getState().addAlert('EURUSD', 5, 4); });

    let primitive: { updateAllViews: () => void } | null = null;
    let offset = 0;
    const series = {
      priceToCoordinate: (price: number) => 1000 - price * 100 + offset,
      attachPrimitive: vi.fn((p) => { primitive = p; }),
      detachPrimitive: vi.fn(),
    };
    const seriesRef: { current: any } = { current: null }; // the chart is not created yet
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientHeight', { value: 600 });
    document.body.appendChild(container);
    const { unmount } = render(
      <ChartAlertCloseButtons
        chartContainerRef={{ current: container }}
        priceSeriesRef={seriesRef}
        chartRef={{ current: { priceScale: () => ({ width: () => 64 }) } as any }}
        ticker="EURUSD"
      />,
      { container },
    );
    expect(frames).toHaveLength(1); // waiting for the chart

    // The chart is created: the next frame attaches to it and the loop ends.
    seriesRef.current = series;
    frames.shift()!(0);
    expect(series.attachPrimitive).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(0);
    const tab = container.querySelector('[data-testid="alert-line-marker"]') as HTMLDivElement;
    expect(tab.style.top).toBe('492px');

    offset = 20;
    primitive!.updateAllViews();
    await Promise.resolve();
    expect(tab.style.top).toBe('512px');

    unmount();
    expect(series.detachPrimitive).toHaveBeenCalledWith(primitive);
  });
});

describe('order/SL/TP badges skip ticks, position badges follow them', () => {
  beforeEach(() => {
    cleanup();
    usePriceStore.setState({ prices: {} });
    usePriceStore.getState().updatePrice('AAPL', 100, 100.02, Date.now());
  });

  const renders = (marker: ChartMarker) => {
    let count = 0;
    const utils = render(
      <Profiler id="b" onRender={() => { count++; }}>
        <TradeBadge marker={marker} badgeRef={{ current: null }} onClose={() => {}} />
      </Profiler>,
    );
    return { ...utils, count: () => count };
  };

  it('an order badge does not re-render on a tick', () => {
    const r = renders({ id: 'O1', epic: 'AAPL', price: 90, direction: 'BUY', size: 1, type: 'ORDER' });
    const before = r.count();
    act(() => usePriceStore.getState().updatePrice('AAPL', 101, 101.02, Date.now()));
    expect(r.count()).toBe(before);
  });

  it("a position badge's P&L changes with its own price", () => {
    const r = renders({ id: 'P1', epic: 'AAPL', price: 99, direction: 'BUY', size: 2, type: 'POSITION' });
    const before = r.container.textContent;
    act(() => usePriceStore.getState().updatePrice('AAPL', 105, 105.02, Date.now()));
    expect(r.container.textContent).not.toBe(before);
    expect(r.count()).toBeGreaterThan(1);
  });
});

describe('watchlist quotes', () => {
  beforeEach(() => {
    cleanup();
    usePriceStore.setState({ prices: {} });
    useWatchlistStore.setState({ symbols: ['AAPL', 'NVDA'], remoteWatchlistId: 'L1', pendingOps: {} });
  });

  it('shows the known quote at once and updates a row on its own tick', () => {
    usePriceStore.getState().updatePrice('AAPL', 100.5, 100.52, Date.now());
    render(<Watchlist />);
    expect(screen.getByText('100.50')).toBeTruthy();
    act(() => usePriceStore.getState().updatePrice('NVDA', 120.25, 120.27, Date.now()));
    expect(screen.getByText('120.25')).toBeTruthy();
    act(() => usePriceStore.getState().updatePrice('AAPL', 101.75, 101.77, Date.now()));
    expect(screen.getByText('101.75')).toBeTruthy();
    expect(screen.queryByText('100.50')).toBeNull();
  });
});

describe('cached time formatters', () => {
  it.each(['Asia/Bahrain', 'America/New_York', 'Europe/London'])('print what toLocaleString printed (%s)', (timeZone) => {
    const t = Date.UTC(2026, 11, 15, 14, 30) / 1000;
    const date = new Date(t * 1000);
    const intraday = chartTimeFormatters('5m', timeZone);
    const daily = chartTimeFormatters('1D', timeZone);
    expect(intraday.timeFormatter(t as any)).toBe(date.toLocaleString('en-US', { timeZone, hour12: false, month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }));
    expect(daily.timeFormatter(t as any)).toBe(date.toLocaleString('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric' }));
    expect(intraday.tickMarkFormatter(t as any, 2 as any)).toBe(date.toLocaleString('en-US', { timeZone, month: 'short', day: 'numeric' }));
    expect(intraday.tickMarkFormatter(t as any, 3 as any)).toBe(date.toLocaleString('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }));
  });
});
