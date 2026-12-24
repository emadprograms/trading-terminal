import { describe, it, expect } from 'vitest';
import { liveLimits, orderRisk, sizeForOrder, sizeFromRisk, ticketProblem } from '../../src/lib/orderTicket';

const base = { epic: 'AAPL', direction: 'BUY' as const, type: 'MARKET' as const, size: 10, bid: 199.9, ask: 200, stopDistance: 2, stopOn: true };

describe('sizing by dollar risk', () => {
  it('shares = risk / stop distance, rounded down', () => {
    expect(sizeFromRisk(50, 2)).toBe(25);
    expect(sizeFromRisk(50, 3)).toBe(16);
    expect(sizeFromRisk(50, 0.5)).toBe(100); // no float loss
    expect(sizeFromRisk(1, 2)).toBe(0);
    expect(sizeFromRisk(50, 0)).toBe(0);
  });

  it('sizeForOrder: fixed size unless sizing by risk; half size uses half the risk', () => {
    expect(sizeForOrder(7, { byRisk: false, riskDollars: 50 }, 2)).toEqual({ size: 7, sizedByRisk: false });
    expect(sizeForOrder(7, { byRisk: false }, 2, 0.5).size).toBe(3.5);
    expect(sizeForOrder(7, { byRisk: true, riskDollars: 50 }, 2)).toEqual({ size: 25, sizedByRisk: true, riskDollars: 50 });
    expect(sizeForOrder(7, { byRisk: true, riskDollars: 50 }, 2, 0.5).size).toBe(12);
    // A doubled stop (Shift) gives half the shares for the same risk.
    expect(sizeForOrder(7, { byRisk: true, riskDollars: 50 }, 4).size).toBe(12);
  });

  it('orderRisk: dollars at the stop, at the target, and reward to risk', () => {
    expect(orderRisk(25, 2, 4)).toEqual({ risk: 50, reward: 100, rr: 2 });
    expect(orderRisk(25, 2, 0)).toEqual({ risk: 50, reward: 0, rr: 0 });
    expect(orderRisk(25, 0, 4)).toBeNull();
  });

  it('refuses a risk-sized order with no dollar risk, no stop, or a risk under one share', () => {
    expect(ticketProblem({ ...base, size: 0, sizedByRisk: true, riskDollars: 0 })).toMatch(/Set your dollar risk/);
    expect(ticketProblem({ ...base, size: 0, sizedByRisk: true, riskDollars: 50, stopDistance: 0, stopOn: false })).toMatch(/needs a stop loss/);
    expect(ticketProblem({ ...base, size: 0, sizedByRisk: true, riskDollars: 50, stopDistance: 0, stopOn: true })).toMatch(/Waiting for a price to size the stop/);
    expect(ticketProblem({ ...base, size: 0, sizedByRisk: true, riskDollars: 1 })).toMatch(/less than one share/);
    expect(ticketProblem({ ...base, size: 25, sizedByRisk: true, riskDollars: 50 })).toBeNull();
  });
});

describe('LIVE limits per order', () => {
  it('apply only on LIVE, and only when set', () => {
    const rules = { liveMaxShares: 100, liveMaxValue: 0 };
    expect(liveLimits('DEMO', rules)).toEqual({});
    expect(liveLimits('LIVE', rules)).toEqual({ maxShares: 100, maxValue: undefined });
  });

  it('refuses an order over the share limit or the value limit', () => {
    expect(ticketProblem({ ...base, size: 101, maxShares: 100 })).toMatch(/over your LIVE limit of 100 shares/);
    expect(ticketProblem({ ...base, size: 100, maxShares: 100 })).toBeNull();
    // 30 x 200 (the ask) = 6000
    expect(ticketProblem({ ...base, size: 30, maxValue: 5000 })).toMatch(/worth \$6000\.00, over your LIVE limit of \$5000/);
    expect(ticketProblem({ ...base, size: 25, maxValue: 5000 })).toBeNull();
    // A working order is valued at its own price.
    expect(ticketProblem({ ...base, type: 'LIMIT', level: 150, size: 30, maxValue: 5000 })).toBeNull();
  });
});
