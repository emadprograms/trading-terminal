import React, { useState, useEffect, useRef, useMemo } from 'react';
import type { IChartApi, ISeriesApi, LogicalRange, CandlestickData } from 'lightweight-charts';
import type { ChartBar, GroupColor, RawBar, Timeframe, HistoryPrependState } from '../types';
import { fetchMarketData, fetchHistoricalChunk } from '../lib/db';
import { resampleData } from '../lib/resampling';
import { useTickerTz } from './useTickerTz';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { wsManager } from '../lib/ws-manager';
import { useSessionStore } from '../store/useSessionStore';
import { syncCoordinator } from '../lib/sync-coordinator';
import { compareBarTimes, parseBarTimeMs } from '../lib/live-bars';

/**
 * Merges an older history chunk into the current bars: chronological (UTC)
 * order, one bar per timestamp, current bars win on duplicates.
 * Bar times are "YYYY-MM-DD HH:MM:SS" UTC strings; never sort them with
 * `new Date(str)` (local-time parse in V8, Invalid Date in older JSC).
 */
export function mergeHistoryBars(older: RawBar[], current: RawBar[]): RawBar[] {
  const combined = [...current, ...older];
  combined.sort((a, b) => compareBarTimes(a.time, b.time)); // stable: current first on ties
  const seen = new Set<string | number>();
  const merged: RawBar[] = [];
  for (const bar of combined) {
    const ms = parseBarTimeMs(bar.time);
    const key = Number.isFinite(ms) ? ms : bar.time;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(bar);
    }
  }
  return merged;
}

/** Wait before fetching the 30-min companion, so stepping through symbols does not fetch each one passed. */
const COMPANION_DELAY_MS = 300;

interface UseChartDataParams {
  initialTicker: string;
  initialTf: Timeframe;
  initialEth: boolean;
  groupColor: GroupColor;
  groupTicker?: string;
  chartRef: React.MutableRefObject<IChartApi | null>;
  priceSeriesRef: React.MutableRefObject<ISeriesApi<'Candlestick'> | null>;
  onTimeframeChange?: (id: number, tf: Timeframe) => void;
  onTickerChange?: (ticker: string) => void;
  id: number;
}

