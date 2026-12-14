import React from 'react';
import { render, renderHook, screen, act, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { server } from '../setup';
import { ChartHeader } from '../../src/components/ChartHeader';
import { Watchlist } from '../../src/components/Watchlist';
import { AlertsPanel } from '../../src/components/AlertsPanel';
import { CrosshairAlertButton } from '../../src/components/CrosshairAlertButton';
import { formatAlertMessage } from '../../src/components/AlertToast';
import { useChartLifecycle } from '../../src/hooks/useChartLifecycle';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useWatchlistStore } from '../../src/store/useWatchlistStore';
import { useWorkspaceStore } from '../../src/store/useWorkspaceStore';
import { useAlertStore } from '../../src/store/useAlertStore';
import { useSessionStore } from '../../src/store/useSessionStore';
import type { ChartBar } from '../../src/types';

/**
 * Prices used to be shown and plotted with 2 decimals for every symbol, so FX
 * lost precision. Precision is per instrument: from the broker's market details
 * when available, otherwise from the magnitude and decimals of its prices.
 *
 * Each test uses its own symbols: what is learned about an instrument persists.
 */

const h = vi.hoisted(() => {
  const makeSeries = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    data: vi.fn(() => []),
    applyOptions: vi.fn(),
    attachPrimitive: vi.fn(),
    createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
    removePriceLine: vi.fn(),
    priceScale: vi.fn(() => ({ applyOptions: vi.fn() })),
    coordinateToPrice: vi.fn(() => 100),
    priceToCoordinate: vi.fn(() => 10),
  });
  const timeScale = {
    getVisibleLogicalRange: vi.fn(() => null),
    setVisibleLogicalRange: vi.fn(),
    scrollToPosition: vi.fn(),
    options: vi.fn(() => ({ rightOffset: 15, barSpacing: 6 })),
    subscribeVisibleLogicalRangeChange: vi.fn(),
    unsubscribeVisibleLogicalRangeChange: vi.fn(),
    timeToCoordinate: vi.fn(() => 10),
    width: vi.fn(() => 1000),
  };
  const series = { price: makeSeries(), volume: makeSeries() };
  const chart = {
    timeScale: () => timeScale,
    priceScale: vi.fn(() => ({ applyOptions: vi.fn(), options: () => ({ autoScale: true }) })),
    applyOptions: vi.fn(),
    addCandlestickSeries: vi.fn(() => series.price),
    addHistogramSeries: vi.fn(() => series.volume),
    remove: vi.fn(),
    subscribeClick: vi.fn(),
    unsubscribeClick: vi.fn(),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    subscribeDblClick: vi.fn(),
    unsubscribeDblClick: vi.fn(),
  };
  return { series, chart };
});

vi.mock('lightweight-charts', () => ({ createChart: () => h.chart }));

vi.mock('../../src/hooks/chart/useChartPlugins', () => {
  const plugins = {
    shadingPluginRef: { current: null },
    vpPluginRef: { current: null },
    rayPluginRef: { current: null },
    rectPluginRef: { current: null },
    tradePluginRef: { current: null },
    updateShadingConfig: () => {},
    pluginVersion: 0,
  };
  return { useChartPlugins: () => plugins };
});

vi.mock('../../src/lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

const quote = (epic: string, bid: number, ask: number, timestamp = 1) =>
  act(() => usePriceStore.getState().updatePrice(epic, bid, ask, timestamp));

const headerFor = (ticker: string) => (
  <ChartHeader
    ticker={ticker}
    setTicker={() => {}}
    timeframe="5min"
    setTimeframe={() => {}}
    showEth={false}
    setShowEth={() => {}}
    showVP={false}
    setShowVP={() => {}}
    isDrawingMode={false}
    setIsDrawingMode={() => {}}
    drawType="ray"
    setDrawType={() => {}}
    groupColor="none"
    onUpdateDrawings={() => {}}
    isMaximized={false}
    onToggleMaximize={() => {}}
  />
);

const headerPrices = (container: HTMLElement) => [
  container.querySelector('.price-value.bid')?.textContent,
  container.querySelector('.price-value.ask')?.textContent,
];

beforeEach(() => {
  usePriceStore.setState({ prices: {} });
  useSessionStore.getState().clearTokens();
  useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, chartEpics: {} });
  useWorkspaceStore.setState({ selectedId: null, tickers: {}, groups: {}, groupTickers: {} });
});

