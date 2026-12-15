import { describe, it, expect, vi } from 'vitest';
import { TradePlugin, BADGE_AXIS_CLEARANCE } from '../../src/lib/TradePlugin';

function setup(axisWidth: number) {
  const plugin = new TradePlugin();
  const chart = {
    priceScale: () => ({ width: () => axisWidth }),
    timeScale: () => ({ timeToCoordinate: () => null }),
  };
  const series = { priceToCoordinate: (p: number) => p };
  plugin.attached({ chart, series, requestUpdate: vi.fn() } as never);
  const el = document.createElement('div');
  plugin.registerBadgeRef('O1', { current: el });
  plugin.setItems([{ id: 'O1', epic: 'AAPL', price: 120, direction: 'BUY', size: 1, type: 'ORDER' }]);
  plugin._getViewData();
  return { plugin, el };
}

describe('TradePlugin badge placement', () => {
  it('keeps badges clear of the price axis and the BID/ASK titles', () => {
    const { el } = setup(72);
    expect(el.style.right).toBe(`${72 + BADGE_AXIS_CLEARANCE}px`);
    expect(el.style.top).toBe('120px');
  });

  it('follows a wider price axis', () => {
    const { el } = setup(90);
    expect(el.style.right).toBe(`${90 + BADGE_AXIS_CLEARANCE}px`);
  });
});
