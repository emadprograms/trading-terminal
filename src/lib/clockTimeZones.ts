/**
 * Time zones the bottom bar clock and the charts' intraday time axis can show,
 * chosen in Settings > Appearance > Bottom bar.
 * `local` follows the computer's own time zone. The short tag is written after the time.
 */
export const LOCAL_TIME_ZONE = 'local';
export const DEFAULT_CLOCK_TIME_ZONE = 'Asia/Bahrain';

export const CLOCK_TIME_ZONES: { value: string; label: string; tag: string }[] = [
  { value: 'Asia/Bahrain', label: 'Bahrain', tag: 'BH' },
  { value: LOCAL_TIME_ZONE, label: "This computer's time zone", tag: '' },
  { value: 'America/New_York', label: 'New York', tag: 'NY' },
  { value: 'America/Chicago', label: 'Chicago', tag: 'CHI' },
  { value: 'America/Los_Angeles', label: 'Los Angeles', tag: 'LA' },
  { value: 'UTC', label: 'UTC', tag: 'UTC' },
  { value: 'Europe/London', label: 'London', tag: 'LDN' },
  { value: 'Europe/Berlin', label: 'Frankfurt', tag: 'FRA' },
  { value: 'Asia/Riyadh', label: 'Riyadh', tag: 'KSA' },
  { value: 'Asia/Dubai', label: 'Dubai', tag: 'DXB' },
  { value: 'Asia/Kolkata', label: 'India', tag: 'IST' },
  { value: 'Asia/Singapore', label: 'Singapore', tag: 'SGP' },
  { value: 'Asia/Hong_Kong', label: 'Hong Kong', tag: 'HK' },
  { value: 'Asia/Tokyo', label: 'Tokyo', tag: 'TYO' },
  { value: 'Australia/Sydney', label: 'Sydney', tag: 'SYD' },
];

const isKnown = (value: string) => CLOCK_TIME_ZONES.some((z) => z.value === value);

/** A saved choice the list no longer has falls back to Bahrain. */
export function normalizeClockTimeZone(value: unknown): string {
  return typeof value === 'string' && isKnown(value) ? value : DEFAULT_CLOCK_TIME_ZONE;
}

/** The IANA zone to format with, and the tag shown after the time. */
export function resolveClockTimeZone(value: string, at: Date = new Date()): { timeZone: string; tag: string } {
  const choice = CLOCK_TIME_ZONES.find((z) => z.value === normalizeClockTimeZone(value))!;
  if (choice.value !== LOCAL_TIME_ZONE) return { timeZone: choice.value, tag: choice.tag };

  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const known = CLOCK_TIME_ZONES.find((z) => z.value === timeZone);
  if (known) return { timeZone, tag: known.tag };
  const short = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })
    .formatToParts(at)
    .find((p) => p.type === 'timeZoneName')?.value;
  return { timeZone, tag: short ?? timeZone };
}
