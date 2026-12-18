import React from 'react';
import type {
    IChartApi,
    ISeriesApi,
    ISeriesPrimitive,
    ISeriesPrimitivePaneRenderer,
    ISeriesPrimitivePaneView,
    ISeriesPrimitiveAxisView,
    Time,
    SeriesPrimitivePaneViewZOrder,
    SeriesAttachedParameter,
    Coordinate
} from 'lightweight-charts';
import type { OrderDirection } from '../types/trade';

export interface ChartMarker {
    id: string;
    epic: string;
    price: number;
    direction: OrderDirection;
    size: number;
    type: 'POSITION' | 'ORDER' | 'EXECUTION';
    time?: Time; // Used for EXECUTION markers: must be the exact time of an existing bar
    label?: string;
    isDashed?: boolean;
    parentPrice?: number;
    hasSL?: boolean;
    hasTP?: boolean;
    /** A limit or stop order resting at the broker: its line can be dragged to a new price. */
    workingOrder?: boolean;
    candleLow?: number;  // Snapshot fallback; the live bar in series data takes precedence
    candleHigh?: number; // Snapshot fallback; the live bar in series data takes precedence
}

interface TradeRenderItem {
    y: Coordinate;
    direction: OrderDirection;
    id: string;
    type: 'POSITION' | 'ORDER' | 'EXECUTION';
    isDashed?: boolean;
    parentY?: Coordinate | null;
    x?: Coordinate | null; // For EXECUTION
    arrowY?: Coordinate | null; // For EXECUTION
}

type HoveredExecution = { x: Coordinate, y: Coordinate, direction: OrderDirection, action: 'ENTRY' | 'EXIT', price: number };

interface BadgeExtent {
    start: number; // left edge of the badge in pane (media) coordinates
    end: number;   // right edge of the badge in pane (media) coordinates
}

interface BadgeStyleState {
    el: HTMLElement;
    display: string;
    top: string | null;
    right: string | null;
}

/**
 * Space kept clear between a badge and the price axis: the strip just left of the axis where the
 * BID/ASK line titles sit, plus a small gap, so badges never run into the bid/ask labels.
 */
export const BADGE_AXIS_CLEARANCE = 56;
/** Used until the chart reports its price axis width. */
const DEFAULT_PRICE_AXIS_WIDTH = 50;

type CandleLike = { time?: unknown; low?: unknown; high?: unknown };

/**
 * Returns the low/high of the series bar whose time is EXACTLY `time`, or null if no such bar exists.
 *
 * Reads the live series (so it includes candles added through series.update() that never reach
 * chartData) in O(log n) without copying the whole data array: lightweight-charts 4.2 only returns a
 * coordinate for exact bar times, and that coordinate maps back to the bar's logical index.
 */
export function findSeriesBarAtTime(
    chart: Pick<IChartApi, 'timeScale'> | null | undefined,
    series: Pick<ISeriesApi<'Candlestick'>, 'dataByIndex'> | null | undefined,
    time: Time | undefined
): { low: number; high: number } | null {
    if (!chart || !series || time === undefined || time === null) return null;
    if (typeof series.dataByIndex !== 'function') return null;
    try {
        const timeScale = chart.timeScale();
        const x = timeScale.timeToCoordinate(time);
        if (x === null) return null;
        const logical = timeScale.coordinateToLogical(x);
        if (logical === null) return null;
        const bar = series.dataByIndex(Math.round(logical)) as CandleLike | null;
        if (!bar || bar.time !== time || typeof bar.low !== 'number' || typeof bar.high !== 'number') return null;
        return { low: bar.low, high: bar.high };
    } catch {
        return null;
    }
}

const EXECUTION_BASE_BAR_SPACING = 8;

/** Opacity of order/position/SL/TP lines on the selected chart, and on the other charts. */
const LINE_ALPHA = 0.8;
const DIMMED_LINE_ALPHA = 0.3;

/** Arrow scale used both for drawing and for hover hit-testing (useTradeManager). */
export function getExecutionArrowScale(chart: Pick<IChartApi, 'timeScale'> | null | undefined): number {
    if (!chart) return 1;
    const timeScale = chart.timeScale();
    const logicalRange = timeScale.getVisibleLogicalRange();
    if (!logicalRange) return 1;
    const barsVisible = logicalRange.to - logicalRange.from;
    if (!(barsVisible > 0)) return 1;
    const barSpacing = timeScale.width() / barsVisible;
    return barSpacing < EXECUTION_BASE_BAR_SPACING ? Math.max(0.3, barSpacing / EXECUTION_BASE_BAR_SPACING) : 1;
}

