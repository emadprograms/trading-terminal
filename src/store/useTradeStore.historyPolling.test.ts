/**
 * Debug session order-failure-reporting #6: the 10s poll re-read the whole look-back range, one
 * request per day (7 requests every 10s), inviting 429s. The full range is read once per
 * session/account and refreshed slowly; in between only the latest day is read.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useTradeStore } from './useTradeStore';
import { tradeApi } from '../services/trade';

vi.mock('../services/trade', () => ({ tradeApi: { fetchActivityHistoryRange: vi.fn() } }));

const history = vi.mocked(tradeApi.fetchActivityHistoryRange);
const store = () => useTradeStore.getState();
const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-03-10T12:00:00Z');

const fill = (dealId: string, dateUTC: string, direction: 'BUY' | 'SELL') => ({
  dealId, epic: 'AAPL', type: 'POSITION', status: 'ACCEPTED', dateUTC,
  details: { direction, size: 1, level: 100 },
});

/** Requests made by one call. */
async function reads(days?: number): Promise<number> {
  history.mockClear();
  await store().syncExecutions(days);
  return history.mock.calls.length;
}

describe('syncExecutions history polling', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    history.mockReset();
    history.mockResolvedValue([]);
    store().resetTradeState();
    useTradeStore.setState({ historyLookbackDays: 7 });
  });

  afterEach(() => { vi.useRealTimers(); });

  it('reads the full range once, then only the latest day', async () => {
    expect(await reads()).toBe(7);
    vi.setSystemTime(NOW + 10_000);
    expect(await reads()).toBe(1);
    expect(history.mock.calls[0]).toEqual([
      new Date(NOW + 10_000 - DAY).toISOString().split('.')[0],
      new Date(NOW + 10_000).toISOString().split('.')[0],
    ]);
    expect(await reads(7)).toBe(1); // an explicit request for a range already held
  });

  it('refreshes the full range again after five minutes', async () => {
    await reads();
    vi.setSystemTime(NOW + 5 * 60_000 - 1000);
    expect(await reads()).toBe(1);
    vi.setSystemTime(NOW + 5 * 60_000 + 1000);
    expect(await reads()).toBe(7);
    expect(await reads()).toBe(1);
  });

  it('reads the full range again after an environment/account change', async () => {
    await reads();
    store().resetTradeState();
    expect(await reads()).toBe(7);
  });

  it('reads a longer look-back at once, but not a shorter one', async () => {
    await reads();
    useTradeStore.setState({ historyLookbackDays: 30 });
    expect(await reads()).toBe(30);
    useTradeStore.setState({ historyLookbackDays: 3 });
    expect(await reads()).toBe(1);
  });

  it('retries a full read that lost days, but not on every poll', async () => {
    history.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('HTTP 429'));
    expect(await reads()).toBe(7);
    vi.setSystemTime(NOW + 10_000);
    expect(await reads()).toBe(1);
    vi.setSystemTime(NOW + 61_000);
    expect(await reads()).toBe(7);
    vi.setSystemTime(NOW + 130_000);
    expect(await reads()).toBe(1);
  });

  it('a one-day request reads one day and does not count as the full read', async () => {
    expect(await reads(1)).toBe(1);
    expect(await reads()).toBe(7);
  });

  it('shares one full read between callers that arrive while it runs', async () => {
    await Promise.all([store().syncExecutions(7), store().syncExecutions(), store().syncExecutions()]);
    expect(history).toHaveBeenCalledTimes(7);
  });

  it('stops asking for the remaining days once the account changed', async () => {
    let answer: (rows: any[]) => void = () => {};
    history.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));

    const old = store().syncExecutions();
    store().resetTradeState();
    answer([fill('OLD', '2026-03-10T10:00:00', 'BUY')]);
    await old;

    expect(history).toHaveBeenCalledTimes(1);
    expect(store().executions).toEqual([]);
    expect(await reads()).toBe(7);
  });

  it('keeps older fills and still recognises their exits from a latest-day read', async () => {
    history.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([fill('D1', '2026-03-07T10:00:00', 'BUY')]);
    await store().syncExecutions();

    history.mockResolvedValue([fill('D1', '2026-03-10T11:00:00', 'SELL')]);
    await store().syncExecutions();

    expect(store().executions.map(e => e.action).sort()).toEqual(['ENTRY', 'EXIT']);
  });
});
