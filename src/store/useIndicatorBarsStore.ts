import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import type { ChartBar, RawBar, Timeframe } from '../types';
import { fetchMarketData } from '../lib/db';
import { atr, vwapPoints, type VwapPoint } from '../lib/indicators';
import { getBucketTime } from '../lib/live-bars';
import { useTickerTz } from '../hooks/useTickerTz';
import { useSessionStore } from './useSessionStore';
import { useSettingsStore } from './useSettingsStore';

/** Candles fetched for the indicators, apart from the chart's own: live candles have no volume. */
const BARS_TO_FETCH: Record<Timeframe, number> = { '1min': 1000, '5min': 1000, '15min': 500, '30min': 500, '1H': 500, '1D': 100 };
/** Gap between two fetches, so four charts do not ask the broker all at once. */
const FETCH_SPACING_MS = 250;
/** How often a chart looks whether its candles are out of date. */
const CHECK_EVERY_MS = 10_000;
/** VWAP needs the newest volume: at most this old. */
const VWAP_REFRESH_MS = 60_000;
/** After a candle closes, give the broker a moment to file it. */
const CANDLE_SETTLE_MS = 3_000;
const RETRY_MS = 30_000;

interface Entry {
  bars: RawBar[];
  fetchedAt: number;
}

interface IndicatorBarsState {
  entries: Record<string, Entry>;
  /** Fetch the candles when missing, when a new candle has started, or when older than `maxAgeMs`. */
  ensure: (ticker: string, timeframe: Timeframe, maxAgeMs?: number, nowMs?: number) => void;
}

const inFlight = new Set<string>();
const triedAt = new Map<string, number>();
let queue: Promise<void> = Promise.resolve();
const keyOf = (ticker: string, timeframe: Timeframe) => `${ticker}|${timeframe}`;

function outOfDate(entry: Entry, timeframe: Timeframe, maxAgeMs: number, nowMs: number): boolean {
  if (nowMs - entry.fetchedAt >= maxAgeMs) return true;
  const at = (ms: number) => getBucketTime(ms - CANDLE_SETTLE_MS, timeframe, '');
  return at(nowMs) !== at(entry.fetchedAt);
}

export const useIndicatorBarsStore = create<IndicatorBarsState>()((set, get) => ({
  entries: {},
  ensure: (ticker, timeframe, maxAgeMs = Infinity, nowMs = Date.now()) => {
    const key = keyOf(ticker, timeframe);
    if (!ticker || inFlight.has(key)) return;
    const entry = get().entries[key];
    if (entry && !outOfDate(entry, timeframe, maxAgeMs, nowMs)) return;
    // A failed fetch is not repeated at every check.
    if (nowMs - (triedAt.get(key) ?? -Infinity) < Math.min(RETRY_MS, maxAgeMs)) return;
    inFlight.add(key);
    triedAt.set(key, nowMs);
    queue = queue.then(async () => {
      try {
        const at = Date.now();
        const bars = await fetchMarketData(ticker, new Date(at).toISOString(), BARS_TO_FETCH[timeframe], timeframe);
        if (bars.length > 0) set((s) => ({ entries: { ...s.entries, [key]: { bars, fetchedAt: at } } }));
      } finally {
        inFlight.delete(key);
        await new Promise((r) => setTimeout(r, FETCH_SPACING_MS));
      }
    }).catch(() => {});
  },
}));

/** Keeps a symbol's candles up to date while `enabled`. */
function useBars(ticker: string, timeframe: Timeframe, enabled: boolean, maxAgeMs?: number): Entry | undefined {
  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const entry = useIndicatorBarsStore((s) => s.entries[keyOf(ticker, timeframe)]);
  useEffect(() => {
    if (!enabled || !isAuthenticated || !ticker) return;
    const check = () => useIndicatorBarsStore.getState().ensure(ticker, timeframe, maxAgeMs);
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [enabled, isAuthenticated, ticker, timeframe, maxAgeMs]);
  return enabled ? entry : undefined;
}

const NO_POINTS: VwapPoint[] = [];

/** The VWAP line for a chart; empty while off, loading, or on a daily chart. */
export function useVwap(ticker: string, timeframe: Timeframe, chartBars: ChartBar[], enabled: boolean): VwapPoint[] {
  const usSessions = useTickerTz(ticker) === 'America/New_York';
  const on = enabled && timeframe !== '1D';
  // 1000 one-minute candles reach back to a US open; a market open all day needs 5-minute ones.
  const entry = useBars(ticker, usSessions ? '1min' : '5min', on, VWAP_REFRESH_MS);
  return useMemo(
    () => (on && chartBars.length > 0 ? vwapPoints(chartBars, entry?.bars ?? [], timeframe, usSessions, ticker) : NO_POINTS),
    [on, chartBars, entry, timeframe, usSessions, ticker],
  );
}

/** ATR (14) of a symbol on `timeframe`; null while off, loading, or with too few candles. */
export function useAtr(ticker: string, timeframe: Timeframe, enabled: boolean): number | null {
  const usSessions = useTickerTz(ticker) === 'America/New_York';
  const entry = useBars(ticker, timeframe, enabled);
  return useMemo(() => (entry ? atr(entry.bars, timeframe, usSessions, entry.fetchedAt) : null), [entry, timeframe, usSessions]);
}

/** The ATR the automatic stop is sized from, when Settings say so; undefined otherwise. */
export function useStopAtr(ticker: string): number | undefined {
  const byAtr = useSettingsStore((s) => s.bracketDefaults?.stopBy === 'atr');
  const timeframe = useSettingsStore((s) => s.bracketDefaults?.atrTimeframe ?? '5min');
  return useAtr(ticker, timeframe, byAtr) ?? undefined;
}

/** The same outside React (hotkeys). The chart the hotkey acts on keeps it loaded. */
export function stopAtr(ticker: string, usSessions: boolean): number | undefined {
  const { stopBy, atrTimeframe = '5min' } = useSettingsStore.getState().bracketDefaults ?? {};
  if (stopBy !== 'atr') return undefined;
  const entry = useIndicatorBarsStore.getState().entries[keyOf(ticker, atrTimeframe)];
  return entry ? atr(entry.bars, atrTimeframe, usSessions, entry.fetchedAt) ?? undefined : undefined;
}

/** Test helper. */
export function resetIndicatorBars(): void {
  inFlight.clear();
  triedAt.clear();
  queue = Promise.resolve();
  useIndicatorBarsStore.setState({ entries: {} });
}
