import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useTradeStore } from './useTradeStore';
import { api } from '../services/client';
import { tradeApi } from '../services/trade';

/**
 * Store-level regression tests for "closing a position sometimes opens a reverse position".
 * These run the REAL tradeApi against a mocked HTTP client so the whole close path
 * (store action -> tradeApi -> HTTP) is exercised.
 */

vi.mock('../services/client', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('./usePriceStore', () => ({
  usePriceStore: {
    getState: () => ({ prices: { AAPL: { bid: 100, ask: 101 } } }),
  },
}));

const mockApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
};

function httpResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
  };
}

type Live = { dealId: string; epic: string; size: number; direction: 'BUY' | 'SELL' };

function mockLivePositions(list: Live[]) {
  mockApi.get.mockImplementation((path: string) => {
    if (path.startsWith('order/v1/positions')) {
      return Promise.resolve(httpResponse(200, {
        positions: list.map((p) => ({
          position: { dealId: p.dealId, size: p.size, direction: p.direction, level: 100 },
          market: { epic: p.epic },
        })),
      }));
    }
    if (path.startsWith('order/v1/workingorders')) {
      return Promise.resolve(httpResponse(200, { workingOrders: [] }));
    }
    if (path.startsWith('order/v1/confirms/') && !path.includes('OPEN-REF')) {
      return Promise.resolve(httpResponse(200, { dealStatus: 'ACCEPTED' })); // closes are accepted
    }
    return Promise.resolve(httpResponse(200, {}));
  });
}

/** Every POST to order/v1/positions opens a NEW market order. */
function marketOrders() {
  return mockApi.post.mock.calls
    .filter(([path]) => String(path).startsWith('order/v1/positions'))
    .map(([, opts]) => opts.json);
}

