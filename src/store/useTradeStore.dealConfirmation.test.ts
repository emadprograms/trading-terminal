/**
 * Debug session order-failure-reporting #3: DELETE / PUT answering 200 only means "received". The
 * broker's verdict (e.g. REJECTED: market closed) is in the confirmation of the returned
 * dealReference. Success is reported, and local state changed, only when it says ACCEPTED.
 * Nothing is ever sent automatically as a consequence of a verdict.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toast } from 'sonner';
import { useTradeStore } from './useTradeStore';
import { usePriceStore } from './usePriceStore';
import { isRecentlyClosed } from './tradeSync';
import { evaluateDealAction, normalizeConfirmation } from './orderConfirmation';
import { api } from '../services/client';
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

const accepted = (extra: Record<string, unknown> = {}) => () => res(200, { dealStatus: 'ACCEPTED', ...extra });
const rejected = (reason = 'MARKET_CLOSED') => () => res(200, { dealStatus: 'REJECTED', rejectReason: reason });
const notYet = () => res(404, { errorCode: 'error.not-found.dealReference' });

/** What GET /confirms/{ref} answers; "not yet available" by default. */
let confirms: Record<string, () => unknown>;
/** What the broker lists. null: the read fails. */
let broker: { positions: any[] | null; workingOrders: any[] | null };

const rawPos = (dealId: string, extra: Record<string, unknown> = {}) => ({
  position: { dealId, size: 1, direction: 'BUY', level: 100, createdDateUTC: '2026-01-01T00:00:00', ...extra },
  market: { epic: 'AAPL' },
});
const rawOrder = (dealId: string) => ({
  workingOrderData: { dealId, epic: 'AAPL', direction: 'BUY', orderSize: 1, orderLevel: 95, orderType: 'LIMIT', createdDateUTC: '2026-01-01T00:00:00' },
  marketData: { epic: 'AAPL' },
});
const pos = (dealId: string, extra: Partial<Position> = {}): Position => ({
  dealId, epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 100, timestamp: 1, ...extra,
});
const working = (dealId: string): Order => ({
  dealReference: `ref-${dealId}`, epic: 'AAPL', size: 1, type: 'LIMIT', level: 95, direction: 'BUY', status: 'WORKING',
  dealId, workingOrderId: dealId, timestamp: Date.now() - 60_000,
});

const store = () => useTradeStore.getState();
const positionIds = () => store().positions.map(p => p.dealId).sort();
const orderIds = () => Object.values(store().pendingOrders).map(o => o.dealId).sort();
const exits = () => store().executions.filter(e => e.action === 'EXIT');
const idOf = (path: string) => path.split('?')[0].split('/').pop()!;
const gets = (prefix: string) => http.get.mock.calls.filter(([p]) => String(p).startsWith(prefix)).length;
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function hold(...positions: Position[]) {
  useTradeStore.setState({ positions });
  broker.positions = positions.map(p => rawPos(p.dealId, { stopLevel: p.stopLevel, profitLevel: p.profitLevel, size: p.size }));
}
function rest(...ids: string[]) {
  useTradeStore.setState({ pendingOrders: Object.fromEntries(ids.map(id => [`ref-${id}`, working(id)])) });
  broker.workingOrders = ids.map(rawOrder);
}

