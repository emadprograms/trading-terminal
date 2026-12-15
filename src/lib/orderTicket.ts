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
  /** The trader turned the stop loss on: the order is refused rather than sent without one. */
  stopOn?: boolean;
  /** The trader turned the take profit on: the order is refused rather than sent without one. */
  targetOn?: boolean;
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
  if (input.stopOn && !(input.stopDistance && input.stopDistance > 0)) return 'Waiting for a price to size the stop loss. No order was sent.';
  if (input.targetOn && !(input.takeProfitDistance && input.takeProfitDistance > 0)) return 'Waiting for a price to size the take profit. No order was sent.';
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

export interface BracketSettings {
  stopDistance?: number;
  takeProfitDistance?: number;
  guaranteedStop?: boolean;
  stopOn?: boolean;
  targetOn?: boolean;
}

/** Which of the stop loss and take profit a symbol starts with, until its own toggle is clicked. */
export type DefaultBrackets = 'both' | 'sl' | 'tp' | 'none';

export interface BracketDefaultsInput {
  /** What a symbol starts with: both on, only the stop, only the target, or neither. */
  startWith: DefaultBrackets;
  /** Stop loss as a percent of price, e.g. 0.5. */
  stopPercent: number;
  /** Take profit as a multiple of the stop distance, e.g. 2. */
  rewardRisk: number;
}

/** Until the trader changes them: both on, stop 0.5% of price, target 2x the stop. */
export const DEFAULT_BRACKET_DEFAULTS: BracketDefaultsInput = { startWith: 'both', stopPercent: 0.5, rewardRisk: 2 };

export interface ResolvedBrackets {
  stopOn: boolean;
  targetOn: boolean;
  /** Distance to send, in points; 0 when the stop is off or can't be sized yet. */
  stopDistance: number;
  /** Distance to send, in points; 0 when the target is off or can't be sized yet. */
  takeProfitDistance: number;
  /** True when the distance comes from the percent rule, not points typed for the symbol. */
  stopAuto: boolean;
  targetAuto: boolean;
  guaranteedStop: boolean;
}

/** Whether a symbol's stop loss is on: its own toggle, or, if never clicked, the default. */
export const isStopOn = (settings?: BracketSettings, startWith: DefaultBrackets = DEFAULT_BRACKET_DEFAULTS.startWith): boolean =>
  settings?.stopOn ?? (startWith === 'both' || startWith === 'sl');

/** Whether a symbol's take profit is on: its own toggle, or, if never clicked, the default. */
export const isTargetOn = (settings?: BracketSettings, startWith: DefaultBrackets = DEFAULT_BRACKET_DEFAULTS.startWith): boolean =>
  settings?.targetOn ?? (startWith === 'both' || startWith === 'tp');

const roundTo = (value: number, decimals: number) => {
  const step = 10 ** -decimals;
  const rounded = parseFloat(value.toFixed(decimals));
  // Never let a tiny distance round away to nothing: keep at least one price step.
  return value > 0 && rounded <= 0 ? step : rounded;
};

/**
 * The stop loss and take profit an order should carry. Each is on or off by the symbol's own
 * toggle, or by `startWith` until that toggle is clicked. Points saved for the symbol win. When
 * the stop is on with no points saved, it is `stopPercent` of `refPrice`. When the target is on
 * with no points saved, it is the stop distance (saved or automatic) times `rewardRisk`.
 * `refPrice` is the price the order is sized from: the mid for a market order, the level for a
 * working order. `decimals` rounds the automatic distances to the symbol's price steps.
 */
export function resolveBrackets(
  settings: BracketSettings | undefined,
  defaultsIn: Partial<BracketDefaultsInput> | undefined,
  refPrice: number | undefined,
  decimals = 5,
): ResolvedBrackets {
  const defaults = { ...DEFAULT_BRACKET_DEFAULTS, ...defaultsIn };
  const stopOn = isStopOn(settings, defaults.startWith);
  const targetOn = isTargetOn(settings, defaults.startWith);
  const savedStop = settings?.stopDistance && settings.stopDistance > 0 ? settings.stopDistance : 0;
  const savedTarget = settings?.takeProfitDistance && settings.takeProfitDistance > 0 ? settings.takeProfitDistance : 0;
  const autoStop = refPrice && refPrice > 0 && defaults.stopPercent > 0
    ? roundTo((refPrice * defaults.stopPercent) / 100, decimals)
    : 0;
  const stopBasis = savedStop || autoStop;
  const autoTarget = stopBasis > 0 && defaults.rewardRisk > 0 ? roundTo(stopBasis * defaults.rewardRisk, decimals) : 0;
  const stopDistance = stopOn ? stopBasis : 0;
  const takeProfitDistance = targetOn ? (savedTarget || autoTarget) : 0;
  return {
    stopOn,
    targetOn,
    stopDistance,
    takeProfitDistance,
    stopAuto: stopOn && !savedStop,
    targetAuto: targetOn && !savedTarget,
    guaranteedStop: !!settings?.guaranteedStop && stopOn && stopDistance > 0,
  };
}

/** The price a market order's automatic stop and target are sized from: the mid, or whichever side is known. */
export function midPrice(bid?: number, ask?: number): number | undefined {
  if (bid !== undefined && ask !== undefined) return (bid + ask) / 2;
  return bid ?? ask;
}

const TYPE_WORD: Record<string, string> = { MARKET: 'MKT', LIMIT: 'LMT', STOP: 'STP' };

/** Label of the panel's send button, e.g. "Buy 2 US500 MKT". */
export function submitLabel(input: Pick<OrderTicketInput, 'direction' | 'size' | 'epic' | 'type'>): string {
  const side = input.direction === 'BUY' ? 'Buy' : 'Sell';
  return `${side} ${input.size} ${input.epic} ${TYPE_WORD[input.type] ?? input.type}`;
}