describe('useTradeStore close actions - never open a reverse position', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTradeStore.setState({
      positions: [],
      pendingOrders: {},
      executingOperations: new Set(),
      closingDealIds: new Set(),
      executions: [],
    });
    mockApi.post.mockResolvedValue(httpResponse(200, { dealReference: 'NEW-REF' }));
  });

  afterEach(() => {
    // Clear watchdog / sync timers created by placeOrder so they do not leak between tests.
    const timers = useTradeStore.getState().watchdogTimers;
    Object.values(timers).forEach((t) => clearTimeout(t));
    useTradeStore.setState({ watchdogTimers: {} });
  });

  it('flattenPosition on a ghost long (closed server-side, still in local state) does NOT sell short', async () => {
    useTradeStore.setState({
      positions: [{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 100, timestamp: 0 }],
    });
    mockApi.delete.mockResolvedValue(httpResponse(404, { errorCode: 'error.not-found.dealId' }));
    mockLivePositions([]);

    await useTradeStore.getState().flattenPosition('DEAL-1');

    expect(marketOrders()).toEqual([]);
    expect(useTradeStore.getState().positions.find((p) => p.dealId === 'DEAL-1')).toBeUndefined();
  });

  it('flattenPosition whose DELETE times out after the broker already closed it does NOT sell short', async () => {
    useTradeStore.setState({
      positions: [{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 100, timestamp: 0 }],
    });
    mockApi.delete.mockRejectedValue(new Error('Request timed out'));
    mockLivePositions([]);

    await useTradeStore.getState().flattenPosition('DEAL-1');

    expect(marketOrders()).toEqual([]);
    expect(useTradeStore.getState().positions.find((p) => p.dealId === 'DEAL-1')).toBeUndefined();
  });

  it('flattenSymbol racing flattenPosition on the same dealId does NOT sell short', async () => {
    useTradeStore.setState({
      positions: [{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 100, timestamp: 0 }],
    });
    let resolveFirstDelete: (v: unknown) => void = () => {};
    mockApi.delete.mockImplementationOnce(() => new Promise((r) => { resolveFirstDelete = r; }));
    mockApi.delete.mockResolvedValue(httpResponse(404, { errorCode: 'error.not-found.dealId' }));
    mockLivePositions([]);

    const click = useTradeStore.getState().flattenPosition('DEAL-1');
    const shortcut = useTradeStore.getState().flattenSymbol('AAPL');
    resolveFirstDelete(httpResponse(200, { dealReference: 'CLOSE-REF' }));
    await Promise.all([click, shortcut]);

    expect(marketOrders()).toEqual([]);
  });

  it('flattenHalfSymbol on a stale long the broker no longer holds does NOT open a short trim order', async () => {
    // Local state still shows long 10 (closed by SL moments ago); broker is flat.
    useTradeStore.setState({
      positions: [{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 100, timestamp: 0 }],
    });
    mockApi.delete.mockResolvedValue(httpResponse(404, { errorCode: 'error.not-found.dealId' }));
    mockLivePositions([]);

    await useTradeStore.getState().flattenHalfSymbol('AAPL');

    expect(marketOrders()).toEqual([]);
  });

  it('flattenHalfSymbol trims at most the CONFIRMED live net size (never flips the position)', async () => {
    // Local snapshot: long 10. Broker: only long 4 remains (partially closed elsewhere).
    useTradeStore.setState({
      positions: [{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 100, timestamp: 0 }],
    });
    mockLivePositions([{ dealId: 'DEAL-1', epic: 'AAPL', size: 4, direction: 'BUY' }]);

    await useTradeStore.getState().flattenHalfSymbol('AAPL');

    const orders = marketOrders();
    // Every trim must be a SELL no larger than the live long 4.
    const totalSold = orders.filter((o) => o.direction === 'SELL').reduce((s, o) => s + o.size, 0);
    expect(orders.some((o) => o.direction === 'BUY')).toBe(false);
    expect(totalSold).toBeLessThanOrEqual(4);
  });

  it('flattenHalfSymbol still halves a healthy position (live state matches local)', async () => {
    useTradeStore.setState({
      positions: [{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 100, timestamp: 0 }],
    });
    mockLivePositions([{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY' }]);

    await useTradeStore.getState().flattenHalfSymbol('AAPL');

    expect(marketOrders()).toEqual([{ epic: 'AAPL', size: 5, direction: 'SELL' }]);
  });
});

/** dealIds passed to DELETE order/v1/positions/{dealId}. */
function deletedDealIds() {
  return mockApi.delete.mock.calls.map(([path]) => String(path).replace('order/v1/positions/', ''));
}

describe('useTradeStore close actions - per-deal claims (R12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTradeStore.setState({
      positions: [{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 100, timestamp: 0 }],
      pendingOrders: {},
      executingOperations: new Set(),
      closingDealIds: new Set(),
      executions: [],
    });
    mockApi.post.mockResolvedValue(httpResponse(200, { dealReference: 'NEW-REF' }));
    mockLivePositions([]);
  });

  it('FLATTEN ALL + double-Ctrl flattenSymbol + click close on the same deal issue ONE close request', async () => {
    const closeSpy = vi.spyOn(tradeApi, 'flattenPosition');
    let resolveDelete: (v: unknown) => void = () => {};
    mockApi.delete.mockImplementationOnce(() => new Promise((r) => { resolveDelete = r; }));
    mockApi.delete.mockResolvedValue(httpResponse(404, { errorCode: 'error.not-found.dealId' }));

    const all = useTradeStore.getState().flattenAll();
    const symbol = useTradeStore.getState().flattenSymbol('AAPL');
    const click = useTradeStore.getState().flattenPosition('DEAL-1');
    expect(useTradeStore.getState().closingDealIds.has('DEAL-1')).toBe(true);

    resolveDelete(httpResponse(200, { dealReference: 'CLOSE-REF' }));
    await Promise.all([all, symbol, click]);

    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(mockApi.delete).toHaveBeenCalledTimes(1);
    expect(marketOrders()).toEqual([]);
    expect(useTradeStore.getState().closingDealIds.size).toBe(0);
    expect(useTradeStore.getState().positions).toEqual([]);
    closeSpy.mockRestore();
  });
});

