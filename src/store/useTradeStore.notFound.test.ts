/**
 * Debug session order-failure-reporting #5: Capital.com says `error.not-found.dealId` (hyphen),
 * which the store's ghost check did not recognise - while it would treat any text containing
 * "not found" or "404" as proof that a deal is gone, even when that error was about something else.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toast } from 'sonner';
import { useTradeStore } from './useTradeStore';
import { usePriceStore } from './usePriceStore';
import { api } from '../services/client';
import { tradeApi } from '../services/trade';
import { CounterOrderError, TradeApiError } from '../services/tradeError';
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

const NOT_FOUND = 'error.not-found.dealId';

let broker: { positions: any[]; workingOrders: any[] };

const rawPos = (dealId: string) => ({
  position: { dealId, size: 1, direction: 'BUY', level: 100, createdDateUTC: '2026-01-01T00:00:00' },
  market: { epic: 'AAPL' },
});
const rawOrder = (dealId: string) => ({
  workingOrderData: { dealId, epic: 'AAPL', direction: 'BUY', orderSize: 1, orderLevel: 95, orderType: 'LIMIT', createdDateUTC: '2026-01-01T00:00:00' },
  marketData: { epic: 'AAPL' },
});
const pos = (dealId: string): Position => ({ dealId, epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 100, timestamp: 1 });
const working = (dealReference: string, dealId: string): Order => ({
  dealReference, epic: 'AAPL', size: 1, type: 'LIMIT', level: 95, direction: 'BUY', status: 'WORKING',
  dealId, workingOrderId: dealId, timestamp: Date.now() - 60_000,
});

const store = () => useTradeStore.getState();
const positionIds = () => store().positions.map(p => p.dealId);
const orderKeys = () => Object.keys(store().pendingOrders);
const settle = (run: () => Promise<unknown>) => run().catch(() => undefined);

beforeEach(() => {
  vi.clearAllMocks();
  broker = { positions: [], workingOrders: [] };
  http.get.mockImplementation(async (path: string) => {
    if (path.startsWith('order/v1/positions')) return res(200, { positions: broker.positions });
    if (path.startsWith('order/v1/workingorders')) return res(200, { workingOrders: broker.workingOrders });
    if (path.startsWith('order/v1/history')) return res(200, { activities: [] });
    return res(404, { errorCode: 'error.not-found.dealReference' });
  });
  store().resetTradeState();
  usePriceStore.setState({ prices: { AAPL: { bid: 100, ask: 101, timestamp: Date.now() } } });
});

afterEach(() => {
  vi.restoreAllMocks();
  store().resetTradeState();
});

describe('ghost close errors', () => {
  it.each([
    ['a plain error carrying the broker code', new Error(`Capital.com Rejection: ${NOT_FOUND}`)],
    ['a 400 carrying the broker code', new TradeApiError(`Capital.com Rejection: ${NOT_FOUND}`, 400)],
    ['an HTTP 404', new TradeApiError('Capital.com Rejection: error.invalid', 404)],
  ])('clears the ghost for %s', async (_name, error) => {
    useTradeStore.setState({ positions: [pos('P1')] });
    vi.spyOn(tradeApi, 'flattenPosition').mockRejectedValue(error);

    await settle(() => store().flattenPosition('P1'));

    expect(positionIds()).toEqual([]);
    expect(toast.success).toHaveBeenCalledWith('Ghost position cleared');
  });

  it.each([
    ['a failed counter-order mentioning "not found"', 'error', 'Failed to close', new CounterOrderError('Close failed and the counter-order was rejected: market not found', 400)],
    ['a failed counter-order with a 404', 'error', 'Failed to close', new CounterOrderError('Close failed and the counter-order was rejected: error.not-found.epic', 404)],
    ['a 500 whose text mentions the code', 'warning', 'status unknown', new TradeApiError(`Close was not confirmed (${NOT_FOUND}) and the position is still listed`, 500)],
    ['a 400 about something else that was not found', 'error', 'Failed to close', new TradeApiError('Close failed (market not found) and the position could not be re-verified', 400)],
    ['a network error whose text mentions 404', 'warning', 'status unknown', new TradeApiError('Request failed due to a network error: host 404')],
  ] as const)('keeps the position for %s', async (_name, kind, text, error) => {
    useTradeStore.setState({ positions: [pos('P1')] });
    broker.positions = [rawPos('P1')];
    vi.spyOn(tradeApi, 'flattenPosition').mockRejectedValue(error);

    await settle(() => store().flattenPosition('P1'));

    expect(positionIds()).toEqual(['P1']);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast[kind]).toHaveBeenCalledWith(expect.stringContaining(text));
  });

  it('a close whose counter-order is rejected with "not found" keeps the confirmed-open position (end to end)', async () => {
    useTradeStore.setState({ positions: [pos('E2E-1')] });
    broker.positions = [rawPos('E2E-1')];
    http.delete.mockResolvedValue(res(400, { errorCode: 'error.invalid.request' }));
    http.post.mockResolvedValue(res(400, { errorCode: 'error.invalid.market', developerMessage: 'market not found' }));

    await settle(() => store().flattenPosition('E2E-1'));

    expect(positionIds()).toEqual(['E2E-1']);
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('cancel answered with error.not-found.dealId', () => {
  const cancels: [string, () => Promise<unknown>][] = [
    ['cancelWorkingOrder', () => store().cancelWorkingOrder('wo-1')],
    ['cancelAllWorkingOrders', () => store().cancelAllWorkingOrders()],
  ];

  beforeEach(() => {
    useTradeStore.setState({ pendingOrders: { REF: working('REF', 'wo-1') } });
    http.delete.mockResolvedValue(res(404, { errorCode: NOT_FOUND }));
  });

  it.each(cancels)('%s drops the order once the broker confirms it is not listed', async (_name, run) => {
    await settle(run);

    expect(orderKeys()).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    // It may have filled rather than vanished: the account is re-read.
    expect(http.get).toHaveBeenCalledWith(expect.stringMatching(/^order\/v1\/positions/), expect.anything());
  });

  it.each(cancels)('%s keeps the order (and reports failure) while the broker still lists it', async (_name, run) => {
    broker.workingOrders = [rawOrder('wo-1')];

    await settle(run);

    expect(orderKeys()).toEqual(['REF']);
    expect(toast.error).toHaveBeenCalled();
  });

  it.each(cancels)('%s keeps the order when the list cannot be read', async (_name, run) => {
    http.get.mockResolvedValue(res(500, {}));

    await settle(run);

    expect(orderKeys()).toEqual(['REF']);
    expect(toast.error).toHaveBeenCalled();
  });
});

describe('amendment answered with error.not-found.dealId', () => {
  it.each([
    ['updatePositionStopLoss', () => store().updatePositionStopLoss('P1', 90)],
    ['updatePositionTakeProfit', () => store().updatePositionTakeProfit('P1', 120)],
  ])('%s reports the failure and re-reads the positions', async (_name, run) => {
    useTradeStore.setState({ positions: [pos('P1')] });
    http.put.mockResolvedValue(res(404, { errorCode: NOT_FOUND }));

    await settle(run);

    await vi.waitFor(() => expect(positionIds()).toEqual([]));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining(NOT_FOUND));
  });
});
