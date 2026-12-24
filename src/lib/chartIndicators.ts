/**
 * The indicators a chart can show, each chart with its own choice, and their maths.
 *
 * All of them are worked out from the closing prices of the candles on the chart (bid prices, and
 * extended hours only when the chart shows them). Values are null until enough candles exist.
 */

export type IndicatorKey = 'emaFast' | 'emaSlow' | 'smaMid' | 'smaLong' | 'bollinger' | 'vwap' | 'rsi' | 'macd' | 'atr';

interface IndicatorDef {
  key: IndicatorKey;
  name: string;
  hint: string;
  /** Default number of candles, when it can be changed. */
  length?: number;
  /** Drawn in its own strip under the candles. */
  panel?: boolean;
  /** Line colour on a dark and on the light background. */
  color?: [dark: string, light: string];
}

export const INDICATORS: readonly IndicatorDef[] = [
  { key: 'emaFast', name: 'EMA', length: 9, hint: 'Exponential moving average: follows recent candles most', color: ['#ffd54f', '#8a6100'] },
  { key: 'emaSlow', name: 'EMA', length: 21, hint: 'A second, slower exponential moving average', color: ['#4fc3f7', '#01579b'] },
  { key: 'smaMid', name: 'SMA', length: 50, hint: 'Simple moving average', color: ['#ff9800', '#b34700'] },
  { key: 'smaLong', name: 'SMA', length: 200, hint: 'A second, longer simple moving average', color: ['#f06292', '#ad1457'] },
  { key: 'bollinger', name: 'Bollinger Bands', length: 20, hint: 'Simple moving average with a band 2 standard deviations above and below', color: ['#90a4ae', '#37474f'] },
  { key: 'vwap', name: 'VWAP', hint: 'Volume-weighted average price on an intraday chart, from 9:30 New York time for US stocks' },
  { key: 'rsi', name: 'RSI', length: 14, panel: true, hint: 'Relative strength index, 0 to 100, in its own strip with lines at 30 and 70', color: ['#b39ddb', '#4527a0'] },
  { key: 'macd', name: 'MACD (12, 26, 9)', panel: true, hint: 'EMA 12 minus EMA 26, its 9-candle signal line, and the gap between them as bars', color: ['#4fc3f7', '#01579b'] },
  { key: 'atr', name: 'ATR (14)', hint: 'Average true range of the last 14 closed candles, in the corner of the chart' },
];
export const MACD_SIGNAL_COLOR: [string, string] = ['#ff9800', '#b34700'];

export const MIN_LENGTH = 2;
export const MAX_LENGTH = 500;

export interface IndicatorChoice { on?: boolean; length?: number }
/** One chart's choices. Whatever is missing has its default. */
export type ChartIndicators = Partial<Record<IndicatorKey, IndicatorChoice>>;

export interface ActiveIndicator { on: boolean; length: number }

export const clampLength = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(MAX_LENGTH, Math.max(MIN_LENGTH, Math.round(value))) : fallback;

/** Every indicator with what this chart chose. Safe on a damaged save. */
export function resolveIndicators(saved: ChartIndicators | undefined, defaultOn: Partial<Record<IndicatorKey, boolean>> = {}): Record<IndicatorKey, ActiveIndicator> {
  return Object.fromEntries(INDICATORS.map(({ key, length = 0 }) => {
    const choice = saved?.[key];
    return [key, {
      on: typeof choice?.on === 'boolean' ? choice.on : defaultOn[key] === true,
      length: length ? clampLength(choice?.length, length) : 0,
    }];
  })) as Record<IndicatorKey, ActiveIndicator>;
}

/** Part of the chart's height each strip gets, for `count` strips. */
export const panelShare = (count: number): number => (count > 1 ? 0.17 : 0.2);

export type Values = (number | null)[];

export function sma(values: readonly number[], length: number): Values {
  let sum = 0;
  return values.map((v, i) => {
    sum += v;
    if (i >= length) sum -= values[i - length];
    return i >= length - 1 ? sum / length : null;
  });
}

/** Starts from the simple average of the first `length` values. */
export function ema(values: readonly number[], length: number): Values {
  const k = 2 / (length + 1);
  let sum = 0;
  let last = 0;
  return values.map((v, i) => {
    if (i < length) {
      sum += v;
      last = sum / length;
      return i === length - 1 ? last : null;
    }
    last += (v - last) * k;
    return last;
  });
}

export interface Bands { middle: Values; upper: Values; lower: Values }

export function bollinger(values: readonly number[], length: number, width = 2): Bands {
  const middle = sma(values, length);
  const spread = middle.map((mean, i) => {
    if (mean === null) return null;
    let squares = 0;
    for (let j = i - length + 1; j <= i; j++) squares += (values[j] - mean) ** 2;
    return width * Math.sqrt(squares / length);
  });
  return {
    middle,
    upper: middle.map((m, i) => (m === null ? null : m + spread[i]!)),
    lower: middle.map((m, i) => (m === null ? null : m - spread[i]!)),
  };
}

/** Wilder's RSI. 50 while the price has not moved at all. */
export function rsi(values: readonly number[], length: number): Values {
  let gain = 0;
  let loss = 0;
  return values.map((v, i) => {
    if (i === 0) return null;
    const change = v - values[i - 1];
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= length) {
      gain += up / length;
      loss += down / length;
      if (i < length) return null;
    } else {
      gain = (gain * (length - 1) + up) / length;
      loss = (loss * (length - 1) + down) / length;
    }
    return gain + loss === 0 ? 50 : (100 * gain) / (gain + loss);
  });
}

export interface Macd { line: Values; signal: Values; histogram: Values }

export function macd(values: readonly number[], fast = 12, slow = 26, smooth = 9): Macd {
  const slowLine = ema(values, slow);
  const line = ema(values, fast).map((f, i) => (f === null || slowLine[i] === null ? null : f - slowLine[i]!));
  const start = slow - 1;
  const signal: Values = [...line.slice(0, start).map(() => null), ...ema(line.slice(start) as number[], smooth)];
  return { line, signal, histogram: line.map((v, i) => (v === null || signal[i] === null ? null : v - signal[i]!)) };
}
