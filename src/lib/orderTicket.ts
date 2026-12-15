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
  /** Local time the quote arrived (usePriceStore receivedAt); market orders refuse an old one. */
  quoteReceivedAt?: number;
  /** For tests: the current time. */
  now?: number;
}

/**
 * Toast once the broker has the order. It is not yet accepted: the verdict (filled, working or
 * rejected) follows in its own notice a moment later.
 */
export const ORDER_SENT_TEXT = 'Order sent: waiting for the broker';

/** A second click on an order button within this long is taken as a double-click and ignored. */
export const ONE_CLICK_GUARD_MS = 500;

/** A market order is refused on a quote older than this: the price stream has likely stopped. */
export const STALE_QUOTE_MS = 30_000;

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
  if (input.type === 'MARKET' && input.quoteReceivedAt !== undefined) {
    const age = (input.now ?? Date.now()) - input.quoteReceivedAt;
    if (age > STALE_QUOTE_MS) {
      return `No price update for ${Math.round(age / 1000)}s: the price feed may have stopped. No order was sent.`;
    }
  }
  if (input.guaranteedStop && !(input.stopDistance && input.stopDistance > 0)) return 'A guaranteed stop needs a stop loss.';
  return null;
}

/**
 * The arguments for useTradeStore.placeOrder. Stop loss stays a distance. Take profit is a
 * distance for a market order, so the broker measures it from the real fill (a level worked out
 * from the last quote can land on the wrong side of a fast fill), and a level for a working order.
 */
export function buildOrderRequest(input: OrderTicketInput) {
  const isMarket = input.type === 'MARKET';
  const takeProfit = input.takeProfitDistance && input.takeProfitDistance > 0 ? input.takeProfitDistance : undefined;
  const { targetPrice } = bracketPrices(input);
  return {
    epic: input.epic,
    size: input.size,
    direction: input.direction,
    type: input.type,
    level: isMarket ? undefined : input.level,
    stopDistance: input.stopDistance && input.stopDistance > 0 ? input.stopDistance : undefined,
    profitLevel: isMarket ? undefined : targetPrice,
    profitDistance: isMarket ? takeProfit : undefined,
    guaranteedStop: !!input.guaranteedStop,
    bid: input.bid,
    ofr: input.ask,
  };
}

/** A guaranteed stop only means something with a stop: off whenever there is no stop distance. */
export const effectiveGuaranteedStop = (settings?: { stopDistance?: number; guaranteedStop?: boolean }): boolean =>
  !!settings?.guaranteedStop && (settings.stopDistance ?? 0) > 0;

const TYPE_WORD: Record<string, string> = { MARKET: 'MKT', LIMIT: 'LMT', STOP: 'STP' };

/** Label of the panel's send button, e.g. "Buy 2 US500 MKT". */
export function submitLabel(input: Pick<OrderTicketInput, 'direction' | 'size' | 'epic' | 'type'>): string {
  const side = input.direction === 'BUY' ? 'Buy' : 'Sell';
  return `${side} ${input.size} ${input.epic} ${TYPE_WORD[input.type] ?? input.type}`;
}
