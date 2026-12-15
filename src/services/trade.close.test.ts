import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { tradeApi, RATE_LIMITED_RETRY_DELAYS_MS } from './trade';
import { api } from './client';

/**
 * Regression tests for "closing a position sometimes opens a reverse position".
 *
 * Invariant under test: a close must NEVER be able to open an opposite position.
 * The counter-order fallback in closePosition may only fire when the DELETE was
 * definitively rejected AND a fresh positions fetch confirms the position is still
 * open; it must then use the CONFIRMED live size/direction, never the caller's
 * (possibly stale) snapshot.
 */

vi.mock('./client', () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

const mockApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
};

function httpResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
  };
}

function livePositions(list: Array<{ dealId: string; epic: string; size: number; direction: 'BUY' | 'SELL' }>) {
  return {
    positions: list.map((p) => ({
      position: { dealId: p.dealId, size: p.size, direction: p.direction, level: 100 },
      market: { epic: p.epic },
    })),
  };
}

/** Route GET calls: positions list returns `positionsBody` (or a failure). */
function mockPositionsGet(positionsBody: unknown, status = 200) {
  mockApi.get.mockImplementation((path: string) => {
    if (path.startsWith('order/v1/positions')) {
      return Promise.resolve(httpResponse(status, positionsBody));
    }
    return Promise.resolve(httpResponse(200, {}));
  });
}