afterEach(() => cleanup());

describe('chart header', () => {
  it('keeps 5 decimals for FX', () => {
    const { container } = render(headerFor('EURUSD'));
    quote('EURUSD', 1.08123, 1.08135);
    expect(headerPrices(container)).toEqual(['1.08123', '1.08135']);
  });

  it('keeps 2 decimals for a stock', () => {
    const { container } = render(headerFor('MSFT'));
    quote('MSFT', 415.2, 415.35);
    expect(headerPrices(container)).toEqual(['415.20', '415.35']);
  });

  it('keeps 3 decimals for a yen pair', () => {
    const { container } = render(headerFor('USDJPY'));
    quote('USDJPY', 151.234, 151.246);
    expect(headerPrices(container)).toEqual(['151.234', '151.246']);
  });

  it('does not drop precision when a later quote happens to end in zeros', () => {
    const { container } = render(headerFor('GBPUSD'));
    quote('GBPUSD', 1.27341, 1.27355, 1);
    quote('GBPUSD', 1.274, 1.2742, 2);
    expect(headerPrices(container)).toEqual(['1.27400', '1.27420']);
  });

  it('shows at least 4 decimals for a price below 10', () => {
    const { container } = render(headerFor('AUDNZD'));
    quote('AUDNZD', 1.09, 1.1);
    expect(headerPrices(container)).toEqual(['1.0900', '1.1000']);
  });

  it('is not fooled by binary floating point noise', () => {
    const { container } = render(headerFor('NFLX'));
    quote('NFLX', 100.1 + 0.2, 100.4);
    expect(headerPrices(container)).toEqual(['100.30', '100.40']);
  });
});

describe('market details', () => {
  it('use the broker decimalPlacesFactor, asked for once in a single batch', async () => {
    const requested: string[] = [];
    server.use(
      http.get('*/api/market/v1/markets', ({ request }) => {
        const epics = new URL(request.url).searchParams.get('epics') ?? '';
        requested.push(epics);
        return HttpResponse.json({
          marketDetails: epics.split(',').map((epic) => ({
            instrument: { epic },
            snapshot: { decimalPlacesFactor: epic === 'SILVER' ? 3 : 4 },
          })),
        });
      }),
    );
    useSessionStore.getState().setSession({ cst: 'c', securityToken: 't', environment: 'DEMO', accountId: 'A' });
    useWatchlistStore.setState({ symbols: ['SILVER', 'NATGAS'], markedSymbols: [] });

    render(<Watchlist />);
    quote('SILVER', 22, 22.02);
    quote('NATGAS', 3.1, 3.2);

    expect(await screen.findByText('22.000')).toBeInTheDocument();
    expect(screen.getByText('22.020')).toBeInTheDocument();
    expect(screen.getByText('3.1000')).toBeInTheDocument();
    expect(requested).toEqual(['SILVER,NATGAS']);
  });

  it('fall back to the price itself when the request fails', async () => {
    let calls = 0;
    server.use(
      http.get('*/api/market/v1/markets', () => {
        calls++;
        return new HttpResponse(null, { status: 500 });
      }),
    );
    useSessionStore.getState().setSession({ cst: 'c', securityToken: 't', environment: 'DEMO', accountId: 'A' });

    const { container } = render(headerFor('EURCHF'));
    quote('EURCHF', 0.93456, 0.93471);

    await waitFor(() => expect(calls).toBe(1));
    expect(headerPrices(container)).toEqual(['0.93456', '0.93471']);
  });
});

describe('watchlist', () => {
  it('formats each symbol with its own precision', () => {
    useWatchlistStore.setState({ symbols: ['NZDUSD', 'TSLA'], markedSymbols: [] });
    render(<Watchlist />);
    quote('NZDUSD', 0.60123, 0.60141);
    quote('TSLA', 250.5, 250.75);

    expect(screen.getByText('0.60123')).toBeInTheDocument();
    expect(screen.getByText('0.60141')).toBeInTheDocument();
    expect(screen.getByText('250.50')).toBeInTheDocument();
    expect(screen.getByText('250.75')).toBeInTheDocument();
  });
});

