import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useChartViewport } from '../../src/hooks/chart/useChartViewport';
import { createRightOffsetKeeper, createZoomKeeper, isUsableRange, maxRightOffset, rightOffsetFor } from '../../src/lib/chartZoom';

/**
 * A small model of lightweight-charts' time scale, close enough to reproduce the
 * "only the last two candles after a reload" bug:
 *  - bar spacing is capped at half the width (so the tightest zoom shows 2 bars)
 *    and never below 0.5;
 *  - the right offset is capped at the width in bars minus 2 (minus the bar count
 *    when there are fewer), so at width 0 the last two bars are past the right edge;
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
    this.rightOffset = Math.min(this.rightOffset, this.width / this.barSpacing - Math.min(2, this.barCount));
  }

  private get baseIndex() {
    return this.barCount - 1;
  }

  getVisibleLogicalRange() {
    if (this.barCount === 0) return null;
    const to = this.rightOffset + this.baseIndex;
    return { from: to - this.width / this.barSpacing + 1, to };
  }

  /** series.setData with older bars added on the left: the library keeps the right offset. */
  prependBars(count: number) {
    this.barCount += count;
  }

  /** series.setData with more bars on the right. */
  setBars(count: number) {
    const added = count - this.barCount;
    if (added > 0 && this.width / this.barSpacing >= 1) this.rightOffset -= added;
    this.barCount = count;
    this.clamp();
  }

  setVisibleLogicalRange(range: { from: number; to: number }) {
    this.queue.push(() => {
      this.barSpacing = this.width / (range.to - range.from + 1);
      this.clamp();
      this.rightOffset = range.to - this.baseIndex;
      this.clamp();
    });
  }

  scrollToPosition(position: number) {
    this.queue.push(() => {
      this.rightOffset = position;
      this.clamp();
    });
  }

  /** The current right offset, as timeScale().scrollPosition() reports it. */
  scrollPosition() {
    return this.rightOffset;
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

  /** Candles actually on screen (the view can run past the last bar). */
  get candlesInView() {
    const range = this.getVisibleLogicalRange();
    if (!range) return 0;
    return Math.max(0, Math.floor(Math.min(range.to, this.baseIndex)) - Math.ceil(Math.max(range.from, 0)) + 1);
  }

  get lastBarVisible() {
    const range = this.getVisibleLogicalRange()!;
    return range.from <= this.baseIndex && this.baseIndex <= range.to;
  }
}

