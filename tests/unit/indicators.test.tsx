import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMarketData = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/db', () => ({ fetchMarketData, fetchHistoricalChunk: vi.fn(async () => []) }));

import type { RawBar, Timeframe } from '../../src/types';
import { atr, vwapPoints } from '../../src/lib/indicators';
import { VwapPlugin } from '../../src/lib/VwapPlugin';
import { getUsSessionType } from '../../src/lib/timezones';
import { resolveBrackets, ticketProblem } from '../../src/lib/orderTicket';
import { resetIndicatorBars, stopAtr, useAtr, useIndicatorBarsStore } from '../../src/store/useIndicatorBarsStore';
import { DEFAULT_BRACKET_DEFAULTS, useSettingsStore } from '../../src/store/useSettingsStore';
import { useSessionStore } from '../../src/store/useSessionStore';

const bar = (iso: string, over: Partial<RawBar> = {}): RawBar => {
  const ms = Date.parse(iso);
  return {
    time: new Date(ms).toISOString().slice(0, 19).replace('T', ' '),
    open: 100, high: 101, low: 99, close: 100, volume: 10, session: getUsSessionType(ms / 1000), ...over,
  };
};
/** `count` candles of `minutes` from `iso`. */
const run = (iso: string, count: number, minutes: number, over: (i: number) => Partial<RawBar> = () => ({})) =>
  Array.from({ length: count }, (_, i) => bar(new Date(Date.parse(iso) + i * minutes * 60_000).toISOString(), over(i)));
const flat = (p: number, volume: number) => ({ open: p, high: p, low: p, close: p, volume });

describe('VWAP', () => {
  it('weighs by volume, starts at 9:30 New York time and starts over the next day', () => {
    const bars = [
      bar('2026-12-21T14:25:00Z', flat(500, 1000)), // 9:25, pre-market: not counted
      bar('2026-12-21T14:30:00Z', flat(100, 10)),
      bar('2026-12-21T14:35:00Z', flat(110, 30)),
      bar('2026-12-21T21:05:00Z', flat(900, 1000)), // after hours: not counted
      bar('2026-12-22T14:30:00Z', flat(200, 5)),
    ];
    const points = vwapPoints(bars, [], '5min', true, 'AAPL');
    expect(points.map((p) => p.value)).toEqual([100, 107.5, 200]);
    expect(points[2].day).not.toBe(points[1].day);
    expect(points[1].time).toBe(Date.parse('2026-12-21T14:35:00Z') / 1000);
  });

  it("today comes from the 1-minute candles, in the chart's own candles", () => {
    const chart = [bar('2026-12-21T14:30:00Z', flat(100, 10)), bar('2026-12-22T14:30:00Z', flat(1, 1))];
    const fine = [
      bar('2026-12-22T14:00:00Z', flat(7, 1)), // seen from before the open: the day is complete
      ...run('2026-12-22T14:30:00Z', 7, 1, (i) => flat(100 + i, 1)),
    ];
    const points = vwapPoints(chart, fine, '5min', true, 'AAPL');
    expect(points.map((p) => p.value)).toEqual([100, 102, 103]);
  });

  it('never draws a day from candles that start in its middle when the chart has the whole day', () => {
    const chart = run('2026-12-22T14:30:00Z', 4, 5, () => flat(100, 10));
    const fine = run('2026-12-22T14:40:00Z', 5, 1, () => flat(300, 10));
    expect(vwapPoints(chart, fine, '5min', true, 'AAPL').every((p) => p.value === 100)).toBe(true);
  });

  it('has no line on a daily chart or without volume', () => {
    expect(vwapPoints(run('2026-12-22T14:30:00Z', 3, 5), [], '1D', true, 'AAPL')).toEqual([]);
    expect(vwapPoints(run('2026-12-22T14:30:00Z', 3, 5, () => ({ volume: 0 })), [], '5min', true, 'AAPL')).toEqual([]);
  });

  it('draws a separate line per day, only what is on screen, with its value on the axis', () => {
    const plugin = new VwapPlugin();
    const requestUpdate = vi.fn();
    plugin.attached({
      chart: { timeScale: () => ({ getVisibleRange: () => ({ from: 2, to: 5 }), timeToCoordinate: (t: number) => t * 10 }) },
      series: { priceToCoordinate: (p: number) => p, priceFormatter: () => ({ format: (p: number) => p.toFixed(2) }) },
      requestUpdate,
    } as any);
    plugin.setPoints([1, 2, 3, 4, 5, 6, 7].map((time) => ({ time, value: time + 0.5, day: time < 4 ? 'a' : 'b' })));
    expect(requestUpdate).toHaveBeenCalledTimes(2);
    const calls: string[] = [];
    const context = {
      save() {}, restore() {}, beginPath() {}, stroke() {},
      moveTo: (x: number) => calls.push(`M${x}`), lineTo: (x: number) => calls.push(`L${x}`),
    };
    plugin._draw({ context, mediaSize: { width: 1, height: 1 } } as any);
    expect(calls).toEqual(['M10', 'L20', 'L30', 'M40', 'L50', 'L60']);
    expect(plugin.priceAxisViews()[0].text()).toBe('VWAP 7.50');
    plugin.setPoints([]);
    expect(plugin.priceAxisViews()).toEqual([]);
  });
});

