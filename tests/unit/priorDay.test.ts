import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { computePriorDay, gapFlag, dayKey } from '../../src/lib/priorDay';
import { needsFetch } from '../../src/store/usePriorDayStore';
import { usePriorDayLines, PRIOR_DAY_TITLES } from '../../src/hooks/chart/usePriorDayLines';
import type { RawBar } from '../../src/types';

/** A 30-minute bar at a UTC time ("2026-12-22 14:30:00"). */
const bar = (time: string, open: number, high: number, low: number, close: number): RawBar =>
  ({ time, open, high, low, close, volume: 1, session: '' });

// December: New York is UTC-5, so regular hours are 14:30 to 21:00 UTC.
const bars: RawBar[] = [
  bar('2026-12-22 14:30:00', 100, 101, 99, 100.5),
  bar('2026-12-22 20:30:00', 100.5, 103, 100, 102),
  // Wednesday 23 Dec
  bar('2026-12-23 13:00:00', 104, 120, 90, 105), // pre-market: ignored for a US stock
  bar('2026-12-23 14:30:00', 105, 106, 104, 105.5),
  bar('2026-12-23 18:00:00', 105.5, 108, 103, 107),
  bar('2026-12-23 20:30:00', 107, 107.5, 106, 106.8), // last regular bar: its close is the 16:00 close
  bar('2026-12-23 21:30:00', 106.8, 130, 80, 110), // post-market: ignored
  // Thursday 24 Dec
  bar('2026-12-24 13:00:00', 109, 112, 108, 111), // pre-market
];

const thu = (hhmmUtc: string) => Date.parse(`2026-12-24T${hhmmUtc}:00Z`);

describe('computePriorDay', () => {
  it('US stock: yesterday is Wednesday, regular hours only', () => {
    const p = computePriorDay(bars, thu('13:30'), true)!;
    expect(p).toMatchObject({ date: '2026-12-23', high: 108, low: 103, close: 106.8, todayOpen: null, today: '2026-12-24' });
  });

  it("today's open is the first regular-hours bar's open", () => {
    const withOpen = [...bars, bar('2026-12-24 14:30:00', 111.2, 113, 110, 112)];
    expect(computePriorDay(withOpen, thu('15:00'), true)!.todayOpen).toBe(111.2);
  });

  it('Monday looks back to Friday', () => {
    const fri = [bar('2026-12-18 15:00:00', 50, 55, 45, 52)];
    expect(computePriorDay(fri, Date.parse('2026-12-21T15:00:00Z'), true)!.date).toBe('2026-12-18');
  });

  it('other instruments use the whole UTC day', () => {
    const p = computePriorDay(bars, thu('13:30'), false)!;
    expect(p).toMatchObject({ date: '2026-12-23', high: 130, low: 80, close: 110 });
  });

  it('no earlier day: null', () => {
    expect(computePriorDay([bar('2026-12-24 14:30:00', 1, 2, 0.5, 1)], thu('15:00'), true)).toBeNull();
  });

  it('New York date is used near midnight UTC', () => {
    // 02:00 UTC on the 24th is still the evening of the 23rd in New York.
    expect(dayKey(Date.parse('2026-12-24T02:00:00Z'), true)).toBe('2026-12-23');
    expect(dayKey(Date.parse('2026-12-24T02:00:00Z'), false)).toBe('2026-12-24');
  });
});

describe('gapFlag', () => {
  const prior = { date: '2026-12-23', high: 108, low: 103, close: 106.8, todayOpen: null, today: '2026-12-24' };
  it('before the open, the live price decides', () => {
    expect(gapFlag(prior, 109)).toBe('up');
    expect(gapFlag(prior, 102)).toBe('down');
    expect(gapFlag(prior, 105)).toBeNull();
    expect(gapFlag(prior, null)).toBeNull();
  });
  it("after the open, today's open decides, whatever the price does next", () => {
    expect(gapFlag({ ...prior, todayOpen: 105 }, 120)).toBeNull();
    expect(gapFlag({ ...prior, todayOpen: 110 }, 104)).toBe('up');
  });
  it('nothing loaded: no flag', () => {
    expect(gapFlag(null, 120)).toBeNull();
  });
});

describe('needsFetch', () => {
  const entry = (fetchedAtIso: string, forDay: string) => ({ bars, fetchedAt: Date.parse(fetchedAtIso), forDay });
  it('fetches when nothing is stored or the day has turned', () => {
    expect(needsFetch(undefined, true, thu('13:00'))).toBe(true);
    expect(needsFetch(entry('2026-12-23T20:00:00Z', '2026-12-23'), true, thu('13:00'))).toBe(true);
  });
  it('same day before the open: no new fetch', () => {
    expect(needsFetch(entry('2026-12-24T12:00:00Z', '2026-12-24'), true, thu('13:00'))).toBe(false);
  });
  it("after the open, fetches again (at most every 2 minutes) until today's open is in", () => {
    expect(needsFetch(entry('2026-12-24T14:31:00Z', '2026-12-24'), true, thu('14:32'))).toBe(false);
    expect(needsFetch(entry('2026-12-24T14:31:00Z', '2026-12-24'), true, thu('14:34'))).toBe(true);
    const withOpen = { ...entry('2026-12-24T14:31:00Z', '2026-12-24'), bars: [...bars, bar('2026-12-24 14:30:00', 111, 112, 110, 111)] };
    expect(needsFetch(withOpen, true, thu('15:00'))).toBe(false);
  });
});

describe('usePriorDayLines', () => {
  let series: any;
  beforeEach(() => {
    series = { createPriceLine: vi.fn((o) => ({ o })), removePriceLine: vi.fn() };
  });
  const prior = { date: '2026-12-23', high: 108, low: 103, close: 106.8, todayOpen: null, today: '2026-12-24' };

  it('draws three titled lines and removes them when switched off', () => {
    const ref = { current: series };
    const { rerender } = renderHook(({ p }) => usePriorDayLines(ref, p, true), { initialProps: { p: prior as any } });
    expect(series.createPriceLine.mock.calls.map((c: any[]) => [c[0].price, c[0].title])).toEqual([
      [108, PRIOR_DAY_TITLES.high], [103, PRIOR_DAY_TITLES.low], [106.8, PRIOR_DAY_TITLES.close],
    ]);
    rerender({ p: null });
    expect(series.removePriceLine).toHaveBeenCalledTimes(3);
  });

  it('draws nothing before the chart is ready', () => {
    renderHook(() => usePriorDayLines({ current: series }, prior, false));
    expect(series.createPriceLine).not.toHaveBeenCalled();
  });
});