const LONG_10 = { dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY' as const, entryPrice: 100, timestamp: 0 };

/** Every POST to order/v1/positions is a NEW market order (i.e. a potential reversal). */
function counterOrderCalls() {
  return mockApi.post.mock.calls.filter(([path]) => String(path).startsWith('order/v1/positions'));
}

describe('tradeApi.closePosition - never opens a reverse position', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.post.mockResolvedValue(httpResponse(200, { dealReference: 'COUNTER-REF' }));
  });

  it('DELETE success -> no counter-order (baseline)', async () => {
    mockApi.delete.mockResolvedValue(httpResponse(200, { dealReference: 'CLOSE-REF' }));

    const result = await tradeApi.closePosition('DEAL-1', LONG_10);

    expect(result.usedFallback).toBe(false);
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('DELETE 404 (ghost position already closed, e.g. by SL/TP or a prior close) -> no counter-order', async () => {
    mockApi.delete.mockResolvedValue(httpResponse(404, { errorCode: 'error.not-found.dealId' }));
    mockPositionsGet(livePositions([]));

    await tradeApi.closePosition('DEAL-1', LONG_10).catch(() => undefined);

    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('DELETE 404 is treated as already closed even if a lagging positions list still shows the deal', async () => {
    // e.g. a stale sync / late duplicate confirmation resurrected the deal; the broker says it is gone.
    mockApi.delete.mockResolvedValue(httpResponse(404, { errorCode: 'error.not-found.dealId' }));
    mockPositionsGet(livePositions([{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY' }]));

    const result = await tradeApi.closePosition('DEAL-1', LONG_10);

    expect(result).toEqual({ dealReference: 'DEAL-1', usedFallback: false, alreadyClosed: true });
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('DELETE "not found" without a 404 status (e.g. 400 error.not-found.dealId) -> already closed, no counter-order', async () => {
    mockApi.delete.mockResolvedValue(httpResponse(400, { errorCode: 'error.not-found.dealId' }));
    mockPositionsGet(livePositions([{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY' }]));

    const result = await tradeApi.closePosition('DEAL-1', LONG_10);

    expect(result.alreadyClosed).toBe(true);
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('DELETE times out but the close executed server-side (position gone) -> resolves as closed, no counter-order', async () => {
    mockApi.delete.mockRejectedValue(new Error('Request timed out'));
    mockPositionsGet(livePositions([]));

    const result = await tradeApi.closePosition('DEAL-1', LONG_10);

    expect(result.usedFallback).toBe(false);
    expect(result.alreadyClosed).toBe(true);
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('DELETE 502 gateway error but position gone -> resolves as closed, no counter-order', async () => {
    mockApi.delete.mockResolvedValue(httpResponse(502, { error: 'Proxy Error', message: 'socket hang up' }));
    mockPositionsGet(livePositions([]));

    const result = await tradeApi.closePosition('DEAL-1', LONG_10);

    expect(result.alreadyClosed).toBe(true);
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('DELETE outcome unknown (timeout) and position still listed -> rejects WITHOUT a counter-order (close may still be in flight)', async () => {
    mockApi.delete.mockRejectedValue(new Error('Request timed out'));
    mockPositionsGet(livePositions([{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY' }]));

    await expect(tradeApi.closePosition('DEAL-1', LONG_10)).rejects.toThrow();
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('network failure whose text contains "NOTFOUND" (DNS) is NOT mistaken for a broker not-found: position still listed -> rejects, no order', async () => {
    mockApi.delete.mockRejectedValue(new Error('getaddrinfo ENOTFOUND api-capital.backend-capital.com'));
    mockPositionsGet(livePositions([{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'BUY' }]));

    await expect(tradeApi.closePosition('DEAL-1', LONG_10)).rejects.toThrow(/still listed as open/);
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('DELETE rejected and the positions re-fetch fails -> rejects WITHOUT a counter-order (state unverifiable)', async () => {
    mockApi.delete.mockResolvedValue(httpResponse(400, { errorCode: 'error.invalid.request' }));
    mockPositionsGet({ errorCode: 'error.service.unavailable' }, 503);

    await expect(tradeApi.closePosition('DEAL-1', LONG_10)).rejects.toThrow();
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('DELETE definitively rejected and position confirmed open -> counter-order uses the CONFIRMED live size, not the stale local size', async () => {
    mockApi.delete.mockResolvedValue(httpResponse(400, { errorCode: 'error.invalid.request' }));
    // Local snapshot says 10, broker says only 6 remain (partial close happened elsewhere).
    mockPositionsGet(livePositions([{ dealId: 'DEAL-1', epic: 'AAPL', size: 6, direction: 'BUY' }]));

    const result = await tradeApi.closePosition('DEAL-1', LONG_10);

    expect(result.usedFallback).toBe(true);
    const calls = counterOrderCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0][1].json).toEqual({ epic: 'AAPL', size: 6, direction: 'SELL' });
  });

  it('DELETE definitively rejected, position confirmed open, no local snapshot -> counter-order built from live data', async () => {
    mockApi.delete.mockResolvedValue(httpResponse(400, { errorCode: 'error.invalid.request' }));
    mockPositionsGet(livePositions([{ dealId: 'DEAL-1', epic: 'AAPL', size: 10, direction: 'SELL' }]));

    await tradeApi.closePosition('DEAL-1');

    const calls = counterOrderCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0][1].json).toEqual({ epic: 'AAPL', size: 10, direction: 'BUY' });
  });

  it('concurrent closes of the same dealId (click + keyboard shortcut) send ONE DELETE and never a counter-order', async () => {
    let resolveDelete: (v: unknown) => void = () => {};
    mockApi.delete.mockImplementationOnce(() => new Promise((r) => { resolveDelete = r; }));
    // If a second DELETE did go out it would hit the already-closed deal.
    mockApi.delete.mockResolvedValue(httpResponse(404, { errorCode: 'error.not-found.dealId' }));
    mockPositionsGet(livePositions([]));

    const first = tradeApi.closePosition('DEAL-1', LONG_10);
    const second = tradeApi.closePosition('DEAL-1', LONG_10);
    resolveDelete(httpResponse(200, { dealReference: 'CLOSE-REF' }));

    await Promise.allSettled([first, second]);

    expect(mockApi.delete).toHaveBeenCalledTimes(1);
    expect(counterOrderCalls()).toHaveLength(0);
  });
});

describe('tradeApi - HTTP 429 (Capital.com request limit)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockApi.post.mockResolvedValue(httpResponse(200, { dealReference: 'COUNTER-REF' }));
    mockPositionsGet(livePositions([LONG_10]));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const tooMany = () => httpResponse(429, { errorCode: 'error.too-many.requests' });

  it('a rate-limited close is re-sent after backing off and then succeeds, with no counter-order', async () => {
    mockApi.delete
      .mockResolvedValueOnce(tooMany())
      .mockResolvedValueOnce(httpResponse(200, { dealReference: 'CLOSE-REF' }));

    const closing = tradeApi.closePosition('DEAL-1', LONG_10);
    await vi.advanceTimersByTimeAsync(RATE_LIMITED_RETRY_DELAYS_MS[0]);
    const result = await closing;

    expect(mockApi.delete).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ dealReference: 'CLOSE-REF', usedFallback: false });
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('a close still rate-limited after every retry fails clearly and NEVER sends a counter-order', async () => {
    mockApi.delete.mockResolvedValue(tooMany());

    const closing = tradeApi.closePosition('DEAL-1', LONG_10);
    const failure = expect(closing).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/request limit.*no counter-order/) });
    await vi.advanceTimersByTimeAsync(10_000);
    await failure;

    expect(mockApi.delete).toHaveBeenCalledTimes(RATE_LIMITED_RETRY_DELAYS_MS.length + 1);
    expect(counterOrderCalls()).toHaveLength(0);
  });

  it('a rate-limited NEW order is reported, never re-sent automatically', async () => {
    mockApi.post.mockResolvedValue(tooMany());

    await expect(tradeApi.placeMarketOrder({ epic: 'AAPL', size: 1, direction: 'BUY' })).rejects.toMatchObject({ status: 429 });
    expect(mockApi.post).toHaveBeenCalledTimes(1);
  });
});