class TradeRenderer implements ISeriesPrimitivePaneRenderer {
    _plugin: TradePlugin;
    _items: TradeRenderItem[];

    constructor(plugin: TradePlugin, items: TradeRenderItem[]) {
        this._plugin = plugin;
        this._items = items;
    }

    draw(target: { useMediaCoordinateSpace: (callback: (scope: any) => void) => void }) {
        try {
            target.useMediaCoordinateSpace((scope: any) => {
                const ctx = scope.context;
                if (!this._items.length) return;

                const rightEdge = scope.mediaSize.width;
                // Cached; only touches the DOM after a badge/container size or visibility change
                const badgeExtents = this._plugin._getBadgeExtents(ctx.canvas);
                const hoveredId = this._plugin._hoveredId;
                const scale = getExecutionArrowScale(this._plugin._chart);

                ctx.save();
                ctx.globalAlpha = LINE_ALPHA;

                const executionCounts = new Map<string, number>();

                this._items.forEach(item => {
                    const { y, direction, id } = item;
                    if (y === null) return;

                    if (item.type === 'EXECUTION') {
                        ctx.globalAlpha = LINE_ALPHA;
                        // An execution is a point on a bar. Without a bar (x === null) there is nothing
                        // to draw - never fall through to the horizontal POSITION/ORDER line below.
                        if (item.x === undefined || item.x === null) return;
                        this._drawExecutionArrow(ctx, item.x, item.arrowY ?? y, direction, scale, executionCounts);
                        return;
                    }

                    let color = direction === 'BUY' ? '#2962ff' : '#f23645';
                    if (item.isDashed || item.id.endsWith('_SL')) {
                        color = '#facc15'; // solid yellow for SL
                    }
                    if (item.id.endsWith('_TP')) {
                        color = '#089981'; // solid green for TP
                    }
                    ctx.strokeStyle = color;
                    ctx.lineWidth = 1;
                    ctx.setLineDash([]); // always solid
                    // Not the selected chart: faint lines so the chart stays readable
                    ctx.globalAlpha = this._plugin._dimmed ? DIMMED_LINE_ALPHA : LINE_ALPHA;

                    const extent = badgeExtents.get(id);
                    const badgeStart = extent ? extent.start : rightEdge;
                    const badgeEnd = extent ? extent.end : rightEdge;

                    // For POSITION and ORDER
                    ctx.beginPath();
                    ctx.moveTo(0, y);
                    ctx.lineTo(Math.max(0, badgeStart), y);
                    ctx.stroke();

                    if (badgeEnd < rightEdge) {
                        ctx.beginPath();
                        ctx.moveTo(badgeEnd, y);
                        ctx.lineTo(rightEdge, y);
                        ctx.stroke();
                    }

                    // Only draw connecting line if this specific badge is hovered
                    if (hoveredId === id && item.parentY !== undefined && item.parentY !== null) {
                        const lineX = badgeStart - 12;
                        ctx.save();
                        ctx.strokeStyle = color; // use the badge's color (yellow for SL)
                        ctx.fillStyle = '#1e293b'; // center of bubble matches chart bg
                        ctx.lineWidth = 1;
                        ctx.setLineDash([]); // solid line

                        // Vertical line
                        ctx.beginPath();
                        ctx.moveTo(lineX, item.parentY);
                        ctx.lineTo(lineX, y);
                        ctx.stroke();

                        // Bubble at parent price
                        ctx.beginPath();
                        ctx.arc(lineX, item.parentY, 3, 0, 2 * Math.PI);
                        ctx.fill();
                        ctx.stroke();

                        // Bubble at SL/TP price
                        ctx.beginPath();
                        ctx.arc(lineX, y, 3, 0, 2 * Math.PI);
                        ctx.fill();
                        ctx.stroke();

                        ctx.restore();
                    }
                });

                ctx.globalAlpha = LINE_ALPHA;
                // Draw Hovered Execution Sideways Arrows
                this._plugin._hoveredExecutions.forEach(exec => {
                    const { x, y, direction } = exec;
                    const size = 5;

                    ctx.save();
                    ctx.beginPath();
                    ctx.moveTo(x - size - 2, y - size); // Top left
                    ctx.lineTo(x - 2, y);               // Middle tip (slightly offset from crosshair)
                    ctx.lineTo(x - size - 2, y + size); // Bottom left

                    ctx.lineJoin = 'round';
                    ctx.lineCap = 'round';

                    // White outline
                    ctx.lineWidth = 5;
                    ctx.strokeStyle = '#ffffff';
                    ctx.stroke();

                    // Vibrant inner stroke
                    ctx.lineWidth = 2.5;
                    ctx.strokeStyle = direction === 'BUY' ? '#007aff' : '#ff3b30';
                    ctx.stroke();

                    ctx.restore();
                });

                ctx.setLineDash([]);
                ctx.restore();
            });
        } catch (err) {
            console.error('TradeRenderer draw error:', err);
        }
    }

