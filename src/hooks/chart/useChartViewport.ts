import { useRef, useCallback } from 'react';
import { IChartApi, ISeriesApi } from 'lightweight-charts';
import type { HistoryPrependState } from '../../types';
import { parseBarTimeSec } from '../../lib/live-bars';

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

    if (isSameContext && oldLogicalRange) {
      const wasAtEnd = oldLogicalRange.to >= previousCount - 0.5;

      if (pendingHistoryPrependRef.current) {
        // Priority 1: Prepend History
        const { oldFirstTime, oldLogicalRange: prependRange } = pendingHistoryPrependRef.current;

        if (oldFirstTime === null) {
          pendingHistoryPrependRef.current = null;
          ts.setVisibleLogicalRange(oldLogicalRange);
          lastDataCountRef.current = bars.length;
          return;
        }

        const newFirstIndex = indexOfTime(oldFirstTime);

        if (newFirstIndex > 0 && prependRange) {
            ts.setVisibleLogicalRange({
                from: prependRange.from + newFirstIndex,
                to: prependRange.to + newFirstIndex
            });
        } else {
            ts.setVisibleLogicalRange(oldLogicalRange);
        }
        pendingHistoryPrependRef.current = null;
      } else if (wasAtEnd) {
        // Priority 2: Manual Shift (End-of-chart)
        const shift = bars.length - previousCount;
        if (shift > 0) {
          ts.setVisibleLogicalRange({
            from: oldLogicalRange.from + shift,
            to: oldLogicalRange.to + shift
          });
        } else {
          ts.setVisibleLogicalRange(oldLogicalRange);
        }
      } else {
        ts.setVisibleLogicalRange(oldLogicalRange);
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
