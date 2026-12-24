import type { RawBar } from '../types';
import { parseBarTimeMs } from './live-bars';
import { getUsSessionType } from './timezones';

/**
 * Yesterday's high, low and close, and today's open, from 30-minute bars.
 * For a US stock only regular hours count (9:30 to 16:00 New York), so the high and low
 * are the regular session's and the close is the 16:00 close. Other instruments use the
 * whole UTC day. "Yesterday" is the last day with bars before today (Friday on a Monday).
 */
export interface PriorDay {
  /** Day the levels come from, YYYY-MM-DD (New York date for US stocks). */
  date: string;
  high: number;
  low: number;
  close: number;
  /** Today's open (first regular-hours bar), or null before the open. */
  todayOpen: number | null;
  /** The day these were worked out for; a new day needs new levels. */
  today: string;
}

const nyDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** YYYY-MM-DD of a moment, on the New York calendar or the UTC one. */
export function dayKey(ms: number, usSessions: boolean): string {
  return usSessions ? nyDate.format(new Date(ms)) : new Date(ms).toISOString().slice(0, 10);
}

export function computePriorDay(bars: RawBar[], nowMs: number, usSessions: boolean): PriorDay | null {
  const today = dayKey(nowMs, usSessions);
  const days = new Map<string, { high: number; low: number; close: number; open: number; lastMs: number; firstMs: number }>();

  for (const bar of bars) {
    const ms = parseBarTimeMs(bar.time);
    if (!Number.isFinite(ms)) continue;
    if (usSessions && getUsSessionType(ms / 1000) !== 'RTH') continue;
    const key = dayKey(ms, usSessions);
    const d = days.get(key);
    if (!d) {
      days.set(key, { high: bar.high, low: bar.low, close: bar.close, open: bar.open, lastMs: ms, firstMs: ms });
      continue;
    }
    d.high = Math.max(d.high, bar.high);
    d.low = Math.min(d.low, bar.low);
    if (ms >= d.lastMs) { d.lastMs = ms; d.close = bar.close; }
    if (ms < d.firstMs) { d.firstMs = ms; d.open = bar.open; }
  }

  const before = [...days.keys()].filter((k) => k < today).sort();
  const date = before[before.length - 1];
  if (!date) return null;
  const prior = days.get(date)!;
  return {
    date,
    high: prior.high,
    low: prior.low,
    close: prior.close,
    todayOpen: days.get(today)?.open ?? null,
    today,
  };
}

export type GapFlag = 'up' | 'down' | null;

/**
 * Gap up when today's open is above yesterday's high, gap down when it is below yesterday's low.
 * Before the open the live price stands in for the open.
 */
export function gapFlag(prior: PriorDay | null | undefined, livePrice: number | null | undefined): GapFlag {
  if (!prior) return null;
  const ref = prior.todayOpen ?? livePrice;
  if (ref === null || ref === undefined || !Number.isFinite(ref)) return null;
  if (ref > prior.high) return 'up';
  if (ref < prior.low) return 'down';
  return null;
}
