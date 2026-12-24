import type {
  DataChangedScope, IChartApi, ISeriesApi, ISeriesPrimitive, ISeriesPrimitivePaneRenderer,
  ISeriesPrimitivePaneView, Logical, SeriesAttachedParameter, SeriesPrimitivePaneViewZOrder, Time,
} from 'lightweight-charts';
import type { ChartScope, ChartTarget } from '../types';
import {
  bollinger, ema, INDICATORS, macd, MACD_SIGNAL_COLOR, panelShare, rsi, sma,
  type ActiveIndicator, type Bands, type IndicatorKey, type Macd, type Values,
} from './chartIndicators';
import { CANDLE_DOWN, CANDLE_UP, CHART_FONT } from './chartTheme';
import { seriesIndexRange } from './seriesBars';
import { vwapColor } from './VwapPlugin';

type Theme = 'light' | 'dark' | 'oled';
type Config = Record<IndicatorKey, ActiveIndicator>;

const BACKGROUND: Record<Theme, string> = { light: '#cccccc', dark: '#1e1e1e', oled: '#000000' };
/** Under the chart's floating header. */
const LEGEND_TOP = 48;
const MOVING_AVERAGES = ['emaFast', 'emaSlow', 'smaMid', 'smaLong'] as const;

interface Lines {
  averages: Partial<Record<(typeof MOVING_AVERAGES)[number], Values>>;
  bands?: Bands;
  rsi?: Values;
  macd?: Macd;
}

/** A strip under the candles: its place in the pane and how a value maps to a height in it. */
interface Panel {
  key: 'rsi' | 'macd';
  top: number;
  bottom: number;
  y: (value: number) => number;
}

const last = (values: Values | undefined): number | null => values?.[values.length - 1] ?? null;

/**
 * Draws the moving averages, Bollinger Bands, RSI and MACD of one chart.
 *
 * A drawing on the price series rather than extra series, for the reasons VwapPlugin gives. It
 * reads the closes off that series, so it always matches the candles on screen, the live one
 * included, and works them out again at most once per frame. The chart library has no separate
 * panes, so RSI and MACD get a strip at the bottom that useChartIndicators keeps free of candles.
 */
export class IndicatorPlugin implements ISeriesPrimitive<Time> {
  _chart: IChartApi | null = null;
  _series: ISeriesApi<'Candlestick'> | null = null;
  _requestUpdate: () => void = () => {};
  _config: Config | null = null;
  _theme: Theme = 'oled';
  _closes: number[] = [];
  /** Newest VWAP, for the legend: VwapPlugin draws the line. */
  _vwap: number | null = null;
  _lines: Lines | null = null;
  _paneViews: ISeriesPrimitivePaneView[];
  _axisViews: ISeriesPrimitivePaneView[];

  constructor() {
    const view = (zOrder: SeriesPrimitivePaneViewZOrder, draw: (scope: ChartScope) => void): ISeriesPrimitivePaneView => {
      const renderer: ISeriesPrimitivePaneRenderer = {
        draw: (target) => (target as unknown as ChartTarget).useMediaCoordinateSpace(draw),
      };
      return { zOrder: () => zOrder, renderer: () => renderer };
    };
    // The strips are on the top layer to cover price labels that reach down there.
    this._paneViews = [view('normal', (scope) => this._draw(scope)), view('top', (scope) => this._drawStrips(scope))];
    this._axisViews = [view('top', (scope) => this._drawAxis(scope))];
  }

  setConfig(config: Config, theme: Theme): void {
    this._config = config;
    this._theme = theme;
    this._lines = null;
    if (this._active()) this._readAll();
    this._requestUpdate();
  }

