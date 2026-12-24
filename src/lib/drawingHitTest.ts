import type { IChartApi, ISeriesApi, Time } from 'lightweight-charts';
import type { TickerDrawings } from '../types';

export type DrawingHit = { kind: 'ray' | 'rect'; index: number };

/**
 * The ray or box under a point on the chart (pixels in the chart pane), or null.
 * A ray counts within 10px above or below its line, from its start to the right edge;
 * a box counts within 5px of its outline. Rays win over boxes, the nearest ray first.
 */
export function findDrawingAt(
  chart: IChartApi,
  series: ISeriesApi<'Candlestick'>,
  drawings: TickerDrawings,
  x: number,
  y: number,
): DrawingHit | null {
  const timeScale = chart.timeScale();
  const price = series.coordinateToPrice(y);

  if (price !== null && price !== undefined) {
    let nearestIdx = -1;
    let nearestDist = Infinity;
    (drawings.rays || []).forEach((entry, idx) => {
      const dist = Math.abs(entry.price - price);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestIdx = idx;
      }
    });
    if (nearestIdx !== -1) {
      const ray = drawings.rays[nearestIdx];
      const rayY = series.priceToCoordinate(ray.price);
      const rayX = timeScale.timeToCoordinate(ray.time as Time);
      if (rayY !== null && Math.abs(rayY - y) < 10 && x >= (rayX || 0) - 5) {
        return { kind: 'ray', index: nearestIdx };
      }
    }
  }

  let rectHit = -1;
  (drawings.rects || []).forEach((rect, idx) => {
    const y1 = series.priceToCoordinate(rect.p1.price);
    const y2 = series.priceToCoordinate(rect.p2.price);
    const x1 = timeScale.timeToCoordinate(rect.p1.time as Time);
    const x2 = timeScale.timeToCoordinate(rect.p2.time as Time);
    if (y1 === null || y2 === null) return;

    const top = Math.min(y1, y2);
    const bottom = Math.max(y1, y2);
    const xStart = x1 === null ? -100 : x1;
    const xEnd = x2 === null ? timeScale.width() + 100 : x2;
    const left = Math.min(xStart, xEnd);
    const right = Math.max(xStart, xEnd);

    if (y >= top - 5 && y <= bottom + 5 && x >= left - 5 && x <= right + 5) {
      rectHit = idx;
    }
  });

  return rectHit === -1 ? null : { kind: 'rect', index: rectHit };
}
