/**
 * Regression tests for local-api-hardening, item 4: keep-alive reaches the
 * broker's ping endpoint, and the client gets a real answer about LIVE.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { request } from 'undici';
import pingHandler from '../../api/ping';
import { resolveApiRoute } from '../../scripts/api-routes';
import { createApiMiddleware } from '../../scripts/api-middleware';
import { createMocks, upstream } from './mocks';

vi.mock('undici', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return { ...actual, request: vi.fn() };
});

describe('session keep-alive', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CAPITAL_API_KEY', 'test-api-key');
    (request as any).mockResolvedValue(upstream(200, {}, { status: 'OK' }));
  });
  afterEach(() => vi.unstubAllEnvs());

  it('pings /api/v1/ping with the session tokens', async () => {
    const { req, res } = createMocks({
      url: '/api/ping?_t=123',
      headers: { cst: 'c', 'x-security-token': 't' },
    });
    await pingHandler(req, res);

    expect(request).toHaveBeenCalledWith(
      'https://demo-api-capital.backend-capital.com/api/v1/ping',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ CST: 'c', 'X-SECURITY-TOKEN': 't' }),
      }),
    );
    expect(res.statusCode).toBe(200);
  });
});

describe('GET /api/config', () => {
  afterEach(() => vi.unstubAllEnvs());

  async function getConfig(method = 'GET') {
    const route = resolveApiRoute('/api/config');
    expect(route).toBe('api/config.ts');
    expect(fs.existsSync(path.join(process.cwd(), route!))).toBe(true);

    const middleware = createApiMiddleware(
      process.cwd(),
      () => import('../../api/config'),
      { error: vi.fn(), warn: vi.fn() } as any,
    );
    const { req, res } = createMocks({ method, url: '/api/config', headers: { host: '127.0.0.1:3001' } });
    await (middleware as any)(req, res, vi.fn());
    return res;
  }

  it.each([
    [undefined, false],
    ['false', false],
    ['true', true],
  ])('ALLOW_LIVE_TRADING=%s -> liveTradingAllowed %s', async (value, allowed) => {
    vi.stubEnv('ALLOW_LIVE_TRADING', value);
    const res = await getConfig();
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ liveTradingAllowed: allowed });
  });

  it('is read-only', async () => {
    const res = await getConfig('POST');
    expect(res.statusCode).toBe(405);
  });
});
