import React, { useEffect, useMemo, useCallback, useRef, useState } from 'react';
import { useTradeStore } from '../store/useTradeStore';
import type { DataChangedScope, ISeriesApi, MismatchDirection } from 'lightweight-charts';
import type { ChartBar, Timeframe } from '../types';
import { findSeriesBarAtTime, getExecutionArrowScale, type TradePlugin, type ChartMarker } from '../lib/TradePlugin';
import { barTimeToSeconds, buildExecutionMarkers, indexSeriesBars } from '../lib/executionMarkers';
import { useTickerTz } from './useTickerTz';

interface UseTradeManagerParams {
  ticker: string;
  timeframe: Timeframe;
  showEth?: boolean;
  chartData: ChartBar[];
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  chartRef: React.MutableRefObject<any>; // IChartApi
  priceSeriesRef: React.MutableRefObject<ISeriesApi<'Candlestick'> | null>;
  tradePluginRef: React.MutableRefObject<TradePlugin | null>;
  pluginVersion: number;
}

/** How long a position/market-order badge is kept after it disappeared (backend netting anti-flicker). */
export const BADGE_EXIT_DELAY_MS = 500;

interface ExitDelayState<T> {
  key: string;
  items: T[];
  /** id -> timestamp (ms) at which the item disappeared from the raw list; only lingering items */
  goneAt: Map<string, number>;
}

/**
 * Anti-flicker for Capital.com netting, which deletes the legs before it creates the netted leg.
 * When the raw list becomes empty, the previously displayed items stay visible for `delayMs`
 * measured from the moment EACH item disappeared (new raw arrays do not restart the delay).
 * Any non-empty raw list is shown immediately, and a new `key` (ticker) resets the state.
 */
export function reduceExitDelay<T>(
  prev: ExitDelayState<T> | null,
  raw: T[],
  key: string,
  now: number,
  delayMs: number,
  getId: (item: T) => string
): ExitDelayState<T> {
  if (!prev || prev.key !== key || raw.length > 0) {
    return { key, items: raw, goneAt: new Map() };
  }

  const items: T[] = [];
  const goneAt = new Map<string, number>();
  let changed = false;
  for (const item of prev.items) {
    const id = getId(item);
    const since = prev.goneAt.get(id);
    if (since === undefined) changed = true;
    const disappearedAt = since ?? now;
    if (now - disappearedAt < delayMs) {
      items.push(item);
      goneAt.set(id, disappearedAt);
    } else {
      changed = true;
    }
  }
  return changed ? { key, items, goneAt } : prev;
}

