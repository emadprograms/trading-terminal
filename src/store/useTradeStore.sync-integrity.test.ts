import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  useTradeStore,
  markRecentlyClosed,
  RECENTLY_CLOSED_TTL_MS,
  MAX_TERMINAL_ORDERS,
  TERMINAL_ORDER_TTL_MS,
} from './useTradeStore';
import { resetTradeSyncState } from './tradeSync';
import { tradeApi } from '../services/trade';
import { processNetting } from '../utils/nettingEngine';
import type { Execution, Order, Position } from '../types/trade';

vi.mock('../services/trade', () => ({
  tradeApi: {
    fetchPositions: vi.fn(),
    fetchWorkingOrders: vi.fn(),
    fetchActivityHistoryRange: vi.fn(),
    getConfirmation: vi.fn(),
  },
}));

vi.mock('./usePriceStore', () => ({
  usePriceStore: { getState: () => ({ prices: { AAPL: { bid: 90, ask: 91 } } }) },
}));

const api = tradeApi as unknown as Record<string, ReturnType<typeof vi.fn>>;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const pos = (dealId: string, extra: Partial<Position> = {}): Position => ({
  dealId, epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 100, timestamp: 1723469400000, ...extra,
});

const rawPos = (dealId: string, extra: Record<string, unknown> = {}) => ({
  position: {
    dealId, size: 1, direction: 'BUY', level: 100,
    createdDate: '2024-08-12T16:30:00.000', createdDateUTC: '2024-08-12T13:30:00.000', ...extra,
  },
  market: { epic: 'AAPL' },
});

// Shape taken from Capital.com's documented GET /workingorders response.
const rawWorkingOrder = (dealId: string, extra: Record<string, unknown> = {}) => ({
  workingOrderData: {
    dealId, direction: 'BUY', epic: 'AAPL', orderSize: 1, orderLevel: 80, orderType: 'LIMIT',
    createdDate: '2024-08-12T16:30:00.000', createdDateUTC: '2024-08-12T13:30:00.000', ...extra,
  },
  marketData: { epic: 'AAPL' },
});

const order = (dealReference: string, extra: Partial<Order> = {}): Order => ({
  dealReference, epic: 'AAPL', size: 1, type: 'MARKET', direction: 'BUY', status: 'PENDING',
  timestamp: Date.now(), ...extra,
});

const reset = () => {
  vi.resetAllMocks();
  resetTradeSyncState(); // recently closed deals, snapshot ordering and history coverage
  useTradeStore.setState({
    positions: [], pendingOrders: {}, executions: [], watchdogTimers: {},
    closingDealIds: new Set(), executingOperations: new Set(), confirmationBuffer: {},
  });
};

