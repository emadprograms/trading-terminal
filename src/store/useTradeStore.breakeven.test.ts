import { describe, it, expect, beforeEach, vi } from 'vitest';
import { toast } from 'sonner';
import { useTradeStore, breakevenProblem, stopAtBreakeven } from './useTradeStore';
import { api } from '../services/client';
import type { Position } from '../types/trade';

/**
 * Stop to breakeven (Alt+B, or BE on a position's tag): the stop loss goes to the entry price,
 * and only once the price the stop is hit on is already past the entry.
 */

vi.mock('../services/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const prices: Record<string, { bid: number; ask: number }> = {};
vi.mock('./usePriceStore', () => ({
  usePriceStore: { getState: () => ({ prices }) },
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), promise: vi.fn() }),
}));

const mockApi = api as unknown as Record<'get' | 'post' | 'put' | 'delete', ReturnType<typeof vi.fn>>;

function httpResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)) };
}

function mockBroker(confirm: any = { dealStatus: 'ACCEPTED' }) {
  mockApi.get.mockImplementation((path: string) => {
    if (path.startsWith('order/v1/confirms/')) return Promise.resolve(httpResponse(200, confirm));
    if (path.startsWith('order/v1/positions')) return Promise.resolve(httpResponse(200, { positions: [] }));
    if (path.startsWith('order/v1/workingorders')) return Promise.resolve(httpResponse(200, { workingOrders: [] }));
    if (path.startsWith('order/v1/history')) return Promise.resolve(httpResponse(200, { activities: [] }));
    return Promise.resolve(httpResponse(200, {}));
  });
  mockApi.put.mockResolvedValue(httpResponse(200, { dealReference: 'o_AMEND1' }));
}

const puts = () => mockApi.put.mock.calls.map(([path, opts]) => ({ path: String(path), body: opts.json }));

const position = (overrides: Partial<Position> = {}): Position => ({
  dealId: 'P-1', epic: 'AAPL', size: 1, entryPrice: 100, direction: 'BUY', timestamp: 0,
  stopLevel: 98, profitLevel: 104, ...overrides,
});

describe('breakeven checks', () => {
  it('a buy needs the bid above the entry, a sell the ask below it', () => {
    expect(breakevenProblem(position(), 100.5, 100.6)).toBeNull();
    expect(breakevenProblem(position(), 100, 100.1)).toMatch(/bid is not above/);
    expect(breakevenProblem(position({ direction: 'SELL' }), 99.4, 99.5)).toBeNull();
    expect(breakevenProblem(position({ direction: 'SELL' }), 99.9, 100)).toMatch(/ask is not below/);
    expect(breakevenProblem(position(), undefined, undefined)).toBe('no live price');
  });

  it('a stop at the entry or on the profit side counts as already at breakeven', () => {
    expect(stopAtBreakeven(position({ stopLevel: 100 }))).toBe(true);
    expect(stopAtBreakeven(position({ stopLevel: 101 }))).toBe(true);
    expect(stopAtBreakeven(position({ stopLevel: 99 }))).toBe(false);
    expect(stopAtBreakeven(position({ stopLevel: undefined }))).toBe(false);
    expect(stopAtBreakeven(position({ direction: 'SELL', stopLevel: 99 }))).toBe(true);
    expect(stopAtBreakeven(position({ direction: 'SELL', stopLevel: 102 }))).toBe(false);
  });
});

describe('moveStopToBreakeven', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(prices)) delete prices[key];
    useTradeStore.setState({ positions: [], pendingOrders: {}, executingOperations: new Set(), closingDealIds: new Set(), executions: [] });
  });

  it('PUTs the entry as the stop and keeps the target', async () => {
    prices.AAPL = { bid: 101, ask: 101.1 };
    useTradeStore.setState({ positions: [position()] });
    mockBroker();

    const report = await useTradeStore.getState().moveStopToBreakeven('P-1');

    expect(report.status).toBe('DONE');
    expect(report.message).toMatch(/breakeven \(100\)/);
    expect(puts()).toEqual([{ path: 'order/v1/positions/P-1', body: { stopLevel: 100, profitLevel: 104 } }]);
    expect(useTradeStore.getState().positions[0].stopLevel).toBe(100);
  });

  it('works on a position with no stop yet', async () => {
    prices.AAPL = { bid: 101, ask: 101.1 };
    useTradeStore.setState({ positions: [position({ stopLevel: undefined, profitLevel: undefined })] });
    mockBroker();

    await useTradeStore.getState().moveStopToBreakeven('P-1');

    expect(puts()).toEqual([{ path: 'order/v1/positions/P-1', body: { stopLevel: 100 } }]);
  });

  it('sends nothing while price is not past the entry', async () => {
    prices.AAPL = { bid: 99.5, ask: 99.6 };
    useTradeStore.setState({ positions: [position()] });
    mockBroker();

    await expect(useTradeStore.getState().moveStopToBreakeven('P-1')).rejects.toThrow(/bid is not above the entry/);
    expect(mockApi.put).not.toHaveBeenCalled();
  });

  it('sends nothing when the stop is already at breakeven', async () => {
    prices.AAPL = { bid: 101, ask: 101.1 };
    useTradeStore.setState({ positions: [position({ stopLevel: 100 })] });
    mockBroker();

    const report = await useTradeStore.getState().moveStopToBreakeven('P-1');

    expect(report.status).toBe('NOTHING');
    expect(mockApi.put).not.toHaveBeenCalled();
  });

  it('reports a broker rejection', async () => {
    prices.AAPL = { bid: 101, ask: 101.1 };
    useTradeStore.setState({ positions: [position()] });
    mockBroker({ dealStatus: 'REJECTED', reason: 'MINIMUM_STOP_DISTANCE' });

    await expect(useTradeStore.getState().moveStopToBreakeven('P-1')).rejects.toThrow(/rejected/i);
    expect(mockApi.put).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('moveSymbolStopsToBreakeven (Alt+B)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(prices)) delete prices[key];
    useTradeStore.setState({ positions: [], pendingOrders: {}, executingOperations: new Set(), closingDealIds: new Set(), executions: [] });
  });

  it('moves every position on the symbol that is past its entry, and only those', async () => {
    prices.AAPL = { bid: 101, ask: 101.1 };
    prices.MSFT = { bid: 50, ask: 50.1 };
    useTradeStore.setState({
      positions: [
        position({ dealId: 'P-1', entryPrice: 100 }),
        position({ dealId: 'P-2', entryPrice: 100.5, stopLevel: undefined }),
        position({ dealId: 'P-3', entryPrice: 102 }),
        position({ dealId: 'P-4', epic: 'MSFT', entryPrice: 40 }),
      ],
    });
    mockBroker();

    await useTradeStore.getState().moveSymbolStopsToBreakeven('AAPL');

    expect(puts().map(p => p.path).sort()).toEqual(['order/v1/positions/P-1', 'order/v1/positions/P-2']);
    expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/2 of 3 positions/));
  });

  it('says so when there is no open position on the symbol', async () => {
    mockBroker();
    await useTradeStore.getState().moveSymbolStopsToBreakeven('AAPL');
    expect(toast.info).toHaveBeenCalledWith('No open position on AAPL.');
    expect(mockApi.put).not.toHaveBeenCalled();
  });
});
