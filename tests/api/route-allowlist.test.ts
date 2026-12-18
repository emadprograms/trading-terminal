/**
 * Regression tests for local-api-hardening, item 3: the proxy forwards only the
 * methods and paths the app uses.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { request } from 'undici';
import { http, HttpResponse } from 'msw';
import { server } from '../setup';
import { createApiMiddleware } from '../../scripts/api-middleware';
import { api, createSession, fetchSessionAccount, switchSessionAccount } from '../../src/services/client';
import { tradeApi } from '../../src/services/trade';
import { marketApi } from '../../src/services/market';
import { accountApi } from '../../src/services/account';
import { watchlistApi } from '../../src/services/watchlist';
import { createMocks, upstream } from './mocks';

vi.mock('undici', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return { ...actual, request: vi.fn() };
});

const handlers: Record<string, () => Promise<Record<string, unknown>>> = {
  accounts: () => import('../../api/accounts'),
  config: () => import('../../api/config'),
  market: () => import('../../api/market'),
  order: () => import('../../api/order'),
  ping: () => import('../../api/ping'),
  session: () => import('../../api/session'),
  watchlist: () => import('../../api/watchlist'),
};

const middleware = createApiMiddleware(
  process.cwd(),
  (file) => handlers[file.replace(/^.*\/api\/|\.ts$/g, '')](),
  { error: vi.fn(), warn: vi.fn() } as any,
);

/** Run one request through the real /api middleware and handler. */
async function throughProxy(method: string, url: string, body?: string) {
  const { req, res } = createMocks({ method, url, body, headers: { host: 'localhost:3001' } });
  await (middleware as any)(req, res, vi.fn());
  return res;
}

const forwarded = () =>
  (request as any).mock.calls.map(([url, options]: [string, any]) => {
    const { pathname } = new URL(url);
    return `${options.method} ${pathname}`;
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CAPITAL_API_KEY', 'test-api-key');
  (request as any).mockImplementation(async () =>
    upstream(
      200,
      { cst: 'c', 'x-security-token': 't' },
      { positions: [], workingOrders: [], activities: [], prices: [], markets: [], accounts: [], watchlists: [], dealReference: 'o_ref', dealStatus: 'ACCEPTED' },
    ),
  );
});
afterEach(() => vi.unstubAllEnvs());

