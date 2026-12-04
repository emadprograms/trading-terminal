/**
 * Regression tests for local-api-hardening, item 1 (.planning/debug/local-api-hardening.md):
 * /api injects the owner's credentials, so only the app itself may reach it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { request } from 'undici';
import { createApiMiddleware } from '../../scripts/api-middleware';
import sessionHandler from '../../api/session';
import marketHandler from '../../api/market';
import { createMocks, upstream, corsHeaderNames } from './mocks';

vi.mock('undici', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return { ...actual, request: vi.fn() };
});

const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() } as any;

async function dispatch(headers: Record<string, string>, method = 'POST', url = '/api/session') {
  const handler = vi.fn((_req: unknown, res: any) => res.end('handled'));
  const middleware = createApiMiddleware(process.cwd(), async () => ({ default: handler }), logger);
  const { req, res } = createMocks({ method, url, headers });
  const next = vi.fn();
  await (middleware as any)(req, res, next);
  return { handler, res, next };
}

describe('/api only serves the local app', () => {
  it.each([
    'localhost:3001',
    'localhost',
    'LocalHost:3001',
    '127.0.0.1:3001',
    '127.0.0.1',
    '[::1]:3001',
    '[::1]',
  ])('serves Host %s', async (host) => {
    const { handler } = await dispatch({ host });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each([
    'evil.example',
    'evil.example:3001',
    'localhost.evil.example:3001',
    '127.0.0.1.nip.io:3001',
    'evil.localhost:3001',
    'localhost@evil.example',
    '192.168.1.20:3001',
    '0.0.0.0:3001',
    '127.0.0.2:3001',
    'localhost:3001.evil.example',
    '',
  ])('refuses Host "%s" without running a handler (DNS rebinding)', async (host) => {
    const { handler, res } = await dispatch({ host });
    expect(handler).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(corsHeaderNames(res)).toEqual([]);
  });

  it('refuses a request without a Host header', async () => {
    const { handler, res } = await dispatch({});
    expect(handler).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it.each([
    ['localhost:3001', 'http://localhost:3001'],
    ['127.0.0.1:3001', 'http://127.0.0.1:3001'],
    ['[::1]:3001', 'http://[::1]:3001'],
  ])('serves the app origin (Host %s, Origin %s)', async (host, origin) => {
    const { handler } = await dispatch({ host, origin });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each([
    'http://evil.example',
    'null',
    'http://localhost:5173',
    'http://localhost',
    'http://127.0.0.1:3001', // same server, but not the origin this page was loaded from
    'https://localhost:3001',
    'http://localhost:3001.evil.example',
    '',
  ])('refuses foreign Origin "%s"', async (origin) => {
    const { handler, res } = await dispatch({ host: 'localhost:3001', origin });
    expect(handler).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(corsHeaderNames(res)).toEqual([]);
  });

  it('grants nothing to a cross-origin preflight', async () => {
    const { handler, res } = await dispatch(
      { host: '127.0.0.1:3001', origin: 'http://evil.example' },
      'OPTIONS',
    );
    expect(handler).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(corsHeaderNames(res)).toEqual([]);
  });

  it('guards unknown /api paths too, and leaves non-/api requests alone', async () => {
    const unknown = await dispatch({ host: 'evil.example' }, 'GET', '/api/nope');
    expect(unknown.res.statusCode).toBe(403);
    const page = await dispatch({ host: 'evil.example' }, 'GET', '/index.html');
    expect(page.next).toHaveBeenCalled();
  });
});

describe('proxy responses carry no CORS grant', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CAPITAL_API_KEY', 'test-api-key');
  });
  afterEach(() => vi.unstubAllEnvs());

  const upstreamWithCors = () =>
    upstream(200, {
      'access-control-allow-origin': '*',
      'access-control-allow-credentials': 'true',
      cst: 'new-cst',
      'x-security-token': 'new-token',
    });

  it('session: none of its own, and upstream ones are stripped', async () => {
    (request as any).mockResolvedValue(upstreamWithCors());
    const { req, res } = createMocks({ method: 'POST', url: '/api/session', body: '{}' });
    await sessionHandler(req, res);
    expect(corsHeaderNames(res)).toEqual([]);
    expect(res.headers.cst).toBe('new-cst');
    expect(res.headers['x-security-token']).toBe('new-token');
  });

  it('generic proxy: none of its own, and upstream ones are stripped', async () => {
    (request as any).mockResolvedValue(upstreamWithCors());
    const { req, res } = createMocks({ url: '/api/market/v1/markets?searchTerm=gas' });
    await marketHandler(req, res);
    expect(request).toHaveBeenCalledTimes(1);
    expect(corsHeaderNames(res)).toEqual([]);
  });

  it('error responses', async () => {
    (request as any).mockRejectedValue(new Error('boom'));
    for (const [handler, url, method] of [
      [sessionHandler, '/api/session', 'POST'],
      [marketHandler, '/api/market/v1/markets', 'GET'],
    ] as const) {
      const { req, res } = createMocks({ url, method });
      await handler(req, res);
      expect(res.statusCode).toBeGreaterThanOrEqual(500);
      expect(corsHeaderNames(res)).toEqual([]);
    }
  });
});

describe('credential injection keeps working for the app', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CAPITAL_API_KEY', 'test-api-key');
    vi.stubEnv('CAPITAL_USER', undefined);
    vi.stubEnv('CAPITAL_PASSWORD', undefined);
    vi.stubEnv('VITE_CAPITAL_USER', undefined);
    vi.stubEnv('VITE_CAPITAL_PASSWORD', undefined);
    (request as any).mockResolvedValue(upstream());
  });
  afterEach(() => vi.unstubAllEnvs());

  const login = async () => {
    const { req, res } = createMocks({ method: 'POST', url: '/api/session', body: '{}' });
    await sessionHandler(req, res);
    return JSON.parse((request as any).mock.calls[0][1].body.toString());
  };

  it('fills the empty login body from CAPITAL_USER / CAPITAL_PASSWORD', async () => {
    vi.stubEnv('CAPITAL_USER', 'owner');
    vi.stubEnv('CAPITAL_PASSWORD', 'secret');
    expect(await login()).toEqual({ identifier: 'owner', password: 'secret' });
  });

  it('falls back to VITE_CAPITAL_USER / VITE_CAPITAL_PASSWORD', async () => {
    vi.stubEnv('VITE_CAPITAL_USER', 'vite-owner');
    vi.stubEnv('VITE_CAPITAL_PASSWORD', 'vite-secret');
    expect(await login()).toEqual({ identifier: 'vite-owner', password: 'vite-secret' });
  });
});