/** Track an action without leaving its rejection unobserved. */
function watch<T>(promise: Promise<T>) {
  const state: { settled: boolean; value?: any; error?: any } = { settled: false };
  const done = promise.then(
    value => { state.settled = true; state.value = value; },
    error => { state.settled = true; state.error = error; },
  );
  return Object.assign(state, { done });
}
/** Run an action to completion, however long the confirmation wait takes. */
async function finish<T>(promise: Promise<T>, ms = 10_000) {
  const state = watch(promise);
  await tick(ms);
  await state.done;
  return state;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  confirms = {};
  broker = { positions: [], workingOrders: [] };
  http.get.mockImplementation(async (path: string) => {
    if (path.startsWith('order/v1/confirms/')) return (confirms[idOf(path)] ?? notYet)();
    if (path.startsWith('order/v1/positions')) return broker.positions ? res(200, { positions: broker.positions }) : res(503, {});
    if (path.startsWith('order/v1/workingorders')) return broker.workingOrders ? res(200, { workingOrders: broker.workingOrders }) : res(503, {});
    return res(200, { activities: [] });
  });
  http.delete.mockImplementation(async (path: string) => res(200, { dealReference: `p_${idOf(path)}` }));
  http.put.mockImplementation(async (path: string) => res(200, { dealReference: `p_${idOf(path)}` }));
  http.post.mockImplementation(async () => res(200, { dealReference: 'o_new' }));
  store().resetTradeState();
  usePriceStore.setState({ prices: { AAPL: { bid: 100, ask: 101, timestamp: Date.now() } } });
});

