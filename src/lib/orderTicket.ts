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
  /** The size was worked out from a dollar risk: it needs a stop, and 0 means the risk is too small. */
  sizedByRisk?: boolean;
  /** The dollar risk the size came from (with sizedByRisk). */
  riskDollars?: number;
  /** The smallest size the risk may buy (with sizedByRisk); 1 when not given. */
  minSize?: number;
  /** The automatic stop is sized from the ATR, which may still be loading. */
  stopByAtr?: boolean;
  /** LIVE only: the most shares one order may have (0 or unset: no limit). */
  maxShares?: number;
  /** LIVE only: the most one order may be worth, size x entry price (0 or unset: no limit). */
  maxValue?: number;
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

const waitingForStop = (input: OrderTicketInput) =>
  `Waiting for ${input.stopByAtr ? 'the ATR' : 'a price'} to size the stop loss. No order was sent.`;

/** Why the order can't be sent yet, in plain words, or null when it can. */
export function ticketProblem(input: OrderTicketInput): string | null {
  if (!input.epic) return 'Select a chart to trade its symbol.';
  if (!input.sizedByRisk && !(input.size > 0)) return 'Set a size above 0.';
  if (input.type !== 'MARKET' && !(input.level && input.level > 0)) return 'Set a price for the order.';
  const wrongSide = levelOnWrongSide(input);
  if (wrongSide) return wrongSide;
  if (input.type === 'MARKET' && entryPrice(input) === undefined) return 'Waiting for a live price.';
  if (input.type === 'MARKET' && input.quoteReceivedAt !== undefined) {
    const age = (input.now ?? Date.now()) - input.quoteReceivedAt;
    if (age > STALE_QUOTE_MS) {
      return `No price update for ${Math.round(age / 1000)}s: the price feed may have stopped. No order was sent.`;
    }
  }
  if (input.sizedByRisk && !(input.riskDollars && input.riskDollars > 0)) {
    return 'Set your dollar risk per trade first. No order was sent.';
  }
  if (input.sizedByRisk && !(input.stopDistance && input.stopDistance > 0)) {
    return input.stopOn
      ? waitingForStop(input)
      : 'Sizing by dollar risk needs a stop loss: turn the stop on. No order was sent.';
  }
  if (input.sizedByRisk && !(input.size > 0)) {
    return input.minSize && input.minSize !== 1
      ? `Your dollar risk is less than the smallest size (${input.minSize}) with this stop. No order was sent.`
      : 'Your dollar risk is less than one share with this stop. No order was sent.';
  }
  const capProblem = liveCapProblem(input);
  if (capProblem) return capProblem;
  if (input.stopOn && !(input.stopDistance && input.stopDistance > 0)) return waitingForStop(input);
  if (input.targetOn && !(input.takeProfitDistance && input.takeProfitDistance > 0)) return 'Waiting for a price to size the take profit. No order was sent.';
  if (input.guaranteedStop && !(input.stopDistance && input.stopDistance > 0)) return 'A guaranteed stop needs a stop loss.';
  const stopInSpread = stopInsideSpread(input);
  if (stopInSpread) return stopInSpread;
  return null;
}

/**
 * Why a limit or stop order's price is on the wrong side of the market, or null. A buy limit and a
 * sell stop wait below the price, a sell limit and a buy stop above it. On the other side the order
 * could not rest: it is usually a typing mistake (400000 for 40000) or the wrong order type.
 * A price equal to the market passes, and so does any price while no recent quote is known.
 */
export function levelOnWrongSide(input: Pick<OrderTicketInput, 'direction' | 'type' | 'level' | 'bid' | 'ask' | 'quoteReceivedAt' | 'now'>): string | null {
  const { direction, type, level } = input;
  if (type === 'MARKET' || !level) return null;
  if (input.quoteReceivedAt !== undefined && (input.now ?? Date.now()) - input.quoteReceivedAt > STALE_QUOTE_MS) return null;
  const market = direction === 'BUY' ? input.ask : input.bid;
  if (!market || !(market > 0)) return null;
  const waitsBelow = (direction === 'BUY') === (type === 'LIMIT');
  if (waitsBelow ? level <= market : level >= market) return null;
  const order = `${direction === 'BUY' ? 'buy' : 'sell'} ${type === 'LIMIT' ? 'limit' : 'stop'}`;
  return `A ${order} must be ${waitsBelow ? 'below' : 'above'} the current price of ${round5(market)}. No order was sent.`;
}

