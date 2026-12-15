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

/** Crosshair label and tick mark formatters for one chart, in one time zone. */
export function chartTimeFormatters(timeframe: string, timeZone: string) {
  const timeFormatter = (time: Time) => {
    const date = new Date((time as number) * 1000);
    if (timeframe === '1D') {
      return date.toLocaleString('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric' });
    }
    return date.toLocaleString('en-US', { timeZone, hour12: false, month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const tickMarkFormatter = (time: Time, tickMarkType: TickMarkType) => {
    const date = new Date((time as number) * 1000);
    if (tickMarkType <= 2) return date.toLocaleString('en-US', { timeZone, month: 'short', day: 'numeric' });
    return date.toLocaleString('en-US', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
  };
  return { timeFormatter, tickMarkFormatter };
}