afterEach(() => {
  store().resetTradeState();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('evaluateDealAction', () => {
  const verdict = (kind: 'close' | 'cancel' | 'amend', raw: Record<string, unknown>) =>
    evaluateDealAction(kind, 'D1', normalizeConfirmation({ dealReference: 'r', ...raw })).verdict;

  it.each([
    ['close', { dealStatus: 'ACCEPTED' }, 'ACCEPTED'],
    ['close', { dealStatus: 'ACCEPTED', status: 'CLOSED', affectedDeals: [{ dealId: 'D1', status: 'FULLY_CLOSED' }] }, 'ACCEPTED'],
    ['close', { status: 'DELETED' }, 'ACCEPTED'],
    ['close', { dealStatus: 'REJECTED', status: 'OPEN' }, 'REJECTED'],
    ['close', { status: 'REJECTED' }, 'REJECTED'],
    ['close', { dealStatus: 'ACCEPTED', affectedDeals: [{ dealId: 'D1', status: 'PARTIALLY_CLOSED' }] }, 'PARTIAL'],
    ['close', { dealStatus: 'ACCEPTED', status: 'OPEN', affectedDeals: [{ dealId: 'NEW', status: 'OPENED' }] }, 'INCONCLUSIVE'],
    ['close', { dealStatus: 'ACCEPTED', affectedDeals: [{ dealId: 'D1', status: 'AMENDED' }] }, 'INCONCLUSIVE'],
    ['close', { status: 'PENDING' }, 'INCONCLUSIVE'],
    ['cancel', { dealStatus: 'ACCEPTED', status: 'DELETED' }, 'ACCEPTED'],
    ['cancel', { status: 'DELETED' }, 'ACCEPTED'],
    ['cancel', { dealStatus: 'REJECTED' }, 'REJECTED'],
    // Capital.com answers a cancel under the order's own reference: these are the raw reads of
    // one LIMIT order on Demo, after placing it and after cancelling it.
    ['cancel', { dealStatus: 'ACCEPTED', status: 'OPEN', dealId: 'D1', affectedDeals: [{ dealId: 'D1', status: 'OPENED' }] }, 'INCONCLUSIVE'],
    ['cancel', { dealStatus: 'ACCEPTED', status: 'DELETED', dealId: 'D1', affectedDeals: [{ dealId: 'D1', status: 'DELETED' }] }, 'ACCEPTED'],
    ['amend', { dealStatus: 'ACCEPTED', status: 'OPEN', affectedDeals: [{ dealId: 'D1', status: 'AMENDED' }] }, 'ACCEPTED'],
    ['amend', { dealStatus: 'REJECTED' }, 'REJECTED'],
    ['amend', { status: 'OPEN' }, 'INCONCLUSIVE'],
  ] as const)('%s %j -> %s', (kind, raw, expected) => {
    expect(verdict(kind, raw)).toBe(expected);
  });
});

describe('close', () => {
  it('ACCEPTED: removes the position, remembers it and records the EXIT at the confirmed price', async () => {
    hold(pos('P1'));
    confirms.p_P1 = accepted({ level: 105, affectedDeals: [{ dealId: 'P1', status: 'FULLY_CLOSED' }] });

    const run = await finish(store().flattenPosition('P1'));

    expect(run.value).toMatchObject({ status: 'DONE', message: 'Position closed' });
    expect(positionIds()).toEqual([]);
    expect(isRecentlyClosed('P1')).toBe(true);
    expect(exits()).toMatchObject([{ dealId: 'P1', price: 105, direction: 'SELL', size: 1 }]);
    expect(gets('order/v1/confirms/p_P1')).toBe(1);
  });

  it('claims the deal and keeps the position until the broker answers', async () => {
    hold(pos('P1'));

    const run = watch(store().flattenPosition('P1'));
    await tick(100);

    expect(run.settled).toBe(false);
    expect(positionIds()).toEqual(['P1']);
    expect(exits()).toEqual([]);
    expect(store().closingDealIds.has('P1')).toBe(true);
    await expect(store().flattenPosition('P1')).resolves.toMatchObject({ status: 'NOTHING' });
    broker.positions = [];
    await store().syncPositions();
    expect(positionIds()).toEqual(['P1']);
    expect(toast.success).not.toHaveBeenCalled();

    confirms.p_P1 = accepted();
    await tick(5000);
    await run.done;
    expect(run.value).toMatchObject({ status: 'DONE' });
    expect(http.delete).toHaveBeenCalledTimes(1);
  });

  it('REJECTED: keeps the position, records no EXIT, toasts the reason and sends nothing', async () => {
    hold(pos('P1'));
    confirms.p_P1 = rejected('MARKET_CLOSED');

    const run = await finish(store().flattenPosition('P1'));

    expect(run.error).toMatchObject({ status: 'REJECTED', message: expect.stringContaining('MARKET_CLOSED') });
    expect(toast.error).toHaveBeenCalledWith(run.error.message);
    expect(toast.success).not.toHaveBeenCalled();
    expect(positionIds()).toEqual(['P1']);
    expect(isRecentlyClosed('P1')).toBe(false);
    expect(exits()).toEqual([]);
    expect(store().closingDealIds.size).toBe(0);
    expect(http.delete).toHaveBeenCalledTimes(1);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('waits for a confirmation that is not available at once', async () => {
    hold(pos('P1'));
    let polls = 0;
    confirms.p_P1 = () => (++polls < 4 ? notYet() : accepted()());

    const run = await finish(store().flattenPosition('P1'));

    expect(run.value).toMatchObject({ status: 'DONE' });
    expect(polls).toBe(4);
  });

  it('no confirmation, still listed: says the status is unknown and keeps the position', async () => {
    hold(pos('P1'));

    const run = await finish(store().flattenPosition('P1'));

    expect(run.error).toMatchObject({ status: 'UNKNOWN', message: expect.stringMatching(/status unknown/i) });
    expect(toast.warning).toHaveBeenCalledWith(run.error.message);
    expect(toast.success).not.toHaveBeenCalled();
    expect(positionIds()).toEqual(['P1']);
    expect(isRecentlyClosed('P1')).toBe(false);
    expect(exits()).toEqual([]);
    expect(store().closingDealIds.size).toBe(0);
    expect(http.delete).toHaveBeenCalledTimes(1);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('no confirmation, no longer listed: reconciled as closed, without inventing an exit price', async () => {
    hold(pos('P1'));
    http.delete.mockImplementation(async () => { broker.positions = []; return res(200, { dealReference: 'p_P1' }); });

    const run = await finish(store().flattenPosition('P1'));

    expect(run.value).toMatchObject({ status: 'DONE' });
    expect(positionIds()).toEqual([]);
    expect(exits()).toEqual([]);
  });

  it('no confirmation and the positions cannot be read: unknown, nothing removed', async () => {
    hold(pos('P1'));
    broker.positions = null;

    const run = await finish(store().flattenPosition('P1'));

    expect(run.error.status).toBe('UNKNOWN');
    expect(positionIds()).toEqual(['P1']);
  });

  it('a 200 without a dealReference cannot be confirmed: reconciled, not assumed', async () => {
    hold(pos('P1'));
    http.delete.mockResolvedValue(res(200, {}));

    const run = await finish(store().flattenPosition('P1'));

    expect(run.error.status).toBe('UNKNOWN');
    expect(positionIds()).toEqual(['P1']);
    expect(gets('order/v1/confirms/')).toBe(0);
  });

  it('"already closed" (DELETE 404) needs no confirmation', async () => {
    hold(pos('P1'));
    http.delete.mockResolvedValue(res(404, { errorCode: 'error.not-found.dealId' }));

    const run = await finish(store().flattenPosition('P1'), 0);

    expect(run.value).toMatchObject({ status: 'DONE' });
    expect(gets('order/v1/confirms/')).toBe(0);
  });

  it('PARTIALLY_CLOSED: not reported as closed; the broker decides the remaining size', async () => {
    hold(pos('P1', { size: 4 }));
    confirms.p_P1 = accepted({ affectedDeals: [{ dealId: 'P1', status: 'PARTIALLY_CLOSED' }] });
    http.delete.mockImplementation(async () => { broker.positions = [rawPos('P1', { size: 1 })]; return res(200, { dealReference: 'p_P1' }); });

    const run = await finish(store().flattenPosition('P1'));

    expect(run.error.status).toBe('PARTIAL');
    expect(store().positions).toMatchObject([{ dealId: 'P1', size: 1 }]);
    expect(isRecentlyClosed('P1')).toBe(false);
  });

  it('takes the confirmation the stream delivered before the HTTP response', async () => {
    hold(pos('P1'));
    http.delete.mockImplementation(async () => {
      store().handleConfirmation({ dealReference: 'p_P1', dealStatus: 'ACCEPTED', level: 104 } as any);
      return res(200, { dealReference: 'p_P1' });
    });

    const run = await finish(store().flattenPosition('P1'), 0);

    expect(run.value).toMatchObject({ status: 'DONE' });
    expect(exits()).toMatchObject([{ price: 104 }]);
    expect(store().confirmationBuffer).toEqual({});
  });

  it('takes the confirmation the stream delivers while waiting', async () => {
    hold(pos('P1'));
    const run = watch(store().flattenPosition('P1'));
    await tick(100);

    store().handleConfirmation({ dealReference: 'p_P1', dealStatus: 'REJECTED', rejectReason: 'MARKET_CLOSED' } as any);
    await tick(0);

    expect(run.settled).toBe(true);
    expect(run.error.status).toBe('REJECTED');
    expect(positionIds()).toEqual(['P1']);
    expect(store().confirmationBuffer).toEqual({});
  });

  it('keeps an inconclusive stream message for a tracked close out of the order buffer', async () => {
    hold(pos('P1'));
    const run = watch(store().flattenPosition('P1'));
    await tick(100);

    store().handleConfirmation({ dealReference: 'p_P1', status: 'PENDING', epic: 'AAPL', direction: 'SELL', size: 1 } as any);

    expect(store().confirmationBuffer).toEqual({}); // it must never be claimed as a new order's confirmation
    expect(run.settled).toBe(false);
    confirms.p_P1 = accepted();
    await tick(5000);
    expect(run.value).toMatchObject({ status: 'DONE' });
  });

  it('a REJECTED that arrives after the wait gave up is still toasted', async () => {
    hold(pos('P1'));
    await finish(store().flattenPosition('P1'));

    store().handleConfirmation({ dealReference: 'p_P1', dealStatus: 'REJECTED', rejectReason: 'MARKET_CLOSED' } as any);
    await tick(0);

    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/rejected.*MARKET_CLOSED/i));
    expect(positionIds()).toEqual(['P1']);
  });

  it('an ACCEPTED that arrives after the wait gave up closes the position', async () => {
    hold(pos('P1'));
    await finish(store().flattenPosition('P1'));

    store().handleConfirmation({ dealReference: 'p_P1', dealStatus: 'ACCEPTED', level: 103 } as any);
    await tick(0);

    expect(positionIds()).toEqual([]);
    expect(isRecentlyClosed('P1')).toBe(true);
    expect(exits()).toMatchObject([{ price: 103 }]);
    expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/confirmed/i));
  });

  it('a verdict from a poll that was still out when the wait gave up is not thrown away', async () => {
    hold(pos('P1'));
    confirms.p_P1 = () => new Promise(resolve => setTimeout(() => resolve(accepted({ level: 107 })()), 9000));
    const run = await finish(store().flattenPosition('P1'), 8500);
    expect(run.error.status).toBe('UNKNOWN');

    await tick(1000);

    expect(positionIds()).toEqual([]);
    expect(exits()).toMatchObject([{ price: 107 }]);
    expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/confirmed/i));
  });

  it('a late REJECTED after the position seemed gone undoes the recently-closed mark and restores it', async () => {
    hold(pos('P1'));
    http.delete.mockImplementation(async () => { broker.positions = []; return res(200, { dealReference: 'p_P1' }); });
    await finish(store().flattenPosition('P1'));
    expect(isRecentlyClosed('P1')).toBe(true);

    broker.positions = [rawPos('P1')];
    store().handleConfirmation({ dealReference: 'p_P1', dealStatus: 'REJECTED', rejectReason: 'MARKET_CLOSED' } as any);
    await tick(100);

    expect(isRecentlyClosed('P1')).toBe(false);
    expect(positionIds()).toEqual(['P1']);
    expect(exits()).toEqual([]);
  });

  it('a session change while waiting: nothing is applied or polled for the new session', async () => {
    hold(pos('P1'));
    const run = watch(store().flattenPosition('P1'));
    await tick(100);

    store().resetTradeState();
    confirms.p_P1 = accepted();
    const polls = gets('order/v1/confirms/');
    await tick(20_000);

    expect(run.error).toMatchObject({ status: 'UNKNOWN' });
    expect(toast.success).not.toHaveBeenCalled();
    expect(store().executions).toEqual([]);
    expect(isRecentlyClosed('P1')).toBe(false);
    expect(gets('order/v1/confirms/')).toBe(polls);
  });
});