describe('ATR (14)', () => {
  const now = Date.parse('2026-12-22T18:00:00Z');
  it('is the average range of closed candles and leaves the forming one out', () => {
    const bars = [...run('2026-12-22T14:30:00Z', 42, 5), bar('2026-12-22T18:00:00Z', { high: 200, low: 1 })];
    expect(atr(bars, '5min', true, now)).toBeCloseTo(2, 10);
  });

  it("uses Wilder's smoothing", () => {
    const bars = run('2026-12-22T14:30:00Z', 16, 5, (i) => (i === 15 ? { high: 108, low: 92 } : {}));
    expect(atr(bars, '5min', true, now)).toBeCloseTo((2 * 13 + 16) / 14, 10);
  });

  it('an opening gap does not swell an intraday ATR, but counts on a daily one', () => {
    const friday = run('2026-12-21T19:00:00Z', 24, 5);
    const gapUp = run('2026-12-22T14:30:00Z', 3, 5, () => ({ open: 150, high: 151, low: 149, close: 150 }));
    expect(atr([...friday, ...gapUp], '5min', true, now)).toBeCloseTo(2, 10);
    const daily = run('2026-12-01T00:00:00Z', 16, 1440, (i) => (i === 15 ? { open: 150, high: 151, low: 149, close: 150 } : {}));
    expect(atr(daily, '1D', true, now)!).toBeGreaterThan(5);
  });

  it('is unknown with too few candles', () => {
    expect(atr(run('2026-12-22T14:30:00Z', 14, 5), '5min', true, now)).toBeNull();
    expect(atr([], '5min', true, now)).toBeNull();
  });
});

describe('automatic stop from the ATR', () => {
  const byAtr = { ...DEFAULT_BRACKET_DEFAULTS, stopBy: 'atr' as const, atrMultiple: 1.5 };
  it('is the multiple of the ATR plus the spread, with the target following', () => {
    expect(resolveBrackets(undefined, byAtr, 300, 2, 0.1, 1.234)).toMatchObject({ stopDistance: 1.95, takeProfitDistance: 3.9, stopAuto: true, spreadAllowance: 0.1 });
  });
  it('typed points still win, and percent is unchanged', () => {
    expect(resolveBrackets({ stopDistance: 4 }, byAtr, 300, 2, 0.1, 1)).toMatchObject({ stopDistance: 4, stopAuto: false });
    expect(resolveBrackets(undefined, DEFAULT_BRACKET_DEFAULTS, 300, 2, 0, 9)).toMatchObject({ stopDistance: 1.5 });
  });
  it('refuses the order while the ATR is not known, never sends it without a stop', () => {
    const brackets = resolveBrackets(undefined, byAtr, 300, 2, 0.1, undefined);
    expect(brackets).toMatchObject({ stopOn: true, stopDistance: 0 });
    const ticket = { epic: 'AAPL', direction: 'BUY' as const, type: 'MARKET' as const, size: 1, bid: 299.9, ask: 300, stopByAtr: true, ...brackets };
    expect(ticketProblem(ticket)).toBe('Waiting for the ATR to size the stop loss. No order was sent.');
  });
});

describe('fetching candles for the indicators', () => {
  const bars = (tf: Timeframe) => run('2026-12-22T14:30:00Z', 30, tf === '5min' ? 5 : 1);
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T17:31:00Z') });
    resetIndicatorBars();
    fetchMarketData.mockReset().mockImplementation(async (_t: string, _d: string, _n: number, tf: Timeframe) => bars(tf));
    useSessionStore.setState({ isAuthenticated: true });
  });
  afterEach(() => vi.useRealTimers());

  it('reads once per candle, not at every check, and the hotkey sees the same ATR', async () => {
    useSettingsStore.setState({ bracketDefaults: { ...DEFAULT_BRACKET_DEFAULTS, stopBy: 'atr', atrTimeframe: '5min' } });
    const { result, unmount } = renderHook(() => useAtr('BTCUSD', '5min', true));
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000); });
    expect(fetchMarketData).toHaveBeenCalledTimes(1);
    expect(result.current).toBeCloseTo(2, 10);
    expect(stopAtr('BTCUSD', false)).toBeCloseTo(2, 10);
    await act(async () => { await vi.advanceTimersByTimeAsync(2 * 60_000); }); // past 17:35:03
    expect(fetchMarketData).toHaveBeenCalledTimes(2);
    unmount();
    useSettingsStore.setState({ bracketDefaults: DEFAULT_BRACKET_DEFAULTS });
    expect(stopAtr('BTCUSD', false)).toBeUndefined();
  });

  it('a failed read keeps the last candles and is retried after 30 s', async () => {
    const store = useIndicatorBarsStore.getState();
    fetchMarketData.mockResolvedValueOnce([]);
    store.ensure('X', '5min');
    await vi.advanceTimersByTimeAsync(1_000);
    store.ensure('X', '5min');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMarketData).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    store.ensure('X', '5min');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(useIndicatorBarsStore.getState().entries['X|5min'].bars).toHaveLength(30);
  });

  it('asks for nothing while both are off', async () => {
    renderHook(() => useAtr('X', '5min', false));
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchMarketData).not.toHaveBeenCalled();
  });
});
