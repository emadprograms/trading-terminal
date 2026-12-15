import { useRef, useCallback } from 'react';
import { IChartApi, ISeriesApi } from 'lightweight-charts';
import type { HistoryPrependState } from '../../types';
import { isUsableRange, rightOffsetFor, type LogicalRangeLike } from '../../lib/chartZoom';

interface UseChartViewportParams {
  chartRef: React.MutableRefObject<IChartApi | null>;
  priceSeriesRef: React.MutableRefObject<ISeriesApi<'Candlestick'> | null>;
  pendingHistoryPrependRef: React.MutableRefObject<HistoryPrependState | null>;
}

export function useChartViewport({
  chartRef,
  priceSeriesRef,
  pendingHistoryPrependRef,
}: UseChartViewportParams) {
  const lastDataCountRef = useRef(0);

  const scrollToRealTime = useCallback(() => {
    if (chartRef.current) {
      const ts = chartRef.current.timeScale();
      const rightOffset = typeof ts.options === 'function' ? ts.options().rightOffset || 15 : 15;
      ts.scrollToPosition(rightOffset, false);
    }
  }, [chartRef]);

  const resetView = useCallback(() => {
    if (chartRef.current) {
      const ts = chartRef.current.timeScale();
      const rightOffset = typeof ts.options === 'function' ? ts.options().rightOffset || 15 : 15;
      ts.scrollToPosition(rightOffset, false);
      chartRef.current.priceScale('right').applyOptions({ autoScale: true });
    }
  }, [chartRef]);

  /**
   * Restores/adjusts the visible range after a setData.
   * @param bars       the bars just written to the series (unix-second times, incl. live bars)
   * @param prevCount  number of bars the series held before the setData (defaults to the last call's count)
   * @param rangeBefore the visible logical range read just before the setData. Pass it: read
   *                   after the setData, the range has already moved by any bars added on the
   *                   left, so the old bar count no longer says where the view was. Without
   *                   it the range is read now (only right for bars added on the right).
   */
  const syncViewport = useCallback((
    isSameContext: boolean,
    bars: ReadonlyArray<{ time: unknown }>,
    prevCount?: number,
    rangeBefore?: LogicalRangeLike | null,
  ) => {
    if (!chartRef.current || !priceSeriesRef.current || bars.length === 0) return;

    const previousCount = prevCount ?? lastDataCountRef.current;
    const ts = chartRef.current.timeScale();
    const oldLogicalRange = rangeBefore === undefined ? ts.getVisibleLogicalRange() : rangeBefore;

    // Keep the zoom and move the view so its right edge sits at logical index `to`.
    // Never re-apply the range itself: the pane may have been a few pixels wide
    // when it was read (layout still settling on load), and setVisibleLogicalRange
    // would then stretch those ~2 bars across the full-width chart.
    const keepZoomWithRightEdgeAt = (to: number) => {
      ts.scrollToPosition(rightOffsetFor(to, bars.length), false);
    };

    if (pendingHistoryPrependRef.current) {
        // Priority 1: older bars were added on the left. lightweight-charts keeps
        // the gap after the last bar when bars are added on the left, so the same
        // bars are still in view at the current zoom: leave the view alone.
        // Re-applying the range read when the load started would bring back a
        // stale view: the pane may have been squeezed then (a 2px pane widening
        // reads ~500 bars at 1px spacing, which is what starts the load), or the
        // user may have scrolled while the bars were loading.
        pendingHistoryPrependRef.current = null;
    } else if (isSameContext && isUsableRange(oldLogicalRange)) {
      const wasAtEnd = oldLogicalRange.to >= previousCount - 0.5;
      if (wasAtEnd) {
        // Priority 2: following the latest bar: keep the same gap after it. With the
        // range from before the setData this holds wherever the new bars went: on the
        // right (live), or on the left (a reload whose first live candles drew before
        // the history arrived), where a range read afterwards would already include
        // them and push the view far past the last bar (the chart then stops at its
        // limit, showing only the last two candles).
        keepZoomWithRightEdgeAt(oldLogicalRange.to + (bars.length - previousCount));
      }
      // Scrolled back: the chart keeps the same bars in view by itself.
    } else {
        const rightOffset = typeof ts.options === 'function' ? ts.options().rightOffset || 15 : 15;
        ts.scrollToPosition(rightOffset, false);
    }

    lastDataCountRef.current = bars.length;
  }, [chartRef, priceSeriesRef, pendingHistoryPrependRef]);

  return {
    syncViewport,
    scrollToRealTime,
    resetView,
  };
}