describe('close fallback counter-order', () => {
  /** DELETE definitely refused while the deal is open: the counter-order goes out. */
  function refusedDelete(dealId: string) {
    hold(pos(dealId));
    http.delete.mockResolvedValue(res(400, { errorCode: 'error.invalid.request' }));
    http.post.mockResolvedValue(res(200, { dealReference: `o_${dealId}` }));
  }

  it('ACCEPTED as closing the deal: closed', async () => {
    refusedDelete('CO1');
    confirms.o_CO1 = accepted({ affectedDeals: [{ dealId: 'CO1', status: 'FULLY_CLOSED' }] });

    const run = await finish(store().flattenPosition('CO1'));

    expect(run.value).toMatchObject({ status: 'DONE' });
    expect(positionIds()).toEqual([]);
  });

  it('REJECTED: the position stays and nothing else is sent', async () => {
    refusedDelete('CO2');
    confirms.o_CO2 = rejected();

    const run = await finish(store().flattenPosition('CO2'));

    expect(run.error.status).toBe('REJECTED');
    expect(positionIds()).toEqual(['CO2']);
    expect(http.post).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unconfirmed', 'CO3', undefined],
    ['accepted as a new opposite deal (nothing netted)', 'CO4', accepted({ status: 'OPEN', affectedDeals: [{ dealId: 'NEW', status: 'OPENED' }] })],
  ])('%s: unknown, and retrying the close never sends a second counter-order', async (_name, dealId, confirmation) => {
    refusedDelete(dealId);
    if (confirmation) confirms[`o_${dealId}`] = confirmation;

    const first = await finish(store().flattenPosition(dealId));
    const second = await finish(store().flattenPosition(dealId));

    expect(first.error.status).toBe('UNKNOWN');
    expect(second.error.message).toMatch(/counter-order/);
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(positionIds()).toEqual([dealId]);
  });
});

