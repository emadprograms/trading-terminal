import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useChartData } from '../../../src/hooks/useChartData';
import { syncCoordinator } from '../../../src/lib/sync-coordinator';
import { fetchHistoricalChunk } from '../../../src/lib/db';
import type { RawBar } from '../../../src/types';

/**
 * Regression tests for defect (6): symbol switch mid-load / infinite-scroll races
 * in useChartData, plus the non-ISO timestamp sort in the prepend merge.
 */

const h = vi.hoisted(() => ({ ticker: 'AAPL' }));

vi.mock('../../../src/lib/sync-coordinator', () => ({
  syncCoordinator: {
    syncTicker: vi.fn(),
    subscribe: vi.fn(() => () => {}),
    getCache: vi.fn(),
  },
}));
vi.mock('../../../src/lib/db', () => ({
  fetchMarketData: vi.fn(),
  fetchHistoricalChunk: vi.fn(),
}));
vi.mock('../../../src/lib/ws-manager', () => ({
  wsManager: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    onConnect: vi.fn(() => () => {}),
  },
}));
vi.mock('../../../src/store/useWorkspaceStore', () => ({
  useWorkspaceStore: vi.fn((selector: any) =>
    selector({
      groups: {},
      groupTickers: {},
      tickers: { '1': h.ticker },
      setTimeframe: () => {},
      setTicker: () => {},
    }),
  ),
}));
vi.mock('../../../src/store/useSessionStore', () => ({
  useSessionStore: vi.fn((selector: any) => selector({ isAuthenticated: true })),
}));

const rb = (time: string, close: number): RawBar => ({
  time, open: close, high: close, low: close, close, volume: 10, session: 'RTH',
});

const AAPL: RawBar[] = [rb('2024-06-03 14:00:00', 190), rb('2024-06-03 14:05:00', 191)];
const MSFT: RawBar[] = [rb('2024-06-03 14:00:00', 420), rb('2024-06-03 14:05:00', 421)];

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

describe('useChartData symbol-switch races', () => {
  let rangeCallback: (range: any) => any = () => {};
  const timeScaleMock = {
    subscribeVisibleLogicalRangeChange: vi.fn((cb: any) => { rangeCallback = cb; }),
    unsubscribeVisibleLogicalRangeChange: vi.fn(),
    getVisibleLogicalRange: vi.fn(() => ({ from: 10, to: 200 })),
  };
  const params = () => ({
    id: 1,
    initialTicker: 'AAPL',
    initialTf: '5min' as const,
    initialEth: false,
    groupColor: 'none' as const,
    chartRef: { current: { timeScale: () => timeScaleMock } } as any,
    priceSeriesRef: { current: { data: () => [{ time: 1717423200 }] } } as any,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    h.ticker = 'AAPL';
    rangeCallback = () => {};
    vi.mocked(syncCoordinator.syncTicker).mockImplementation(async (ticker: string) => {
      return (ticker === 'AAPL' ? AAPL : MSFT) as any;
    });
  });

  it('never returns the previous symbol bars for a render with the new ticker', async () => {
    const seen: { ticker: string; closes: number[] }[] = [];
    const p = params();
    const { rerender } = renderHook(() => {
      const r = useChartData(p);
      seen.push({ ticker: r.ticker, closes: r.chartData.map(b => b.close) });
      return r;
    });
    await act(async () => {});
    expect(seen[seen.length - 1].closes).toEqual([190, 191]);

    // Keep MSFT loading so only the switch window is observed.
    vi.mocked(syncCoordinator.syncTicker).mockImplementation(() => new Promise(() => {}));
    h.ticker = 'MSFT';
    rerender();
    await act(async () => {});

    const msftRenders = seen.filter(s => s.ticker === 'MSFT');
    expect(msftRenders.length).toBeGreaterThan(0);
    for (const r of msftRenders) {
      expect(r.closes.some(c => c < 400)).toBe(false);
    }
  });

  it('drops an infinite-scroll chunk that resolves after the ticker changed', async () => {
    const p = params();
    const { result, rerender } = renderHook(() => useChartData(p));
    await act(async () => {});
    expect(result.current.localMasterData).toEqual(AAPL);

    const chunk = deferred<RawBar[]>();
    vi.mocked(fetchHistoricalChunk).mockReturnValue(chunk.promise as any);
    let pending: any;
    act(() => { pending = rangeCallback({ from: 10, to: 200 }); });
    expect(fetchHistoricalChunk).toHaveBeenCalledWith('AAPL', '2024-06-03 14:00:00', 1000, '5min');

    h.ticker = 'MSFT';
    rerender();
    await act(async () => {});
    expect(result.current.localMasterData).toEqual(MSFT);

    await act(async () => {
      chunk.resolve([rb('2024-06-03 13:50:00', 188), rb('2024-06-03 13:55:00', 189)]);
      await pending;
    });

    expect(result.current.ticker).toBe('MSFT');
    expect(result.current.localMasterData).toEqual(MSFT);
    expect(result.current.chartData.map(b => b.close)).toEqual([420, 421]);
  });

  it('starts only one history fetch while one is in flight', async () => {
    const p = params();
    renderHook(() => useChartData(p));
    await act(async () => {});

    vi.mocked(fetchHistoricalChunk).mockReturnValue(new Promise(() => {}) as any);
    act(() => {
      rangeCallback({ from: 10, to: 200 });
      rangeCallback({ from: 5, to: 195 });
    });
    expect(fetchHistoricalChunk).toHaveBeenCalledTimes(1);
  });

  it('sorts the prepend merge by UTC time regardless of the local timezone', async () => {
    const prevTz = process.env.TZ;
    process.env.TZ = 'America/New_York'; // 2024-03-10 02:xx does not exist locally (DST gap)
    try {
      const existing = [rb('2024-03-10 02:30:00', 3), rb('2024-03-10 03:00:00', 4), rb('2024-03-10 03:10:00', 5)];
      vi.mocked(syncCoordinator.syncTicker).mockResolvedValue(existing as any);
      const p = params();
      const { result } = renderHook(() => useChartData(p));
      await act(async () => {});

      vi.mocked(fetchHistoricalChunk).mockResolvedValue([rb('2024-03-10 01:30:00', 1), rb('2024-03-10 02:00:00', 2)] as any);
      await act(async () => { await rangeCallback({ from: 10, to: 200 }); });

      expect(result.current.localMasterData.map(b => b.time)).toEqual([
        '2024-03-10 01:30:00', '2024-03-10 02:00:00', '2024-03-10 02:30:00', '2024-03-10 03:00:00', '2024-03-10 03:10:00',
      ]);
    } finally {
      if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
    }
  });
});
