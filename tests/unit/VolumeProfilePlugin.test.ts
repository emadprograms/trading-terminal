import { describe, it, expect, vi } from 'vitest';
import { VolumeProfilePlugin, type VPDataBar } from '../../src/lib/VolumeProfilePlugin';
import { makeBars, makeEnv } from '../helpers/primitive-env';

/**
 * Volume-profile bars must stay aligned with prices. The bin VALUES (price
 * levels, volumes, POC) depend only on the bars in the visible range and may be
 * cached; their PIXEL positions depend on the price scale, which can change
 * (auto-scale after a new high, user dragging the price axis) while the visible
 * bar range and width stay the same, so they must be re-projected every render.
 */
describe('VolumeProfilePlugin price alignment', () => {
  function setup(bars = makeBars(60)) {
    const { env, chart, series } = makeEnv(bars, { from: 0, to: bars.length - 1 });
    const plugin = new VolumeProfilePlugin();
    plugin.attached({ chart, series, requestUpdate: vi.fn() });
    plugin.setData(bars);
    plugin.setEnabled(true);
    return { env, plugin, series };
  }

  it('re-projects bins to pixels when the price axis moves but the visible bar range does not', () => {
    const { env, plugin, series } = setup();
    const oldScale = { ...env.priceScale };
    const first = plugin._getViewData();
    expect(first).not.toBeNull();
    const poc1 = first!.bins.find((b) => b.isPOC)!;

    // Auto-scale after a new high / user drags the price axis: same bars, new scale.
    env.priceScale = { top: 260, bottom: 60, height: 400 };
    const second = plugin._getViewData();
    expect(second).not.toBeNull();
    const poc2 = second!.bins.find((b) => b.isPOC)!;

    // The POC bin must stay at the SAME PRICE, i.e. its pixel y must follow the new scale.
    const pocPrice = oldScale.top - (poc1.y / oldScale.height) * (oldScale.top - oldScale.bottom);
    expect(poc2.y).toBeCloseTo(series.priceToCoordinate(pocPrice), 6);
    expect(poc2.y).not.toBeCloseTo(poc1.y, 3);

    // Box height follows the scale too: twice the price span on the same height -> half the pixels.
    expect(second!.boxHeight).toBeCloseTo(first!.boxHeight / 2, 6);
  });

  it('keeps the binned values cached when only the price axis moves (no rescan of bars)', () => {
    const bars = makeBars(60);
    let reads = 0;
    const counted = new Proxy(bars, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads++;
        return Reflect.get(target, prop, receiver);
      },
    });
    const { env, plugin } = setup(counted as VPDataBar[] as typeof bars);

    plugin._getViewData();
    expect(reads).toBeGreaterThan(0);

    reads = 0;
    env.priceScale = { top: 260, bottom: 60, height: 400 };
    plugin._getViewData();
    expect(reads).toBe(0);

    // A different visible bar range must rebin.
    env.range = { from: 10, to: 59 };
    plugin._getViewData();
    expect(reads).toBeGreaterThan(0);
  });

  it('re-bins after setData() even when the visible range is unchanged', () => {
    const { plugin } = setup();
    const first = plugin._getViewData()!;

    const shifted = makeBars(60).map((b) => ({ ...b, open: b.open + 20, high: b.high + 20, low: b.low + 20, close: b.close + 20 }));
    plugin.setData(shifted);
    const second = plugin._getViewData()!;

    const minY = (d: typeof first) => Math.min(...d.bins.map((b) => b.y));
    expect(minY(second)).not.toBeCloseTo(minY(first), 3);
  });

  it('scales bar widths with the current viewport width', () => {
    const { env, plugin } = setup();
    const maxWidth = (d: NonNullable<ReturnType<typeof plugin._getViewData>>) => Math.max(...d.bins.map((b) => b.width));

    const first = plugin._getViewData()!;
    expect(maxWidth(first)).toBeCloseTo(800 * 0.25, 6);

    env.width = 400;
    const second = plugin._getViewData()!;
    expect(maxWidth(second)).toBeCloseTo(400 * 0.25, 6);
  });

  it('returns null while disabled', () => {
    const { plugin } = setup();
    plugin.setEnabled(false);
    expect(plugin._getViewData()).toBeNull();
  });
});
