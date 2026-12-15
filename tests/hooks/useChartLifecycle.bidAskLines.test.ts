import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useChartLifecycle, bidLineColor } from '../../src/hooks/useChartLifecycle';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { seedUsShares } from '../helpers/instruments';

/** BID/ASK lines must show from the quote already known, without waiting for the chart's next tick. */

const h = vi.hoisted(() => {
  const makeSeries = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    data: vi.fn(() => []),
    dataByIndex: vi.fn(() => null),
    applyOptions: vi.fn(),
    attachPrimitive: vi.fn(),
    createPriceLine: vi.fn((o: any) => ({ options: o, applyOptions: vi.fn() })),
    removePriceLine: vi.fn(),
    priceScale: vi.fn(() => ({ applyOptions: vi.fn() })),
    coordinateToPrice: vi.fn(() => 100),
    priceToCoordinate: vi.fn(() => 10),
  });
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
    subscribeClick: vi.fn(), unsubscribeClick: vi.fn(),
    subscribeCrosshairMove: vi.fn(), unsubscribeCrosshairMove: vi.fn(),
    subscribeDblClick: vi.fn(), unsubscribeDblClick: vi.fn(),
  };
  return {
    makeSeries,
    chartRef: { current: chart as any },
    priceSeriesRef: { current: null as any },
    volumeSeriesRef: { current: null as any },
    lastBarSpacingRef: { current: null },
    plugins: {
      shadingPluginRef: { current: null }, vpPluginRef: { current: null },
      rayPluginRef: { current: null }, rectPluginRef: { current: null },
      tradePluginRef: { current: null }, updateShadingConfig: vi.fn(), pluginVersion: 0,
    },
  };
});

vi.mock('../../src/hooks/chart/useChartInit', () => ({
  useChartInit: () => ({
    chartRef: h.chartRef, priceSeriesRef: h.priceSeriesRef,
    volumeSeriesRef: h.volumeSeriesRef, lastBarSpacingRef: h.lastBarSpacingRef,
  }),
}));
vi.mock('../../src/hooks/chart/useChartPlugins', () => ({ useChartPlugins: () => h.plugins }));

function params() {
  return {
    chartContainerRef: { current: document.createElement('div') },
    ticker: 'AAPL', timeframe: '1min' as any, showEth: false, showVP: false, theme: 'dark' as const,
    chartData: [{ time: '2024-06-03 14:00:00', open: 100, high: 101, low: 99, close: 100, volume: 1, session: 'RTH' }] as any[], boundaryTime: null, localMasterData: [], isLoadingHistory: false,
    pendingHistoryPrependRef: { current: null } as any, isDrawingMode: false, drawType: 'ray' as any,
    rectAnchor: null, setRectAnchor: vi.fn(), ghostPoint: null, setGhostPoint: vi.fn(),
    drawings: { rays: [], rects: [] } as any, onUpdateDrawings: vi.fn(),
    chartRef: { current: null } as any, priceSeriesRef: { current: null } as any, onFocus: vi.fn(),
  };
}

const titles = () => h.priceSeriesRef.current.createPriceLine.mock.calls.map((c: any[]) => c[0].title);

describe('BID/ASK price lines', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedUsShares('AAPL');
    h.priceSeriesRef.current = h.makeSeries();
    h.volumeSeriesRef.current = h.makeSeries();
    usePriceStore.setState({ prices: {} });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('draws both lines from the known quote without waiting for a new tick', async () => {
    usePriceStore.getState().updatePrice('AAPL', 100, 100.02, Date.now());
    renderHook(p => useChartLifecycle(p), { initialProps: params() });
    await act(async () => { await new Promise(r => setTimeout(r, 5)); });
    expect(titles()).toEqual(expect.arrayContaining(['BID', 'ASK']));
  });

  it('brings the lines back when Price lines is set back to Both, with no new tick', async () => {
    usePriceStore.getState().updatePrice('AAPL', 100, 100.02, Date.now());
    renderHook(p => useChartLifecycle(p), { initialProps: params() });
    await act(async () => { await new Promise(r => setTimeout(r, 5)); });
    act(() => useSettingsStore.getState().updateChartSettings('AAPL', { priceLines: 'none' }));
    h.priceSeriesRef.current.createPriceLine.mockClear();
    act(() => useSettingsStore.getState().updateChartSettings('AAPL', { priceLines: 'both' }));
    expect(titles()).toEqual(expect.arrayContaining(['BID', 'ASK']));
  });
});

describe('BID/ASK line colours', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedUsShares('AAPL');
    h.priceSeriesRef.current = h.makeSeries();
    h.volumeSeriesRef.current = h.makeSeries();
    usePriceStore.setState({ prices: {} });
    useSettingsStore.getState().updateChartSettings('AAPL', { priceLines: 'both' });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('recolour when the theme changes, with no new tick', async () => {
    usePriceStore.getState().updatePrice('AAPL', 100, 100.02, Date.now());
    const { rerender } = renderHook(p => useChartLifecycle(p), { initialProps: params() });
    await act(async () => { await new Promise(r => setTimeout(r, 5)); });
    const lines = h.priceSeriesRef.current.createPriceLine.mock.results.map((r: any) => r.value);
    const [bid, ask] = ['BID', 'ASK'].map(t => lines.find((l: any) => l.options.title === t));
    expect(bid.options.color).toBe(bidLineColor('dark'));

    rerender({ ...params(), theme: 'light' });
    expect(bid.applyOptions).toHaveBeenLastCalledWith({ color: '#999999' });
    expect(ask.applyOptions).toHaveBeenLastCalledWith({ color: '#555555' });
  });
});
