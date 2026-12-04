/**
 * Cross-branch integration: position sync integrity + order confirmation pipeline +
 * close safety + session lifecycle. Real tradeApi and real store; only HTTP is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toast } from 'sonner';
import { useTradeStore, OrderOutcomeUnknownError } from './useTradeStore';
import { usePriceStore } from './usePriceStore';
import { isRecentlyClosed, isStaleSync, markRecentlyClosed, markSyncApplied } from './tradeSync';
import { findBufferedConfirmation } from './orderConfirmation';
import { api, isOutcomeUnknownError } from '../services/client';
import { tradeApi, TradeApiError } from '../services/trade';
import type { Order, Position } from '../types/trade';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock('../services/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/client')>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const http = api as unknown as Record<'get' | 'post' | 'put' | 'delete', ReturnType<typeof vi.fn>>;

const res = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

/** What the (possibly lagging) broker currently lists. */
let broker: { positions: any[]; workingOrders: any[] };

const rawPos = (dealId: string, extra: Record<string, unknown> = {}) => ({
  position: { dealId, size: 1, direction: 'BUY', level: 100, createdDateUTC: '2026-01-01T00:00:00', ...extra },
  market: { epic: 'AAPL' },
});
const rawOrder = (dealId: string, extra: Record<string, unknown> = {}) => ({
  workingOrderData: {
    dealId, epic: 'AAPL', direction: 'BUY', orderSize: 1, orderLevel: 95, orderType: 'LIMIT',
    createdDateUTC: '2026-01-01T00:00:00', ...extra,
  },
  marketData: { epic: 'AAPL' },
});

const pos = (dealId: string, extra: Partial<Position> = {}): Position => ({
  dealId, epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 100, timestamp: 1, ...extra,
});
const order = (dealReference: string, extra: Partial<Order> = {}): Order => ({
  dealReference, epic: 'AAPL', size: 1, type: 'MARKET', direction: 'BUY', status: 'PENDING',
  timestamp: Date.now(), ...extra,
});
const working = (dealReference: string, dealId: string, extra: Partial<Order> = {}): Order =>
  order(dealReference, {
    type: 'LIMIT', level: 95, status: 'WORKING', dealId, workingOrderId: dealId, timestamp: Date.now() - 60_000, ...extra,
  });

const store = () => useTradeStore.getState();
const positionIds = () => store().positions.map(p => p.dealId).sort();
const orderKeys = () => Object.keys(store().pendingOrders).sort();

const defaultGet = async (path: string) => {
  if (path === 'order/v1/confirms/CLOSE-REF') return res(200, { dealStatus: 'ACCEPTED' });
  if (path.startsWith('order/v1/positions')) return res(200, { positions: broker.positions });
  if (path.startsWith('order/v1/workingorders')) return res(200, { workingOrders: broker.workingOrders });
  if (path.startsWith('order/v1/history')) return res(200, { activities: [] });
  return res(404, { errorCode: 'error.not-found' });
};

beforeEach(() => {
  vi.clearAllMocks();
  broker = { positions: [], workingOrders: [] };
  http.get.mockImplementation(defaultGet);
  http.delete.mockImplementation(async () => res(200, { dealReference: 'CLOSE-REF' }));
  http.post.mockImplementation(async () => res(200, { dealReference: 'o_new' }));
  store().resetTradeState();
  usePriceStore.setState({ prices: { AAPL: { bid: 100, ask: 101, timestamp: Date.now() } } });
});

