import { describe, it, expect } from 'vitest';
import {
  getExecutionBucketTime,
  isExecutionInDisplayedSession,
  buildExecutionMarkers,
  indexSeriesBars,
} from '../../src/lib/executionMarkers';
import type { Execution } from '../../src/types/trade';
import { seedUsShares } from '../helpers/instruments';

const sec = (iso: string) => Date.parse(iso) / 1000;
const ms = (iso: string) => Date.parse(iso);

// AAPL has US sessions because the broker's market details identify it as a US share.
seedUsShares('AAPL');

describe('getExecutionBucketTime', () => {
  it('floors intraday fills to the timeframe bucket (same as live candles)', () => {
    expect(getExecutionBucketTime(ms('2026-12-03T15:32:15Z'), '5min', 'AAPL')).toBe(sec('2026-12-03T15:30:00Z'));
    expect(getExecutionBucketTime(ms('2026-12-03T15:32:15Z'), '1min', 'AAPL')).toBe(sec('2026-12-03T15:32:00Z'));
    expect(getExecutionBucketTime(ms('2026-12-03T15:32:15Z'), '1H', 'AAPL')).toBe(sec('2026-12-03T15:00:00Z'));
  });

  it('handles bucket boundaries exactly (N-1ms / N / N+1ms)', () => {
    expect(getExecutionBucketTime(ms('2026-12-03T15:05:00Z') - 1, '5min', 'AAPL')).toBe(sec('2026-12-03T15:00:00Z'));
    expect(getExecutionBucketTime(ms('2026-12-03T15:05:00Z'), '5min', 'AAPL')).toBe(sec('2026-12-03T15:05:00Z'));
    expect(getExecutionBucketTime(ms('2026-12-03T15:05:00Z') + 1, '5min', 'AAPL')).toBe(sec('2026-12-03T15:05:00Z'));
    // New York midnight (EST, UTC-5) is the 1D boundary for ET tickers
    expect(getExecutionBucketTime(ms('2026-12-04T05:00:00Z') - 1, '1D', 'AAPL')).toBe(sec('2026-12-03T00:00:00Z'));
    expect(getExecutionBucketTime(ms('2026-12-04T05:00:00Z'), '1D', 'AAPL')).toBe(sec('2026-12-04T00:00:00Z'));
  });

  it('always returns an integer number of seconds', () => {
    const t = getExecutionBucketTime(1764775935123, '1min', 'BTCUSD');
    expect(Number.isInteger(t)).toBe(true);
  });

  it('buckets 1D fills of ET tickers by the New York trading date, not the UTC date', () => {
    // 2026-12-04T00:30Z is 2026-12-03 19:30 ET
    expect(getExecutionBucketTime(ms('2026-12-04T00:30:00Z'), '1D', 'AAPL')).toBe(sec('2026-12-03T00:00:00Z'));
    // Summer (EDT): 2026-07-02T03:59Z is 2026-07-01 23:59 ET
    expect(getExecutionBucketTime(ms('2026-07-02T03:59:00Z'), '1D', 'AAPL')).toBe(sec('2026-07-01T00:00:00Z'));
    // A normal RTH fill stays on its own date
    expect(getExecutionBucketTime(ms('2026-12-03T15:00:00Z'), '1D', 'AAPL')).toBe(sec('2026-12-03T00:00:00Z'));
  });

  it('buckets 1D fills of UTC tickers by the UTC date', () => {
    expect(getExecutionBucketTime(ms('2026-12-04T00:30:00Z'), '1D', 'BTCUSD')).toBe(sec('2026-12-04T00:00:00Z'));
  });
});

describe('isExecutionInDisplayedSession', () => {
  it('hides pre/post-market fills on RTH-only intraday charts of ET tickers', () => {
    // 13:00Z = 08:00 ET (PRE), 22:00Z = 17:00 ET (POST)
    expect(isExecutionInDisplayedSession(ms('2026-12-03T13:00:00Z'), 'AAPL', '5min', false)).toBe(false);
    expect(isExecutionInDisplayedSession(ms('2026-12-03T22:00:00Z'), 'AAPL', '5min', false)).toBe(false);
    expect(isExecutionInDisplayedSession(ms('2026-12-03T15:00:00Z'), 'AAPL', '5min', false)).toBe(true);
  });

  it('uses the RTH session edges (09:30 inclusive, 16:00 exclusive ET)', () => {
    expect(isExecutionInDisplayedSession(ms('2026-12-03T14:30:00Z') - 1000, 'AAPL', '1min', false)).toBe(false);
    expect(isExecutionInDisplayedSession(ms('2026-12-03T14:30:00Z'), 'AAPL', '1min', false)).toBe(true);
    expect(isExecutionInDisplayedSession(ms('2026-12-03T21:00:00Z') - 1000, 'AAPL', '1min', false)).toBe(true);
    expect(isExecutionInDisplayedSession(ms('2026-12-03T21:00:00Z'), 'AAPL', '1min', false)).toBe(false);
  });

  it('shows extended-hours fills when ETH is displayed', () => {
    expect(isExecutionInDisplayedSession(ms('2026-12-03T13:00:00Z'), 'AAPL', '5min', true)).toBe(true);
  });

  it('keeps every fill on 1D charts (the daily bar represents the trading date)', () => {
    expect(isExecutionInDisplayedSession(ms('2026-12-03T22:00:00Z'), 'AAPL', '1D', false)).toBe(true);
  });

  it('never hides fills of UTC (24h) tickers', () => {
    expect(isExecutionInDisplayedSession(ms('2026-12-03T03:00:00Z'), 'BTCUSD', '5min', false)).toBe(true);
  });
});

describe('buildExecutionMarkers', () => {
  const fill = (id: string, iso: string, direction: 'BUY' | 'SELL' = 'BUY'): Execution => ({
    id, dealId: id, epic: 'AAPL', size: 1, price: 100, direction, timestamp: ms(iso), action: 'ENTRY',
  });

  const seriesBars = [
    { time: sec('2026-12-03T15:00:00Z'), open: 100, high: 101, low: 99, close: 100 },
    { time: sec('2026-12-03T15:05:00Z'), open: 100, high: 104, low: 97, close: 103 },
  ];

  it('places the marker on the bucket bar and takes low/high from that series bar', () => {
    const markers = buildExecutionMarkers([fill('a', '2026-12-03T15:07:30Z')], {
      ticker: 'AAPL', timeframe: '5min', showEth: false, bars: indexSeriesBars(seriesBars),
    });
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      id: 'a', type: 'EXECUTION', time: sec('2026-12-03T15:05:00Z'), candleLow: 97, candleHigh: 104,
    });
  });

  it('drops fills whose bucket has no bar instead of snapping to a neighbour', () => {
    const markers = buildExecutionMarkers(
      [fill('older', '2026-12-02T15:00:00Z'), fill('gap', '2026-12-03T15:12:00Z')],
      { ticker: 'AAPL', timeframe: '5min', showEth: false, bars: indexSeriesBars(seriesBars) },
    );
    expect(markers).toEqual([]);
  });

  it('drops out-of-session fills on RTH-only charts even if a bar exists at that bucket', () => {
    const bars = indexSeriesBars([{ time: sec('2026-12-03T13:00:00Z'), open: 1, high: 2, low: 0.5, close: 1 }]);
    const markers = buildExecutionMarkers([fill('pre', '2026-12-03T13:01:00Z')], {
      ticker: 'AAPL', timeframe: '1min', showEth: false, bars,
    });
    expect(markers).toEqual([]);
  });
});
