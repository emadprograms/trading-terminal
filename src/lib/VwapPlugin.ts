import type {
  IChartApi, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView, SeriesAttachedParameter, SeriesPrimitivePaneViewZOrder, Time,
} from 'lightweight-charts';
import type { ChartScope, ChartTarget } from '../types';
import type { VwapPoint } from './indicators';

export const VWAP_COLOR = '#c792ea';

/**
 * Draws the VWAP line. A drawing on the price series rather than a second line series, so it adds
 * no bars of its own and never changes the price scale.
 */
export class VwapPlugin implements ISeriesPrimitive<Time> {
  _points: VwapPoint[] = [];
  _chart: IChartApi | null = null;
  _series: ISeriesApi<'Candlestick'> | null = null;
  _requestUpdate: () => void = () => {};
  _paneViews: ISeriesPrimitivePaneView[];
  _axisViews: ISeriesPrimitiveAxisView[];

  constructor() {
    const renderer: ISeriesPrimitivePaneRenderer = {
      draw: (target) => (target as unknown as ChartTarget).useMediaCoordinateSpace((scope) => this._draw(scope)),
    };
    this._paneViews = [{ zOrder: (): SeriesPrimitivePaneViewZOrder => 'normal', renderer: () => renderer }];
    this._axisViews = [{
      coordinate: () => this._lastY() ?? 0,
      text: () => `VWAP ${this._series?.priceFormatter().format(this._last()!.value) ?? ''}`,
      textColor: () => '#000000',
      backColor: () => VWAP_COLOR,
      visible: () => this._lastY() !== null,
    }];
  }

  setPoints(points: VwapPoint[]): void {
    if (points === this._points) return;
    this._points = points;
    this._requestUpdate();
  }

  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time, 'Candlestick'>): void {
    this._chart = chart as IChartApi;
    this._series = series;
    this._requestUpdate = requestUpdate;
    requestUpdate();
  }

  detached(): void {
    this._chart = null;
    this._series = null;
    this._requestUpdate = () => {};
  }

  updateAllViews(): void {}
  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._paneViews;
  }
  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this._points.length ? this._axisViews : [];
  }

  _last(): VwapPoint | undefined {
    return this._points[this._points.length - 1];
  }
  _lastY(): number | null {
    const last = this._last();
    return last && this._series ? this._series.priceToCoordinate(last.value) : null;
  }

  _draw({ context: ctx }: ChartScope): void {
    if (!this._chart || !this._series || this._points.length === 0) return;
    const timeScale = this._chart.timeScale();
    const range = timeScale.getVisibleRange();
    if (!range) return;
    const from = range.from as number;
    const to = range.to as number;
    ctx.save();
    ctx.strokeStyle = VWAP_COLOR;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let day = '';
    for (let i = 0; i < this._points.length; i++) {
      const point = this._points[i];
      // One point past either edge, so the line runs off the screen instead of stopping short.
      if (this._points[i + 1]?.time < from) continue;
      const x = timeScale.timeToCoordinate(point.time as Time);
      const y = this._series.priceToCoordinate(point.value);
      if (x === null || y === null) continue;
      if (point.day === day) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      day = point.day;
      if (point.time > to) break;
    }
    ctx.stroke();
    ctx.restore();
  }
}
