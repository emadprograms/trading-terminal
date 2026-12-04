/**
 * Debug session order-failure-reporting #4: an order POST answered with 500/503, or with a 200
 * that carries no dealReference, may well have gone through. Reporting it as a plain failure
 * invites the user to send it again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useTradeStore, OrderOutcomeUnknownError } from './useTradeStore';
import { usePriceStore } from './usePriceStore';
import { api, isOutcomeUnknownError } from '../services/client';
import { tradeApi, TradeApiError } from '../services/trade';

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
  text: () => Promise.resolve(body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
});

const store = () => useTradeStore.getState();
const market = () => store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', bid: 100, ofr: 101 });
const limit = () => store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', type: 'LIMIT', level: 95, bid: 100, ofr: 101 });

const unreadable200 = () => ({ ok: true, status: 200, text: () => Promise.reject(new TypeError('terminated')) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  http.get.mockImplementation(async (path: string) => {
    if (path.startsWith('order/v1/positions')) return res(200, { positions: [] });
    if (path.startsWith('order/v1/workingorders')) return res(200, { workingOrders: [] });
    if (path.startsWith('order/v1/history')) return res(200, { activities: [] });
    return res(404, { errorCode: 'error.not-found.dealReference' });
  });
  store().resetTradeState();
  usePriceStore.setState({ prices: { AAPL: { bid: 100, ask: 101, timestamp: Date.now() } } });
});

afterEach(() => {
  store().resetTradeState();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe.each([
  ['market', market],
  ['limit', limit],
])('%s order POST with an unknown outcome', (_name, place) => {
  it.each([
    ['500', () => res(500, { error: 'Internal Server Error', message: 'boom' })],
    ['503', () => res(503, { errorCode: 'error.service.unavailable' })],
    ['500 with an empty body', () => res(500)],
    ['200 without a dealReference', () => res(200, {})],
    ['200 with an empty body', () => res(200)],
    ['200 with a non-JSON body', () => res(200, '<html>proxy</html>')],
    ['200 whose body cannot be read', unreadable200],
  ])('%s: reports "status unknown" and reconciles, never "failed"', async (_case, answer) => {
    http.post.mockImplementation(async () => answer());

    const error = await place().then(() => null, e => e);

    expect(error).toBeInstanceOf(OrderOutcomeUnknownError);
    expect(error.message).toMatch(/status unknown/i);
    expect(http.get).toHaveBeenCalledWith(expect.stringMatching(/^order\/v1\/positions/), expect.anything());
    expect(http.post).toHaveBeenCalledTimes(1); // never re-sent
  });

  it.each([400, 401, 403, 404, 429])('%s stays a definite failure', async (status) => {
    http.post.mockResolvedValue(res(status, { errorCode: 'error.invalid.size.minvalue' }));

    const error = await place().then(() => null, e => e);

    expect(error).not.toBeInstanceOf(OrderOutcomeUnknownError);
    expect(error.message).toContain('Capital.com Rejection');
    expect(http.get).not.toHaveBeenCalled();
  });
});

describe('isOutcomeUnknownError', () => {
  it.each([undefined, 408, 500, 501, 502, 503, 504])('status %s is unknown', status => {
    expect(isOutcomeUnknownError(new TradeApiError('x', status))).toBe(true);
  });

  it.each([200, 400, 401, 403, 404, 409, 429])('status %s is definite', status => {
    expect(isOutcomeUnknownError(new TradeApiError('network error', status))).toBe(false);
  });
});

describe('close counter-order with an unknown outcome', () => {
  /** DELETE definitively rejected, deal confirmed open: the one case that sends a counter-order. */
  const rejectedButOpen = () => {
    http.delete.mockResolvedValue(res(400, { errorCode: 'error.invalid.request' }));
    http.get.mockImplementation(async (path: string) =>
      path.startsWith('order/v1/positions')
        ? res(200, { positions: [{ position: { dealId: path.length ? currentDeal : '', size: 2, direction: 'BUY' }, market: { epic: 'AAPL' } }] })
        : res(200, { workingOrders: [] }));
  };
  let currentDeal = '';

  it.each([
    ['500', 'CO-500', () => res(500, { error: 'upstream' })],
    ['503', 'CO-503', () => res(503, {})],
    ['200 without a dealReference', 'CO-NOREF', () => res(200, {})],
  ])('%s: reported as unknown, and no second counter-order is ever sent for that deal', async (_case, dealId, answer) => {
    currentDeal = dealId;
    rejectedButOpen();
    http.post.mockImplementation(async () => answer());

    const first: any = await tradeApi.closePosition(dealId).then(() => null, e => e);

    expect(first?.message).toMatch(/unknown/i);
    expect(isOutcomeUnknownError(first)).toBe(true);
    expect(http.post).toHaveBeenCalledTimes(1);

    const second: any = await tradeApi.closePosition(dealId).then(() => null, e => e);

    expect(second?.message).toMatch(/counter-order/i);
    expect(http.post).toHaveBeenCalledTimes(1);
  });

  it('a definitely rejected counter-order is a failure and may be retried by the user', async () => {
    currentDeal = 'CO-400';
    rejectedButOpen();
    http.post.mockResolvedValue(res(400, { errorCode: 'error.invalid.size.minvalue' }));

    const first: any = await tradeApi.closePosition('CO-400').then(() => null, e => e);
    await tradeApi.closePosition('CO-400').catch(() => undefined);

    expect(isOutcomeUnknownError(first)).toBe(false);
    expect(first.message).toContain('error.invalid.size.minvalue');
    expect(http.post).toHaveBeenCalledTimes(2);
  });
});