    _drawExecutionArrow(
        ctx: CanvasRenderingContext2D,
        x: number,
        anchorY: number,
        direction: OrderDirection,
        scale: number,
        executionCounts: Map<string, number>
    ) {
        // Draw sleek modern chevron arrow for executions
        ctx.save();

        const key = `${Math.round(x)}_${direction}`;
        const count = executionCounts.get(key) || 0;
        executionCounts.set(key, count + 1);

        const isBuy = direction === 'BUY';

        // Stack offset calculation
        const stackOffset = count * 8 * scale;
        const yPos = isBuy ? anchorY + stackOffset : anchorY - stackOffset;

        ctx.fillStyle = isBuy ? '#007aff' : '#ff3b30';
        ctx.beginPath();

        const h = 8 * scale;
        const w = 4 * scale;
        const offset = 6 * scale;

        if (isBuy) {
            // Up Triangle BELOW the candle low
            ctx.moveTo(x, yPos + offset);
            ctx.lineTo(x + w, yPos + offset + h);
            ctx.lineTo(x - w, yPos + offset + h);
        } else {
            // Down Triangle ABOVE the candle high
            ctx.moveTo(x, yPos - offset);
            ctx.lineTo(x + w, yPos - offset - h);
            ctx.lineTo(x - w, yPos - offset - h);
        }
        ctx.closePath();
        ctx.fill();

        ctx.lineWidth = Math.max(0.8, 1.5 * scale);
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();

        ctx.restore();
    }
}

class TradePaneView implements ISeriesPrimitivePaneView {
    _plugin: TradePlugin;

    constructor(plugin: TradePlugin) {
        this._plugin = plugin;
    }

    zOrder(): SeriesPrimitivePaneViewZOrder {
        return 'top';
    }

    renderer(): ISeriesPrimitivePaneRenderer {
        try {
            return new TradeRenderer(this._plugin, this._plugin._getViewData());
        } catch(e) {
            console.error('TradePaneView renderer error:', e);
            return new TradeRenderer(this._plugin, []);
        }
    }
}

class TradeAxisView implements ISeriesPrimitiveAxisView {
    _plugin: TradePlugin;
    _exec: { x: Coordinate, y: Coordinate, direction: OrderDirection, price: number };

    constructor(plugin: TradePlugin, exec: { x: Coordinate, y: Coordinate, direction: OrderDirection, price: number }) {
        this._plugin = plugin;
        this._exec = exec;
    }

    coordinate(): number {
        return this._exec.y;
    }

    text(): string {
        return this._plugin._series ? this._plugin._series.priceFormatter().format(this._exec.price) : '';
    }

    textColor(): string {
        return '#ffffff';
    }

    backColor(): string {
        return this._exec.direction === 'BUY' ? '#007aff' : '#ff3b30';
    }
}

/**
 * Draws position/order lines (with gaps for their DOM badges) and execution arrows.
 *
 * Invalidation model (lightweight-charts primitives):
 * - updateAllViews() is called by the chart before every main-pane paint. It ONLY marks the cached
 *   view data stale; it must never call requestUpdate(), otherwise every paint schedules another
 *   paint (endless 60fps repaint loop).
 * - Setters (setItems, setHoveredId, setHoveredExecutions, registerBadgeRef) change plugin state and
 *   are the only places that call requestUpdate().
 * - Badge DOM writes (top/display) happen only when the value changes; badge extents are measured
 *   only after a badge/container resize or visibility change, so a normal frame does no layout work.
 */
export class TradePlugin implements ISeriesPrimitive<Time> {
    _chart: IChartApi | null;
    _series: ISeriesApi<"Candlestick"> | null;
    _paneViews: TradePaneView[];
    _requestUpdate: () => void;
    _items: ChartMarker[];
    _badgeRefs: Map<string, React.RefObject<HTMLDivElement | null>>;
    _hoveredId: string | null;
    _hoveredExecutions: HoveredExecution[] = [];
    _dimmed = false;

