import type { 
    IChartApi, 
    ISeriesApi, 
    ISeriesPrimitive, 
    ISeriesPrimitivePaneRenderer, 
    ISeriesPrimitivePaneView,
    Time,
    SeriesPrimitivePaneViewZOrder,
    SeriesAttachedParameter,
    Coordinate
} from 'lightweight-charts';
import type { ChartTarget, ChartScope } from '../types';

export interface VPDataBar {
    time: Time;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

interface VPBin {
    y: Coordinate;
    width: number;
    isPOC: boolean;
}

interface VPRenderData {
    bins: VPBin[];
    viewportWidth: number;
    boxHeight: number;
}

const NUM_BINS = 70;

/**
 * Volume-by-price for one visible bar range, in PRICE space. Independent of the
 * price scale, so it can be cached until the visible bars or the data change.
 */
interface VPProfile {
    minPrice: number;
    maxPrice: number;
    binSize: number;
    volumes: number[];
    maxVol: number;
    pocIndex: number;
}

interface VPProfileCacheEntry {
    fromIndex: number;
    toIndex: number;
    profile: VPProfile | null;
}

function computeProfile(data: VPDataBar[], fromIndex: number, toIndex: number): VPProfile | null {
    let minPrice = Infinity;
    let maxPrice = -Infinity;
    for (let i = fromIndex; i <= toIndex; i++) {
        const bar = data[i];
        if (bar.low < minPrice) minPrice = bar.low;
        if (bar.high > maxPrice) maxPrice = bar.high;
    }

    if (minPrice === Infinity || minPrice === maxPrice) return null;

    const binSize = (maxPrice - minPrice) / NUM_BINS;
    const volumes = new Array(NUM_BINS).fill(0);

    for (let i = fromIndex; i <= toIndex; i++) {
        const bar = data[i];
        const topBin = Math.min(NUM_BINS - 1, Math.floor((bar.high - minPrice) / binSize));
        const bottomBin = Math.max(0, Math.floor((bar.low - minPrice) / binSize));

        const binsCovered = topBin - bottomBin + 1;
        const volPerBin = bar.volume / binsCovered;

        for (let j = bottomBin; j <= topBin; j++) {
            volumes[j] += volPerBin;
        }
    }

    let maxVol = 0;
    let pocIndex = -1;
    for (let i = 0; i < NUM_BINS; i++) {
        if (volumes[i] > maxVol) {
            maxVol = volumes[i];
            pocIndex = i;
        }
    }

    if (maxVol === 0) return null;

    return { minPrice, maxPrice, binSize, volumes, maxVol, pocIndex };
}

class VolumeProfileRenderer implements ISeriesPrimitivePaneRenderer {
    _data: VPRenderData | null;

    constructor(data: VPRenderData | null) {
        this._data = data;
    }

    draw(target: ChartTarget) {
        target.useMediaCoordinateSpace((scope: ChartScope) => {
            const ctx = scope.context;
            if (!this._data || !this._data.bins || this._data.bins.length === 0) return;
            
            const { bins, boxHeight } = this._data;

            ctx.save();
            ctx.globalAlpha = 0.85;

            const leftEdge = 0;

            for (const bin of bins) {
                if (bin.isPOC) {
                    ctx.fillStyle = 'rgba(255, 210, 0, 0.4)'; 
                } else {
                    ctx.fillStyle = 'rgba(41, 98, 255, 0.35)'; 
                }

                const width = bin.width;
                ctx.fillRect(
                    leftEdge, 
                    bin.y - boxHeight / 2, 
                    width, 
                    Math.max(1, boxHeight - 1) 
                );
                
                if (bin.isPOC) {
                    ctx.fillStyle = 'rgba(255, 210, 0, 0.8)';
                    ctx.fillRect(
                        leftEdge, 
                        bin.y - 1, 
                        width, 
                        2
                    );
                }
            }

            ctx.restore();
        });
    }
}

class VolumeProfilePaneView implements ISeriesPrimitivePaneView {
    _plugin: VolumeProfilePlugin;

    constructor(plugin: VolumeProfilePlugin) {
        this._plugin = plugin;
    }

    zOrder(): SeriesPrimitivePaneViewZOrder {
        return 'bottom'; 
    }

