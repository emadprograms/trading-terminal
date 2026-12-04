/**
 * Regression tests for local-api-hardening, item 5: no debug endpoint or error
 * injection in the served app, no secrets in server logs, no internal error
 * text in responses.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';
import { request } from 'undici';
import sessionHandler from '../../api/session';
import marketHandler from '../../api/market';
import accountsHandler from '../../api/accounts';
import watchlistHandler from '../../api/watchlist';
import orderHandler from '../../api/order';
import pingHandler from '../../api/ping';
import { resolveApiRoute } from '../../scripts/api-routes';
import { createMocks, upstream } from './mocks';

vi.mock('undici', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return { ...actual, request: vi.fn() };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CAPITAL_API_KEY', 'key-SECRET');
  vi.stubEnv('CAPITAL_USER', 'owner-SECRET@example.invalid');
  vi.stubEnv('CAPITAL_PASSWORD', 'password-SECRET');
  (request as any).mockImplementation(async () => upstream());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('test-only features are gone from the served app', () => {
  it('has no debug endpoint', () => {
    expect(fs.existsSync(path.join(process.cwd(), 'api/debug.ts'))).toBe(false);
    expect(resolveApiRoute('/api/debug/anything')).toBeNull();
  });

  it('ignores x-inject-error and forwards the request', async () => {
    const { req, res } = createMocks({
      url: '/api/market/v1/markets',
      headers: { 'x-inject-error': '418' },
    });
    await marketHandler(req, res);
    expect(request).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
  });
});

describe('server logs carry no request bodies, credentials or identifiers', () => {
  function captureLogs() {
    const lines: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void lines.push(format(...args)));
    }
    return () => lines.join('\n');
  }

  it.each([
    ['injected login', sessionHandler, 'POST', '/api/session', '{}'],
    ['typed login', sessionHandler, 'POST', '/api/session', '{"identifier":"typed-SECRET@x.invalid","password":"typed-SECRET"}'],
    ['malformed login', sessionHandler, 'POST', '/api/session', '{"password":"pw-SECRET"'],
    ['order', orderHandler, 'POST', '/api/order/v1/positions', '{"epic":"BODY-SECRET","direction":"BUY","size":1}'],
    ['invalid order', orderHandler, 'POST', '/api/order/v1/positions', '{"epic":"BODY-SECRET","direction":"BUY","size":-1}'],
    ['unparsable order', orderHandler, 'POST', '/api/order/v1/positions', 'BODY-SECRET{'],
    ['watchlist add', watchlistHandler, 'PUT', '/api/watchlist/1', '{"epic":"BODY-SECRET"}'],
  ])('%s', async (_name, handler, method, url, body) => {
    const logs = captureLogs();
    const { req, res } = createMocks({ method, url, body });
    await handler(req, res);
    expect(logs()).not.toContain('SECRET');
  });
});

describe('internal error details stay on the server', () => {
  const detail = 'connect ECONNREFUSED 10.1.2.3:443 /Users/internal-detail';

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  const routes = [
    ['session', sessionHandler, 'POST', '/api/session', '{}'],
    ['market', marketHandler, 'GET', '/api/market/v1/markets', undefined],
    ['accounts', accountsHandler, 'GET', '/api/accounts/v1/accounts', undefined],
    ['watchlist', watchlistHandler, 'GET', '/api/watchlist', undefined],
    ['order', orderHandler, 'DELETE', '/api/order/v1/positions/DEAL-1', undefined],
    ['ping', pingHandler, 'GET', '/api/ping', undefined],
  ] as const;

  it.each(routes)('%s: failing broker request', async (_name, handler, method, url, body) => {
    (request as any).mockRejectedValue(new Error(detail));
    const { req, res } = createMocks({ method, url, body });
    await handler(req, res);
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(res.text).not.toContain('internal-detail');
    expect(res.text).not.toContain('ECONNREFUSED');
    expect(JSON.parse(res.text).error).toBeTruthy();
    expect(console.error).toHaveBeenCalled(); // still diagnosable server-side
  });

  it.each(routes)('%s: unexpected handler crash', async (_name, handler, method, url, body) => {
    const { req, res } = createMocks({ method, url, body });
    Object.defineProperty(req, 'headers', {
      get() {
        throw new Error(detail);
      },
    });
    await handler(req, res);
    expect(res.statusCode).toBe(500);
    expect(res.text).not.toContain('internal-detail');
  });
});
