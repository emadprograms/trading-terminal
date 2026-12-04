/**
 * resetTradeState + stale-response generation guard
 * (debug session: session-websocket-lifecycle, defect 14).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useTradeStore } from './useTradeStore';
import { tradeApi } from '../services/trade';

vi.mock('../services/trade', () => ({
  tradeApi: {
    fetchPositions: vi.fn(),
    fetchWorkingOrders: vi.fn(),
    fetchActivityHistoryRange: vi.fn(),
    getConfirmation: vi.fn(),
  },
}));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

const demoPosition = { position: { dealId: 'DEMO-1', size: 1, direction: 'BUY', level: 100, createdDate: '2026-01-01T00:00:00' }, market: { epic: 'SPY' } };

describe('useTradeStore.resetTradeState', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useTradeStore.setState({
      pendingOrders: {},
      positions: [],
      executions: [],
      confirmationBuffer: {},
      watchdogTimers: {},
      historyLookbackDays: 3,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears positions, orders, executions, buffers and watchdog timers but keeps preferences', () => {
    vi.useFakeTimers();
    const watchdogFired = vi.fn();
    const timer = setTimeout(watchdogFired, 2000);
    useTradeStore.setState({
      positions: [{ dealId: 'D1', epic: 'SPY', size: 1, direction: 'BUY', entryPrice: 1, timestamp: 1 } as any],
      pendingOrders: { REF: { dealReference: 'REF', status: 'ACCEPTED' } as any },
      executions: [{ id: 'E1', dealId: 'D1', action: 'ENTRY' } as any],
      confirmationBuffer: { REF2: { dealReference: 'REF2' } as any },
      watchdogTimers: { REF: timer },
      pendingNavigation: { openTime: 'a', closeTime: 'b', epic: 'SPY' },
    });

    (useTradeStore.getState() as any).resetTradeState();

    const s = useTradeStore.getState();
    expect(s.positions).toEqual([]);
    expect(s.pendingOrders).toEqual({});
    expect(s.executions).toEqual([]);
    expect(s.confirmationBuffer).toEqual({});
    expect(s.watchdogTimers).toEqual({});
    expect(s.pendingNavigation).toBeNull();
    expect(s.historyLookbackDays).toBe(3);
    vi.advanceTimersByTime(5000);
    expect(watchdogFired).not.toHaveBeenCalled();
  });

  it('drops a syncPositions response that was in flight when the state was reset', async () => {
    const positions = deferred<any[]>();
    vi.mocked(tradeApi.fetchPositions).mockReturnValue(positions.promise);
    vi.mocked(tradeApi.fetchWorkingOrders).mockResolvedValue([]);

    const sync = useTradeStore.getState().syncPositions();
    (useTradeStore.getState() as any).resetTradeState(); // env/account switched
    positions.resolve([demoPosition]);
    await sync;

    expect(useTradeStore.getState().positions).toEqual([]);
  });

  it('drops a syncExecutions response that was in flight when the state was reset', async () => {
    const chunk = deferred<any[]>();
    vi.mocked(tradeApi.fetchActivityHistoryRange).mockReturnValue(chunk.promise);

    const sync = useTradeStore.getState().syncExecutions(1);
    (useTradeStore.getState() as any).resetTradeState();
    chunk.resolve([{ dealId: 'DEMO-1', epic: 'SPY', type: 'POSITION', status: 'OPENED', dateUTC: '2026-01-01T00:00:00', details: { direction: 'BUY', size: 1, level: 100 } }]);
    await sync;

    expect(useTradeStore.getState().executions).toEqual([]);
  });

  it('still applies syncs that start after the reset', async () => {
    vi.mocked(tradeApi.fetchPositions).mockResolvedValue([demoPosition]);
    vi.mocked(tradeApi.fetchWorkingOrders).mockResolvedValue([]);
    (useTradeStore.getState() as any).resetTradeState();
    await useTradeStore.getState().syncPositions();
    expect(useTradeStore.getState().positions.map(p => p.dealId)).toEqual(['DEMO-1']);
  });
});