describe('every call the app makes is still forwarded', () => {
  beforeEach(() => {
    server.use(
      http.all('http://localhost/api/*', async ({ request: incoming }) => {
        const { pathname, search } = new URL(incoming.url);
        const body = ['POST', 'PUT'].includes(incoming.method) ? await incoming.text() : undefined;
        const res = await throughProxy(incoming.method, pathname + search, body);
        return new HttpResponse(res.text || '{}', {
          status: res.statusCode,
          headers: { 'content-type': 'application/json', cst: 'c', 'x-security-token': 't' },
        });
      }),
    );
  });

  const order = { epic: 'US100', size: 1, direction: 'BUY' as const };
  const dealId = '006011e7-0001-54c4-0000-000080560043';
  const reference = 'o_cf9bf29b-1b4e-4a3c-9d3a-5c1d2e8f0a11';

  it.each<[string, () => Promise<unknown>, string]>([
    ['login', () => createSession('DEMO'), 'POST /api/v1/session'],
    ['account switch', () => switchSessionAccount('123'), 'PUT /api/v1/session'],
    ['active account', () => fetchSessionAccount(), 'GET /api/v1/session'],
    ['keep-alive', () => api.get('ping?_t=1'), 'GET /api/v1/ping'],
    ['accounts', () => accountApi.fetchAccounts(), 'GET /api/v1/accounts'],
    ['candles', () => marketApi.fetchCandles('OIL_CRUDE', '1min', { max: 10, from: '2026-01-01T00:00:00', to: '2026-01-02T00:00:00' }), 'GET /api/v1/prices/OIL_CRUDE'],
    ['candles (dotted epic)', () => marketApi.fetchCandles('BRK.B', '1D'), 'GET /api/v1/prices/BRK.B'],
    ['candles (epic needing encoding)', () => marketApi.fetchCandles('GOLD SPOT', '1D'), 'GET /api/v1/prices/GOLD%20SPOT'],
    ['market search', () => marketApi.searchMarkets('natural gas / ..'), 'GET /api/v1/markets'],
    ['positions', () => tradeApi.fetchPositions(), 'GET /api/v1/positions'],
    ['market order', () => tradeApi.placeMarketOrder(order), 'POST /api/v1/positions'],
    ['update position', () => tradeApi.updatePosition(dealId, { stopLevel: 1, profitLevel: null }), `PUT /api/v1/positions/${dealId}`],
    ['close position', () => tradeApi.closePosition(dealId), `DELETE /api/v1/positions/${dealId}`],
    ['working orders', () => tradeApi.fetchWorkingOrders(), 'GET /api/v1/workingorders'],
    ['limit order', () => tradeApi.placeLimitOrder({ ...order, level: 10, type: 'LIMIT' }), 'POST /api/v1/workingorders'],
    ['stop order', () => tradeApi.placeLimitOrder({ ...order, level: 10, type: 'STOP' }), 'POST /api/v1/workingorders'],
    ['cancel working order', () => tradeApi.cancelWorkingOrder(dealId), `DELETE /api/v1/workingorders/${dealId}`],
    ['move working order', () => tradeApi.updateWorkingOrder(dealId, { level: 10, stopDistance: 1 }), `PUT /api/v1/workingorders/${dealId}`],
    ['confirmation', () => tradeApi.getConfirmation(reference), `GET /api/v1/confirms/${reference}`],
    ['activity history', () => tradeApi.fetchActivityHistory(3600), 'GET /api/v1/history/activity'],
    ['activity history range', () => tradeApi.fetchActivityHistoryRange('2026-01-01T00:00:00', '2026-01-02T00:00:00'), 'GET /api/v1/history/activity'],
    ['watchlist index', () => watchlistApi.fetchWatchlist(), 'GET /api/v1/watchlists'],
    ['watchlist names', () => watchlistApi.getWatchlists(), 'GET /api/v1/watchlists'],
    ['watchlist', () => watchlistApi.getWatchlist('12345'), 'GET /api/v1/watchlists/12345'],
    ['watchlist add', () => watchlistApi.addEpicToWatchlist('AAPL', '12345'), 'PUT /api/v1/watchlists/12345'],
    ['watchlist remove', () => watchlistApi.removeEpicFromWatchlist('BRK.B', '12345'), 'DELETE /api/v1/watchlists/12345/BRK.B'],
  ])('%s', async (_name, call, expected) => {
    await call();
    expect(forwarded()).toEqual([expected]);
  });

  it('keeps the query string', async () => {
    await tradeApi.fetchActivityHistory(3600);
    expect((request as any).mock.calls[0][0]).toContain('/api/v1/history/activity?detailed=true&lastPeriod=3600&_t=');
  });
});