describe('useTradeStore.flattenHalfSymbol / closeClosestPosition leg selection (R11)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTradeStore.setState({
      positions: [],
      pendingOrders: {},
      executingOperations: new Set(),
      closingDealIds: new Set(),
      executions: [],
    });
    mockApi.post.mockResolvedValue(httpResponse(200, { dealReference: 'NEW-REF' }));
    mockApi.delete.mockResolvedValue(httpResponse(200, { dealReference: 'CLOSE-REF' }));
  });

  afterEach(() => {
    const timers = useTradeStore.getState().watchdogTimers;
    Object.values(timers).forEach((t) => clearTimeout(t));
    useTradeStore.setState({ watchdogTimers: {} });
  });

  it('never fully closes a leg larger than the remaining half (BUY 10@110 + BUY 1@100 -> sell 5.5, keep the 10-lot)', async () => {
    const legs: Live[] = [
      { dealId: 'BIG', epic: 'AAPL', size: 10, direction: 'BUY' },
      { dealId: 'SMALL', epic: 'AAPL', size: 1, direction: 'BUY' },
    ];
    useTradeStore.setState({
      positions: [
        { dealId: 'BIG', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 110, timestamp: 0 },
        { dealId: 'SMALL', epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 100, timestamp: 0 },
      ],
    });
    mockLivePositions(legs);

    await useTradeStore.getState().flattenHalfSymbol('AAPL');

    expect(deletedDealIds()).not.toContain('BIG');
    const sold = marketOrders().filter((o) => o.direction === 'SELL').reduce((s, o) => s + o.size, 0);
    const closedByDelete = deletedDealIds().reduce((s, id) => s + (legs.find((l) => l.dealId === id)?.size ?? 0), 0);
    expect(sold + closedByDelete).toBeCloseTo(5.5, 4);
    expect(marketOrders().some((o) => o.direction === 'BUY')).toBe(false);
  });

  it('never closes an opposite-direction (hedge) leg, which would INCREASE exposure (BUY 3@100 + SELL 1@105)', async () => {
    useTradeStore.setState({
      positions: [
        { dealId: 'LONG', epic: 'AAPL', size: 3, direction: 'BUY', entryPrice: 100, timestamp: 0 },
        { dealId: 'HEDGE', epic: 'AAPL', size: 1, direction: 'SELL', entryPrice: 105, timestamp: 0 },
      ],
    });
    mockLivePositions([
      { dealId: 'LONG', epic: 'AAPL', size: 3, direction: 'BUY' },
      { dealId: 'HEDGE', epic: 'AAPL', size: 1, direction: 'SELL' },
    ]);

    await useTradeStore.getState().flattenHalfSymbol('AAPL');

    expect(deletedDealIds()).not.toContain('HEDGE');
    expect(marketOrders()).toEqual([{ epic: 'AAPL', size: 1, direction: 'SELL' }]);
  });

  it('removes fully-closed legs from local state and releases every claim', async () => {
    useTradeStore.setState({
      positions: [
        { dealId: 'WORST', epic: 'AAPL', size: 2, direction: 'BUY', entryPrice: 110, timestamp: 0 },
        { dealId: 'BEST', epic: 'AAPL', size: 8, direction: 'BUY', entryPrice: 100, timestamp: 0 },
      ],
    });
    mockLivePositions([{ dealId: 'BEST', epic: 'AAPL', size: 8, direction: 'BUY' }]);

    await useTradeStore.getState().flattenHalfSymbol('AAPL');

    expect(deletedDealIds()).toEqual(['WORST']);
    expect(marketOrders()).toEqual([{ epic: 'AAPL', size: 3, direction: 'SELL' }]);
    expect(useTradeStore.getState().positions.map((p) => p.dealId)).toEqual(['BEST']);
    expect(useTradeStore.getState().closingDealIds.size).toBe(0);
  });

  it('net size too small to halve flattens EVERY leg (result is flat, not a leftover hedge)', async () => {
    useTradeStore.setState({
      positions: [
        { dealId: 'TINY-LONG', epic: 'AAPL', size: 0.0015, direction: 'BUY', entryPrice: 100, timestamp: 0 },
        { dealId: 'TINY-SHORT', epic: 'AAPL', size: 0.0001, direction: 'SELL', entryPrice: 100, timestamp: 0 },
      ],
    });
    mockLivePositions([]);

    await useTradeStore.getState().flattenHalfSymbol('AAPL');

    expect(deletedDealIds().sort()).toEqual(['TINY-LONG', 'TINY-SHORT']);
    expect(marketOrders()).toEqual([]);
  });

  it('closeClosestPosition closes the worst leg IN THE NET DIRECTION, never a hedge leg', async () => {
    useTradeStore.setState({
      positions: [
        { dealId: 'LONG-WORST', epic: 'AAPL', size: 2, direction: 'BUY', entryPrice: 110, timestamp: 0 },
        { dealId: 'LONG-BEST', epic: 'AAPL', size: 3, direction: 'BUY', entryPrice: 100, timestamp: 0 },
        { dealId: 'HEDGE', epic: 'AAPL', size: 1, direction: 'SELL', entryPrice: 120, timestamp: 0 },
      ],
    });

    await useTradeStore.getState().closeClosestPosition('AAPL');

    expect(deletedDealIds()).toEqual(['LONG-WORST']);
    expect(marketOrders()).toEqual([]);
  });

  it('closeClosestPosition on a flat (fully hedged) book closes nothing - any single close would open exposure', async () => {
    useTradeStore.setState({
      positions: [
        { dealId: 'LONG', epic: 'AAPL', size: 5, direction: 'BUY', entryPrice: 110, timestamp: 0 },
        { dealId: 'SHORT', epic: 'AAPL', size: 5, direction: 'SELL', entryPrice: 100, timestamp: 0 },
      ],
    });

    await useTradeStore.getState().closeClosestPosition('AAPL');

    expect(deletedDealIds()).toEqual([]);
    expect(marketOrders()).toEqual([]);
  });

  it('closeClosestPosition never closes a leg larger than the net exposure (would flip the position)', async () => {
    useTradeStore.setState({
      positions: [
        { dealId: 'LONG', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 110, timestamp: 0 },
        { dealId: 'HEDGE', epic: 'AAPL', size: 8, direction: 'SELL', entryPrice: 100, timestamp: 0 },
      ],
    });

    await useTradeStore.getState().closeClosestPosition('AAPL');

    expect(deletedDealIds()).toEqual([]);
    expect(marketOrders()).toEqual([]);
  });
});