describe('retrying a close the broker may still be working on never arms the counter-order', () => {
  /** The retry's DELETE is definitely refused while the deal is still listed. */
  function refuseFromNowOn() {
    http.delete.mockResolvedValue(res(400, { errorCode: 'error.invalid.request' }));
    http.post.mockResolvedValue(res(200, { dealReference: 'o_retry' }));
  }

  it('after a received but unconfirmed DELETE', async () => {
    hold(pos('RT1'));
    const first = await finish(store().flattenPosition('RT1'));
    expect(first.error.status).toBe('UNKNOWN');

    refuseFromNowOn();
    const second = await finish(store().flattenPosition('RT1'));

    expect(http.delete).toHaveBeenCalledTimes(2); // the DELETE itself may be retried
    expect(http.post).not.toHaveBeenCalled();
    expect(second.error.message).toMatch(/counter-order/);
    expect(positionIds()).toEqual(['RT1']);
  });

  it('after the session was reset while its confirmation was awaited', async () => {
    hold(pos('RT2'));
    const first = watch(store().flattenPosition('RT2'));
    await tick(100);
    store().resetTradeState();
    await first.done;

    hold(pos('RT2')); // switched back: the deal is listed again
    refuseFromNowOn();
    await finish(store().flattenPosition('RT2'));

    expect(http.post).not.toHaveBeenCalled();
  });

  it('after a DELETE whose outcome is unknown', async () => {
    hold(pos('RT3'));
    http.delete.mockResolvedValue(res(502, {}));
    const first = await finish(store().flattenPosition('RT3'));
    expect(first.error.status).toBe('UNKNOWN');

    refuseFromNowOn();
    await finish(store().flattenPosition('RT3'));

    expect(http.post).not.toHaveBeenCalled();
  });

  it('a close the broker REJECTED is settled: the fallback stays available', async () => {
    hold(pos('RT4'));
    confirms.p_RT4 = rejected();
    await finish(store().flattenPosition('RT4'));

    refuseFromNowOn();
    confirms.o_retry = accepted();
    await finish(store().flattenPosition('RT4'));

    expect(http.post).toHaveBeenCalledTimes(1);
  });
});

