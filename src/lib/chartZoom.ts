/**
 * Zoom (bar spacing) helpers for lightweight-charts.
 *
 * lightweight-charts never lets a bar be wider than half the chart, so the
 * tightest possible zoom shows 2 bars. Two things push a chart there by accident
 * while a page loads, because a chart pane can be only a few pixels wide for a
 * moment before the layout settles:
 *
 *  1. A view read as a logical range while the pane is tiny spans only ~2 bars.
 *     Re-applying that range with setVisibleLogicalRange once the pane has its
 *     real width makes each of those bars half the chart wide.
 *  2. Squeezing the pane itself clamps the bar spacing to half its width, and the
 *     library does not give the old spacing back when the pane grows again.
 *  3. Squeezing the pane also caps the right offset (the gap after the last
 *     bar) at the pane's width in bars minus 2: at width 0 the last two bars sit
 *     past the right edge, and they stay there when the pane grows again.
 *
 * So views are restored by right offset (which keeps the zoom), and a resize
 * gives back the spacing and the right offset a squeeze took away.
 */

/** Bar spacing lightweight-charts starts with when none is configured. */
export const DEFAULT_BAR_SPACING = 6;

/** A visible range narrower than this many bars was read from a pane that was not laid out yet. */
const MIN_USABLE_RANGE_BARS = 3;

export interface LogicalRangeLike {
  from: number;
  to: number;
}

/** True when a range read from the chart describes a real, laid-out view. */
export function isUsableRange(range: LogicalRangeLike | null | undefined): range is LogicalRangeLike {
  return !!range &&
    Number.isFinite(range.from) &&
    Number.isFinite(range.to) &&
    range.to - range.from >= MIN_USABLE_RANGE_BARS;
}

/**
 * Right offset (in bars, past the last bar) that puts the view's right edge at
 * logical index `to`. Passing it to scrollToPosition moves the view without
 * touching the zoom.
 */
export function rightOffsetFor(to: number, barCount: number): number {
  return to - (barCount - 1);
}

/**
 * Remembers the bar spacing a chart had while it was wide enough to show it,
 * so a resize can give back what squeezing the pane took away.
 *
 * Call `beforeResize` with the chart's current width and bar spacing before the
 * new size is applied, and `afterResize` with the new width and bar spacing
 * after it. `afterResize` returns the spacing to restore, or null to leave it.
 */
export function createZoomKeeper(initialSpacing: number = DEFAULT_BAR_SPACING) {
  let intended = initialSpacing;
  return {
    beforeResize(width: number, spacing: number) {
      // Only trust a spacing the width did not cap (the cap is half the width).
      if (width > 0 && Number.isFinite(spacing) && spacing > 0 && spacing < width * 0.5 - 0.01) {
        intended = spacing;
      }
    },
    afterResize(width: number, spacing: number): number | null {
      if (!(width > 0) || !Number.isFinite(spacing)) return null;
      const target = Math.min(intended, width * 0.5);
      return spacing < target - 0.01 ? target : null;
    },
    get intended() {
      return intended;
    },
  };
}

/** Empty bars kept after the last bar at the live edge (the chart's rightOffset option). */
export const LIVE_EDGE_RIGHT_OFFSET = 15;

/** Bars lightweight-charts always keeps in view; it limits the right offset to leave them. */
const MIN_VISIBLE_BARS = 2;

/**
 * Largest right offset lightweight-charts allows: the chart's width in bars, minus
 * the bars it keeps in view. At width 0 that is -2, which pushes the last two bars
 * off the right edge.
 */
export function maxRightOffset(width: number, spacing: number, barCount: number): number {
  return width / spacing - Math.min(MIN_VISIBLE_BARS, barCount);
}

/**
 * Remembers the right offset (the gap after the last bar) a chart had while it
 * was wide enough to show it, so a resize can give back what squeezing the pane
 * took away. Same calls as createZoomKeeper, plus the current right offset and
 * bar count. `afterResize` returns the offset to scroll to, or null to leave it.
 *
 * `initialOffset` is the gap wanted before any resize has seen an uncapped one:
 * a chart whose data arrives while its pane is 0 wide asks for the live edge,
 * which the library caps to -2 until the pane has a width.
 */
export function createRightOffsetKeeper(initialOffset: number = LIVE_EDGE_RIGHT_OFFSET) {
  let intended = initialOffset;
  return {
    beforeResize(width: number, spacing: number, offset: number, barCount: number) {
      if (!(spacing > 0) || !Number.isFinite(offset) || !Number.isFinite(width)) return;
      // Only trust an offset the width did not cap.
      if (offset < maxRightOffset(width, spacing, barCount) - 0.01) intended = offset;
    },
    afterResize(width: number, spacing: number, offset: number, barCount: number): number | null {
      if (!(width > 0) || !(spacing > 0) || !Number.isFinite(offset)) return null;
      const target = Math.min(intended, maxRightOffset(width, spacing, barCount));
      return offset < target - 0.01 ? target : null;
    },
    get intended() {
      return intended;
    },
  };
}
