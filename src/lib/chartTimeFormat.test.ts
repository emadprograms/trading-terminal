import { describe, it, expect } from 'vitest';
import type { Time, TickMarkType } from 'lightweight-charts';
import { chartAxisTimeZone, chartTimeFormatters } from './chartTimeFormat';

// 2026-12-15 14:30 UTC = 9:30 New York = 17:30 Bahrain.
const OPEN = (Date.UTC(2026, 11, 15, 14, 30) / 1000) as Time;
const TIME = 3 as TickMarkType; // a time-of-day tick
const DAY = 2 as TickMarkType; // a day tick

describe('chart time axis time zone', () => {
  it('intraday charts use the chosen zone; daily charts keep the instrument zone', () => {
    expect(chartAxisTimeZone('5m', 'America/New_York', 'Asia/Bahrain')).toBe('Asia/Bahrain');
    expect(chartAxisTimeZone('1D', 'America/New_York', 'Asia/Bahrain')).toBe('America/New_York');
  });

  it('writes tick marks and the crosshair label in that zone', () => {
    const bh = chartTimeFormatters('5m', 'Asia/Bahrain');
    expect(bh.tickMarkFormatter(OPEN, TIME)).toBe('17:30');
    expect(bh.timeFormatter(OPEN)).toBe('Dec 15, 2026, 17:30');
    const ny = chartTimeFormatters('5m', 'America/New_York');
    expect(ny.tickMarkFormatter(OPEN, TIME)).toBe('09:30');
    expect(ny.tickMarkFormatter(OPEN, DAY)).toBe('Dec 15');
  });

  it('daily bars show only the date', () => {
    const daily = chartTimeFormatters('1D', 'America/New_York');
    expect(daily.timeFormatter(OPEN)).toBe('Dec 15, 2026');
  });
});