describe('batches', () => {
  it('send every close without waiting for earlier confirmations, then report each verdict', async () => {
    hold(pos('B1'), pos('B2', { size: 2 }));
    const run = watch(store().flattenAll());
    await tick(500);

    expect(http.delete).toHaveBeenCalledTimes(2);
    expect(run.settled).toBe(false);

    confirms.p_B1 = accepted();
    confirms.p_B2 = rejected('MARKET_CLOSED');
    await tick(5000);
    await run.done;

    expect(run.error).toMatchObject({ status: 'PARTIAL', message: expect.stringMatching(/Still open: AAPL BUY 2 \(.*MARKET_CLOSED/) });
    expect(positionIds()).toEqual(['B2']);
  });

  it('flattenHalfSymbol sends the trim only once the leg close is confirmed', async () => {
    hold(pos('H1', { entryPrice: 110 }), pos('H2', { size: 3 }));
    const run = watch(store().flattenHalfSymbol('AAPL'));
    await tick(600);
    expect(http.post).not.toHaveBeenCalled();

    confirms.p_H1 = accepted();
    confirms.o_new = accepted();
    http.get.mockImplementation(async (path: string) => {
      if (path.startsWith('order/v1/confirms/')) return (confirms[idOf(path)] ?? notYet)();
      if (path.startsWith('order/v1/positions')) return res(200, { positions: [rawPos('H2', { size: 3 })] });
      return res(200, { workingOrders: [], activities: [] });
    });
    await tick(10_000);
    await run.done;

    expect(http.post).toHaveBeenCalledTimes(1);
    expect(http.post.mock.calls[0][1].json).toMatchObject({ direction: 'SELL', size: 1 });
  });

  it('flattenHalfSymbol sends no trim when the leg close is rejected', async () => {
    hold(pos('H3', { entryPrice: 110 }), pos('H4', { size: 3 }));
    confirms.p_H3 = rejected('MARKET_CLOSED');

    await finish(store().flattenHalfSymbol('AAPL'));

    expect(http.post).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/MARKET_CLOSED.*No trim order was sent/));
  });
});

