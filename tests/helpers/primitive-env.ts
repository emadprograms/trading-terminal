import { vi } from 'vitest';
import type { VPDataBar } from '../../src/lib/VolumeProfilePlugin';

/**
 * Shared fixtures for unit tests of the custom series primitives in src/lib.
 * Not a test file itself (no `.test.` in the name).
 */

export const T0 = 1714570200; // 2024-05-01 13:30:00 UTC (09:30 ET)
export const BAR = 900; // 15-minute bars

export interface MockBar extends VPDataBar {
  time: any;
}

export function makeBars(count: number, step = BAR, start = T0): MockBar[] {
  return Array.from({ length: count }, (_, i) => ({
    time: start + i * step,
    open: 150 + (i % 7),
    high: 152 + (i % 7),
    low: 149 + (i % 7),
    close: 151 + (i % 7),
    volume: 1000 + (i % 5) * 100,
  }));
}

/** x pixel of the bar at logical index i in the mock time scale. */
export const xOfBar = (i: number) => i * 10 + 5;

/**
 * Minimal stand-in for IChartApi + ISeriesApi. Price -> pixel mapping is linear
 * and mutable (`env.priceScale`) so tests can simulate an auto-scale or a user
 * dragging the price axis without the visible bar range changing.
 */
export function makeEnv(bars: MockBar[], range = { from: 0, to: bars.length - 1 }, width = 800) {
  const env = {
    bars,
    range,
    width,
    priceScale: { top: 200, bottom: 100, height: 400 },
  };
  const timeScale = {
    getVisibleLogicalRange: () => env.range,
    width: () => env.width,
    options: () => ({ barSpacing: 10 }),
    timeToCoordinate: (t: number) => {
      const idx = env.bars.findIndex((b) => b.time === t);
      return idx === -1 ? null : xOfBar(idx);
    },
  };
  const chart = { timeScale: () => timeScale, applyOptions: vi.fn() } as any;
  const series = {
    data: () => env.bars,
    priceToCoordinate: (p: number) => {
      const { top, bottom, height } = env.priceScale;
      return ((top - p) / (top - bottom)) * height;
    },
  } as any;
  return { env, chart, series };
}
