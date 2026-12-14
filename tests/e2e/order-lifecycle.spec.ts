import type { Page } from '@playwright/test';
import { test, expect } from './mocked-test';

const BID = 500;
const ASK = 500.02;
const LIMIT_LEVEL = 450.018;

/** A LIMIT/STOP order needs a live quote: push one through the real WebSocket message path. */
async function quoteTicket(page: Page, epic: string) {
  await page.waitForFunction(() => !!(window as any).wsManager);
  const buyBtn = page.locator('.trade-controls').first().getByRole('button', { name: /BUY/ });
  // Re-sent until shown: ticks are buffered while a chart is syncing.
  await expect
    .poll(async () => {
      await page.evaluate(([e, bid, ofr]) => {
        (window as any).wsManager.handleMessage(
          JSON.stringify({ destination: 'quote', payload: { epic: e, bid, ofr, timestamp: Date.now() } }),
        );
      }, [epic, BID, ASK] as const);
      return buyBtn.textContent();
    })
    .toContain(String(ASK));
}

/** Choose LIMIT (the level starts at the ask) and send a buy resting below the market. */
async function placeLimitBuy(page: Page) {
  await quoteTicket(page, 'SPY');
  // Order type sits in the order settings menu behind the order chip.
  await page.locator('.trade-controls .order-chip').first().click();
  await page.locator('.trade-controls .order-popover').first().getByRole('button', { name: 'Limit' }).click();
  const levelInput = page.locator('input[step="0.00001"]').first();
  await expect(levelInput).toHaveValue(String(ASK));
  await levelInput.fill(String(LIMIT_LEVEL));
  await page.locator('.trade-controls').first().getByRole('button', { name: /BUY/ }).click();
  await expect(page.getByText('Order Submitted')).toBeVisible();
}

/** Status and broker deal id of every order the app holds. */
const heldOrders = (page: Page) =>
  page.evaluate(() => Object.values((window as any).useTradeStore.getState().pendingOrders).map((o: any) => `${o.status} ${o.dealId}`));

