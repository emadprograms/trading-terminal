import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { createChart, type IChartApi, type Time } from 'lightweight-charts';
import { SessionShadingPlugin } from '../../src/lib/SessionShading';
import { VolumeProfilePlugin } from '../../src/lib/VolumeProfilePlugin';
import { HorizontalRayPlugin } from '../../src/lib/HorizontalRayPlugin';
import { RectanglePlugin } from '../../src/lib/RectanglePlugin';
import { BoundaryLinePlugin } from '../../src/lib/BoundaryLinePlugin';

/**
 * Headless check against the REAL lightweight-charts 4.2 render loop.
 *
 * jsdom has no canvas, so getContext() returns a permissive no-op 2D context.
 * Drawing is a no-op, but LWC's invalidation -> requestAnimationFrame -> paint
 * -> price-scale recalculation -> series.updateAllViews -> primitive.updateAllViews
 * chain runs for real. A primitive that calls requestUpdate() from
 * updateAllViews() keeps that chain alive forever (one full repaint per frame);
 * a correct one lets the chart go idle.
 */

function noopContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const state: Record<string | symbol, unknown> = { canvas };
  return new Proxy(state, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'measureText') return () => ({ width: 6, actualBoundingBoxAscent: 6, actualBoundingBoxDescent: 2 });
      if (prop === 'createLinearGradient') return () => ({ addColorStop: () => {} });
      return () => {};
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const T0 = 1714570200; // 2024-05-01 13:30 UTC (09:30 ET)
const BAR = 900;
const bars = Array.from({ length: 120 }, (_, i) => ({
  time: (T0 + i * BAR) as Time,
  open: 150 + (i % 9),
  high: 153 + (i % 9),
  low: 148 + (i % 9),
  close: 151 + (i % 9),
  volume: 1000 + (i % 4) * 250,
}));

const FRAME_MS = 16;
const advanceFrames = (n: number) => {
  for (let i = 0; i < n; i++) vi.advanceTimersByTime(FRAME_MS);
};

describe('chart overlay primitives on a real lightweight-charts instance', () => {
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  let chart: IChartApi | null = null;
  let host: HTMLDivElement | null = null;

  beforeAll(() => {
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      return noopContext(this);
    } as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterAll(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext;
  });

  afterEach(() => {
    chart?.remove();
    chart = null;
    host?.remove();
    host = null;
    // Restore spies (incl. the one wrapping the faked requestAnimationFrame) before
    // uninstalling fake timers, otherwise the next test's fake rAF is never hooked up.
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function buildChart() {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
    host = document.createElement('div');
    document.body.appendChild(host);
    chart = createChart(host, { width: 900, height: 500 });
    const series = chart.addCandlestickSeries();
    series.setData(bars.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
    chart.priceScale('right').applyOptions({ autoScale: true });

    const shading = new SessionShadingPlugin('15min', true);
    const vp = new VolumeProfilePlugin();
    const ray = new HorizontalRayPlugin();
    const rect = new RectanglePlugin();
    const boundary = new BoundaryLinePlugin(null);
    const plugins = { shading, vp, ray, rect, boundary };
    Object.values(plugins).forEach((p) => series.attachPrimitive(p));

    shading.setConfig('15min', true);
    vp.setData(bars);
    vp.setEnabled(true);
    ray.setRays([{ price: 152, time: (T0 + 10 * BAR + 120) as Time }]);
    rect.setRects([{ p1: { price: 149, time: (T0 + 20 * BAR) as Time }, p2: { price: 155, time: (T0 + 30 * BAR) as Time } }]);
    boundary.setBoundaryTime('2024-05-01 20:00:00');

    const spies = Object.fromEntries(
      Object.entries(plugins).map(([name, p]) => [name, vi.spyOn(p, 'updateAllViews')]),
    ) as Record<keyof typeof plugins, ReturnType<typeof vi.spyOn>>;
    return { series, plugins, spies };
  }

  it('goes idle: no primitive is updated and no frame is scheduled once initial paints settle', () => {
    const { spies } = buildChart();

    advanceFrames(10); // initial invalidations settle
    Object.values(spies).forEach((s) => s.mockClear());
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    advanceFrames(60); // ~1 second of idle chart

    const calls = Object.fromEntries(Object.entries(spies).map(([name, s]) => [name, s.mock.calls.length]));
    expect(calls).toEqual({ shading: 0, vp: 0, ray: 0, rect: 0, boundary: 0 });
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('still repaints on demand: a setter triggers a paint, then the chart goes idle again', () => {
    const { plugins, spies } = buildChart();
    advanceFrames(10);
    Object.values(spies).forEach((s) => s.mockClear());

    plugins.ray.setRays([{ price: 156, time: (T0 + 40 * BAR) as Time }]);
    advanceFrames(2);
    expect(spies.ray.mock.calls.length).toBeGreaterThan(0); // the requested paint happened

    advanceFrames(5);
    Object.values(spies).forEach((s) => s.mockClear());
    advanceFrames(60);
    expect(spies.ray).not.toHaveBeenCalled();
  });

  it('paints a primitive attached to an already-idle chart', () => {
    const { series } = buildChart();
    advanceFrames(10);

    const late = new HorizontalRayPlugin();
    late.setRays([{ price: 151, time: (T0 + 5 * BAR) as Time }]);
    const paneViewsSpy = vi.spyOn(late, 'paneViews');
    series.attachPrimitive(late);
    advanceFrames(3);

    // paneViews() is only queried when LWC actually paints the pane.
    expect(paneViewsSpy).toHaveBeenCalled();
  });
});
