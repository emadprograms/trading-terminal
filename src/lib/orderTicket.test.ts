import { describe, it, expect } from 'vitest';
import { bracketPrices, buildOrderRequest, entryPrice, midPrice, resolveBrackets, submitLabel, ticketProblem, type OrderTicketInput } from './orderTicket';

const base: OrderTicketInput = { epic: 'US500', direction: 'BUY', type: 'MARKET', size: 1, bid: 100, ask: 101 };

describe('entryPrice', () => {
  it('fills a market buy at the ask and a market sell at the bid', () => {
    expect(entryPrice(base)).toBe(101);
    expect(entryPrice({ ...base, direction: 'SELL' })).toBe(100);
  });

  it('uses the chosen level for limit and stop orders', () => {
    expect(entryPrice({ ...base, type: 'LIMIT', level: 99.5 })).toBe(99.5);
    expect(entryPrice({ ...base, type: 'STOP', level: 103 })).toBe(103);
  });

  it('has no price for a working order without a level, or a market order without quotes', () => {
    expect(entryPrice({ ...base, type: 'LIMIT' })).toBeUndefined();
    expect(entryPrice({ ...base, type: 'LIMIT', level: 0 })).toBeUndefined();
    expect(entryPrice({ ...base, ask: undefined })).toBeUndefined();
  });
});

describe('bracketPrices', () => {
  it('puts a buy\'s stop below and target above the entry', () => {
    expect(bracketPrices({ ...base, stopDistance: 2, takeProfitDistance: 5 })).toEqual({ stopPrice: 99, targetPrice: 106 });
  });

  it('puts a sell\'s stop above and target below the entry', () => {
    expect(bracketPrices({ ...base, direction: 'SELL', stopDistance: 2, takeProfitDistance: 5 })).toEqual({ stopPrice: 102, targetPrice: 95 });
  });

  it('measures from the level for a working order', () => {
    expect(bracketPrices({ ...base, type: 'LIMIT', level: 98, stopDistance: 1, takeProfitDistance: 3 })).toEqual({ stopPrice: 97, targetPrice: 101 });
  });

  it('leaves out a stop or target that is 0 or unset', () => {
    expect(bracketPrices({ ...base, stopDistance: 0 })).toEqual({ stopPrice: undefined, targetPrice: undefined });
  });

  it('rounds away floating point noise', () => {
    const { stopPrice, targetPrice } = bracketPrices({ ...base, ask: 1.1, stopDistance: 0.2, takeProfitDistance: 0.2 });
    expect(stopPrice).toBe(0.9);
    expect(targetPrice).toBe(1.3);
  });

  it('is empty when there is no entry price', () => {
    expect(bracketPrices({ ...base, bid: undefined, ask: undefined, stopDistance: 2 })).toEqual({});
  });
});

describe('ticketProblem', () => {
  it('accepts a complete market order', () => {
    expect(ticketProblem(base)).toBeNull();
  });

  it.each<[string, Partial<OrderTicketInput>, string]>([
    ['no symbol', { epic: '' }, 'Select a chart to trade its symbol.'],
    ['size 0', { size: 0 }, 'Set a size above 0.'],
    ['negative size', { size: -1 }, 'Set a size above 0.'],
    ['limit without a price', { type: 'LIMIT' }, 'Set a price for the order.'],
    ['stop without a price', { type: 'STOP', level: 0 }, 'Set a price for the order.'],
    ['no live price', { bid: undefined, ask: undefined }, 'Waiting for a live price.'],
    ['guaranteed stop without a stop', { guaranteedStop: true }, 'A guaranteed stop needs a stop loss.'],
  ])('refuses %s', (_name, patch, message) => {
    expect(ticketProblem({ ...base, ...patch })).toBe(message);
  });

  it('accepts a working order with a price even before quotes arrive', () => {
    expect(ticketProblem({ ...base, type: 'LIMIT', level: 99, bid: undefined, ask: undefined })).toBeNull();
  });

  it('accepts a guaranteed stop that has a stop loss', () => {
    expect(ticketProblem({ ...base, guaranteedStop: true, stopDistance: 3 })).toBeNull();
  });
});

describe('buildOrderRequest', () => {
  it('builds a market order with no level and the stop and target as distances', () => {
    expect(buildOrderRequest({ ...base, size: 2, stopDistance: 3, takeProfitDistance: 6 })).toEqual({
      epic: 'US500', size: 2, direction: 'BUY', type: 'MARKET', level: undefined,
      stopDistance: 3, profitLevel: undefined, profitDistance: 6, guaranteedStop: false, bid: 100, ofr: 101,
    });
  });

  it('gives a working order its target as a price measured from its own level', () => {
    const request = buildOrderRequest({ ...base, type: 'LIMIT', level: 99, takeProfitDistance: 5 });
    expect(request.profitLevel).toBe(104);
    expect(request.profitDistance).toBeUndefined();
  });

  it('keeps the level for a working order', () => {
    const request = buildOrderRequest({ ...base, direction: 'SELL', type: 'STOP', level: 98 });
    expect(request.level).toBe(98);
    expect(request.type).toBe('STOP');
  });

  it('drops a stop distance of 0 and passes the guaranteed stop flag', () => {
    expect(buildOrderRequest({ ...base, stopDistance: 0 }).stopDistance).toBeUndefined();
    expect(buildOrderRequest({ ...base, stopDistance: 4, guaranteedStop: true }).guaranteedStop).toBe(true);
  });
});

