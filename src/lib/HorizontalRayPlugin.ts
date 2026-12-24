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
    Coordinate
} from 'lightweight-charts';
import type { ChartTarget, ChartScope } from '../types';
import { barReader } from './seriesBars';

export interface HorizontalRay {
    price: number;
    time: Time;
    /** Level name (OP, CPI, ...) written above the line at its right end. */
    label?: string;
}

interface RayPoint {
    x: Coordinate | null;
    y: Coordinate;
    label?: string;
}

/** Colour of rays, boxes and their labels. */
export const DRAWING_COLOR = '#ff9800';
export const DRAWING_LABEL_FONT = '600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

interface RayRenderData {
    rays: RayPoint[];
}

class HorizontalRayRenderer implements ISeriesPrimitivePaneRenderer {
    _data: RayRenderData | null;

    constructor(data: RayRenderData | null) {
        this._data = data;
    }

    draw(target: ChartTarget) {
        target.useMediaCoordinateSpace((scope: ChartScope) => {
            const ctx = scope.context;
            if (!this._data || !this._data.rays || this._data.rays.length === 0) return;

            ctx.save();
            ctx.strokeStyle = DRAWING_COLOR;
            ctx.lineWidth = 2; // Made thicker per request
            ctx.setLineDash([6, 4]); // Made dashed per request
            ctx.globalAlpha = 0.9;

            const rightEdge = scope.mediaSize.width;

            for (const ray of this._data.rays) {
                if (ray.x === null) continue;
                
                ctx.beginPath();
                ctx.moveTo(ray.x, ray.y);
                ctx.lineTo(rightEdge, ray.y);
                ctx.stroke();
            }

            // Labels sit just above the line, right-aligned near the price scale.
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;
            ctx.font = DRAWING_LABEL_FONT;
            ctx.fillStyle = DRAWING_COLOR;
            ctx.textAlign = 'right';
            ctx.textBaseline = 'bottom';
            for (const ray of this._data.rays) {
                if (ray.x === null || !ray.label) continue;
                ctx.fillText(ray.label, rightEdge - 6, ray.y - 3);
            }

            ctx.restore();
        });
    }
}

class HorizontalRayPaneView implements ISeriesPrimitivePaneView {
    _plugin: HorizontalRayPlugin;

    constructor(plugin: HorizontalRayPlugin) {
        this._plugin = plugin;
    }

    zOrder(): SeriesPrimitivePaneViewZOrder {
        return 'top';
    }

    renderer(): ISeriesPrimitivePaneRenderer {
        return new HorizontalRayRenderer(this._plugin._getViewData());
    }
}

export class HorizontalRayPlugin implements ISeriesPrimitive<Time> {
    _chart: IChartApi | null;
    _series: ISeriesApi<"Candlestick"> | null;
    _paneViews: HorizontalRayPaneView[];
    _requestUpdate: () => void;
    _rays: HorizontalRay[];

    constructor() {
        this._chart = null;
        this._series = null;
        this._paneViews = [new HorizontalRayPaneView(this)];
        this._requestUpdate = () => {};
        this._rays = [];
    }

    setRays(rays: HorizontalRay[]) {
        this._rays = rays;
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
        this._requestUpdate = () => {};
    }

    // Called by lightweight-charts from inside every light/full paint. Must not call
    // requestUpdate() (that re-arms a full paint from within the paint -> endless
    // repaint loop). Coordinates are recomputed from live scales in _getViewData().
    updateAllViews() {}

    paneViews(): readonly ISeriesPrimitivePaneView[] {
        return this._paneViews;
    }

    _getViewData(): RayRenderData | null {
        if (!this._chart || !this._series || this._rays.length === 0) return null;

        const timeScale = this._chart.timeScale();
        const visibleRange = timeScale.getVisibleLogicalRange();
        if (!visibleRange) return null;

        const renderRays = this._rays.map(ray => {
            const y = this._series!.priceToCoordinate(ray.price);
            if (y === null) return null;

            let x = timeScale.timeToCoordinate(ray.time);
            if (x === null) {
                x = this._getClosestX(ray.time, timeScale);
            }

            return { x, y, label: ray.label } as RayPoint;
        }).filter((r): r is RayPoint => r !== null);

        return {
            rays: renderRays
        };
    }

    /**
     * x of the bar whose bucket CONTAINS targetTime, used when targetTime is not a
     * bar time on this timeframe (e.g. a drawing made on 1m shown on 15m or 1D).
     * Bars are labelled by bucket start (see resampling.ts), so that is the last
     * bar with time <= targetTime. Picking the nearest bar instead shifted the
     * drawing one bar right whenever targetTime fell in the 2nd half of a bucket.
     */
    _getClosestX(targetTime: Time, timeScale: ITimeScaleApi<Time>): Coordinate | null {
        // Runs on every paint: read bars one at a time instead of copying the whole series.
        const { bar, range } = barReader(this._series! as any);
        if (!range) return null;
        const first = bar(range.first);
        const last = bar(range.last);
        if (!first || !last) return null;

        const firstTime = first.time;
        const lastTime = last.time;

        if (targetTime < firstTime) return -10000 as Coordinate;
        if (targetTime >= lastTime) return timeScale.timeToCoordinate(lastTime);

        // Binary search for the last bar with time <= targetTime.
        let lo = range.first;
        let hi = range.last;
        let found: Time = firstTime;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const midBar = bar(mid);
            if (midBar && midBar.time <= targetTime) {
                found = midBar.time;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }

        return timeScale.timeToCoordinate(found);
    }
}