afterEach(() => {
  store().resetTradeState();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('(a) syncPositions: sequence merge + session guard + WORKING reconciliation', () => {
  it('keeps one entry per broker order: absorbs a sync copy and applies broker amendments to the original', async () => {
    useTradeStore.setState({
      pendingOrders: {
        REF: working('REF', 'wo-1'),
        'wo-1': order('wo-1', { type: 'LIMIT', level: 95, dealId: 'wo-1', workingOrderId: 'wo-1' }),
      },
    });
    broker.workingOrders = [rawOrder('wo-1', { orderLevel: 96 })];

    await store().syncPositions();

    expect(orderKeys()).toEqual(['REF']);
    expect(store().pendingOrders.REF).toMatchObject({ status: 'WORKING', level: 96 });
  });

  it('drops a WORKING order the broker no longer lists only once it is older than 5s, without inventing fills', async () => {
    useTradeStore.setState({
      pendingOrders: {
        OLD: working('OLD', 'wo-old'),
        FRESH: working('FRESH', 'wo-fresh', { timestamp: Date.now() }),
      },
    });

    await store().syncPositions();

    expect(orderKeys()).toEqual(['FRESH']);
    expect(store().executions).toEqual([]);
  });

  it('a snapshot requested before the order was confirmed WORKING neither drops it nor adds a copy', async () => {
    useTradeStore.setState({ pendingOrders: { REF: order('REF', { type: 'LIMIT', level: 95, timestamp: Date.now() - 60_000 }) } });
    const orders = deferred<any>();
    http.get.mockImplementation((path: string) =>
      path.startsWith('order/v1/workingorders') ? orders.promise : defaultGet(path));

    const sync = store().syncPositions();
    store().handleConfirmation({ dealReference: 'REF', dealStatus: 'ACCEPTED', dealId: 'wo-1', level: 95, epic: 'AAPL' } as any);
    orders.resolve(res(200, { workingOrders: [] }));
    await sync;

    expect(orderKeys()).toEqual(['REF']);
    expect(store().pendingOrders.REF.status).toBe('WORKING');
  });

  it('a WORKING order removed locally mid-request is not resurrected under its dealId', async () => {
    useTradeStore.setState({ pendingOrders: { REF: working('REF', 'wo-1') } });
    const orders = deferred<any>();
    http.get.mockImplementation((path: string) =>
      path.startsWith('order/v1/workingorders') ? orders.promise : defaultGet(path));

    const sync = store().syncPositions();
    useTradeStore.setState({ pendingOrders: {} });
    orders.resolve(res(200, { workingOrders: [rawOrder('wo-1')] }));
    await sync;

    expect(orderKeys()).toEqual([]);
  });

  it('turns a legacy ACCEPTED limit order that the broker still lists into WORKING (single entry)', async () => {
    useTradeStore.setState({ pendingOrders: { REF: working('REF', 'wo-1', { status: 'ACCEPTED' }) } });
    broker.workingOrders = [rawOrder('wo-1')];

    await store().syncPositions();

    expect(orderKeys()).toEqual(['REF']);
    expect(store().pendingOrders.REF.status).toBe('WORKING');
  });

  it('drops a snapshot that was in flight across a reset, and still applies the next one', async () => {
    const positions = deferred<any>();
    http.get.mockImplementationOnce(() => positions.promise);
    const stale = store().syncPositions();
    store().resetTradeState();
    positions.resolve(res(200, { positions: [rawPos('OLD-ENV')] }));
    await stale;
    expect(positionIds()).toEqual([]);

    broker.positions = [rawPos('NEW-ENV')];
    await store().syncPositions();
    expect(positionIds()).toEqual(['NEW-ENV']);
  });
});

describe('(b) WORKING is a live status everywhere', () => {
  it('survives persistence pruning and rehydrate however old it is, and is not polled', async () => {
    const old = working('o_ref', 'wo-1', { timestamp: Date.now() - 3 * 24 * 3600 * 1000 });
    localStorage.setItem('trade-storage', JSON.stringify({ state: { positions: [], pendingOrders: { o_ref: old } }, version: 0 }));

    await useTradeStore.persist.rehydrate();

    expect(store().pendingOrders.o_ref?.status).toBe('WORKING');
    expect(store().watchdogTimers).toEqual({});
    useTradeStore.setState({}); // re-persist
    expect(JSON.parse(localStorage.getItem('trade-storage')!).state.pendingOrders.o_ref).toBeDefined();
    localStorage.clear();
  });

  it('is not treated as PENDING by the watchdog', async () => {
    vi.useFakeTimers();
    useTradeStore.setState({ pendingOrders: { REF: working('REF', 'wo-1') } });

    store().startWatchdog('REF');
    await vi.advanceTimersByTimeAsync(5000);

    expect(http.get).not.toHaveBeenCalled();
  });

  it('can be cancelled individually', async () => {
    useTradeStore.setState({ pendingOrders: { REF: working('REF', 'wo-1') } });

    await store().cancelWorkingOrder('wo-1');

    expect(http.delete).toHaveBeenCalledWith('order/v1/workingorders/wo-1', expect.anything());
    expect(orderKeys()).toEqual([]);
  });

  it('cancel-all sends one DELETE per broker order even with two local entries for it', async () => {
    useTradeStore.setState({
      pendingOrders: {
        REF: working('REF', 'wo-1'),
        'wo-1': order('wo-1', { type: 'LIMIT', dealId: 'wo-1', workingOrderId: 'wo-1' }),
      },
    });

    await store().cancelAllWorkingOrders();

    expect(http.delete).toHaveBeenCalledTimes(1);
    expect(orderKeys()).toEqual([]);
  });
});

describe('(c) an accepted close/cancel cannot be undone by a lagging snapshot', () => {
  const closeActions: [string, Position[], () => Promise<unknown>, string[]][] = [
    ['flattenPosition', [pos('P1')], () => store().flattenPosition('P1'), ['P1']],
    ['flattenSymbol', [pos('P1'), pos('P2')], () => store().flattenSymbol('AAPL'), ['P1', 'P2']],
    ['flattenHalfSymbol', [pos('P1', { entryPrice: 110 }), pos('P2')], () => store().flattenHalfSymbol('AAPL'), ['P1']],
    ['flattenAll', [pos('P1'), pos('P2', { epic: 'TSLA' })], () => store().flattenAll(), ['P1', 'P2']],
    ['closeClosestPosition', [pos('P1', { entryPrice: 110 }), pos('P2')], () => store().closeClosestPosition('AAPL'), ['P1']],
  ];

  it.each(closeActions)('%s', async (_name, held, run, closed) => {
    useTradeStore.setState({ positions: held });
    broker.positions = held.map(p => rawPos(p.dealId)); // broker has not caught up yet

    await run();
    await store().syncPositions();

    expect(positionIds()).toEqual(held.map(p => p.dealId).filter(id => !closed.includes(id)));
  });

  it('an "already closed" outcome (DELETE 404) is remembered too', async () => {
    useTradeStore.setState({ positions: [pos('P1')] });
    broker.positions = [rawPos('P1')];
    http.delete.mockResolvedValue(res(404, { errorCode: 'error.not-found.dealId' }));

    await store().flattenPosition('P1');
    await store().syncPositions();

    expect(positionIds()).toEqual([]);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('a close that was not accepted is not remembered', async () => {
    useTradeStore.setState({ positions: [pos('P1')] });
    broker.positions = [rawPos('P1')];
    http.delete.mockResolvedValue(res(500, { error: 'upstream' }));

    await expect(store().flattenPosition('P1')).rejects.toThrow(/status unknown/i);

    expect(isRecentlyClosed('P1')).toBe(false);
    expect(positionIds()).toEqual(['P1']);
  });

  it('an unconfirmed "ghost" error whose text mentions 404 does not hide the position from the next snapshot', async () => {
    useTradeStore.setState({ positions: [pos('P1')] });
    broker.positions = [rawPos('P1')]; // verified still open
    http.delete.mockResolvedValue(res(500, { error: 'upstream returned 404' }));

    await expect(store().flattenPosition('P1')).rejects.toThrow(/status unknown/i);
    await store().syncPositions();

    expect(positionIds()).toEqual(['P1']);
  });

  it.each([
    ['cancelWorkingOrder', () => store().cancelWorkingOrder('wo-1')],
    ['cancelAllWorkingOrders', () => store().cancelAllWorkingOrders()],
  ])('%s', async (_name, run) => {
    useTradeStore.setState({ pendingOrders: { REF: working('REF', 'wo-1') } });
    broker.workingOrders = [rawOrder('wo-1')];

    await run();
    await store().syncPositions();

    expect(orderKeys()).toEqual([]);
  });

  it('a failed cancel keeps the order and is not remembered', async () => {
    useTradeStore.setState({ pendingOrders: { REF: working('REF', 'wo-1') } });
    http.delete.mockResolvedValue(res(400, { errorCode: 'error.invalid' }));

    await expect(store().cancelAllWorkingOrders()).rejects.toThrow(/Still working/);

    expect(isRecentlyClosed('wo-1')).toBe(false);
    expect(orderKeys()).toEqual(['REF']);
  });

  it('a first-time but late confirmation does not re-open a deal that was already closed', async () => {
    useTradeStore.setState({ pendingOrders: { REF: order('REF') }, positions: [pos('P1')] });

    await store().flattenPosition('P1'); // position seen via sync, closed before its confirmation arrived
    store().handleConfirmation({ dealReference: 'REF', dealStatus: 'ACCEPTED', dealId: 'P1', level: 100, epic: 'AAPL', size: 1 } as any);

    expect(store().pendingOrders.REF.status).toBe('ACCEPTED');
    expect(positionIds()).toEqual([]);
  });
});

describe('(d) resetTradeState clears all module-level memory, locks and timers', () => {
  it('forgets recently closed deals and the applied-snapshot sequence', () => {
    markRecentlyClosed('P1');
    markSyncApplied(1_000_000);
    expect(isStaleSync(1)).toBe(true);

    store().resetTradeState();

    expect(isRecentlyClosed('P1')).toBe(false);
    expect(isStaleSync(1)).toBe(false);
  });

  it('forgets processed confirmations', () => {
    const confirmation = { dealReference: 'REF', dealStatus: 'ACCEPTED', dealId: 'D1', level: 100, epic: 'AAPL', size: 1 } as any;
    store().addPendingOrder('REF', order('REF'));
    store().handleConfirmation(confirmation);
    expect(Object.keys(store().processedConfirmations).length).toBeGreaterThan(0);

    store().resetTradeState();
    expect(store().processedConfirmations).toEqual({});

    store().addPendingOrder('REF', order('REF'));
    store().handleConfirmation(confirmation);
    expect(positionIds()).toEqual(['D1']);
  });

  it('cancels the second reconcile pass of an unknown order outcome', async () => {
    vi.useFakeTimers();
    http.post.mockRejectedValue(new Error('network error'));
    await expect(store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', bid: 100, ofr: 101 }))
      .rejects.toBeInstanceOf(OrderOutcomeUnknownError);

    store().resetTradeState();
    http.get.mockClear();
    await vi.advanceTimersByTimeAsync(20_000);

    expect(http.get).not.toHaveBeenCalled();
  });

  it('an order that resolves after the reset is not registered, and does not release the new session\'s lock', async () => {
    vi.useFakeTimers();
    const first = deferred<any>();
    const second = deferred<any>();
    http.post.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const params = { epic: 'AAPL', size: 1, direction: 'BUY' as const, bid: 100, ofr: 101 };

    const old = store().placeOrder(params);
    store().resetTradeState();
    const fresh = store().placeOrder(params);
    first.resolve(res(200, { dealReference: 'o_old-env' }));
    await expect(old).resolves.toBe('o_old-env');

    expect(orderKeys()).toEqual([]);
    expect(store().executingOperations.has('placeOrder_AAPL')).toBe(true);

    second.resolve(res(200, { dealReference: 'o_new-env' }));
    await fresh;
    expect(orderKeys()).toEqual(['o_new-env']);
    expect(store().executingOperations.has('placeOrder_AAPL')).toBe(false);
  });

  it('an unknown outcome that surfaces after the reset does not reconcile into the new view', async () => {
    const post = deferred<any>();
    http.post.mockReturnValueOnce(post.promise);
    const pending = store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', bid: 100, ofr: 101 });
    store().resetTradeState();
    post.reject(new Error('network error'));

    await expect(pending).rejects.toBeInstanceOf(OrderOutcomeUnknownError);
    expect(http.get).not.toHaveBeenCalled();
  });

  it('a watchdog answer that arrives after the reset is discarded', async () => {
    vi.useFakeTimers();
    const confirm = deferred<any>();
    http.get.mockReturnValue(confirm.promise);
    store().addPendingOrder('REF', order('REF'));
    await vi.advanceTimersByTimeAsync(2100);

    store().resetTradeState();
    confirm.resolve(res(200, { dealReference: 'REF', dealStatus: 'ACCEPTED', dealId: 'D1', level: 100 }));
    await vi.advanceTimersByTimeAsync(0);

    expect(store().confirmationBuffer).toEqual({});
  });

  it('a flatten-half interrupted by a reset sends no trim into the new account', async () => {
    useTradeStore.setState({ positions: [pos('P1', { size: 10 })] });
    const live = deferred<any>();
    http.get.mockReturnValueOnce(live.promise);

    const half = store().flattenHalfSymbol('AAPL');
    await vi.waitFor(() => expect(http.get).toHaveBeenCalled());
    store().resetTradeState();
    live.resolve(res(200, { positions: [rawPos('OTHER', { size: 10 })] }));
    await half;

    expect(http.post).not.toHaveBeenCalled();
    expect(http.delete).not.toHaveBeenCalled();
  });
});

describe('(e) services/trade: one positions fetcher, every read throws on failure', () => {
  it.each([
    ['fetchPositions', () => tradeApi.fetchPositions()],
    ['fetchLivePositions', () => tradeApi.fetchLivePositions()],
    ['fetchWorkingOrders', () => tradeApi.fetchWorkingOrders()],
    ['fetchActivityHistory', () => tradeApi.fetchActivityHistory()],
    ['fetchActivityHistoryRange', () => tradeApi.fetchActivityHistoryRange('a', 'b')],
    ['getConfirmation', () => tradeApi.getConfirmation('REF')],
  ])('%s rejects a 200 without the expected content', async (_name, read) => {
    http.get.mockResolvedValue(res(200, {}));
    await expect(read()).rejects.toBeInstanceOf(TradeApiError);
    http.get.mockResolvedValue(res(200));
    await expect(read()).rejects.toBeInstanceOf(TradeApiError);
  });

  it('fetchLivePositions is fetchPositions in the flat shape', async () => {
    const spy = vi.spyOn(tradeApi, 'fetchPositions');
    broker.positions = [rawPos('P1', { size: 3 })];

    await expect(tradeApi.fetchLivePositions()).resolves.toEqual([{ dealId: 'P1', epic: 'AAPL', size: 3, direction: 'BUY' }]);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('a rejected close that cannot be verified (200 without a list) sends no counter-order', async () => {
    http.delete.mockResolvedValue(res(400, { errorCode: 'error.invalid' }));
    http.get.mockResolvedValue(res(200, {}));

    await expect(tradeApi.closePosition('P1')).rejects.toThrow(/could not be re-verified/);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('a status-less watchdog response leaves the order PENDING', async () => {
    vi.useFakeTimers();
    http.get.mockResolvedValue(res(200));
    store().addPendingOrder('REF', order('REF'));

    await vi.advanceTimersByTimeAsync(2100);

    expect(store().pendingOrders.REF.status).toBe('PENDING');
  });
});

describe('(f) unknown outcome is decided by TradeApiError status', () => {
  it.each([undefined, 408, 500, 502, 503, 504])('status %s is unknown', status => {
    expect(isOutcomeUnknownError(new TradeApiError('Capital.com Rejection: socket hang up', status))).toBe(true);
  });

  it.each([400, 401, 403, 404, 429])('status %s is a definite failure, whatever the text says', status => {
    expect(isOutcomeUnknownError(new TradeApiError('network error', status))).toBe(false);
  });

  const place = () => store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', bid: 100, ofr: 101 });

  it('a proxy 502 with a JSON body on an order POST reports "status unknown"', async () => {
    vi.useFakeTimers();
    http.post.mockResolvedValue(res(502, { error: 'Proxy Error', message: 'other side closed' }));

    await expect(place()).rejects.toThrow('Order status unknown');
    expect(http.get).toHaveBeenCalled();
  });

  it('a 400 rejection on an order POST stays a failure', async () => {
    http.post.mockResolvedValue(res(400, { errorCode: 'error.invalid.size.minvalue' }));

    await expect(place()).rejects.toThrow('Capital.com Rejection');
    expect(http.get).not.toHaveBeenCalled();
  });

  it('a flatten-half trim with an unknown outcome is never followed by a full flatten', async () => {
    vi.useFakeTimers();
    useTradeStore.setState({ positions: [pos('P1', { size: 10 })] });
    broker.positions = [rawPos('P1', { size: 10 })];
    http.post.mockResolvedValue(res(504, { message: 'minimum size gateway timeout' }));

    const half = store().flattenHalfSymbol('AAPL');
    await vi.advanceTimersByTimeAsync(1000);
    await half;

    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.delete).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining('Order status unknown'));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a buffered close confirmation is never claimed as the outcome of an unknown order', () => {
    const buffer = {
      'p_close': {
        dealReference: 'p_close', status: 'ACCEPTED', epic: 'AAPL', direction: 'SELL', size: 1, receivedAt: 10,
        affectedDeals: [{ dealId: 'P1', status: 'FULLY_CLOSED' }],
      } as any,
    };
    expect(findBufferedConfirmation(buffer, { epic: 'AAPL', direction: 'SELL', size: 1 }, 0)).toBeNull();
  });
});
