import type { BrowserContext } from '@playwright/test';
import { describe, expect, it, vi } from 'vitest';
import { BLOCKED_ERROR_CODE, blockBrokerTraffic, isGuardedUrl } from '../helpers/e2e-network-guard';

describe('isGuardedUrl', () => {
  it.each([
    'http://localhost:3001/api/order/v1/positions',
    'http://localhost:3001/api/session',
    'http://127.0.0.1:3001/api',
    'https://some-deployment.example/api/watchlist/1',
    'https://demo-api-capital.backend-capital.com/api/v1/positions',
    'https://api-capital.backend-capital.com/api/v1/session',
    'wss://api-streaming-capital.backend-capital.com/connect',
    'https://capital.com/anything',
  ])('guards %s', (url) => {
    expect(isGuardedUrl(new URL(url))).toBe(true);
  });

  it.each([
    'http://localhost:3001/',
    'http://localhost:3001/src/services/market.ts',
    'http://localhost:3001/api-docs',
    'ws://localhost:3001/?token=hmr',
    'https://capital.com.example/page',
    'https://notcapital.com/page',
  ])('leaves %s alone', (url) => {
    expect(isGuardedUrl(new URL(url))).toBe(false);
  });
});

async function install() {
  let http!: { matches: (url: URL) => boolean; handle: (route: unknown) => Promise<void> };
  let socket!: { matches: (url: URL) => boolean; handle: (ws: unknown) => void };
  const api = { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn(), head: vi.fn(), fetch: vi.fn() };
  const original = { ...api };
  const context = {
    route: async (matches: typeof http.matches, handle: typeof http.handle) => void (http = { matches, handle }),
    routeWebSocket: async (matches: typeof socket.matches, handle: typeof socket.handle) =>
      void (socket = { matches, handle }),
    request: api,
  };
  const report = vi.fn();
  await blockBrokerTraffic(context as unknown as BrowserContext, report);
  return { http, socket, api, original, report };
}

function fakeRoute(method: string, url: string) {
  return {
    request: () => ({ method: () => method, url: () => url }),
    continue: vi.fn(async () => {}),
    fulfill: vi.fn(async (_response: { status: number; body: string }) => {}),
  };
}

describe('blockBrokerTraffic', () => {
  it.each([
    ['POST', 'http://localhost:3001/api/order/v1/positions'],
    ['DELETE', 'http://localhost:3001/api/order/v1/positions/abc'],
    ['PUT', 'http://localhost:3001/api/watchlist/1'],
    ['POST', 'http://localhost:3001/api/session'],
    ['PUT', 'http://localhost:3001/api/config'],
    ['GET', 'http://localhost:3001/api/market/v1/markets'],
    ['GET', 'https://api-capital.backend-capital.com/api/config'],
  ])('answers an unmocked %s %s itself with 403', async (method, url) => {
    const { http, report } = await install();
    const route = fakeRoute(method, url);
    await http.handle(route);
    expect(route.continue).not.toHaveBeenCalled();
    const response = route.fulfill.mock.calls[0][0];
    expect(response.status).toBe(403);
    expect(JSON.parse(response.body).errorCode).toBe(BLOCKED_ERROR_CODE);
    expect(report).toHaveBeenCalledWith(`${method} ${new URL(url).pathname}`);
  });

  it('lets GET /api/config through to the app server', async () => {
    const { http } = await install();
    const route = fakeRoute('GET', 'http://localhost:3001/api/config');
    await http.handle(route);
    expect(route.continue).toHaveBeenCalled();
    expect(route.fulfill).not.toHaveBeenCalled();
  });

  it('never connects the broker WebSocket to a server', async () => {
    const { socket } = await install();
    expect(socket.matches(new URL('wss://api-streaming-capital.backend-capital.com/connect'))).toBe(true);
    expect(socket.matches(new URL('ws://localhost:3001/'))).toBe(false);
    const ws = { connectToServer: vi.fn(), close: vi.fn() };
    socket.handle(ws);
    expect(ws.connectToServer).not.toHaveBeenCalled();
  });

  it('refuses request / page.request calls, which bypass route mocks', async () => {
    const { api, original } = await install();
    for (const method of Object.keys(original) as Array<keyof typeof api>) {
      await expect((api[method] as unknown as (url: string) => Promise<unknown>)('/api/order/v1/positions')).rejects.toThrow(
        BLOCKED_ERROR_CODE,
      );
      expect(original[method]).not.toHaveBeenCalled();
    }
  });
});
