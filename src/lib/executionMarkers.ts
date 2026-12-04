import type { Time } from 'lightweight-charts';
import { TF_MINUTES, type Timeframe } from '../types';
import type { Execution } from '../types/trade';
import type { ChartMarker } from './TradePlugin';
import { getSessionType, getTzForTicker } from './timezones';

/**
 * Mapping of trade executions (fills) onto chart bars.
 *
 * Chart bar times are UTC epoch seconds produced by:
 * - intraday: floor(timestamp / timeframe) (resampling.ts and the live-tick getBucketTime in
 *   useChartLifecycle.ts). UTC-aligned buckets equal New York-aligned buckets because the ET
 *   offset is a whole number of hours.
 * - 1D: 00:00Z of the trading date. For ET tickers the RTH session (13:30-21:00Z) never crosses
 *   UTC midnight, so the resampled daily bar's UTC date IS the New York trading date.
 *
 * Decisions (see .planning/debug/chart-execution-markers.md):
 * - A fill is only shown if the bar for its bucket exists in the series data (which includes live
 *   candles). It is never snapped to a neighbouring bar.
 * - On RTH-only intraday charts (ETH hidden) of ET tickers, pre/post/overnight fills are hidden:
 *   no displayed bar covers them.
 * - On 1D charts every fill is placed on the daily bar of its New York trading date (UTC date for
 *   24h/UTC tickers), regardless of session, because the daily bar represents the trading day.
 */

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

/** Bar time (integer UTC seconds) of the candle that contains a fill at `timestampMs`. */
export function getExecutionBucketTime(timestampMs: number, timeframe: Timeframe, ticker: string): number {
  if (timeframe === '1D') {
    return startOfCalendarDateUtcSeconds(timestampMs, getTzForTicker(ticker));
  }
  const bucketMs = (TF_MINUTES[timeframe] || 1) * 60_000;
  return (Math.floor(timestampMs / bucketMs) * bucketMs) / 1000;
}

/** Whether the chart displays the session the fill happened in. */
export function isExecutionInDisplayedSession(
  timestampMs: number,
  ticker: string,
  timeframe: Timeframe,
  showEth: boolean
): boolean {
  if (showEth || timeframe === '1D') return true;
  // getSessionType returns 'RTH' for every UTC (24h) ticker
  return getSessionType(timestampMs / 1000, ticker) === 'RTH';
}

/**
 * Converts a bar time (UTC seconds number, 'YYYY-MM-DD[ HH:MM:SS]' UTC string, ISO string or
 * BusinessDay object) to UTC seconds. Returns null if it cannot be parsed.
 */
export function barTimeToSeconds(time: unknown): number | null {
  if (typeof time === 'number') return Number.isFinite(time) ? time : null;
  if (typeof time === 'string') {
    let iso = time;
    if (time.includes(' ')) iso = time.replace(' ', 'T') + 'Z';
    else if (!time.includes('T')) iso = time + 'T00:00:00Z';
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
  }
  if (time && typeof time === 'object' && 'year' in time && 'month' in time && 'day' in time) {
    const { year, month, day } = time as { year: number; month: number; day: number };
    return Date.UTC(year, month - 1, day) / 1000;
  }
  return null;
}

export interface BarRange {
  low: number;
  high: number;
}

/** Indexes series bars (e.g. `series.data()`) by UTC-seconds time. Whitespace bars are skipped. */
export function indexSeriesBars(bars: readonly unknown[]): Map<number, BarRange> {
  const index = new Map<number, BarRange>();
  for (const bar of bars) {
    if (!bar || typeof bar !== 'object') continue;
    const { time, low, high } = bar as { time?: unknown; low?: unknown; high?: unknown };
    if (typeof low !== 'number' || typeof high !== 'number') continue;
    const t = barTimeToSeconds(time);
    if (t !== null) index.set(t, { low, high });
  }
  return index;
}

export interface ExecutionMarkerContext {
  ticker: string;
  timeframe: Timeframe;
  showEth: boolean;
  /** Bars currently in the price series, keyed by UTC seconds (see indexSeriesBars). */
  bars: ReadonlyMap<number, BarRange>;
}

export function buildExecutionMarkers(
  executions: readonly Execution[],
  { ticker, timeframe, showEth, bars }: ExecutionMarkerContext
): ChartMarker[] {
  const markers: ChartMarker[] = [];
  for (const e of executions) {
    if (!Number.isFinite(e.timestamp)) continue;
    if (!isExecutionInDisplayedSession(e.timestamp, ticker, timeframe, showEth)) continue;

    const time = getExecutionBucketTime(e.timestamp, timeframe, ticker);
    const bar = bars.get(time);
    if (!bar) continue; // no candle for this fill (not loaded / not formed yet / gap) -> not drawn

    markers.push({
      id: e.id,
      epic: e.epic,
      price: e.price,
      direction: e.direction,
      size: e.size,
      type: 'EXECUTION',
      time: time as Time,
      candleLow: bar.low,
      candleHigh: bar.high,
    });
  }
  return markers;
}