function useExitDelayedItems<T>(raw: T[], key: string, getId: (item: T) => string, delayMs = BADGE_EXIT_DELAY_MS): T[] {
  const committedRef = useRef<ExitDelayState<T> | null>(null);
  const [expiryTick, setExpiryTick] = useState(0);

  // Derived during render so a ticker switch never shows the previous ticker's items, not even for one frame
  const state = useMemo(
    () => reduceExitDelay(committedRef.current, raw, key, Date.now(), delayMs, getId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [raw, key, expiryTick, delayMs]
  );

  useEffect(() => {
    committedRef.current = state;
    if (state.goneAt.size === 0) return;
    const nextExpiry = Math.min(...state.goneAt.values()) + delayMs;
    const timer = setTimeout(() => setExpiryTick(t => t + 1), Math.max(0, nextExpiry - Date.now()));
    return () => clearTimeout(timer);
  }, [state, delayMs]);

  return state.items;
}

const nettedItemId = (item: any): string => String(item.dealId || item.dealReference || '');

/** Time of the last bar in the series, O(log n) and without copying the data array. */
function getLastSeriesBarTime(series: ISeriesApi<'Candlestick'>): unknown {
  try {
    if (typeof series.dataByIndex === 'function') {
      return series.dataByIndex(Number.MAX_SAFE_INTEGER, -1 as MismatchDirection /* NearestLeft */)?.time;
    }
    const data = series.data();
    return data.length ? data[data.length - 1].time : undefined;
  } catch {
    return undefined;
  }
}

export function useTradeManager({
  ticker,
  timeframe,
  showEth = false,
  chartData,
  chartContainerRef,
  chartRef,
  priceSeriesRef,
  tradePluginRef,
  pluginVersion,
}: UseTradeManagerParams) {
  const positions = useTradeStore((state) => state.positions);
  const pendingOrders = useTradeStore((state) => state.pendingOrders);

  // Filter positions and orders for this ticker
  const tickerPositions = useMemo(() => 
    positions.filter(p => p.epic === ticker),
    [positions, ticker]
  );

  const tickerOrders = useMemo(() => 
    // PENDING = awaiting confirmation (market + working); WORKING = resting LIMIT/STOP at the broker
    Object.values(pendingOrders).filter(o => o.epic === ticker && (o.status === 'PENDING' || o.status === 'WORKING')),
    [pendingOrders, ticker]
  );

  const executions = useTradeStore((state) => state.executions);
  const tickerExecutions = useMemo(() => 
    executions.filter(e => e.epic === ticker),
    [executions, ticker]
  );

  // --- VISUAL FIFO NETTING ---
  const rawNettedItems = useMemo(() => {
    const longs: any[] = [];
    const shorts: any[] = [];

    tickerPositions.forEach(p => {
      const clone = { ...p, isPending: false };
      if (p.direction === 'BUY') longs.push(clone);
      else shorts.push(clone);
    });

    tickerOrders.filter(o => o.type === 'MARKET').forEach(o => {
      const clone = { ...o, isPending: true };
      if (o.direction === 'BUY') longs.push(clone);
      else shorts.push(clone);
    });

    while (longs.length > 0 && shorts.length > 0) {
      let oldestLong = longs[0];
      let oldestShort = shorts[0];
      
      if (oldestLong.size > oldestShort.size) {
        oldestLong.size -= oldestShort.size;
        shorts.shift(); 
      } else if (oldestLong.size < oldestShort.size) {
        oldestShort.size -= oldestLong.size;
        longs.shift(); 
      } else {
        longs.shift();
        shorts.shift();
      }
    }

    return [...longs, ...shorts];
  }, [tickerPositions, tickerOrders]);

  // Prevent flicker during Capital.com backend netting (which deletes legs before creating the netted leg).
  // Keyed by ticker so a symbol switch drops the previous symbol's badges immediately.
  const debouncedNettedItems = useExitDelayedItems(rawNettedItems, ticker, nettedItemId);

  const nonMarketOrders = useMemo(() => 
    tickerOrders.filter(o => o.type !== 'MARKET'),
  [tickerOrders]);

  const [dragPreview, setDragPreview] = React.useState<{ id: string, price: number } | null>(null);

  // --- EXECUTION MARKERS ---
  // Live candles are added with series.update() and never reach chartData, so executions are resolved
  // against the series data. Re-resolve when the series gets a new bar or is reset (setData); ticks
  // inside the current candle don't matter here because TradePlugin anchors arrows to the live bar.
  const [seriesDataVersion, setSeriesDataVersion] = useState(0);
  const hasExecutionsRef = useRef(false);
  useEffect(() => {
    hasExecutionsRef.current = tickerExecutions.length > 0;
  }, [tickerExecutions]);

  const priceSeries = priceSeriesRef.current;
  useEffect(() => {
    const series = priceSeriesRef.current;
    if (!series || typeof series.subscribeDataChanged !== 'function') return;

    let lastBarTime = getLastSeriesBarTime(series);
    const handleDataChanged = (scope: DataChangedScope) => {
      const currentLast = getLastSeriesBarTime(series);
      if (scope === 'update' && currentLast === lastBarTime) return; // tick inside the current candle
      lastBarTime = currentLast;
      if (hasExecutionsRef.current) setSeriesDataVersion(v => v + 1);
    };

    series.subscribeDataChanged(handleDataChanged);
    // The series may have received data (setData earlier in this commit) before we subscribed
    if (hasExecutionsRef.current) setSeriesDataVersion(v => v + 1);
    return () => {
      try { series.unsubscribeDataChanged(handleDataChanged); } catch (_) {}
    };
  }, [priceSeriesRef, priceSeries, pluginVersion]);

  // Which fills are shown, and on which daily bar, depends on the instrument's session rules.
  const tz = useTickerTz(ticker);
  const lastExecutionMarkersRef = useRef<{ key: string; markers: ChartMarker[] }>({ key: '', markers: [] });
  const executionMarkers = useMemo((): ChartMarker[] => {
    const contextKey = `${ticker}|${timeframe}|${showEth}|${tz}`;
    if (tickerExecutions.length === 0) return [];

    const series = priceSeriesRef.current;
    if (!series || typeof series.data !== 'function' || !chartData || chartData.length === 0) return [];

    const seriesBars = series.data();
    // setData() runs in an effect AFTER this render: until then the series still holds the previous
    // chartData (possibly another symbol). Don't resolve against it; the dataChanged subscription
    // re-runs this once the series is updated. Live bars are only ever appended, so the first bar matches.
    const firstChartTime = barTimeToSeconds(chartData[0].time);
    const firstSeriesTime = seriesBars.length > 0 ? barTimeToSeconds(seriesBars[0].time) : null;
    if (firstChartTime === null || firstSeriesTime !== firstChartTime) {
      const previous = lastExecutionMarkersRef.current;
      return previous.key === contextKey ? previous.markers : [];
    }

    const markers = buildExecutionMarkers(tickerExecutions, {
      ticker,
      timeframe,
      showEth,
      bars: indexSeriesBars(seriesBars),
    });
    lastExecutionMarkersRef.current = { key: contextKey, markers };
    return markers;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickerExecutions, ticker, timeframe, showEth, tz, chartData, seriesDataVersion, priceSeries]);

  // Map to ChartMarkers
  // Calculate base markers synchronously via useMemo to prevent race conditions and missing updates
  const baseMarkers = useMemo(() => {
      const posMarkers: ChartMarker[] = debouncedNettedItems.filter(i => !i.isPending).flatMap(p => {
        const markers: ChartMarker[] = [{
          id: p.dealId,
          epic: p.epic,
          price: p.entryPrice,
          direction: p.direction,
          size: p.size,
          type: 'POSITION',
          hasSL: !!p.stopLevel,
          hasTP: !!p.profitLevel
        }];

        if (p.stopLevel) {
          markers.push({
            id: `${p.dealId}_SL`,
            epic: p.epic,
            price: p.stopLevel,
            direction: p.direction === 'BUY' ? 'SELL' : 'BUY',
            size: p.size,
            type: 'ORDER',
            label: 'SL',
            isDashed: true,
            parentPrice: p.entryPrice
          });
        }

        if (p.profitLevel) {
          markers.push({
            id: `${p.dealId}_TP`,
            epic: p.epic,
            price: p.profitLevel,
            direction: p.direction === 'BUY' ? 'SELL' : 'BUY',
            size: p.size,
            type: 'ORDER',
            label: 'TP',
            isDashed: true,
            parentPrice: p.entryPrice
          });
        }

        return markers;
      });

      const marketOrderMarkers: ChartMarker[] = debouncedNettedItems.filter(i => i.isPending).map(o => {
        let price = o.level || 0;
        let label = 'MARKET';
        const shortId = (o.dealReference || o.dealId || '').replace(/^o_/, '').slice(-6).toUpperCase();
        label = `✓ ${shortId}`;

        return {
          id: o.dealId || o.dealReference,
          epic: o.epic,
          price,
          direction: o.direction,
          size: o.size,
          type: 'ORDER',
          label
        };
      });

      const limitOrderMarkers: ChartMarker[] = nonMarketOrders.map(o => {
        const shortId = (o.dealReference || o.dealId || '').replace(/^o_/, '').slice(-6).toUpperCase();
        const prefix = o.type === 'STOP' ? 'STP' : 'LMT';
        return {
          id: o.dealId || o.dealReference,
          epic: o.epic,
          price: o.level || 0,
          direction: o.direction,
          size: o.size,
          type: 'ORDER',
          label: `${prefix} ${shortId}`,
          // Only an order the broker has accepted (it has a dealId) can be moved.
          workingOrder: !!(o.workingOrderId || o.dealId),
        };
      });

      return [...posMarkers, ...marketOrderMarkers, ...limitOrderMarkers, ...executionMarkers];
  }, [debouncedNettedItems, nonMarketOrders, executionMarkers]);

  const markers = useMemo(() => {
    if (!dragPreview) return baseMarkers;
    
    const exists = baseMarkers.some(m => m.id === dragPreview.id);
    if (exists) {
      return baseMarkers.map(m => m.id === dragPreview.id ? { ...m, price: dragPreview.price } : m);
    } else {
      // Create a phantom marker for the new TP or SL being dragged
      const isTP = dragPreview.id.endsWith('_TP');
      const isSL = dragPreview.id.endsWith('_SL');
      const parentId = dragPreview.id.replace('_TP', '').replace('_SL', '');
      const parent = baseMarkers.find(m => m.id === parentId);
      
      if (parent) {
        const phantom: ChartMarker = {
          id: dragPreview.id,
          epic: parent.epic,
          price: dragPreview.price,
          direction: parent.direction === 'BUY' ? 'SELL' : 'BUY',
          size: parent.size,
          type: 'ORDER',
          label: isTP ? 'TP' : 'SL',
          isDashed: true,
          parentPrice: parent.price
        };
        return [...baseMarkers, phantom];
      }
    }
    return baseMarkers;
  }, [baseMarkers, dragPreview]);

  // Expose markers for E2E tests
  if (typeof window !== 'undefined') {
    (window as any).__TEST_MARKERS__ = markers;
    (window as any).__MARKERS__ = markers;
    (window as any).__TEST_CHART_API__ = chartRef?.current;
    (window as any).__TEST_PRICE_SERIES__ = priceSeriesRef?.current;
  }

  // Update TradePlugin
  useEffect(() => {
    if (tradePluginRef.current && typeof tradePluginRef.current.setItems === 'function') {
      tradePluginRef.current.setItems(markers);
    }
  }, [markers, tradePluginRef, pluginVersion]);

  // Toggle the crosshair's horizontal line only when its state changes: applyOptions() repaints the
  // whole chart and the crosshair handler runs on every mouse move.
  const horzLineHiddenRef = useRef(false);
  const setHorzLineVisible = useCallback((visible: boolean) => {
    if (horzLineHiddenRef.current === !visible || !chartRef?.current) return;
    horzLineHiddenRef.current = !visible;
    chartRef.current.applyOptions({ crosshair: { horzLine: { visible, labelVisible: visible } } });
  }, [chartRef]);

  // Subscribe to crosshair move to detect hover over executions
  useEffect(() => {
    if (chartRef?.current && tradePluginRef?.current) {
      const handleCrosshairMove = (param: any) => {
        if (!param.time || !param.point || !priceSeriesRef?.current || !tradePluginRef?.current) {
          setHorzLineVisible(true);
          if (tradePluginRef?.current && typeof tradePluginRef.current.setHoveredExecutions === 'function') {
            tradePluginRef.current.setHoveredExecutions([]);
          }
          return;
        }

        if (typeof window !== 'undefined') (window as any).__MARKERS__ = markers;
        let exactTime: number | undefined;
        if (typeof param.time === 'string') {
          exactTime = new Date(param.time).getTime() / 1000;
        } else if (param.time && typeof param.time === 'object' && 'year' in param.time) {
          exactTime = new Date(Date.UTC(param.time.year, param.time.month - 1, param.time.day)).getTime() / 1000;
        } else if (typeof param.time === 'number') {
          exactTime = param.time;
        }
        
        // Find executions that match this exact candle
        const hovered = markers.filter(m => m.type === 'EXECUTION' && m.time === exactTime);
        if (typeof window !== 'undefined') (window as any).__LAST_HOVERED_RAW__ = hovered;

        if (hovered.length > 0) {
          let closestExec = null;
          let minDistance = Infinity;

          // Same scale and anchoring as TradePlugin so the hit zone matches the drawn arrow
          const scale = getExecutionArrowScale(chartRef.current);

          const executionCounts = new Map<string, number>();

          // Don't just use `hovered`, we need to check ALL executions for true 2D distance.
          // Wait, hovered already filters by `m.time === exactTime`, which restricts us to the EXACT candle.
          // That's actually fine as long as we also verify X distance, but if the user hovers slightly off 
          // horizontally, `exactTime` might be a different candle.
          // Let's rely on calculating the exact screen `x` for the markers that matched `exactTime` 
          // AND ensure the mouse is within a 15px radius of the marker's center.
          for (const hMarker of hovered) {
            const execData = tickerExecutions.find(e => e.id === hMarker.id);
            if (!execData) continue;

            const y = priceSeriesRef.current!.priceToCoordinate(execData.price);
            if (y === null) continue;

            const x = chartRef.current!.timeScale().timeToCoordinate(hMarker.time!);
            if (x === null) continue;

            // Anchor to the live bar (the forming candle's high/low keeps moving), like TradePlugin
            const liveBar = findSeriesBarAtTime(chartRef.current, priceSeriesRef.current, hMarker.time);
            const candleLow = liveBar ? liveBar.low : hMarker.candleLow;
            const candleHigh = liveBar ? liveBar.high : hMarker.candleHigh;
            let arrowY: number = y;
            if (hMarker.direction === 'BUY' && candleLow !== undefined) {
              arrowY = priceSeriesRef.current!.priceToCoordinate(candleLow) ?? y;
            } else if (hMarker.direction === 'SELL' && candleHigh !== undefined) {
              arrowY = priceSeriesRef.current!.priceToCoordinate(candleHigh) ?? y;
            }

            const directionKey = hMarker.direction;
            // Use exact same key as TradePlugin
            const key = `${Math.round(x)}_${directionKey}`;
            const count = executionCounts.get(key) || 0;
            executionCounts.set(key, count + 1);

            const stackOffset = count * 8 * scale;
            if (hMarker.direction === 'BUY') {
              arrowY += stackOffset;
            } else {
              arrowY -= stackOffset;
            }

            const offset = 6 * scale;
            const h = 8 * scale;
            let markerCenterY: number = arrowY;
            if (hMarker.direction === 'BUY') {
              markerCenterY += offset + h / 2;
            } else {
              markerCenterY -= offset + h / 2;
            }

            // Calculate true 2D Euclidean distance to the marker triangle center
            const distX = Math.abs(param.point.x - x);
            const distY = Math.abs(param.point.y - markerCenterY);
            const dist = Math.hypot(distX, distY);

            // Use a strict 2D radius
            if (dist < minDistance && dist <= 15) {
              minDistance = dist;
              closestExec = {
                x: x as any,
                y: y as any,
                price: execData.price,
                direction: execData.direction,
                action: execData.action
              };
            }
          }

          if (closestExec) {
            setHorzLineVisible(false);
            if (typeof tradePluginRef.current.setHoveredExecutions === 'function') {
              tradePluginRef.current.setHoveredExecutions([closestExec]);
              if (typeof window !== 'undefined') (window as any).__TEST_HOVERED_EXECUTIONS__ = [closestExec];
            }
          } else {
            setHorzLineVisible(true);
            if (typeof tradePluginRef.current.setHoveredExecutions === 'function') {
              tradePluginRef.current.setHoveredExecutions([]);
              if (typeof window !== 'undefined') (window as any).__TEST_HOVERED_EXECUTIONS__ = [];
            }
          }
        } else {
          setHorzLineVisible(true);
          if (typeof tradePluginRef.current.setHoveredExecutions === 'function') {
            tradePluginRef.current.setHoveredExecutions([]);
            if (typeof window !== 'undefined') (window as any).__TEST_HOVERED_EXECUTIONS__ = [];
          }
        }
      };
      
      chartRef.current.subscribeCrosshairMove(handleCrosshairMove);
      return () => {
        try {
          chartRef.current?.unsubscribeCrosshairMove(handleCrosshairMove);
        } catch(e) {}
      };
    }
  }, [tickerExecutions, markers, priceSeriesRef, chartRef, tradePluginRef, pluginVersion, setHorzLineVisible]);

  // Register badge refs
  const handleRegisterBadge = useCallback((id: string, ref: React.RefObject<HTMLDivElement | null>) => {
    if (tradePluginRef.current && typeof tradePluginRef.current.registerBadgeRef === 'function') {
      tradePluginRef.current.registerBadgeRef(id, ref);
    }
  }, [tradePluginRef, pluginVersion]);

  const onDragMarker = useCallback((id: string, clientY: number) => {
    if (!chartContainerRef.current || !priceSeriesRef.current) return;
    const rect = chartContainerRef.current.getBoundingClientRect();
    const y = clientY - rect.top;
    const price = priceSeriesRef.current.coordinateToPrice(y as any);
    if (price !== null) {
      setDragPreview({ id, price });
    }
  }, [chartContainerRef, priceSeriesRef]);

  const onDropMarker = useCallback((id: string) => {
    if (dragPreview && dragPreview.id === id) {
      const dealId = id.replace('_SL', '').replace('_TP', '');
      if (id.endsWith('_SL')) {
        useTradeStore.getState().updatePositionStopLoss(dealId, dragPreview.price);
      } else if (id.endsWith('_TP')) {
        useTradeStore.getState().updatePositionTakeProfit(dealId, dragPreview.price);
      } else if (baseMarkers.some(m => m.id === id && m.workingOrder)) {
        useTradeStore.getState().moveWorkingOrder(id, dragPreview.price);
      }
    }
    setDragPreview(null);
  }, [dragPreview, baseMarkers]);

  // PnL calculation has been decoupled and moved to TradeControls.tsx to prevent re-renders
  const realizedPnL = 0; 
  const unrealizedPnL = 0;

  const onHoverMarker = useCallback((id: string | null) => {
    if (tradePluginRef.current && typeof tradePluginRef.current.setHoveredId === 'function') {
      tradePluginRef.current.setHoveredId(id);
    }
  }, [tradePluginRef, pluginVersion]);

  return {
    markers,
    handleRegisterBadge,
    realizedPnL,
    unrealizedPnL,
    onDragMarker,
    onDropMarker,
    onHoverMarker
  };
}
