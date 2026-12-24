import type { Execution, Position } from '../types/trade';
import { STALE_QUOTE_MS } from './orderTicket';

/**
 * Automatic breakeven (Settings > Orders, off by default): once a trade is up `atR` times the risk
 * of its first stop, its stop goes to the entry price.
 *
 * Who moves it: on DEMO the server on the Mac (scripts/breakeven-watcher.ts), page open or not. On
 * LIVE the open page (hooks/useAutoBreakeven.ts), which asks the server first, so one trade is
 * never moved twice. Both use the rules in this file.
 */

/** Profit at which the stop moves, in times the risk, until another one is set. */
export const DEFAULT_BREAKEVEN_AT_R = 1;

interface Quote { bid: number; ask: number; receivedAt?: number }

/**
 * Points between the entry and the first stop, so moving the stop closer does not make it act
 * sooner. From the broker's record of the fill, or the risk the journal noted when it first saw the
 * position. Null when the trade never had a stop on the losing side: then there is no risk to measure.
 */
export function firstStopDistance(position: Position, executions: readonly Execution[], notedRisk?: number): number | null {
  const fill = executions.find((e) => e.dealId === position.dealId && e.action === 'ENTRY' && e.stopLevel);
  if (fill) {
    const distance = position.direction === 'BUY' ? position.entryPrice - fill.stopLevel! : fill.stopLevel! - position.entryPrice;
    if (distance > 1e-9) return distance;
  }
  return notedRisk && notedRisk > 0 && position.size > 0 ? notedRisk / position.size : null;
}

/** Whether the trade is far enough in profit, measured on the price that closes it. Never on an old quote. */
export function breakevenDue(position: Position, distance: number | null, atR: number, quote: Quote | undefined, now: number): boolean {
  if (!(atR > 0) || !distance || !quote || !position.stopLevel) return false;
  if (quote.receivedAt !== undefined && now - quote.receivedAt > STALE_QUOTE_MS) return false;
  const profit = position.direction === 'BUY' ? quote.bid - position.entryPrice : position.entryPrice - quote.ask;
  return profit >= distance * atR - 1e-9;
}

const BREAKEVEN_EPSILON = 1e-6;

/** The stop already sits at the entry or on the profit side of it. */
export function stopAtBreakeven(position: Position): boolean {
  const stop = position.stopLevel;
  if (!stop) return false;
  return position.direction === 'BUY'
    ? stop >= position.entryPrice - BREAKEVEN_EPSILON
    : stop <= position.entryPrice + BREAKEVEN_EPSILON;
}

/**
 * Why the stop cannot go to the entry now, or null when it can. The price the stop is hit on
 * (bid for a buy, ask for a sell) must already be past the entry, or the stop would fire at once.
 */
export function breakevenProblem(position: Position, bid?: number, ask?: number): string | null {
  const price = position.direction === 'BUY' ? bid : ask;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return 'no live price';
  if (position.direction === 'BUY' && !(price > position.entryPrice)) return 'the bid is not above the entry yet';
  if (position.direction === 'SELL' && !(price < position.entryPrice)) return 'the ask is not below the entry yet';
  return null;
}