  setVwap(value: number | null): void {
    if (value === this._vwap) return;
    this._vwap = value;
    this._requestUpdate();
  }

  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time, 'Candlestick'>): void {
    this._chart = chart as IChartApi;
    this._series = series;
    this._requestUpdate = requestUpdate;
    series.subscribeDataChanged?.(this._onData);
    if (this._active()) this._readAll();
    requestUpdate();
  }

  detached(): void {
    this._series?.unsubscribeDataChanged?.(this._onData);
    this._chart = null;
    this._series = null;
    this._requestUpdate = () => {};
  }

  updateAllViews(): void {}
  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._active() || (this._config && this._vwap !== null) ? this._paneViews : [];
  }
  priceAxisPaneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._config?.rsi.on || this._config?.macd.on ? this._axisViews : [];
  }

  _active(): boolean {
    const c = this._config;
    return !!c && (MOVING_AVERAGES.some((key) => c[key].on) || c.bollinger.on || c.rsi.on || c.macd.on);
  }

  _readAll(): void {
    this._closes = this._series?.data().map((bar) => (bar as { close: number }).close) ?? [];
    this._lines = null;
  }

  _onData = (scope: DataChangedScope): void => {
    if (!this._active() || !this._series) return;
    const range = scope === 'update' ? seriesIndexRange(this._series) : null;
    const bar = range ? (this._series.dataByIndex(range.last) as { close?: number } | null) : null;
    const index = range ? range.last - range.first : -1;
    // A tick changes the last candle or adds the next one; anything else is read again in full.
    if (typeof bar?.close !== 'number' || index < this._closes.length - 1 || index > this._closes.length) this._readAll();
    else {
      this._closes[index] = bar.close;
      this._lines = null;
    }
  };

  _computed(): Lines {
    if (this._lines) return this._lines;
    const c = this._config!;
    const closes = this._closes;
    const averages: Lines['averages'] = {};
    for (const key of MOVING_AVERAGES) {
      if (c[key].on) averages[key] = (key.startsWith('ema') ? ema : sma)(closes, c[key].length);
    }
    this._lines = {
      averages,
      bands: c.bollinger.on ? bollinger(closes, c.bollinger.length) : undefined,
      rsi: c.rsi.on ? rsi(closes, c.rsi.length) : undefined,
      macd: c.macd.on ? macd(closes) : undefined,
    };
    return this._lines;
  }

  _color(key: IndicatorKey): string {
    const [dark, light] = INDICATORS.find((d) => d.key === key)!.color!;
    return this._theme === 'light' ? light : dark;
  }

  /** First and last candle on screen, one past either edge. */
  _visible(): Visible | null {
    const range = this._chart?.timeScale().getVisibleLogicalRange();
    const bars = seriesIndexRange(this._series);
    if (!range || !bars) return null;
    const from = Math.max(0, Math.floor(range.from) - bars.first - 1);
    const to = Math.min(bars.last - bars.first, Math.ceil(range.to) - bars.first + 1);
    return { from, to, offset: bars.first };
  }

  _panels(height: number): Panel[] {
    const keys = (['rsi', 'macd'] as const).filter((key) => this._config?.[key].on);
    const share = panelShare(keys.length) * height;
    const pad = Math.min(6, share / 8);
    return keys.map((key, i) => {
      const top = height - share * (keys.length - i);
      const bottom = top + share;
      let low = 0;
      let high = 100;
      if (key === 'macd') {
        const view = this._visible();
        const { line, signal, histogram } = this._computed().macd!;
        high = 0;
        for (let j = view?.from ?? 0; view && j <= view.to; j++) {
          for (const v of [line[j], signal[j], histogram[j]]) {
            if (v === null || v === undefined) continue;
            low = Math.min(low, v);
            high = Math.max(high, v);
          }
        }
        if (high === low) high = low + 1;
      }
      return { key, top, bottom, y: (v) => bottom - pad - ((v - low) / (high - low)) * (share - 2 * pad) };
    });
  }

  /** Joins the values on screen with a line; gaps stay open. */
  _stroke(ctx: CanvasRenderingContext2D, view: Visible, values: Values, color: string, y: (v: number) => number | null, lineWidth = 1.5): void {
    ctx.strokeStyle = color;
    ctx.lineWidth = lineWidth;
    ctx.beginPath();
    let joined = false;
    for (let i = view.from; i <= view.to; i++) {
      const v = values[i];
      const px = this._x(i, view);
      const py = v === null || v === undefined ? null : y(v);
      if (px === null || py === null) { joined = false; continue; }
      if (joined) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
      joined = true;
    }
    ctx.stroke();
  }

  _x(index: number, view: Visible): number | null {
    return this._chart!.timeScale().logicalToCoordinate((index + view.offset) as Logical);
  }

  /** The lines among the candles, and the legend. */
  _draw({ context: ctx, mediaSize }: ChartScope): void {
    const view = this._visible();
    if (!view || !this._series) return;
    const series = this._series;
    const lines = this._computed();
    const y = (v: number) => series.priceToCoordinate(v);
    ctx.save();
    ctx.lineJoin = 'round';
    if (lines.bands) {
      const color = this._color('bollinger');
      this._stroke(ctx, view, lines.bands.upper, color, y, 1);
      this._stroke(ctx, view, lines.bands.lower, color, y, 1);
      ctx.setLineDash([4, 3]);
      this._stroke(ctx, view, lines.bands.middle, color, y, 1);
      ctx.setLineDash([]);
    }
    for (const key of MOVING_AVERAGES) {
      const values = lines.averages[key];
      if (values) this._stroke(ctx, view, values, this._color(key), y);
    }
    const legend: LegendItem[] = MOVING_AVERAGES.filter((key) => lines.averages[key]).map((key) => [
      `${key.startsWith('ema') ? 'EMA' : 'SMA'} ${this._config![key].length}`, this._format(last(lines.averages[key])), this._color(key),
    ]);
    if (lines.bands) {
      const upper = this._format(last(lines.bands.upper));
      legend.push([`BB ${this._config!.bollinger.length}`, upper && `${upper} / ${this._format(last(lines.bands.lower))}`, this._color('bollinger')]);
    }
    if (this._vwap !== null) legend.push(['VWAP', this._format(this._vwap), vwapColor(this._theme === 'light')]);
    this._legend(ctx, mediaSize.width, LEGEND_TOP, legend);
    ctx.restore();
  }

  /**
   * RSI and MACD. The crosshair is already on this layer and must stay visible, so everything is
   * painted underneath what is there: the front first, the background last.
   */
  _drawStrips({ context: ctx, mediaSize: { width, height } }: ChartScope): void {
    const view = this._visible();
    if (!view) return;
    const lines = this._computed();
    const faint = this._theme === 'light' ? 'rgba(0, 0, 0, 0.35)' : 'rgba(148, 163, 184, 0.35)';
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    ctx.lineJoin = 'round';
    for (const panel of this._panels(height)) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, panel.top, width, panel.bottom - panel.top);
      ctx.clip();
      if (panel.key === 'rsi' && lines.rsi) {
        const color = this._color('rsi');
        this._legend(ctx, width, panel.top + 13, [[`RSI ${this._config!.rsi.length}`, last(lines.rsi)?.toFixed(1), color]]);
        this._stroke(ctx, view, lines.rsi, color, panel.y);
        ctx.strokeStyle = faint;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        for (const level of [70, 30]) {
          ctx.moveTo(0, panel.y(level));
          ctx.lineTo(width, panel.y(level));
        }
        ctx.stroke();
      } else if (panel.key === 'macd' && lines.macd) {
        const { line, signal, histogram } = lines.macd;
        const color = this._color('macd');
        const signalColor = MACD_SIGNAL_COLOR[this._theme === 'light' ? 1 : 0];
        this._legend(ctx, width, panel.top + 13, [
          ['MACD', this._format(last(line)), color],
          ['Signal', this._format(last(signal)), signalColor],
        ]);
        this._stroke(ctx, view, line, color, panel.y);
        this._stroke(ctx, view, signal, signalColor, panel.y);
        const zero = panel.y(0);
        const barWidth = Math.max(1, this._chart!.timeScale().options().barSpacing * 0.6);
        ctx.globalAlpha = 0.5;
        for (let i = view.from; i <= view.to; i++) {
          const v = histogram[i];
          const x = this._x(i, view);
          if (v === null || v === undefined || x === null) continue;
          const y = panel.y(v);
          ctx.fillStyle = v >= 0 ? CANDLE_UP : CANDLE_DOWN;
          ctx.fillRect(x - barWidth / 2, Math.min(y, zero), barWidth, Math.max(1, Math.abs(y - zero)));
        }
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = faint;
      ctx.fillRect(0, panel.top, width, 1);
      ctx.fillStyle = BACKGROUND[this._theme];
      ctx.fillRect(0, panel.top, width, panel.bottom - panel.top);
      ctx.restore();
    }
    ctx.restore();
  }

  _format(value: number | null): string | undefined {
    if (value === null) return undefined;
    const text = this._series?.priceFormatter().format(Math.abs(value)) ?? '';
    return value < 0 ? `-${text}` : text;
  }

  /** Names with their newest value, wrapped to the chart's width. No value: too few candles. */
  _legend(ctx: CanvasRenderingContext2D, width: number, top: number, items: LegendItem[]): void {
    ctx.font = `10px ${CHART_FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    let left = 8;
    let y = top;
    for (const [name, value, color] of items) {
      const text = `${name}  ${value ?? 'too few candles'}`;
      const size = ctx.measureText(text).width;
      if (left > 8 && left + size > width - 8) { left = 8; y += 14; }
      ctx.fillStyle = color;
      ctx.fillText(text, left, y);
      left += size + 14;
    }
  }

  /** Beside a strip the axis shows the strip's own scale instead of prices. Front first, as above. */
  _drawAxis({ context: ctx, mediaSize: { width, height } }: ChartScope): void {
    if (!this._visible()) return;
    const lines = this._computed();
    ctx.save();
    ctx.globalCompositeOperation = 'destination-over';
    ctx.font = `10px ${CHART_FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const panel of this._panels(height)) {
      const value = panel.key === 'rsi' ? last(lines.rsi) : last(lines.macd?.line);
      const valueY = value === null ? null : Math.min(panel.bottom - 7, Math.max(panel.top + 7, panel.y(value)));
      if (value !== null && valueY !== null) {
        ctx.fillStyle = this._theme === 'light' ? '#ffffff' : '#000000';
        ctx.fillText(panel.key === 'rsi' ? value.toFixed(1) : this._format(value)!, 6, valueY);
        ctx.fillStyle = this._color(panel.key);
        ctx.fillRect(0, valueY - 7, width, 14);
      }
      ctx.fillStyle = this._theme === 'light' ? '#1f2937' : '#8b95a7';
      for (const mark of panel.key === 'rsi' ? [70, 30] : [0]) {
        const y = panel.y(mark);
        if (valueY === null || Math.abs(y - valueY) > 12) ctx.fillText(String(mark), 6, y);
      }
      ctx.fillStyle = BACKGROUND[this._theme];
      ctx.fillRect(0, panel.top, width, panel.bottom - panel.top);
    }
    ctx.restore();
  }
}

/** Candles on screen by position in the data; `offset` turns that into the chart's own index. */
interface Visible { from: number; to: number; offset: number }
type LegendItem = [name: string, value: string | undefined, color: string];
