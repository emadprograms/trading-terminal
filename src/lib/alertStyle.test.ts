import { describe, it, expect } from 'vitest';
import { priceLabelBox } from './alertStyle';

// Expected boxes worked out from lightweight-charts 4.2 PriceAxisViewRenderer
// with the chart's 11px font.
describe('priceLabelBox (where the price axis label is drawn)', () => {
  it('is 17px tall from y-8 on a 1x screen', () => {
    expect(priceLabelBox(120, 1)).toEqual({ top: 112, height: 17 });
  });

  it('is 16px tall, centred on y, on a 2x screen', () => {
    expect(priceLabelBox(120, 2)).toEqual({ top: 112, height: 16 });
    expect(priceLabelBox(120.5, 2)).toEqual({ top: 112.5, height: 16 });
  });

  it('rounds to whole device pixels on a 1.5x screen', () => {
    // 23 device pixels tall, top at device pixel 139.
    const box = priceLabelBox(100, 1.5);
    expect(box.height * 1.5).toBeCloseTo(23, 9);
    expect(box.top * 1.5).toBeCloseTo(139, 9);
  });
});
