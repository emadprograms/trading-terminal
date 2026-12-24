import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A small broker: it holds positions and orders, and can be told to misbehave. */
const broker = vi.hoisted(() => {
  type Pos = { dealId: string; epic: string; size: number; direction: 'BUY' | 'SELL' };
  type Ord = Pos & { level: number };
  const state = {
    positions: [] as Pos[],
    orders: [] as Ord[],
    log: [] as string[],
    /** Orders that fill at the moment their cancel arrives. */
    fillsOnCancel: new Set<string>(),
    /** ms until a filled order's position is listed. */
    fillDelay: 0,
    refuse: new Set<string>(),
    failReads: 0,
    verdicts: {} as Record<string, any>,
  };
  return state;
});

vi.mock('../services/trade', async () => {
  const { TradeApiError } = await vi.importActual<any>('../services/tradeError');
  const read = () => {
    if (broker.failReads > 0) { broker.failReads--; throw new TradeApiError('HTTP 503', 503); }
  };
  return {
    TradeApiError,
    tradeApi: {
      flattenPosition: vi.fn(async (dealId: string) => {
        broker.log.push(`close ${dealId}`);
        const ref = `c-${dealId}`;
        if (broker.refuse.has(dealId)) broker.verdicts[ref] = { dealStatus: 'REJECTED', reason: 'MARKET_CLOSED' };
        else {
          broker.positions = broker.positions.filter(p => p.dealId !== dealId);
          broker.verdicts[ref] = { dealStatus: 'ACCEPTED', status: 'CLOSED', level: 100 };
        }
        return { dealReference: ref, usedFallback: false };
      }),
      cancelWorkingOrder: vi.fn(async (id: string) => {
        broker.log.push(`cancel ${id}`);
        const order = broker.orders.find(o => o.dealId === id);
        if (broker.refuse.has(id)) throw new TradeApiError('HTTP 400', 400);
        broker.orders = broker.orders.filter(o => o.dealId !== id);
        if (order && broker.fillsOnCancel.has(id)) {
          const fill = () => broker.positions.push({ ...order, dealId: `${id}-filled` });
          if (broker.fillDelay) setTimeout(fill, broker.fillDelay); else fill();
          throw new TradeApiError('error.not-found.dealId', 404);
        }
        broker.verdicts[`x-${id}`] = { dealStatus: 'ACCEPTED', status: 'DELETED' };
        return `x-${id}`;
      }),
      getConfirmation: vi.fn(async (ref: string) => ({ dealReference: ref, ...broker.verdicts[ref] })),
      fetchPositions: vi.fn(async () => {
        read();
        return broker.positions.map(p => ({ position: { dealId: p.dealId, size: p.size, direction: p.direction, level: 100 }, market: { epic: p.epic } }));
      }),
      fetchWorkingOrders: vi.fn(async () => {
        read();
        return broker.orders.map(o => ({ workingOrderData: { dealId: o.dealId, orderType: 'LIMIT', orderLevel: o.level, orderSize: o.size, direction: o.direction }, marketData: { epic: o.epic } }));
      }),
      fetchActivityHistoryRange: vi.fn(async () => []),
      placeMarketOrder: vi.fn(),
      placeLimitOrder: vi.fn(),
    },
  };
});
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn(), promise: vi.fn() } }));

import { tradeApi } from '../services/trade';
import { useTradeStore } from './useTradeStore';

const run = async () => {
  const promise = useTradeStore.getState().flattenEverything({ notify: false }).then(r => r, e => e);
  await vi.advanceTimersByTimeAsync(30_000);
  return promise;
};
const sync = () => useTradeStore.getState().syncPositions();

