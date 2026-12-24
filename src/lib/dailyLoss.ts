import type { Execution, Position } from '../types/trade';
import { dayKey } from './priorDay';

/**
 * The day's profit or loss for the daily loss limit: trades closed today plus what the open
 * positions are worth now. Prices only: the spread is in it, because
 * fills and open positions use bid and ask prices; overnight fees and other charges are not.
 *
 * The day runs from midnight to midnight in New York, so one US session (pre-market to
 * after-hours) is always one day. A position held over midnight counts with its whole open result.
 */

/** New York day of a moment, e.g. "2026-12-24". */
export const tradingDay = (ms: number): string => dayKey(ms, true);

interface Quote { bid: number; ask: number }

export interface DayPnl {
  realized: number;
  open: number;
  total: number;
  /** Closes today whose entry price is not known, so they are not counted. */
  unknownCloses: number;
  /** Open positions without a price yet, so they are not counted. */
  unpricedPositions: number;
}

const signed = (direction: 'BUY' | 'SELL', entry: number, exit: number, size: number) =>
  (direction === 'BUY' ? exit - entry : entry - exit) * size;

/** Result of every close, with the entry price averaged per deal as fills come in. */
export function closedResults(executions: readonly Execution[], positions: readonly Position[] = []): { execution: Execution; pnl: number | null }[] {
  const entries = new Map<string, { size: number; cost: number; direction: 'BUY' | 'SELL' }>();
  const results: { execution: Execution; pnl: number | null }[] = [];
  for (const execution of [...executions].sort((a, b) => a.timestamp - b.timestamp)) {
    const { dealId, size, price, direction } = execution;
    if (execution.action === 'ENTRY') {
      const known = entries.get(dealId);
      if (!known) entries.set(dealId, { size, cost: size * price, direction });
      else if (known.direction === direction) entries.set(dealId, { ...known, size: known.size + size, cost: known.cost + size * price });
      continue;
    }
    // An EXIT's direction is the closing side, so the position was the other way.
    const side = direction === 'BUY' ? 'SELL' : 'BUY';
    const known = entries.get(dealId);
    const entry = known && known.size > 0
      ? known.cost / known.size
      : execution.openPrice || positions.find(p => p.dealId === dealId)?.entryPrice;
    results.push({ execution, pnl: entry ? signed(known?.direction ?? side, entry, price, size) : null });
  }
  return results;
}

export function dayPnl(
  { executions, positions }: { executions: readonly Execution[]; positions: readonly Position[] },
  prices: Record<string, Quote | undefined>,
  now: number,
): DayPnl {
  const today = tradingDay(now);
  let realized = 0;
  let unknownCloses = 0;
  for (const { execution, pnl } of closedResults(executions, positions)) {
    if (tradingDay(execution.timestamp) !== today) continue;
    if (pnl === null) unknownCloses++;
    else realized += pnl;
  }
  let open = 0;
  let unpricedPositions = 0;
  for (const p of positions) {
    const quote = prices[p.epic];
    const price = p.direction === 'BUY' ? quote?.bid : quote?.ask;
    if (price && price > 0 && p.entryPrice > 0) open += signed(p.direction, p.entryPrice, price, p.size);
    else unpricedPositions++;
  }
  return { realized, open, total: realized + open, unknownCloses, unpricedPositions };
}

/**
 * True for a market order that only makes the symbol's position smaller: the opposite side, and no
 * bigger than what is open (market orders still on their way included). It is allowed after the
 * limit is hit, because it is another way to close.
 */
export function onlyReduces(
  order: { epic: string; direction: 'BUY' | 'SELL'; size: number; type?: string },
  positions: readonly Position[],
  pendingMarketOrders: readonly { epic: string; direction: 'BUY' | 'SELL'; size: number }[] = [],
): boolean {
  if ((order.type ?? 'MARKET') !== 'MARKET') return false;
  const net = [...positions, ...pendingMarketOrders]
    .filter(p => p.epic === order.epic)
    .reduce((sum, p) => sum + (p.direction === 'BUY' ? p.size : -p.size), 0);
  const reducible = order.direction === 'SELL' ? net : -net;
  return order.size <= reducible + 1e-6;
}
