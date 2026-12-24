import type { Execution, Position } from '../types/trade';
import { STALE_QUOTE_MS } from './orderTicket';

/**
 * Automatic breakeven (Settings > Orders, off by default): once a trade is up `atR` times the risk
 * of its first stop, its stop goes to the entry price.
 */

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
