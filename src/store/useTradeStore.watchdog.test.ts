import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useTradeStore, ORDER_CONFIRM_POLL_DELAYS } from './useTradeStore';
import { tradeApi } from '../services/trade';
import { TradeApiError } from '../services/tradeError';
import { Order } from '../types/trade';

// Mock tradeApi
vi.mock('../services/trade', () => ({
  tradeApi: {
    getConfirmation: vi.fn(),
    fetchPositions: vi.fn(),
    fetchWorkingOrders: vi.fn(),
  },
}));

const getConfirmation = tradeApi.getConfirmation as ReturnType<typeof vi.fn>;
const fetchPositions = tradeApi.fetchPositions as ReturnType<typeof vi.fn>;

const order = (dealReference: string): Order => ({
  dealReference,
  epic: 'EURUSD',
  size: 1,
  type: 'MARKET',
  direction: 'BUY',
  status: 'PENDING',
  timestamp: Date.now(),
});

const accepted = (dealReference: string, dealId = 'deal-polled') => ({
  dealReference,
  status: 'ACCEPTED',
  dealId,
  epic: 'EURUSD',
  size: 1,
  entryPrice: 1.1234,
  timestamp: Date.now(),
});

const notFiledYet = () => new TradeApiError('Capital.com Rejection: error.not-found.dealReference', 404);

// Capital.com does not stream confirmations: an order's outcome is read from GET /confirms.
describe('useTradeStore - order confirmation polling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    useTradeStore.getState().clearOrders();
    useTradeStore.getState().clearPositions();
    fetchPositions.mockResolvedValue([]);
    (tradeApi.fetchWorkingOrders as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the confirmation at once (no fixed wait) and applies the fill', async () => {
    const ref = 'ref-immediate';
    getConfirmation.mockResolvedValue(accepted(ref));
    fetchPositions.mockReturnValue(new Promise(() => {})); // the follow-up re-read is still out

    useTradeStore.getState().addPendingOrder(ref, order(ref));
    await vi.advanceTimersByTimeAsync(0);

    expect(getConfirmation).toHaveBeenCalledTimes(1);
    expect(getConfirmation).toHaveBeenCalledWith(ref);
    expect(useTradeStore.getState().pendingOrders[ref].status).toBe('ACCEPTED');
    expect(useTradeStore.getState().positions.map(p => p.dealId)).toContain('deal-polled');
  });

  it('re-reads the positions as soon as the order settles (the confirmation has no stop/limit levels)', async () => {
    const ref = 'ref-reread';
    getConfirmation.mockResolvedValue(accepted(ref));

    useTradeStore.getState().addPendingOrder(ref, order(ref));
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchPositions).toHaveBeenCalledTimes(1);
    expect(useTradeStore.getState().watchdogTimers[ref]).toBeUndefined();
  });

  it('keeps reading on the back-off while the broker has not filed the outcome yet', async () => {
    const ref = 'ref-late';
    getConfirmation
      .mockRejectedValueOnce(notFiledYet())
      .mockRejectedValueOnce(notFiledYet())
      .mockResolvedValue(accepted(ref, 'deal-late'));

    useTradeStore.getState().addPendingOrder(ref, order(ref));
    await vi.advanceTimersByTimeAsync(0);
    expect(getConfirmation).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(ORDER_CONFIRM_POLL_DELAYS[0]);
    expect(getConfirmation).toHaveBeenCalledTimes(2);
    expect(useTradeStore.getState().pendingOrders[ref].status).toBe('PENDING');

    await vi.advanceTimersByTimeAsync(ORDER_CONFIRM_POLL_DELAYS[1]);
    expect(getConfirmation).toHaveBeenCalledTimes(3);
    expect(useTradeStore.getState().pendingOrders[ref].status).toBe('ACCEPTED');

    // Settled: no further reads.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getConfirmation).toHaveBeenCalledTimes(3);
  });

  it('a status-less answer is not an outcome: it keeps reading', async () => {
    const ref = 'ref-statusless';
    getConfirmation
      // what tradeApi.getConfirmation throws for a 200 without a deal status
      .mockRejectedValueOnce(new TradeApiError(`GET order/v1/confirms/${ref}: response has no deal status`))
      .mockResolvedValue(accepted(ref, 'deal-2'));

    useTradeStore.getState().addPendingOrder(ref, order(ref));
    await vi.advanceTimersByTimeAsync(0);
    expect(useTradeStore.getState().pendingOrders[ref].status).toBe('PENDING');

    await vi.advanceTimersByTimeAsync(ORDER_CONFIRM_POLL_DELAYS[0]);
    expect(useTradeStore.getState().pendingOrders[ref].status).toBe('ACCEPTED');
  });

  it('stops after the last back-off step and lets the positions snapshot decide', async () => {
    const ref = 'ref-never';
    getConfirmation.mockRejectedValue(notFiledYet());

    useTradeStore.getState().addPendingOrder(ref, order(ref));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(getConfirmation).toHaveBeenCalledTimes(ORDER_CONFIRM_POLL_DELAYS.length + 1);
    expect(fetchPositions).toHaveBeenCalledTimes(1);
    expect(useTradeStore.getState().watchdogTimers[ref]).toBeUndefined();
  });

  it('does not read an order that is no longer pending', async () => {
    const ref = 'ref-settled-elsewhere';
    getConfirmation.mockRejectedValue(notFiledYet());

    useTradeStore.getState().addPendingOrder(ref, order(ref));
    await vi.advanceTimersByTimeAsync(0);
    expect(getConfirmation).toHaveBeenCalledTimes(1);

    // Settled by another path (e.g. reconcile) before the next read.
    useTradeStore.getState().updateOrderStatus(ref, 'ACCEPTED');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getConfirmation).toHaveBeenCalledTimes(1);
  });

  it('a reset stops the reads of the previous session', async () => {
    const ref = 'ref-reset';
    getConfirmation.mockRejectedValue(notFiledYet());

    useTradeStore.getState().addPendingOrder(ref, order(ref));
    await vi.advanceTimersByTimeAsync(0);
    useTradeStore.getState().resetTradeState();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(getConfirmation).toHaveBeenCalledTimes(1);
  });
});
