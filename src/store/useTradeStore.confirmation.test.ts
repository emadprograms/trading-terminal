import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { toast } from 'sonner';
import { useTradeStore } from './useTradeStore';
import { tradeApi } from '../services/trade';
import { Order, TradeConfirmation } from '../types/trade';

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('../services/trade', () => ({
  tradeApi: {
    placeMarketOrder: vi.fn(),
    placeLimitOrder: vi.fn(),
    getConfirmation: vi.fn(),
    cancelWorkingOrder: vi.fn().mockResolvedValue('ref-cancel'),
    fetchPositions: vi.fn().mockResolvedValue([]),
    fetchWorkingOrders: vi.fn().mockResolvedValue([]),
    fetchActivityHistoryRange: vi.fn().mockResolvedValue([]),
  },
}));

const REF = 'o_ref-1';

const makeOrder = (overrides: Partial<Order> = {}): Order => ({
  dealReference: REF,
  epic: 'AAPL',
  size: 1,
  type: 'MARKET',
  direction: 'BUY',
  status: 'PENDING',
  timestamp: Date.now(),
  ...overrides,
});

const makeConfirmation = (overrides: Record<string, any> = {}): TradeConfirmation =>
  ({
    dealReference: REF,
    status: 'ACCEPTED',
    dealId: 'deal-1',
    epic: 'AAPL',
    size: 1,
    entryPrice: 100,
    timestamp: Date.now(),
    ...overrides,
  }) as TradeConfirmation;

const store = () => useTradeStore.getState();

