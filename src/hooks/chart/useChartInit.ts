import { useEffect, useRef } from 'react';
import { createChart, IChartApi, ISeriesApi, Time, TickMarkType } from 'lightweight-charts';
import { priceFormatFor } from '../../lib/pricePrecision';
import { BASE_CHART_OPTIONS, DARK_CANDLE_OPTIONS, DARK_CHART_OPTIONS } from '../../lib/chartTheme';
import { usePricePrecision } from '../usePricePrecision';
import { createRightOffsetKeeper, createZoomKeeper, LIVE_EDGE_RIGHT_OFFSET } from '../../lib/chartZoom';
import type { Timeframe } from '../../types';
import { lastBarIndex, seriesIndexRange } from '../../lib/seriesBars';

interface UseChartInitParams {
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  ticker: string;
  timeframe: Timeframe;
  onViewStateChange: (atEnd: boolean, autoScale: boolean) => void;
}

export function useChartInit({
  chartContainerRef,
  ticker,
  timeframe,
  onViewStateChange,
}: UseChartInitParams) {
  const chartRef = useRef<IChartApi | null>(null);
  const priceSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram'> | null>(null);
  const lastBarSpacingRef = useRef<number | null>(null);

  useEffect(() => {
    if (!chartContainerRef.current) return;

    const chart = createChart(chartContainerRef.current, {
      layout: {
        ...BASE_CHART_OPTIONS.layout,
        ...DARK_CHART_OPTIONS.layout,
        attributionLogo: false,
      },
      grid: DARK_CHART_OPTIONS.grid,
      crosshair: { mode: 0, ...DARK_CHART_OPTIONS.crosshair },
      rightPriceScale: BASE_CHART_OPTIONS.rightPriceScale,
      localization: {
        timeFormatter: (time: Time) => {
          const date = new Date((time as number) * 1000);
          return date.toLocaleString('en-US', { hour12: false, month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        }
      },
      timeScale: {
        ...BASE_CHART_OPTIONS.timeScale,
        ...DARK_CHART_OPTIONS.timeScale,
        timeVisible: true,
        secondsVisible: false,
        shiftVisibleRangeOnNewBar: false,
        rightOffset: LIVE_EDGE_RIGHT_OFFSET,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) => {
          const date = new Date((time as number) * 1000);
          if (tickMarkType <= 2) return date.toLocaleString('en-US', { month: 'short', day: 'numeric' });
          return date.toLocaleString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
        }
      },
      handleScroll: true,
      handleScale: true,
    });

    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
        const ts = chart.timeScale();
        lastBarSpacingRef.current = typeof ts.options === 'function' ? ts.options().barSpacing : null;

        const logicalRange = ts.getVisibleLogicalRange();
        if (logicalRange && priceSeriesRef.current) {
            const lastIndex = lastBarIndex(priceSeriesRef.current);
            if (lastIndex !== null) {
                const newAtEnd = logicalRange.to >= lastIndex - 0.5;
                const scale = chart.priceScale('right');
                const autoScale = typeof scale.options === 'function' ? scale.options().autoScale : true;
                onViewStateChange(newAtEnd, autoScale !== false);
            }
        }
    });

    const intervalId = setInterval(() => {
        if (!priceSeriesRef.current) return;
        const ts = chart.timeScale();
        const logicalRange = ts.getVisibleLogicalRange();
        // Was series.data(): a copy of every bar, four times a second on every chart.
        const lastIndex = lastBarIndex(priceSeriesRef.current);
        let isAtEnd = true;
        if (logicalRange && lastIndex !== null) {
            isAtEnd = logicalRange.to >= lastIndex - 0.5;
        }
        const scale = chart.priceScale('right');
        const autoScale = typeof scale.options === 'function' ? scale.options().autoScale : true;
        onViewStateChange(isAtEnd, autoScale !== false);
    }, 250);

    chart.priceScale('right').applyOptions({
      scaleMargins: {
        top: 0.1,
        bottom: 0.15,
      },
    });

    const priceSeries = chart.addCandlestickSeries({
      ...DARK_CANDLE_OPTIONS,
      lastValueVisible: false, // Hide default price label
    });

    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    
    volumeSeries.priceScale().applyOptions({
      scaleMargins: {
        top: 0.85,
        bottom: 0,
      },
    });

    // A pane can be a few pixels wide while the layout settles on load (or when a
    // divider is dragged nearly shut). The chart caps bar spacing at half its width
    // and keeps the capped value when it grows again, so give the zoom back here.
    const zoomKeeper = createZoomKeeper();
    const barSpacingNow = () => {
      const ts = chart.timeScale();
      return typeof ts.options === 'function' ? ts.options().barSpacing : NaN;
    };
    const widthNow = () => {
      const ts = chart.timeScale();
      return typeof ts.width === 'function' ? ts.width() : 0;
    };

    // The same squeeze caps the gap after the last bar (right offset): at width 0 the
    // chart pushes the last two bars off the right edge, and the gap does not come
    // back when the pane grows. Give it back too. Until a resize sees an uncapped
    // gap, the wanted gap is the one the chart opens with (the live edge).
    const offsetKeeper = createRightOffsetKeeper(LIVE_EDGE_RIGHT_OFFSET);
    const rightOffsetNow = () => {
      const ts = chart.timeScale();
      return typeof ts.scrollPosition === 'function' ? ts.scrollPosition() : NaN;
    };
    const barCountNow = () => {
      const range = seriesIndexRange(priceSeries);
      return range ? range.last - range.first + 1 : 0;
    };

    const resizeObserver = new ResizeObserver(entries => {
      if (entries.length === 0 || entries[0].target !== chartContainerRef.current) return;
      const newRect = entries[0].contentRect;
      const bars = barCountNow();
      zoomKeeper.beforeResize(widthNow(), barSpacingNow());
      offsetKeeper.beforeResize(widthNow(), barSpacingNow(), rightOffsetNow(), bars);
      chart.applyOptions({ width: newRect.width, height: newRect.height });
      // The new width reaches the time scale on the next frame, before queued
      // options, so the restored spacing and offset are applied against the new
      // width, in this order (the offset's limit depends on the spacing).
      const restore = zoomKeeper.afterResize(newRect.width, barSpacingNow());
      if (restore !== null) chart.timeScale().applyOptions({ barSpacing: restore });
      const offset = offsetKeeper.afterResize(newRect.width, restore ?? barSpacingNow(), rightOffsetNow(), bars);
      if (offset !== null) chart.timeScale().scrollToPosition(offset, false);
    });

    if (chartContainerRef.current) {
      resizeObserver.observe(chartContainerRef.current);
    }

    chartRef.current = chart;
    priceSeriesRef.current = priceSeries;
    volumeSeriesRef.current = volumeSeries;

    return () => {
      clearInterval(intervalId);
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      priceSeriesRef.current = null;
      volumeSeriesRef.current = null;
    };
  }, [chartContainerRef]); // REMOVED ticker and timeframe so canvas is reused!

  // The canvas is reused across symbols, so the price format follows the instrument here.
  // Must stay below the effect that creates the series.
  const precision = usePricePrecision(ticker);
  useEffect(() => {
    const series = priceSeriesRef.current;
    if (typeof series?.applyOptions !== 'function') return;
    series.applyOptions({ priceFormat: priceFormatFor(precision) });
  }, [precision, ticker]);

  return { chartRef, priceSeriesRef, volumeSeriesRef, lastBarSpacingRef };
}
