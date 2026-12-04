/**
 * Debug session order-failure-reporting #2: close / cancel / amend actions caught every error
 * and resolved, so callers reported "submitted" for failures and batches only logged them.
 * Every action now resolves with a report or rejects with what did not happen - and a caller
 * that ignores the promise (keyboard shortcuts, chart) must not cause an unhandled rejection.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toast } from 'sonner';
import { useTradeStore } from './useTradeStore';
import { usePriceStore } from './usePriceStore';
import { api } from '../services/client';
import type { Order, Position } from '../types/trade';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock('../services/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/client')>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const http = api as unknown as Record<'get' | 'post' | 'put' | 'delete', ReturnType<typeof vi.fn>>;

const res = (status: number, body?: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: () => Promise.resolve(body === undefined ? '' : JSON.stringify(body)),
});

/** dealIds / working order ids whose DELETE or PUT the broker refuses (or leaves unanswered). */
let refused: Set<string>;
let unanswered: Set<string>;
/** What the broker still lists. */
let broker: { positions: any[]; workingOrders: any[] };

const rawPos = (dealId: string, epic = 'AAPL') => ({
  position: { dealId, size: 1, direction: 'BUY', level: 100, createdDateUTC: '2026-01-01T00:00:00' },
  market: { epic },
});
const rawOrder = (dealId: string) => ({
  workingOrderData: { dealId, epic: 'AAPL', direction: 'BUY', orderSize: 1, orderLevel: 95, orderType: 'LIMIT', createdDateUTC: '2026-01-01T00:00:00' },
  marketData: { epic: 'AAPL' },
});
const pos = (dealId: string, extra: Partial<Position> = {}): Position => ({
  dealId, epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 100, timestamp: 1, ...extra,
});
const working = (dealReference: string, dealId: string): Order => ({
  dealReference, epic: 'AAPL', size: 1, type: 'LIMIT', level: 95, direction: 'BUY', status: 'WORKING',
  dealId, workingOrderId: dealId, timestamp: Date.now() - 60_000,
});

const store = () => useTradeStore.getState();
const positionIds = () => store().positions.map(p => p.dealId).sort();
const orderKeys = () => Object.keys(store().pendingOrders).sort();
const failure = (p: Promise<unknown>): Promise<any> => p.then(
  value => { throw new Error(`expected a rejection, resolved with ${JSON.stringify(value)}`); },
  error => error,
);
const idOf = (path: string) => path.split('/').pop()!;

/** Hold positions P1.. both locally and at the broker. */
function hold(...positions: Position[]) {
  useTradeStore.setState({ positions });
  broker.positions = positions.map(p => rawPos(p.dealId, p.epic));
}
function rest(...ids: string[]) {
  useTradeStore.setState({ pendingOrders: Object.fromEntries(ids.map(id => [`ref-${id}`, working(`ref-${id}`, id)])) });
  broker.workingOrders = ids.map(rawOrder);
}

const answer = async (path: string) => {
  const id = idOf(path);
  // Refused (the close fallback's counter-order is refused too): a definite failure.
  if (refused.has(id)) return res(400, { errorCode: 'error.invalid.request' });
  if (unanswered.has(id)) return res(500, { errorCode: 'error.upstream' });
  broker.positions = broker.positions.filter(p => p.position.dealId !== id);
  broker.workingOrders = broker.workingOrders.filter(o => o.workingOrderData.dealId !== id);
  return res(200, { dealReference: `ref_${id}` });
};

beforeEach(() => {
  vi.clearAllMocks();
  refused = new Set();
  unanswered = new Set();
  broker = { positions: [], workingOrders: [] };
  http.get.mockImplementation(async (path: string) => {
    if (path.startsWith('order/v1/confirms/')) return res(200, { dealStatus: 'ACCEPTED' });
    if (path.startsWith('order/v1/positions')) return res(200, { positions: broker.positions });
    if (path.startsWith('order/v1/workingorders')) return res(200, { workingOrders: broker.workingOrders });
    return res(200, { activities: [] });
  });
  http.delete.mockImplementation(answer);
  http.put.mockImplementation(answer);
  // A close counter-order is refused as well.
  http.post.mockResolvedValue(res(400, { errorCode: 'error.invalid.market' }));
  store().resetTradeState();
  usePriceStore.setState({ prices: { AAPL: { bid: 100, ask: 101, timestamp: Date.now() }, TSLA: { bid: 200, ask: 201, timestamp: Date.now() } } });
});

afterEach(() => {
  store().resetTradeState();
});

