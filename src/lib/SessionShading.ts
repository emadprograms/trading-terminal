import type { 
    IChartApi, 
    ISeriesApi, 
    ISeriesPrimitive, 
    ISeriesPrimitivePaneRenderer, 
    ISeriesPrimitivePaneView,
    Time,
    SeriesPrimitivePaneViewZOrder,
    SeriesAttachedParameter,
    ITimeScaleApi,
    CandlestickData,
    Coordinate
} from 'lightweight-charts';
import type { Timeframe, ChartTarget, ChartScope } from '../types';

import { getUsSessionType } from './timezones';
import { barReader } from './seriesBars';


type SessionKind = 'PRE' | 'RTH' | 'POST' | 'OTHER';

interface ShadedBar {
    time: Time;
    x: Coordinate | null;
    type: SessionKind;
}

interface ShadingViewData {
    bars: ShadedBar[];
    barSpacing: number;
    timeframe: Timeframe;
    /** Session of the bar just left of the visible range (undefined at the start of the data). */
    prevType?: SessionKind;
    /** Session of the bar just right of the visible range (undefined at the end of the data). */
    nextType?: SessionKind;
    /** Chart is on the light theme (light background). */
    light?: boolean;
}

/** One continuous shaded stretch: consecutive bars of the same non-RTH session. */
export interface ShadingSpan {
    type: Exclude<SessionKind, 'RTH'>;
    left: number;
    right: number;
    /** Fade the left/right edge in (false when the session carries on past the visible range). */
    fadeLeft: boolean;
    fadeRight: boolean;
    /** Neighbour on that side is another shaded session: centre the crossfade on the boundary. */
    blendLeft: boolean;
    blendRight: boolean;
}

/**
 * Shading look: a soft vertical wash that is clearest at the bottom of the pane and
 * fades out towards the top, plus a thin colour strip along the bottom edge so the
 * session still reads at a glance. Edges fade in over a few pixels instead of
 * stopping hard, so a session no longer looks like a cut-out block.
 */
export const SESSION_SHADING_STYLE = {
    PRE:   { rgb: '255, 200, 0',   top: 0.012, bottom: 0.11, strip: 0.6 },
    POST:  { rgb: '40, 140, 255',  top: 0.012, bottom: 0.11, strip: 0.6 },
    OTHER: { rgb: '200, 206, 218', top: 0.045, bottom: 0.09, strip: 0.5 },
} as const;

/**
 * Light theme: the chart background is itself grey (#cccccc), so a light grey wash
 * vanishes. Use a darker grey and slightly deeper yellow/blue there.
 */
export const SESSION_SHADING_STYLE_LIGHT = {
    PRE:   { rgb: '210, 150, 0',   top: 0.03,  bottom: 0.16, strip: 0.7 },
    POST:  { rgb: '0, 100, 220',   top: 0.03,  bottom: 0.14, strip: 0.7 },
    OTHER: { rgb: '40, 45, 55',    top: 0.07,  bottom: 0.13, strip: 0.55 },
} as const;
const EDGE_FADE_PX = 18;

/** True for an opaque light chart background ('#cccccc', 'rgb(204,204,204)'); transparent counts as dark. */
export function isLightBackground(color: string | undefined): boolean {
    if (!color) return false;
    const c = color.trim().toLowerCase();
    let r: number, g: number, b: number, a = 1;
    const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
    const rgb = c.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
    if (hex) {
        const h = hex[1].length === 3 ? hex[1].split('').map(x => x + x).join('') : hex[1];
        r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
    } else if (rgb) {
        r = +rgb[1]; g = +rgb[2]; b = +rgb[3]; if (rgb[4] !== undefined) a = +rgb[4];
    } else {
        return false;
    }
    if (a < 0.5) return false;
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.5;
}
const STRIP_PX = 2;

const isShaded = (t: SessionKind | undefined): t is ShadingSpan['type'] =>
    t !== undefined && t !== 'RTH';

