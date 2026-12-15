import { renderHook, act } from '@testing-library/react';
import { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useChartLifecycle } from '../../src/hooks/useChartLifecycle';
import { usePriceStore } from '../../src/store/usePriceStore';
import type { ChartBar } from '../../src/types';
import { seedUsShares } from '../helpers/instruments';

/**
 * Regression tests for the live-candle pipeline in useChartLifecycle:
 *  (4) live candles must survive every chartData change (setData)
 *  (5) live ticks must respect the RTH/ETH session filter
 *  ticker-switch window: a new-symbol tick must never touch the old symbol's candles
 *  viewport: infinite-scroll prepend anchors on numeric series time
 *  churn: equivalent drawings / onFocus props must not re-subscribe chart handlers
 *
 * useChartInit / useChartPlugins are replaced by stable fakes so the hook runs
 * without canvas work (keeps the suite fast; see commit 69427b1).
 */

const h = vi.hoisted(() => {
  const makeSeries = () => {
    let bars: any[] = [];
    return {
      setData: vi.fn((d: any[]) => { bars = d.map((b: any) => ({ ...b })); }),
      update: vi.fn((b: any) => {
        const last = bars[bars.length - 1];
        if (last && b.time < last.time) throw new Error('Cannot update oldest data');
        if (last && last.time === b.time) bars[bars.length - 1] = { ...b };
        else bars.push({ ...b });
      }),
      data: vi.fn(() => bars),
      applyOptions: vi.fn(),
      attachPrimitive: vi.fn(),
      createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
      removePriceLine: vi.fn(),
      priceScale: vi.fn(() => ({ applyOptions: vi.fn() })),
      coordinateToPrice: vi.fn(() => 100),
      priceToCoordinate: vi.fn(() => 10),
    };
  };
  const timeScale = {
    getVisibleLogicalRange: vi.fn(() => ({ from: 0, to: 100 })),
    setVisibleLogicalRange: vi.fn(),
    scrollToPosition: vi.fn(),
    options: vi.fn(() => ({ rightOffset: 15, barSpacing: 6 })),
    subscribeVisibleLogicalRangeChange: vi.fn(),
    unsubscribeVisibleLogicalRangeChange: vi.fn(),
    timeToCoordinate: vi.fn(() => 10),
    width: vi.fn(() => 1000),
  };
  const chart = {
    timeScale: () => timeScale,
    priceScale: vi.fn(() => ({ applyOptions: vi.fn() })),
    applyOptions: vi.fn(),
    subscribeClick: vi.fn(),
    unsubscribeClick: vi.fn(),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    subscribeDblClick: vi.fn(),
    unsubscribeDblClick: vi.fn(),
  };
  return {
    makeSeries,
    timeScale,
    chart,
    chartRef: { current: chart as any },
    priceSeriesRef: { current: null as any },
    volumeSeriesRef: { current: null as any },
    lastBarSpacingRef: { current: null },
    plugins: {
      shadingPluginRef: { current: null },
      vpPluginRef: { current: null },
      rayPluginRef: { current: null },
      rectPluginRef: { current: null },
      tradePluginRef: { current: null },
      updateShadingConfig: vi.fn(),
      pluginVersion: 0,
    },
  };
});

vi.mock('../../src/hooks/chart/useChartInit', () => ({
  useChartInit: () => ({
    chartRef: h.chartRef,
    priceSeriesRef: h.priceSeriesRef,
    volumeSeriesRef: h.volumeSeriesRef,
    lastBarSpacingRef: h.lastBarSpacingRef,
  }),
}));

vi.mock('../../src/hooks/chart/useChartPlugins', () => ({
  useChartPlugins: () => h.plugins,
}));

const sec = (s: string) => Date.parse(s.replace(' ', 'T') + 'Z') / 1000;
const ms = (s: string) => Date.parse(s.replace(' ', 'T') + 'Z');
const bar = (time: string, o: number, hi: number, lo: number, c: number): ChartBar => ({
  time, open: o, high: hi, low: lo, close: c, volume: 100, session: 'RTH',
});

