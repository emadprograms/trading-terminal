import { describe, it, expect } from 'vitest';
import { isApiPath, resolveApiRoute } from './api-routes';

describe('resolveApiRoute', () => {
  it.each([
    ['/api/ping', 'api/ping.ts'],
    ['/api/ping?_t=123', 'api/ping.ts'],
    ['/api/session', 'api/session.ts'],
    ['/api/config', 'api/config.ts'],
    ['/api/watchlist', 'api/watchlist.ts'],
  ])('maps exact route %s -> %s', (url, file) => {
    expect(resolveApiRoute(url)).toBe(file);
  });

  it.each([
    ['/api/session/v1/session', 'api/session.ts'],
    ['/api/market/v1/prices/US100?resolution=MINUTE&max=10', 'api/market.ts'],
    ['/api/order/v1/positions/DEAL-1', 'api/order.ts'],
    ['/api/accounts/v1/accounts', 'api/accounts.ts'],
    ['/api/watchlist/123/AAPL', 'api/watchlist.ts'],
    ['/api/watchlist/', 'api/watchlist.ts'],
  ])('maps sub-path route %s -> %s', (url, file) => {
    expect(resolveApiRoute(url)).toBe(file);
  });

  it.each([
    '/api/_utils',
    '/api/_utils.ts',
    '/api/%5Futils',
    '/api/order.test',
    '/api/order.test.ts',
    '/api/ping.ts',
    '/api/PING',
    '/api/..',
    '/api/../vite.config',
    '/api/ping/extra',
    '/api/config/extra',
    '/api/debug/anything',
    '/api/unknown/sub',
    '/api',
    '/api/',
    '/apiping',
    '/src/main.tsx',
    '/',
  ])('rejects %s', (url) => {
    expect(resolveApiRoute(url)).toBeNull();
  });
});

describe('isApiPath', () => {
  it('matches the /api namespace only', () => {
    expect(isApiPath('/api')).toBe(true);
    expect(isApiPath('/api/')).toBe(true);
    expect(isApiPath('/api/ping?x=1')).toBe(true);
    expect(isApiPath('/api?x=1')).toBe(true);
    expect(isApiPath('/apiping')).toBe(false);
    expect(isApiPath('/src/api/client.ts')).toBe(false);
    expect(isApiPath('/')).toBe(false);
  });
});
