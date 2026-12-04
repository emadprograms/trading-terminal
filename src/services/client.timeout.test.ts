import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as client from './client';

const { api } = client;

// A fetch that never answers: lets us observe exactly when ky's timeout fires.
const hangingFetch = () => new Promise<Response>(() => {});

const settleState = (promise: Promise<unknown>) => {
  const state = { settled: false, error: undefined as unknown };
  promise.then(
    () => { state.settled = true; },
    (error) => { state.settled = true; state.error = error; },
  );
  return state;
};

describe('API client timeouts (#13)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('does not abandon an order POST after the 10s default timeout', async () => {
    const state = settleState(
      api.post('order/v1/positions', {
        json: { epic: 'AAPL', direction: 'BUY', size: 1 },
        fetch: hangingFetch,
      } as any),
    );

    await vi.advanceTimersByTimeAsync(10_500);

    expect(state.settled).toBe(false);
  });

  it('still times out an order POST eventually (ORDER_REQUEST_TIMEOUT_MS)', async () => {
    const timeoutMs = (client as any).ORDER_REQUEST_TIMEOUT_MS as number;
    expect(timeoutMs).toBeGreaterThanOrEqual(30_000);

    const state = settleState(
      api.post('order/v1/workingorders', {
        json: { epic: 'AAPL', direction: 'BUY', size: 1, level: 90, type: 'LIMIT' },
        fetch: hangingFetch,
      } as any),
    );

    await vi.advanceTimersByTimeAsync(timeoutMs + 500);

    expect(state.settled).toBe(true);
    expect((state.error as Error)?.name).toBe('TimeoutError');
  });

  it('keeps the 10s timeout for idempotent GETs', async () => {
    const state = settleState(api.get('order/v1/positions', { fetch: hangingFetch } as any));

    await vi.advanceTimersByTimeAsync(10_500);

    expect(state.settled).toBe(true);
    expect((state.error as Error)?.name).toBe('TimeoutError');
  });

  it('respects an explicit per-request timeout on a POST', async () => {
    const state = settleState(
      api.post('order/v1/positions', { timeout: 1_000, fetch: hangingFetch } as any),
    );

    await vi.advanceTimersByTimeAsync(1_500);

    expect(state.settled).toBe(true);
    expect((state.error as Error)?.name).toBe('TimeoutError');
  });

  it('classifies timeouts and network failures as an unknown outcome, but not broker rejections', () => {
    const isOutcomeUnknownError = (client as any).isOutcomeUnknownError as (e: unknown) => boolean;
    expect(typeof isOutcomeUnknownError).toBe('function');

    // Messages as they come out of trade.ts fetchTradeApi (sanitized ky errors)
    expect(isOutcomeUnknownError(new Error('Request timed out: POST [INTERNAL_URL]'))).toBe(true);
    expect(isOutcomeUnknownError(new Error('Request failed due to a network error: POST [INTERNAL_URL]'))).toBe(true);
    expect(isOutcomeUnknownError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isOutcomeUnknownError(new Error('HTTP 504'))).toBe(true);

    expect(isOutcomeUnknownError(new Error('Capital.com Rejection: error.invalid.size.minvalue: 0.1'))).toBe(false);
    expect(isOutcomeUnknownError(new Error('API response missing dealReference'))).toBe(false);
  });
});
