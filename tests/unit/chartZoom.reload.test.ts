import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useChartViewport } from '../../src/hooks/chart/useChartViewport';
import { createZoomKeeper, isUsableRange, rightOffsetFor } from '../../src/lib/chartZoom';

/**
 * A small model of lightweight-charts' time scale, close enough to reproduce the
 * "only the last two candles after a reload" bug:
 *  - bar spacing is capped at half the width (so the tightest zoom shows 2 bars)
 *    and never below 0.5;
 *  - the visible range is derived from width, bar spacing and right offset;
 *  - new bars added on the right keep the same logical range on screen
 *    (shiftVisibleRangeOnNewBar: false), unless the pane has zero width;
 *  - setVisibleLogicalRange / scrollToPosition / applyOptions are queued and run
 *    on the next frame, after a pending resize has set the new width.
 */
class FakeTimeScale {
  width: number;
  barSpacing: number;
  rightOffset = 15;
  barCount = 0;
  private pendingWidth: number | null = null;
  private queue: Array<() => void> = [];

  constructor(width: number, barSpacing = 6) {
    this.width = width;
    this.barSpacing = barSpacing;
    this.clamp();
  }

  private clamp() {
    this.barSpacing = Math.max(0.5, Math.min(this.barSpacing, this.width * 0.5));
  }

  private get baseIndex() {
    return this.barCount - 1;
  }

  getVisibleLogicalRange() {
    if (this.barCount === 0) return null;
    const to = this.rightOffset + this.baseIndex;
    return { from: to - this.width / this.barSpacing + 1, to };
  }

  /** series.setData with more bars on the right. */
  setBars(count: number) {
    const added = count - this.barCount;
    if (added > 0 && this.width / this.barSpacing >= 1) this.rightOffset -= added;
    this.barCount = count;
  }

  setVisibleLogicalRange(range: { from: number; to: number }) {
    this.queue.push(() => {
      this.barSpacing = this.width / (range.to - range.from + 1);
      this.clamp();
      this.rightOffset = range.to - this.baseIndex;
    });
  }

  scrollToPosition(position: number) {
    this.queue.push(() => {
      this.rightOffset = position;
    });
  }

  applyOptions(opts: { barSpacing?: number }) {
    this.queue.push(() => {
      if (opts.barSpacing !== undefined) {
        this.barSpacing = opts.barSpacing;
        this.clamp();
      }
    });
  }

  /** The option value, as lightweight-charts reports it (not the current offset). */
  options() {
    return { barSpacing: this.barSpacing, rightOffset: 15 };
  }

  /** chart.applyOptions({ width }): lands on the next frame. */
  resize(width: number) {
    this.pendingWidth = width;
  }

  /** Next animation frame: size first, then queued view changes. */
  flush() {
    if (this.pendingWidth !== null) {
      this.width = this.pendingWidth;
      this.pendingWidth = null;
      this.clamp();
    }
    const work = this.queue;
    this.queue = [];
    work.forEach(fn => fn());
  }

  get visibleBars() {
    return this.width / this.barSpacing;
  }

  get lastBarVisible() {
    const range = this.getVisibleLogicalRange()!;
    return range.from <= this.baseIndex && this.baseIndex <= range.to;
  }
}

function setup(ts: FakeTimeScale) {
  const chart = { timeScale: () => ts };
  const series = {};
  const { result } = renderHook(() =>
    useChartViewport({
      chartRef: { current: chart as any },
      priceSeriesRef: { current: series as any },
      pendingHistoryPrependRef: { current: null },
    }),
  );
  return result.current;
}

const bars = (n: number) => Array.from({ length: n }, (_, i) => ({ time: 1_700_000_000 + i * 60 }));