describe('alerts panel', () => {
  it('shows the live bid and the alert level with the instrument precision', () => {
    useAlertStore.getState().setChartEpic('0', 'USDCHF');
    render(<AlertsPanel />);
    quote('USDCHF', 0.88123, 0.88139, 1);
    quote('USDCHF', 0.882, 0.8822, 2);

    fireEvent.click(screen.getByRole('button', { name: 'Set Alert' }));
    fireEvent.change(document.querySelector('input[name="alertPrice"]')!, { target: { value: '0.9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));

    expect(screen.getByTestId('alert-target-epic').parentElement).toHaveTextContent('bid 0.88200');
    expect(screen.getByTestId('alert-row')).toHaveTextContent('USDCHF 0.90000');
  });

  it('never rounds away decimals the user typed', () => {
    useAlertStore.getState().addAlert('AMZN', 180.1234, 175);
    render(<AlertsPanel />);
    expect(screen.getByTestId('alert-row')).toHaveTextContent('AMZN 180.1234');
  });
});

describe('chart price axis', () => {
  const bar = (time: string, price: number): ChartBar => ({
    time, open: price, high: price, low: price, close: price, volume: 1, session: 'RTH',
  });

  const params = (ticker: string, chartData: ChartBar[]) => ({
    chartContainerRef: { current: document.createElement('div') },
    ticker,
    timeframe: '5min' as const,
    showEth: false,
    showVP: false,
    theme: 'dark' as const,
    chartData,
    boundaryTime: null,
    localMasterData: [],
    isLoadingHistory: false,
    pendingHistoryPrependRef: { current: null },
    isDrawingMode: false,
    drawType: 'ray' as const,
    rectAnchor: null,
    setRectAnchor: () => {},
    ghostPoint: null,
    setGhostPoint: () => {},
    drawings: { rays: [], rects: [] },
    onUpdateDrawings: () => {},
    chartRef: { current: null },
    priceSeriesRef: { current: null },
  });

  const lastPriceFormat = () =>
    h.series.price.applyOptions.mock.calls
      .map((call: any[]) => call[0]?.priceFormat)
      .filter(Boolean)
      .at(-1);

  it('follows the instrument on the chart, learning it from the loaded candles', () => {
    const containerRef = { current: document.createElement('div') };
    const fx = [bar('2026-03-02 15:00:00', 1.16501), bar('2026-03-02 15:05:00', 1.1651)];
    const stock = [bar('2026-03-02 15:00:00', 612.5), bar('2026-03-02 15:05:00', 613)];

    const { rerender } = renderHook((p: any) => useChartLifecycle(p), {
      initialProps: { ...params('EURGBP', fx), chartContainerRef: containerRef },
    });
    expect(lastPriceFormat()).toEqual({ type: 'price', precision: 5, minMove: 0.00001 });

    rerender({ ...params('META', []), chartContainerRef: containerRef });
    rerender({ ...params('META', stock), chartContainerRef: containerRef });
    expect(lastPriceFormat()).toEqual({ type: 'price', precision: 2, minMove: 0.01 });
  });
});

describe('alert price picked from the crosshair, and the alert toast', () => {
  const pick = (ticker: string, rawPrice: number) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const host = container.appendChild(document.createElement('div'));
    const series = { coordinateToPrice: () => rawPrice };
    render(
      <CrosshairAlertButton
        chartContainerRef={{ current: container }}
        priceSeriesRef={{ current: series } as any}
        ticker={ticker}
      />,
      { container: host },
    );
    fireEvent.mouseMove(container, { clientY: 20 });
    fireEvent.click(screen.getByTestId('crosshair-alert-btn'));
    cleanup();
    container.remove();
    // '+' creates the alert directly; return the level of the newest alert.
    return useAlertStore.getState().alerts.at(-1)?.targetPrice ?? null;
  };

  it('rounds the picked price to the instrument precision', () => {
    quote('USDZAR', 18.12345, 18.12985);
    expect(pick('USDZAR', 18.1234567891)).toBe(18.12346);
  });

  it('shows level and bid with the instrument precision', () => {
    quote('EURNOK', 11.54321, 11.54488);
    expect(
      formatAlertMessage({
        alert: { id: 'x', epic: 'EURNOK', targetPrice: 11.5, createdAt: 0, lastPrice: 11.4, triggered: true },
        currentPrice: 11.5002,
        direction: 'up',
      }),
    ).toBe('EURNOK crossed above 11.50000 (bid 11.50020)');
  });
});
