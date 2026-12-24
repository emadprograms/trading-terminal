import { useInstrumentDetailsStore } from '../store/useInstrumentDetailsStore';
import { isUsEquity, type InstrumentDetails } from './instrumentClass';
import { EARLY_CLOSE_MINUTES, EARLY_LATE_SESSION_END_MINUTES, marketDay } from './usMarketCalendar';

export type TickerTz = 'UTC' | 'America/New_York';
export type SessionType = 'PRE' | 'RTH' | 'POST' | 'OTHER';

/** New York (US session rules) only for an identified US equity; otherwise 24h UTC. */
export function tzForDetails(details: InstrumentDetails | undefined): TickerTz {
  return isUsEquity(details) ? 'America/New_York' : 'UTC';
}

/**
 * Time zone of an instrument according to what is known right now. Market details
 * arrive after the first render: anything memoised or drawn from this must also
 * depend on `useTickerTz`.
 */
export function getTzForTicker(ticker: string): TickerTz {
  return tzForDetails(useInstrumentDetailsStore.getState().details[ticker]);
}

export function getTzLabel(tz: string): string {
  return tz === 'America/New_York' ? 'ET' : 'UTC';
}

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: 'numeric',
  minute: 'numeric',
  hour12: false
});

// New York's UTC offset in minutes, cached per UTC hour. Not per day: on the
// days clocks change it differs before and after the switch, which always falls
// on a whole UTC hour.
const offsetByUtcHour = new Map<number, number>();

function getNewYorkOffsetMinutes(timestamp: number): number {
  const utcHour = Math.floor(timestamp / 3600);
  let offset = offsetByUtcHour.get(utcHour);
  if (offset === undefined) {
    const date = new Date(utcHour * 3_600_000);
    const [h, m] = formatter.format(date).split(':').map(Number); // "H:MM" or "HH:MM"
    offset = h * 60 + m - date.getUTCHours() * 60;
    // Handle wrap around (day boundary)
    if (offset > 720) offset -= 1440;
    if (offset < -720) offset += 1440;
    offsetByUtcHour.set(utcHour, offset);
  }
  return offset;
}

/**
 * The US equity session a moment falls in, by the New York clock and the exchange calendar: no
 * sessions on a holiday, and on an early close regular hours end at 13:00 and post-market at 17:00.
 */
export function getUsSessionType(timestamp: number): SessionType {
  const localMinutes = Math.floor(timestamp / 60) + getNewYorkOffsetMinutes(timestamp);
  const day = Math.floor(localMinutes / 1440);
  const totalMinutes = localMinutes - day * 1440;

  const special = marketDay(day);
  if (special?.kind === 'holiday') return 'OTHER';
  if (totalMinutes >= 240 && totalMinutes < 570) return 'PRE';
  if (special?.kind === 'early' && totalMinutes >= EARLY_CLOSE_MINUTES) {
    return totalMinutes < EARLY_LATE_SESSION_END_MINUTES ? 'POST' : 'OTHER';
  }
  if (totalMinutes >= 570 && totalMinutes < 960) return 'RTH';
  if (totalMinutes >= 960 && totalMinutes < 1200) return 'POST';
  return 'OTHER';
}

/** Session of a moment for one instrument; instruments without US sessions are always 'RTH'. */
export function getSessionType(timestamp: number, ticker: string): SessionType {
  if (getTzForTicker(ticker) === 'UTC') return 'RTH';
  return getUsSessionType(timestamp);
}