// ---------------------------------------------------------------------------
// #3 / #9a: no fabricated EXIT fills from snapshot diffs
// ---------------------------------------------------------------------------
describe('syncPositions never invents exit fills (#3, #9a)', () => {
  beforeEach(reset);

  it('a position missing from a successful snapshot is removed WITHOUT creating an EXIT execution', async () => {
    useTradeStore.setState({ positions: [pos('P1')] });
    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockResolvedValue([]);

    await useTradeStore.getState().syncPositions();

    const s = useTradeStore.getState();
    expect(s.positions).toEqual([]);
    expect(s.executions).toEqual([]);
  });

  it('a position rehydrated from storage that closed while the app was shut produces no phantom EXIT', async () => {
    localStorage.setItem('trade-storage', JSON.stringify({
      state: { positions: [pos('P-STALE')], pendingOrders: {} },
      version: 0,
    }));
    await useTradeStore.persist.rehydrate();
    expect(useTradeStore.getState().positions.map(p => p.dealId)).toEqual(['P-STALE']);

    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockResolvedValue([]);
    await useTradeStore.getState().syncPositions();

    const s = useTradeStore.getState();
    expect(s.positions).toEqual([]);
    expect(s.executions).toEqual([]);
    localStorage.clear();
  });

  it('a rejected fetch leaves positions, orders and executions untouched', async () => {
    const before = { positions: [pos('P1')], pendingOrders: { R1: order('R1', { timestamp: 0 }) } };
    useTradeStore.setState(before);
    api.fetchPositions.mockRejectedValue(new Error('HTTP 429'));
    api.fetchWorkingOrders.mockResolvedValue([]);

    await expect(useTradeStore.getState().syncPositions()).resolves.toBeUndefined();

    const s = useTradeStore.getState();
    expect(s.positions).toEqual(before.positions);
    expect(s.pendingOrders).toEqual(before.pendingOrders);
    expect(s.executions).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// #4: ordering / lost updates between concurrent syncs and local mutations
// ---------------------------------------------------------------------------
describe('syncPositions ordering and merge (#4)', () => {
  beforeEach(reset);
  afterEach(() => { vi.useRealTimers(); });

  it('a stale snapshot does not resurrect a position closed locally while the request was in flight', async () => {
    useTradeStore.setState({ positions: [pos('P1')] });
    const d = deferred<any[]>();
    api.fetchPositions.mockReturnValueOnce(d.promise);
    api.fetchWorkingOrders.mockResolvedValue([]);

    const sync = useTradeStore.getState().syncPositions();
    useTradeStore.getState().removePosition('P1'); // flatten succeeded mid-request
    d.resolve([rawPos('P1')]); // snapshot taken before the close
    await sync;

    expect(useTradeStore.getState().positions.map(p => p.dealId)).not.toContain('P1');
  });

  it('a stale snapshot does not erase a position added by a confirmation while the request was in flight', async () => {
    const d = deferred<any[]>();
    api.fetchPositions.mockReturnValueOnce(d.promise);
    api.fetchWorkingOrders.mockResolvedValue([]);

    const sync = useTradeStore.getState().syncPositions();
    useTradeStore.getState().addPosition(pos('P2')); // handleConfirmation -> addPosition
    d.resolve([]);
    await sync;

    expect(useTradeStore.getState().positions.map(p => p.dealId)).toEqual(['P2']);
  });

  it('an older response arriving after a newer one is dropped', async () => {
    useTradeStore.setState({ positions: [pos('P1', { stopLevel: 90 })] });
    const older = deferred<any[]>();
    const newer = deferred<any[]>();
    api.fetchPositions.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    api.fetchWorkingOrders.mockResolvedValue([]);

    const a = useTradeStore.getState().syncPositions();
    const b = useTradeStore.getState().syncPositions();
    newer.resolve([rawPos('P1', { stopLevel: 95 })]);
    await b;
    older.resolve([rawPos('P1', { stopLevel: 90 }), rawPos('P9')]);
    await a;

    const s = useTradeStore.getState();
    expect(s.positions.map(p => p.dealId)).toEqual(['P1']);
    expect(s.positions[0].stopLevel).toBe(95);
  });

  it('server snapshot replaces unchanged local positions (fresh SL/TP from the broker)', async () => {
    useTradeStore.setState({ positions: [pos('P1', { stopLevel: 90 })] });
    api.fetchPositions.mockResolvedValue([rawPos('P1', { stopLevel: 85, profitLevel: 130 })]);
    api.fetchWorkingOrders.mockResolvedValue([]);

    await useTradeStore.getState().syncPositions();

    expect(useTradeStore.getState().positions[0]).toMatchObject({ dealId: 'P1', stopLevel: 85, profitLevel: 130 });
  });

  it('markRecentlyClosed suppresses a dealId for RECENTLY_CLOSED_TTL_MS, then the broker is trusted again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2024-08-12T14:00:00Z'));
    markRecentlyClosed('P1');
    api.fetchPositions.mockResolvedValue([rawPos('P1')]);
    api.fetchWorkingOrders.mockResolvedValue([]);

    await useTradeStore.getState().syncPositions();
    expect(useTradeStore.getState().positions.map(p => p.dealId)).not.toContain('P1');

    vi.setSystemTime(new Date(Date.now() + RECENTLY_CLOSED_TTL_MS + 1));
    await useTradeStore.getState().syncPositions();
    expect(useTradeStore.getState().positions.map(p => p.dealId)).toContain('P1');
  });

  it('a dealId being closed (closingDealIds) is not re-added by the snapshot', async () => {
    useTradeStore.setState({ positions: [], closingDealIds: new Set(['P1']) });
    api.fetchPositions.mockResolvedValue([rawPos('P1')]);
    api.fetchWorkingOrders.mockResolvedValue([]);

    await useTradeStore.getState().syncPositions();

    expect(useTradeStore.getState().positions.map(p => p.dealId)).not.toContain('P1');
  });

  it('a working order cancelled locally mid-request is not resurrected by the stale snapshot', async () => {
    useTradeStore.setState({
      pendingOrders: { W1: order('W1', { dealId: 'W1', workingOrderId: 'W1', type: 'LIMIT', level: 80, timestamp: 0 }) },
    });
    const d = deferred<any[]>();
    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockReturnValueOnce(d.promise);

    const sync = useTradeStore.getState().syncPositions();
    useTradeStore.setState({ pendingOrders: {} }); // cancelWorkingOrder succeeded mid-request
    d.resolve([rawWorkingOrder('W1')]);
    await sync;

    expect(useTradeStore.getState().pendingOrders).toEqual({});
  });

  it('pending orders added or confirmed during the request are preserved', async () => {
    useTradeStore.setState({ pendingOrders: { R1: order('R1') } });
    const d = deferred<any[]>();
    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockReturnValueOnce(d.promise);

    const sync = useTradeStore.getState().syncPositions();
    useTradeStore.setState(s => ({
      pendingOrders: {
        ...s.pendingOrders,
        R1: { ...s.pendingOrders.R1, status: 'ACCEPTED', dealId: 'D-R1' },
        R2: order('R2'),
      },
    }));
    d.resolve([]);
    await sync;

    const po = useTradeStore.getState().pendingOrders;
    expect(po.R1.status).toBe('ACCEPTED');
    expect(po.R2).toBeDefined();
  });

  it('a working order modified locally mid-request keeps the local values, not the stale snapshot', async () => {
    const w1 = order('W1', { dealId: 'W1', workingOrderId: 'W1', type: 'LIMIT', level: 80, timestamp: 0 });
    useTradeStore.setState({ pendingOrders: { W1: w1 } });
    const d = deferred<any[]>();
    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockReturnValueOnce(d.promise);

    const sync = useTradeStore.getState().syncPositions();
    useTradeStore.setState({ pendingOrders: { W1: { ...w1, level: 85 } } }); // amended mid-request
    d.resolve([rawWorkingOrder('W1', { orderLevel: 80 })]);
    await sync;

    expect(useTradeStore.getState().pendingOrders.W1.level).toBe(85);
  });
});

// ---------------------------------------------------------------------------
// #19: working-order mapping, terminal pruning, rehydrate polling
// ---------------------------------------------------------------------------
describe('working-order mapping and pendingOrders lifecycle (#19)', () => {
  beforeEach(reset);

  it('maps Capital orderType/orderLevel/orderSize: a synced STOP order is a STOP, not a LIMIT', async () => {
    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockResolvedValue([
      rawWorkingOrder('W-STOP', { direction: 'SELL', orderType: 'STOP', orderLevel: 95, orderSize: 3 }),
      rawWorkingOrder('W-LIMIT', { orderType: 'LIMIT', orderLevel: 80 }),
    ]);

    await useTradeStore.getState().syncPositions();

    const po = useTradeStore.getState().pendingOrders;
    expect(po['W-STOP']).toMatchObject({ type: 'STOP', level: 95, size: 3, direction: 'SELL', status: 'PENDING' });
    expect(po['W-LIMIT']).toMatchObject({ type: 'LIMIT', level: 80 });
  });

  it('falls back to a legacy `type` field when orderType is absent', async () => {
    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockResolvedValue([{ dealId: 'W-LEGACY', type: 'STOP', epic: 'AAPL', direction: 'BUY', size: 1, level: 120 }]);

    await useTradeStore.getState().syncPositions();

    expect(useTradeStore.getState().pendingOrders['W-LEGACY'].type).toBe('STOP');
  });

  it('corrects a previously persisted synced entry that was stored as LIMIT', async () => {
    useTradeStore.setState({
      pendingOrders: { 'W-STOP': order('W-STOP', { dealId: 'W-STOP', workingOrderId: 'W-STOP', type: 'LIMIT', level: 95, timestamp: 0 }) },
    });
    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockResolvedValue([rawWorkingOrder('W-STOP', { orderType: 'STOP', orderLevel: 95 })]);

    await useTradeStore.getState().syncPositions();

    expect(useTradeStore.getState().pendingOrders['W-STOP'].type).toBe('STOP');
  });

  it('uses createdDateUTC (not account-local createdDate) for position and order timestamps', async () => {
    api.fetchPositions.mockResolvedValue([rawPos('P1')]);
    api.fetchWorkingOrders.mockResolvedValue([rawWorkingOrder('W1')]);

    await useTradeStore.getState().syncPositions();

    const s = useTradeStore.getState();
    expect(s.positions[0].timestamp).toBe(Date.UTC(2024, 7, 12, 13, 30));
    expect(s.pendingOrders.W1.timestamp).toBe(Date.UTC(2024, 7, 12, 13, 30));
  });

  it('prunes terminal pendingOrders (bounded count, 24h TTL) but never live ones', async () => {
    const now = Date.now();
    const terminal: Record<string, Order> = {};
    for (let i = 0; i < MAX_TERMINAL_ORDERS + 10; i++) {
      terminal[`R${i}`] = order(`R${i}`, { status: 'REJECTED', timestamp: now - (i + 1) * 1000 });
    }
    useTradeStore.setState({
      pendingOrders: {
        ...terminal,
        OLD: order('OLD', { status: 'ACCEPTED', timestamp: now - 2 * 24 * 3600 * 1000 }),
        LIVE: order('LIVE', { status: 'PENDING', timestamp: now }),
        // ACCEPTED (by confirmation) but still working at the broker: live, never pruned
        'o_still-working': order('o_still-working', {
          type: 'LIMIT', status: 'ACCEPTED', dealId: 'W5', workingOrderId: 'W5', timestamp: now - 3 * 24 * 3600 * 1000,
        }),
      },
    });
    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockResolvedValue([rawWorkingOrder('W5')]);

    await useTradeStore.getState().syncPositions();

    const po = useTradeStore.getState().pendingOrders;
    const terminalKept = Object.keys(po).filter(k => k.startsWith('R') || k === 'OLD');
    expect(terminalKept.length).toBe(MAX_TERMINAL_ORDERS);
    expect(po.R0).toBeDefined(); // most recent terminal entries survive (TradeLog "Recent History")
    expect(po[`R${MAX_TERMINAL_ORDERS + 9}`]).toBeUndefined();
    expect(po.OLD).toBeUndefined();
    expect(po.LIVE).toBeDefined();
    expect(po['o_still-working']).toBeDefined();
  });

  it('drops terminal entries older than TERMINAL_ORDER_TTL_MS even when under the count cap', async () => {
    const now = Date.now();
    useTradeStore.setState({
      pendingOrders: {
        FRESH: order('FRESH', { status: 'REJECTED', timestamp: now - 60_000 }),
        STALE: order('STALE', { status: 'REJECTED', timestamp: now - TERMINAL_ORDER_TTL_MS - 60_000 }),
      },
    });
    api.fetchPositions.mockResolvedValue([]);
    api.fetchWorkingOrders.mockResolvedValue([]);

    await useTradeStore.getState().syncPositions();

    expect(Object.keys(useTradeStore.getState().pendingOrders)).toEqual(['FRESH']);
  });

  it('the persisted pendingOrders snapshot is bounded even before a sync runs', () => {
    const now = Date.now();
    const many: Record<string, Order> = {};
    for (let i = 0; i < MAX_TERMINAL_ORDERS + 50; i++) {
      many[`R${i}`] = order(`R${i}`, { status: 'REJECTED', timestamp: now - i * 1000 });
    }
    many.LIVE = order('LIVE');
    useTradeStore.setState({ pendingOrders: many });

    const persisted = JSON.parse(localStorage.getItem('trade-storage') || '{}');
    const keys = Object.keys(persisted.state.pendingOrders);
    expect(keys).toContain('LIVE');
    expect(keys.length).toBe(MAX_TERMINAL_ORDERS + 1);
    localStorage.clear();
  });

  it('a bloated store persisted by an older version is pruned when it is loaded', async () => {
    const now = Date.now();
    const many: Record<string, Order> = {};
    for (let i = 0; i < MAX_TERMINAL_ORDERS + 50; i++) {
      many[`R${i}`] = order(`R${i}`, { status: 'REJECTED', timestamp: now - i * 1000 });
    }
    localStorage.setItem('trade-storage', JSON.stringify({ state: { positions: [], pendingOrders: many }, version: 0 }));

    await useTradeStore.persist.rehydrate();

    expect(Object.keys(useTradeStore.getState().pendingOrders)).toHaveLength(MAX_TERMINAL_ORDERS);
    localStorage.clear();
  });

  it('onRehydrateStorage only polls /confirms for real dealReferences, not sync-created dealId entries', async () => {
    localStorage.setItem('trade-storage', JSON.stringify({
      state: {
        positions: [],
        pendingOrders: {
          'o_local-ref': order('o_local-ref'),
          'W-SYNCED': order('W-SYNCED', { dealId: 'W-SYNCED', workingOrderId: 'W-SYNCED', type: 'LIMIT', level: 80 }),
        },
      },
      version: 0,
    }));

    await useTradeStore.persist.rehydrate();

    const timers = useTradeStore.getState().watchdogTimers;
    Object.values(timers).forEach(t => clearTimeout(t));
    expect(Object.keys(timers)).toEqual(['o_local-ref']);
    localStorage.clear();
  });
});

// ---------------------------------------------------------------------------
// #9b / #9c: syncExecutions identity, classification and direction
// ---------------------------------------------------------------------------
const act = (dealId: string, dateUTC: string, details: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  date: dateUTC, dateUTC, epic: 'AAPL', dealId, source: 'USER', type: 'POSITION', status: 'ACCEPTED', details, ...extra,
});