describe('everything else is refused without reaching the broker', () => {
  const order = JSON.stringify({ epic: 'US100', direction: 'BUY', size: 1000 });

  async function expectRefused(method: string, url: string, body?: string) {
    const res = await throughProxy(method, url, body);
    expect(request).not.toHaveBeenCalled();
    expect([403, 405]).toContain(res.statusCode);
    expect(JSON.parse(res.text).errorCode).toMatch(/^PROXY_(PATH|METHOD)_NOT_ALLOWED$/);
    // trade.ts reads a 404 / "not found" answer to a DELETE as "already closed"
    expect(res.text).not.toMatch(/not[-_. ]?found/i);
  }

  it.each([
    // unvalidated orders through handlers other than api/order
    ['POST', '/api/market/v1/positions'],
    ['POST', '/api/market/positions'],
    ['POST', '/api/market/v1/workingorders'],
    ['POST', '/api/session/v1/positions'],
    ['POST', '/api/session/v1/workingorders'],
    ['PUT', '/api/accounts/v1/positions/DEAL-1'],
    ['POST', '/api/accounts/v1/positions'],
    // paths a handler does not own
    ['GET', '/api/market/v1/positions'],
    ['GET', '/api/market/v1/accounts'],
    ['GET', '/api/session/v1/accounts'],
    ['GET', '/api/session/v1/positions'],
    ['GET', '/api/session/encryptionKey'],
    ['GET', '/api/session/v1/session/encryptionKey'],
    ['GET', '/api/session/'],
    ['GET', '/api/session/v1/session/'],
    ['POST', '/api/accounts/v1/accounts/topUp'],
    ['PUT', '/api/accounts/v1/accounts/preferences'],
    ['GET', '/api/order/v1/session'],
    ['PUT', '/api/order/v1/session'],
    ['POST', '/api/order/v1/accounts/topUp'],
    ['GET', '/api/order/v1/history/transactions'],
    ['GET', '/api/order/v1xyz'],
    ['GET', '/api/market/v1/prices'],
    ['GET', '/api/market/v1/markets/'],
    ['GET', '/api/market//v1/markets'],
    // methods the app never uses
    ['HEAD', '/api/session'],
    ['DELETE', '/api/session'],
    ['DELETE', '/api/session/v1/session'],
    ['PATCH', '/api/session'],
    ['OPTIONS', '/api/session'],
    ['OPTIONS', '/api/order/v1/positions'],
    ['DELETE', '/api/market/v1/prices/US100'],
    ['PUT', '/api/market/v1/markets/US100'],
    ['POST', '/api/accounts/v1/accounts'],
    ['DELETE', '/api/order/v1/positions'],
    ['DELETE', '/api/order/v1/workingorders'],
    ['POST', '/api/order/v1/positions/DEAL-1'],
    ['PATCH', '/api/order/v1/positions/DEAL-1'],
    ['DELETE', '/api/order/v1/history/activity'],
    ['POST', '/api/watchlist'],
    ['POST', '/api/watchlist/12345'],
    ['DELETE', '/api/watchlist/12345'],
    ['PUT', '/api/watchlist/12345/AAPL'],
    ['POST', '/api/ping'],
  ])('%s %s', async (method, url) => {
    await expectRefused(method, url, ['POST', 'PUT', 'PATCH'].includes(method) ? order : undefined);
  });

  // The WHATWG URL parser used upstream collapses %2e%2e like "..", and treats "\" as "/".
  it.each([
    '/api/market/v1/markets/..',
    '/api/market/v1/prices/../positions',
    '/api/market/v1/markets/%2e%2e',
    '/api/market/v1/markets/%2E%2E/positions',
    '/api/market/v1/markets/.%2e',
    '/api/market/v1/markets/%2e.',
    '/api/market/v1/markets/.',
    '/api/market/v1/prices/..%2f..%2fpositions',
    '/api/market/v1/prices/%2e%2e%2fpositions',
    '/api/market/v1/prices/%252e%252e%252fpositions',
    '/api/market/v1/prices/..%5cpositions',
    '/api/market/v1/prices/..\\positions',
    '/api/market/v1/prices/US100\\..\\..\\positions',
    '/api/market/v1/prices/US100%00',
    '/api/market/v1/prices/%',
    '/api/market/v1/prices/%zz',
    '/api/order/v1/confirms/%2E%2E',
    '/api/watchlist/12345/..',
    '/api/watchlist/%2e%2e',
  ])('traversal: GET %s', async (url) => {
    await expectRefused('GET', url);
  });

  it.each(['/api/watchlist/12345/%2e%2e', '/api/watchlist/12345/..'])('traversal: DELETE %s', async (url) => {
    await expectRefused('DELETE', url);
  });

  it('names the allowed methods on a 405', async () => {
    const res = await throughProxy('OPTIONS', '/api/session');
    expect(res.statusCode).toBe(405);
    expect(res.headers.allow).toBe('GET, POST, PUT');
  });

  it.each([
    ['POST', '/api/order/v1/positions'],
    ['POST', '/api/order/v1/workingorders'],
    ['PUT', '/api/order/v1/positions/DEAL-1'],
    ['PUT', '/api/order/v1/workingorders/DEAL-1'],
  ])('%s %s without a body is not forwarded unvalidated', async (method, url) => {
    const res = await throughProxy(method, url);
    expect(request).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.text).errorCode).toBe('PROXY_VALIDATION_ERROR');
  });
});