describe('cancel', () => {
  it('ACCEPTED: removed', async () => {
    rest('W1');
    confirms.p_W1 = accepted({ status: 'DELETED' });

    const run = await finish(store().cancelWorkingOrder('W1'));

    expect(run.value).toMatchObject({ status: 'DONE', message: 'Order cancelled' });
    expect(orderIds()).toEqual([]);
    expect(isRecentlyClosed('W1')).toBe(true);
  });

  it('REJECTED: the order stays and the reason is toasted', async () => {
    rest('W1');
    confirms.p_W1 = rejected('MARKET_CLOSED');

    const run = await finish(store().cancelWorkingOrder('W1'));

    expect(run.error).toMatchObject({ status: 'REJECTED', message: expect.stringContaining('MARKET_CLOSED') });
    expect(orderIds()).toEqual(['W1']);
    expect(isRecentlyClosed('W1')).toBe(false);
  });

  it.each([
    ['no confirmation', () => undefined],
    ['the DELETE itself got no clear answer', () => { http.delete.mockResolvedValue(res(502, {})); }],
  ])('%s, still listed: unknown, kept', async (_name, arrange) => {
    rest('W1');
    arrange();

    const run = await finish(store().cancelWorkingOrder('W1'));

    expect(run.error.status).toBe('UNKNOWN');
    expect(orderIds()).toEqual(['W1']);
    expect(http.delete).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no confirmation', () => res(200, { dealReference: 'p_W1' })],
    ['the DELETE itself got no clear answer', () => res(502, {})],
  ])('%s, no longer listed: removed, saying it may have filled, and the account is re-read', async (_name, answer) => {
    rest('W1');
    http.delete.mockImplementation(async () => { broker.workingOrders = []; return answer(); });

    const run = await finish(store().cancelWorkingOrder('W1'));

    expect(run.value).toMatchObject({ status: 'DONE', message: expect.stringMatching(/may have filled/) });
    expect(orderIds()).toEqual([]);
    expect(gets('order/v1/positions')).toBeGreaterThan(0);
  });

  it('cancel all reports a rejected cancel as still working', async () => {
    rest('W1', 'W2');
    confirms.p_W1 = accepted();
    confirms.p_W2 = rejected();

    const run = await finish(store().cancelAllWorkingOrders());

    expect(run.error.message).toMatch(/Cancelled 1 of 2.*Still working: .*MARKET_CLOSED/);
    expect(orderIds()).toEqual(['W2']);
  });
});