describe('flattenPosition', () => {
  it('resolves with a report when the position is closed', async () => {
    hold(pos('A1'));

    await expect(store().flattenPosition('A1')).resolves.toMatchObject({ status: 'DONE', message: 'Position closed' });
    expect(toast.success).toHaveBeenCalledWith('Position closed');
  });

  it('rejects, and toasts, when the close fails', async () => {
    hold(pos('A2'));
    refused.add('A2');

    const error = await failure(store().flattenPosition('A2'));

    expect(error.status).toBe('FAILED');
    expect(error.message).toMatch(/^Failed to close: .*error\.invalid/);
    expect(toast.error).toHaveBeenCalledWith(error.message);
    expect(positionIds()).toEqual(['A2']);
  });

  it('rejects as unknown (a warning, not "failed") when the outcome is not known', async () => {
    hold(pos('A3'));
    unanswered.add('A3');

    const error = await failure(store().flattenPosition('A3'));

    expect(error.status).toBe('UNKNOWN');
    expect(error.message).toMatch(/status unknown/i);
    expect(toast.warning).toHaveBeenCalledWith(error.message);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('leaves the presentation to the caller with notify: false', async () => {
    hold(pos('A4'), pos('A5'));
    refused.add('A4');

    await failure(store().flattenPosition('A4', { notify: false }));
    await store().flattenPosition('A5', { notify: false });

    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('does not claim success for a close another action is already doing', async () => {
    hold(pos('A6'));
    useTradeStore.setState({ closingDealIds: new Set(['A6']) });

    await expect(store().flattenPosition('A6')).resolves.toMatchObject({ status: 'NOTHING' });
    expect(http.delete).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe.each([
  ['flattenAll', () => store().flattenAll()],
  ['flattenSymbol', () => store().flattenSymbol('AAPL')],
])('%s', (_name, run) => {
  it('tries every leg, then rejects naming what is still open', async () => {
    hold(pos('B1'), pos('B2', { size: 7 }), pos('B3'));
    refused.add('B2');

    const error = await failure(run());

    expect(http.delete).toHaveBeenCalledTimes(3);
    expect(positionIds()).toEqual(['B2']);
    expect(error.status).toBe('PARTIAL');
    expect(error.message).toMatch(/Closed 2 of 3/);
    expect(error.message).toMatch(/Still open: AAPL BUY 7 \(.*error\.invalid/);
    expect(vi.mocked(toast.error).mock.calls.length + vi.mocked(toast.warning).mock.calls.length).toBe(1);
  });

  it('says which legs have an unknown status', async () => {
    hold(pos('B4'), pos('B5', { size: 3 }));
    unanswered.add('B5');

    const error = await failure(run());

    expect(error.status).toBe('UNKNOWN');
    expect(error.message).toMatch(/Status unknown: AAPL BUY 3/);
  });

  it('resolves only when every leg is closed', async () => {
    hold(pos('B6'), pos('B7'));

    await expect(run()).resolves.toMatchObject({ status: 'DONE', message: expect.stringContaining('2 position') });
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  it('does not count a leg another action owns as closed', async () => {
    hold(pos('B8'), pos('B9'));
    useTradeStore.setState({ closingDealIds: new Set(['B9']) });

    const report = await run();

    expect(report.message).toMatch(/1 position/);
    expect(report.message).toMatch(/1 .*another action/);
    expect(http.delete).toHaveBeenCalledTimes(1);
  });

  it('reports the legs it never sent when the session changes mid-batch', async () => {
    hold(pos('C1'), pos('C2'));
    http.delete.mockImplementationOnce(async (path: string) => {
      store().resetTradeState();
      return answer(path);
    });

    const error = await failure(run());

    expect(http.delete).toHaveBeenCalledTimes(1);
    expect(error.message).toMatch(/Not attempted: AAPL BUY 1/);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('has nothing to do on a flat book', async () => {
    await expect(run()).resolves.toMatchObject({ status: 'NOTHING' });
  });
});

describe('cancelWorkingOrder', () => {
  it('resolves when cancelled', async () => {
    rest('w1');

    await expect(store().cancelWorkingOrder('w1')).resolves.toMatchObject({ status: 'DONE' });
    expect(orderKeys()).toEqual([]);
  });

  it('rejects when the cancel fails', async () => {
    rest('w2');
    refused.add('w2');

    const error = await failure(store().cancelWorkingOrder('w2'));

    expect(error.message).toMatch(/^Failed to cancel order: .*error\.invalid/);
    expect(toast.error).toHaveBeenCalledWith(error.message);
    expect(orderKeys()).toEqual(['ref-w2']);
  });

  it('rejects as unknown when the outcome is not known', async () => {
    rest('w3');
    unanswered.add('w3');

    const error = await failure(store().cancelWorkingOrder('w3'));

    expect(error.status).toBe('UNKNOWN');
    expect(error.message).toMatch(/status unknown/i);
  });

  it.each([['_SL'], ['_TP']])('an attached %s pseudo-order rejects when the amendment fails', async (suffix) => {
    hold(pos('S1', { stopLevel: 90, profitLevel: 120 }));
    refused.add('S1');

    const error = await failure(store().cancelWorkingOrder(`S1${suffix}`, { notify: false }));

    expect(error.message).toMatch(/error\.invalid/);
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('cancelAllWorkingOrders', () => {
  it('tries every order, then rejects naming what is still working', async () => {
    rest('w4', 'w5', 'w6');
    refused.add('w5');

    const error = await failure(store().cancelAllWorkingOrders());

    expect(http.delete).toHaveBeenCalledTimes(3);
    expect(orderKeys()).toEqual(['ref-w5']);
    expect(error.message).toMatch(/Cancelled 2 of 3/);
    expect(error.message).toMatch(/Still working: LIMIT BUY 1 AAPL @ 95/);
    expect(vi.mocked(toast.error).mock.calls.length + vi.mocked(toast.warning).mock.calls.length).toBe(1);
  });

  it('resolves only when every order is cancelled', async () => {
    rest('w7', 'w8');

    await expect(store().cancelAllWorkingOrders()).resolves.toMatchObject({ status: 'DONE', message: expect.stringContaining('2 order') });
  });
});

describe.each([
  ['updatePositionStopLoss', 'Stop Loss', (id: string) => store().updatePositionStopLoss(id, 90)],
  ['updatePositionTakeProfit', 'Take Profit', (id: string) => store().updatePositionTakeProfit(id, 120)],
])('%s', (_name, label, run) => {
  it('resolves when updated', async () => {
    hold(pos('U1'));

    await expect(run('U1')).resolves.toMatchObject({ status: 'DONE', message: `${label} updated` });
  });

  it('rejects when refused', async () => {
    hold(pos('U2'));
    refused.add('U2');

    const error = await failure(run('U2'));

    expect(error.message).toMatch(/^Failed: .*error\.invalid/);
    expect(toast.error).toHaveBeenCalledWith(error.message);
  });

  it('says it was not sent while the previous change is still in progress', async () => {
    hold(pos('U3'));
    const first = run('U3');

    await expect(run('U3')).resolves.toMatchObject({ status: 'NOTHING' });
    await first;

    expect(http.put).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('already in progress'));
  });
});

describe('callers that ignore the promise', () => {
  it('cause no unhandled rejection, whichever action fails', async () => {
    const node = (globalThis as any).process; // no node typings in this project
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => { unhandled.push(reason); };
    node.on('unhandledRejection', listener);
    try {
      const actions: (() => unknown)[] = [
        () => store().flattenPosition('F1'),
        () => store().flattenSymbol('AAPL'),
        () => store().flattenHalfSymbol('AAPL'),
        () => store().closeClosestPosition('AAPL'),
        () => store().flattenAll(),
        () => store().cancelWorkingOrder('w9'),
        () => store().cancelAllWorkingOrders(),
        () => store().updatePositionStopLoss('F1', 90),
        () => store().updatePositionTakeProfit('F1', 120),
      ];
      refused = new Set(['F1', 'F2', 'w9']);
      for (const act of actions) {
        store().resetTradeState();
        hold(pos('F1'), pos('F2'));
        rest('w9');
        void act();
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      expect(unhandled).toEqual([]);
      expect(toast.error).toHaveBeenCalled(); // the failure is still shown
    } finally {
      node.off('unhandledRejection', listener);
    }
  }, 15_000);

  it.each([
    ['flattenHalfSymbol', () => store().flattenHalfSymbol('AAPL')],
    ['closeClosestPosition', () => store().closeClosestPosition('AAPL')],
  ])('%s (keyboard only) never rejects', async (_name, run) => {
    hold(pos('K1', { entryPrice: 110 }), pos('K2'));
    refused.add('K1');

    await expect(run()).resolves.toBeUndefined();
    expect(toast.error).toHaveBeenCalled();
  });

  it('flattenHalfSymbol sends no trim order when a leg could not be closed', async () => {
    hold(pos('K3', { entryPrice: 110 }), pos('K4', { size: 2 }));
    unanswered.add('K3');

    await store().flattenHalfSymbol('AAPL');

    expect(http.post).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/halve.*no trim order/i));
  });
});
