import { describe, it, expect } from 'vitest';
import {
  evaluateConfirmation,
  findBufferedConfirmation,
  normalizeConfirmation,
  reconcileWorkingOrders,
  validateWorkingOrder,
} from './orderConfirmation';
import { Order, TradeConfirmation } from '../types/trade';

const order = (overrides: Partial<Order> = {}): Order => ({
  dealReference: 'o_1',
  epic: 'AAPL',
  size: 1,
  type: 'MARKET',
  direction: 'BUY',
  status: 'PENDING',
  timestamp: 0,
  ...overrides,
});

describe('validateWorkingOrder boundaries (never flip, reject contradictions)', () => {
  const base = { epic: 'AAPL', bid: 100, ask: 101 } as const;

  it('BUY LIMIT: allowed at the ask, rejected one tick above', () => {
    expect(validateWorkingOrder({ ...base, direction: 'BUY', type: 'LIMIT', level: 101 })).toBeNull();
    expect(validateWorkingOrder({ ...base, direction: 'BUY', type: 'LIMIT', level: 101.01 })).toMatch(/BUY LIMIT/);
  });

  it('BUY STOP: rejected at the ask, allowed one tick above', () => {
    expect(validateWorkingOrder({ ...base, direction: 'BUY', type: 'STOP', level: 101 })).toMatch(/BUY STOP/);
    expect(validateWorkingOrder({ ...base, direction: 'BUY', type: 'STOP', level: 101.01 })).toBeNull();
  });

  it('SELL LIMIT: allowed at the bid, rejected one tick below', () => {
    expect(validateWorkingOrder({ ...base, direction: 'SELL', type: 'LIMIT', level: 100 })).toBeNull();
    expect(validateWorkingOrder({ ...base, direction: 'SELL', type: 'LIMIT', level: 99.99 })).toMatch(/SELL LIMIT/);
  });

  it('SELL STOP: rejected at the bid, allowed one tick below', () => {
    expect(validateWorkingOrder({ ...base, direction: 'SELL', type: 'STOP', level: 100 })).toMatch(/SELL STOP/);
    expect(validateWorkingOrder({ ...base, direction: 'SELL', type: 'STOP', level: 99.99 })).toBeNull();
  });

  it('uses the side of the quote the order trades against', () => {
    // BUY validated against the ask only; a missing bid does not matter
    expect(validateWorkingOrder({ epic: 'AAPL', ask: 101, direction: 'BUY', type: 'LIMIT', level: 100 })).toBeNull();
    // SELL needs the bid
    expect(validateWorkingOrder({ epic: 'AAPL', ask: 101, direction: 'SELL', type: 'LIMIT', level: 102 })).toMatch(/no live quote/i);
  });

  it('rejects a zero/absent level and a zero quote', () => {
    expect(validateWorkingOrder({ ...base, direction: 'BUY', type: 'LIMIT', level: 0 })).toMatch(/valid price level/);
    expect(validateWorkingOrder({ epic: 'AAPL', bid: 0, ask: 0, direction: 'BUY', type: 'STOP', level: 5 })).toMatch(/no live quote/i);
  });
});

describe('normalizeConfirmation', () => {
  it('maps dealStatus/level and keeps the Capital.com position status + affectedDeals', () => {
    const c = normalizeConfirmation({
      dealReference: 'o_1', dealStatus: 'ACCEPTED', status: 'OPEN', level: 12.5,
      affectedDeals: [{ dealId: 'd-1', status: 'OPENED' }], epic: 'AAPL', size: 1,
    });
    expect(c.status).toBe('ACCEPTED');
    expect(c.positionStatus).toBe('OPEN');
    expect(c.entryPrice).toBe(12.5);
    expect(c.dealId).toBe('d-1');
    expect(c.affectedDeals).toHaveLength(1);
  });
});

