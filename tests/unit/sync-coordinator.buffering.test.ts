import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { syncCoordinator } from '../../src/lib/sync-coordinator';
import { wsManager } from '../../src/lib/ws-manager';
import { fetchMarketData, fetchHistoricalChunk } from '../../src/lib/db';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useAlertStore } from '../../src/store/useAlertStore';
import { seedUsShares } from '../helpers/instruments';

/**
 * B4: tick buffering must be per sync request and must not freeze the live
 *     price / alert path for other consumers of the epic.
 * B5: a failed 30-min companion fetch must not be cached as [] forever.
 *
 * REAL syncCoordinator + REAL wsManager (no socket); REST layer faked.
 */

vi.mock('../../src/lib/db', () => ({
  fetchMarketData: vi.fn(),
  fetchHistoricalChunk: vi.fn(async () => []),
}));
vi.mock('../../src/store/useSessionStore', () => ({
  useSessionStore: { getState: () => ({ cst: null, securityToken: null, setIsWsConnected: () => {} }) },
}));

const ms = (s: string) => Date.parse(s.replace(' ', 'T') + 'Z');
const quote = (epic: string, bid: number, at: string) =>
  wsManager.handleMessage(JSON.stringify({ destination: 'quote', payload: { epic, bid, ofr: bid + 0.1, timestamp: ms(at) } }));

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}

describe('per-sync tick buffering (B4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    usePriceStore.setState({ prices: {} });
    useAlertStore.setState({ alerts: [] });
  });

  it('keeps updating the live price store and alert evaluation while a sync is buffering', async () => {
    const rest = deferred<any[]>();
    vi.mocked(fetchMarketData).mockReturnValueOnce(rest.promise as any);
    const sync = syncCoordinator.syncTicker('ZZB1', '5min', new Date().toISOString(), 1000);

    useAlertStore.getState().addAlert('ZZB1', 9.5, 9);
    quote('ZZB1', 10, '2024-06-03 14:00:00');
    expect(usePriceStore.getState().prices.ZZB1?.bid).toBe(10);
    expect(useAlertStore.getState().alerts[0]).toMatchObject({ triggered: true, triggerPrice: 10 });

    rest.resolve([{ time: '2024-06-03 13:55:00', open: 1, high: 1, low: 1, close: 1, volume: 1, session: 'RTH' }]);
    await sync;
  });

  it('does not let a second concurrent sync reset the first sync buffer', async () => {
    // REST ends 13:00. tick1 14:10 (70 min: tolerated sparse gap), tick2 15:30 (150 min: outage).
    const history = [{ time: '2024-06-03 13:00:00', open: 1, high: 1, low: 1, close: 1, volume: 1, session: 'RTH' }];
    const a = deferred<any[]>();
    const b = deferred<any[]>();
    vi.mocked(fetchMarketData).mockReturnValueOnce(a.promise as any).mockReturnValueOnce(b.promise as any);

    const syncA = syncCoordinator.syncTicker('ZZB2', '5min', new Date().toISOString(), 1000);
    quote('ZZB2', 10, '2024-06-03 14:10:00');
    const syncB = syncCoordinator.syncTicker('ZZB2', '5min', new Date().toISOString(), 1000);
    syncB.catch(() => {});
    quote('ZZB2', 11, '2024-06-03 15:30:00');

    a.resolve(history);
    // A saw tick1 first -> 70 min gap -> accepted, no outage error.
    await expect(syncA).resolves.toEqual(history);
    b.resolve(history);
    await syncB.catch(() => {});
  });

  it('does not let a skipSubscribe sync steal the buffer of a concurrent sync', async () => {
    // REST ends 10:00; tick at 14:00 -> 4h gap -> the sync that saw the tick must report an outage.
    const history = [{ time: '2024-06-03 10:00:00', open: 1, high: 1, low: 1, close: 1, volume: 1, session: 'RTH' }];
    const a = deferred<any[]>();
    const b = deferred<any[]>();
    vi.mocked(fetchMarketData).mockReturnValueOnce(a.promise as any).mockReturnValueOnce(b.promise as any);

    const syncA = syncCoordinator.syncTicker('ZZB3', '5min', new Date().toISOString(), 1000);
    syncA.catch(() => {});
    quote('ZZB3', 10, '2024-06-03 14:00:00');
    const syncB = syncCoordinator.syncTicker('ZZB3', '5min', new Date().toISOString(), 1000, undefined, undefined, true);

    b.resolve(history);
    await expect(syncB).resolves.toEqual(history); // B started after the tick: nothing buffered for it
    a.resolve(history);
    await expect(syncA).rejects.toThrow('Timestamp continuity broken');
  });

  it('keeps the subscription refcount balanced for a subscribing sync', async () => {
    vi.mocked(fetchMarketData).mockResolvedValueOnce([
      { time: '2024-06-03 13:55:00', open: 1, high: 1, low: 1, close: 1, volume: 1, session: 'RTH' },
    ] as any);
    await syncCoordinator.syncTicker('ZZB4', '5min', new Date().toISOString(), 1000);
    expect(((wsManager as any).activeEpics as Map<string, number>).get('ZZB4') ?? 0).toBe(0);
  });
});

describe('wsManager tick buffers (B4)', () => {
  beforeEach(() => usePriceStore.setState({ prices: {} }));

  it('gives every concurrent buffer every tick and ends them independently', () => {
    const t1 = wsManager.beginTickBuffer('ZZW1');
    quote('ZZW1', 1, '2024-06-03 14:00:00');
    const t2 = wsManager.beginTickBuffer('ZZW1');
    quote('ZZW1', 2, '2024-06-03 14:00:01');

    expect(wsManager.endTickBuffer('ZZW1', t2).map(t => t.bid)).toEqual([2]);
    quote('ZZW1', 3, '2024-06-03 14:00:02');
    expect(wsManager.endTickBuffer('ZZW1', t1).map(t => t.bid)).toEqual([1, 2, 3]);
    expect(wsManager.endTickBuffer('ZZW1', t1)).toEqual([]);
    expect(usePriceStore.getState().prices.ZZW1?.bid).toBe(3);
  });
});

describe('30-min companion cache (B5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('does not cache a failed companion fetch and retries it on the next sync', async () => {
    seedUsShares('ZZC5'); // only US equities have a companion
    let companionCalls = 0;
    vi.mocked(fetchMarketData).mockImplementation(async (_t: string, _to: string, _n?: number, tf?: string) => {
      if (tf === '30min') {
        companionCalls++;
        return companionCalls <= 4 ? [] : ([{ time: '2024-06-03 14:00:00', open: 1, high: 1, low: 1, close: 1, volume: 1, session: 'RTH' }] as any);
      }
      return [{ time: '2024-06-03 00:00:00', open: 1, high: 1, low: 1, close: 1, volume: 1, session: 'RTH' }] as any;
    });
    vi.mocked(fetchHistoricalChunk).mockResolvedValue([]);

    const first = syncCoordinator.syncTicker('ZZC5', '1D', new Date().toISOString(), 1000);
    await vi.runAllTimersAsync();
    await first;
    expect(companionCalls).toBe(4); // 1 attempt + 3 retries, all empty
    expect(syncCoordinator.getCache('ZZC5', '30min')).toBeUndefined();

    const second = syncCoordinator.syncTicker('ZZC5', '1D', new Date().toISOString(), 1000);
    await vi.runAllTimersAsync();
    await second;
    expect(companionCalls).toBe(5);
    expect(syncCoordinator.getCache('ZZC5', '30min')).toHaveLength(1);
  });
});