/** Merge consecutive same-session bars into spans (one fill per session, no per-bar seams). */
export function buildShadingSpans(
    bars: ShadedBar[],
    barSpacing: number,
    prevType?: SessionKind,
    nextType?: SessionKind,
): ShadingSpan[] {
    const spans: ShadingSpan[] = [];
    const half = barSpacing / 2;
    let i = 0;
    while (i < bars.length) {
        const type = bars[i].type;
        let j = i;
        while (j + 1 < bars.length && bars[j + 1].type === type) j++;
        if (isShaded(type)) {
            const xs = bars.slice(i, j + 1).map(b => b.x).filter((x): x is Coordinate => x !== null);
            if (xs.length > 0) {
                const before = i === 0 ? prevType : bars[i - 1].type;
                const after = j === bars.length - 1 ? nextType : bars[j + 1].type;
                spans.push({
                    type,
                    left: Math.min(...xs) - half,
                    right: Math.max(...xs) + half,
                    fadeLeft: before !== type,
                    fadeRight: after !== type,
                    blendLeft: before !== type && isShaded(before),
                    blendRight: after !== type && isShaded(after),
                });
            }
        }
        i = j + 1;
    }
    return spans;
}

/** Ease-in-out 0..1, so a fade has no visible start or end line. */
const smooth = (t: number) => t * t * (3 - 2 * t);

class SessionShadingRenderer implements ISeriesPrimitivePaneRenderer {
  _data: ShadingViewData | null;

  constructor(data: ShadingViewData | null) {
    this._data = data;
  }

  draw(target: ChartTarget) {
    target.useMediaCoordinateSpace((scope: ChartScope) => {
      const ctx = scope.context;
      if (!this._data || !this._data.bars || this._data.bars.length === 0) return;

      const { bars, timeframe, barSpacing, prevType, nextType, light } = this._data;
      const styles = light ? SESSION_SHADING_STYLE_LIGHT : SESSION_SHADING_STYLE;
      if (timeframe === '1D') return;

      const height = scope.mediaSize.height;
      const spans = buildShadingSpans(bars, barSpacing, prevType, nextType);
      if (spans.length === 0) return;

      ctx.save();

      for (const span of spans) {
          const style = styles[span.type];
          const wash = ctx.createLinearGradient(0, 0, 0, height);
          wash.addColorStop(0, `rgba(${style.rgb}, ${style.top})`);
          wash.addColorStop(0.55, `rgba(${style.rgb}, ${(style.top + style.bottom) / 2})`);
          wash.addColorStop(1, `rgba(${style.rgb}, ${style.bottom})`);
          const strip = `rgba(${style.rgb}, ${style.strip})`;

          const fade = Math.max(0, Math.min(EDGE_FADE_PX, Math.floor((span.right - span.left) / 2)));
          // Next to another shaded session, overlap by half a fade so the two crossfade
          // on the boundary instead of both fading to nothing and leaving a gap.
          const left = Math.round(span.left - (span.blendLeft ? fade / 2 : 0));
          const right = Math.round(span.right + (span.blendRight ? fade / 2 : 0));
          const fadeL = span.fadeLeft ? fade : 0;
          const fadeR = span.fadeRight ? fade : 0;

          const slice = (x: number, w: number, alpha: number) => {
              if (w <= 0 || alpha <= 0) return;
              ctx.globalAlpha = alpha;
              ctx.fillStyle = wash;
              ctx.fillRect(x, 0, w, height);
              ctx.fillStyle = strip;
              ctx.fillRect(x, height - STRIP_PX, w, STRIP_PX);
          };

          for (let k = 0; k < fadeL; k++) slice(left + k, 1, smooth((k + 0.5) / fadeL));
          slice(left + fadeL, right - left - fadeL - fadeR, 1);
          for (let k = 0; k < fadeR; k++) slice(right - 1 - k, 1, smooth((k + 0.5) / fadeR));
      }

      ctx.restore();
    });
  }
}

class SessionShadingPaneView implements ISeriesPrimitivePaneView {
  _plugin: SessionShadingPlugin;

  constructor(plugin: SessionShadingPlugin) {
    this._plugin = plugin;
  }

  zOrder(): SeriesPrimitivePaneViewZOrder {
    return 'bottom';
  }

  renderer(): ISeriesPrimitivePaneRenderer {
    return new SessionShadingRenderer(this._plugin._getViewData());
  }
}