/** Why the order breaks a LIVE limit (max shares or max value per order), or null. */
export function liveCapProblem(input: Pick<OrderTicketInput, 'size' | 'maxShares' | 'maxValue' | 'direction' | 'type' | 'level' | 'bid' | 'ask'>): string | null {
  if (input.maxShares && input.maxShares > 0 && input.size > input.maxShares) {
    return `Size ${input.size} is over your LIVE limit of ${input.maxShares} shares per order. No order was sent.`;
  }
  const entry = entryPrice(input);
  if (input.maxValue && input.maxValue > 0 && entry !== undefined) {
    const value = input.size * entry;
    if (value > input.maxValue) {
      return `This order is worth $${value.toFixed(2)}, over your LIVE limit of $${input.maxValue} per order. No order was sent.`;
    }
  }
  return null;
}

/** Whole units, unless the market takes smaller sizes (see instrumentClass.sizeRules). */
export interface SizeSteps {
  min: number;
  step: number;
}
const WHOLE_UNITS: SizeSteps = { min: 1, step: 1 };

/**
 * Size for a dollar risk: the risk divided by the stop distance (the loss per share if the
 * stop is hit), rounded down to the market's size step (whole shares for stocks) so the loss
 * never goes over the risk. 0 when there is no stop or the risk buys less than the smallest size.
 */
export function sizeFromRisk(riskDollars: number, stopDistance: number, { min, step }: SizeSteps = WHOLE_UNITS): number {
  if (!(riskDollars > 0) || !(stopDistance > 0) || !(step > 0)) return 0;
  // The nudge keeps float noise (50 / 0.5 = 99.99999) from losing a step.
  const size = parseFloat((Math.floor(riskDollars / stopDistance / step + 1e-9) * step).toFixed(8));
  return size >= min - 1e-9 ? size : 0;
}

/** Dollars lost at the stop, dollars made at the target, and reward to risk, for one order. */
export function orderRisk(size: number, stopDistance: number, takeProfitDistance: number): { risk: number; reward: number; rr: number } | null {
  if (!(size > 0) || !(stopDistance > 0)) return null;
  const risk = size * stopDistance;
  const reward = takeProfitDistance > 0 ? size * takeProfitDistance : 0;
  return { risk, reward, rr: reward > 0 ? reward / risk : 0 };
}

/**
 * A stop is measured from the entry, but it triggers on the price that closes the trade: the bid
 * for a buy, the ask for a sell. A stop no wider than the spread already sits at or past that
 * price, so the trade would close the moment it opens. Such an order is refused, never widened
 * behind the trader's back. Points typed for a symbol can do this; the automatic stop can't,
 * because it adds the spread (see resolveBrackets). For a working order the spread at the fill
 * isn't known, so today's spread is the guide.
 */
export function stopInsideSpread(input: Pick<OrderTicketInput, 'stopDistance' | 'bid' | 'ask'>): string | null {
  const distance = input.stopDistance ?? 0;
  const spread = spreadOf(input.bid, input.ask);
  if (!(distance > 0) || !(spread > 0)) return null;
  if (round5(distance) > round5(spread)) return null;
  const decimals = Math.min(5, Math.max(2, decimalsOf(spread), decimalsOf(distance)));
  return `Stop loss of ${distance.toFixed(decimals)} is inside the spread of ${spread.toFixed(decimals)}: it would close the trade at once. No order was sent. Widen the stop or clear the typed points to use the automatic stop.`;
}

const decimalsOf = (n: number) => {
  const text = String(round5(n));
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
};

/** The gap between ask and bid, or 0 when either side is unknown. */
export function spreadOf(bid?: number, ask?: number): number {
  if (bid === undefined || ask === undefined || !(bid > 0) || !(ask > 0)) return 0;
  return Math.max(0, round5(ask - bid));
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
  /** Size the automatic stop from the ATR instead of a percent of price. */
  stopBy?: 'percent' | 'atr';
  /** With stopBy 'atr': how many ATRs. */
  atrMultiple?: number;
}

/** ATRs in an automatic stop until the trader changes it. */
export const DEFAULT_ATR_MULTIPLE = 1.5;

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
  /** The spread added to an automatic stop (0 for typed points or an unknown spread). */
  spreadAllowance: number;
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

/** Rounds up to the price step: a distance a hair under a step becomes that step, never less. */
const roundUpTo = (value: number, decimals: number) => {
  const factor = 10 ** decimals;
  // The small nudge keeps float noise (3.0400000001) from rounding up a whole step.
  return parseFloat((Math.ceil(value * factor - 1e-6) / factor).toFixed(decimals));
};