describe('syncExecutions keeps every fill and classifies exits correctly (#9b, #9c)', () => {
  beforeEach(reset);

  it('partial closes of one dealId stay separate executions (legacy openPrice/CLOSED payload)', async () => {
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('D1', '2024-08-12T13:30:00.000', { direction: 'BUY', size: 10, level: 100 }, { status: 'OPENED' }),
      act('D1', '2024-08-12T13:40:00.000', { direction: 'SELL', size: 4, level: 105, openPrice: 100 }, { status: 'CLOSED' }),
      act('D1', '2024-08-12T13:50:00.000', { direction: 'SELL', size: 6, level: 110, openPrice: 100 }, { status: 'CLOSED' }),
    ]);

    await useTradeStore.getState().syncExecutions(1);

    const execs = useTradeStore.getState().executions.filter(e => e.dealId === 'D1');
    expect(execs.filter(e => e.action === 'ENTRY')).toHaveLength(1);
    expect(execs.filter(e => e.action === 'EXIT').map(e => e.size).sort()).toEqual([4, 6]);

    const [trade] = processNetting(useTradeStore.getState().executions);
    expect(trade.status).toBe('CLOSED');
    expect(trade.realizedPnL).toBeCloseTo(5 * 4 + 10 * 6);
  });

  it('is idempotent across repeated syncs and overlapping chunk boundaries', async () => {
    const acts = [
      act('D1', '2024-08-12T13:30:00.000', { direction: 'BUY', size: 10, level: 100 }),
      act('D1', '2024-08-12T13:40:00.000', { direction: 'SELL', size: 4, level: 105 }),
      act('D1', '2024-08-12T13:50:00.000', { direction: 'SELL', size: 6, level: 110 }),
    ];
    api.fetchActivityHistoryRange.mockResolvedValue(acts); // every chunk returns the same rows

    await useTradeStore.getState().syncExecutions(2);
    await useTradeStore.getState().syncExecutions(2);

    expect(useTradeStore.getState().executions).toHaveLength(3);
  });

  it('classifies a documented Capital close (source CLOSE_OUT, no openPrice) as an EXIT on the action side', async () => {
    // Verbatim structure of the official GET /history/activity?detailed=true example.
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('D-OIL', '2022-01-03T15:01:48.420', { dealReference: 'p_D-OIL', size: 1, direction: 'SELL', level: 75.2 }, { source: 'CLOSE_OUT' }),
      act('D-OIL', '2022-01-03T15:01:34.228', { dealReference: 'p_D-OIL', size: 1, direction: 'BUY', level: 75.31 }, { source: 'USER' }),
      { ...act('D-OIL', '2022-01-03T15:01:48.536', { size: 0, direction: 'SELL', level: 75.31 }), type: 'EDIT_STOP_AND_LIMIT', status: 'REJECTED' },
    ]);

    await useTradeStore.getState().syncExecutions(1);

    const execs = useTradeStore.getState().executions;
    expect(execs).toHaveLength(2);
    expect(execs.find(e => e.action === 'ENTRY')).toMatchObject({ direction: 'BUY', price: 75.31 });
    expect(execs.find(e => e.action === 'EXIT')).toMatchObject({ direction: 'SELL', price: 75.2 });
  });

  it('a user close (source USER, no openPrice) opposite to the same dealId entry is an EXIT', async () => {
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('D2', '2024-08-12T13:30:00.000', { direction: 'SELL', size: 2, level: 200 }),
      act('D2', '2024-08-12T13:35:00.000', { direction: 'BUY', size: 2, level: 190 }),
    ]);

    await useTradeStore.getState().syncExecutions(1);

    const exit = useTradeStore.getState().executions.find(e => e.action === 'EXIT');
    expect(exit).toMatchObject({ dealId: 'D2', direction: 'BUY', price: 190 });
  });

  it('EXIT direction is the action side even if the payload reports the position side', async () => {
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('D3', '2024-08-12T13:30:00.000', { direction: 'SELL', size: 5, level: 200 }, { status: 'OPENED' }),
      act('D3', '2024-08-12T13:45:00.000', { direction: 'SELL', size: 5, level: 190, openPrice: 200 }, { status: 'CLOSED' }),
    ]);

    await useTradeStore.getState().syncExecutions(1);

    const exit = useTradeStore.getState().executions.find(e => e.action === 'EXIT');
    expect(exit?.direction).toBe('BUY');
  });

  it('pairs a close with an open position whose entry is outside the fetched window', async () => {
    useTradeStore.setState({ positions: [pos('P3', { direction: 'BUY', size: 3 })] });
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('P3', '2024-08-12T13:30:00.000', { direction: 'SELL', size: 1, level: 120 }),
    ]);

    await useTradeStore.getState().syncExecutions(1);

    expect(useTradeStore.getState().executions).toEqual([
      expect.objectContaining({ dealId: 'P3', action: 'EXIT', direction: 'SELL', size: 1, price: 120 }),
    ]);
  });

  it('a stop-loss close whose entry is outside the window is an EXIT, never a phantom ENTRY', async () => {
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('D-SL', '2024-08-12T13:30:00.000', { direction: 'SELL', size: 2, level: 95 }, { source: 'SL' }),
    ]);

    await useTradeStore.getState().syncExecutions(1);

    expect(useTradeStore.getState().executions).toEqual([
      expect.objectContaining({ dealId: 'D-SL', action: 'EXIT', direction: 'SELL' }),
    ]);
    // An orphan EXIT is ignored by the netting engine instead of opening a phantom trade.
    expect(processNetting(useTradeStore.getState().executions)).toEqual([]);
  });

  it('keeps honouring details.openPrice as an exit signal when it is present', async () => {
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('D-OP', '2024-08-12T13:30:00.000', { direction: 'SELL', size: 1, level: 101, openPrice: 100 }),
    ]);

    await useTradeStore.getState().syncExecutions(1);

    expect(useTradeStore.getState().executions[0]).toMatchObject({ dealId: 'D-OP', action: 'EXIT', price: 101 });
  });

  it('uses details.actions[].actionType when the payload provides it', async () => {
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('D4', '2024-08-12T13:30:00.000', { direction: 'BUY', size: 1, level: 50, actions: [{ actionType: 'POSITION_CLOSED', affectedDealId: 'D4' }] }),
      act('D5', '2024-08-12T13:31:00.000', { direction: 'SELL', size: 1, level: 60, actions: [{ actionType: 'POSITION_OPENED', affectedDealId: 'D5' }] }),
    ]);

    await useTradeStore.getState().syncExecutions(1);

    const execs = useTradeStore.getState().executions;
    expect(execs.find(e => e.dealId === 'D4')?.action).toBe('EXIT');
    expect(execs.find(e => e.dealId === 'D5')?.action).toBe('ENTRY');
  });

  it('a local (confirmed-close) EXIT is replaced by the history record for the same fill, others are kept', async () => {
    const t = Date.UTC(2024, 7, 12, 13, 40);
    const localExit: Execution = { id: `D6_EXIT_${t}`, dealId: 'D6', epic: 'AAPL', size: 1, price: 99, direction: 'SELL', timestamp: t, action: 'EXIT' };
    const unrelatedLocal: Execution = { id: `D7_EXIT_${t}`, dealId: 'D7', epic: 'AAPL', size: 1, price: 50, direction: 'SELL', timestamp: t, action: 'EXIT' };
    useTradeStore.setState({ executions: [localExit, unrelatedLocal] });
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('D6', '2024-08-12T13:30:00.000', { direction: 'BUY', size: 1, level: 100 }),
      act('D6', '2024-08-12T13:40:02.000', { direction: 'SELL', size: 1, level: 98.5 }),
    ]);

    await useTradeStore.getState().syncExecutions(1);

    const execs = useTradeStore.getState().executions;
    const d6Exits = execs.filter(e => e.dealId === 'D6' && e.action === 'EXIT');
    expect(d6Exits).toHaveLength(1);
    expect(d6Exits[0]).toMatchObject({ price: 98.5, source: 'history' });
    expect(execs.find(e => e.dealId === 'D7')).toEqual(unrelatedLocal);
  });

  it('local partial-close EXITs are matched to history one-to-one, preferring the same size', async () => {
    const t0 = Date.UTC(2024, 7, 12, 13, 40);
    const local4: Execution = { id: `D8_EXIT_${t0}`, dealId: 'D8', epic: 'AAPL', size: 4, price: 104, direction: 'SELL', timestamp: t0, action: 'EXIT' };
    const local6: Execution = { id: `D8_EXIT_${t0 + 60_000}`, dealId: 'D8', epic: 'AAPL', size: 6, price: 106, direction: 'SELL', timestamp: t0 + 60_000, action: 'EXIT' };
    useTradeStore.setState({ executions: [local4, local6] });
    // Only the size-6 fill has reached history so far; it is equidistant from both locals.
    api.fetchActivityHistoryRange.mockResolvedValue([
      act('D8', '2024-08-12T13:30:00.000', { direction: 'BUY', size: 10, level: 100 }),
      act('D8', '2024-08-12T13:40:30.000', { direction: 'SELL', size: 6, level: 106.5 }),
    ]);

    await useTradeStore.getState().syncExecutions(1);

    const exits = useTradeStore.getState().executions.filter(e => e.dealId === 'D8' && e.action === 'EXIT');
    expect(exits).toHaveLength(2);
    expect(exits).toContainEqual(local4); // its fill is not in history yet: kept
    expect(exits.find(e => e.size === 6)).toMatchObject({ price: 106.5, source: 'history' });
  });

  it('a failed history fetch does not drop existing executions', async () => {
    const existing: Execution = { id: 'X_BUY_1', dealId: 'X', epic: 'AAPL', size: 1, price: 1, direction: 'BUY', timestamp: 1, action: 'ENTRY', source: 'history' };
    useTradeStore.setState({ executions: [existing] });
    api.fetchActivityHistoryRange.mockRejectedValue(new Error('HTTP 429'));

    await expect(useTradeStore.getState().syncExecutions(2)).resolves.toBeUndefined();

    expect(useTradeStore.getState().executions).toEqual([existing]);
  });

  it('one failed day-chunk does not discard the days that loaded', async () => {
    api.fetchActivityHistoryRange
      .mockResolvedValueOnce([act('D9', '2024-08-12T13:30:00.000', { direction: 'BUY', size: 1, level: 10 })])
      .mockRejectedValueOnce(new Error('HTTP 429'));

    await useTradeStore.getState().syncExecutions(2);

    expect(useTradeStore.getState().executions.map(e => e.dealId)).toEqual(['D9']);
  });
});

