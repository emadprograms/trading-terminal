import type { Page } from '@playwright/test';
import { test, expect } from './mocked-test';

test.describe('Advanced Edge Cases E2E', () => {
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
      json: { prices: [{ bid: 500, ask: 500 }] }
    }));

    // Mock market search
    await page.route('**/api/market/v1/markets*', route => route.fulfill({
      status: 200,
      json: { markets: [] }
    }));
  });

  test('cancels attached SL/TP via updatePosition', async ({ page }) => {
    let positionPutCount = 0;
    
    const mockPositions = [{
      position: {
        dealId: 'mock-deal-pos-1',
        epic: 'SPY',
        direction: 'BUY',
        size: 1,
        level: 500,
        stopLevel: 490, // Attached SL
        guaranteedStop: false
      },
      market: { epic: 'SPY', instrumentName: 'SPY' }
    }];

    let positionPutBody: unknown;
    let ordersSentToPositions = 0;
    await page.route('**/api/order/v1/positions**', async route => {
      if (route.request().method() === 'POST' || route.request().method() === 'DELETE') {
        ordersSentToPositions++;
        return route.fulfill({ status: 200, json: { dealReference: 'mock-ref' } });
      } else if (route.request().method() === 'PUT') {
        positionPutCount++;
        positionPutBody = route.request().postDataJSON();
        return route.fulfill({ status: 200, json: { dealReference: 'mock-ref-update' } });
      }
      return route.fulfill({ status: 200, json: { positions: mockPositions } });
    });
    // An amendment is only reported as done once the broker confirms it
    await page.route('**/api/order/v1/confirms/mock-ref-update', route => route.fulfill({
      status: 200,
      json: { dealReference: 'mock-ref-update', dealStatus: 'ACCEPTED', status: 'AMENDED', dealId: 'mock-deal-pos-1', epic: 'SPY' }
    }));

    let workingOrdersDeleteCount = 0;
    await page.route('**/api/order/v1/workingorders**', async route => {
      if (route.request().method() === 'DELETE') {
        workingOrdersDeleteCount++;
        return route.fulfill({ status: 200, json: { status: 'ACCEPTED', dealReference: 'mock-ref-delete-wo' } });
      }
      // No standalone working orders
      return route.fulfill({ status: 200, json: { workingOrders: [] } });
    });

    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');

    // Just find the last TradeBadge close button (which will be the SL badge since it renders after positions)
    const slBadgeCloseBtn = page.locator('.trade-badge-tv button').last();
    // Wait for the DOM element to exist at least
    await slBadgeCloseBtn.waitFor({ state: 'attached', timeout: 10000 });
    // Force raw DOM click to bypass visibility checks
    await slBadgeCloseBtn.evaluate((node: HTMLElement) => node.click());

    // Verify toast notification
    await expect(page.getByText(/Stop Loss updated/i)).toBeVisible();

    expect(positionPutCount).toBe(1);
    expect(positionPutBody).toEqual({ stopLevel: null });
    expect(workingOrdersDeleteCount).toBe(0);
    // Removing a stop neither closes the position nor sends an order
    expect(ordersSentToPositions).toBe(0);
  });

  test('half-flatten Alt logic', async ({ page }) => {
    let positionDeleteDeals: string[] = [];

    const mockPositions = [
      {
        position: { dealId: 'deal-1', epic: 'SPY', direction: 'BUY', size: 1, level: 500, guaranteedStop: false },
        market: { epic: 'SPY', instrumentName: 'SPY' }
      },
      {
        position: { dealId: 'deal-2', epic: 'SPY', direction: 'BUY', size: 1, level: 510, guaranteedStop: false },
        market: { epic: 'SPY', instrumentName: 'SPY' }
      },
      {
        position: { dealId: 'deal-3', epic: 'SPY', direction: 'BUY', size: 1, level: 490, guaranteedStop: false },
        market: { epic: 'SPY', instrumentName: 'SPY' }
      }
    ];

    await page.route('**/api/order/v1/positions**', async route => {
      if (route.request().method() === 'DELETE') {
        positionDeleteDeals.push(route.request().url());
        return route.fulfill({ status: 200, json: { status: 'ACCEPTED', dealReference: 'mock-ref' } });
      } else if (route.request().method() === 'POST') {
         return route.fulfill({ status: 200, json: { status: 'ACCEPTED', dealReference: 'mock-ref-counter' } });
      }
      return route.fulfill({ status: 200, json: { positions: mockPositions } });
    });
    
    await page.route('**/api/order/v1/workingorders**', route => route.fulfill({ status: 200, json: { workingOrders: [] } }));

    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');

    // Focus the chart before sending keyboard shortcuts
    await page.locator('.chart-card').first().click();

    // Trigger half-flatten action via Double Alt
    await page.keyboard.press('Alt');
    await page.waitForTimeout(50);
    await page.keyboard.press('Alt');

    await expect(async () => {
      expect(positionDeleteDeals.length).toBeGreaterThan(0);
    }).toPass();

    // Verify it targeted the worst leg (deal-2) since 510 is worst for BUY when price is 500
    const targetedDeal2 = positionDeleteDeals.some(url => url.includes('deal-2'));
    expect(targetedDeal2).toBeTruthy();
    
    // Half of 3 is 1.5, so at least one more request will go through.
  });

  /** The first positions POST is answered with `firstStatus`, later ones succeed. */
  async function failFirstOrder(page: Page, firstStatus: number) {
    const sent = { posts: 0 };
    await page.route('**/api/order/v1/positions**', async route => {
      if (route.request().method() === 'POST') {
        sent.posts++;
        if (sent.posts === 1) {
          return route.fulfill({
            status: firstStatus,
            contentType: 'application/json',
            json: { errorCode: 'mock_error_injected', developerMessage: 'Mocked error' }
          });
        }
        return route.fulfill({ status: 200, json: { dealReference: 'mock-ref-success' } });
      }
      return route.fulfill({ status: 200, json: { positions: [] } });
    });
    await page.route('**/api/order/v1/workingorders**', route => route.fulfill({ status: 200, json: { workingOrders: [] } }));
    await page.route('**/api/order/v1/history/activity*', route => route.fulfill({ status: 200, json: { activities: [] } }));
    await page.route('**/api/order/v1/confirms/mock-ref-success', route => route.fulfill({
      status: 200,
      json: { dealReference: 'mock-ref-success', dealStatus: 'ACCEPTED', status: 'OPEN', dealId: 'mock-deal-new', epic: 'SPY' }
    }));

    await page.goto('/');
    await page.waitForLoadState('domcontentloaded');

    const buyBtn = page.getByRole('button', { name: /Buy|Long/i }).first();
    await expect(buyBtn).toBeVisible();
    await expect(buyBtn).toBeEnabled();
    return { sent, buyBtn };
  }

  test('API error recovery and lock clearing', async ({ page }) => {
    const { sent, buyBtn } = await failFirstOrder(page, 400);

    // 1st attempt: the broker refuses the order
    await buyBtn.click();

    // UI should show the broker's error
    await expect(page.getByText(/mock_error_injected/i)).toBeVisible({ timeout: 10000 });

    // 2nd attempt: the lock should be clear, allowing us to click again and succeed
    await expect(buyBtn).toBeEnabled();
    await buyBtn.click();

    // Verify UI state for success
    await expect(page.getByText('Order Submitted')).toBeVisible({ timeout: 10000 });

    // Ensure both calls were attempted
    expect(sent.posts).toBe(2);
  });

  test('a server error leaves the order outcome unknown: nothing is re-sent, then the lock clears', async ({ page }) => {
    const { sent, buyBtn } = await failFirstOrder(page, 500);

    await buyBtn.click();

    // The broker may have filled it, so it is not reported as failed
    await expect(page.getByText(/Order status unknown, reconciling/i)).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(3000);
    expect(sent.posts).toBe(1);

    // Only the user sends another order
    await expect(buyBtn).toBeEnabled();
    await buyBtn.click();
    await expect(page.getByText('Order Submitted')).toBeVisible({ timeout: 10000 });
    expect(sent.posts).toBe(2);
  });
});
