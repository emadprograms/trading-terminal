import { useEffect } from 'react';
import type { IPriceLine, ISeriesApi } from 'lightweight-charts';
import type { PriorDay } from '../../lib/priorDay';

/** Grey-blue dotted lines, so they don't look like his orange levels or the red/green trade lines. */
export const PRIOR_DAY_LINE_COLOR = 'rgba(138, 147, 166, 0.85)';
const DOTTED = 1;

export const PRIOR_DAY_TITLES = { high: 'Yest. high', low: 'Yest. low', close: 'Yest. close' } as const;

/**
 * Draws yesterday's high, low and close across the chart, each with its price on the axis.
 * Lines are removed when `prior` is null (switched off, or not loaded yet).
 */
export function usePriorDayLines(
  priceSeriesRef: React.MutableRefObject<ISeriesApi<'Candlestick'> | null>,
  prior: PriorDay | null,
  isReady: boolean,
  /** Changes when the chart builds a new price series (lines belong to the old one). */
  seriesVersion = 0,
) {
  const high = prior?.high;
  const low = prior?.low;
  const close = prior?.close;

  useEffect(() => {
    const series = priceSeriesRef.current;
    if (!series || !isReady || high === undefined || low === undefined || close === undefined) return;
    const lines: IPriceLine[] = (
      [[high, PRIOR_DAY_TITLES.high], [low, PRIOR_DAY_TITLES.low], [close, PRIOR_DAY_TITLES.close]] as const
    ).map(([price, title]) =>
      series.createPriceLine({
        price,
        color: PRIOR_DAY_LINE_COLOR,
        lineWidth: 1,
        lineStyle: DOTTED,
        axisLabelVisible: true,
        title,
      }),
    );
    return () => {
      for (const line of lines) {
        try {
          series.removePriceLine(line);
        } catch {
          // series already destroyed
        }
      }
    };
  }, [priceSeriesRef, isReady, seriesVersion, high, low, close]);
}
