import { describe, expect, it, vi } from 'vitest';
import { sizeRules } from '../../src/lib/instrumentClass';
import { sizeForOrder, sizeFromRisk, ticketProblem } from '../../src/lib/orderTicket';
import { marketApi } from '../../src/services/market';
import { api } from '../../src/services/client';

const rules = { byRisk: true, riskDollars: 50, liveMaxShares: 0, liveMaxValue: 0 };

describe('dollar risk in the market\'s own size steps', () => {
  it('$50 on BTC with a $450 stop buys 0.11, not 0', () => {
    const steps = sizeRules({ type: 'CRYPTOCURRENCIES', minSize: 0.001, sizeStep: 0.001 });
    expect(sizeForOrder(1, rules, 450, 1, steps).size).toBe(0.111);
    expect(sizeForOrder(1, rules, 450, 0.5, steps).size).toBe(0.055);
    expect(0.111 * 450).toBeLessThanOrEqual(50);
  });

  it('is never more than the risk, and has no float noise, for any step', () => {
    for (const step of [0.0001, 0.001, 0.01, 0.05, 0.1, 0.5, 1, 100]) {
      for (const stop of [0.0013, 0.07, 0.3, 1.1, 7, 449.9, 1234.5]) {
        const size = sizeFromRisk(50, stop, { min: step, step });
        expect(size * stop).toBeLessThanOrEqual(50 + 1e-6);
        expect((size + step) * stop).toBeGreaterThan(50 - 1e-6);
        expect(String(size).length).toBeLessThan(13);
      }
    }
  });

  it('below the smallest size gives 0 and says so', () => {
    const steps = { min: 0.01, step: 0.001 };
    const { size, minSize } = sizeForOrder(1, { ...rules, riskDollars: 2 }, 450, 1, steps);
    expect(size).toBe(0);
    expect(ticketProblem({
      epic: 'BTCUSD', direction: 'BUY', type: 'MARKET', size, minSize, sizedByRisk: true, riskDollars: 2,
      stopDistance: 450, bid: 90000, ask: 90001,
    })).toBe('Your dollar risk is less than the smallest size (0.01) with this stop. No order was sent.');
  });

  it('stocks stay in whole shares, and so does a market whose rules are not known', () => {
    expect(sizeRules({ type: 'SHARES', minSize: 0.1, sizeStep: 0.1 })).toEqual({ min: 1, step: 1 });
    expect(sizeRules({ type: 'CRYPTOCURRENCIES' })).toEqual({ min: 1, step: 1 });
    expect(sizeRules(undefined)).toEqual({ min: 1, step: 1 });
    expect(sizeRules({ type: 'CURRENCIES', minSize: 100 })).toEqual({ min: 100, step: 100 });
  });

  it("reads the sizes from the broker's dealing rules", async () => {
    vi.spyOn(api, 'get').mockResolvedValue({ ok: true, json: async () => ({ marketDetails: [
      { instrument: { epic: 'BTCUSD', type: 'CRYPTOCURRENCIES', currency: 'USD' }, dealingRules: { minDealSize: { unit: 'POINTS', value: 0.001 }, minSizeIncrement: { unit: 'POINTS', value: 0.0001 } }, snapshot: {} },
      { instrument: { epic: 'X', type: 'SHARES' }, snapshot: {} },
    ] }) } as any);
    const { instruments } = await marketApi.fetchMarketDetails(['BTCUSD', 'X']);
    expect(instruments.BTCUSD).toMatchObject({ minSize: 0.001, sizeStep: 0.0001 });
    expect(instruments.X).not.toHaveProperty('minSize');
  });
});
