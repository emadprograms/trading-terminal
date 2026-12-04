import { describe, it, expect } from 'vitest';
import { getSessionType, getTzForTicker } from '../../src/lib/timezones';
import { seedUsShares } from '../helpers/instruments';

// What makes these US stocks is their market details, not their spelling.
seedUsShares('AAPL', 'TSLA', 'MSFT');

describe('getTzForTicker', () => {
  it('should return UTC for crypto tickers', () => {
    expect(getTzForTicker('BTC')).toBe('UTC');
    expect(getTzForTicker('ETH')).toBe('UTC');
    expect(getTzForTicker('SOL')).toBe('UTC');
  });

  it('should return UTC for pair tickers (containing /)', () => {
    expect(getTzForTicker('EUR/USD')).toBe('UTC');
    expect(getTzForTicker('BTC/USDT')).toBe('UTC');
  });

  it('should return UTC for index tickers (starting with ^)', () => {
    expect(getTzForTicker('^GSPC')).toBe('UTC');
  });

  it('should return America/New_York for standard US stocks', () => {
    expect(getTzForTicker('AAPL')).toBe('America/New_York');
    expect(getTzForTicker('TSLA')).toBe('America/New_York');
    expect(getTzForTicker('MSFT')).toBe('America/New_York');
  });

  it('should return UTC for a ticker with no market details, however it is spelled', () => {
    expect(getTzForTicker('AMZN')).toBe('UTC');
    expect(getTzForTicker('GOLD')).toBe('UTC');
  });

  it('should return UTC for empty ticker', () => {
    expect(getTzForTicker('')).toBe('UTC');
  });
});

describe('getSessionType on DST change days', () => {
  const at = (iso: string) => getSessionType(Date.parse(iso) / 1000, 'AAPL');

  // US clocks spring forward 2026-03-08 07:00Z (UTC-5 -> UTC-4).
  it('uses the new offset after the spring change, even if an earlier time was classified first', () => {
    expect(at('2026-03-08T00:30:00Z')).toBe('POST'); // Mar 7, 19:30 EST
    expect(at('2026-03-08T08:00:00Z')).toBe('PRE'); // 04:00 EDT
    expect(at('2026-03-08T13:45:00Z')).toBe('RTH'); // 09:45 EDT
    expect(at('2026-03-08T20:15:00Z')).toBe('POST'); // 16:15 EDT
  });

  // US clocks fall back 2026-11-01 06:00Z (UTC-4 -> UTC-5).
  it('uses the new offset after the autumn change, even if an earlier time was classified first', () => {
    expect(at('2026-11-01T00:30:00Z')).toBe('OTHER'); // Oct 31, 20:30 EDT
    expect(at('2026-11-01T08:30:00Z')).toBe('OTHER'); // 03:30 EST
    expect(at('2026-11-01T13:45:00Z')).toBe('PRE'); // 08:45 EST
    expect(at('2026-11-01T14:30:00Z')).toBe('RTH'); // 09:30 EST
  });

  it('does not apply the new offset to times before the change', () => {
    expect(at('2025-11-02T15:00:00Z')).toBe('RTH'); // 10:00 EST
    expect(at('2025-11-02T00:30:00Z')).toBe('OTHER'); // Nov 1, 20:30 EDT
  });

  it('agrees with the New York wall clock around both changes, in any query order', () => {
    const newYork = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const expected = (seconds: number) => {
      const [h, m] = newYork.format(new Date(seconds * 1000)).split(':').map(Number);
      const minutes = h * 60 + m;
      if (minutes >= 240 && minutes < 570) return 'PRE';
      if (minutes >= 570 && minutes < 960) return 'RTH';
      if (minutes >= 960 && minutes < 1200) return 'POST';
      return 'OTHER';
    };
    const times: number[] = [];
    for (const start of ['2027-03-13T00:00:00Z', '2027-11-06T00:00:00Z']) {
      for (let i = 0; i < 3 * 96; i++) times.push(Date.parse(start) / 1000 + i * 900);
    }

    for (const order of [times, [...times].reverse()]) {
      const wrong = order.filter(t => getSessionType(t, 'AAPL') !== expected(t));
      expect(wrong.map(t => new Date(t * 1000).toISOString())).toEqual([]);
    }
  });
});
