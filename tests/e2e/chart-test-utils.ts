/**
 * Helpers for the chart marker specs.
 *
 * `window.__TEST_MARKERS__`, `__TEST_CHART_API__` and `__TEST_PRICE_SERIES__` are written by every
 * chart, so with the default two-chart layout they describe whichever rendered last, and
 * `document.querySelector('canvas')` may belong to the other one. Show a single chart before
 * asserting on markers, and take coordinates from that chart's own element.
 */
import { expect, type Page } from '@playwright/test';

export type ChartTimeframe = '5m' | '1H' | '1D';

export async function showSingleChart(page: Page, timeframe: ChartTimeframe = '5m'): Promise<void> {
  await page.getByRole('button', { name: 'Chart layout' }).click();
  await page.locator('.layout-selector [title="Layout 1"]').click();
  await expect(page.locator('.chart-card')).toHaveCount(1);
  if (timeframe === '5m') return;
  const selector = page.locator('.chart-header .custom-select').filter({ has: page.locator('.lucide-clock') });
  await selector.click();
  await page.locator('.chart-header .dropdown-item').getByText(timeframe, { exact: true }).click();
  await expect(selector).toContainText(timeframe);
}

/** Turns on extended hours (a single chart starts with regular trading hours only). */
export async function showExtendedHours(page: Page): Promise<void> {
  await page.locator('.chart-header [title="Settings & Tools"]').click();
  await page.locator('.chart-header .dropdown-item', { hasText: 'Extended Hours (ETH)' }).click();
}

export interface ExecutionMarker {
  id: string;
  type: string;
  time: number;
  price: number;
  direction: 'BUY' | 'SELL';
}

/** The execution markers handed to the chart plugin. */
export const executionMarkers = (page: Page): Promise<ExecutionMarker[]> =>
  page.evaluate(() => ((window as any).__TEST_MARKERS__ ?? []).filter((m: any) => m.type === 'EXECUTION'));

/** Bar times (UTC seconds) in the chart's price series. */
export const seriesBarTimes = (page: Page): Promise<number[]> =>
  page.evaluate(() => ((window as any).__TEST_PRICE_SERIES__?.data() ?? []).map((bar: any) => bar.time));

/** Viewport coordinates of (bar time, price) on the chart's price pane. */
export const chartPoint = (page: Page, time: number, price: number): Promise<{ x: number; y: number }> =>
  page.evaluate(
    ([t, p]) => {
      const chart = (window as any).__TEST_CHART_API__;
      const series = (window as any).__TEST_PRICE_SERIES__;
      const x = chart.timeScale().timeToCoordinate(t);
      const y = series.priceToCoordinate(p);
      if (x === null || y === null) throw new Error(`Not on the chart: time ${t}, price ${p}`);
      const pane = chart.chartElement().querySelector('canvas').getBoundingClientRect();
      return { x: pane.left + x, y: pane.top + y };
    },
    [time, price] as const,
  );

/** Distance from the candle's low (BUY) or high (SELL) to the centre of an unscaled, unstacked arrow. */
export const ARROW_CENTRE_OFFSET = 10;

export const hoveredExecutions = (page: Page): Promise<{ price: number; direction: string }[]> =>
  page.evaluate(() => (window as any).__TEST_HOVERED_EXECUTIONS__ ?? []);
