import type { Time, TickMarkType } from 'lightweight-charts';

/**
 * The time zone a chart's time axis and crosshair label are written in.
 * Intraday bars follow the time zone chosen in Settings (the same one as the bottom bar clock).
 * Daily bars keep the instrument's own zone: each one stands for an exchange date, and writing
 * it in a zone behind New York would show the day before.
 */
export function chartAxisTimeZone(timeframe: string, instrumentTz: string, chosenTz: string): string {
  return timeframe === '1D' ? instrumentTz : chosenTz;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * One Intl formatter per zone and layout, made once. `toLocaleString(locale, options)` builds a new
 * formatter (and loads the zone's rules) on every call, and the crosshair label is formatted on
 * every mouse move. The text is the same: these are the options toLocaleString was given.
 */
function formatterFor(timeZone: string, kind: 'day' | 'dayTime' | 'monthDay' | 'hourMinute'): Intl.DateTimeFormat {
  const key = `${timeZone}|${kind}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    const options: Intl.DateTimeFormatOptions =
      kind === 'day' ? { timeZone, month: 'short', day: 'numeric', year: 'numeric' }
      : kind === 'dayTime' ? { timeZone, hour12: false, month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }
      : kind === 'monthDay' ? { timeZone, month: 'short', day: 'numeric' }
      : { timeZone, hour: '2-digit', minute: '2-digit', hour12: false };
    formatter = new Intl.DateTimeFormat('en-US', options);
    formatters.set(key, formatter);
  }
  return formatter;
}

/** Crosshair label and tick mark formatters for one chart, in one time zone. */
export function chartTimeFormatters(timeframe: string, timeZone: string) {
  const timeFormatter = (time: Time) => {
    const date = new Date((time as number) * 1000);
    return formatterFor(timeZone, timeframe === '1D' ? 'day' : 'dayTime').format(date);
  };
  const tickMarkFormatter = (time: Time, tickMarkType: TickMarkType) => {
    const date = new Date((time as number) * 1000);
    return formatterFor(timeZone, tickMarkType <= 2 ? 'monthDay' : 'hourMinute').format(date);
  };
  return { timeFormatter, tickMarkFormatter };
}
