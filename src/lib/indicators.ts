import type { RawBar, Timeframe } from '../types';
import { getBucketTime, parseBarTimeSec } from './live-bars';
import { dayKey } from './priorDay';

/** VWAP and ATR, from candles. */

export const ATR_PERIOD = 14;

/** Bars that count for a US stock: regular hours. Everything counts for other markets. */
const regularOnly = (bars: readonly RawBar[], usSessions: boolean): RawBar[] =>
  usSessions ? bars.filter((b) => b.session === 'RTH') : [...bars];

export interface VwapPoint {
  /** Bar time on the chart, unix seconds. */
  time: number;
  value: number;
  /** The day it belongs to: the line is not joined from one day to the next. */
  day: string;
}

/**
 * Volume-weighted average price, starting over each day: at 9:30 New York time for a US stock
 * (regular hours only), at midnight UTC for other markets. One point per candle of `timeframe`.
 *
 * `chartBars` give the days on the chart. `fineBars` (1 or 5 minutes, fetched every minute)
 * replace the days they cover from the start, because candles built from live ticks have no volume.
 */
export function vwapPoints(chartBars: readonly RawBar[], fineBars: readonly RawBar[], timeframe: Timeframe, usSessions: boolean, ticker: string): VwapPoint[] {
  if (timeframe === '1D') return [];
  const byDay = (bars: readonly RawBar[]): Map<string, VwapPoint[]> => {
    const days = new Map<string, VwapPoint[]>();
    let day = '';
    let value = 0;
    let volume = 0;
    for (const bar of regularOnly(bars, usSessions)) {
      const seconds = parseBarTimeSec(bar.time);
      const barDay = dayKey(seconds * 1000, usSessions);
      if (barDay !== day) {
        day = barDay;
        value = 0;
        volume = 0;
      }
      if (bar.volume > 0) {
        value += ((bar.high + bar.low + bar.close) / 3) * bar.volume;
        volume += bar.volume;
      }
      if (volume <= 0) continue;
      const time = getBucketTime(seconds * 1000, timeframe, ticker);
      const points = days.get(day) ?? [];
      if (!days.has(day)) days.set(day, points);
      const last = points[points.length - 1];
      if (last?.time === time) last.value = value / volume;
      else points.push({ time, value: value / volume, day });
    }
    return days;
  };

  const days = byDay(chartBars);
  if (fineBars.length > 0) {
    // The first day of the fine bars may start in the middle: only later days are complete,
    // unless it is seen from before its regular hours.
    const first = fineBars[0];
    const firstDay = dayKey(parseBarTimeSec(first.time) * 1000, usSessions);
    const complete = usSessions ? first.session === 'PRE' : first.time.endsWith('00:00:00');
    for (const [day, points] of byDay(fineBars)) {
      if (day !== firstDay || complete || !days.has(day)) days.set(day, points);
    }
  }
  return [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).flatMap(([, points]) => points);
}

/**
 * Average true range over the last 14 closed candles (Wilder's smoothing over the older ones), or
 * null with too few candles. For a US stock on an intraday timeframe only regular hours count, and
 * the gap between two days is left out: a gap up at the open would otherwise swell the ATR all
 * morning. Without enough regular candles yet (a 1-minute chart at the open) every candle counts.
 */
export function atr(bars: readonly RawBar[], timeframe: Timeframe, usSessions: boolean, nowMs: number, period = ATR_PERIOD): number | null {
  const daily = timeframe === '1D';
  const forming = getBucketTime(nowMs, timeframe, '');
  const closed = bars.filter((b) => (daily ? b.time.slice(0, 10) < dayKey(nowMs, usSessions) : parseBarTimeSec(b.time) < forming));
  const regular = daily ? closed : regularOnly(closed, usSessions);
  const used = regular.length > period ? regular : closed;
  if (used.length <= period) return null;

  const ranges: number[] = [];
  for (let i = 1; i < used.length; i++) {
    const { high, low } = used[i];
    const sameSession = daily || !usSessions
      || dayKey(parseBarTimeSec(used[i].time) * 1000, true) === dayKey(parseBarTimeSec(used[i - 1].time) * 1000, true);
    const previousClose = used[i - 1].close;
    ranges.push(sameSession ? Math.max(high - low, Math.abs(high - previousClose), Math.abs(low - previousClose)) : high - low);
  }
  let value = ranges.slice(0, period).reduce((sum, r) => sum + r, 0) / period;
  for (const range of ranges.slice(period)) value = (value * (period - 1) + range) / period;
  return value > 0 ? value : null;
}
