import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/trade', () => ({
  tradeApi: {
    placeMarketOrder: vi.fn(async () => 'ref-1'),
    placeLimitOrder: vi.fn(async () => 'ref-2'),
    flattenPosition: vi.fn(async () => ({ dealReference: 'c-1' })),
    getConfirmation: vi.fn(async (ref: string) => ({ dealReference: ref, dealStatus: 'ACCEPTED', status: 'CLOSED', level: 95 })),
    fetchPositions: vi.fn(async () => []),
    fetchLivePositions: vi.fn(async () => [{ dealId: 'P', epic: 'AAPL', size: 5, direction: 'BUY' }]),
    fetchWorkingOrders: vi.fn(async () => []),
    fetchActivityHistoryRange: vi.fn(async () => []),
  },
}));

import { tradeApi } from '../services/trade';
import type { Execution, Position } from '../types/trade';
import { checkDailyLoss, dailyLossProblem, dailyLossStatus, HIT_HOLD_MS, resetDailyLoss, useDailyLossStore } from './dailyLossGuard';
import { usePriceStore } from './usePriceStore';
import { useSessionStore } from './useSessionStore';
import { DEFAULT_SIZING_RULES, useSettingsStore } from './useSettingsStore';
import { useTradeStore } from './useTradeStore';

const setLimit = (dailyLossLimit: number) => useSettingsStore.setState({ sizingRules: { ...DEFAULT_SIZING_RULES, dailyLossLimit } });
const quote = (epic: string, bid: number, ask = bid) => usePriceStore.getState().updatePrice(epic, bid, ask, Date.now());
const pos = (over: Partial<Position> = {}): Position =>
  ({ dealId: 'P', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 100, timestamp: 1, ...over });
let n = 0;
const fill = (over: Partial<Execution>): Execution =>
  ({ id: `e${n++}`, dealId: 'D', epic: 'AAPL', size: 10, price: 100, direction: 'BUY', action: 'ENTRY', timestamp: Date.now() - 1000, ...over });
/** A closed trade: 10 shares bought at 100, sold at `exit`. */
const closed = (exit: number, at = Date.now() - 500): Execution[] => [
  fill({ timestamp: at - 1000 }), fill({ action: 'EXIT', direction: 'SELL', price: exit, timestamp: at }),
];
const buy = (over = {}) => ({ epic: 'AAPL', direction: 'BUY' as const, size: 1, type: 'MARKET' as const, bid: 95, ofr: 95, ...over });

