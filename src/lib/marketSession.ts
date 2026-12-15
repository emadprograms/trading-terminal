/**
 * The US stock market session at a given moment, on New York time (daylight saving handled by Intl).
 * Pre-market 4:00-9:30, regular 9:30-16:00, post-market 16:00-20:00, closed overnight and at weekends.
 * Exchange holidays are not known here, so a holiday weekday reads like a normal one.
 */
export type MarketSession = 'pre' | 'regular' | 'post' | 'closed';

export const MARKET_SESSION_LABELS: Record<MarketSession, string> = {
  pre: 'Pre-market',
  regular: 'Regular hours',
  post: 'Post-market',
  closed: 'Market closed',
};

const nyParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function marketSession(at: Date): MarketSession {
  const parts = nyParts.formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = get('weekday');
  if (weekday === 'Sat' || weekday === 'Sun') return 'closed';

  const minutes = (Number(get('hour')) % 24) * 60 + Number(get('minute'));
  if (minutes >= 4 * 60 && minutes < 9 * 60 + 30) return 'pre';
  if (minutes >= 9 * 60 + 30 && minutes < 16 * 60) return 'regular';
  if (minutes >= 16 * 60 && minutes < 20 * 60) return 'post';
  return 'closed';
}
