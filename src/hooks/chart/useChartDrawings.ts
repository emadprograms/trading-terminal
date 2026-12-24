import { useEffect } from 'react';
import { IChartApi, ISeriesApi, MouseEventParams, Time } from 'lightweight-charts';
import { findDrawingAt } from '../../lib/drawingHitTest';
import type { DrawType, RayDrawing, RectDrawing, RectPoint, TickerDrawings } from '../../types';

interface UseChartDrawingsParams {
  chartRef: React.MutableRefObject<IChartApi | null>;
  priceSeriesRef: React.MutableRefObject<ISeriesApi<'Candlestick'> | null>;
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  isDrawingMode: boolean;
  drawType: DrawType;
  rectAnchor: RectPoint | null;
  setRectAnchor: React.Dispatch<React.SetStateAction<RectPoint | null>>;
  ghostPoint: RectPoint | null;
  setGhostPoint: React.Dispatch<React.SetStateAction<RectPoint | null>>;
  drawings: TickerDrawings;
  ticker: string;
  onUpdateDrawings: (ticker: string, type: 'rays' | 'rects', items: RayDrawing[] | RectDrawing[]) => void;
}

export function useChartDrawings({
  chartRef,
  priceSeriesRef,
  chartContainerRef,
  isDrawingMode,
  drawType,
  rectAnchor,
  setRectAnchor,
  ghostPoint,
  setGhostPoint,
  drawings,
  ticker,
  onUpdateDrawings,
}: UseChartDrawingsParams) {
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container || !chartRef.current || !priceSeriesRef.current) return;

    const chart = chartRef.current;
    const series = priceSeriesRef.current;

    const handleClick = (param: MouseEventParams<Time>) => {
      if (!isDrawingMode || !param.point || !param.time) return;
      const price = series.coordinateToPrice(param.point.y);
      if (price === null || price === undefined) return;

      if (drawType === 'ray') {
        onUpdateDrawings(ticker, 'rays', [...(drawings.rays || []), { price, time: param.time }]);
      } else if (drawType === 'rect') {
        if (!rectAnchor) {
          setRectAnchor({ price, time: param.time });
        } else {
          onUpdateDrawings(ticker, 'rects', [...(drawings.rects || []), { p1: rectAnchor, p2: { price, time: param.time } }]);
          setRectAnchor(null);
        }
      }
    };

    const handleMouseMove = (param: MouseEventParams<Time>) => {
      if (!isDrawingMode || !rectAnchor || !param.point || !param.time) {
        if (ghostPoint) setGhostPoint(null);
        return;
      }
      const price = series.coordinateToPrice(param.point.y);
      if (price !== null) {
        setGhostPoint({ price, time: param.time });
      }
    };

    const handleDblClick = (param: MouseEventParams<Time>) => {
      // No time check: right of the last candle there is none, but rays still run through there.
      if (!param.point) return;
      const hit = findDrawingAt(chart, series, drawings, param.point.x, param.point.y);
      if (!hit) return;
      if (hit.kind === 'ray') {
        const newRays = [...drawings.rays];
        newRays.splice(hit.index, 1);
        onUpdateDrawings(ticker, 'rays', newRays);
      } else {
        const newRects = [...drawings.rects];
        newRects.splice(hit.index, 1);
        onUpdateDrawings(ticker, 'rects', newRects);
      }
    };

    chart.subscribeClick(handleClick);
    chart.subscribeCrosshairMove(handleMouseMove);
    chart.subscribeDblClick(handleDblClick);

    return () => {
      try {
        chart.unsubscribeClick(handleClick);
        chart.unsubscribeCrosshairMove(handleMouseMove);
        chart.unsubscribeDblClick(handleDblClick);
      } catch(_) {}
    };
  }, [drawings, drawType, rectAnchor, ghostPoint, isDrawingMode, ticker, onUpdateDrawings, chartRef, priceSeriesRef, chartContainerRef, setRectAnchor, setGhostPoint]);
}