describe('daily loss limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDailyLoss();
    useTradeStore.getState().resetTradeState();
    usePriceStore.setState({ prices: {} });
    useSessionStore.setState({ environment: 'DEMO', selectedAccountId: 'A1', isAuthenticated: true });
    setLimit(0);
  });

  it('is off until an amount is set', async () => {
    useTradeStore.setState({ executions: closed(1) });
    expect(dailyLossStatus(useTradeStore.getState())).toBeNull();
    await expect(useTradeStore.getState().placeOrder(buy())).resolves.toBe('ref-1');
  });

  it('adds closed trades and open positions, and refuses every kind of new order at the limit', async () => {
    setLimit(100);
    useTradeStore.setState({ executions: closed(95), positions: [pos({ dealId: 'Q', epic: 'MSFT' })] }); // -50 closed
    quote('MSFT', 95.1); // -49 open
    await expect(useTradeStore.getState().placeOrder(buy())).resolves.toBe('ref-1');
    vi.mocked(tradeApi.placeMarketOrder).mockClear();
    quote('MSFT', 95); // -50 open: exactly at the limit
    await expect(useTradeStore.getState().placeOrder(buy())).rejects.toThrow(/Daily loss limit of \$100 reached\. No order was sent/);
    await expect(useTradeStore.getState().placeOrder({ ...buy(), type: 'LIMIT', level: 90 })).rejects.toThrow(/Daily loss limit/);
    expect(tradeApi.placeMarketOrder).not.toHaveBeenCalled();
    expect(tradeApi.placeLimitOrder).not.toHaveBeenCalled();
    expect(useTradeStore.getState().executingOperations.size).toBe(0); // the symbol is not left locked
  });

  it('applies on LIVE too', async () => {
    setLimit(50);
    useSessionStore.setState({ environment: 'LIVE' });
    useTradeStore.setState({ executions: closed(95) });
    await expect(useTradeStore.getState().placeOrder(buy())).rejects.toThrow(/Daily loss limit/);
  });

  it('a short uses the ask and wins count against losses', () => {
    setLimit(100);
    quote('AAPL', 103, 104);
    const trade = { ...useTradeStore.getState(), positions: [pos({ direction: 'SELL' })], executions: closed(102) };
    expect(dailyLossStatus(trade)).toMatchObject({ open: -40, realized: 20, total: -20, blocked: false });
  });

  describe('closing still works at the limit', () => {
    beforeEach(() => {
      setLimit(50);
      useTradeStore.setState({ positions: [pos()] });
      quote('AAPL', 90); // -100
      expect(dailyLossStatus(useTradeStore.getState())!.blocked).toBe(true);
    });

    it('flatten all, symbol and one position send the close', async () => {
      await expect(useTradeStore.getState().flattenAll({ notify: false })).resolves.toMatchObject({ status: 'DONE' });
      expect(tradeApi.flattenPosition).toHaveBeenCalledTimes(1);
    });

    it('halving sends its trim order', async () => {
      await useTradeStore.getState().flattenHalfSymbol('AAPL');
      expect(tradeApi.placeMarketOrder).toHaveBeenCalledWith(expect.objectContaining({ direction: 'SELL', size: 5 }));
      expect(tradeApi.placeMarketOrder).not.toHaveBeenCalledWith(expect.objectContaining({ closing: true }));
    });

    it('an opposite market order up to the open size goes; one share more, or adding, does not', async () => {
      const sell = (size: number) => ({ epic: 'AAPL', direction: 'SELL' as const, size, type: 'MARKET' as const, bid: 90, ofr: 90 });
      await expect(useTradeStore.getState().placeOrder(sell(11))).rejects.toThrow(/Daily loss limit/);
      await expect(useTradeStore.getState().placeOrder(buy())).rejects.toThrow(/Daily loss limit/);
      await expect(useTradeStore.getState().placeOrder({ ...sell(1), epic: 'MSFT' })).rejects.toThrow(/Daily loss limit/);
      await expect(useTradeStore.getState().placeOrder(sell(10))).resolves.toBe('ref-1');
    });

    it('a second sell while the first is on its way cannot flip the position', () => {
      const trade = useTradeStore.getState();
      const pendingOrders = { r: { dealReference: 'r', epic: 'AAPL', direction: 'SELL' as const, size: 10, type: 'MARKET' as const, status: 'PENDING' as const, timestamp: 1 } };
      const sell = { epic: 'AAPL', direction: 'SELL' as const, size: 10 };
      expect(dailyLossProblem(sell, trade)).toBeNull();
      expect(dailyLossProblem(sell, { ...trade, pendingOrders })).toMatch(/Daily loss limit/);
    });
  });

  describe('once hit', () => {
    const DAY = Date.parse('2026-12-22T15:00:00Z'); // 10:00 in New York
    const run = (from: number, ms: number) => {
      let started = 0;
      for (let t = from; t <= from + ms; t += 1000) if (checkDailyLoss(useTradeStore.getState(), t)) started++;
      return started;
    };
    const blockedAt = (t: number) => dailyLossStatus(useTradeStore.getState(), t)!.blocked;
    beforeEach(() => {
      setLimit(50);
      useTradeStore.setState({ positions: [pos()] });
    });

    it('stays blocked after a recovery, announced once, and lifts at New York midnight', () => {
      quote('AAPL', 90);
      expect(run(DAY, HIT_HOLD_MS + 5000)).toBe(1);
      quote('AAPL', 120);
      expect(run(DAY + 20_000, 5000)).toBe(0);
      expect(blockedAt(DAY + 30_000)).toBe(true);
      const midnight = Date.parse('2026-12-23T05:00:00Z');
      expect(blockedAt(midnight - 1000)).toBe(true);
      expect(blockedAt(midnight)).toBe(false);
    });

    it('a price spike shorter than 5 s does not block the day', () => {
      quote('AAPL', 90);
      expect(blockedAt(DAY)).toBe(true); // blocked while it lasts
      run(DAY, 3000);
      quote('AAPL', 100);
      run(DAY + 4000, 10_000);
      expect(blockedAt(DAY + 15_000)).toBe(false);
      expect(useDailyLossStore.getState().hit).toBeNull();
    });

    it('raising the limit lifts it, lowering it again brings it back, clearing it removes it', () => {
      quote('AAPL', 90);
      run(DAY, 6000);
      quote('AAPL', 100);
      expect(blockedAt(DAY + 7000)).toBe(true);
      setLimit(80);
      expect(blockedAt(DAY + 7000)).toBe(false);
      setLimit(50);
      expect(blockedAt(DAY + 7000)).toBe(true);
      setLimit(0);
      expect(dailyLossStatus(useTradeStore.getState(), DAY + 7000)).toBeNull();
    });

    it('belongs to one account and environment', () => {
      quote('AAPL', 90);
      run(DAY, 6000);
      quote('AAPL', 100);
      useSessionStore.setState({ selectedAccountId: 'A2' });
      expect(blockedAt(DAY + 7000)).toBe(false);
      useSessionStore.setState({ selectedAccountId: 'A1', environment: 'LIVE' });
      expect(blockedAt(DAY + 7000)).toBe(false);
    });

    it("yesterday's closed losses do not count today", () => {
      useTradeStore.setState({ positions: [], executions: closed(50, DAY - 24 * 3600_000) });
      expect(dailyLossStatus(useTradeStore.getState(), DAY)).toMatchObject({ realized: 0, blocked: false });
      expect(dailyLossStatus(useTradeStore.getState(), DAY - 23 * 3600_000)).toMatchObject({ realized: -500, blocked: true });
    });
  });

  it('uses the open price from history, and reports a close it cannot value', () => {
    setLimit(50);
    const exit = { action: 'EXIT' as const, direction: 'SELL' as const, price: 90 };
    useTradeStore.setState({ executions: [fill({ ...exit, dealId: 'X', openPrice: 100 }), fill({ ...exit, dealId: 'Y' })] });
    expect(dailyLossStatus(useTradeStore.getState())).toMatchObject({ realized: -100, unknownCloses: 1 });
  });

  it('knows when the recent fills have been read', async () => {
    expect(useTradeStore.getState().recentHistoryReadAt).toBeNull();
    vi.mocked(tradeApi.fetchActivityHistoryRange).mockRejectedValueOnce(new Error('429'));
    await useTradeStore.getState().syncExecutions(1);
    expect(useTradeStore.getState().recentHistoryReadAt).toBeNull();
    await useTradeStore.getState().syncExecutions(1);
    expect(useTradeStore.getState().recentHistoryReadAt).not.toBeNull();
  });
});
