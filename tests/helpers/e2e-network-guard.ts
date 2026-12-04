/**
 * Network guard for the mocked Playwright specs (tests/e2e/mocked-test.ts).
 *
 * It is installed on the browser context, so a spec's own `page.route` mocks win
 * and only requests nobody mocked end up here. Only type imports from Playwright,
 * so Vitest can cover it.
 */
import type { APIRequestContext, BrowserContext } from '@playwright/test';

export const BLOCKED_ERROR_CODE = 'E2E_UNMOCKED_REQUEST_BLOCKED';

const BROKER_HOST_RE = /(^|\.)(backend-capital|capital)\.com\.?$/i;

export const isBrokerHost = (hostname: string): boolean => BROKER_HOST_RE.test(hostname);

/** Requests that can reach the broker: its own hosts, and the app's /api proxy. */
export function isGuardedUrl(url: URL): boolean {
  return isBrokerHost(url.hostname) || url.pathname === '/api' || url.pathname.startsWith('/api/');
}

/** GET /api/config is answered by the app server itself; nothing is sent to the broker. */
export function mayPassUnmocked(method: string, url: URL): boolean {
  return method === 'GET' && url.pathname === '/api/config' && !isBrokerHost(url.hostname);
}

const API_METHODS = ['delete', 'fetch', 'get', 'head', 'patch', 'post', 'put'] as const;

/** `request` / `page.request` calls never pass through `route` mocks, so they are all refused. */
export function refuseApiRequests(api: APIRequestContext): void {
  const target = api as unknown as Record<string, unknown>;
  for (const method of API_METHODS) {
    target[method] = async () => {
      throw new Error(
        `${BLOCKED_ERROR_CODE}: request.${method}() bypasses page.route mocks and is disabled in the mocked project.`,
      );
    };
  }
}

/**
 * Fail closed: an unmocked broker request is answered locally with 403 (not 401,
 * which would start a re-login, and not 404, which the app reads as "deal already
 * closed"). The broker WebSocket opens against nothing: no frame leaves the browser.
 */
export async function blockBrokerTraffic(context: BrowserContext, report: (what: string) => void): Promise<void> {
  await context.route(isGuardedUrl, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    // The page may close while a request is still being answered.
    if (mayPassUnmocked(request.method(), url)) {
      await route.continue().catch(() => {});
      return;
    }
    report(`${request.method()} ${url.pathname}`);
    await route
      .fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          errorCode: BLOCKED_ERROR_CODE,
          developerMessage: 'This request is not mocked by the test, so it was blocked.',
        }),
      })
      .catch(() => {});
  });

  // Never calling connectToServer() keeps the socket entirely inside the test.
  await context.routeWebSocket(
    (url) => isBrokerHost(url.hostname),
    () => report('broker WebSocket'),
  );

  refuseApiRequests(context.request);
}
