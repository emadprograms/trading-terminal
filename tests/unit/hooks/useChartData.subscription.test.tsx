import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useChartData } from '../../../src/hooks/useChartData';
import { wsManager } from '../../../src/lib/ws-manager';
import { fetchMarketData } from '../../../src/lib/db';

/**
 * Regression test for B2: the WS subscription refcount must be balanced.
 * Uses the REAL syncCoordinator and REAL wsManager (no socket), only the REST
 * layer is faked, so the subscribe/unsubscribe pairing across both modules is
 * what is under test.
 */

const h = vi.hoisted(() => ({ ticker: 'ZZSUB', auth: true }));

vi.mock('../../../src/lib/db', () => ({
  fetchMarketData: vi.fn(),
  fetchHistoricalChunk: vi.fn(async () => []),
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
vi.mock('../../../src/store/useSessionStore', () => {
  const useSessionStore: any = vi.fn((selector: any) => selector({ isAuthenticated: h.auth }));
  useSessionStore.getState = () => ({ cst: null, securityToken: null, setIsWsConnected: () => {} });
  return { useSessionStore };
});

const refcount = (epic: string) => ((wsManager as any).activeEpics as Map<string, number>).get(epic) ?? 0;
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 200)); });

describe('useChartData WS subscription refcount (B2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.auth = true;
    vi.mocked(fetchMarketData).mockImplementation(async (_t: string, _to: string, _n?: number, tf?: string) => [
      { time: '2024-06-03 14:00:00', open: 1, high: 1, low: 1, close: 1, volume: 1, session: 'RTH' },
      { time: tf === '1D' ? '2024-06-04 00:00:00' : '2024-06-03 14:05:00', open: 1, high: 1, low: 1, close: 1, volume: 1, session: 'RTH' },
    ] as any);
  });

  it('holds exactly one subscription per chart across timeframe changes and releases it on unmount', async () => {
    h.ticker = 'ZZSUB1';
    const p = { id: 1, initialTicker: h.ticker, initialTf: '1min' as const, initialEth: false, groupColor: 'none' as const, chartRef: { current: null }, priceSeriesRef: { current: null } };
    const { result, unmount } = renderHook(() => useChartData(p as any));
    await settle();
    expect(refcount('ZZSUB1')).toBe(1);

    for (const tf of ['5min', '15min', '1H'] as const) {
      act(() => result.current.setTimeframe(tf));
      await settle();
    }
    expect(refcount('ZZSUB1')).toBe(1);

    unmount();
    expect(refcount('ZZSUB1')).toBe(0);
  });

  it('does not leak a subscription on re-login', async () => {
    h.ticker = 'ZZSUB2';
    const p = { id: 1, initialTicker: h.ticker, initialTf: '5min' as const, initialEth: false, groupColor: 'none' as const, chartRef: { current: null }, priceSeriesRef: { current: null } };
    const { rerender, unmount } = renderHook(() => useChartData(p as any));
    await settle();

    h.auth = false;
    rerender();
    await settle();
    h.auth = true;
    rerender();
    await settle();
    expect(refcount('ZZSUB2')).toBe(1);

    unmount();
    expect(refcount('ZZSUB2')).toBe(0);
  });
});