    _viewData: TradeRenderItem[] = [];
    _viewDataDirty = true;
    _layoutDirty = true;
    _badgeExtents = new Map<string, BadgeExtent>();
    _badgeStyles = new Map<string, BadgeStyleState>();
    _resizeObserver: ResizeObserver | null = null;
    _observedBadges = new Map<string, Element>();
    _observedContainers = new Set<Element>();

    constructor() {
        this._chart = null;
        this._series = null;
        this._paneViews = [new TradePaneView(this)];
        this._requestUpdate = () => {};
        this._items = [];
        this._badgeRefs = new Map();
        this._hoveredId = null;
    }

    setItems(items: ChartMarker[]) {
        this._items = items;

        // Prune badge state for markers that no longer exist
        const ids = new Set(items.map(item => item.id));
        for (const id of [...this._badgeRefs.keys()]) {
            if (!ids.has(id)) this._forgetBadge(id);
        }

        this._viewDataDirty = true;
        this._layoutDirty = true; // labels/sizes may have changed with the new items
        this._requestUpdate();
    }

    setHoveredId(id: string | null) {
        if (this._hoveredId !== id) {
            this._hoveredId = id;
            this._requestUpdate();
        }
    }

    /** Faint order/SL/TP lines (used on charts other than the selected one). */
    setDimmed(dimmed: boolean) {
        if (this._dimmed === dimmed) return;
        this._dimmed = dimmed;
        this._requestUpdate();
    }

    setHoveredExecutions(executions: HoveredExecution[]) {
        // Called on every crosshair move; avoid a full repaint when nothing is/was hovered
        if (executions.length === 0 && this._hoveredExecutions.length === 0) return;
        this._hoveredExecutions = executions;
        this._requestUpdate();
    }

    registerBadgeRef(id: string, ref: React.RefObject<HTMLDivElement | null>) {
        this._badgeRefs.set(id, ref);
        this._observeBadge(id, ref.current);
        this._viewDataDirty = true; // position/show the (possibly new) element on the next paint
        this._layoutDirty = true;
        this._requestUpdate();
    }

    attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time, "Candlestick">) {
        this._chart = chart as IChartApi;
        this._series = series;
        this._requestUpdate = requestUpdate;
        this._viewDataDirty = true;
        this._layoutDirty = true;
    }

    detached() {
        this._chart = null;
        this._series = null;
        this._requestUpdate = () => {};
        if (this._resizeObserver) this._resizeObserver.disconnect();
        this._resizeObserver = null;
        this._observedBadges.clear();
        this._observedContainers.clear();
    }

    updateAllViews() {
        // Invalidate only. Calling requestUpdate() here would schedule a new paint from inside the
        // paint cycle and loop forever.
        this._viewDataDirty = true;
    }

    paneViews(): readonly ISeriesPrimitivePaneView[] {
        return this._paneViews;
    }

    priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
        if (!this._hoveredExecutions.length) return [];
        return this._hoveredExecutions.map(exec => new TradeAxisView(this, exec));
    }

    _getViewData(): TradeRenderItem[] {
        if (!this._viewDataDirty) return this._viewData;
        try {
            this._viewData = this._computeViewData();
            this._viewDataDirty = false;
        } catch(e) {
            console.error('TradePlugin _getViewData error:', e);
            this._viewData = [];
        }
        return this._viewData;
    }

    _computeViewData(): TradeRenderItem[] {
        if (!this._series || !this._chart) return [];
        const series = this._series;
        const timeScale = this._chart.timeScale();
        const result: TradeRenderItem[] = [];
        const badgeRight = `${this._priceAxisWidth() + BADGE_AXIS_CLEARANCE}px`;

        for (const item of this._items) {
            const y = series.priceToCoordinate(item.price);

            if (item.type === 'EXECUTION') {
                // Executions are only drawn on an existing bar; no time or no bar -> not drawn.
                if (y === null || item.time === undefined || item.time === null) continue;
                const x = timeScale.timeToCoordinate(item.time);
                if (x === null) continue;

                // Anchor to the live bar (its high/low keeps moving while the candle is forming)
                const bar = findSeriesBarAtTime(this._chart, series, item.time);
                const low = bar ? bar.low : item.candleLow;
                const high = bar ? bar.high : item.candleHigh;
                let arrowY: Coordinate | null = y;
                if (item.direction === 'BUY' && low !== undefined) {
                    arrowY = series.priceToCoordinate(low) ?? y;
                } else if (item.direction === 'SELL' && high !== undefined) {
                    arrowY = series.priceToCoordinate(high) ?? y;
                }

                result.push({ y, direction: item.direction, id: item.id, type: item.type, x, arrowY });
                continue;
            }

            this._syncBadgeStyle(item.id, y, badgeRight);
            if (y === null) continue;

            const parentY = item.parentPrice ? series.priceToCoordinate(item.parentPrice) : null;
            result.push({
                y,
                direction: item.direction,
                id: item.id,
                type: item.type,
                isDashed: item.isDashed,
                parentY,
            });
        }

        return result;
    }

    _priceAxisWidth(): number {
        try {
            const w = this._chart?.priceScale('right').width();
            return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : DEFAULT_PRICE_AXIS_WIDTH;
        } catch {
            return DEFAULT_PRICE_AXIS_WIDTH;
        }
    }

    /** Positions the DOM badge for `id`, writing styles only when they actually change. */
    _syncBadgeStyle(id: string, y: Coordinate | null, right: string | null = null) {
        const el = this._badgeRefs.get(id)?.current;
        if (!el) return;

        const display = y === null ? 'none' : 'flex';
        const top = y === null ? null : `${y}px`;
        const prev = this._badgeStyles.get(id);
        const sameEl = !!prev && prev.el === el;

        if (!sameEl || prev!.display !== display) {
            el.style.display = display;
            this._layoutDirty = true; // visibility affects the measured extents
        }
        if (top !== null && (!sameEl || prev!.top !== top)) {
            el.style.top = top;
        }
        if (right !== null && (!sameEl || prev!.right !== right)) {
            el.style.right = right;
            this._layoutDirty = true; // the badge moved sideways
        }
        this._badgeStyles.set(id, {
            el,
            display,
            top: top ?? (sameEl ? prev!.top : null),
            right: right ?? (sameEl ? prev!.right : null),
        });

        if (!sameEl) this._observeBadge(id, el);
    }

    /**
     * Horizontal badge extents relative to the pane canvas. Badges sit at a fixed horizontal
     * position, so this is only re-measured after a resize/visibility/content change.
     */
    _getBadgeExtents(canvas: HTMLCanvasElement | null | undefined): Map<string, BadgeExtent> {
        if (!this._layoutDirty) return this._badgeExtents;
        this._layoutDirty = false;
        this._badgeExtents.clear();

        const elements: [string, HTMLElement][] = [];
        this._badgeRefs.forEach((ref, id) => {
            if (ref.current) elements.push([id, ref.current]);
        });
        if (!elements.length) return this._badgeExtents;

        const canvasLeft = canvas && typeof canvas.getBoundingClientRect === 'function'
            ? canvas.getBoundingClientRect().left
            : 0;
        for (const [id, el] of elements) {
            const rect = el.getBoundingClientRect();
            if (!(rect.width > 0)) continue; // hidden badge -> draw the full line
            this._badgeExtents.set(id, { start: rect.left - canvasLeft, end: rect.right - canvasLeft });
        }
        return this._badgeExtents;
    }

    _getResizeObserver(): ResizeObserver | null {
        if (this._resizeObserver) return this._resizeObserver;
        if (typeof ResizeObserver === 'undefined') return null;
        this._resizeObserver = new ResizeObserver(() => {
            this._layoutDirty = true;
            this._requestUpdate();
        });
        return this._resizeObserver;
    }

    _observeBadge(id: string, el: Element | null) {
        const observer = this._getResizeObserver();
        if (!observer) return;
        const previous = this._observedBadges.get(id);
        if (previous === el) return;
        if (previous) observer.unobserve(previous);
        if (!el) {
            this._observedBadges.delete(id);
            return;
        }
        observer.observe(el);
        this._observedBadges.set(id, el);
        // The chart container width moves every right-anchored badge
        const container = el.parentElement;
        if (container && !this._observedContainers.has(container)) {
            observer.observe(container);
            this._observedContainers.add(container);
        }
    }

    _forgetBadge(id: string) {
        this._badgeRefs.delete(id);
        this._badgeStyles.delete(id);
        this._badgeExtents.delete(id);
        const el = this._observedBadges.get(id);
        if (el && this._resizeObserver) this._resizeObserver.unobserve(el);
        this._observedBadges.delete(id);
    }
}