/**
 * The stop loss and take profit an order should carry. Each is on or off by the symbol's own
 * toggle, or by `startWith` until that toggle is clicked. Points saved for the symbol win.
 *
 * Automatic stop: `stopPercent` of `refPrice`, plus the `spread`. The broker measures the stop
 * from the entry (the ask for a buy, the bid for a sell), but it triggers on the closing side
 * (the bid for a buy, the ask for a sell). Adding the spread puts the stop `stopPercent` beyond
 * the closing side, so it never starts at or past the price that would trigger it.
 * Example: a buy at the ask 302.64 with the bid at 301.11 (spread 1.53), and 0.5% of the mid is
 * 1.51. Without the spread the stop sat at 302.64 - 1.51 = 301.13, above the bid, so it closed
 * the trade at once. With it the distance is 1.51 + 1.53 = 3.04 and the stop sits at 299.60,
 * 1.51 below the bid. The target is 2 x 3.04 = 6.08 above the entry, at 308.72.
 *
 * Automatic target: the full stop distance (saved or automatic, spread included) times
 * `rewardRisk`, measured from the entry. The money at risk is the whole stop distance, so the
 * target keeps the reward at `rewardRisk` times the real risk. A target sits beyond the entry,
 * on the far side of the spread, so it can't trigger at once.
 *
 * With `stopBy: 'atr'` the same distance is `atrMultiple` x `atr` instead of a percent of the price;
 * the spread and the target work the same way. While the ATR is not known the distance is 0, and
 * ticketProblem refuses an order whose stop is on but has no distance.
 *
 * `refPrice` is the price the order is sized from: the mid for a market order, the level for a
 * working order. `spread` is ask minus bid now (for a working order, the best guess of the
 * spread at the fill). `decimals` rounds the automatic distances to the symbol's price steps.
 */
export function resolveBrackets(
  settings: BracketSettings | undefined,
  defaultsIn: Partial<BracketDefaultsInput> | undefined,
  refPrice: number | undefined,
  decimals = 5,
  spread = 0,
  atr?: number,
): ResolvedBrackets {
  const defaults = { ...DEFAULT_BRACKET_DEFAULTS, ...defaultsIn };
  const stopOn = isStopOn(settings, defaults.startWith);
  const targetOn = isTargetOn(settings, defaults.startWith);
  const savedStop = settings?.stopDistance && settings.stopDistance > 0 ? settings.stopDistance : 0;
  const savedTarget = settings?.takeProfitDistance && settings.takeProfitDistance > 0 ? settings.takeProfitDistance : 0;
  const spreadAllowance = spread > 0 && Number.isFinite(spread) ? spread : 0;
  // Rounded up to a price step after adding the spread, so rounding never pulls the stop back into it.
  const autoBase = defaults.stopBy === 'atr'
    ? (atr ?? 0) * (defaults.atrMultiple ?? DEFAULT_ATR_MULTIPLE)
    : refPrice && refPrice > 0 ? (refPrice * defaults.stopPercent) / 100 : 0;
  const autoStop = autoBase > 0 ? roundUpTo(roundTo(autoBase, decimals) + spreadAllowance, decimals) : 0;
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
    spreadAllowance: stopOn && !savedStop && stopDistance > 0 ? spreadAllowance : 0,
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

export interface SizingInput {
  byRisk: boolean;
  riskDollars: number;
  liveMaxShares: number;
  liveMaxValue: number;
}

/**
 * The size an order sends: the fixed size saved for the symbol, or, when sizing by dollar risk,
 * the size that loses `riskDollars` at the stop. `fraction` is 0.5 for the half-size hotkeys.
 * `steps` are the market's size steps.
 */
export function sizeForOrder(
  fixedSize: number,
  rules: Partial<SizingInput> | undefined,
  stopDistance: number,
  fraction = 1,
  steps: SizeSteps = WHOLE_UNITS,
): { size: number; sizedByRisk: boolean; riskDollars?: number; minSize?: number } {
  if (rules?.byRisk) {
    const riskDollars = (rules.riskDollars ?? 0) * fraction;
    return { size: sizeFromRisk(riskDollars, stopDistance, steps), sizedByRisk: true, riskDollars, ...(steps.min !== 1 ? { minSize: steps.min } : {}) };
  }
  return { size: fixedSize * fraction, sizedByRisk: false };
}

/** The per-order limits that apply: only on LIVE, and only those set above 0. */
export function liveLimits(environment: string | undefined, rules: Partial<SizingInput> | undefined): { maxShares?: number; maxValue?: number } {
  if (environment !== 'LIVE' || !rules) return {};
  return {
    maxShares: rules.liveMaxShares && rules.liveMaxShares > 0 ? rules.liveMaxShares : undefined,
    maxValue: rules.liveMaxValue && rules.liveMaxValue > 0 ? rules.liveMaxValue : undefined,
  };
}