export function useChartData({
  initialTicker,
  initialTf,
  initialEth,
  groupColor,
  groupTicker,
  chartRef,
  priceSeriesRef,
  onTimeframeChange,
  id,
}: UseChartDataParams) {
  const chartId = id.toString();
  
  // Derive ticker atomically from Workspace Store
  const ticker = useWorkspaceStore((state) => {
    const group = state.groups[chartId] || 'none';
    if (group !== 'none' && state.groupTickers[group]) {
      return state.groupTickers[group];
    }
    return state.tickers[chartId] || initialTicker;
  });

  const setStoreTicker = useWorkspaceStore(state => state.setTicker);
  const setStoreTimeframe = useWorkspaceStore(state => state.setTimeframe);

  const setTicker = (newTicker: string) => {
    setStoreTicker(chartId, newTicker);
  };

  const [localMasterData, setLocalMasterData] = useState<RawBar[]>([]);
  const [timeframe, setTimeframeLocal] = useState<Timeframe>(initialTf || '1H');
  const [stitchingError, setStitchingError] = useState<{ description: string; reason: string } | null>(null);

  const setTimeframe = (tf: Timeframe) => {
    setTimeframeLocal(tf);
    setStoreTimeframe(chartId, tf);
  };
  const [showEth, setShowEth] = useState<boolean>(initialEth || false);

  // Initialize timeframe in store on mount
  useEffect(() => {
    setStoreTimeframe(chartId, timeframe);
  }, []);

  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const earliestLoadedDateRef = useRef<string | null>(null);
  const hasReachedHistoryEndRef = useRef<boolean>(false);
  const pendingHistoryPrependRef = useRef<HistoryPrependState | null>(null);

  // Symbol/timeframe that localMasterData currently belongs to.
  const dataTimeframeRef = useRef(timeframe);
  const dataTickerRef = useRef(ticker);
  // In-flight infinite-scroll request (ref, not state: a state flag read from a
  // render closure let two range events start two fetches).
  const historyRequestRef = useRef<object | null>(null);
  const isFirstRender = useRef(true);

  const isAuthenticated = useSessionStore((state) => state.isAuthenticated);

  // WebSocket Subscription (Now handled by SyncCoordinator for initial load, 
  // but we still need to cleanup on unmount or ticker change)
  // Exactly one subscribe/unsubscribe pair per chart and symbol. syncTicker's
  // own subscription is balanced inside syncTicker, so timeframe changes and
  // re-login no longer leak refcounts.
  useEffect(() => {
    if (!ticker) return;
    wsManager.subscribe(ticker);
    return () => {
      console.log(`[useChartData] Cleanup: Unsubscribing from ${ticker}`);
      wsManager.unsubscribe(ticker);
    };
  }, [ticker]);

  // Report timeframe to parent
  useEffect(() => {
    if (onTimeframeChange) onTimeframeChange(id, timeframe);
  }, [timeframe, id, onTimeframeChange]);

  if (typeof window !== 'undefined') {
    console.log(`BROWSER: useChartData eval - ticker: ${ticker}, timeframe: ${timeframe}, showEth: ${showEth}, id: ${id}`);
  }

  // Force re-render when syncCoordinator finishes background fetching
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!ticker) return;
    const unsubMain = syncCoordinator.subscribe(ticker, timeframe, () => {
      setTick(t => t + 1);
    });
    
    let unsubIntra = () => {};
    if (timeframe === '1D') {
      unsubIntra = syncCoordinator.subscribe(ticker, '30min', () => {
        setTick(t => t + 1);
      });
    }

    return () => { 
      unsubMain(); 
      unsubIntra();
    };
  }, [ticker, timeframe]);

  // Initial data fetch + Sync
  useEffect(() => {
    if (!isAuthenticated) {
      console.log(`[useChartData] Waiting for authentication before syncing ${ticker}...`);
      return;
    }

    pendingHistoryPrependRef.current = null;
    // New symbol/timeframe (or re-login): forget the previous context's paging state.
    historyRequestRef.current = null;
    earliestLoadedDateRef.current = null;
    hasReachedHistoryEndRef.current = false;
    let cancelled = false;
    const abortController = new AbortController();

    async function load() {
      setLocalMasterData([]);
      setIsLoadingHistory(true);
      
      const targetCandles = 1000;
      
      try {
        const data = await syncCoordinator.syncTicker(
          ticker, 
          timeframe, 
          new Date().toISOString(), 
          targetCandles,
          (cachedData) => {
            if (cancelled) return;
            console.log(`[useChartData] Instant cache hit for ${ticker}`);
            if (cachedData && cachedData.length > 0) {
              earliestLoadedDateRef.current = cachedData[0].time;
            }
            dataTimeframeRef.current = timeframe;
            dataTickerRef.current = ticker;
            setLocalMasterData(cachedData as RawBar[]);
            setIsLoadingHistory(false);
          },
          abortController.signal
        );
        
        if (cancelled) return;
        
        console.log(`[useChartData] Synced ${data?.length || 0} bars for ${ticker}`);
        if (data && data.length > 0) {
          earliestLoadedDateRef.current = data[0].time;
          hasReachedHistoryEndRef.current = false;
        }
        dataTimeframeRef.current = timeframe;
        dataTickerRef.current = ticker;
        setLocalMasterData((prev: RawBar[]) => {
          if (prev === data) return prev;
          if (prev.length === data?.length && prev[prev.length - 1]?.time === data[data.length - 1]?.time && prev[0]?.time === data[0]?.time) {
            return prev;
          }
          return data as RawBar[];
        });
        setStitchingError(null);
      } catch (err: any) {
        if (cancelled) return;
        if (err.name === 'DataStitchingError') {
          setStitchingError({ description: err.description, reason: err.reason });
        } else {
          console.error(`[useChartData] Sync failed for ${ticker}:`, err);
        }
      } finally {
        setIsLoadingHistory(false);
      }
    }
    load();
    return () => { 
      cancelled = true; 
      abortController.abort();
    };
  }, [ticker, timeframe, isAuthenticated]);

  // US session rules apply only once the broker's market details identify a US
  // equity, which is usually after the candles are already on screen.
  const hasUsSessions = useTickerTz(ticker) === 'America/New_York';

  // The RTH-only daily view of a US equity is rebuilt from 30-min bars. The sync
  // fetches them itself only for an instrument classified by then.
  useEffect(() => {
    if (!isAuthenticated || !ticker || timeframe !== '1D' || !hasUsSessions) return;
    const timer = setTimeout(() => { void syncCoordinator.ensureIntradayCompanion(ticker); }, COMPANION_DELAY_MS);
    return () => clearTimeout(timer);
  }, [ticker, timeframe, isAuthenticated, hasUsSessions]);

  // Trigger sync on tab visibility, network recovery, or WebSocket reconnect to bridge any offline gaps
  useEffect(() => {
    if (!isAuthenticated || !ticker) return;

    let cancelled = false;

    const triggerSync = async (reason: string, skipSubscribe = false) => {
      console.log(`[useChartData] Visibility/Network/WS event (${reason}): Triggering sync for ${ticker} (${timeframe})`);
      setIsLoadingHistory(true);
      const targetCandles = 1000;
      
      try {
        const data = await syncCoordinator.syncTicker(
          ticker,
          timeframe,
          new Date().toISOString(),
          targetCandles,
          undefined,
          undefined,
          skipSubscribe
        );
        
        if (cancelled) return;
        
        console.log(`[useChartData] Sync triggered by ${reason} completed. Received ${data?.length || 0} bars.`);
        if (data && data.length > 0) {
          const sameContext = dataTickerRef.current === ticker && dataTimeframeRef.current === timeframe;
          const firstTime = data[0].time;
          dataTickerRef.current = ticker;
          dataTimeframeRef.current = timeframe;
          if (sameContext) {
            // Keep history the user already paged in (older than the synced window).
            const prevEarliest = earliestLoadedDateRef.current;
            if (!prevEarliest || compareBarTimes(firstTime, prevEarliest) < 0) {
              earliestLoadedDateRef.current = firstTime;
            }
            setLocalMasterData(prev => {
              const older = prev.filter(b => compareBarTimes(b.time, firstTime) < 0);
              return older.length > 0 ? [...older, ...(data as RawBar[])] : (data as RawBar[]);
            });
          } else {
            earliestLoadedDateRef.current = firstTime;
            hasReachedHistoryEndRef.current = false;
            setLocalMasterData(data as RawBar[]);
          }
        }
        setStitchingError(null);
      } catch (err: any) {
        if (cancelled) return;
        if (err.name === 'DataStitchingError') {
          setStitchingError({ description: err.description, reason: err.reason });
        } else {
          console.error(`[useChartData] Sync failed for ${ticker}:`, err);
        }
      } finally {
        setIsLoadingHistory(false);
      }
    };

    const handleSyncOnActivity = () => {
      if (document.visibilityState === 'visible' && window.navigator.onLine) {
        triggerSync('visibility/online', true);
      }
    };

    document.addEventListener('visibilitychange', handleSyncOnActivity);
    window.addEventListener('online', handleSyncOnActivity);
    
    const unsubscribeWs = wsManager.onConnect(() => {
      if (document.visibilityState === 'visible') {
        triggerSync('ws_reconnect', true);
      }
    });

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleSyncOnActivity);
      window.removeEventListener('online', handleSyncOnActivity);
      unsubscribeWs();
    };
  }, [ticker, timeframe, isAuthenticated]);

  // Infinite Scroll Listener
  // Each request is tagged with the symbol/timeframe it was issued for and is
  // dropped if the chart moved on (symbol/timeframe switch, data reload) before
  // it resolved. The merge is a functional update, never a stale closure copy.
  const hasData = localMasterData.length > 0;
  useEffect(() => {
    if (!chartRef.current || !hasData) return;

    const timeScale = chartRef.current.timeScale();
    const effectTicker = ticker;
    const effectTimeframe = timeframe;
    let disposed = false;
    const isCurrent = () =>
      !disposed && dataTickerRef.current === effectTicker && dataTimeframeRef.current === effectTimeframe;

    const onVisibleLogicalRangeChanged = async (newLogicalRange: LogicalRange | null) => {
      if (!newLogicalRange || newLogicalRange.from >= 100) return;
      if (historyRequestRef.current || !earliestLoadedDateRef.current || hasReachedHistoryEndRef.current) return;
      if (!isCurrent()) return;

      const request = {};
      historyRequestRef.current = request;
      const fromTime = earliestLoadedDateRef.current;
      setIsLoadingHistory(true);
      try {
        const oldLogicalRange = timeScale.getVisibleLogicalRange();
        const currentChartBars = priceSeriesRef.current ? (priceSeriesRef.current.data() as CandlestickData[]) : [];

        const chunk = await fetchHistoricalChunk(effectTicker, fromTime, 1000, effectTimeframe);

        // Stale: another symbol/timeframe is shown, or the data was replaced meanwhile.
        if (!isCurrent() || historyRequestRef.current !== request || earliestLoadedDateRef.current !== fromTime) return;

        if (chunk && chunk.length > 0) {
          if (chunk[0].time === fromTime) {
             // No older data available
             hasReachedHistoryEndRef.current = true;
             return;
          }
          earliestLoadedDateRef.current = chunk[0].time;

          pendingHistoryPrependRef.current = {
            oldFirstTime: currentChartBars.length > 0 ? (currentChartBars[0].time as number) : null,
            oldLogicalRange: oldLogicalRange
          };

          setLocalMasterData(prev => mergeHistoryBars(chunk, prev));
        }
      } finally {
        if (historyRequestRef.current === request) {
          historyRequestRef.current = null;
          setIsLoadingHistory(false);
        }
      }
    };

    timeScale.subscribeVisibleLogicalRangeChange(onVisibleLogicalRangeChanged);
    return () => {
      disposed = true;
      timeScale.unsubscribeVisibleLogicalRangeChange(onVisibleLogicalRangeChanged);
    };
  }, [hasData, ticker, timeframe, chartRef, priceSeriesRef]);

  // Memoized Chart Data
  const chartDataResult = useMemo(() => {
    if (!localMasterData || localMasterData.length === 0) return { data: [], boundaryTime: null };
    // Only render data that belongs to the symbol AND timeframe on screen: on the
    // render where either changes, localMasterData still holds the previous context.
    if (timeframe !== dataTimeframeRef.current || ticker !== dataTickerRef.current) return { data: [], boundaryTime: null };
    let localMasterDataState = [...localMasterData];
    let boundaryTime: string | null = null;

    const regularHoursOnly = hasUsSessions && !showEth;

    if (timeframe === '1D' && regularHoursOnly) {
      const intraday = syncCoordinator.getCache(ticker, '30min');
      if (typeof window !== 'undefined') console.log("INTRADAY CACHE LENGTH:", intraday?.length);
      if (intraday && intraday.length > 0) {
        const rthIntraday = intraday.filter(b => b.session === 'RTH');
        if (typeof window !== 'undefined') console.log("RTH INTRADAY LENGTH:", rthIntraday.length);
        const accurateRecentDaily = resampleData(rthIntraday, '1D');
        if (typeof window !== 'undefined') console.log("ACCURATE RECENT DAILY:", JSON.stringify(accurateRecentDaily));
        if (accurateRecentDaily.length > 0) {
          const oldestAccurateTime = accurateRecentDaily[0].time;
          boundaryTime = oldestAccurateTime;
          localMasterDataState = [
            ...localMasterDataState.filter(b => b.time < oldestAccurateTime),
            ...accurateRecentDaily
          ];
        }
      }
    }

    let filtered = localMasterDataState;
    if (timeframe !== '1D' && regularHoursOnly) {
      filtered = localMasterDataState.filter(d => d.session === 'RTH');
    }
    
    const result = resampleData(filtered, timeframe);

    if (typeof window !== 'undefined') {
      if (!(window as any).__TEST_CHART_DATA__) {
        (window as any).__TEST_CHART_DATA__ = {};
      }
      (window as any).__TEST_CHART_DATA__[ticker] = result;
    }

    return { data: result, boundaryTime };
  }, [localMasterData, ticker, timeframe, showEth, hasUsSessions, tick]);

  const chartData = chartDataResult.data;
  const boundaryTime = chartDataResult.boundaryTime;

  return {
    ticker,
    setTicker,
    timeframe,
    setTimeframe,
    showEth,
    setShowEth,
    localMasterData,
    chartData,
    boundaryTime,
    isLoadingHistory,
    pendingHistoryPrependRef,
    stitchingError,
  };
}
