import type { OrderType } from '../types/trade';

export type Side = 'BUY' | 'SELL';

export interface OrderTicketInput {
  epic: string;
  direction: Side;
  type: OrderType;
  size: number;
  /** Price for a LIMIT or STOP order; ignored for MARKET. */
  level?: number;
  /** Stop loss distance in points; 0 or less means no stop. */
  stopDistance?: number;
  /** Take profit distance in points; 0 or less means no target. */
  takeProfitDistance?: number;
  guaranteedStop?: boolean;
  bid?: number;
  ask?: number;
}

/** Round like the stop level in useTradeStore.placeOrder, so prices never carry float noise. */
const round5 = (value: number) => parseFloat(value.toFixed(5));

/**
 * The price an order would fill at: the ask for a market buy, the bid for a
 * market sell, the chosen level for a working order.
 */
export function entryPrice(input: Pick<OrderTicketInput, 'direction' | 'type' | 'level' | 'bid' | 'ask'>): number | undefined {
  if (input.type !== 'MARKET') return input.level && input.level > 0 ? input.level : undefined;
  return input.direction === 'BUY' ? input.ask : input.bid;
}

/** Stop loss and take profit prices for the order, or undefined when unset or unknown. */
export function bracketPrices(input: OrderTicketInput): { stopPrice?: number; targetPrice?: number } {
  const entry = entryPrice(input);
  if (entry === undefined) return {};
  const sign = input.direction === 'BUY' ? 1 : -1;
  const stop = input.stopDistance && input.stopDistance > 0 ? round5(entry - sign * input.stopDistance) : undefined;
  const target = input.takeProfitDistance && input.takeProfitDistance > 0 ? round5(entry + sign * input.takeProfitDistance) : undefined;
  return { stopPrice: stop, targetPrice: target };
}

/** Why the order can't be sent yet, in plain words, or null when it can. */
export function ticketProblem(input: OrderTicketInput): string | null {
  if (!input.epic) return 'Select a chart to trade its symbol.';
  if (!(input.size > 0)) return 'Set a size above 0.';
  if (input.type !== 'MARKET' && !(input.level && input.level > 0)) return 'Set a price for the order.';
  if (input.type === 'MARKET' && entryPrice(input) === undefined) return 'Waiting for a live price.';
  if (input.guaranteedStop && !(input.stopDistance && input.stopDistance > 0)) return 'A guaranteed stop needs a stop loss.';
  return null;
}

/** The arguments for useTradeStore.placeOrder. Stop loss stays a distance: placeOrder turns it into a level. */
export function buildOrderRequest(input: OrderTicketInput) {
  const { targetPrice } = bracketPrices(input);
  return {
    epic: input.epic,
    size: input.size,
    direction: input.direction,
    type: input.type,
    level: input.type === 'MARKET' ? undefined : input.level,
    stopDistance: input.stopDistance && input.stopDistance > 0 ? input.stopDistance : undefined,
    profitLevel: targetPrice,
    guaranteedStop: !!input.guaranteedStop,
    bid: input.bid,
    ofr: input.ask,
  };
}

const TYPE_WORD: Record<string, string> = { MARKET: 'MKT', LIMIT: 'LMT', STOP: 'STP' };

/** Label of the panel's send button, e.g. "Buy 2 US500 MKT". */
export function submitLabel(input: Pick<OrderTicketInput, 'direction' | 'size' | 'epic' | 'type'>): string {
  const side = input.direction === 'BUY' ? 'Buy' : 'Sell';
  return `${side} ${input.size} ${input.epic} ${TYPE_WORD[input.type] ?? input.type}`;
}