const EMPTY_DRAWINGS = { rays: [], rects: [] };

function baseParams(overrides: Record<string, any> = {}) {
  return {
    chartContainerRef: { current: document.createElement('div') },
    ticker: 'AAPL',
    timeframe: '1min' as any,
    showEth: false,
    showVP: false,
    theme: 'dark' as const,
    chartData: [] as ChartBar[],
    boundaryTime: null,
    localMasterData: [],
    isLoadingHistory: false,
    pendingHistoryPrependRef: { current: null } as any,
    isDrawingMode: false,
    drawType: 'ray' as any,
    rectAnchor: null,
    setRectAnchor: vi.fn(),
    ghostPoint: null,
    setGhostPoint: vi.fn(),
    drawings: EMPTY_DRAWINGS as any,
    onUpdateDrawings: vi.fn(),
    chartRef: { current: null } as any,
    priceSeriesRef: { current: null } as any,
    onFocus: vi.fn(),
    ...overrides,
  };
}

const flushHydration = async () => {
  await act(async () => {
    await new Promise(r => setTimeout(r, 5));
  });
};

const tick = (epic: string, price: number, at: string) => {
  act(() => {
    usePriceStore.getState().updatePrice(epic, price, price + 0.02, ms(at));
  });
};

const seriesBars = () => h.priceSeriesRef.current.data() as any[];

// 2024-06-03 is a Monday in EDT (UTC-4): RTH = 13:30-20:00 UTC.
const REST_1MIN: ChartBar[] = [
  bar('2024-06-03 14:00:00', 100, 100.5, 99.5, 100),
  bar('2024-06-03 14:01:00', 100, 101.5, 99.8, 101),
  bar('2024-06-03 14:02:00', 101, 102.5, 100.8, 102),
];