describe('duplicate / out-of-order trade confirmations (duplicate WebSocket lead)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTradeStore.setState({
      positions: [],
      pendingOrders: {
        'OPEN-REF': {
          dealReference: 'OPEN-REF', epic: 'AAPL', size: 10, type: 'MARKET', direction: 'BUY',
          status: 'PENDING', timestamp: Date.now(), ofr: 100, bid: 99,
        },
      },
      executingOperations: new Set(),
      closingDealIds: new Set(),
      executions: [],
      confirmationBuffer: {},
    });
    mockApi.post.mockResolvedValue(httpResponse(200, { dealReference: 'NEW-REF' }));
  });

  it('a confirmation replayed after the close (stale socket) cannot turn a re-close into a reverse order', async () => {
    const confirmation = {
      dealReference: 'OPEN-REF', dealStatus: 'ACCEPTED', dealId: 'DEAL-1',
      epic: 'AAPL', size: 10, level: 100, timestamp: Date.now(),
    };

    // Two live sockets deliver the same confirmation twice.
    useTradeStore.getState().handleConfirmation(confirmation as any);
    useTradeStore.getState().handleConfirmation(confirmation as any);
    await new Promise((r) => setTimeout(r, 0));
    expect(useTradeStore.getState().positions.filter((p) => p.dealId === 'DEAL-1').length).toBeLessThanOrEqual(1);

    // User closes it; broker closes it.
    mockApi.delete.mockResolvedValueOnce(httpResponse(200, { dealReference: 'CLOSE-REF' }));
    await useTradeStore.getState().flattenPosition('DEAL-1');

    // A late replay of the opening confirmation arrives (may resurrect a ghost locally).
    useTradeStore.getState().handleConfirmation(confirmation as any);
    await new Promise((r) => setTimeout(r, 0));

    // User presses close again on whatever is shown; broker says the deal is gone.
    mockApi.delete.mockResolvedValue(httpResponse(404, { errorCode: 'error.not-found.dealId' }));
    mockLivePositions([]);
    await useTradeStore.getState().flattenPosition('DEAL-1');

    expect(marketOrders()).toEqual([]);
  });
});
