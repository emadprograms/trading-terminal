import type {
  IChartApi, ISeriesApi, ISeriesPrimitive, ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView, SeriesAttachedParameter, SeriesPrimitivePaneViewZOrder, Time,
} from 'lightweight-charts';
import type { ChartScope, ChartTarget } from '../types';
import type { VwapPoint } from './indicators';

export const vwapColor = (light: boolean): string => (light ? '#7b1fa2' : '#c792ea');

/**
 * Draws the VWAP line. A drawing on the price series rather than a second line series, so it adds
 * no bars of its own and never changes the price scale. Its value is in the legend (IndicatorPlugin),
 * not on the price axis: the library misplaces the labels above a drawing's own label, which hid
 * BID and ASK.
 */
export class VwapPlugin implements ISeriesPrimitive<Time> {
  _points: VwapPoint[] = [];
  _light = false;
  _chart: IChartApi | null = null;
  _series: ISeriesApi<'Candlestick'> | null = null;
  _requestUpdate: () => void = () => {};
  _paneViews: ISeriesPrimitivePaneView[];

  constructor() {
    const renderer: ISeriesPrimitivePaneRenderer = {
      draw: (target) => (target as unknown as ChartTarget).useMediaCoordinateSpace((scope) => this._draw(scope)),
    };
    this._paneViews = [{ zOrder: (): SeriesPrimitivePaneViewZOrder => 'normal', renderer: () => renderer }];
  }

  setPoints(points: VwapPoint[]): void {
    if (points === this._points) return;
    this._points = points;
    this._requestUpdate();
  }

  setLight(light: boolean): void {
    if (light === this._light) return;
    this._light = light;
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

  _draw({ context: ctx }: ChartScope): void {
    if (!this._chart || !this._series || this._points.length === 0) return;
    const timeScale = this._chart.timeScale();
    const range = timeScale.getVisibleRange();
    if (!range) return;
    const from = range.from as number;
    const to = range.to as number;
    ctx.save();
    ctx.strokeStyle = vwapColor(this._light);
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
