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
import { DRAWING_LABEL_FONT } from './HorizontalRayPlugin';

export interface Rectangle {
    p1: { price: number; time: Time };
    p2: { price: number; time: Time };
    /** Level name (OP, CPI, ...) written inside the box, top left. */
    label?: string;
}

interface RectCoords {
    x1: Coordinate | null;
    y1: Coordinate;
    x2: Coordinate | null;
    y2: Coordinate;
    label?: string;
}

interface RectRenderData {
    rects: RectCoords[];
}

class RectangleRenderer implements ISeriesPrimitivePaneRenderer {
    _data: RectRenderData | null;

    constructor(data: RectRenderData | null) {
        this._data = data;
    }

    draw(target: ChartTarget) {
        target.useMediaCoordinateSpace((scope: ChartScope) => {
            const ctx = scope.context;
            if (!this._data || !this._data.rects || this._data.rects.length === 0) return;

            ctx.save();
            ctx.lineWidth = 1;
            ctx.strokeStyle = 'rgba(255, 152, 0, 0.8)';
            ctx.fillStyle = 'rgba(255, 152, 0, 0.15)';

            for (const rect of this._data.rects) {
                const { x1, y1, x2, y2 } = rect;
                
                let xStart = x1 === null ? -100 : x1;
                let xEnd = x2 === null ? scope.mediaSize.width + 100 : x2;
                
                if (Math.abs(xStart - xEnd) < 1) {
                    xStart = (xStart - 3) as Coordinate;
                    xEnd = (xEnd + 3) as Coordinate;
                }

                const left = Math.min(xStart, xEnd);
                const top = Math.min(y1, y2);
                const width = Math.abs(xStart - xEnd);
                const height = Math.abs(y1 - y2);

                ctx.beginPath();
                ctx.rect(left, top, width, height);
                ctx.fill();
                ctx.stroke();

                if (rect.label) {
                    ctx.save();
                    ctx.font = DRAWING_LABEL_FONT;
                    ctx.fillStyle = 'rgba(255, 152, 0, 1)';
                    ctx.textAlign = 'left';
                    ctx.textBaseline = 'top';
                    // Off-screen left edge: keep the label in view.
                    ctx.fillText(rect.label, Math.max(left, 0) + 4, top + 3);
                    ctx.restore();
                }
            }

            ctx.restore();
        });
    }
}

class RectanglePaneView implements ISeriesPrimitivePaneView {
    _plugin: RectanglePlugin;

    constructor(plugin: RectanglePlugin) {
        this._plugin = plugin;
    }

    zOrder(): SeriesPrimitivePaneViewZOrder {
        return 'bottom';
    }

    renderer(): ISeriesPrimitivePaneRenderer {
        return new RectangleRenderer(this._plugin._getViewData());
    }
}

export class RectanglePlugin implements ISeriesPrimitive<Time> {
    _chart: IChartApi | null;
    _series: ISeriesApi<"Candlestick"> | null;
    _paneViews: RectanglePaneView[];
    _requestUpdate: () => void;
    _rects: Rectangle[];

    constructor() {
        this._chart = null;
        this._series = null;
        this._paneViews = [new RectanglePaneView(this)];
        this._requestUpdate = () => {};
        this._rects = [];
    }

    setRects(rects: Rectangle[]) {
        this._rects = rects;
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

    _getViewData(): RectRenderData | null {
        if (!this._chart || !this._series || this._rects.length === 0) return null;

        const timeScale = this._chart.timeScale();
        const renderRects = this._rects.map(rect => {
            const y1 = this._series!.priceToCoordinate(rect.p1.price);
            const y2 = this._series!.priceToCoordinate(rect.p2.price);
            
            if (y1 === null || y2 === null) return null;

            let x1 = timeScale.timeToCoordinate(rect.p1.time);
            let x2 = timeScale.timeToCoordinate(rect.p2.time);

            if (x1 === null) x1 = this._getClosestX(rect.p1.time, timeScale);
            if (x2 === null) x2 = this._getClosestX(rect.p2.time, timeScale);

            return { x1, y1, x2, y2, label: rect.label } as RectCoords;
        }).filter((r): r is RectCoords => r !== null);

        return { rects: renderRects };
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
