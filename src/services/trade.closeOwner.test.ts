/**
 * Debug session order-failure-reporting #1 (safety): a close belongs to the account/environment it
 * was started on. If requests are routed elsewhere by the time the DELETE fails, nothing read
 * afterwards describes that deal, and a counter-order would open a position on the other account.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { tradeApi } from './trade';
import { api } from './client';
import { useSessionStore } from '../store/useSessionStore';

vi.mock('./client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }));

const http = api as unknown as Record<'get' | 'post' | 'put' | 'delete', ReturnType<typeof vi.fn>>;

const res = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: () => Promise.resolve(JSON.stringify(body)),
});

const listing = (dealId: string) => res(200, {
  positions: [{ position: { dealId, size: 2, direction: 'BUY', level: 100 }, market: { epic: 'AAPL' } }],
});

describe('tradeApi.closePosition when the account changes under it', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({ environment: 'DEMO', selectedAccountId: 'ACC-1' });
    http.delete.mockResolvedValue(res(400, { errorCode: 'error.invalid.request' }));
    http.post.mockResolvedValue(res(200, { dealReference: 'o_counter' }));
  });

  it.each([
    ['another account', 'OWN-1', { selectedAccountId: 'ACC-2' }],
    ['another environment', 'OWN-2', { environment: 'LIVE' as const }],
    ['an unknown account', 'OWN-3', { selectedAccountId: null }],
  ])('switched to %s during the re-verification: no counter-order', async (_name, dealId, change) => {
    http.get.mockImplementation(async () => {
      useSessionStore.setState(change);
      return listing(dealId);
    });

    await expect(tradeApi.closePosition(dealId)).rejects.toThrow(/account or environment changed.*No counter-order/i);

    expect(http.post).not.toHaveBeenCalled();
  });

  it('switched while the DELETE was out: an empty list from the other account is not "already closed"', async () => {
    http.delete.mockImplementation(async () => {
      useSessionStore.setState({ selectedAccountId: 'ACC-2' });
      return res(400, { errorCode: 'error.invalid.request' });
    });
    http.get.mockResolvedValue(res(200, { positions: [] }));

    await expect(tradeApi.closePosition('OWN-4')).rejects.toThrow(/account or environment changed/i);
    expect(http.post).not.toHaveBeenCalled();
  });

  it('same account throughout: the fallback still works', async () => {
    http.get.mockResolvedValue(listing('OWN-5'));

    await expect(tradeApi.closePosition('OWN-5')).resolves.toMatchObject({ usedFallback: true, dealReference: 'o_counter' });
    expect(http.post).toHaveBeenCalledTimes(1);
  });
});
