import { wsManager } from './ws-manager';
import { getTzForTicker } from './timezones';
import { fetchMarketData, fetchHistoricalChunk } from './db';
import { useWatchlistStore } from '../store/useWatchlistStore';
import { parseBarTimeMs } from './live-bars';
import type { RawBar, Timeframe } from '../types';

export class DataStitchingError extends Error {
  description: string;
  reason: string;
  constructor(description: string, reason: string) {
    super(`Data Stitching Error: ${description} - ${reason}`);
    this.name = 'DataStitchingError';
    this.description = description;
    this.reason = reason;
  }
}

export class SyncCoordinator {
  private static instance: SyncCoordinator;
  private cache: Map<string, RawBar[]> = new Map();
  private listeners: Map<string, Set<() => void>> = new Map();

  private constructor() {}

  public static getInstance(): SyncCoordinator {
    if (!SyncCoordinator.instance) {
      SyncCoordinator.instance = new SyncCoordinator();
    }
    return SyncCoordinator.instance;
  }

  public subscribe(ticker: string, timeframe: Timeframe, cb: () => void) {
    const key = this.getCacheKey(ticker, timeframe);
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key)!.add(cb);
    return () => this.listeners.get(key)?.delete(cb);
  }

  public notifyListeners(ticker: string, timeframe: Timeframe) {
    const key = this.getCacheKey(ticker, timeframe);
    this.listeners.get(key)?.forEach(cb => cb());
  }

  public getCacheKey(ticker: string, timeframe: Timeframe): string {
    return `${ticker}_${timeframe}`;
  }

  public getCache(ticker: string, timeframe: Timeframe): RawBar[] | undefined {
    return this.cache.get(this.getCacheKey(ticker, timeframe));
  }

  private prefetchQueue: { ticker: string; tf: Timeframe }[] = [];
  private isPrefetching = false;
  private pendingFetches: Map<string, Promise<RawBar[]>> = new Map();

  public async prefetchWatchlist(timeframes: Timeframe[], targetCandles: number = 1000) {
    console.log(`[SyncCoordinator] Queuing background prefetch for Watchlist (${timeframes.join(', ')})...`);
    const symbols = useWatchlistStore.getState().symbols;
    
    for (const tf of timeframes) {
      for (const ticker of symbols) {
        const key = this.getCacheKey(ticker, tf);
        if (this.cache.has(key)) continue;

        // Add to queue if not already queued
        if (!this.prefetchQueue.some(item => item.ticker === ticker && item.tf === tf)) {
          this.prefetchQueue.push({ ticker, tf });
        }
      }
    }

    this.processPrefetchQueue(targetCandles);
  }

  private async processPrefetchQueue(targetCandles: number) {
    if (this.isPrefetching) return;
    this.isPrefetching = true;

    while (this.prefetchQueue.length > 0) {
      const item = this.prefetchQueue.shift();
      if (!item) continue;

      const { ticker, tf } = item;
      const key = this.getCacheKey(ticker, tf);
      
      if (this.cache.has(key) && this.cache.get(key)!.length > 0) {
        continue;
      }

      // If a foreground syncTicker is active, yield to it
      if (this.activeSyncs > 0) {
        await new Promise(r => setTimeout(r, 500));
      }

      try {
        const toIso = new Date().toISOString();
        let history: RawBar[] = [];

        if (this.pendingFetches.has(key)) {
          history = await this.pendingFetches.get(key)!;
        } else {
          const fetchPromise = fetchMarketData(ticker, toIso, targetCandles, tf).then(data => {
            this.pendingFetches.delete(key);
            return data;
          }).catch(err => {
            this.pendingFetches.delete(key);
            return [];
          });
          this.pendingFetches.set(key, fetchPromise);
          history = await fetchPromise;
        }

        if (history && history.length > 0) {
          this.cache.set(key, history);
          this.notifyListeners(ticker, tf);
        } else {
          this.cache.delete(key);
        }
        await new Promise(r => setTimeout(r, 250)); // 4 req/s max
      } catch (err) {
        console.warn(`[SyncCoordinator] Failed to prefetch ${ticker}`, err);
        this.cache.delete(key);
      }
    }

    this.isPrefetching = false;
    console.log(`[SyncCoordinator] Watchlist prefetch queue complete.`);
  }

  private companionFetches: Map<string, Promise<void>> = new Map();

  /**
   * Loads the 30-min bars behind the RTH-only daily view of a US equity unless
   * they are cached; concurrent callers share one request. An empty result is
   * not cached, so the next call tries again.
   */
  public ensureIntradayCompanion(ticker: string, toIso = new Date().toISOString()): Promise<void> {
    const key = this.getCacheKey(ticker, '30min');
    if (this.cache.get(key)?.length) return Promise.resolve();

    let pending = this.companionFetches.get(key);
    if (!pending) {
      pending = this.fetchWithRetry(ticker, toIso, 1000, '30min')
        .then(bars => {
          if (bars.length === 0 || this.cache.get(key)?.length) return;
          this.cache.set(key, bars);
          this.notifyListeners(ticker, '30min');
        })
        .finally(() => { this.companionFetches.delete(key); });
      this.companionFetches.set(key, pending);
    }
    return pending;
  }

  // Track how many foreground syncs are active so prefetcher can yield
  private activeSyncs = 0;

  /**
   * Starts the synchronization process for a ticker.
   * This is the FOREGROUND path — it is completely independent from
   * the background prefetcher. It never shares promises with it.
   * If the cache is empty, it always does its own fetch with retry.
   *
   * Subscriptions: the long-lived WS subscription belongs to the caller (the
   * chart holds one per symbol). Unless `skipSubscribe` is set, this method adds
   * its own subscription for the duration of the sync and always releases it, so
   * the epic refcount is balanced on every exit path.
   *
   * Buffering: ticks are captured in a buffer private to this call (token based),
   * used only for REST/WS gap detection. Live prices and alerts are never paused.
   */
  public async syncTicker(
    ticker: string, 
    timeframe: Timeframe, 
    toIso: string, 
    targetCandles: number,
    onCacheHit?: (data: RawBar[]) => void,
    abortSignal?: AbortSignal,
    skipSubscribe = false
  ): Promise<RawBar[]> {
    this.activeSyncs++;
    let subscribed = false;
    let bufferToken: number | null = null;
    const takeBuffer = () => {
      if (bufferToken === null) return [];
      const ticks = wsManager.endTickBuffer(ticker, bufferToken);
      bufferToken = null;
      return ticks;
    };

    try {
      // 1. Check Cache
      const cacheKey = this.getCacheKey(ticker, timeframe);
      let history = this.cache.get(cacheKey);

      if (history && history.length > 0) {
        console.log(`[SyncCoordinator] Cache hit for ${ticker}. Returning immediately.`);
        if (onCacheHit) onCacheHit(history);
      } else {
        history = undefined; // treat empty arrays as missing
      }

      // 2. Capture ticks for this sync (and hold a subscription while it runs)
      bufferToken = wsManager.beginTickBuffer(ticker);
      if (!skipSubscribe) {
        wsManager.subscribe(ticker);
        subscribed = true;
      }

      let wasFreshlyFetched = false;
      // 3. Fetch initial history if cache was empty — INDEPENDENT fetch, never shared
      if (!history || history.length === 0) {
        if (abortSignal) {
          await new Promise(r => setTimeout(r, 150));
          if (abortSignal.aborted) {
            console.log(`[SyncCoordinator] Initial fetch aborted for ${ticker} due to rapid switching`);
            return [];
          }
        }
        history = await this.fetchWithRetry(ticker, toIso, targetCandles, timeframe);
        wasFreshlyFetched = true;

        if (!history || history.length === 0) {
          throw new DataStitchingError("API Failure", "Failed to retrieve historical data or unpredictable response");
        }
        this.cache.set(cacheKey, history);

        if (onCacheHit) onCacheHit(history);
      }

      if (timeframe === '1D' && getTzForTicker(ticker) !== 'UTC') {
        await this.ensureIntradayCompanion(ticker, toIso);
      }

      const lastRestCandle = history[history.length - 1];
      const lastRestTimeMs = parseBarTimeMs(lastRestCandle.time);

      // 4. Check for buffered ticks to find the "Live Start"
      const buffer = takeBuffer();

      const firstWsTimeMs = buffer.length > 0 ? buffer[0].timestamp : Date.now();

      // 5. Bridge Gap Detection
      const tfMins: Record<Timeframe, number> = {
        '1min': 1,
        '5min': 5,
        '15min': 15,
        '30min': 30,
        '1H': 60,
        '1D': 1440,
      };
      const intervalMs = tfMins[timeframe] * 60000;
      const thresholdMs = intervalMs * 1.5; // 1.5x grace tolerance

      if (firstWsTimeMs - lastRestTimeMs > thresholdMs) {
        let bridgeData: RawBar[] | undefined = undefined;
        
        if (!wasFreshlyFetched) {
          console.log(`[SyncCoordinator] Gap detected for ${ticker} (${Math.round((firstWsTimeMs - lastRestTimeMs) / 60000)} mins). Fetching bridge...`);
          const bridgeTo = new Date(firstWsTimeMs).toISOString();
          bridgeData = await fetchHistoricalChunk(ticker, bridgeTo, 1000, timeframe);
        } else {
          console.log(`[SyncCoordinator] Gap detected for ${ticker} but data was freshly fetched. Skipping redundant bridge fetch.`);
        }
        
        if (bridgeData && bridgeData.length > 0) {
          const merged = [...history, ...bridgeData];
          const seen = new Set<string>();
          history = [];
          
          merged.sort((a, b) => a.time.localeCompare(b.time));
          for (const bar of merged) {
            if (!seen.has(bar.time)) {
              seen.add(bar.time);
              history.push(bar);
            }
          }
          this.cache.set(cacheKey, history);
          console.log(`[SyncCoordinator] Bridge complete for ${ticker}. Cache updated.`);
        }

        // Recalculate gap after bridge attempt
        const newLastRestCandle = history[history.length - 1];
        const newLastRestTimeMs = parseBarTimeMs(newLastRestCandle.time);

        // If gap still exists AND we have active live ticks proving the market is open and moving
        // We tolerate valid sparse data (0-volume intervals) up to a reasonable limit (e.g., 2 hours).
        const maxOutageGapMs = Math.max(intervalMs * 10, 2 * 60 * 60 * 1000); // at least 2 hours or 10 intervals
        if (buffer.length > 0 && firstWsTimeMs - newLastRestTimeMs > maxOutageGapMs) {
          const finalGapMins = Math.round((firstWsTimeMs - newLastRestTimeMs) / 60000);
          console.log(`[SyncCoordinator] Bridge failed to close massive gap for ${ticker}: ${finalGapMins} minutes remaining. Considered an outage.`);
          
          throw new DataStitchingError(
            "Timestamp continuity broken", 
            `Unrecoverable outage gap of ${finalGapMins} minutes between REST history and WebSocket ticks.`
          );
        } else if (buffer.length > 0 && firstWsTimeMs - newLastRestTimeMs > thresholdMs) {
          console.log(`[SyncCoordinator] Gap of ${Math.round((firstWsTimeMs - newLastRestTimeMs) / 60000)} mins for ${ticker} accepted as valid sparse data (0-volume intervals).`);
        }
      }

      // 5b. Bridge Gap Detection for Companion 30min data (for 1D ETH toggling)
      if (timeframe === '1D' && getTzForTicker(ticker) !== 'UTC') {
        const intraKey = this.getCacheKey(ticker, '30min');
        const intraCache = this.cache.get(intraKey);
        
        if (intraCache && intraCache.length > 0) {
          const lastIntra = intraCache[intraCache.length - 1];
          const lastIntraTimeMs = parseBarTimeMs(lastIntra.time);
          
          if (firstWsTimeMs - lastIntraTimeMs > 30 * 60000) {
            console.log(`[SyncCoordinator] Companion 30min gap detected for ${ticker}. Fetching bridge...`);
            if (!abortSignal || !abortSignal.aborted) {
              const bridgeTo = new Date(firstWsTimeMs).toISOString();
              const bridgeData = await fetchHistoricalChunk(ticker, bridgeTo, 1000, '30min');
              
              if (bridgeData && bridgeData.length > 0) {
                const merged = [...intraCache, ...bridgeData];
                const seen = new Set<string>();
                const newIntra: RawBar[] = [];
                
                merged.sort((a, b) => a.time.localeCompare(b.time));
                for (const bar of merged) {
                  if (!seen.has(bar.time)) {
                    seen.add(bar.time);
                    newIntra.push(bar);
                  }
                }
                
                this.cache.set(intraKey, newIntra);
                console.log(`[SyncCoordinator] Companion bridge complete for ${ticker}. Added ${bridgeData.length} bars.`);
              }
            }
          }
        }
      }

      // 6. No replay: buffered ticks were already delivered live to the price
      // store/alerts (and the chart's live-bar store). Replaying them would move
      // the shared price backwards through stale quotes.

      return history;
    } finally {
      takeBuffer();
      if (subscribed) wsManager.unsubscribe(ticker);
      this.activeSyncs--;
    }
  }

  /**
   * Fetch with up to 3 retries (4 total attempts). 
   * Notifies the user via toast on retry and on successful retry recovery.
   */
  private async fetchWithRetry(
    ticker: string, toIso: string, targetCandles: number, timeframe: Timeframe
  ): Promise<RawBar[]> {
    const maxRetries = 3;
    let attempt = 0;
    let data: RawBar[] | undefined;

    while (attempt <= maxRetries) {
      data = await fetchMarketData(ticker, toIso, targetCandles, timeframe);
      if (data && data.length > 0) {
        return data;
      }

      if (attempt < maxRetries) {
        console.warn(`[SyncCoordinator] Fetch attempt ${attempt + 1} for ${ticker} (${timeframe}) failed. Retrying in 1s...`);
        await new Promise(r => setTimeout(r, 1000));
      }
      
      attempt++;
    }

    return data || [];
  }
}

export const syncCoordinator = SyncCoordinator.getInstance();
