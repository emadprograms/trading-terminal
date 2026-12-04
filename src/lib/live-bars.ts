import type { FormattedBar, Timeframe } from '../types';
import { getSessionType, getTzForTicker } from './timezones';

/**
 * Bar-time helpers and live (WebSocket-built) candle bookkeeping for the chart.
 *
 * Bar times coming from the REST layer are UTC strings in the form
 * "YYYY-MM-DD HH:MM:SS" (see data-adapter.ts). `new Date()` parses that
 * non-ISO form as LOCAL time in V8 and as Invalid Date in older JSC, so every
 * consumer must go through `parseBarTimeMs`.
 */

export const TIMEFRAME_MINUTES: Record<Timeframe, number> = {
  '1min': 1,
  '5min': 5,
  '15min': 15,
  '30min': 30,
  '1H': 60,
  '1D': 1440,
};

const HAS_ZONE = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Epoch milliseconds for an API bar time, always interpreted as UTC. NaN if unparseable. */
export function parseBarTimeMs(time: string): number {
  if (typeof time !== 'string') return NaN;
  const trimmed = time.trim();
  if (DATE_ONLY.test(trimmed)) return Date.parse(`${trimmed}T00:00:00Z`);
  const iso = trimmed.replace(' ', 'T');
  return Date.parse(HAS_ZONE.test(iso) ? iso : `${iso}Z`);
}

/** Unix seconds for an API bar time (UTC). */
export function parseBarTimeSec(time: string): number {
  return Math.floor(parseBarTimeMs(time) / 1000);
}

/** Chronological comparator for API bar times; falls back to string order if unparseable. */
export function compareBarTimes(a: string, b: string): number {
  const diff = parseBarTimeMs(a) - parseBarTimeMs(b);
  if (diff) return diff < 0 ? -1 : 1;
  if (Number.isNaN(diff)) return a < b ? -1 : a > b ? 1 : 0;
  return 0;
}

/** Start (unix seconds) of the timeframe bucket containing `timestampMs`. 1D buckets are UTC days. */
export function getBucketTime(timestampMs: number, tf: Timeframe): number {
  if (tf === '1D') {
    const date = new Date(timestampMs);
    return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000);
  }
  const durationMs = (TIMEFRAME_MINUTES[tf] || 1) * 60000;
  return Math.floor(Math.floor(timestampMs / durationMs) * durationMs / 1000);
}

/**
 * Whether a tick belongs to the RTH-only view of `ticker` on `timeframe`.
 *
 * Mirrors how the REST view is filtered: intraday bars are session-tagged by
 * their bucket START (data-adapter.ts) and filtered with `session === 'RTH'`,
 * so a tick is RTH iff its bucket start is RTH. The 1D RTH view is resampled
 * from RTH 30-min bars, so 1D probes the tick's 30-min bucket. Non-ET (UTC)
 * instruments have no session split.
 */
export function isRthTick(timestampMs: number, ticker: string, timeframe: Timeframe): boolean {
  if (getTzForTicker(ticker) !== 'America/New_York') return true;
  const probe = getBucketTime(timestampMs, timeframe === '1D' ? '30min' : timeframe);
  return getSessionType(probe, ticker) === 'RTH';
}

export type LiveBar = FormattedBar;

/** Upper bound on retained live bars per store (~3.5 days of 1-min bars). */
export const MAX_LIVE_BARS = 5000;

/**
 * Folds a tick into an ascending list of live bars (mutates `bars`).
 * Returns the bar that was created/updated, or null for a tick older than the
 * forming bar (out-of-order delivery).
 */
export function applyTickToBars(bars: LiveBar[], bucketTime: number, price: number): LiveBar | null {
  const last = bars[bars.length - 1];
  if (!last || bucketTime > last.time) {
    const bar: LiveBar = { time: bucketTime, open: price, high: price, low: price, close: price, volume: 0 };
    bars.push(bar);
    if (bars.length > MAX_LIVE_BARS) bars.splice(0, bars.length - MAX_LIVE_BARS);
    return bar;
  }
  if (bucketTime === last.time) {
    last.high = Math.max(last.high, price);
    last.low = Math.min(last.low, price);
    last.close = price;
    return last;
  }
  return null;
}

/** Drops live bars that REST history now fully covers (time < `beforeTime`). Mutates `bars`. */
export function pruneLiveBars(bars: LiveBar[], beforeTime: number): void {
  let cut = 0;
  while (cut < bars.length && bars[cut].time < beforeTime) cut++;
  if (cut > 0) bars.splice(0, cut);
}

/**
 * Overlays live bars on REST bars (both ascending, unix seconds).
 * - live bars older than the last REST bar are ignored (REST is authoritative);
 * - the bar sharing the last REST time keeps the REST open, widens high/low and
 *   takes the live close (ticks are newer than the REST snapshot);
 * - newer live bars are appended.
 */
export function mergeLiveBars(rest: FormattedBar[], live: LiveBar[]): FormattedBar[] {
  if (rest.length === 0) return live.map(b => ({ ...b }));
  const merged = rest.slice();
  const lastIdx = merged.length - 1;
  const lastRest = merged[lastIdx];
  for (const lb of live) {
    if (lb.time < lastRest.time) continue;
    if (lb.time === lastRest.time) {
      merged[lastIdx] = {
        ...lastRest,
        high: Math.max(lastRest.high, lb.high),
        low: Math.min(lastRest.low, lb.low),
        close: lb.close,
      };
    } else {
      merged.push({ time: lb.time, open: lb.open, high: lb.high, low: lb.low, close: lb.close, volume: lb.volume });
    }
  }
  return merged;
}
