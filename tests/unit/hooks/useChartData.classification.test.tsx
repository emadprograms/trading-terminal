import { renderHook, act, waitFor } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useChartData } from '../../../src/hooks/useChartData';
import { server } from '../../setup';
import { US_SHARE, authenticate, loadMarketDetails } from '../../helpers/market-details';

/**
 * Load order for instrument-session-classification: candles are usually on
 * screen before the broker's market details say what the instrument is.
 * REAL syncCoordinator, data adapter and API client; REST served by MSW.
 */

const h = vi.hoisted(() => ({ ticker: '' }));

vi.mock('../../../src/lib/ws-manager', () => ({
  wsManager: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    onConnect: vi.fn(() => () => {}),
    beginTickBuffer: vi.fn(() => 1),
    endTickBuffer: vi.fn(() => []),
  },
}));
vi.mock('../../../src/store/useWorkspaceStore', () => ({
  useWorkspaceStore: vi.fn((selector: any) =>
    selector({ groups: {}, groupTickers: {}, tickers: { '1': h.ticker }, setTimeframe: () => {}, setTicker: () => {} }),
  ),
}));

// 2024-06-03 is a Monday in EDT (UTC-4): US regular session = 13:30-20:00 UTC.
const candle = (time: string, high: number, low: number) => ({
  snapshotTime: time,
  snapshotTimeUTC: time,
  openPrice: { bid: 100, ask: 100 },
  highPrice: { bid: high, ask: high },
  lowPrice: { bid: low, ask: low },
  closePrice: { bid: 100, ask: 100 },
  lastTradedVolume: 1,
});

const PRICES: Record<string, ReturnType<typeof candle>[]> = {
  MINUTE_5: [candle('2024-06-03T11:00:00', 101, 99), candle('2024-06-03T15:00:00', 102, 98), candle('2024-06-03T20:30:00', 103, 97)],
  DAY: [candle('2024-05-31T00:00:00', 120, 80), candle('2024-06-03T00:00:00', 999, 1)],
  MINUTE_30: [candle('2024-06-03T11:00:00', 500, 99), candle('2024-06-03T15:00:00', 110, 90), candle('2024-06-03T20:30:00', 101, 5)],
};

let requested: string[] = [];
let companionDelayMs = 0;

const params = (ticker: string, initialTf: '5min' | '1D', initialEth = false) => ({
  id: 1,
  initialTicker: ticker,
  initialTf,
  initialEth,
  groupColor: 'none' as const,
  chartRef: { current: null } as any,
  priceSeriesRef: { current: null } as any,
});

const mount = (ticker: string, tf: '5min' | '1D', eth = false) => {
  h.ticker = ticker;
  const p = params(ticker, tf, eth);
  return renderHook(() => useChartData(p));
};

const times = (result: { current: ReturnType<typeof useChartData> }) => result.current.chartData.map(b => b.time);
const pause = (ms: number) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
const requestsFor = (ticker: string, resolution: string) =>
  requested.filter(r => r === `${ticker} ${resolution}`).length;

describe('useChartData when classification arrives after the candles', () => {
  beforeEach(() => {
    requested = [];
    companionDelayMs = 0;
    server.use(
      http.get('*/api/market/v1/prices/:epic', async ({ request, params: path }) => {
        const resolution = new URL(request.url).searchParams.get('resolution')!;
        requested.push(`${path.epic} ${resolution}`);
        if (resolution === 'MINUTE_30') await delay(companionDelayMs);
        return HttpResponse.json({ prices: PRICES[resolution] ?? [] });
      }),
    );
    authenticate();
  });

  it('shows every bar of an unclassified instrument, then filters to regular hours', async () => {
    const { result, unmount } = mount('LATEA', '5min');
    await waitFor(() => expect(result.current.chartData.length).toBeGreaterThan(0));
    expect(times(result)).toEqual(['2024-06-03 11:00:00', '2024-06-03 15:00:00', '2024-06-03 20:30:00']);

    await act(() => loadMarketDetails({ LATEA: US_SHARE }));

    expect(times(result)).toEqual(['2024-06-03 15:00:00']);
    expect(requestsFor('LATEA', 'MINUTE_5')).toBe(1); // re-filtered, not re-downloaded
    unmount();
  });

  it('keeps extended-hours bars on an ETH chart once classified', async () => {
    const { result, unmount } = mount('LATEB', '5min', true);
    await waitFor(() => expect(result.current.chartData.length).toBe(3));

    await act(() => loadMarketDetails({ LATEB: US_SHARE }));

    expect(result.current.chartData).toHaveLength(3);
    unmount();
  });

  it('loads the 30-minute companion and rebuilds the regular-hours daily bar once classified', async () => {
    const { result, unmount } = mount('LATEC', '1D');
    await waitFor(() => expect(result.current.chartData.length).toBe(2));
    await pause(500);
    expect(requestsFor('LATEC', 'MINUTE_30')).toBe(0);
    expect(result.current.chartData[1]).toMatchObject({ high: 999, low: 1 });

    await act(() => loadMarketDetails({ LATEC: US_SHARE }));

    await waitFor(() => expect(result.current.chartData[1]).toMatchObject({ high: 110, low: 90 }), { timeout: 3000 });
    expect(result.current.chartData).toHaveLength(2);
    expect(requestsFor('LATEC', 'MINUTE_30')).toBe(1);
    unmount();
  });

  it('shares one companion load with the sync when the instrument was classified beforehand', async () => {
    await loadMarketDetails({ EARLYD: US_SHARE });
    companionDelayMs = 600; // still loading when the chart asks for it as well

    const { result, unmount } = mount('EARLYD', '1D');
    await waitFor(() => expect(result.current.chartData[1]).toMatchObject({ high: 110, low: 90 }), { timeout: 3000 });
    await pause(1000);

    // The load itself, plus the sync's gap bridge (the fixture data is old).
    expect(requestsFor('EARLYD', 'MINUTE_30')).toBe(2);
    unmount();
  });
});