describe('evaluateConfirmation', () => {
  const accepted = (overrides: Record<string, any> = {}) =>
    ({ dealReference: 'o_1', status: 'ACCEPTED', dealId: 'd-1', epic: 'AAPL', size: 1, entryPrice: 100, timestamp: 1, ...overrides }) as TradeConfirmation;

  it('slippage just inside the 0.5% limit is not flagged, just outside is', () => {
    expect(evaluateConfirmation(order({ ofr: 100 }), accepted({ entryPrice: 100.5 }), []).orderPatch.reason).toBeUndefined();
    expect(evaluateConfirmation(order({ ofr: 100 }), accepted({ entryPrice: 100.51 }), []).orderPatch.reason).toContain('Slippage');
  });

  it('a CLOSED position status on an ACCEPTED deal means reduce, not open', () => {
    const outcome = evaluateConfirmation(order({ direction: 'SELL' }), accepted({ positionStatus: 'CLOSED' }), []);
    expect(outcome.position).toBeUndefined();
    expect(outcome.reconcile).toBe(true);
  });

  it('a same-direction position on the epic does not suppress the optimistic add', () => {
    const outcome = evaluateConfirmation(
      order(),
      accepted(),
      [{ dealId: 'p-0', epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 99, timestamp: 0 }],
    );
    expect(outcome.position?.dealId).toBe('d-1');
  });

  it('an opposite position on a DIFFERENT epic does not suppress the optimistic add', () => {
    const outcome = evaluateConfirmation(
      order(),
      accepted(),
      [{ dealId: 'p-0', epic: 'MSFT', size: 1, direction: 'SELL', entryPrice: 99, timestamp: 0 }],
    );
    expect(outcome.position?.dealId).toBe('d-1');
  });

  it('ACCEPTED without a fill price reconciles instead of inventing a position', () => {
    const outcome = evaluateConfirmation(order(), accepted({ entryPrice: undefined }), []);
    expect(outcome.position).toBeUndefined();
    expect(outcome.reconcile).toBe(true);
  });
});

describe('findBufferedConfirmation', () => {
  const buffered = (ref: string, overrides: Record<string, any> = {}) =>
    [ref, { dealReference: ref, status: 'ACCEPTED', epic: 'AAPL', size: 1, direction: 'BUY', timestamp: 0, receivedAt: 1000, ...overrides }] as const;

  it('claims a single matching confirmation received after the POST started', () => {
    const buffer = Object.fromEntries([buffered('o_a')]) as Record<string, TradeConfirmation>;
    expect(findBufferedConfirmation(buffer, order(), 1000)).toBe('o_a');
    expect(findBufferedConfirmation(buffer, order(), 1001)).toBeNull();
  });

  it('refuses to guess when two confirmations match', () => {
    const buffer = Object.fromEntries([buffered('o_a'), buffered('o_b')]) as Record<string, TradeConfirmation>;
    expect(findBufferedConfirmation(buffer, order(), 0)).toBeNull();
  });

  it('does not claim a confirmation for another direction or size', () => {
    const buffer = Object.fromEntries([
      buffered('o_a', { direction: 'SELL' }),
      buffered('o_b', { size: 2 }),
    ]) as Record<string, TradeConfirmation>;
    expect(findBufferedConfirmation(buffer, order(), 0)).toBeNull();
  });
});

describe('reconcileWorkingOrders', () => {
  const working = (overrides: Partial<Order> = {}) =>
    order({ type: 'LIMIT', status: 'WORKING', dealId: 'wo-1', workingOrderId: 'wo-1', timestamp: 0, ...overrides });

  it('keeps a young WORKING order the API does not list yet (grace period), drops it after', () => {
    expect(reconcileWorkingOrders({ o_1: working() }, [], 5000)).toHaveProperty('o_1');
    expect(reconcileWorkingOrders({ o_1: working() }, [], 5001)).not.toHaveProperty('o_1');
  });

  it('leaves PENDING (unconfirmed) orders to the existing sync rules', () => {
    const pending = { o_1: order({ type: 'LIMIT' }) };
    expect(reconcileWorkingOrders(pending, [], 60_000)).toHaveProperty('o_1');
  });

  it('matches the API order by dealReference as well as by dealId', () => {
    const result = reconcileWorkingOrders(
      { o_1: working({ dealId: undefined, workingOrderId: undefined }) },
      [{ workingOrderData: { dealReference: 'o_1' } }],
      60_000,
    );
    expect(result).toHaveProperty('o_1');
  });
});
