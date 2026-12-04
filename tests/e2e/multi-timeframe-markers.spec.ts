import { test, expect } from './mocked-test';
import type { Page } from '@playwright/test';
import { executionMarkers, seriesBarTimes, showExtendedHours, showSingleChart } from './chart-test-utils';

const FILL_MS = Date.parse('2026-08-06T12:00:00Z');

/** 48 five-minute candles starting at `start`. */
const mockPrices = (page: Page, start: string) =>
  page.route('**/api/market/v1/prices/*', route => route.fulfill({
    status: 200,
    json: {
      prices: Array.from({ length: 48 }).map((_, i) => {
        const time = new Date(Date.parse(start) + i * 5 * 60 * 1000);
        return {
          snapshotTime: time.toISOString(),
          snapshotTimeUTC: time.toISOString(),
          openPrice: { bid: 195, ask: 195 },
          closePrice: { bid: 205, ask: 205 },
          highPrice: { bid: 215, ask: 215 },
          lowPrice: { bid: 190, ask: 190 }
        };
      })
    }
  }));

/** Canvas style changes made with the execution arrow colours (TradePlugin). */
const arrowDraws = (page: Page) =>
  page.evaluate(() => ((window as any).__MOCK_DRAW_CALLS || []).filter((c: string) => c === '#007aff' || c === '#ff3b30').length);

/** One 5-minute chart; the fill is at 08:00 New York time, so extended hours must be shown. */
async function openChart(page: Page) {
  await page.goto('/');
  await showSingleChart(page);
  await showExtendedHours(page);
  await expect.poll(async () => (await seriesBarTimes(page)).length).toBeGreaterThan(0);
  await expect
    .poll(() => page.evaluate(() => (window as any).useTradeStore.getState().executions.map((e: any) => e.dealId)))
    .toEqual(['exec-aug-6']);
}

test.describe('Multi-Timeframe Marker Visibility', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/session', async route => {
      await route.fulfill({
        status: 200,
        headers: { 'cst': 'mock-cst-token', 'x-security-token': 'mock-security-token' },
        json: { accountType: 'CFD', clientId: 'mock' }
      });
    });
    await page.route('**/api/ping*', route => route.fulfill({ status: 200, json: { status: 'OK' } }));
    await page.route('**/api/session/accounts', route => route.fulfill({ status: 200, json: { accounts: [{ accountId: 'mock', accountName: 'Mock', accountType: 'CFD', preferred: true }] } }));
    await page.route('**/api/accounts/v1/accounts*', route => route.fulfill({ status: 200, json: { accounts: [{ accountId: 'mock', status: 'ENABLED', balance: { balance: 10000 }, currency: 'USD' }] } }));
    await page.route('**/api/order/v1/workingorders**', route => route.fulfill({ status: 200, json: { workingOrders: [] } }));
    await page.route('**/api/order/v1/positions**', route => route.fulfill({ status: 200, json: { positions: [] } }));
    await page.route('**/api/market/v1/markets*', route => route.fulfill({ status: 200, json: { markets: [{ epic: 'SPY', instrumentName: 'SPY', expiry: '-', lotSize: 1, currencies: [{ symbol: '$' }] }] } }));
    await page.route('**/api/watchlist*', route => route.fulfill({ status: 200, json: { id: '1', name: 'My Watchlist', markets: [{ epic: 'SPY', instrumentName: 'SPY', updateTime: '', updateTimeUTC: '' }] } }));

    // Mock an execution from August 6th 2026
    await page.route('**/api/order/v1/history/activity*', route => {
      const activities = [
        {
          dealId: 'exec-aug-6',
          epic: 'SPY',
          type: 'POSITION',
          status: 'EXECUTED',
          dateUTC: '2026-08-06T12:00:00Z',
          details: { direction: 'BUY', size: 10, level: 200 }
        }
      ];

      return route.fulfill({
        status: 200,
        json: { activities }
      });
    });

    await page.addInitScript(() => {
      window.localStorage.setItem('auth-storage', JSON.stringify({
        state: {
          isAuthenticated: true,
          selectedAccountId: 'test-account', cst: 'mock-cst', securityToken: 'mock-xst', environment: 'DEMO'
        },
        version: 0
      }));
      window.__MOCK_DRAW_CALLS = [];
      const spyFn = function(value: any) {
        if (typeof value === 'string' && (
            value.includes('007aff') || 
            value.includes('ff3b30') || 
            value.includes('2962ff') || 
            value.includes('f23645') ||
            value.includes('rgb(0, 122, 255)') ||
            value.includes('rgb(255, 59, 48)')
        )) {
          window.__MOCK_DRAW_CALLS.push(value);
        }
      };

      const originalFillStyle = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'fillStyle');
      if (originalFillStyle) {
        Object.defineProperty(CanvasRenderingContext2D.prototype, 'fillStyle', {
          set(value) {
            spyFn(value);
            originalFillStyle.set.call(this, value);
          },
          get() {
            return originalFillStyle.get.call(this);
          }
        });
      }

      const originalStrokeStyle = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'strokeStyle');
      if (originalStrokeStyle) {
        Object.defineProperty(CanvasRenderingContext2D.prototype, 'strokeStyle', {
          set(value) {
            spyFn(value);
            originalStrokeStyle.set.call(this, value);
          },
          get() {
            return originalStrokeStyle.get.call(this);
          }
        });
      }
    });
  });

  test('a fill older than the loaded candles is not drawn (never placed off the time scale)', async ({ page }) => {
    // Candles from August 10th: none covers the August 6th fill.
    await mockPrices(page, '2026-08-10T00:00:00Z');
    await openChart(page);
    await page.waitForTimeout(1000);

    expect(await executionMarkers(page)).toEqual([]);
    expect(await arrowDraws(page)).toBe(0);
  });

  test('a fill covered by a loaded candle gets that candle\'s time and is drawn', async ({ page }) => {
    await mockPrices(page, '2026-08-06T11:00:00Z');
    await openChart(page);

    await expect.poll(async () => (await executionMarkers(page)).map(m => m.time)).toEqual([FILL_MS / 1000]);
    expect(await seriesBarTimes(page)).toContain(FILL_MS / 1000);
    await expect.poll(() => arrowDraws(page)).toBeGreaterThan(0);
  });
});
