import type { Page } from '@playwright/test';
import { test, expect } from './mocked-test';

const sendTick = (page: Page, epic: string, bid: number) =>
  page.evaluate(([e, b]) => {
    (window as any).wsManager.handleMessage(
      JSON.stringify({ destination: 'quote', payload: { epic: e, bid: b, ofr: (b as number) + 0.02, timestamp: Date.now() } }),
    );
  }, [epic, bid] as const);

const tickUntilShown = async (page: Page, epic: string, bid: number) => {
  await expect
    .poll(async () => {
      await sendTick(page, epic, bid);
      return page.locator('.alerts-panel').textContent();
    }, { timeout: 15000 })
    .toContain(`bid ${String(Number(bid.toPrecision(8)))}`);
};

/** Count alert-line orange (#ff9800) pixels drawn by lightweight-charts in one chart's canvases. */
const orangePixels = (page: Page, chartIndex = 0) =>
  page.evaluate((i) => {
    const container = document.querySelectorAll('[data-testid="chart-container"]')[i];
    if (!container) return -1;
    let n = 0;
    container.querySelectorAll('canvas').forEach((node) => {
      const c = node as HTMLCanvasElement;
      const ctx = c.getContext('2d');
      if (!ctx || !c.width || !c.height) return;
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      for (let p = 0; p < d.length; p += 4) {
        if (Math.abs(d[p] - 255) < 10 && Math.abs(d[p + 1] - 152) < 10 && d[p + 2] < 10 && d[p + 3] > 200) n++;
      }
    });
    return n;
  }, chartIndex);

test.describe('Chart Alerts E2E', () => {
  test("'+' on the crosshair creates an alert for that chart, draws its line and fires on a crossing", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.removeItem('price-alerts'));

    // Intercept API calls to prevent the app from fetching real historical data
    await page.route('**/api/history/activity*', route => {
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ activities: [] })
      });
    });

    // Mock Chart prices
    await page.route('**/api/market/v1/prices/*', route => {
      return route.fulfill({
        status: 200,
        json: {
          prices: [
            { snapshotTime: '2023-11-13T00:00:00.000', snapshotTimeUTC: '2023-11-13T00:00:00.000', openPrice: { bid: 150, ask: 150 }, closePrice: { bid: 150, ask: 150 }, highPrice: { bid: 151, ask: 151 }, lowPrice: { bid: 140, ask: 140 } }
          ]
        }
      });
    });

    await page.route('**/api/market/v1/markets*', route => route.fulfill({ status: 200, json: { markets: [{ epic: 'MOCK_EPIC', instrumentName: 'MOCK', expiry: '-', lotSize: 1, currencies: [{ symbol: '$' }] }] } }));

    await page.goto('/');
    await page.waitForFunction(() => !!(window as any).__sessionStore && !!(window as any).wsManager);

    // Bypass authentication and initialize stores
    await page.evaluate(() => {
      (window as any).__E2E_MOCK_EXECUTIONS = true;
      (window as any).__sessionStore.setState({
        isAuthenticated: true,
        cst: 'mock',
        securityToken: 'mock',
        client: {
          clientAccountId: 'mock-account-123'
        }
      });
    });

    const container = page.getByTestId('chart-container').first();
    const canvas = container.locator('canvas').first();
    await expect(canvas).toBeVisible({ timeout: 10000 });
    const chartTicker = (await page.locator('.chart-card').first().locator('.chart-header .custom-select span').first().textContent())?.trim();

    // Hover next to the price axis; the '+' must appear (listeners attached in a normal mount).
    // The button stays hidden while the series has no data (no price under the pointer),
    // so keep moving the mouse like a user would until the chart has loaded.
    const box = await container.boundingBox();
    if (!box) throw new Error('Chart container bounding box not found');
    const plusButton = page.getByTestId('crosshair-alert-btn').first();
    let wiggle = 0;
    await expect
      .poll(async () => {
        wiggle = (wiggle + 1) % 2;
        await page.mouse.move(box.x + box.width - 90, box.y + box.height / 3 + wiggle);
        return plusButton.isVisible();
      }, { timeout: 15000 })
      .toBe(true);

    await expect.poll(() => orangePixels(page)).toBe(0);
    await plusButton.click();

    // One click creates the alert for THIS chart's ticker at the crosshair price: no form.
    await expect(page.locator('input[name="alertPrice"]')).toHaveCount(0);
    await page.click('button[title="Alerts"]');
    await expect(page.locator('.alerts-panel')).toBeVisible();
    const row = page.getByTestId('alert-row');
    await expect(row).toHaveCount(1);
    const epic = (await row.locator('strong').textContent())!.trim();
    expect(epic).not.toBe('MOCK_EPIC');
    if (chartTicker) expect(epic).toBe(chartTicker);
    const levelText = ((await row.textContent()) ?? '').slice(epic.length).trim().split(/\s+/)[0];
    const level = parseFloat(levelText);
    expect(Number.isFinite(level)).toBe(true);
    await expect(page.locator('.active-alerts-list')).toContainText(epic);

    // Baseline on the lower side (first tick after creation sets the reference).
    const below = Number((level - Math.abs(level) * 0.01).toPrecision(6));
    const above = Number((level + Math.abs(level) * 0.01).toPrecision(6));
    await tickUntilShown(page, epic, below);

    // The alert line is drawn on the chart.
    await expect.poll(() => orangePixels(page), { timeout: 5000 }).toBeGreaterThan(0);

    // The sidebar is not stuck on Alerts.
    await page.click('button[title="Order History"]');
    await expect(page.locator('.alerts-panel')).toHaveCount(0);
    await page.click('button[title="Alerts"]');
    await expect(page.locator('.alerts-panel')).toBeVisible();

    // No fire while below; fires on the crossing and the line is removed.
    await tickUntilShown(page, epic, below);
    await expect(page.locator('.alert-toast')).toHaveCount(0);
    await sendTick(page, epic, above);
    await expect(page.locator('.alert-toast')).toContainText(`${epic} crossed above ${levelText}`);
    await expect.poll(() => orangePixels(page), { timeout: 5000 }).toBe(0);
  });
});
