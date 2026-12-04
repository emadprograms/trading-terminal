/**
 * Regression tests for local-api-hardening, item 2: the server refuses LIVE
 * (real money) unless its owner set ALLOW_LIVE_TRADING=true.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { request } from 'undici';
import sessionHandler from '../../api/session';
import marketHandler from '../../api/market';
import accountsHandler from '../../api/accounts';
import watchlistHandler from '../../api/watchlist';
import orderHandler from '../../api/order';
import pingHandler from '../../api/ping';
import { createMocks, upstream } from './mocks';

vi.mock('undici', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return { ...actual, request: vi.fn() };
});

const marketOrder = JSON.stringify({ epic: 'AAPL', direction: 'BUY', size: 1 });

const calls = [
  ['login', sessionHandler, 'POST', '/api/session', '{}'],
  ['account switch', sessionHandler, 'PUT', '/api/session', '{"accountId":"1"}'],
  ['market data', marketHandler, 'GET', '/api/market/v1/prices/AAPL', undefined],
  ['accounts', accountsHandler, 'GET', '/api/accounts/v1/accounts', undefined],
  ['watchlists', watchlistHandler, 'GET', '/api/watchlist', undefined],
  ['place order', orderHandler, 'POST', '/api/order/v1/positions', marketOrder],
  ['close position', orderHandler, 'DELETE', '/api/order/v1/positions/DEAL-1', undefined],
  ['ping', pingHandler, 'GET', '/api/ping', undefined],
  ['active account', sessionHandler, 'GET', '/api/session', undefined],
] as const;

describe('LIVE trading needs ALLOW_LIVE_TRADING=true', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CAPITAL_API_KEY', 'test-api-key');
    vi.stubEnv('CAPITAL_API_KEY_LIVE', 'live-api-key');
    vi.stubEnv('ALLOW_LIVE_TRADING', undefined);
    (request as any).mockImplementation(async () => upstream());
  });
  afterEach(() => vi.unstubAllEnvs());

  const run = async (call: (typeof calls)[number], environment: string) => {
    const [, handler, method, url, body] = call;
    const { req, res } = createMocks({ method, url, body, headers: { 'x-environment': environment } });
    await handler(req, res);
    return res;
  };

  it.each(calls)('refuses LIVE %s when the flag is unset', async (...call) => {
    const res = await run(call, 'LIVE');
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.text).errorCode).toBe('PROXY_LIVE_TRADING_DISABLED');
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['live', 'Live'])('is not fooled by the header spelling "%s"', async (environment) => {
    const res = await run(calls[0], environment);
    expect(res.statusCode).toBe(403);
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['', 'false', '0', '1', 'yes'])('stays refused with ALLOW_LIVE_TRADING="%s"', async (value) => {
    vi.stubEnv('ALLOW_LIVE_TRADING', value);
    const res = await run(calls[5], 'LIVE');
    expect(res.statusCode).toBe(403);
    expect(request).not.toHaveBeenCalled();
  });

  it.each(calls)('allows LIVE %s once the flag is true', async (...call) => {
    vi.stubEnv('ALLOW_LIVE_TRADING', 'true');
    const res = await run(call, 'LIVE');
    expect(res.statusCode).toBe(200);
    expect((request as any).mock.calls[0][0]).toMatch(/^https:\/\/api-capital\.backend-capital\.com\//);
    expect((request as any).mock.calls[0][1].headers['X-CAP-API-KEY']).toBe('live-api-key');
  });

  it.each(calls)('never needs the flag for DEMO %s', async (...call) => {
    const res = await run(call, 'DEMO');
    expect(res.statusCode).toBe(200);
    expect((request as any).mock.calls[0][0]).toMatch(/^https:\/\/demo-api-capital\.backend-capital\.com\//);
  });
});
