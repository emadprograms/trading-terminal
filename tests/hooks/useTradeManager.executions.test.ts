import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useTradeManager } from '../../src/hooks/useTradeManager';
import { useTradeStore } from '../../src/store/useTradeStore';
import type { Execution } from '../../src/types/trade';
import type { ChartBar, Timeframe } from '../../src/types';
import { seedUsShares } from '../helpers/instruments';

/**
 * Regression tests for issue (2) of chart-execution-markers:
 * executions must be mapped to the bar that contains the fill, using the chart's
 * bucketing, and verified against the SERIES data (which includes live candles
 * added through series.update() that never reach chartData).
 */

const sec = (iso: string) => Date.parse(iso) / 1000;
const ms = (iso: string) => Date.parse(iso);
const toChartTime = (iso: string) => iso.replace('T', ' ').replace(/\.\d+Z$|Z$/, '');

type SeriesBar = { time: number; open: number; high: number; low: number; close: number };

function bar(iso: string, low = 99, high = 101): SeriesBar {
  return { time: sec(iso), open: 100, high, low, close: 100 };
}
function chartBar(iso: string, low = 99, high = 101): ChartBar {
  return { time: toChartTime(iso), open: 100, high, low, close: 100, volume: 0, session: 'RTH' } as ChartBar;
}

function makeSeries(bars: SeriesBar[]) {
  const handlers = new Set<(scope: 'full' | 'update') => void>();
  return {
    bars,
    data: vi.fn(() => bars.slice()),
    dataByIndex: vi.fn((i: number, dir?: number) => {
      if (i >= bars.length && dir === -1) return bars[bars.length - 1] ?? null;
      return bars[i] ?? null;
    }),
    subscribeDataChanged: vi.fn((h: any) => { handlers.add(h); }),
    unsubscribeDataChanged: vi.fn((h: any) => { handlers.delete(h); }),
    fire(scope: 'full' | 'update') { handlers.forEach(h => h(scope)); },
    priceToCoordinate: vi.fn((p: number) => p),
  };
}

function fill(id: string, iso: string, epic = 'AAPL'): Execution {
  return { id, dealId: id, epic, size: 1, price: 100, direction: 'BUY', timestamp: ms(iso), action: 'ENTRY' };
}

function setup(opts: {
  ticker?: string;
  timeframe: Timeframe;
  showEth?: boolean;
  chartData: ChartBar[];
  series: ReturnType<typeof makeSeries> | null;
  executions: Execution[];
}) {
  useTradeStore.setState({ executions: opts.executions, positions: [], pendingOrders: {} } as any);
  const params = {
    ticker: opts.ticker ?? 'AAPL',
    timeframe: opts.timeframe,
    showEth: opts.showEth ?? false,
    chartData: opts.chartData,
    chartContainerRef: { current: document.createElement('div') } as any,
    chartRef: { current: null } as any,
    priceSeriesRef: { current: opts.series } as any,
    tradePluginRef: { current: { setItems: vi.fn(), setHoveredExecutions: vi.fn(), registerBadgeRef: vi.fn() } } as any,
    pluginVersion: 1,
  };
  return renderHook((p: typeof params) => useTradeManager(p), { initialProps: params });
}

const execMarkers = (markers: any[]) => markers.filter(m => m.type === 'EXECUTION');

beforeEach(() => {
  seedUsShares('AAPL');
  useTradeStore.setState({ executions: [], positions: [], pendingOrders: {} } as any);
});

