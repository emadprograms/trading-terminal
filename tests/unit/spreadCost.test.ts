import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { journalCsv, journalStats, type JournalTrade } from '../../src/lib/journal';
import { fillsOf, spreadAt, spreadCost } from '../../src/lib/spreadCost';
import { marketApi } from '../../src/services/market';
import { loadSpreadCosts, resetSpreadCosts } from '../../src/store/spreadCosts';
import { recordTrades, useJournalStore } from '../../src/store/useJournalStore';
import { useSessionStore } from '../../src/store/useSessionStore';
import { useTradeStore } from '../../src/store/useTradeStore';
import type { CapitalCandle } from '../../src/types';

const candle = (time: string, open: number, close = open): CapitalCandle => ({
  snapshotTime: time, snapshotTimeUTC: time,
  openPrice: { bid: 100, ask: 100 + open }, closePrice: { bid: 100, ask: 100 + close },
  highPrice: { bid: 100, ask: 100 }, lowPrice: { bid: 100, ask: 100 },
});
const at = (time: string) => Date.parse(`${time}Z`);
const trade: JournalTrade = {
  dealId: 'A', epic: 'SPY', direction: 'BUY', size: 10, pnl: -5,
  openTime: '2026-12-24T09:00:30.000Z', closeTime: '2026-12-24T09:10:10.000Z', entryPrice: 100, exitPrice: 99.5,
};

describe('what the spread cost', () => {
  it('reads the spread of the minute, or the last minute before it', () => {
    const candles = [candle('2026-12-24T09:00:00', 0.4, 0.6), candle('2026-12-24T09:01:00', 2)];
    expect(spreadAt(candles, at('2026-12-24T09:00:59'))).toBeCloseTo(0.5);
    expect(spreadAt(candles, at('2026-12-24T09:04:00'))).toBeCloseTo(2);
    expect(spreadAt(candles, at('2026-12-24T09:07:00'))).toBeNull(); // too old
    expect(spreadAt(candles, at('2026-12-24T08:59:00'))).toBeNull(); // never a later one
    expect(spreadAt([{ ...candles[0], openPrice: undefined, closePrice: { bid: 100 } } as any], at('2026-12-24T09:00:00'))).toBeNull();
  });

  it('is half the spread on each fill, parts included, and unknown when one is unknown', () => {
    const fill = (action: 'ENTRY' | 'EXIT', size: number, timestamp: number) => ({ id: `${timestamp}`, dealId: 'A', epic: 'SPY', price: 1, direction: 'BUY' as const, action, size, timestamp });
    const parts = [fill('ENTRY', 10, 1), fill('EXIT', 4, 2), fill('EXIT', 6, 3)];
    expect(fillsOf(trade, parts)).toEqual([{ at: 1, size: 10 }, { at: 2, size: 4 }, { at: 3, size: 6 }]);
    expect(spreadCost(fillsOf(trade, parts), ({ at }) => at)).toBeCloseTo(0.5 * (10 + 8 + 18));
    expect(fillsOf(trade, parts.slice(1)).map((f) => f.size)).toEqual([10, 10]); // entry not loaded: open and close
    expect(spreadCost([{ at: 1, size: 1 }, { at: 2, size: 1 }], ({ at }) => (at === 1 ? 1 : null))).toBeNull();
  });

  it('is shown beside the result, never taken off it, and never mixed between currencies', () => {
    const trades = [{ ...trade, spreadCost: 5 }, { ...trade, dealId: 'B' }, { ...trade, dealId: 'C', epic: 'DE40', spreadCost: 1 }];
    const stats = journalStats(trades, (epic) => (epic === 'DE40' ? 'EUR' : 'USD'));
    expect(stats.money).toMatchObject([{ currency: 'USD', total: -10, spreadCost: 5 }, { currency: 'EUR', total: -5, spreadCost: 1 }]);
    expect(stats.tradesWithSpread).toBe(2);
    expect(journalCsv(trades.slice(0, 2), () => 'USD').split('\r\n').slice(1, 3).map((r) => r.split(',').slice(7, 10))).toEqual([['-5', '5', 'USD'], ['-5', '', 'USD']]);
  });
});

describe('loading it', () => {
  const NOW = at('2026-12-24T09:20:00');
  const cost = () => useJournalStore.getState().trades['DEMO:1'].A.spreadCost;
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    resetSpreadCosts();
    useTradeStore.getState().resetTradeState();
    useSessionStore.setState({ environment: 'DEMO', selectedAccountId: '1', isAuthenticated: true });
    useJournalStore.setState({ trades: { 'DEMO:1': { A: trade } }, risks: {} });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); useSessionStore.setState({ isAuthenticated: false }); });
  const run = async () => { const done = loadSpreadCosts(); await vi.runAllTimersAsync(); await done; };

  it('works it out once and keeps it when the trade is read again', async () => {
    const fetch = vi.spyOn(marketApi, 'fetchCandles').mockResolvedValue([candle('2026-12-24T09:00:00', 0.5), candle('2026-12-24T09:10:00', 0.7)]);
    await run();
    expect(cost()).toBeCloseTo((0.5 + 0.7) / 2 * 10);
    expect(fetch).toHaveBeenCalledTimes(2);
    const read = { dealId: 'A', epic: 'SPY', direction: 'BUY' as const, totalSize: 0, maxSize: 10, openTime: trade.openTime, closeTime: trade.closeTime, status: 'CLOSED' as const, realizedPnL: -6 };
    recordTrades([read]);
    expect(useJournalStore.getState().trades['DEMO:1'].A).toMatchObject({ pnl: -6, spreadCost: cost() });
    await run();
    expect(fetch).toHaveBeenCalledTimes(2);
    recordTrades([{ ...read, maxSize: 12 }]); // a corrected fill: work it out again
    expect(cost()).toBeUndefined();
  });

  it('leaves it unknown when prices are missing, and stops asking after 3 tries', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetch = vi.spyOn(marketApi, 'fetchCandles').mockRejectedValue(new Error('404'));
    for (let i = 0; i < 6; i++) { await run(); vi.setSystemTime(Date.now() + 6 * 60_000); }
    expect(cost()).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('waits for the closing minute, and for the login', async () => {
    const fetch = vi.spyOn(marketApi, 'fetchCandles').mockResolvedValue([]);
    vi.setSystemTime(at('2026-12-24T09:10:40'));
    await run();
    vi.setSystemTime(NOW);
    useSessionStore.setState({ isAuthenticated: false });
    await run();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('writes nothing when the account changes meanwhile', async () => {
    vi.spyOn(marketApi, 'fetchCandles').mockImplementation(async () => {
      useSessionStore.setState({ environment: 'LIVE' });
      return [candle('2026-12-24T09:00:00', 0.5)];
    });
    await run();
    expect(cost()).toBeUndefined();
  });
});