function setup(ts: FakeTimeScale, pendingHistoryPrependRef: { current: any } = { current: null }) {
  const chart = { timeScale: () => ts };
  const series = {};
  const { result } = renderHook(() =>
    useChartViewport({
      chartRef: { current: chart as any },
      priceSeriesRef: { current: series as any },
      pendingHistoryPrependRef,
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

  it('stays on the latest candles when the history lands after the first live candles', () => {
    // On a reload a live tick can draw the first candles before the history arrives.
    const ts = new FakeTimeScale(410);
    ts.barCount = 2;
    const { syncViewport } = setup(ts);
    syncViewport(false, bars(2), 0);
    ts.flush();
    expect(ts.rightOffset).toBe(15);

    // The history lands: 1008 older candles, all on the left.
    const rangeBefore = ts.getVisibleLogicalRange();
    ts.prependBars(1008);
    syncViewport(true, bars(1010), 2, rangeBefore);
    ts.flush();

    // Not pushed far past the last candle, where the chart stops with two in view.
    expect(ts.rightOffset).toBe(15);
    expect(ts.candlesInView).toBeGreaterThan(50);
    expect(ts.barSpacing).toBe(6);
  });

  it('leaves a scrolled-back view where it was when older candles land on the left', () => {
    const ts = new FakeTimeScale(800);
    ts.barCount = 1000;
    ts.rightOffset = -499; // right edge on candle 500
    const { syncViewport } = setup(ts);
    const rangeBefore = ts.getVisibleLogicalRange();

    ts.prependBars(500);
    syncViewport(true, bars(1500), 1000, rangeBefore);
    ts.flush();

    // Same candles: every logical index moved by the 500 added on the left.
    expect(ts.getVisibleLogicalRange()!.to).toBeCloseTo(rangeBefore!.to + 500);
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

/** Mirrors the ResizeObserver handler in useChartInit. */
function resizeWithKeepers(
  ts: FakeTimeScale,
  keeper: ReturnType<typeof createZoomKeeper>,
  width: number,
  offsetKeeper = createRightOffsetKeeper(),
) {
  keeper.beforeResize(ts.width, ts.barSpacing);
  offsetKeeper.beforeResize(ts.width, ts.barSpacing, ts.scrollPosition(), ts.barCount);
  ts.resize(width);
  const restore = keeper.afterResize(width, ts.barSpacing);
  if (restore !== null) ts.applyOptions({ barSpacing: restore });
  const offset = offsetKeeper.afterResize(width, restore ?? ts.barSpacing, ts.scrollPosition(), ts.barCount);
  if (offset !== null) ts.scrollToPosition(offset);
  ts.flush();
}
const resizeWithKeeper = resizeWithKeepers;

describe('latest candle after a pane is squeezed and grows back', () => {
  it('shows the latest candles when the data lands while the pane is 0 wide', () => {
    // A 100px-wide window: the chart panes are 0 wide when the candles arrive.
    const ts = new FakeTimeScale(0);
    const { syncViewport } = setup(ts);
    const zoom = createZoomKeeper();
    const offset = createRightOffsetKeeper();

    ts.setBars(235);
    syncViewport(false, bars(235), 0);
    ts.flush();
    expect(ts.rightOffset).toBe(-2); // the library's cap at width 0: last two bars off screen

    resizeWithKeepers(ts, zoom, 537, offset);

    expect(ts.lastBarVisible).toBe(true);
    expect(ts.rightOffset).toBe(15);
    expect(ts.barSpacing).toBe(6);
  });

  it('gives back the gap after the latest candle when a divider is dragged nearly shut and reopened', () => {
    const ts = new FakeTimeScale(800);
    ts.barCount = 1000;
    const zoom = createZoomKeeper();
    const offset = createRightOffsetKeeper();

    resizeWithKeepers(ts, zoom, 10, offset);
    expect(ts.rightOffset).toBe(0);
    resizeWithKeepers(ts, zoom, 900, offset);

    expect(ts.rightOffset).toBe(15);
    expect(ts.barSpacing).toBe(6);
  });

  it('keeps the zoom and the latest candles when older candles load while a squeezed pane widens', () => {
    // Loaded in a 2px pane: the chart caps the spacing at 1px.
    const ts = new FakeTimeScale(2);
    ts.barCount = 234;
    const pending = { current: null as any };
    const { syncViewport } = setup(ts, pending);
    const zoom = createZoomKeeper();
    const offset = createRightOffsetKeeper();

    // The pane widens. In the frame where the new width lands, the spacing is still
    // 1px, so the view spans ~548 bars, reaches the first bar and starts a history
    // load, which saves that view. Then the restored zoom and gap are applied.
    resizeWithKeepers(ts, zoom, 548, offset);
    const to = 233 - 2;
    // Its first candle is the old first one: index 500 once 500 older ones are added.
    pending.current = { oldFirstTime: bars(734)[500].time, oldLogicalRange: { from: to - 548 + 1, to } };
    expect(ts.barSpacing).toBe(6);

    // 500 older candles arrive.
    ts.prependBars(500);
    syncViewport(true, bars(734), 234);
    ts.flush();

    expect(ts.barSpacing).toBe(6);
    expect(ts.rightOffset).toBe(15);
    expect(ts.lastBarVisible).toBe(true);
    expect(pending.current).toBeNull();
  });

  it('keeps the same candles in view when older candles load after scrolling back', () => {
    const ts = new FakeTimeScale(800);
    ts.barCount = 1000;
    ts.rightOffset = -900; // scrolled back near the first bar: a history load starts
    const pending = { current: null as any };
    const { syncViewport } = setup(ts, pending);
    const before = ts.getVisibleLogicalRange()!;
    pending.current = { oldFirstTime: bars(1500)[500].time, oldLogicalRange: before };

    ts.prependBars(500);
    syncViewport(true, bars(1500), 1000);
    ts.flush();

    // Same candles: every logical index moved by the 500 added on the left.
    expect(ts.getVisibleLogicalRange()!.from).toBeCloseTo(before.from + 500);
    expect(ts.getVisibleLogicalRange()!.to).toBeCloseTo(before.to + 500);
    expect(ts.barSpacing).toBeCloseTo(6);
  });

  it('keeps a scrolled-back view where it was through a squeeze', () => {
    const ts = new FakeTimeScale(800);
    ts.barCount = 1000;
    ts.rightOffset = -300;
    const zoom = createZoomKeeper();
    const offset = createRightOffsetKeeper();

    resizeWithKeepers(ts, zoom, 10, offset);
    resizeWithKeepers(ts, zoom, 900, offset);

    expect(ts.rightOffset).toBe(-300);
  });

  it('leaves the gap alone when a pane only shrinks a little', () => {
    const ts = new FakeTimeScale(800);
    ts.barCount = 1000;
    ts.rightOffset = 40;
    const zoom = createZoomKeeper();
    const offset = createRightOffsetKeeper();

    resizeWithKeepers(ts, zoom, 700, offset);

    expect(ts.rightOffset).toBe(40);
  });
});

describe('zoom after a pane is squeezed and grows back', () => {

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

  it('knows the largest right offset the library allows', () => {
    expect(maxRightOffset(0, 6, 235)).toBe(-2);
    expect(maxRightOffset(600, 6, 235)).toBe(98);
    expect(maxRightOffset(600, 6, 1)).toBe(99);
  });

  it('turns a right-edge index into a right offset', () => {
    expect(rightOffsetFor(1014, 1000)).toBe(15);
    expect(rightOffsetFor(699, 1000)).toBe(-300);
  });
});