describe('amend', () => {
  const level = () => store().positions[0]?.stopLevel;

  it('changes the local level only once ACCEPTED', async () => {
    hold(pos('A1', { stopLevel: 80 }));
    const run = watch(store().updatePositionStopLoss('A1', 90));
    await tick(100);
    expect(level()).toBe(80);
    expect(toast.success).not.toHaveBeenCalled();

    confirms.p_A1 = accepted();
    await tick(5000);
    await run.done;

    expect(run.value).toMatchObject({ status: 'DONE', message: 'Stop Loss updated' });
    expect(level()).toBe(90);
  });

  it('REJECTED: keeps the old level and toasts the reason', async () => {
    hold(pos('A1', { stopLevel: 80 }));
    confirms.p_A1 = rejected('MARKET_CLOSED');

    const run = await finish(store().updatePositionStopLoss('A1', 90));

    expect(run.error).toMatchObject({ status: 'REJECTED', message: expect.stringMatching(/^Failed: .*MARKET_CLOSED/) });
    expect(toast.error).toHaveBeenCalledWith(run.error.message);
    expect(toast.success).not.toHaveBeenCalled();
    expect(level()).toBe(80);
    expect(http.put).toHaveBeenCalledTimes(1);
  });

  const unknowns: [string, () => unknown][] = [
    ['no confirmation', () => res(200, { dealReference: 'p_A1' })],
    ['a 200 without a dealReference', () => res(200, {})],
    ['a 500', () => res(500, {})],
  ];

  it.each(unknowns)('%s and the broker shows the new level: applied', async (_name, answer) => {
    hold(pos('A1', { stopLevel: 80 }));
    http.put.mockImplementation(async () => { broker.positions = [rawPos('A1', { stopLevel: 90 })]; return answer(); });

    const run = await finish(store().updatePositionStopLoss('A1', 90));

    expect(run.value).toMatchObject({ status: 'DONE' });
    expect(level()).toBe(90);
  });

  it.each(unknowns)('%s and the broker still shows the old level: unknown', async (_name, answer) => {
    hold(pos('A1', { stopLevel: 80 }));
    http.put.mockImplementation(async () => answer());

    const run = await finish(store().updatePositionStopLoss('A1', 90));

    expect(run.error).toMatchObject({ status: 'UNKNOWN', message: expect.stringMatching(/status unknown.*80/i) });
    expect(level()).toBe(80);
    expect(http.put).toHaveBeenCalledTimes(1);
  });

  it('sends SL and TP changes of one position one after the other, so neither undoes the other', async () => {
    hold(pos('A1', { stopLevel: 80, profitLevel: 120 }));

    const sl = watch(store().updatePositionStopLoss('A1', 90));
    const tp = watch(store().updatePositionTakeProfit('A1', 130));
    await tick(100);
    expect(http.put).toHaveBeenCalledTimes(1);

    confirms.p_A1 = accepted();
    await tick(10_000);
    await Promise.all([sl.done, tp.done]);

    expect(http.put.mock.calls[1][1].json).toEqual({ profitLevel: 130, stopLevel: 90 });
    expect(store().positions[0]).toMatchObject({ stopLevel: 90, profitLevel: 130 });
  });

  it('does not send a queued change on top of an unconfirmed one', async () => {
    hold(pos('A1', { stopLevel: 80, profitLevel: 120 }));
    broker.positions = null;

    const sl = watch(store().updatePositionStopLoss('A1', 90));
    const tp = watch(store().updatePositionTakeProfit('A1', 130));
    await tick(20_000);
    await Promise.all([sl.done, tp.done]);

    expect(sl.error.status).toBe('UNKNOWN');
    expect(tp.error).toMatchObject({ status: 'FAILED', message: expect.stringMatching(/not sent.*unconfirmed/) });
    expect(http.put).toHaveBeenCalledTimes(1);

    // A fresh request afterwards is the user's decision again.
    confirms.p_A1 = accepted();
    await finish(store().updatePositionTakeProfit('A1', 130));
    expect(http.put).toHaveBeenCalledTimes(2);
  });

  it('does not send a queued change after the session changed', async () => {
    hold(pos('A1', { stopLevel: 80 }));
    const sl = watch(store().updatePositionStopLoss('A1', 90));
    const tp = watch(store().updatePositionTakeProfit('A1', 130));
    await tick(100);

    store().resetTradeState();
    await tick(20_000);
    await Promise.all([sl.done, tp.done]);

    expect(sl.error.status).toBe('UNKNOWN');
    expect(tp.error.message).toMatch(/not sent/);
    expect(http.put).toHaveBeenCalledTimes(1);
  });
});
