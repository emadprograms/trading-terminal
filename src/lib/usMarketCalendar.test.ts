import { describe, expect, it } from 'vitest';
import { marketDay } from './usMarketCalendar';
import { getUsSessionType } from './timezones';
import { computePriorDay } from './priorDay';

/** Every special day of a year as "MM-DD", straight from the rules. */
const year = (y: number, kind: 'holiday' | 'early') => {
  const out: string[] = [];
  for (let n = Date.UTC(y, 0, 1) / 86_400_000; n < Date.UTC(y + 1, 0, 1) / 86_400_000; n++) {
    if (marketDay(n)?.kind === kind) out.push(new Date(n * 86_400_000).toISOString().slice(5, 10));
  }
  return out;
};

describe('US market calendar', () => {
  // NYSE Group's published calendar for 2026, 2027 and 2028.
  it('matches the published holidays', () => {
    expect(year(2026, 'holiday')).toEqual(['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25']);
    expect(year(2027, 'holiday')).toEqual(['01-01', '01-18', '02-15', '03-26', '05-31', '06-18', '07-05', '09-06', '11-25', '12-24']);
    expect(year(2028, 'holiday')).toEqual(['01-17', '02-21', '04-14', '05-29', '06-19', '07-04', '09-04', '11-23', '12-25']);
  });
  it('matches the published early closes', () => {
    expect(year(2026, 'early')).toEqual(['11-27', '12-24']);
    expect(year(2027, 'early')).toEqual(['11-26']);
    expect(year(2028, 'early')).toEqual(['07-03', '11-24']);
  });
});

describe('candles and shading on special days', () => {
  const at = (iso: string) => getUsSessionType(Date.parse(iso) / 1000);
  it('ends regular hours at 13:00 and post-market at 17:00 on Christmas Eve 2026', () => {
    expect(at('2026-12-24T14:30:00Z')).toBe('RTH'); // 9:30
    expect(at('2026-12-24T17:59:00Z')).toBe('RTH'); // 12:59
    expect(at('2026-12-24T18:00:00Z')).toBe('POST'); // 13:00
    expect(at('2026-12-24T21:59:00Z')).toBe('POST'); // 16:59
    expect(at('2026-12-24T22:00:00Z')).toBe('OTHER'); // 17:00
    expect(at('2026-12-23T20:59:00Z')).toBe('RTH'); // the day before is normal
  });
  it('has no sessions on Christmas Day', () => {
    for (const h of ['10', '15', '18', '22']) expect(at(`2026-12-25T${h}:00:00Z`)).toBe('OTHER');
  });
  it("yesterday's close after an early close is the 13:00 close, and a holiday is never yesterday", () => {
    const bar = (time: string, close: number) => ({ time, open: close, high: close, low: close, close, volume: 1, session: 'RTH' as const });
    const bars = [
      bar('2026-12-24 17:30:00', 100), // 12:30, last regular bar
      bar('2026-12-24 18:30:00', 105), // after the early close
      bar('2026-12-25 15:00:00', 110), // holiday quote
    ];
    expect(computePriorDay(bars as any, Date.parse('2026-12-28T15:00:00Z'), true)).toMatchObject({ date: '2026-12-24', high: 100, close: 100 });
  });
});
