import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useTradeStore, workingOrderMoveParams, MOVE_ORDER_CHECK_DELAYS } from './useTradeStore';
import { api } from '../services/client';

/**
 * Moving a limit / stop order by dragging its line: the store sends one PUT with the new
 * price and the order's own stop and target, and only reports success once the broker's
 * working orders list shows the new price.
 */

vi.mock('../services/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('./usePriceStore', () => ({
  usePriceStore: { getState: () => ({ prices: { AAPL: { bid: 100, ask: 101 } } }) },
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), promise: vi.fn() }),
}));

const mockApi = api as unknown as Record<'get' | 'post' | 'put' | 'delete', ReturnType<typeof vi.fn>>;

function httpResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)) };
}

/** The broker's working orders list, as GET order/v1/workingorders returns it. */
let brokerOrders: any[] = [];

function mockBroker({ applyPut = true, confirm = { dealStatus: 'ACCEPTED' } as any } = {}) {
  mockApi.get.mockImplementation((path: string) => {
    if (path.startsWith('order/v1/workingorders')) {
      return Promise.resolve(httpResponse(200, { workingOrders: brokerOrders.map(d => ({ workingOrderData: d, marketData: { epic: d.epic } })) }));
    }
    if (path.startsWith('order/v1/positions')) return Promise.resolve(httpResponse(200, { positions: [] }));
    if (path.startsWith('order/v1/confirms/')) return Promise.resolve(httpResponse(200, confirm));
    if (path.startsWith('order/v1/history')) return Promise.resolve(httpResponse(200, { activities: [] }));
    return Promise.resolve(httpResponse(200, {}));
  });
  mockApi.put.mockImplementation((path: string, opts: any) => {
    const id = String(path).split('/').pop();
    if (applyPut) brokerOrders = brokerOrders.map(d => (d.dealId === id ? { ...d, orderLevel: opts.json.level } : d));
    return Promise.resolve(httpResponse(200, { dealReference: 'o_REF1' }));
  });
}

const puts = () => mockApi.put.mock.calls.map(([path, opts]) => ({ path: String(path), body: opts.json }));

function seedOrder(overrides: Record<string, unknown> = {}) {
  const broker = { dealId: 'WO-1', epic: 'AAPL', direction: 'BUY', orderType: 'LIMIT', orderSize: 1, orderLevel: 95, stopDistance: 2, profitDistance: 4, ...overrides };
  brokerOrders = [broker];
  useTradeStore.setState({
    pendingOrders: {
      'o_ORD1': {
        dealReference: 'o_ORD1', dealId: 'WO-1', workingOrderId: 'WO-1', epic: 'AAPL', size: 1,
        level: 95, type: 'LIMIT', direction: 'BUY', status: 'PENDING', timestamp: Date.now(),
      },
    },
  });
}

describe('workingOrderMoveParams', () => {
  it('keeps stop and target distances, so they move with the order', () => {
    expect(workingOrderMoveParams({ orderLevel: 95, stopDistance: 2, profitDistance: 4 }, 97))
      .toEqual({ level: 97, stopDistance: 2, profitDistance: 4 });
  });

  it('shifts a stop or target held as a price by the same amount', () => {
    expect(workingOrderMoveParams({ orderLevel: 95, stopLevel: 93, profitLevel: 99 }, 96.5))
      .toEqual({ level: 96.5, stopLevel: 94.5, profitLevel: 100.5 });
  });

  it('sends just the price when the order has no stop or target', () => {
    expect(workingOrderMoveParams({ orderLevel: 95 }, 96)).toEqual({ level: 96 });
  });

  it('keeps a guaranteed or trailing stop, and never sends guaranteedStop false', () => {
    expect(workingOrderMoveParams({ orderLevel: 95, stopDistance: 2, guaranteedStop: true, trailingStop: true }, 96))
      .toEqual({ level: 96, stopDistance: 2, guaranteedStop: true, trailingStop: true });
    expect(workingOrderMoveParams({ orderLevel: 95, stopDistance: 2, guaranteedStop: false }, 96)).not.toHaveProperty('guaranteedStop');
  });
});

describe('moveWorkingOrder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    MOVE_ORDER_CHECK_DELAYS.splice(0, MOVE_ORDER_CHECK_DELAYS.length, 0, 0, 0);
    useTradeStore.setState({ positions: [], pendingOrders: {}, executingOperations: new Set(), closingDealIds: new Set(), executions: [] });
  });

  it('PUTs the new price with the order\'s stop and target, and updates the line once the broker shows it', async () => {
    seedOrder();
    mockBroker();
    const report = await useTradeStore.getState().moveWorkingOrder('WO-1', 97, { notify: false });
    expect(report.status).toBe('DONE');
    expect(puts()).toEqual([{ path: 'order/v1/workingorders/WO-1', body: { level: 97, stopDistance: 2, profitDistance: 4 } }]);
    expect(useTradeStore.getState().pendingOrders['o_ORD1'].level).toBe(97);
  });

  it('refuses a move that would make the order invalid, without sending anything', async () => {
    seedOrder();
    mockBroker();
    // A BUY LIMIT above the ask (101) would fill at once.
    await expect(useTradeStore.getState().moveWorkingOrder('WO-1', 103, { notify: false })).rejects.toThrow(/BUY LIMIT/);
    expect(mockApi.put).not.toHaveBeenCalled();
    expect(useTradeStore.getState().pendingOrders['o_ORD1'].level).toBe(95);
  });

  it('does not claim success when the broker still shows the old price', async () => {
    seedOrder();
    mockBroker({ applyPut: false });
    await expect(useTradeStore.getState().moveWorkingOrder('WO-1', 97, { notify: false })).rejects.toThrow(/unknown.*95/);
    expect(useTradeStore.getState().pendingOrders['o_ORD1'].level).toBe(95);
  });

  it('reports a rejection by the broker', async () => {
    seedOrder();
    mockBroker({ applyPut: false, confirm: { dealStatus: 'REJECTED', reason: 'MARKET_CLOSED' } });
    await expect(useTradeStore.getState().moveWorkingOrder('WO-1', 97, { notify: false })).rejects.toThrow(/rejected/);
  });

  it('sends nothing when the broker no longer lists the order', async () => {
    seedOrder();
    brokerOrders = [];
    mockBroker();
    const report = await useTradeStore.getState().moveWorkingOrder('WO-1', 97, { notify: false });
    expect(report.status).toBe('NOTHING');
    expect(mockApi.put).not.toHaveBeenCalled();
  });

  it('does nothing for an order the broker has not accepted yet', async () => {
    useTradeStore.setState({
      pendingOrders: { 'o_NEW': { dealReference: 'o_NEW', epic: 'AAPL', size: 1, level: 95, type: 'LIMIT', direction: 'BUY', status: 'PENDING', timestamp: Date.now() } },
    });
    mockBroker();
    const report = await useTradeStore.getState().moveWorkingOrder('o_NEW', 97, { notify: false });
    expect(report.status).toBe('NOTHING');
    expect(mockApi.put).not.toHaveBeenCalled();
  });
});
