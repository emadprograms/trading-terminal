/**
 * The US stock market session at a given moment, on New York time (daylight saving handled by Intl).
 * Pre-market 4:00-9:30, regular 9:30-16:00, post-market 16:00-20:00, overnight 20:00-4:00 on the
 * nights before a trading day (Sunday to Thursday nights, and the night after a holiday).
 * On an early close regular hours end at 13:00 and post-market at 17:00. Closed at weekends, on
 * holidays, and on the night before one.
 */
import { EARLY_CLOSE_MINUTES, EARLY_LATE_SESSION_END_MINUTES, dayNumber, isTradingDay, marketDay } from './usMarketCalendar';

export type MarketSession = 'pre' | 'regular' | 'post' | 'overnight' | 'closed';

export const MARKET_SESSION_LABELS: Record<MarketSession, string> = {
  pre: 'Pre-market',
  regular: 'Regular hours',
  post: 'Post-market',
  overnight: 'Overnight',
  closed: 'Market closed',
};

const OVERNIGHT_START = 20 * 60;

const nyParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function newYorkClock(at: Date): { day: number; minutes: number } {
  const parts = nyParts.formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { day: dayNumber(get('year'), get('month'), get('day')), minutes: (get('hour') % 24) * 60 + get('minute') };
}

export function marketSession(at: Date): MarketSession {
  const { day, minutes } = newYorkClock(at);
  // The evening belongs to the next day's session: open when tomorrow is a trading day.
  if (minutes >= OVERNIGHT_START) return isTradingDay(day + 1) ? 'overnight' : 'closed';
  if (!isTradingDay(day)) return 'closed';
  if (minutes < 4 * 60) return 'overnight';
  if (minutes < 9 * 60 + 30) return 'pre';
  const early = marketDay(day)?.kind === 'early';
  if (minutes < (early ? EARLY_CLOSE_MINUTES : 16 * 60)) return 'regular';
  return minutes < (early ? EARLY_LATE_SESSION_END_MINUTES : OVERNIGHT_START) ? 'post' : 'closed';
}

/** The session's name with what is special about the day: a holiday's name, or the early close. */
export function marketSessionLabel(at: Date): string {
  const session = marketSession(at);
  const { day } = newYorkClock(at);
  const special = marketDay(day);
  if (session === 'closed' && special?.kind === 'holiday') return `Market closed: ${special.name}`;
  if (special?.kind === 'early' && (session === 'pre' || session === 'regular')) {
    return `${MARKET_SESSION_LABELS[session]}, closes early at 1 PM New York time`;
  }
  return MARKET_SESSION_LABELS[session];
}
