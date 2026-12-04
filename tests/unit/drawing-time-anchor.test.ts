import { describe, it, expect, vi } from 'vitest';
import { HorizontalRayPlugin } from '../../src/lib/HorizontalRayPlugin';
import { RectanglePlugin } from '../../src/lib/RectanglePlugin';
import { BAR, T0, makeBars, makeEnv, xOfBar } from '../helpers/primitive-env';

/**
 * Bars are labelled by bucket START (src/lib/resampling.ts floors to the bucket;
 * daily bars are 00:00 UTC). A ray/rectangle drawn on a lower timeframe keeps its
 * exact time; on a higher timeframe that time is usually not a bar time, and it
 * belongs to the bar whose bucket CONTAINS it: the last bar with time <= t.
 * Picking the NEAREST bar instead shifts the drawing one bar right whenever t is
 * in the second half of a bucket (always, for intraday times on daily bars).
 */
describe.each([
  {
    name: 'HorizontalRayPlugin',
    xFor: (time: number, chart: any, series: any) => {
      const p = new HorizontalRayPlugin();
      p.attached({ chart, series, requestUpdate: vi.fn() });
      p.setRays([{ price: 151, time: time as any }]);
      return p._getViewData()!.rays[0].x;
    },
  },
  {
    name: 'RectanglePlugin (p1 and p2)',
    xFor: (time: number, chart: any, series: any) => {
      const p = new RectanglePlugin();
      p.attached({ chart, series, requestUpdate: vi.fn() });
      p.setRects([{ p1: { price: 150, time: time as any }, p2: { price: 152, time: time as any } }]);
      const r = p._getViewData()!.rects[0];
      expect(r.x2).toBe(r.x1);
      return r.x1;
    },
  },
])('$name anchors off-grid times to the containing bar bucket', ({ xFor }) => {
  it('time late in a 15m bucket maps to that bucket, not the nearer next bar', () => {
    const { chart, series } = makeEnv(makeBars(20));
    expect(xFor(T0 + 5 * BAR + 600, chart, series)).toBe(xOfBar(5));
  });

  it('time one second before the next bucket still maps to the containing bucket', () => {
    const { chart, series } = makeEnv(makeBars(20));
    expect(xFor(T0 + 6 * BAR - 1, chart, series)).toBe(xOfBar(5));
  });

  it('time early in a bucket maps to that bucket', () => {
    const { chart, series } = makeEnv(makeBars(20));
    expect(xFor(T0 + 5 * BAR + 60, chart, series)).toBe(xOfBar(5));
  });

  it('exact bar time maps to that bar', () => {
    const { chart, series } = makeEnv(makeBars(20));
    expect(xFor(T0 + 7 * BAR, chart, series)).toBe(xOfBar(7));
  });

  it('time inside the first bucket maps to the first bar', () => {
    const { chart, series } = makeEnv(makeBars(20));
    expect(xFor(T0 + 600, chart, series)).toBe(xOfBar(0));
  });

  it('intraday time on daily bars maps to the same day, not the next day', () => {
    const day0 = 1714521600; // 2024-05-01 00:00:00 UTC
    const { chart, series } = makeEnv(makeBars(10, 86400, day0));
    // 2024-05-03 18:00 UTC (14:00 ET) -> the 2024-05-03 daily bar (index 2)
    expect(xFor(day0 + 2 * 86400 + 18 * 3600, chart, series)).toBe(xOfBar(2));
  });

  it('time inside the last bucket maps to the last bar; time before the data is off-screen left', () => {
    const { chart, series } = makeEnv(makeBars(20));
    expect(xFor(T0 + 19 * BAR + 300, chart, series)).toBe(xOfBar(19));
    expect(xFor(T0 - 300, chart, series)).toBe(-10000);
  });

  it('a time inside a data gap stays with the last bar at or before it (the session it was drawn in)', () => {
    // bars 0..4, then a gap (e.g. ETH drawing viewed on an RTH-only chart), then bars resume.
    // t is nearer to the resumed bar, but must not jump forward to it.
    const bars = [...makeBars(5), ...makeBars(5, BAR, T0 + 40 * BAR)];
    const { chart, series } = makeEnv(bars);
    expect(xFor(T0 + 30 * BAR, chart, series)).toBe(xOfBar(4));
  });
});
