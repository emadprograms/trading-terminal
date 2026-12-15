import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useChartLifecycle } from '../../src/hooks/useChartLifecycle';
import { usePriceStore } from '../../src/store/usePriceStore';
import type { ChartBar } from '../../src/types';
import { US_SHARE, loadMarketDetails } from '../helpers/market-details';
import { useWorkspaceStore } from '../../src/store/useWorkspaceStore';

/**
 * Load order for instrument-session-classification: live candles built before
 * the instrument was classified must follow the new rules afterwards, and an
 * unclassified instrument loses no ticks at any hour.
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
vi.mock('../../src/hooks/chart/useChartPlugins', () => ({ useChartPlugins: () => h.plugins }));

const sec = (s: string) => Date.parse(s.replace(' ', 'T') + 'Z') / 1000;
const ms = (s: string) => Date.parse(s.replace(' ', 'T') + 'Z');
const bar = (time: string, price: number): ChartBar => ({
  time, open: price, high: price, low: price, close: price, volume: 1, session: 'RTH',
});

// 2024-06-03 is a Monday in EDT (UTC-4): US regular session = 13:30-20:00 UTC.
const REST = [bar('2024-06-03 14:00:00', 100), bar('2024-06-03 14:01:00', 101)];

const stable = {
  chartContainerRef: { current: document.createElement('div') },
  showVP: false,
  theme: 'dark' as const,
  boundaryTime: null,
  localMasterData: [],
  isLoadingHistory: false,
  pendingHistoryPrependRef: { current: null } as any,
  isDrawingMode: false,
  drawType: 'ray' as const,
  rectAnchor: null,
  setRectAnchor: () => {},
  ghostPoint: null,
  setGhostPoint: () => {},
  drawings: { rays: [], rects: [] },
  onUpdateDrawings: () => {},
  chartRef: { current: null } as any,
  priceSeriesRef: { current: null } as any,
};

const flush = () => act(async () => { await new Promise(r => setTimeout(r, 5)); });
const tick = (epic: string, price: number, at: string) =>
  act(() => { usePriceStore.getState().updatePrice(epic, price, price + 0.02, ms(at)); });
const seriesTimes = () => (h.priceSeriesRef.current.data() as any[]).map(b => b.time);
const days = () => seriesTimes().map(t => new Date(t * 1000).toISOString().slice(0, 10));

const mount = async (overrides: Record<string, any>) => {
  const base = { ...stable, showEth: false, timeframe: '1min' as const, ...overrides };
  const view = renderHook((p: any) => useChartLifecycle(p), { initialProps: base as any });
  await flush();
  // As useChartData does on a classification or ETH change: a new chartData array.
  const update = async (changes: Record<string, any> = {}) => {
    Object.assign(base, changes);
    view.rerender({ ...base, chartData: (base as any).chartData.slice() });
    await flush();
  };
  return { ...view, update };
};

describe('useChartLifecycle and instrument classification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.priceSeriesRef.current = h.makeSeries();
    h.volumeSeriesRef.current = h.makeSeries();
    usePriceStore.setState({ prices: {} });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each(['GOLD', 'EURGBP', 'DE40'])('draws %s ticks outside US hours on an RTH chart', async epic => {
    await mount({ ticker: epic, chartData: REST });

    tick(epic, 103, '2024-06-03 20:30:10');

    expect(seriesTimes()).toContain(sec('2024-06-03 20:30:00'));
  });

  it('re-filters live candles built before the instrument was identified as a US share', async () => {
    const view = await mount({ ticker: 'LATEC', chartData: REST });
    tick('LATEC', 102, '2024-06-03 14:02:10');
    tick('LATEC', 103, '2024-06-03 20:30:10'); // 16:30 EDT
    expect(seriesTimes()).toContain(sec('2024-06-03 20:30:00'));

    await act(() => loadMarketDetails({ LATEC: US_SHARE }));
    await view.update();

    expect(seriesTimes()).toEqual([sec('2024-06-03 14:00:00'), sec('2024-06-03 14:01:00'), sec('2024-06-03 14:02:00')]);

    tick('LATEC', 104, '2024-06-03 20:31:10');
    expect(seriesTimes()).not.toContain(sec('2024-06-03 20:31:00'));

    // The extended-hours candles were kept for the ETH view.
    await view.update({ showEth: true });
    expect(seriesTimes()).toEqual(expect.arrayContaining([sec('2024-06-03 20:30:00'), sec('2024-06-03 20:31:00')]));
  });

  it('turns on session shading once classified, while intraday axis labels follow the time zone chosen in Settings', async () => {
    useWorkspaceStore.setState({ clockTimeZone: 'UTC' });
    const view = await mount({ ticker: 'LATEF', chartData: REST, showEth: true });
    const axisLabel = () => {
      const options = h.chart.applyOptions.mock.calls.map((c: any[]) => c[0]).filter((o: any) => o?.localization).at(-1);
      return options.localization.timeFormatter(sec('2024-06-03 15:00:00')) as string;
    };
    expect(axisLabel()).toContain('15:00');
    expect(h.plugins.updateShadingConfig).toHaveBeenLastCalledWith(false);

    await act(() => loadMarketDetails({ LATEF: US_SHARE }));
    await view.update();

    expect(axisLabel()).toContain('15:00');
    expect(h.plugins.updateShadingConfig).toHaveBeenLastCalledWith(true);

    await act(() => useWorkspaceStore.setState({ clockTimeZone: 'America/New_York' }));
    await view.update();
    expect(axisLabel()).toContain('11:00');

    await act(() => useWorkspaceStore.setState({ clockTimeZone: 'Asia/Bahrain' }));
    await view.update();
    expect(axisLabel()).toContain('18:00');
  });

  it('drops a daily live bar that was dated by the UTC day before classification', async () => {
    const daily = [bar('2026-12-02 00:00:00', 98), bar('2026-12-03 00:00:00', 99)];
    const view = await mount({ ticker: 'LATED', timeframe: '1D', showEth: true, chartData: daily });
    tick('LATED', 103, '2026-12-04 00:30:00');
    expect(days()).toEqual(['2026-12-02', '2026-12-03', '2026-12-04']);

    await act(() => loadMarketDetails({ LATED: US_SHARE }));
    await view.update();
    expect(days()).toEqual(['2026-12-02', '2026-12-03']);

    tick('LATED', 104, '2026-12-04 00:31:00'); // Dec 3, 19:31 ET
    expect(days()).toEqual(['2026-12-02', '2026-12-03']);
    expect((h.priceSeriesRef.current.data() as any[])[1]).toMatchObject({ close: 104 });
  });
});
