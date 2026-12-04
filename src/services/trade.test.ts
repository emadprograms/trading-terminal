import { describe, it, expect, beforeEach, vi } from 'vitest';
import { tradeApi } from './trade';
import { api } from './client';

vi.mock('./client', () => ({
  api: {
    post: vi.fn(),
    get: vi.fn(),
  },
}));

describe('tradeApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('placeMarketOrder should call POST /positions and return dealReference', async () => {
    const mockResponse = { dealReference: 'DR12345' };
    (api.post as any).mockImplementation(() => ({
      json: () => Promise.resolve(mockResponse),
      text: () => Promise.resolve(JSON.stringify(mockResponse)),
      ok: true,
    }));

    const params = { epic: 'AAPL', size: 1, direction: 'BUY' };
    const result = await tradeApi.placeMarketOrder(params as any);

    expect(api.post).toHaveBeenCalledWith('order/v1/positions', expect.objectContaining({ json: params }));
    expect(result).toBe('DR12345');
  });

  it('placeLimitOrder should call POST /workingorders and return dealReference', async () => {
    const mockResponse = { dealReference: 'DR67890' };
    (api.post as any).mockImplementation(() => ({
      json: () => Promise.resolve(mockResponse),
      text: () => Promise.resolve(JSON.stringify(mockResponse)),
      ok: true,
    }));

    const params = { epic: 'AAPL', size: 1, direction: 'BUY', level: 150.0 };
    const result = await tradeApi.placeLimitOrder(params as any);

    expect(api.post).toHaveBeenCalledWith('order/v1/workingorders', expect.objectContaining({ json: params }));
    expect(result).toBe('DR67890');
  });

  it('getConfirmation should call GET /confirms/{dealReference}', async () => {
    const mockResponse = { status: 'ACCEPTED', dealId: 'D123' };
    (api.get as any).mockImplementation(() => ({
      json: () => Promise.resolve(mockResponse),
      text: () => Promise.resolve(JSON.stringify(mockResponse)),
      ok: true,
    }));

    const dealReference = 'DR12345';
    const result = await tradeApi.getConfirmation(dealReference);

    expect(api.get).toHaveBeenCalledWith(`order/v1/confirms/${dealReference}`, expect.objectContaining({ throwHttpErrors: false }));
    expect(result).toEqual(mockResponse);
  });

  it('should throw human-readable error on 400/401 responses', async () => {
    (api.post as any).mockImplementation(() => {
      return Promise.resolve({
        ok: false,
        status: 400,
        text: () => Promise.resolve(JSON.stringify({ 
          errorCode: 'PROXY_VALIDATION_ERROR', 
          developerMessage: 'Invalid parameters' 
        }))
      });
    });

    await expect(tradeApi.placeMarketOrder({ epic: 'AAPL', size: 1, direction: 'BUY' } as any)).rejects.toThrow('Proxy Validation Error: Invalid parameters');
  });
});

// Snapshot reads must never turn a failure into an empty list: callers treat
// the result as the authoritative account state (an empty list means "flat").
describe('tradeApi snapshot reads propagate failures (position-sync-integrity)', () => {
  const respond = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(typeof body === 'string' ? body : JSON.stringify(body)),
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fetchPositions resolves the positions array on success', async () => {
    const positions = [{ position: { dealId: 'D1' }, market: { epic: 'AAPL' } }];
    (api.get as any).mockResolvedValue(respond(200, { positions }));
    await expect(tradeApi.fetchPositions()).resolves.toEqual(positions);
  });

  it('fetchPositions resolves [] only when the broker says the account is flat', async () => {
    (api.get as any).mockResolvedValue(respond(200, { positions: [] }));
    await expect(tradeApi.fetchPositions()).resolves.toEqual([]);
  });

  it.each([429, 500, 503, 401])('fetchPositions rejects on HTTP %i instead of returning []', async (status) => {
    (api.get as any).mockResolvedValue(respond(status, { errorCode: `error.http.${status}` }));
    await expect(tradeApi.fetchPositions()).rejects.toThrow();
  });

  it('fetchPositions rejects on a network error / timeout', async () => {
    (api.get as any).mockRejectedValue(new Error('TimeoutError: Request timed out'));
    await expect(tradeApi.fetchPositions()).rejects.toThrow();
  });

  it('fetchPositions rejects when a 200 body has no positions array (proxy page, empty body)', async () => {
    (api.get as any).mockResolvedValue(respond(200, '<html>gateway</html>'));
    await expect(tradeApi.fetchPositions()).rejects.toThrow(/positions/i);
    (api.get as any).mockResolvedValue(respond(200, {}));
    await expect(tradeApi.fetchPositions()).rejects.toThrow(/positions/i);
  });

  it('fetchWorkingOrders resolves the workingOrders array on success', async () => {
    const workingOrders = [{ workingOrderData: { dealId: 'W1', orderType: 'STOP' } }];
    (api.get as any).mockResolvedValue(respond(200, { workingOrders }));
    await expect(tradeApi.fetchWorkingOrders()).resolves.toEqual(workingOrders);
  });

  it.each([429, 500])('fetchWorkingOrders rejects on HTTP %i instead of returning []', async (status) => {
    (api.get as any).mockResolvedValue(respond(status, { errorCode: 'error.too-many.requests' }));
    await expect(tradeApi.fetchWorkingOrders()).rejects.toThrow();
  });

  it('fetchWorkingOrders rejects when a 200 body has no workingOrders array', async () => {
    (api.get as any).mockResolvedValue(respond(200, {}));
    await expect(tradeApi.fetchWorkingOrders()).rejects.toThrow(/workingOrders/i);
  });

  it('fetchActivityHistoryRange rejects on HTTP error instead of returning []', async () => {
    (api.get as any).mockResolvedValue(respond(500, { errorCode: 'error.internal' }));
    await expect(tradeApi.fetchActivityHistoryRange('2024-01-01T00:00:00', '2024-01-02T00:00:00')).rejects.toThrow();
  });
});