describe('flattenEverything (Alt+Shift+X)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.assign(broker, {
      positions: [{ dealId: 'P1', epic: 'AAPL', size: 2, direction: 'BUY' }, { dealId: 'P2', epic: 'NVDA', size: 3, direction: 'SELL' }],
      orders: [{ dealId: 'O1', epic: 'AAPL', size: 1, direction: 'BUY', level: 90 }, { dealId: 'O2', epic: 'TSLA', size: 4, direction: 'SELL', level: 300 }],
      log: [], fillsOnCancel: new Set(), fillDelay: 0, refuse: new Set(), failReads: 0, verdicts: {},
    });
    useTradeStore.getState().resetTradeState();
    await sync();
  });
  afterEach(() => vi.useRealTimers());

  it('closes every position and cancels every order, each once, and sends no order of its own', async () => {
    const result = await run();
    expect(result).toMatchObject({ status: 'DONE', message: 'Closed 2 position(s) and cancelled 2 order(s). Nothing is left open.' });
    expect([...broker.log].sort()).toEqual(['cancel O1', 'cancel O2', 'close P1', 'close P2']);
    expect(broker.positions).toEqual([]);
    expect(broker.orders).toEqual([]);
    expect(tradeApi.placeMarketOrder).not.toHaveBeenCalled();
    expect(useTradeStore.getState().executingOperations.size).toBe(0);
    expect(useTradeStore.getState().positions).toEqual([]);
  });

  it('closes the position of an order that filled while it was being cancelled', async () => {
    broker.fillsOnCancel.add('O1');
    const result = await run();
    expect(result).toMatchObject({ status: 'DONE' });
    expect(broker.log).toContain('close O1-filled');
    expect(broker.positions).toEqual([]);
  });

  it('waits for a fill the broker lists a moment later', async () => {
    broker.fillsOnCancel.add('O1');
    broker.fillDelay = 300;
    expect(await run()).toMatchObject({ status: 'DONE' });
    expect(broker.positions).toEqual([]);
  });

  it('also clears what this device did not know about', async () => {
    broker.positions.push({ dealId: 'P9', epic: 'META', size: 1, direction: 'BUY' });
    broker.orders.push({ dealId: 'O9', epic: 'META', size: 1, direction: 'BUY', level: 10 });
    expect(await run()).toMatchObject({ status: 'DONE', message: expect.stringContaining('Closed 3 position(s) and cancelled 3 order(s)') });
  });

  it('a refused cancel is named as still working, and everything else still goes', async () => {
    broker.refuse.add('O2');
    const result = await run();
    expect(result).toMatchObject({ status: 'PARTIAL' });
    expect(result.message).toMatch(/^NOT flat\. Closed 2 position\(s\) and cancelled 1 order\(s\)\. Still working: LIMIT SELL 4 TSLA @ 300/);
    expect(broker.log.filter(l => l === 'cancel O2')).toHaveLength(1);
  });

  it('a refused close is named as still open and the orders are still cancelled', async () => {
    broker.refuse.add('P2');
    const result = await run();
    expect(result.status).toBe('PARTIAL');
    expect(result.message).toMatch(/Still open: NVDA SELL 3 \(rejected by the broker/);
    expect(broker.orders).toEqual([]);
  });

  it('never says flat when the broker could not be read', async () => {
    broker.failReads = 100;
    const result = await run();
    expect(result).toMatchObject({ status: 'UNKNOWN', message: expect.stringContaining('check your positions and orders') });
  });

  it('one failed read is retried', async () => {
    broker.failReads = 1;
    expect(await run()).toMatchObject({ status: 'DONE' });
  });

  it('says when there was nothing, and a second press while it runs is ignored', async () => {
    broker.positions = [];
    broker.orders = [];
    await sync();
    await vi.advanceTimersByTimeAsync(10_000);
    useTradeStore.setState({ positions: [], pendingOrders: {} });
    const first = useTradeStore.getState().flattenEverything({ notify: false });
    await expect(useTradeStore.getState().flattenEverything({ notify: false })).resolves.toMatchObject({ message: 'Flatten everything is already running.' });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(first).resolves.toMatchObject({ status: 'NOTHING', message: 'No open positions or resting orders.' });
  });

  it('stops when the account changes half way', async () => {
    const promise = useTradeStore.getState().flattenEverything({ notify: false }).catch(e => e);
    useTradeStore.getState().resetTradeState();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await promise).toMatchObject({ status: 'UNKNOWN', message: expect.stringContaining('session changed') });
  });

  it('Alt+Shift+F (flattenAll) still leaves the resting orders alone', async () => {
    const promise = useTradeStore.getState().flattenAll({ notify: false });
    await vi.advanceTimersByTimeAsync(5_000);
    await promise;
    expect(broker.orders).toHaveLength(2);
    expect(tradeApi.cancelWorkingOrder).not.toHaveBeenCalled();
  });
});
