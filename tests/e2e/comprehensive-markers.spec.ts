import { test, expect } from './mocked-test';
import {
  ARROW_CENTRE_OFFSET, chartPoint, executionMarkers, hoveredExecutions, showExtendedHours, showSingleChart,
} from './chart-test-utils';

test.describe('Comprehensive Marker System', () => {
  test.beforeEach(async ({ page }) => {
    // Basic auth mocks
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
    await page.route('**/api/order/v1/history/activity*', route => {
      route.fulfill({
        status: 200,
        json: {
          activities: [
            {
              dealId: 'old-1',
              epic: 'SPY',
              type: 'POSITION',
              status: 'EXECUTED',
              dateUTC: '2020-01-01T10:00:00.000',
              details: { direction: 'BUY', size: 10, level: 100 }
            },
            {
              dealId: 'stack-1',
              epic: 'SPY',
              type: 'POSITION',
              status: 'EXECUTED',
              dateUTC: '2024-01-01T10:00:00.000',
              details: { direction: 'SELL', size: 5, level: 200 }
            },
            {
              dealId: 'stack-2',
              epic: 'SPY',
              type: 'POSITION',
              status: 'EXECUTED',
              dateUTC: '2024-01-01T10:00:00.000',
              details: { direction: 'SELL', size: 5, level: 200 }
            },
            {
              dealId: 'single-buy',
              epic: 'SPY',
              type: 'POSITION',
              status: 'EXECUTED',
              dateUTC: '2024-01-01T10:05:00.000',
              details: { direction: 'BUY', size: 10, level: 195 }
            }
          ]
        }
      });
    });
    
    // Mock prices
    await page.route('**/api/market/v1/prices/*', route => {
      return route.fulfill({
        status: 200, 
        json: {
          prices: Array.from({ length: 100 }).map((_, i) => {
            const time = new Date('2024-01-01T10:00:00.000Z');
            time.setMinutes(time.getMinutes() + i);
            const timeStr = time.toISOString();
            return {
              snapshotTime: timeStr,
              snapshotTimeUTC: timeStr,
              openPrice: { bid: 195, ask: 195 },
              closePrice: { bid: 205, ask: 205 },
              highPrice: { bid: 210, ask: 210 },
              lowPrice: { bid: 190, ask: 190 }
            };
          })
        }
      });
    });
  });

  test('Renders markers accurately, stacks them, and hover only activates directly over marker', async ({ page }) => {
    page.on('console', msg => console.log('BROWSER CONSOLE:', msg.text()));
    page.on('response', resp => {
      if(resp.status() === 401) console.log('401 URL:', resp.url());
    });
    
    await page.addInitScript(() => {
      window.localStorage.setItem('CST', 'mock-cst-token');
      window.localStorage.setItem('X-SECURITY-TOKEN', 'mock-security-token');
      
      window.localStorage.setItem('trade-storage', JSON.stringify({
        state: {
          credentials: { identifier: 'test', password: 'test', appKey: 'test' },
          isAuthenticated: true,
          positions: [],
          pendingOrders: {},
          executions: []
        },
        version: 0
      }));
      // Canvas draw spy
      window.__MOCK_DRAW_CALLS = [];
      const originalFillStyle = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'fillStyle');
      if (originalFillStyle) {
        Object.defineProperty(CanvasRenderingContext2D.prototype, 'fillStyle', {
          set(value) {
            if (value === '#007aff' || value === '#ff3b30' || value === 'rgb(0, 122, 255)' || value === 'rgb(255, 59, 48)') {
              window.__MOCK_DRAW_CALLS.push(value);
            }
            originalFillStyle.set.call(this, value);
          },
          get() {
            return originalFillStyle.get.call(this);
          }
        });
      }
    });

    await page.goto('/');
    
    // One 5-minute chart; the fills are at 05:00 New York time, so extended hours must be shown.
    await showSingleChart(page);
    await showExtendedHours(page);

    // A fill is drawn on the candle that contains it, and only if that candle is loaded:
    // 'old-1' (2020) has none, so it is not drawn and never snapped onto another candle.
    const first = Date.UTC(2024, 0, 1, 10, 0) / 1000;
    const second = Date.UTC(2024, 0, 1, 10, 5) / 1000;
    await expect
      .poll(async () => (await executionMarkers(page)).map(m => `${m.id} @ ${m.time}`).sort())
      .toEqual([
        `single-buy_BUY_${second * 1000} @ ${second}`,
        `stack-1_SELL_${first * 1000} @ ${first}`,
        `stack-2_SELL_${first * 1000} @ ${first}`,
      ]);
    const received = await page.evaluate(() => (window as any).useTradeStore.getState().executions.map((e: any) => e.dealId));
    expect(received).toContain('old-1');

    // Assert that draw calls occurred, proving stacking/rendering worked despite the fill without a candle.
    await expect.poll(() => page.evaluate(() => (window.__MOCK_DRAW_CALLS || []).length)).toBeGreaterThan(0);

    // Verify hover logic strictly follows 2D distance: the BUY arrow hangs below its candle's low (190).
    const arrow = await chartPoint(page, second, 190);
    await page.mouse.move(arrow.x, arrow.y + ARROW_CENTRE_OFFSET, { steps: 3 });
    await expect.poll(() => hoveredExecutions(page)).toEqual([expect.objectContaining({ price: 195, direction: 'BUY' })]);

    // Same candle, far from any arrow: nothing may stay hovered (distance > 15px radius).
    const empty = await chartPoint(page, second, 200);
    expect(Math.abs(empty.y - arrow.y)).toBeGreaterThan(30);
    await page.mouse.move(empty.x, empty.y, { steps: 3 });
    await expect.poll(() => hoveredExecutions(page)).toEqual([]);
  });
});
