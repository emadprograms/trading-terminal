import type { Page } from '@playwright/test';
import { test, expect } from './mocked-test';

/** Push a quote through the real WebSocket message path (ws-manager -> usePriceStore -> alert engine). */
const sendTick = (page: Page, epic: string, bid: number) =>
  page.evaluate(([e, b]) => {
    (window as any).wsManager.handleMessage(
      JSON.stringify({ destination: 'quote', payload: { epic: e, bid: b, ofr: (b as number) + 0.02, timestamp: Date.now() } }),
    );
  }, [epic, bid] as const);

/** Re-send until the Alerts panel shows the tick (ticks are buffered while a chart is syncing). */
const tickUntilShown = async (page: Page, epic: string, bid: number) => {
  await expect
    .poll(async () => {
      await sendTick(page, epic, bid);
      return page.locator('.alerts-panel').textContent();
    }, { timeout: 15000 })
    .toContain(`bid ${bid}`);
};

test.describe('Real-Time Alerting System', () => {
  test('targets the real chart ticker and fires only when the bid crosses the level', async ({ page }) => {
    await page.addInitScript(() => window.localStorage.removeItem('price-alerts'));

    // Intercept API calls to prevent the app from fetching real historical data
    await page.route('**/api/history/activity*', route => {
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ activities: [] })
      });
    });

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

    // A mounted chart reports the ticker it shows; the panel must target it (no MOCK_EPIC).
    await expect(page.getByTestId('chart-container').first()).toBeVisible({ timeout: 15000 });
    await page.click('button[title="Alerts"]');
    await expect(page.locator('.alerts-panel')).toBeVisible({ timeout: 10000 });

    const epicEl = page.getByTestId('alert-target-epic');
    await expect(epicEl).not.toHaveText(/select a chart|MOCK_EPIC/, { timeout: 10000 });
    const epic = (await epicEl.textContent())!.trim();
    expect(epic).toMatch(/^[A-Z0-9.\- ]+$/);
    await expect(page.locator('.chart-card').first()).toContainText(epic);

    // Baseline below the level.
    await tickUntilShown(page, epic, 149.5);

    await page.locator('button', { hasText: 'Set Alert' }).click({ timeout: 5000 });
    await page.fill('input[name="alertPrice"]', '150');
    await page.click('button:has-text("Create alert")');

    const activeRows = page.locator('.active-alerts-list [data-testid="alert-row"]');
    await expect(activeRows).toHaveCount(1);
    await expect(activeRows.first()).toContainText(epic);
    await expect(activeRows.first()).toContainText('150');

    // Still below the level: must NOT fire (the old code fired on the first tick).
    await tickUntilShown(page, epic, 149.8);
    await expect(page.locator('.alert-toast')).toHaveCount(0);

    // Crossing above: fires once, names the symbol, moves to history.
    await sendTick(page, epic, 150.05);
    await expect(page.locator('.alert-toast')).toContainText(`${epic} crossed above 150`);
    await expect(activeRows).toHaveCount(0);
    await expect(page.locator('.triggered-alerts-list')).toContainText(epic);

    // Persisted (survives reload).
    const persisted = await page.evaluate(() => JSON.parse(window.localStorage.getItem('price-alerts') || '{}'));
    expect(persisted.version).toBe(1);
    expect(persisted.state.alerts).toEqual([expect.objectContaining({ epic, targetPrice: 150, triggered: true })]);

    // Delete from history.
    await page.locator('.triggered-alerts-list [data-testid="alert-delete"]').click();
    await expect(page.locator('[data-testid="alert-row"]')).toHaveCount(0);
  });
});
