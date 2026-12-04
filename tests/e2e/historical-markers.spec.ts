import { test, expect } from './mocked-test';
import { executionMarkers, showSingleChart } from './chart-test-utils';

// The browser clock starts on a Thursday, 16:00 New York, so both fills below fall in regular
// hours whenever the test is run.
const NOW = Date.parse('2026-08-06T20:00:00Z');
const FILL_5H = NOW - 5 * 3600 * 1000;
const FILL_30H = NOW - 30 * 3600 * 1000;
const activity = (dealId: string, at: number, details: Record<string, unknown>) => ({
  dealId, epic: 'SPY', type: 'POSITION', status: 'EXECUTED', dateUTC: new Date(at).toISOString(), details
});

test.describe('Historical Marker System', () => {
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

    // 2. Mock 2 executions: one from 5 hours ago, one from 30 hours ago.
    // Each is only returned when the requested range covers it, which proves that
    // `syncExecutions` fetches > 24 hours of data. A fill keeps its timestamp between requests.
    const history = [
      activity('exec-5h', FILL_5H, { direction: 'BUY', size: 10, level: 200 }),
      activity('exec-30h', FILL_30H, { direction: 'SELL', size: 5, level: 210 })
    ];
    await page.route('**/api/order/v1/history/activity*', route => {
      const query = new URL(route.request().url()).searchParams;
      const from = Date.parse(`${query.get('from')}Z`);
      const to = Date.parse(`${query.get('to')}Z`);
      return route.fulfill({
        status: 200,
        json: { activities: history.filter(a => Date.parse(a.dateUTC) >= from && Date.parse(a.dateUTC) <= to) }
      });
    });

    // 3. Mock Chart Data (Prices)
    await page.route('**/api/market/v1/prices/*', route => {
      return route.fulfill({
        status: 200, 
        json: {
          prices: Array.from({ length: 48 }).map((_, i) => {
            // Generate hourly candles for the last 48 hours
            const time = new Date(NOW - (48 - i) * 3600 * 1000);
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
      });
    });

    // 4. Inject LocalStorage Auth State
    await page.addInitScript(() => {
      window.localStorage.setItem('auth-storage', JSON.stringify({
        state: {
          isAuthenticated: true,
          selectedAccountId: 'test-account', cst: 'mock-cst', securityToken: 'mock-xst', environment: 'DEMO'
        },
        version: 0
      }));
      // Spy on canvas draw calls to verify markers are visually rendered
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
  });

  test('Fetches orders from 30 hours ago and renders them on the chart', async ({ page }) => {
    page.on('console', msg => console.log('BROWSER CONSOLE:', msg.text()));
    
    // We launch the app, which will trigger syncExecutions()
    await page.clock.install({ time: NOW });
    await page.goto('/');
    await showSingleChart(page);

    // Both fills were read from history, once each
    await expect
      .poll(() => page.evaluate(() => (window as any).useTradeStore.getState().executions.map((e: any) => e.dealId).sort()))
      .toEqual(['exec-30h', 'exec-5h']);

    // Assert that both markers were passed to the chart plugin, on the candles of their fills
    await expect
      .poll(async () => (await executionMarkers(page)).map(m => m.time).sort())
      .toEqual([FILL_30H / 1000, FILL_5H / 1000]);

    // Verify that the markers were ACTUALLY drawn on the canvas (proving timeToCoordinate worked)
    await expect.poll(() => page.evaluate(() => ((window as any).__MOCK_DRAW_CALLS || []).length)).toBeGreaterThan(0);
  });
});
