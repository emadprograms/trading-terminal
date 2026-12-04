const KNOWN_UTC_TICKERS = new Set([
  'BTC', 'ETH', 'SOL', 'ADA', 'XRP', 'DOT', 'DOGE', 'AVAX', 'LINK', 'LTC'
]);

export function getTzForTicker(ticker: string): string {
  if (!ticker) return 'UTC';
  
  const t = ticker.toUpperCase();
  
  if (
    t.includes('USD') || 
    t.includes('/') || 
    KNOWN_UTC_TICKERS.has(t) ||
    t.startsWith('^') || 
    t.startsWith('/') || 
    t.startsWith('=')
  ) {
    return 'UTC';
  }

  return 'America/New_York';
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

export function getSessionType(timestamp: number, ticker: string): 'PRE' | 'RTH' | 'POST' | 'OTHER' {
  const tz = getTzForTicker(ticker);
  if (tz === 'UTC') return 'RTH';

  const date = new Date(timestamp * 1000);
  const totalMinutesUTC = date.getUTCHours() * 60 + date.getUTCMinutes();
  let totalMinutes = totalMinutesUTC + getNewYorkOffsetMinutes(timestamp);
  if (totalMinutes < 0) totalMinutes += 1440;
  if (totalMinutes >= 1440) totalMinutes -= 1440;

  if (totalMinutes >= 240 && totalMinutes < 570) return 'PRE';
  if (totalMinutes >= 570 && totalMinutes < 960) return 'RTH';
  if (totalMinutes >= 960 && totalMinutes < 1200) return 'POST';
  return 'OTHER';
}
