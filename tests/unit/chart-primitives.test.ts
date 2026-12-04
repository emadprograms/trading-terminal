import { describe, it, expect, vi } from 'vitest';
import { SessionShadingPlugin } from '../../src/lib/SessionShading';
import { VolumeProfilePlugin } from '../../src/lib/VolumeProfilePlugin';
import { HorizontalRayPlugin } from '../../src/lib/HorizontalRayPlugin';
import { RectanglePlugin } from '../../src/lib/RectanglePlugin';
import { BoundaryLinePlugin } from '../../src/lib/BoundaryLinePlugin';
import { BAR, T0, makeBars, makeEnv } from '../helpers/primitive-env';

/**
 * Unit-level repaint contract for the custom series primitives in src/lib.
 *
 * lightweight-charts 4.2 calls `primitive.updateAllViews()` from inside every
 * light/full paint (price-scale recalculation with autoScale on, and
 * recalculateAllPanes on pan/zoom). The `requestUpdate` callback handed to
 * `attached()` schedules another FULL paint on the next animation frame.
 * Calling it from `updateAllViews()` therefore re-arms a paint from inside a
 * paint: an endless 60fps repaint loop.
 *
 * Contract: `updateAllViews()` may only invalidate local view caches;
 * `requestUpdate` is called from state setters and once on attach.
 * The real-LWC end-to-end check lives in
 * tests/integration/chart-primitives-repaint.test.ts.
 */

type AnyPlugin = {
  attached: (p: any) => void;
  detached: () => void;
  updateAllViews: () => void;
};

interface PluginCase {
  name: string;
  make: () => AnyPlugin;
  setters: Array<[string, (p: any) => void]>;
}

const cases: PluginCase[] = [
  {
    name: 'SessionShadingPlugin',
    make: () => new SessionShadingPlugin('15min', true),
    setters: [['setConfig', (p) => p.setConfig('5min', true)]],
  },
  {
    name: 'VolumeProfilePlugin',
    make: () => new VolumeProfilePlugin(),
    setters: [
      ['setData', (p) => p.setData(makeBars(10))],
      ['setEnabled', (p) => p.setEnabled(true)],
    ],
  },
  {
    name: 'HorizontalRayPlugin',
    make: () => new HorizontalRayPlugin(),
    setters: [['setRays', (p) => p.setRays([{ price: 151, time: T0 }])]],
  },
  {
    name: 'RectanglePlugin',
    make: () => new RectanglePlugin(),
    setters: [
      ['setRects', (p) => p.setRects([{ p1: { price: 150, time: T0 }, p2: { price: 152, time: T0 + BAR } }])],
    ],
  },
  {
    name: 'BoundaryLinePlugin',
    make: () => new BoundaryLinePlugin(null),
    setters: [['setBoundaryTime', (p) => p.setBoundaryTime('2024-05-01 14:00:00')]],
  },
];

describe.each(cases)('$name repaint contract', ({ make, setters }) => {
  function attach() {
    const { chart, series } = makeEnv(makeBars(20));
    const plugin = make();
    const requestUpdate = vi.fn();
    plugin.attached({ chart, series, requestUpdate });
    return { plugin, requestUpdate };
  }

  it('updateAllViews() never calls requestUpdate (no repaint-from-paint loop)', () => {
    const { plugin, requestUpdate } = attach();
    requestUpdate.mockClear();

    // LWC calls updateAllViews several times per paint, every paint.
    for (let i = 0; i < 5; i++) plugin.updateAllViews();

    expect(requestUpdate).not.toHaveBeenCalled();
  });

  it.each(setters)('%s() requests a repaint', (_name, callSetter) => {
    const { plugin, requestUpdate } = attach();
    requestUpdate.mockClear();

    callSetter(plugin);

    expect(requestUpdate).toHaveBeenCalled();
  });

  it('attached() requests one repaint so the primitive is drawn without waiting for another paint', () => {
    // LWC's attachPrimitive does not invalidate the chart by itself.
    const { requestUpdate } = attach();
    expect(requestUpdate).toHaveBeenCalledTimes(1);
  });

  it('after detached(), setters no longer invalidate the chart it was attached to', () => {
    const { plugin, requestUpdate } = attach();
    plugin.detached();
    requestUpdate.mockClear();

    for (const [, callSetter] of setters) callSetter(plugin);

    expect(requestUpdate).not.toHaveBeenCalled();
  });
});

describe('SessionShadingPlugin view cache', () => {
  it('updateAllViews() still invalidates the shading cache (it is the only data-changed signal)', () => {
    const { env, chart, series } = makeEnv(makeBars(40), { from: 0, to: 39 });
    const plugin = new SessionShadingPlugin('15min', true);
    plugin.attached({ chart, series, requestUpdate: vi.fn() });

    const before = plugin._getViewData();
    expect(before?.bars.length).toBeGreaterThan(0);

    // Same visible range, different data (e.g. ticker switch with the same bar count).
    env.bars = makeBars(40, BAR, T0 + 6 * 3600);
    plugin.updateAllViews();

    const after = plugin._getViewData();
    expect(after).not.toBe(before);
    expect(after?.bars[0].time).toBe(T0 + 6 * 3600);
  });
});