test.describe('Order Lifecycle E2E', () => {
  test.beforeEach(async ({ page }) => {
    // Mock the session endpoint so the app can "login"
    await page.route('**/api/session', async route => {
      await route.fulfill({
        status: 200,
        headers: {
          'cst': 'mock-cst-token',
          'x-security-token': 'mock-security-token',
        },
        json: { accountType: 'CFD', clientId: 'mock' }
      });
    });

    // Mock the ping and other read endpoints
    await page.route('**/api/ping*', route => route.fulfill({ status: 200, json: { status: 'OK' } }));
    
    // Mock accounts
    await page.route('**/api/accounts', route => route.fulfill({
      status: 200,
      json: {
        accounts: [{
          accountId: 'mock-account-id',
          accountName: 'Demo Account',
          status: 'ENABLED',
          balance: { balance: 10000, deposit: 10000, profit: 0 },
          currency: 'USD'
        }]
      }
    }));

    // Mock market prices
    await page.route('**/api/market/v1/prices/*', route => route.fulfill({
      status: 200,
      json: { prices: [] }
    }));

    // Mock market search
    await page.route('**/api/market/v1/markets*', route => route.fulfill({
      status: 200,
      json: { markets: [] }
    }));

    // Mock positions
    await page.route('**/api/order/v1/positions**', route => {
      if (route.request().method() === 'POST' || route.request().method() === 'DELETE') {
        return route.fulfill({ status: 200, json: { status: 'ACCEPTED', dealReference: 'mock-deal-pos' } });
      }
      return route.fulfill({ status: 200, json: { positions: [] } });
    });

    // Mock working orders with state, in Capital.com's shape
    let mockWorkingOrders: any[] = [];
    await page.route('**/api/order/v1/workingorders**', route => {
      if (route.request().method() === 'POST') {
        const sent = route.request().postDataJSON();
        mockWorkingOrders = [{
          workingOrderData: {
            dealId: 'mock-deal-wo', epic: sent.epic, direction: sent.direction,
            orderLevel: sent.level, orderSize: sent.size, orderType: sent.type,
            createdDateUTC: new Date().toISOString()
          },
          marketData: { epic: sent.epic }
        }];
        return route.fulfill({ status: 200, json: { dealReference: 'o_mock-wo-open' } });
      } else if (route.request().method() === 'DELETE') {
        mockWorkingOrders = [];
        return route.fulfill({ status: 200, json: { dealReference: 'o_mock-wo-delete' } });
      }
      return route.fulfill({ status: 200, json: { workingOrders: mockWorkingOrders } });
    });

    // The broker's verdict on each request
    const confirmed = (dealReference: string, status: 'OPEN' | 'DELETED') => ({
      dealReference, dealStatus: 'ACCEPTED', status, dealId: 'mock-deal-wo', epic: 'SPY',
      affectedDeals: [{ dealId: 'mock-deal-wo', status: status === 'OPEN' ? 'OPENED' : 'DELETED' }]
    });
    await page.route('**/api/order/v1/confirms/o_mock-wo-open', route =>
      route.fulfill({ status: 200, json: confirmed('o_mock-wo-open', 'OPEN') }));
    await page.route('**/api/order/v1/confirms/o_mock-wo-delete', route =>
      route.fulfill({ status: 200, json: confirmed('o_mock-wo-delete', 'DELETED') }));

    // Navigate to the app after setting up mocks and init scripts
    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');

    await page.waitForLoadState('domcontentloaded');
  });

  test('places market order successfully', async ({ page }) => {
    // Set up request counter
    let positionsPostCount = 0;
    page.on('request', req => {
      if (req.url().includes('/api/order/v1/positions') && req.method() === 'POST') {
        positionsPostCount++;
      }
    });

    const buyBtn = page.getByRole('button', { name: /Buy|Long/i }).first();
    await expect(buyBtn).toBeVisible();

    await buyBtn.click();

    // Verify UI state: should see order submitted toast
    await expect(page.getByText('Order Submitted')).toBeVisible();

    // Verify network count
    expect(positionsPostCount).toBe(1);
  });

  test('places limit order successfully', async ({ page }) => {
    const sentOrders: any[] = [];
    page.on('request', req => {
      if (req.url().includes('/api/order/v1/workingorders') && req.method() === 'POST') {
        sentOrders.push(req.postDataJSON());
      }
    });

    await placeLimitBuy(page);

    // Verify network
    expect(sentOrders).toEqual([expect.objectContaining({ epic: 'SPY', direction: 'BUY', type: 'LIMIT', level: LIMIT_LEVEL, size: 1 })]);
    // The broker confirms it as resting: one working order, no position
    await expect.poll(() => heldOrders(page)).toEqual(['WORKING mock-deal-wo']);
    expect(await page.evaluate(() => (window as any).useTradeStore.getState().positions)).toEqual([]);
  });

  test('cancels limit order successfully', async ({ page }) => {
    // 1. Place the order first
    await placeLimitBuy(page);
    await expect.poll(() => heldOrders(page)).toEqual(['WORKING mock-deal-wo']);
    // The broker's list of working orders must not add a second copy of it
    await page.evaluate(() => (window as any).useTradeStore.getState().syncPositions());
    expect(await heldOrders(page)).toEqual(['WORKING mock-deal-wo']);

    // Reset counters for the cancellation phase
    const deletes: string[] = [];
    page.on('request', req => {
      if (req.url().includes('/api/order/v1/workingorders') && req.method() === 'DELETE') {
        deletes.push(new URL(req.url()).pathname);
      }
    });

    // Open the Trade Log panel from the sidebar
    const tradeLogBtn = page.locator('button[title="Trade Log"]').first();
    if (await tradeLogBtn.isVisible()) {
      await tradeLogBtn.click();
    }

    // 2. Cancel the order
    // Wait for the cancel button to appear
    const cancelBtn = page.locator('button[title="Cancel Order"]');
    await expect(cancelBtn).toHaveCount(1, { timeout: 10000 });
    await cancelBtn.click();

    // Verify UI state: reported once the broker confirmed it
    await expect(page.getByText('Order cancelled')).toBeVisible();
    await expect(page.locator('button[title="Cancel Order"]')).toHaveCount(0, { timeout: 10000 });

    // Verify network: one cancel, of the broker's deal id
    expect(deletes).toEqual(['/api/order/v1/workingorders/mock-deal-wo']);
  });
});
