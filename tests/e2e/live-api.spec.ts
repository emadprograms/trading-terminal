import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { DEMO_SKIP_MESSAGE, demoBrokerAllowed } from '../helpers/e2e-gating';
import { redact } from '../helpers/redact';
import { RunDeals, creationKind, type CleanupBroker } from '../helpers/run-deals';

test.skip(!demoBrokerAllowed(process.env), DEMO_SKIP_MESSAGE);

const DEMO_REST_URL = 'https://demo-api-capital.backend-capital.com/api/v1';

/** Cleanup calls, authenticated with the headers of this run's own order request. */
function demoBroker(request: APIRequestContext, headers: Record<string, string>): CleanupBroker {
  const answer = async (response: APIResponse) => ({
    status: response.status(),
    body: await response.json().catch(() => null),
  });
  return {
    confirm: async (dealReference) =>
      answer(await request.get(`${DEMO_REST_URL}/confirms/${encodeURIComponent(dealReference)}`, { headers })),
    remove: async (kind, dealId) => {
      const collection = kind === 'position' ? 'positions' : 'workingorders';
      return answer(await request.delete(`${DEMO_REST_URL}/${collection}/${encodeURIComponent(dealId)}`, { headers }));
    },
  };
}

test.describe('Live API E2E Validation', () => {
  test.setTimeout(60000);

  let runDeals: RunDeals;
  let orderAuth: Record<string, string>;
  /** Session tokens seen in this run, to keep them out of the output. */
  let secrets: string[];

  test.beforeEach(() => {
    runDeals = new RunDeals();
    orderAuth = {};
    secrets = [];
  });

  // Closes / cancels only what this run itself created. The account may hold
  // other positions and orders: those are never touched.
  test.afterEach(async ({ request }, testInfo) => {
    const report = await runDeals.cleanUp(demoBroker(request, orderAuth), (line) => console.warn(redact(line, secrets)));
    for (const description of report.unresolved) {
      testInfo.annotations.push({ type: 'cleanup needs a manual check', description });
    }
  });

  test('Places a real micro-order and verifies live WebSocket confirmation', async ({ page }) => {
    const identifier = process.env.CAPITAL_USER;
    const password = process.env.CAPITAL_PASSWORD;
    const apiKey = process.env.CAPITAL_API_KEY;

    if (!identifier || !password || !apiKey) {
      test.skip(true, 'Missing Capital.com live credentials in .env.local');
    }

    // Transparent Playwright proxy forwarding `/api` straight to the real Capital.com demo API.
    // (Predates the local /api server in vite.config.ts; `npm run dev` now serves /api itself.)
    await page.route('**/api/**', async (route, req) => {
      const url = new URL(req.url());
      const urlPath = url.pathname;
      
      if (!urlPath.startsWith('/api/') || urlPath.includes('connect')) {
        return route.continue();
      }

      let targetPath = urlPath;
      if (urlPath.startsWith('/api/order')) {
        const subPath = urlPath.replace(/^\/api\/order/, '');
        targetPath = subPath.startsWith('/v1') ? `/api${subPath}` : `/api/v1${subPath}`;
      } else if (urlPath.startsWith('/api/session')) {
        const subPath = urlPath.replace(/^\/api\/session/, '');
        targetPath = subPath.startsWith('/v1') ? `/api${subPath}` : `/api/v1/session${subPath}`;
      } else if (urlPath.startsWith('/api/market')) {
        const subPath = urlPath.replace(/^\/api\/market/, '');
        targetPath = subPath.startsWith('/v1') ? `/api${subPath}` : `/api/v1${subPath}`;
      } else if (urlPath.startsWith('/api/accounts')) {
        const subPath = urlPath.replace(/^\/api\/accounts/, '');
        targetPath = subPath.startsWith('/v1') ? `/api${subPath}` : `/api/v1${subPath}`;
      } else if (urlPath.startsWith('/api/ping')) {
        targetPath = '/api/v1/ping';
      }

      const targetUrl = `https://demo-api-capital.backend-capital.com${targetPath}${url.search}`;
      
      const headers: Record<string, string> = { ...req.headers(), 'x-cap-api-key': apiKey! };
      delete headers['host'];
      delete headers['origin'];
      delete headers['referer'];
      delete headers['content-length']; // Let fetch recalculate
      headers['x-bypass-mocks'] = 'true';
      
      let postData = req.postDataBuffer();
      
      // Inject credentials for session login
      if (req.method() === 'POST' && url.pathname.includes('/session')) {
        try {
          const parsed = postData ? JSON.parse(postData.toString()) : {};
          parsed.identifier = identifier;
          parsed.password = password;
          postData = Buffer.from(JSON.stringify(parsed));
        } catch(e) {}
      }

      secrets.push(headers['cst'], headers['x-security-token']);

      // Record requests that create a deal, so cleanup knows what is ours.
      const kind = creationKind(req.method(), url.pathname);
      const pending = kind ? runDeals.begin(kind) : null;
      if (pending) {
        orderAuth = {
          'CST': headers['cst'] ?? '',
          'X-SECURITY-TOKEN': headers['x-security-token'] ?? '',
          'X-CAP-API-KEY': apiKey!,
        };
        console.log(`[Proxy] POST ${url.pathname} Payload:`, redact(postData?.toString() ?? '[NULL]', secrets));
      }

      try {
        const response = await page.request.fetch(targetUrl, {
          method: req.method(),
          headers,
          data: postData,
          ignoreHTTPSErrors: true,
        });

        const status = response.status();
        const responseHeaders = response.headers();
        
        secrets.push(responseHeaders['cst'], responseHeaders['x-security-token']);

        let responseBody;
        if (responseHeaders['content-type']?.includes('application/json')) {
          responseBody = await response.json();
          console.log(`[Proxy] ${req.method()} ${url.pathname} -> ${status}`);
          if (status >= 400) {
            console.log(`[Proxy Error]`, redact(responseBody, secrets));
          }
        } else {
          responseBody = await response.body();
          console.log(`[Proxy] ${req.method()} ${url.pathname} -> ${status} (binary/text)`);
        }
        pending?.answered(status, responseBody);

        const allowedHeaders: Record<string, string> = {};
        const safeHeaders = ['cst', 'x-security-token', 'content-type'];
        for (const key of Object.keys(responseHeaders)) {
           if (safeHeaders.includes(key.toLowerCase()) || key.toLowerCase().startsWith('access-control-')) {
               allowedHeaders[key] = responseHeaders[key];
           }
        }

        if (responseHeaders['content-type']?.includes('application/json')) {
            await route.fulfill({ status, headers: allowedHeaders, json: responseBody });
        } else {
            await route.fulfill({ status, headers: allowedHeaders, body: responseBody });
        }
      } catch (error) {
        pending?.failed();
        // The error's call log lists the request headers: never print it as is.
        console.error(`[Proxy] Fetch failed for ${targetUrl}:`, redact(error, secrets));
        await route.abort().catch(() => {});
      }
    });

    page.on('console', msg => console.log(`[Browser] ${redact(msg.text(), secrets)}`));

    // 1. Navigate. The app will auto-login by hitting our proxy above.
    await page.goto('/');

    console.log("Waiting for auto-login and trade controls...");
    try {
      await expect(page.locator('.trade-controls').first()).toBeVisible({ timeout: 25000 });
    } catch (e) {
      console.log("TIMED OUT! Dumping body HTML...");
      const html = await page.evaluate(() => document.body.innerHTML);
      console.log("BODY HTML:", redact(html.substring(0, 5000), secrets)); // First 5k chars
      console.log("BODY END HTML:", redact(html.substring(html.length - 5000), secrets)); // Last 5k chars
      throw e;
    }

    // 2. Place a micro-order
    console.log("Clicking BUY...");
    const buyButton = page.locator('.trade-controls button').filter({ hasText: /buy|long/i }).first();
    await buyButton.click();

    // 3. Assert that the confirmation toast or a market closed rejection appears
    console.log("Waiting for Order Confirmed toast or Market Closed rejection...");
    const successToast = page.getByText(/Order Confirmed:/i);
    const closedToast = page.getByText(/currently closed|market is closed/i);
    
    // Wait for either one to be visible
    await expect(successToast.or(closedToast)).toBeVisible({ timeout: 15000 });
  });
});