// ---------------------------------------------------------------------------
// One fill reported by history under several statuses
// ---------------------------------------------------------------------------
describe('syncExecutions counts a fill once however often history reports it', () => {
  beforeEach(reset);

  const open = (dealId: string, at: string, status: string, details: Record<string, unknown> = {}) =>
    act(dealId, at, { direction: 'BUY', size: 30, level: 500, ...details }, { status });
  const close = (dealId: string, at: string, status: string, details: Record<string, unknown> = {}) =>
    act(dealId, at, { direction: 'SELL', size: 30, level: 510, ...details }, { status });
  const executions = () => useTradeStore.getState().executions;
  const read = async (...reports: unknown[]) => {
    api.fetchActivityHistoryRange.mockResolvedValue(reports);
    await useTradeStore.getState().syncExecutions(1);
  };

  it('ACCEPTED immediately before OPENED is one entry of the real size', async () => {
    await read(
      open('P1', '2026-08-14T10:00:01', 'ACCEPTED'),
      open('P1', '2026-08-14T10:00:02', 'OPENED'),
      open('P1', '2026-08-14T10:00:02', 'OPENED'), // overlapping chunks
    );

    expect(executions()).toEqual([
      expect.objectContaining({ dealId: 'P1', action: 'ENTRY', size: 30, timestamp: Date.parse('2026-08-14T10:00:01Z') }),
    ]);
    expect(processNetting(executions())).toEqual([expect.objectContaining({ status: 'OPEN', totalSize: 30 })]);
  });

  it('a close reported as ACCEPTED and CLOSED is one exit', async () => {
    await read(
      open('P1', '2026-08-14T10:00:00', 'OPENED'),
      close('P1', '2026-08-14T11:00:00.100', 'ACCEPTED'),
      close('P1', '2026-08-14T11:00:00.900', 'CLOSED'),
    );

    expect(executions().filter(e => e.action === 'EXIT')).toHaveLength(1);
    expect(processNetting(executions())).toEqual([
      expect.objectContaining({ status: 'CLOSED', totalSize: 0, realizedPnL: 300 }),
    ]);
  });

  it('a close whose entry is outside the window takes its action from the later report', async () => {
    await read(
      close('P1', '2026-08-14T11:00:00.100', 'ACCEPTED'), // says nothing about being a close
      close('P1', '2026-08-14T11:00:00.900', 'CLOSED'),
    );

    expect(executions()).toEqual([expect.objectContaining({ dealId: 'P1', action: 'EXIT', direction: 'SELL' })]);
    expect(processNetting(executions())).toEqual([]); // never a phantom ENTRY
  });

  it('stays one fill when the reports arrive in different reads', async () => {
    const accepted = open('P1', '2026-08-14T10:00:01', 'ACCEPTED');
    const opened = open('P1', '2026-08-14T10:00:02', 'OPENED');

    await read(accepted);
    await read(accepted, opened);
    expect(executions()).toHaveLength(1);

    await read(opened); // the look-back window has moved past the first report
    expect(executions()).toHaveLength(1);

    await read(accepted, opened);
    expect(executions()).toHaveLength(1);
  });

  it('stays one fill when the later status is read first', async () => {
    await read(open('P1', '2026-08-14T10:00:02', 'OPENED'));
    await read(open('P1', '2026-08-14T10:00:01', 'ACCEPTED'));

    expect(executions()).toHaveLength(1);
  });

  it('two partial closes, each reported twice, are two exits', async () => {
    const part = { size: 10 };
    await read(
      open('P1', '2026-08-14T10:00:00', 'OPENED'),
      close('P1', '2026-08-14T11:00:00', 'ACCEPTED', part),
      close('P1', '2026-08-14T11:00:00.500', 'CLOSED', part),
      close('P1', '2026-08-14T11:00:02', 'ACCEPTED', part),
      close('P1', '2026-08-14T11:00:02.500', 'CLOSED', part),
    );

    expect(executions().filter(e => e.action === 'EXIT')).toHaveLength(2);
    expect(processNetting(executions())).toEqual([expect.objectContaining({ status: 'OPEN', totalSize: 10 })]);
  });

  it('two fills under the SAME status are two fills, however close', async () => {
    const part = { size: 10 };
    await read(
      open('P1', '2026-08-14T10:00:00', 'ACCEPTED'),
      close('P1', '2026-08-14T11:00:00', 'ACCEPTED', part),
      close('P1', '2026-08-14T11:00:00.200', 'ACCEPTED', part),
    );

    expect(executions().filter(e => e.action === 'EXIT')).toHaveLength(2);
  });

  it.each([
    ['5 s apart', '2026-08-14T10:00:06.000', {}, 1],
    ['more than 5 s apart', '2026-08-14T10:00:06.001', {}, 2],
    ['with a different size', '2026-08-14T10:00:02', { size: 31 }, 2],
    ['at a different level', '2026-08-14T10:00:02', { level: 501 }, 2],
  ])('different statuses %s', async (_label, at, details, count) => {
    await read(open('P1', '2026-08-14T10:00:01', 'ACCEPTED'), open('P1', at as string, 'OPENED', details as Record<string, unknown>));

    expect(executions()).toHaveLength(count as number);
  });

  it('never merges reports of different deals', async () => {
    await read(open('P1', '2026-08-14T10:00:01', 'ACCEPTED'), open('P2', '2026-08-14T10:00:02', 'OPENED'));

    expect(executions().map(e => e.dealId)).toEqual(['P1', 'P2']);
  });

  it('a locally recorded exit is replaced once when history reports the close twice', async () => {
    const t = Date.parse('2026-08-14T11:00:00Z');
    useTradeStore.setState({
      executions: [{ id: `P1_EXIT_${t}`, dealId: 'P1', epic: 'AAPL', size: 30, price: 509, direction: 'SELL', timestamp: t, action: 'EXIT' }],
    });

    await read(
      open('P1', '2026-08-14T10:00:00', 'OPENED'),
      close('P1', '2026-08-14T11:00:01', 'ACCEPTED'),
      close('P1', '2026-08-14T11:00:02', 'CLOSED'),
    );

    expect(executions().filter(e => e.action === 'EXIT')).toEqual([expect.objectContaining({ price: 510, source: 'history' })]);
  });
});
