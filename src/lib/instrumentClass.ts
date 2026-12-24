/**
 * Classification of an instrument from Capital.com's market details
 * (`marketDetails[].instrument` of `GET /api/v1/markets?epics=`).
 *
 * US session rules (RTH filtering, New York trading dates) apply only to an
 * instrument positively identified as a US share or ETF. Anything else,
 * including anything not yet known, trades around the clock as far as the app is
 * concerned: wrongly filtering hides candles and fills, wrongly not filtering
 * merely shows more. The epic's spelling says nothing (GOLD, DE40, EURGBP).
 */

export interface InstrumentDetails {
  /** `instrument.type`: SHARES, CURRENCIES, INDICES, COMMODITIES, CRYPTOCURRENCIES. */
  type?: string;
  /** `instrument.currency`: the currency prices (and so price-difference P&L) are in. */
  currency?: string;
  /** `instrument.openingHours`: per weekday "HH:MM - HH:MM" intervals, plus `zone`. */
  openingHours?: Record<string, unknown>;
  /** `dealingRules.minDealSize`: the smallest order the broker takes. */
  minSize?: number;
  /** `dealingRules.minSizeIncrement`: order sizes go up in these steps. */
  sizeStep?: number;
}

/**
 * The steps a size worked out from a dollar risk may take. US shares stay in whole shares.
 * Anything else (crypto, forex, indices) follows the broker's smallest size and step, so a
 * $50 risk on BTC gives 0.02 and not 0. Whole units while the broker's rules are not known.
 */
export function sizeRules(details: InstrumentDetails | undefined): { min: number; step: number } {
  if (!details || EQUITY_TYPES.has(details.type?.toUpperCase() ?? '')) return { min: 1, step: 1 };
  const step = details.sizeStep || details.minSize;
  if (!step) return { min: 1, step: 1 };
  return { min: details.minSize || step, step };
}

/** Capital.com lists ETFs under SHARES; ETF is accepted in case it is ever told apart. */
const EQUITY_TYPES = new Set(['SHARES', 'ETF']);
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'];
const INTERVAL = /^\s*(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\s*$/;

/**
 * Minutes after 00:00 UTC that lie inside the US regular session (09:30-16:00
 * New York) both in summer and in winter: 15:00 and 19:30.
 */
const US_SESSION_PROBES_UTC = [15 * 60, 19 * 60 + 30];

function parseIntervals(value: unknown): [number, number][] {
  if (!Array.isArray(value)) return [];
  const intervals: [number, number][] = [];
  for (const entry of value) {
    const match = typeof entry === 'string' ? INTERVAL.exec(entry) : null;
    if (!match) continue;
    const [fromH, fromM, toH, toM] = match.slice(1).map(Number);
    const from = fromH * 60 + fromM;
    const to = toH * 60 + toM;
    intervals.push([from, to > from ? to : 24 * 60]); // "22:00 - 00:00" runs to midnight
  }
  return intervals;
}

/**
 * False only if readable UTC opening hours show the market closed during the US
 * regular session on every weekday: a USD-quoted listing elsewhere (London,
 * Asia). Absent or unreadable hours do not contradict anything.
 */
function hoursAllowUsListing(openingHours: InstrumentDetails['openingHours']): boolean {
  if (!openingHours || openingHours.zone !== 'UTC') return true;
  const days = WEEKDAYS.map(day => parseIntervals(openingHours[day])).filter(day => day.length > 0);
  if (days.length === 0) return true;
  return days.some(day => US_SESSION_PROBES_UTC.every(probe => day.some(([from, to]) => probe >= from && probe < to)));
}

// Asked for every candle and tick; details objects are replaced, never mutated.
const classified = new WeakMap<InstrumentDetails, boolean>();

export function isUsEquity(details: InstrumentDetails | undefined): boolean {
  if (!details) return false;
  let result = classified.get(details);
  if (result === undefined) {
    result =
      EQUITY_TYPES.has(details.type?.toUpperCase() ?? '') &&
      details.currency?.toUpperCase() === 'USD' &&
      hoursAllowUsListing(details.openingHours);
    classified.set(details, result);
  }
  return result;
}
