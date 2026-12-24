import { useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import type { RawBar } from '../types';
import { fetchMarketData } from '../lib/db';
import { computePriorDay, dayKey, type PriorDay } from '../lib/priorDay';
import { marketSession } from '../lib/marketSession';
import { useTickerTz } from '../hooks/useTickerTz';
import { useSessionStore } from './useSessionStore';

/** 30-minute bars fetched per symbol: enough to reach back over a long weekend. */
const BARS_TO_FETCH = 400;
/** After the open, how often to look again for today's open while it is still missing. */
const OPEN_RETRY_MS = 2 * 60_000;
/** Gap between two fetches, so a full watchlist does not hit the broker all at once. */
const FETCH_SPACING_MS = 250;
/** How often each symbol checks whether its levels need refreshing. */
const CHECK_EVERY_MS = 60_000;

interface Entry {
  bars: RawBar[];
  fetchedAt: number;
  /** Day (New York for US stocks) the bars were fetched on. */
  forDay: string;
}

interface PriorDayState {
  entries: Record<string, Entry>;
  /** Fetches the bars behind yesterday's levels for a symbol when they are missing or out of date. */
  ensure: (ticker: string, usSessions: boolean, nowMs?: number) => void;
}

const inFlight = new Set<string>();
let queue: Promise<void> = Promise.resolve();

/** Whether a symbol's stored bars should be fetched again. */
export function needsFetch(entry: Entry | undefined, usSessions: boolean, nowMs: number): boolean {
  if (!entry) return true;
  if (entry.forDay !== dayKey(nowMs, usSessions)) return true;
  if (!usSessions) return false;
  // Today's open is only known once regular hours start.
  if (marketSession(new Date(nowMs)) !== 'regular') return false;
  const prior = computePriorDay(entry.bars, nowMs, true);
  return prior?.todayOpen == null && nowMs - entry.fetchedAt >= OPEN_RETRY_MS;
}

export const usePriorDayStore = create<PriorDayState>()((set, get) => ({
  entries: {},
  ensure: (ticker, usSessions, nowMs = Date.now()) => {
    if (!ticker || inFlight.has(ticker)) return;
    if (!needsFetch(get().entries[ticker], usSessions, nowMs)) return;
    inFlight.add(ticker);
    queue = queue.then(async () => {
      try {
        const at = Date.now();
        const bars = await fetchMarketData(ticker, new Date(at).toISOString(), BARS_TO_FETCH, '30min');
        if (bars.length > 0) {
          set((s) => ({ entries: { ...s.entries, [ticker]: { bars, fetchedAt: at, forDay: dayKey(at, usSessions) } } }));
        }
      } finally {
        inFlight.delete(ticker);
        await new Promise((r) => setTimeout(r, FETCH_SPACING_MS));
      }
    }).catch(() => {});
  },
}));

/**
 * Yesterday's high, low and close (and today's open) for a symbol, kept up to date while
 * `enabled`. Null until the bars have loaded, or when there is no earlier day.
 */
export function usePriorDay(ticker: string, enabled: boolean): PriorDay | null {
  const usSessions = useTickerTz(ticker) === 'America/New_York';
  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const entry = usePriorDayStore((s) => s.entries[ticker]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled || !isAuthenticated || !ticker) return;
    usePriorDayStore.getState().ensure(ticker, usSessions);
    const timer = setInterval(() => {
      setNow(Date.now());
      usePriorDayStore.getState().ensure(ticker, usSessions);
    }, CHECK_EVERY_MS);
    return () => clearInterval(timer);
  }, [enabled, isAuthenticated, ticker, usSessions]);

  // Recomputed when new bars arrive or the day turns, not on every check.
  const today = dayKey(now, usSessions);
  return useMemo(
    () => (enabled && entry ? computePriorDay(entry.bars, Date.now(), usSessions) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [enabled, entry, usSessions, today],
  );
}

/** Test helper: forget fetched bars and pending fetches. */
export function resetPriorDayStore() {
  inFlight.clear();
  queue = Promise.resolve();
  usePriorDayStore.setState({ entries: {} });
}
