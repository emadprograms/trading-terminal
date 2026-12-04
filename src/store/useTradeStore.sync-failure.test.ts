import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useTradeStore } from './useTradeStore';
import { api } from '../services/client';
import type { Order, Position } from '../types/trade';

// End-to-end through the REAL tradeApi: only the HTTP client is mocked, so a
// 429/5xx/timeout travels the exact path the 10s poll takes in production.
vi.mock('../services/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('./usePriceStore', () => ({
  usePriceStore: { getState: () => ({ prices: { AAPL: { bid: 90, ask: 91 } } }) },
}));

const respond = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: () => Promise.resolve(JSON.stringify(body)),
});

const openPosition: Position = {
  dealId: 'POS-1', epic: 'AAPL', size: 2, direction: 'BUY', entryPrice: 100, timestamp: 1,
};
const oldWorkingOrder: Order = {
  dealReference: 'W-1', dealId: 'W-1', workingOrderId: 'W-1', epic: 'AAPL', size: 1,
  level: 80, type: 'LIMIT', direction: 'BUY', status: 'PENDING', timestamp: Date.now() - 60_000,
};

describe('syncPositions: a failed poll leaves state untouched (position-sync-integrity #3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTradeStore.setState({
      positions: [openPosition],
      pendingOrders: { 'W-1': oldWorkingOrder },
      executions: [],
      closingDealIds: new Set(),
    });
  });

  it.each([
    ['429 rate limit', () => respond(429, { errorCode: 'error.too-many.requests' })],
    ['503 upstream', () => respond(503, { errorCode: 'error.service.unavailable' })],
    ['401 expired session', () => respond(401, { errorCode: 'error.invalid.session.token' })],
  ])('%s on /positions: positions, orders and executions are unchanged', async (_label, makeResponse) => {
    (api.get as any).mockImplementation((path: string) =>
      path.startsWith('order/v1/positions') ? makeResponse() : respond(200, { workingOrders: [] }),
    );

    await useTradeStore.getState().syncPositions();

    const s = useTradeStore.getState();
    expect(s.positions).toEqual([openPosition]);
    expect(s.pendingOrders).toEqual({ 'W-1': oldWorkingOrder });
    expect(s.executions).toEqual([]);
  });

  it('timeout on /workingorders: working orders older than 5s are not deleted', async () => {
    (api.get as any).mockImplementation((path: string) =>
      path.startsWith('order/v1/workingorders')
        ? Promise.reject(new Error('TimeoutError: Request timed out'))
        : respond(200, { positions: [{ position: { dealId: 'POS-1', size: 2, direction: 'BUY', level: 100 }, market: { epic: 'AAPL' } }] }),
    );

    await useTradeStore.getState().syncPositions();

    const s = useTradeStore.getState();
    expect(s.pendingOrders).toEqual({ 'W-1': oldWorkingOrder });
    expect(s.positions.map(p => p.dealId)).toEqual(['POS-1']);
    expect(s.executions).toEqual([]);
  });

  it('syncPositions never rejects (fire-and-forget callers: interval, placeOrder timer, session effect)', async () => {
    (api.get as any).mockImplementation(() => respond(500, {}));
    await expect(useTradeStore.getState().syncPositions()).resolves.toBeUndefined();
  });
});