export class SessionShadingPlugin implements ISeriesPrimitive<Time> {
  _timeframe: Timeframe;
  _isET: boolean;
  _chart: IChartApi | null;
  _series: ISeriesApi<"Candlestick"> | null;
  _paneViews: SessionShadingPaneView[];
  _requestUpdate: () => void;
  
  _cache: ShadingViewData | null = null;
  _lastLogicalRange: { from: number; to: number } = { from: -1, to: -1 };
  _lastWidth: number = 0;
  _lastBarSpacing: number = 0;

  constructor(timeframe: Timeframe, isET: boolean) {
    this._timeframe = timeframe;
    this._isET = isET;
    this._chart = null;
    this._series = null;
    this._paneViews = [new SessionShadingPaneView(this)];
    this._requestUpdate = () => {
        if (this._chart) this._chart.applyOptions({}); 
    };
  }

  public setConfig(timeframe: Timeframe, isET: boolean) {
    this._timeframe = timeframe;
    this._isET = isET;
    this._cache = null;
    this._requestUpdate();
  }

  attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time, "Candlestick">) {
    this._chart = chart as IChartApi;
    this._series = series;
    this._requestUpdate = requestUpdate;
    // attachPrimitive() does not invalidate the chart by itself.
    this._requestUpdate();
  }

  detached() {
    this._chart = null;
    this._series = null;
    this._cache = null;
    this._requestUpdate = () => {};
  }

  // Called by lightweight-charts from inside every light/full paint (and on data
  // changes). It must only invalidate local caches: calling requestUpdate() here
  // schedules another full paint from within the paint -> endless 60fps repaint.
  updateAllViews() {
    this._cache = null;
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._paneViews;
  }

  _backgroundColor(): string | undefined {
    try {
      const bg = (this._chart as any)?.options?.()?.layout?.background;
      return bg?.color ?? bg?.topColor;
    } catch {
      return undefined;
    }
  }

  _getViewData(): ShadingViewData | null {
    if (!this._isET || this._timeframe === '1D' || !this._series || !this._chart) return null;

    const timeScale = this._chart.timeScale();
    const visibleRange = timeScale.getVisibleLogicalRange();
    if (!visibleRange) return null;

    const viewportWidth = timeScale.width();
    const barSpacing = timeScale.options().barSpacing || 6;

    if (this._cache && 
        Math.abs(this._lastLogicalRange.from - (visibleRange.from ?? 0)) < 0.5 && 
        Math.abs(this._lastLogicalRange.to - (visibleRange.to ?? 0)) < 0.5 &&
        this._lastWidth === viewportWidth &&
        this._lastBarSpacing === barSpacing
    ) {
        return this._cache;
    }

    // This runs on every paint. It used to copy the whole series (series.data()) each time;
    // now only the visible bars are read.
    const { bar, range } = barReader(this._series as any);
    const length = range ? range.last + 1 : 0;
    const fromIndex = Math.max(0, Math.floor(visibleRange.from ?? 0));
    const toIndex = Math.min(length, Math.ceil(visibleRange.to ?? 0));
    
    const bars: ShadedBar[] = [];
    
    for (let i = fromIndex; i < toIndex; i++) {
        const d = bar(i);
        if (!d) continue;
        bars.push({
            time: d.time,
            x: timeScale.timeToCoordinate(d.time),
            type: getUsSessionType(d.time as number) // only reached for US charts (_isET)
        });
    }
    
    const prev = fromIndex > 0 ? bar(fromIndex - 1) ?? undefined : undefined;
    const next = toIndex < length ? bar(toIndex) ?? undefined : undefined;

    this._cache = {
        bars,
        barSpacing,
        timeframe: this._timeframe,
        prevType: prev ? getUsSessionType(prev.time as number) : undefined,
        nextType: next ? getUsSessionType(next.time as number) : undefined,
        light: isLightBackground(this._backgroundColor()),
    };
    this._lastLogicalRange = { from: visibleRange.from ?? 0, to: visibleRange.to ?? 0 };
    this._lastWidth = viewportWidth;
    this._lastBarSpacing = barSpacing;

    return this._cache;
  }
}
