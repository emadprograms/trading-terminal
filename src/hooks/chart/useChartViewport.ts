import { useRef, useCallback } from 'react';
import { IChartApi, ISeriesApi } from 'lightweight-charts';
import type { HistoryPrependState } from '../../types';
import { parseBarTimeSec } from '../../lib/live-bars';
import { isUsableRange, rightOffsetFor } from '../../lib/chartZoom';

interface UseChartViewportParams {
  chartRef: React.MutableRefObject<IChartApi | null>;
  priceSeriesRef: React.MutableRefObject<ISeriesApi<'Candlestick'> | null>;
  pendingHistoryPrependRef: React.MutableRefObject<HistoryPrependState | null>;
}

/** Normalises a prepend anchor to unix seconds (series time). Legacy callers passed API strings. */
function toSeriesTime(time: unknown): number | null {
  if (typeof time === 'number') return time;
  if (typeof time === 'string') {
    const sec = parseBarTimeSec(time);
    return Number.isFinite(sec) ? sec : null;
  }
  return null;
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
   */
  const syncViewport = useCallback((isSameContext: boolean, bars: ReadonlyArray<{ time: unknown }>, prevCount?: number) => {
    if (!chartRef.current || !priceSeriesRef.current || bars.length === 0) return;

    const previousCount = prevCount ?? lastDataCountRef.current;
    const ts = chartRef.current.timeScale();
    const oldLogicalRange = ts.getVisibleLogicalRange();
    // Series times are unix seconds; the prepend anchor is the series' old first time.
    const indexOfTime = (time: unknown) => {
      const target = toSeriesTime(time);
      if (target === null) return -1;
      return bars.findIndex(b => toSeriesTime(b.time) === target);
    };

    // Keep the zoom and move the view so its right edge sits at logical index `to`.
    // Never re-apply the range itself: the pane may have been a few pixels wide
    // when it was read (layout still settling on load), and setVisibleLogicalRange
    // would then stretch those ~2 bars across the full-width chart.
    const keepZoomWithRightEdgeAt = (to: number) => {
      ts.scrollToPosition(rightOffsetFor(to, bars.length), false);
    };

    if (isSameContext && pendingHistoryPrependRef.current) {
        // Priority 1: Prepend History. The range was read when the user scrolled
        // left, so the chart was laid out: shift it by the prepended bars.
        const { oldFirstTime, oldLogicalRange: prependRange } = pendingHistoryPrependRef.current;
        pendingHistoryPrependRef.current = null;

        const newFirstIndex = oldFirstTime === null ? -1 : indexOfTime(oldFirstTime);

        if (newFirstIndex > 0 && prependRange) {
            ts.setVisibleLogicalRange({
                from: prependRange.from + newFirstIndex,
                to: prependRange.to + newFirstIndex
            });
        } else if (isUsableRange(oldLogicalRange)) {
            keepZoomWithRightEdgeAt(oldLogicalRange.to);
        }
    } else if (isSameContext && isUsableRange(oldLogicalRange)) {
      const wasAtEnd = oldLogicalRange.to >= previousCount - 0.5;
      if (wasAtEnd) {
        // Priority 2: following the latest bar: keep the same gap after it.
        keepZoomWithRightEdgeAt(oldLogicalRange.to + (bars.length - previousCount));
      } else {
        // Scrolled back: keep the same bars in view.
        keepZoomWithRightEdgeAt(oldLogicalRange.to);
      }
    } else if (pendingHistoryPrependRef.current) {
        // Handle prepend even if context changed
        const { oldFirstTime, oldLogicalRange: prependRange } = pendingHistoryPrependRef.current;
        const newFirstIndex = indexOfTime(oldFirstTime);

        if (newFirstIndex > 0 && prependRange) {
            ts.setVisibleLogicalRange({
                from: prependRange.from + newFirstIndex,
                to: prependRange.to + newFirstIndex
            });
        }
        pendingHistoryPrependRef.current = null;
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
