/**
 * `test` for the specs that run by default (project "mocked"). Whatever a spec
 * does not mock with `page.route` is blocked, so a missing or mistyped mock
 * cannot reach the broker.
 */
import { test as base } from '@playwright/test';
import { blockBrokerTraffic, refuseApiRequests } from '../helpers/e2e-network-guard';

export { expect } from '@playwright/test';

export const test = base.extend({
  context: async ({ context }, use, testInfo) => {
    const reported = new Set<string>();
    await blockBrokerTraffic(context, (what) => {
      if (reported.has(what)) return; // the app polls; say it once per test
      reported.add(what);
      testInfo.annotations.push({ type: 'blocked unmocked request', description: what });
      console.warn(`[e2e] Blocked unmocked broker traffic: ${what}`);
    });
    await use(context);
  },
  request: async ({ request }, use) => {
    refuseApiRequests(request);
    await use(request);
  },
});