    renderer(): ISeriesPrimitivePaneRenderer {
        return new VolumeProfileRenderer(this._plugin._getViewData());
    }
}

export class VolumeProfilePlugin implements ISeriesPrimitive<Time> {
    _chart: IChartApi | null;
    _series: ISeriesApi<"Candlestick"> | null;
    _paneViews: VolumeProfilePaneView[];
    _requestUpdate: () => void;
    _masterData: VPDataBar[];
    _profileCache: VPProfileCacheEntry | null;
    _enabled: boolean;
    _resizeHandler: () => void;

    constructor() {
        this._chart = null;
        this._series = null;
        this._paneViews = [new VolumeProfilePaneView(this)];
        this._requestUpdate = () => {};
        
        this._masterData = [];
        this._profileCache = null;
        this._enabled = false;
        this._resizeHandler = () => this._invalidateCache();
    }

    setEnabled(enabled: boolean) {
        this._enabled = enabled;
        this._invalidateCache();
    }

    setData(data: VPDataBar[]) {
        this._masterData = data;
        this._invalidateCache();
    }

    attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time, "Candlestick">) {
        this._chart = chart as IChartApi;
        this._series = series;
        this._requestUpdate = requestUpdate;

        window.addEventListener('resize', this._resizeHandler);
        // attachPrimitive() does not invalidate the chart by itself.
        this._requestUpdate();
    }

    detached() {
        window.removeEventListener('resize', this._resizeHandler);
        this._chart = null;
        this._series = null;
        this._requestUpdate = () => {};
    }

    // Called by lightweight-charts from inside every light/full paint. Must not call
    // requestUpdate() (that re-arms a full paint from within the paint -> endless
    // repaint loop). Render data is derived lazily in _getViewData().
    updateAllViews() {}

    paneViews(): readonly ISeriesPrimitivePaneView[] {
        return this._paneViews;
    }

    _invalidateCache() {
        this._profileCache = null;
        this._requestUpdate();
    }

    _getViewData(): VPRenderData | null {
        if (!this._enabled || !this._chart || !this._series || this._masterData.length === 0) return null;

        try {
            const timeScale = this._chart.timeScale();
            const visibleRange = timeScale.getVisibleLogicalRange();
            if (!visibleRange) return null;

            const fromIndex = Math.max(0, Math.floor(visibleRange.from ?? 0));
            const toIndex = Math.min(this._masterData.length - 1, Math.ceil(visibleRange.to ?? 0));
            if (toIndex <= fromIndex) return null;

            const profile = this._getProfile(fromIndex, toIndex);
            if (!profile) return null;

            // Project to pixels on EVERY render: the price scale can change (auto-scale
            // after a new high, the user dragging the price axis) while the visible bars
            // and viewport width stay the same. Caching pixels here made bars drift.
            const series = this._series;
            const yTop = series.priceToCoordinate(profile.maxPrice);
            const yBottom = series.priceToCoordinate(profile.minPrice);
            if (yTop === null || yBottom === null) return null;

            const viewportWidth = timeScale.width();
            const maxBarWidthPixels = viewportWidth * 0.25;
            const boxHeight = Math.abs(yBottom - yTop) / NUM_BINS;
            const bins: VPBin[] = [];

            for (let i = 0; i < NUM_BINS; i++) {
                const volume = profile.volumes[i];
                if (volume === 0) continue;

                const binPriceCenter = profile.minPrice + i * profile.binSize + (profile.binSize / 2);
                const y = series.priceToCoordinate(binPriceCenter);
                if (y === null) continue;

                bins.push({
                    y,
                    width: (volume / profile.maxVol) * maxBarWidthPixels,
                    isPOC: i === profile.pocIndex
                });
            }

            return { bins, viewportWidth, boxHeight };
        } catch (e) {
            return null;
        }
    }

    /** Price-space profile of bars [fromIndex, toIndex]; cached until the range or the data changes. */
    _getProfile(fromIndex: number, toIndex: number): VPProfile | null {
        const cached = this._profileCache;
        if (cached && cached.fromIndex === fromIndex && cached.toIndex === toIndex) {
            return cached.profile;
        }
        const profile = computeProfile(this._masterData, fromIndex, toIndex);
        this._profileCache = { fromIndex, toIndex, profile };
        return profile;
    }
}
