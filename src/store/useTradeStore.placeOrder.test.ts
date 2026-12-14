import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useTradeStore } from './useTradeStore';
import { usePriceStore } from './usePriceStore';
import { tradeApi } from '../services/trade';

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
    fetchPositions: vi.fn().mockResolvedValue([]),
    fetchWorkingOrders: vi.fn().mockResolvedValue([]),
    fetchActivityHistoryRange: vi.fn().mockResolvedValue([]),
  },
}));

const store = () => useTradeStore.getState();

const setQuote = (epic: string, bid: number, ask: number) =>
  usePriceStore.setState({ prices: { [epic]: { bid, ask, timestamp: Date.now() } } });

describe('useTradeStore.placeOrder', () => {
  beforeEach(() => {
    // Fake timers so follow-up sync/reconcile timers never leak into other tests
    vi.useFakeTimers();
    vi.clearAllMocks();
    store().clearOrders();
    store().clearPositions();
    store().clearBuffer();
    useTradeStore.setState({ executingOperations: new Set() });
    usePriceStore.setState({ prices: {} });
    vi.mocked(tradeApi.placeMarketOrder).mockResolvedValue('o_market');
    vi.mocked(tradeApi.placeLimitOrder).mockResolvedValue('o_working');
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  describe('working-order type is never silently flipped (#16)', () => {
    it('rejects a BUY STOP whose level the ask has already crossed instead of sending a BUY LIMIT', async () => {
      setQuote('AAPL', 104.9, 105);

      await expect(
        store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', type: 'STOP', level: 100 }),
      ).rejects.toThrow(/BUY STOP.*above/i);
      expect(tradeApi.placeLimitOrder).not.toHaveBeenCalled();
    });

    it('rejects a working order when no quote is available instead of turning every BUY into a STOP', async () => {
      await expect(
        store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', type: 'LIMIT', level: 90 }),
      ).rejects.toThrow(/no (live )?quote/i);
      expect(tradeApi.placeLimitOrder).not.toHaveBeenCalled();
    });

    it('rejects a SELL LIMIT below the bid', async () => {
      setQuote('AAPL', 100, 100.1);

      await expect(
        store().placeOrder({ epic: 'AAPL', size: 1, direction: 'SELL', type: 'LIMIT', level: 95 }),
      ).rejects.toThrow(/SELL LIMIT.*above/i);
      expect(tradeApi.placeLimitOrder).not.toHaveBeenCalled();
    });

    it('sends a valid BUY STOP above the ask unchanged', async () => {
      setQuote('AAPL', 99.9, 100);

      await store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', type: 'STOP', level: 102 });

      expect(tradeApi.placeLimitOrder).toHaveBeenCalledWith(expect.objectContaining({ type: 'STOP', level: 102 }));
      expect(store().pendingOrders['o_working'].type).toBe('STOP');
    });

    it('sends a valid SELL STOP below the bid unchanged', async () => {
      setQuote('AAPL', 100, 100.1);

      await store().placeOrder({ epic: 'AAPL', size: 1, direction: 'SELL', type: 'STOP', level: 98 });

      expect(tradeApi.placeLimitOrder).toHaveBeenCalledWith(expect.objectContaining({ type: 'STOP', level: 98 }));
    });
  });

  describe('guaranteed stop requires a stop (GSL with SL = 0)', () => {
    it('rejects guaranteedStop without any stop instead of sending guaranteedStop:true with no stop', async () => {
      await expect(
        store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', guaranteedStop: true, bid: 99.9, ofr: 100 }),
      ).rejects.toThrow(/guaranteed stop.*stop/i);
      expect(tradeApi.placeMarketOrder).not.toHaveBeenCalled();
    });

    it('sends guaranteedStop with the stop as a distance on a market order', async () => {
      await store().placeOrder({
        epic: 'AAPL', size: 1, direction: 'BUY', guaranteedStop: true, stopDistance: 2, bid: 99.9, ofr: 100,
      });

      expect(tradeApi.placeMarketOrder).toHaveBeenCalledWith(
        expect.objectContaining({ guaranteedStop: true, stopDistance: 2 }),
      );
      expect(vi.mocked(tradeApi.placeMarketOrder).mock.calls[0][0]).not.toHaveProperty('stopLevel');
    });
  });

  describe('timeouts / network errors are an UNKNOWN outcome, not a failure (#13)', () => {
    it('reports "status unknown" and reconciles with the broker instead of "failed"', async () => {
      vi.mocked(tradeApi.placeMarketOrder).mockRejectedValue(new Error('Request timed out: POST [INTERNAL_URL]'));

      await expect(
        store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', bid: 99.9, ofr: 100 }),
      ).rejects.toThrow('Order status unknown, reconciling…');

      expect(tradeApi.fetchPositions).toHaveBeenCalled();
      expect(tradeApi.fetchActivityHistoryRange).toHaveBeenCalled();
    });

    it('treats a network error the same way', async () => {
      vi.mocked(tradeApi.placeMarketOrder).mockRejectedValue(
        new Error('Request failed due to a network error: POST [INTERNAL_URL]'),
      );

      await expect(
        store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', bid: 99.9, ofr: 100 }),
      ).rejects.toThrow('Order status unknown, reconciling…');
      expect(tradeApi.fetchPositions).toHaveBeenCalled();
    });

    it('keeps the per-epic lock while reconciling so a second click cannot double the size', async () => {
      vi.mocked(tradeApi.placeMarketOrder).mockRejectedValue(new Error('Request timed out: POST [INTERNAL_URL]'));
      let releaseSync!: (v: any[]) => void;
      vi.mocked(tradeApi.fetchPositions).mockImplementationOnce(
        () => new Promise(resolve => { releaseSync = resolve; }),
      );

      const first = store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', bid: 99.9, ofr: 100 });
      first.catch(() => {});
      await vi.waitFor(() => expect(tradeApi.fetchPositions).toHaveBeenCalled());

      await expect(
        store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', bid: 99.9, ofr: 100 }),
      ).rejects.toThrow('Operation in progress');

      releaseSync([]);
      await expect(first).rejects.toThrow('Order status unknown, reconciling…');
      expect(store().executingOperations.has('placeOrder_AAPL')).toBe(false);
    });

    it('registers the dealReference when the WS confirmation arrived while the POST was hanging', async () => {
      let failPost!: (e: Error) => void;
      vi.mocked(tradeApi.placeMarketOrder).mockImplementationOnce(
        () => new Promise((_, reject) => { failPost = reject; }),
      );

      const pending = store().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', bid: 99.9, ofr: 100 });
      await vi.waitFor(() => expect(tradeApi.placeMarketOrder).toHaveBeenCalled());

      store().handleConfirmation({
        dealReference: 'o_from_ws', dealStatus: 'ACCEPTED', dealId: 'deal-ws', epic: 'AAPL',
        size: 1, direction: 'BUY', level: 100,
      } as any);
      failPost(new Error('Request timed out: POST [INTERNAL_URL]'));

      await expect(pending).resolves.toBe('o_from_ws');
      expect(store().pendingOrders['o_from_ws'].status).toBe('ACCEPTED');
      expect(store().positions.map(p => p.dealId)).toEqual(['deal-ws']);
    });

    it('still surfaces a definite broker rejection as a failure', async () => {
      vi.mocked(tradeApi.placeMarketOrder).mockRejectedValue(
        new Error('Capital.com Rejection: error.invalid.size.minvalue: 0.1'),
      );

      await expect(
        store().placeOrder({ epic: 'AAPL', size: 0.01, direction: 'BUY', bid: 99.9, ofr: 100 }),
      ).rejects.toThrow('Capital.com Rejection');
      expect(tradeApi.fetchPositions).not.toHaveBeenCalled();
    });
  });
});
