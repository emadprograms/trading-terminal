import { TF_MINUTES, type FormattedBar, type Timeframe } from '../types';
import { getSessionType, getTzForTicker } from './timezones';

/**
 * Bar-time helpers and live (WebSocket-built) candle bookkeeping for the chart.
 *
 * Bar times coming from the REST layer are UTC strings in the form
 * "YYYY-MM-DD HH:MM:SS" (see data-adapter.ts). `new Date()` parses that
 * non-ISO form as LOCAL time in V8 and as Invalid Date in older JSC, so every
 * consumer must go through `parseBarTimeMs`.
 */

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

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = dateFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' });
    dateFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** 00:00Z (in seconds) of the calendar date of `timestampMs` in `timeZone`. */
function startOfCalendarDateUtcSeconds(timestampMs: number, timeZone: string): number {
  if (timeZone === 'UTC') {
    const d = new Date(timestampMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
  }
  let year = 0;
  let month = 0;
  let day = 0;
  for (const part of getDateFormatter(timeZone).formatToParts(new Date(timestampMs))) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
  }
  return Date.UTC(year, month - 1, day) / 1000;
}

/**
 * Bar time (integer unix seconds) of the candle containing `timestampMs`.
 * Shared by live ticks and execution markers.
 * - intraday: UTC-aligned buckets (same as New York-aligned: the ET offset is whole hours);
 * - 1D: 00:00Z of the trading date, which is the New York date for ET tickers (their
 *   post-market runs past 00:00Z) and the UTC date for 24h/UTC tickers.
 */
export function getBucketTime(timestampMs: number, tf: Timeframe, ticker: string): number {
  if (tf === '1D') return startOfCalendarDateUtcSeconds(timestampMs, getTzForTicker(ticker));
  const durationMs = (TF_MINUTES[tf] || 1) * 60000;
  return (Math.floor(timestampMs / durationMs) * durationMs) / 1000;
}

/**
 * Whether a tick belongs to the RTH-only view of `ticker` on `timeframe`.
 *
 * Mirrors how the REST view of a US equity is filtered: intraday bars are
 * session-tagged by their bucket START (data-adapter.ts) and filtered with
 * `session === 'RTH'`, so a tick is RTH iff its bucket start is RTH. The 1D RTH
 * view is resampled from RTH 30-min bars, so 1D probes the tick's 30-min bucket.
 * Instruments not identified as US equities (UTC) have no session split.
 */
export function isRthTick(timestampMs: number, ticker: string, timeframe: Timeframe): boolean {
  if (getTzForTicker(ticker) !== 'America/New_York') return true;
  const probe = getBucketTime(timestampMs, timeframe === '1D' ? '30min' : timeframe, ticker);
  return getSessionType(probe, ticker) === 'RTH';
}

export type LiveBar = FormattedBar;

/**
 * Live bars rebuilt after an instrument's session rules changed (it was
 * classified after ticks had arrived). Intraday buckets are the same under both
 * rules, so only the RTH view is derived again. A daily bar was dated and mixed
 * under the old rules and cannot be split again: it is dropped, REST history and
 * later ticks cover the day.
 */
export function reclassifyLiveBars(all: LiveBar[], ticker: string, tf: Timeframe): { all: LiveBar[]; rth: LiveBar[] } {
  if (tf === '1D') return { all: [], rth: [] };
  return { all, rth: all.filter(bar => isRthTick(bar.time * 1000, ticker, tf)).map(bar => ({ ...bar })) };
}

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