describe('chart view after a page reload', () => {
  it('does not zoom to two candles when the data lands while the pane is still a few pixels wide', () => {
    // Pane is 12px wide while the layout settles; the cached candles are already on it.
    const ts = new FakeTimeScale(12);
    ts.barCount = 1000;
    const { syncViewport } = setup(ts);

    // The fresh candles arrive, and the pane gets its real width in the same frame.
    ts.setBars(1010);
    syncViewport(true, bars(1010), 1000);
    ts.resize(800);
    ts.flush();

    expect(ts.visibleBars).toBeGreaterThan(50);
    expect(ts.lastBarVisible).toBe(true);
  });

  it('does not stretch a narrow-pane view across the full chart width', () => {
    // 30px pane: about five candles fit while the layout settles.
    const ts = new FakeTimeScale(30);
    ts.barCount = 1000;
    const { syncViewport } = setup(ts);

    ts.setBars(1010);
    syncViewport(true, bars(1010), 1000);
    ts.resize(800);
    ts.flush();

    // The zoom (bar spacing) is kept, so the wide pane shows many candles, not five.
    expect(ts.barSpacing).toBe(6);
    expect(ts.visibleBars).toBeGreaterThan(100);
    expect(ts.lastBarVisible).toBe(true);
  });

  it('keeps the gap after the latest candle when following the live edge', () => {
    const ts = new FakeTimeScale(800);
    ts.barCount = 1000;
    const { syncViewport } = setup(ts);

    ts.setBars(1005);
    syncViewport(true, bars(1005), 1000);
    ts.flush();

    expect(ts.rightOffset).toBeCloseTo(15);
    expect(ts.barSpacing).toBeCloseTo(6);
  });

  it('keeps the same candles in view when scrolled back', () => {
    const ts = new FakeTimeScale(800);
    ts.barCount = 1000;
    ts.rightOffset = -300; // right edge at index 699
    const { syncViewport } = setup(ts);

    ts.setBars(1005);
    syncViewport(true, bars(1005), 1000);
    ts.flush();

    expect(ts.getVisibleLogicalRange()!.to).toBeCloseTo(699);
    expect(ts.barSpacing).toBeCloseTo(6);
  });
});

describe('zoom after a pane is squeezed and grows back', () => {
  /** Mirrors the ResizeObserver handler in useChartInit. */
  function resizeWithKeeper(ts: FakeTimeScale, keeper: ReturnType<typeof createZoomKeeper>, width: number) {
    keeper.beforeResize(ts.width, ts.barSpacing);
    ts.resize(width);
    const restore = keeper.afterResize(width, ts.barSpacing);
    if (restore !== null) ts.applyOptions({ barSpacing: restore });
    ts.flush();
  }

  it('gives back the normal zoom when the chart was created in a 4px pane', () => {
    const ts = new FakeTimeScale(4); // spacing capped to 2px by the tiny width
    ts.barCount = 1000;
    const keeper = createZoomKeeper();

    resizeWithKeeper(ts, keeper, 800);

    expect(ts.barSpacing).toBe(6);
  });

  it('gives back a zoom the user chose after a divider is dragged nearly shut and reopened', () => {
    const ts = new FakeTimeScale(800, 14);
    ts.barCount = 1000;
    const keeper = createZoomKeeper();

    resizeWithKeeper(ts, keeper, 10);
    expect(ts.barSpacing).toBe(5);
    resizeWithKeeper(ts, keeper, 900);

    expect(ts.barSpacing).toBe(14);
  });

  it('leaves a zoomed-out view alone when nothing squeezed it', () => {
    const ts = new FakeTimeScale(800, 2);
    ts.barCount = 1000;
    const keeper = createZoomKeeper();

    resizeWithKeeper(ts, keeper, 1200);

    expect(ts.barSpacing).toBe(2);
  });
});

describe('chartZoom helpers', () => {
  it('treats a range under three bars wide as not laid out', () => {
    expect(isUsableRange(null)).toBe(false);
    expect(isUsableRange({ from: 10, to: 11 })).toBe(false);
    expect(isUsableRange({ from: 11, to: 10 })).toBe(false); // zero-width pane
    expect(isUsableRange({ from: 0, to: 100 })).toBe(true);
  });

  it('turns a right-edge index into a right offset', () => {
    expect(rightOffsetFor(1014, 1000)).toBe(15);
    expect(rightOffsetFor(699, 1000)).toBe(-300);
  });
});