describe('useChartLifecycle live candles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedUsShares('AAPL', 'MSFT');
    h.priceSeriesRef.current = h.makeSeries();
    h.volumeSeriesRef.current = h.makeSeries();
    usePriceStore.setState({ prices: {} });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('(4) live bars survive setData', () => {
    it('keeps live candles after an infinite-scroll prepend and never rewinds the last candle', async () => {
      const { rerender } = renderHook(p => useChartLifecycle(p), {
        initialProps: baseParams({ chartData: REST_1MIN }),
      });
      await flushHydration();

      tick('AAPL', 103, '2024-06-03 14:03:10');
      tick('AAPL', 104.5, '2024-06-03 14:04:05');
      tick('AAPL', 104, '2024-06-03 14:04:20');
      expect(seriesBars().map(b => b.time)).toEqual([
        sec('2024-06-03 14:00:00'), sec('2024-06-03 14:01:00'), sec('2024-06-03 14:02:00'),
        sec('2024-06-03 14:03:00'), sec('2024-06-03 14:04:00'),
      ]);

      // Infinite-scroll prepend: chartData changes, REST-only content.
      const prepended = [bar('2024-06-03 13:59:00', 99, 100, 98.5, 99.5), ...REST_1MIN];
      rerender(baseParams({ chartData: prepended }));
      await flushHydration();

      const afterPrepend = seriesBars();
      expect(afterPrepend.map(b => b.time)).toEqual([
        sec('2024-06-03 13:59:00'), sec('2024-06-03 14:00:00'), sec('2024-06-03 14:01:00'),
        sec('2024-06-03 14:02:00'), sec('2024-06-03 14:03:00'), sec('2024-06-03 14:04:00'),
      ]);
      expect(afterPrepend[5]).toMatchObject({ open: 104.5, high: 104.5, low: 104, close: 104 });

      // The next tick in the 14:04 bucket must extend the existing live candle,
      // not restart it from the last REST bar.
      tick('AAPL', 104.2, '2024-06-03 14:04:40');
      const last = seriesBars()[seriesBars().length - 1];
      expect(last).toMatchObject({ time: sec('2024-06-03 14:04:00'), open: 104.5, high: 104.5, low: 104, close: 104.2 });
    });

    it('lets REST win for completed bars and merges the forming bar on a re-sync', async () => {
      const { rerender } = renderHook(p => useChartLifecycle(p), {
        initialProps: baseParams({ chartData: REST_1MIN }),
      });
      await flushHydration();

      tick('AAPL', 102.2, '2024-06-03 14:02:30'); // extends REST 14:02
      tick('AAPL', 103, '2024-06-03 14:03:10');
      tick('AAPL', 103.7, '2024-06-03 14:03:40');
      tick('AAPL', 104, '2024-06-03 14:04:05');

      // Re-sync (reconnect / visibility) now returns 14:03 from REST.
      const resynced = [...REST_1MIN, bar('2024-06-03 14:03:00', 102.9, 103.9, 102.7, 103.6)];
      rerender(baseParams({ chartData: resynced }));
      await flushHydration();

      const bars = seriesBars();
      expect(bars.map(b => b.time)).toEqual([
        sec('2024-06-03 14:00:00'), sec('2024-06-03 14:01:00'), sec('2024-06-03 14:02:00'),
        sec('2024-06-03 14:03:00'), sec('2024-06-03 14:04:00'),
      ]);
      expect(bars[4]).toMatchObject({ open: 104, high: 104, low: 104, close: 104 });
      // 14:03 is REST's last bar: REST open, widest range, latest close.
      expect(bars[3]).toMatchObject({ open: 102.9, high: 103.9, low: 102.7 });
    });

    it('keeps ETH-session live candles across an ETH toggle (off and back on)', async () => {
      const ethData = [...REST_1MIN, bar('2024-06-03 20:29:00', 102, 102.2, 101.9, 102.1)];
      ethData[3].session = 'POST';
      const { rerender } = renderHook(p => useChartLifecycle(p), {
        initialProps: baseParams({ showEth: true, chartData: ethData }),
      });
      await flushHydration();

      tick('AAPL', 102.4, '2024-06-03 20:30:15'); // POST tick -> new live candle on ETH chart
      expect(seriesBars()[seriesBars().length - 1]).toMatchObject({ time: sec('2024-06-03 20:30:00'), close: 102.4 });

      // ETH off: RTH-only chart must not show the POST live candle.
      rerender(baseParams({ showEth: false, chartData: REST_1MIN.slice() }));
      await flushHydration();
      expect(seriesBars().map(b => b.time)).not.toContain(sec('2024-06-03 20:30:00'));

      // ETH on again: the POST live candle is still there.
      rerender(baseParams({ showEth: true, chartData: ethData.slice() }));
      await flushHydration();
      expect(seriesBars()[seriesBars().length - 1]).toMatchObject({ time: sec('2024-06-03 20:30:00'), close: 102.4 });
    });
  });

  describe('(5) session filter for live ticks', () => {
    it('ignores post-market ticks on an RTH-only intraday chart', async () => {
      renderHook(p => useChartLifecycle(p), { initialProps: baseParams({ chartData: REST_1MIN }) });
      await flushHydration();

      tick('AAPL', 150, '2024-06-03 20:30:10'); // 16:30 EDT -> POST
      expect(seriesBars()).toHaveLength(3);
      expect(seriesBars()[2]).toMatchObject({ high: 102.5, close: 102 });
    });

    it('does not let pre/post ticks change the RTH high/low/close of a 1D bar', async () => {
      const daily = [
        bar('2024-05-31 00:00:00', 95, 99, 94, 98),
        bar('2024-06-03 00:00:00', 98, 105, 97, 104),
      ];
      renderHook(p => useChartLifecycle(p), { initialProps: baseParams({ timeframe: '1D', chartData: daily }) });
      await flushHydration();

      tick('AAPL', 110, '2024-06-03 21:00:00'); // 17:00 EDT -> POST
      tick('AAPL', 90, '2024-06-03 11:00:00'); // 07:00 EDT -> PRE
      expect(seriesBars()[1]).toMatchObject({ high: 105, low: 97, close: 104 });

      tick('AAPL', 106, '2024-06-03 15:00:00'); // 11:00 EDT -> RTH
      expect(seriesBars()[1]).toMatchObject({ high: 106, low: 97, close: 106 });
    });

    it('applies the filter after toggling ETH off (showEth is a dependency)', async () => {
      const { rerender } = renderHook(p => useChartLifecycle(p), {
        initialProps: baseParams({ showEth: true, chartData: REST_1MIN }),
      });
      await flushHydration();
      rerender(baseParams({ showEth: false, chartData: REST_1MIN.slice() }));
      await flushHydration();

      tick('AAPL', 150, '2024-06-03 20:31:00');
      expect(seriesBars().map(b => b.close)).not.toContain(150);
    });

    it('still accepts post-market ticks when ETH is shown', async () => {
      renderHook(p => useChartLifecycle(p), { initialProps: baseParams({ showEth: true, chartData: REST_1MIN }) });
      await flushHydration();
      tick('AAPL', 103, '2024-06-03 20:30:10');
      expect(seriesBars()[seriesBars().length - 1]).toMatchObject({ time: sec('2024-06-03 20:30:00'), close: 103 });
    });
  });

  describe('live 1D candles belong to the trading date, not the UTC date', () => {
    const daily = [
      bar('2026-12-02 00:00:00', 98, 100, 97, 99),
      bar('2026-12-03 00:00:00', 99, 101, 98, 100),
    ];
    const mountDaily = async (ticker: string) => {
      renderHook(p => useChartLifecycle(p), {
        initialProps: baseParams({ ticker, timeframe: '1D', showEth: true, chartData: daily }),
      });
      await flushHydration();
    };
    const days = () => seriesBars().map(b => new Date(b.time * 1000).toISOString().slice(0, 10));

    it('keeps post-market ticks after 00:00 UTC on the same New York day (winter, UTC-5)', async () => {
      await mountDaily('AAPL');

      tick('AAPL', 103, '2026-12-04 00:30:00'); // Dec 3, 19:30 ET

      expect(days()).toEqual(['2026-12-02', '2026-12-03']);
      expect(seriesBars()[1]).toMatchObject({ time: sec('2026-12-03 00:00:00'), open: 99, high: 103, close: 103 });
    });

    it('starts the next daily candle at New York midnight', async () => {
      await mountDaily('AAPL');

      tick('AAPL', 102, '2026-12-04 04:59:59'); // Dec 3, 23:59:59 ET
      tick('AAPL', 104, '2026-12-04 05:00:00'); // Dec 4, 00:00 ET

      expect(days()).toEqual(['2026-12-02', '2026-12-03', '2026-12-04']);
      expect(seriesBars()[1]).toMatchObject({ close: 102 });
      expect(seriesBars()[2]).toMatchObject({ time: sec('2026-12-04 00:00:00'), open: 104, close: 104 });
    });

    it('still rolls 24h instruments at 00:00 UTC', async () => {
      await mountDaily('BTCUSD');

      tick('BTCUSD', 103, '2026-12-04 00:30:00');

      expect(days()).toEqual(['2026-12-02', '2026-12-03', '2026-12-04']);
    });
  });

  describe('ticker switch window', () => {
    it('never applies a new-symbol tick to the previous symbol candles', async () => {
      const { rerender } = renderHook(
        (p: any) => {
          const r = useChartLifecycle(p);
          // Runs after every effect of useChartLifecycle in the same commit:
          // emulates a WS quote landing before the hydration flag re-renders.
          useEffect(() => {
            if (p.emit) usePriceStore.getState().updatePrice(p.emit.epic, p.emit.price, p.emit.price, ms(p.emit.at));
          }, [p.emit]);
          return r;
        },
        { initialProps: baseParams({ chartData: REST_1MIN }) as any },
      );
      await flushHydration();
      const before = seriesBars().map(b => ({ ...b }));

      // Ticker switched; chartData is still the previous symbol's array for this render.
      rerender({ ...baseParams({ ticker: 'MSFT', chartData: REST_1MIN }), emit: { epic: 'MSFT', price: 420, at: '2024-06-03 14:02:30' } } as any);
      await flushHydration();

      expect(seriesBars()).toEqual(before);
      expect(h.priceSeriesRef.current.update).not.toHaveBeenCalled();
    });

    it('clears the previous symbol and merges ticks received during the load', async () => {
      const { rerender } = renderHook(p => useChartLifecycle(p), { initialProps: baseParams({ chartData: REST_1MIN }) });
      await flushHydration();

      rerender(baseParams({ ticker: 'MSFT', chartData: [] }));
      await flushHydration();
      expect(seriesBars()).toEqual([]);

      tick('MSFT', 421, '2024-06-03 14:03:05'); // arrives while MSFT history is loading
      const msft = [
        bar('2024-06-03 14:02:00', 419, 420, 418, 419.5),
        bar('2024-06-03 14:03:00', 419.5, 420.5, 419, 420),
      ];
      rerender(baseParams({ ticker: 'MSFT', chartData: msft }));
      await flushHydration();

      expect(seriesBars()[1]).toMatchObject({ time: sec('2024-06-03 14:03:00'), open: 419.5, high: 421, close: 421 });
      expect(seriesBars().every(b => b.close > 400)).toBe(true);
    });
  });

  describe('viewport prepend anchoring', () => {
    it('leaves the view alone when older bars are prepended (the chart keeps the same bars in view)', async () => {
      const day = (i: number) => {
        const d = new Date(Date.UTC(2023, 0, 1) + i * 86400000);
        return d.toISOString().slice(0, 10) + ' 00:00:00';
      };
      const initial = Array.from({ length: 100 }, (_, i) => bar(day(i), 1, 2, 0.5, 1.5));
      const pendingRef = { current: null as any };
      // Same refs on every render, as in ChartUnit: a new container ref would rebuild the chart.
      const stable = baseParams({ timeframe: '1D', chartData: initial, pendingHistoryPrependRef: pendingRef });
      const { rerender } = renderHook(p => useChartLifecycle(p), { initialProps: stable });
      await flushHydration();
      h.timeScale.setVisibleLogicalRange.mockClear();
      h.timeScale.scrollToPosition.mockClear();

      const older = Array.from({ length: 50 }, (_, i) => bar(day(i - 50), 1, 2, 0.5, 1.5));
      // useChartData stores the series' first time, which is a unix-seconds number.
      pendingRef.current = { oldFirstTime: sec(day(0)), oldLogicalRange: { from: 0, to: 100 } };
      rerender({ ...stable, chartData: [...older, ...initial] });

      await flushHydration();

      expect(pendingRef.current).toBeNull();
      expect(h.timeScale.setVisibleLogicalRange).not.toHaveBeenCalled();
      expect(h.timeScale.scrollToPosition).not.toHaveBeenCalled();
    });
  });

  describe('per-render churn', () => {
    it('registers drawing (double-click) handlers on mount', () => {
      renderHook(p => useChartLifecycle(p), { initialProps: baseParams() });
      expect(h.chart.subscribeDblClick).toHaveBeenCalled();
    });

    it('does not re-subscribe chart handlers for equivalent drawings / onFocus props', () => {
      // Everything else stays referentially stable, as in ChartUnit (state setters,
      // container ref, memoised onUpdateDrawings); only the two churny props vary.
      const stable = baseParams();
      const { rerender } = renderHook(p => useChartLifecycle(p), {
        initialProps: { ...stable, drawings: { rays: [], rects: [] }, onFocus: () => {} },
      });
      const clicks = h.chart.subscribeClick.mock.calls.length;
      const dbl = h.chart.subscribeDblClick.mock.calls.length;
      const shading = h.plugins.updateShadingConfig.mock.calls.length;

      for (let i = 0; i < 3; i++) {
        rerender({ ...stable, drawings: { rays: [], rects: [] }, onFocus: () => {} });
      }

      expect(h.chart.subscribeClick.mock.calls.length).toBe(clicks);
      expect(h.chart.subscribeDblClick.mock.calls.length).toBe(dbl);
      expect(h.plugins.updateShadingConfig.mock.calls.length).toBe(shading);
    });
  });
});