describe('useTradeManager execution markers (issue 2)', () => {
  // AAPL, Dec 3 2026 (EST, UTC-5). REST data loaded at 10:00 ET = 15:00Z.
  const restIso = ['2026-12-03T14:50:00Z', '2026-12-03T14:55:00Z', '2026-12-03T15:00:00Z'];

  it('maps a fill to the live candle that only exists in series data (not the last REST bar)', () => {
    const series = makeSeries([...restIso.map(i => bar(i)), bar('2026-12-03T15:05:00Z'), bar('2026-12-03T15:30:00Z', 95, 106)]);
    const { result } = setup({
      timeframe: '5min',
      chartData: restIso.map(i => chartBar(i)),
      series,
      executions: [fill('e1', '2026-12-03T15:31:20Z')],
    });

    const [m] = execMarkers(result.current.markers);
    expect(m).toBeDefined();
    expect(m.time).toBe(sec('2026-12-03T15:30:00Z'));
    expect(m.candleLow).toBe(95);
    expect(m.candleHigh).toBe(106);
  });

  it('emits no marker for a fill older than the first loaded bar', () => {
    const series = makeSeries(restIso.map(i => bar(i)));
    const { result } = setup({
      timeframe: '5min',
      chartData: restIso.map(i => chartBar(i)),
      series,
      executions: [fill('old', '2026-12-01T15:00:00Z')],
    });
    expect(execMarkers(result.current.markers)).toEqual([]);
  });

  it('emits no marker (and no fractional time) while the chart has no data', () => {
    const { result } = setup({
      timeframe: '5min',
      chartData: [],
      series: makeSeries([]),
      executions: [fill('e1', '2026-12-03T15:01:20.500Z')],
    });
    expect(execMarkers(result.current.markers)).toEqual([]);
  });

  it('hides a pre-market fill on an RTH-only chart instead of snapping to the previous session', () => {
    const prevSessionIso = '2026-12-02T20:55:00Z'; // 15:55 ET, last bar of previous session
    const all = [prevSessionIso, ...restIso];
    const series = makeSeries(all.map(i => bar(i)));
    const { result } = setup({
      timeframe: '5min',
      showEth: false,
      chartData: all.map(i => chartBar(i)),
      series,
      executions: [fill('pre', '2026-12-03T13:00:00Z')], // 08:00 ET
    });
    expect(execMarkers(result.current.markers)).toEqual([]);
  });

  it('puts an evening ET fill on its New York trading day on 1D charts', () => {
    const days = ['2026-12-02T00:00:00Z', '2026-12-03T00:00:00Z', '2026-12-04T00:00:00Z'];
    const series = makeSeries(days.map(i => bar(i)));
    const { result } = setup({
      timeframe: '1D',
      chartData: days.map(i => chartBar(i)),
      series,
      executions: [fill('eve', '2026-12-04T00:30:00Z')], // Dec 3 19:30 ET
    });
    const [m] = execMarkers(result.current.markers);
    expect(m?.time).toBe(sec('2026-12-03T00:00:00Z'));
  });

  it('shows the marker once the live candle for the fill is created', () => {
    const series = makeSeries(restIso.map(i => bar(i)));
    const { result } = setup({
      timeframe: '5min',
      chartData: restIso.map(i => chartBar(i)),
      series,
      executions: [fill('e1', '2026-12-03T15:06:00Z')],
    });
    expect(execMarkers(result.current.markers)).toEqual([]);

    act(() => {
      series.bars.push(bar('2026-12-03T15:05:00Z', 90, 110));
      series.fire('update');
    });

    const [m] = execMarkers(result.current.markers);
    expect(m?.time).toBe(sec('2026-12-03T15:05:00Z'));
    expect(m?.candleLow).toBe(90);
  });

  it('does not use series data that still belongs to the previous chartData (setData pending)', () => {
    // Series still holds another symbol's bars that happen to share timestamps
    const stale = makeSeries(['2026-12-03T15:00:00Z', '2026-12-03T15:05:00Z'].map(i => bar(i, 1, 2)));
    const { result } = setup({
      timeframe: '5min',
      chartData: restIso.map(i => chartBar(i)),
      series: stale,
      executions: [fill('e1', '2026-12-03T15:06:00Z')],
    });
    expect(execMarkers(result.current.markers)).toEqual([]);
  });
});
