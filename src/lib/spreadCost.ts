import type { CapitalCandle } from '../types';
import type { Execution } from '../types/trade';
import type { JournalTrade } from './journal';

/**
 * What the spread cost on a closed trade.
 *
 * Each fill pays half the spread: a buy fills at the ask and a sell at the bid, half a spread away
 * from the middle price. A round trip of 10 shares at a spread of $0.05 costs $0.50. The broker
 * does not report the spread of a fill, so it is read from its one-minute candles, which hold bid
 * and ask. That makes the cost an estimate, good to about the change in spread within a minute.
 *
 * The cost is already inside the trade's result, because the fill prices are bid and ask prices.
 * It is information only: never take it off the P&L or add it to the daily loss.
 */

const MINUTE_MS = 60_000;
/** A quiet market has minutes without a candle: use the last one before the fill, up to this old. */
export const MAX_CANDLE_AGE_MS = 5 * MINUTE_MS;

export interface Fill { at: number; size: number }

export const minuteOf = (ms: number): number => Math.floor(ms / MINUTE_MS) * MINUTE_MS;

const spreadOf = (price: CapitalCandle['openPrice'] | undefined): number | null => {
  if (!price || !(price.bid > 0) || !(price.ask > 0) || price.ask < price.bid) return null;
  return price.ask - price.bid;
};

const candleTime = (c: CapitalCandle): number => {
  const raw = c.snapshotTimeUTC || c.snapshotTime;
  return Date.parse(raw.endsWith('Z') ? raw : `${raw}Z`);
};

/** The spread at a moment, from one-minute candles around it. Null when they do not say. */
export function spreadAt(candles: readonly CapitalCandle[], at: number): number | null {
  const minute = minuteOf(at);
  let best: { time: number; candle: CapitalCandle } | null = null;
  for (const candle of candles) {
    const time = candleTime(candle);
    if (time <= minute && minute - time <= MAX_CANDLE_AGE_MS && (!best || time > best.time)) best = { time, candle };
  }
  if (!best) return null;
  const close = spreadOf(best.candle.closePrice);
  if (best.time < minute) return close;
  const open = spreadOf(best.candle.openPrice);
  return open !== null && close !== null ? (open + close) / 2 : open ?? close;
}

/**
 * The fills of a closed trade: the broker's own while they are loaded and complete (a trade can be
 * closed in parts), otherwise one at the open and one at the close.
 */
export function fillsOf(trade: Pick<JournalTrade, 'dealId' | 'size' | 'openTime' | 'closeTime'>, executions: readonly Execution[]): Fill[] {
  const mine = executions.filter((e) => e.dealId === trade.dealId);
  const sum = (action: Execution['action']) => mine.filter((e) => e.action === action).reduce((s, e) => s + e.size, 0);
  const entered = sum('ENTRY');
  if (entered > 0 && Math.abs(entered - sum('EXIT')) <= entered * 1e-6) {
    return mine.map((e) => ({ at: e.timestamp, size: e.size }));
  }
  return [trade.openTime, trade.closeTime].map((time) => ({ at: Date.parse(time), size: trade.size }));
}

/** Half the spread on every fill. Null when the spread of any of them is not known. */
export function spreadCost(fills: readonly Fill[], spreadOfFill: (fill: Fill) => number | null): number | null {
  let cost = 0;
  for (const fill of fills) {
    const spread = spreadOfFill(fill);
    if (spread === null) return null;
    cost += (spread / 2) * fill.size;
  }
  return fills.length ? cost : null;
}