describe('submitLabel', () => {
  it('reads like the order', () => {
    expect(submitLabel(base)).toBe('Buy 1 US500 MKT');
    expect(submitLabel({ ...base, direction: 'SELL', size: 2.5, type: 'LIMIT' })).toBe('Sell 2.5 US500 LMT');
    expect(submitLabel({ ...base, type: 'STOP' })).toBe('Buy 1 US500 STP');
  });
});

describe('resolveBrackets', () => {
  const pct = { startWith: 'none' as const, stopPercent: 0.5, rewardRisk: 2 };

  it('is off when nothing is saved and nothing was toggled', () => {
    expect(resolveBrackets(undefined, pct, 200, 2)).toMatchObject({ stopOn: false, targetOn: false, stopDistance: 0, takeProfitDistance: 0 });
  });

  it('follows the default until the symbol\'s own toggle is clicked', () => {
    expect(resolveBrackets(undefined, { ...pct, startWith: 'both' }, 200, 2)).toMatchObject({ stopOn: true, targetOn: true, stopDistance: 1, takeProfitDistance: 2 });
    expect(resolveBrackets(undefined, { ...pct, startWith: 'sl' }, 200, 2)).toMatchObject({ stopOn: true, targetOn: false });
    expect(resolveBrackets(undefined, { ...pct, startWith: 'tp' }, 200, 2)).toMatchObject({ stopOn: false, targetOn: true });
    expect(resolveBrackets({ stopOn: false }, { ...pct, startWith: 'both' }, 200, 2)).toMatchObject({ stopOn: false, targetOn: true });
  });

  it('uses saved points when on', () => {
    expect(resolveBrackets({ stopDistance: 1.5, takeProfitDistance: 4, stopOn: true, targetOn: true }, pct, 200, 2))
      .toMatchObject({ stopDistance: 1.5, takeProfitDistance: 4, stopAuto: false, targetAuto: false });
  });

  it('sizes a switched-on stop as a percent of price, and the target as the stop times reward to risk', () => {
    expect(resolveBrackets({ stopOn: true, targetOn: true }, pct, 200, 2))
      .toMatchObject({ stopDistance: 1, takeProfitDistance: 2, stopAuto: true, targetAuto: true });
  });

  it('rounds the automatic sizes to the symbol\'s price steps', () => {
    expect(resolveBrackets({ stopOn: true, targetOn: true }, pct, 187.37, 2))
      .toMatchObject({ stopDistance: 0.94, takeProfitDistance: 1.88 });
  });

  it('never rounds an automatic stop away to nothing', () => {
    expect(resolveBrackets({ stopOn: true }, { stopPercent: 0.1, rewardRisk: 2 }, 1.2, 2).stopDistance).toBe(0.01);
  });

  it('lets saved points win, and sizes an automatic target from the saved stop', () => {
    expect(resolveBrackets({ stopOn: true, targetOn: true, stopDistance: 3 }, pct, 200, 2))
      .toMatchObject({ stopDistance: 3, takeProfitDistance: 6, stopAuto: false, targetAuto: true });
  });

  it('gives a target with the stop switched off, still sized from the stop rule', () => {
    expect(resolveBrackets({ stopOn: false, targetOn: true }, pct, 200, 2))
      .toMatchObject({ stopOn: false, stopDistance: 0, takeProfitDistance: 2 });
  });

  it('switching the stop off drops saved points and the guaranteed stop', () => {
    expect(resolveBrackets({ stopOn: false, stopDistance: 2, guaranteedStop: true }, pct, 200, 2))
      .toMatchObject({ stopOn: false, stopDistance: 0, guaranteedStop: false });
  });

  it('cannot size an automatic stop without a price', () => {
    expect(resolveBrackets({ stopOn: true, targetOn: true }, pct, undefined, 2))
      .toMatchObject({ stopOn: true, stopDistance: 0, takeProfitDistance: 0 });
  });

  it('falls back to both on, 0.5% and 2x when no defaults are given', () => {
    expect(resolveBrackets(undefined, undefined, 100, 2))
      .toMatchObject({ stopOn: true, targetOn: true, stopDistance: 0.5, takeProfitDistance: 1 });
  });
});

describe('midPrice', () => {
  it('is the middle of bid and ask, or whichever is known', () => {
    expect(midPrice(100, 101)).toBe(100.5);
    expect(midPrice(100, undefined)).toBe(100);
    expect(midPrice(undefined, undefined)).toBeUndefined();
  });
});

describe('ticketProblem: SL and TP switched on', () => {
  it('refuses an order whose stop is on but could not be sized, instead of sending it without one', () => {
    expect(ticketProblem({ ...base, stopOn: true, stopDistance: 0 })).toMatch(/stop loss/);
    expect(ticketProblem({ ...base, targetOn: true, takeProfitDistance: 0 })).toMatch(/take profit/);
    expect(ticketProblem({ ...base, stopOn: true, stopDistance: 1, targetOn: true, takeProfitDistance: 2 })).toBeNull();
  });
});
