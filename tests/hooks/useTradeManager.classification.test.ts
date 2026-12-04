import { renderHook, act, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useTradeManager } from '../../src/hooks/useTradeManager';
import { useTradeStore } from '../../src/store/useTradeStore';
import { useInstrumentStore } from '../../src/store/useInstrumentStore';
import { getTzForTicker } from '../../src/lib/timezones';
import { server } from '../setup';
import { US_SHARE, authenticate, loadMarketDetails, marketDetailsHandler } from '../helpers/market-details';

const sec = (iso: string) => Date.parse(iso) / 1000;

describe('execution markers and instrument classification', () => {
  it('shows a pre-market fill while unclassified and hides it once identified as a US share', async () => {
    const at = '2024-06-03T11:00:00Z'; // 07:00 EDT
    const bars = [{ time: sec(at), open: 100, high: 101, low: 99, close: 100 }];
    useTradeStore.setState({
      executions: [{ id: 'x', dealId: 'x', epic: 'LATEM', size: 1, price: 100, direction: 'BUY', timestamp: Date.parse(at), action: 'ENTRY' }],
      positions: [],
      pendingOrders: {},
    } as any);
    const series = { data: () => bars, subscribeDataChanged: vi.fn(), unsubscribeDataChanged: vi.fn() };
    const params = {
      ticker: 'LATEM',
      timeframe: '5min' as const,
      showEth: false,
      chartData: [{ ...bars[0], time: '2024-06-03 11:00:00', volume: 0, session: 'PRE' }],
      chartContainerRef: { current: null } as any,
      chartRef: { current: null } as any,
      priceSeriesRef: { current: series } as any,
      tradePluginRef: { current: { setItems: vi.fn(), setHoveredExecutions: vi.fn(), registerBadgeRef: vi.fn() } } as any,
      pluginVersion: 1,
    };
    const { result } = renderHook(() => useTradeManager(params));
    expect(result.current.markers.filter(m => m.type === 'EXECUTION')).toHaveLength(1);

    await act(() => loadMarketDetails({ LATEM: US_SHARE }));

    expect(result.current.markers.filter(m => m.type === 'EXECUTION')).toHaveLength(0);
  });
});

describe('market details that fail to load', () => {
  afterEach(() => vi.useRealTimers());

  it('are retried without waiting for the symbol to be selected again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    server.use(
      http.get('*/api/market/v1/markets', () => {
        calls++;
        return new HttpResponse(null, { status: 429 });
      }),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    authenticate();
    useInstrumentStore.getState().requestDetails(['RETRYA']);
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(getTzForTicker('RETRYA')).toBe('UTC');

    server.use(marketDetailsHandler({ RETRYA: US_SHARE }));
    await vi.advanceTimersByTimeAsync(3000);

    await vi.waitFor(() => expect(getTzForTicker('RETRYA')).toBe('America/New_York'));
    expect(calls).toBe(1);
    warn.mockRestore();
  });
});