describe('useTradeStore - confirmation pipeline (#10)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    store().clearOrders();
    store().clearPositions();
    store().clearBuffer();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  describe('buffered path (WS confirmation beats the HTTP response)', () => {
    it('does not turn an ACCEPTED LIMIT confirmation into an open position', () => {
      // Capital.com echoes the ORDER level for working orders, not a fill price
      store().handleConfirmation(makeConfirmation({ dealId: 'wo-1', entryPrice: 95 }));
      store().addPendingOrder(REF, makeOrder({ type: 'LIMIT', level: 95 }));
      vi.runAllTimers();

      expect(store().positions).toHaveLength(0);
      const order = store().pendingOrders[REF];
      expect(order.status).toBe('WORKING');
      expect(order.workingOrderId).toBe('wo-1');
    });

    it('shows the rejection toast for a buffered REJECTED confirmation', () => {
      store().handleConfirmation(
        makeConfirmation({ status: 'REJECTED', dealId: undefined, entryPrice: undefined, reason: 'INVALID_ORDER_QTY' }),
      );
      store().addPendingOrder(REF, makeOrder());
      vi.runAllTimers();

      expect(store().pendingOrders[REF].status).toBe('REJECTED');
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Order Rejected: Invalid Quantity'));
      expect(store().positions).toHaveLength(0);
    });

    it('applies the slippage check on the buffered path', () => {
      store().handleConfirmation(makeConfirmation({ entryPrice: 101 }));
      store().addPendingOrder(REF, makeOrder({ ofr: 100 }));
      vi.runAllTimers();

      expect(store().pendingOrders[REF].reason).toContain('Slippage: 1.00%');
    });

    it('applies the SL-risk check on the buffered path', () => {
      store().handleConfirmation(makeConfirmation({ entryPrice: 100 }));
      store().addPendingOrder(REF, makeOrder({ stopLevel: 99.95 }));
      vi.runAllTimers();

      expect(store().pendingOrders[REF].reason).toContain('SL risk');
    });
  });

  describe('working orders (ACCEPTED LIMIT/STOP = working, not filled)', () => {
    it('marks an ACCEPTED STOP confirmation as WORKING and does not create a position', () => {
      store().addPendingOrder(REF, makeOrder({ type: 'STOP', level: 110 }));
      store().handleConfirmation(makeConfirmation({ dealId: 'wo-2', entryPrice: 110 }));
      vi.runAllTimers();

      const order = store().pendingOrders[REF];
      expect(order.status).toBe('WORKING');
      expect(order.workingOrderId).toBe('wo-2');
      expect(store().positions).toHaveLength(0);
    });

    it('keeps WORKING orders cancellable via cancelAllWorkingOrders', async () => {
      store().addPendingOrder(REF, makeOrder({ type: 'LIMIT', level: 95 }));
      store().handleConfirmation(makeConfirmation({ dealId: 'wo-3', entryPrice: 95 }));

      const cancelAll = store().cancelAllWorkingOrders();
      await vi.runAllTimersAsync();
      await cancelAll;

      expect(tradeApi.cancelWorkingOrder).toHaveBeenCalledWith('wo-3');
    });

    it('syncPositions keeps exactly one entry for a WORKING order that the API still lists', async () => {
      store().addPendingOrder(REF, makeOrder({ type: 'LIMIT', level: 95, timestamp: Date.now() - 60_000 }));
      store().handleConfirmation(makeConfirmation({ dealId: 'wo-4', entryPrice: 95 }));
      vi.mocked(tradeApi.fetchWorkingOrders).mockResolvedValueOnce([
        { workingOrderData: { dealId: 'wo-4', direction: 'BUY', epic: 'AAPL', orderSize: 1, orderLevel: 95, orderType: 'LIMIT' }, marketData: { epic: 'AAPL' } },
      ]);

      await store().syncPositions();

      const working = Object.values(store().pendingOrders).filter(
        o => o.workingOrderId === 'wo-4' || o.dealId === 'wo-4',
      );
      expect(working).toHaveLength(1);
      expect(working[0].status).toBe('WORKING');
      expect(working[0].dealReference).toBe(REF);
    });

    it('syncPositions drops a WORKING order the API no longer lists (filled or cancelled elsewhere)', async () => {
      store().addPendingOrder(REF, makeOrder({ type: 'LIMIT', level: 95, timestamp: Date.now() - 60_000 }));
      store().handleConfirmation(makeConfirmation({ dealId: 'wo-5', entryPrice: 95 }));
      vi.mocked(tradeApi.fetchWorkingOrders).mockResolvedValueOnce([]);

      await store().syncPositions();

      expect(store().pendingOrders[REF]).toBeUndefined();
    });
  });

  describe('idempotency (duplicate confirmations)', () => {
    it('processes a duplicate confirmation on the registered path only once', () => {
      store().addPendingOrder(REF, makeOrder());
      store().handleConfirmation(makeConfirmation());
      store().handleConfirmation(makeConfirmation());
      vi.runAllTimers();

      expect(store().positions).toHaveLength(1);
      expect(toast.success).toHaveBeenCalledTimes(1);
    });

    it('does not resurrect a closed position when a late duplicate arrives', () => {
      store().addPendingOrder(REF, makeOrder());
      store().handleConfirmation(makeConfirmation());
      vi.runAllTimers();
      store().removePosition('deal-1');

      store().handleConfirmation(makeConfirmation());
      vi.runAllTimers();

      expect(store().positions).toHaveLength(0);
    });

    it('processes duplicates around the buffered path only once', () => {
      store().handleConfirmation(makeConfirmation());
      store().handleConfirmation(makeConfirmation());
      store().addPendingOrder(REF, makeOrder());
      store().handleConfirmation(makeConfirmation());
      vi.runAllTimers();

      expect(store().positions).toHaveLength(1);
      expect(toast.success).toHaveBeenCalledTimes(1);
    });

    it('does not reset a processed order back to PENDING if it is registered again', () => {
      store().addPendingOrder(REF, makeOrder());
      store().handleConfirmation(makeConfirmation());
      store().addPendingOrder(REF, makeOrder());

      expect(store().pendingOrders[REF].status).toBe('ACCEPTED');

      store().handleConfirmation(makeConfirmation());
      vi.runAllTimers();

      expect(store().positions).toHaveLength(1);
      expect(toast.success).toHaveBeenCalledTimes(1);
    });
  });

  describe('MARKET orders that reduce an existing position', () => {
    it('does not add a phantom opposite position when a SELL nets against an open BUY', () => {
      store().addPosition({ dealId: 'pos-long', epic: 'AAPL', size: 2, direction: 'BUY', entryPrice: 100, timestamp: Date.now() });
      store().addPendingOrder(REF, makeOrder({ direction: 'SELL', size: 1, bid: 100 }));
      store().handleConfirmation(makeConfirmation({ dealId: 'deal-sell', direction: 'SELL', entryPrice: 100 }));
      vi.runAllTimers();

      expect(store().positions.map(p => p.dealId)).toEqual(['pos-long']);
      expect(store().pendingOrders[REF].status).toBe('ACCEPTED');
    });

    it('uses affectedDeals reduce semantics when present', () => {
      store().addPendingOrder(REF, makeOrder({ direction: 'SELL', size: 1, bid: 100 }));
      store().handleConfirmation(
        makeConfirmation({
          dealId: 'deal-sell',
          direction: 'SELL',
          affectedDeals: [{ dealId: 'pos-long', status: 'PARTIALLY_CLOSED' }],
        }),
      );
      vi.runAllTimers();

      expect(store().positions).toHaveLength(0);
    });

    it('still adds a position for a normal opening MARKET fill', () => {
      store().addPendingOrder(REF, makeOrder({ ofr: 100 }));
      store().handleConfirmation(
        makeConfirmation({ affectedDeals: [{ dealId: 'deal-1', status: 'OPENED' }] }),
      );
      vi.runAllTimers();

      expect(store().positions).toHaveLength(1);
      expect(store().positions[0]).toMatchObject({ dealId: 'deal-1', direction: 'BUY', entryPrice: 100 });
    });
  });
});
