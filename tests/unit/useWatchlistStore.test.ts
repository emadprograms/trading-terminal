import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Regression tests for watchlist sync defects (debug session: watchlist-sync-bugs).
 *
 * The Capital.com watchlist API is replaced by an in-memory fake server so the
 * tests can control request timing (gates) and failure modes. Errors mirror what
 * src/services/watchlist.ts really throws: a plain Error whose message is the ky
 * HTTPError message ("Request failed with status code 404 Not Found: ...").
 */

type Gate = { promise: Promise<void>; release: () => void };

const h = vi.hoisted(() => {
  const server = {
    lists: {} as Record<string, string[]>,
    // Per-epic failure injection: status code returned by the next PUT/DELETE for that epic.
    failAdd: {} as Record<string, number | 'network'>,
    failRemove: {} as Record<string, number | 'network'>,
    failGetList: {} as Record<string, number>,
    failIndex: 0 as number,
  };
  const gates = {
    index: null as null | { promise: Promise<void>; release: () => void },
    getList: {} as Record<string, { promise: Promise<void>; release: () => void }>,
    add: {} as Record<string, { promise: Promise<void>; release: () => void }>,
    remove: {} as Record<string, { promise: Promise<void>; release: () => void }>,
  };
  const httpError = (status: number | 'network', method: string, path: string) => {
    if (status === 'network') return new TypeError('Failed to fetch');
    const text: Record<number, string> = {
      400: 'Bad Request', 401: 'Unauthorized', 404: 'Not Found', 409: 'Conflict',
      429: 'Too Many Requests', 500: 'Internal Server Error',
    };
    return new Error(`Request failed with status code ${status} ${text[status] ?? ''}: ${method} http://localhost/api/${path}`);
  };
  const api = {
    fetchWatchlist: async () => {
      if (gates.index) await gates.index.promise;
      if (server.failIndex) throw httpError(server.failIndex, 'GET', 'watchlist');
      return {
        watchlists: Object.keys(server.lists).map((id) => ({ id, name: `List ${id}` })),
      };
    },
    getWatchlist: async (id: string) => {
      if (gates.getList[id]) await gates.getList[id].promise;
      if (server.failGetList[id]) throw httpError(server.failGetList[id], 'GET', `watchlist/${id}`);
      if (!server.lists[id]) throw httpError(404, 'GET', `watchlist/${id}`);
      return { markets: server.lists[id].map((epic) => ({ epic, instrumentName: epic })) };
    },
    addEpicToWatchlist: async (epic: string, id: string) => {
      if (gates.add[epic]) await gates.add[epic].promise;
      const fail = server.failAdd[epic];
      if (fail) throw httpError(fail, 'PUT', `watchlist/${id}`);
      if (!server.lists[id]) throw httpError(404, 'PUT', `watchlist/${id}`);
      // The real API's code for a duplicate is unknown; 400 is the worst case because
      // the store treats it as a permanent failure, so redundant PUTs must not be sent.
      if (server.lists[id].includes(epic)) throw httpError(400, 'PUT', `watchlist/${id}`);
      server.lists[id].push(epic);
      return { status: 'SUCCESS' };
    },
    removeEpicFromWatchlist: async (epic: string, id: string) => {
      if (gates.remove[epic]) await gates.remove[epic].promise;
      const fail = server.failRemove[epic];
      if (fail) throw httpError(fail, 'DELETE', `watchlist/${id}/${epic}`);
      if (!server.lists[id]?.includes(epic)) throw httpError(404, 'DELETE', `watchlist/${id}/${epic}`);
      server.lists[id] = server.lists[id].filter((e) => e !== epic);
      return { status: 'SUCCESS' };
    },
  };
  const toast = { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() };
  return { server, gates, api, toast };
});

vi.mock('../../src/services/watchlist', () => {
  const { api } = h;
  return {
    watchlistApi: {
      fetchWatchlist: vi.fn(api.fetchWatchlist),
      getWatchlist: vi.fn(api.getWatchlist),
      addEpicToWatchlist: vi.fn(api.addEpicToWatchlist),
      removeEpicFromWatchlist: vi.fn(api.removeEpicFromWatchlist),
      getWatchlists: vi.fn(),
    },
  };
});

vi.mock('sonner', () => ({ toast: h.toast }));

import { useWatchlistStore } from '../../src/store/useWatchlistStore';
import { watchlistApi } from '../../src/services/watchlist';

const api = watchlistApi as unknown as {
  fetchWatchlist: ReturnType<typeof vi.fn>;
  getWatchlist: ReturnType<typeof vi.fn>;
  addEpicToWatchlist: ReturnType<typeof vi.fn>;
  removeEpicFromWatchlist: ReturnType<typeof vi.fn>;
};

const INITIAL_STATE = useWatchlistStore.getState();

function makeGate(): Gate {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

/** Let all queued microtasks/macrotasks settle (fake API resolves asynchronously). */
async function settle(rounds = 5) {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

const store = () => useWatchlistStore.getState();
const putCalls = (epic: string, id?: string) =>
  api.addEpicToWatchlist.mock.calls.filter(([e, i]) => e === epic && (id === undefined || i === id)).length;
const deleteCalls = (epic: string, id?: string) =>
  api.removeEpicFromWatchlist.mock.calls.filter(([e, i]) => e === epic && (id === undefined || i === id)).length;

/** Put the store into "list L1 loaded and in sync with the server" state. */
async function loadList(id: string) {
  useWatchlistStore.setState({ remoteWatchlistId: id });
  await store().syncWithRemote();
  api.fetchWatchlist.mockClear();
  api.getWatchlist.mockClear();
  api.addEpicToWatchlist.mockClear();
  api.removeEpicFromWatchlist.mockClear();
  h.toast.error.mockClear();
}

beforeEach(() => {
  h.server.lists = { L1: ['SPY', 'QQQ', 'IWM'], L2: ['AAPL', 'MSFT'] };
  h.server.failAdd = {};
  h.server.failRemove = {};
  h.server.failGetList = {};
  h.server.failIndex = 0;
  h.gates.index = null;
  h.gates.getList = {};
  h.gates.add = {};
  h.gates.remove = {};
  useWatchlistStore.setState(INITIAL_STATE, true);
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(async () => {
  // Never leave a gated request hanging into the next test.
  h.gates.index?.release();
  Object.values(h.gates.getList).forEach((g) => g.release());
  Object.values(h.gates.add).forEach((g) => g.release());
  Object.values(h.gates.remove).forEach((g) => g.release());
  await settle();
  vi.restoreAllMocks();
});

describe('C1: syncWithRemote must not lose edits made during a sync', () => {
  it('keeps a symbol added while the sync is in flight and pushes it on the next sync', async () => {
    await loadList('L1');

    h.gates.getList.L1 = makeGate();
    const p1 = store().syncWithRemote();
    await settle();
    store().addSymbol('NVDA'); // edit lands while GET /watchlist/L1 is pending
    h.gates.getList.L1.release();
    await p1;

    expect(store().symbols).toContain('NVDA');

    await store().syncWithRemote();
    expect(putCalls('NVDA', 'L1')).toBe(1);
    expect(h.server.lists.L1).toContain('NVDA');
  });

  it('keeps a symbol removed while the sync is in flight and deletes it on the next sync', async () => {
    await loadList('L1');

    h.gates.getList.L1 = makeGate();
    const p1 = store().syncWithRemote();
    await settle();
    store().removeSymbol('QQQ');
    h.gates.getList.L1.release();
    await p1;

    expect(store().symbols).not.toContain('QQQ');

    await store().syncWithRemote();
    expect(deleteCalls('QQQ', 'L1')).toBe(1);
    expect(h.server.lists.L1).not.toContain('QQQ');
  });

  it('overlapping sync calls do not double-send the same PUT', async () => {
    await loadList('L1');
    store().addSymbol('NVDA');

    await Promise.all([store().syncWithRemote(), store().syncWithRemote(), store().syncWithRemote()]);

    expect(putCalls('NVDA')).toBe(1);
    expect(h.server.lists.L1).toEqual(['SPY', 'QQQ', 'IWM', 'NVDA']);
  });

  it('calls made during a sync collapse into a single follow-up run that resolves after it', async () => {
    await loadList('L1');

    h.gates.getList.L1 = makeGate();
    const p1 = store().syncWithRemote();
    await settle();
    const p2 = store().syncWithRemote();
    const p3 = store().syncWithRemote();
    // While the first run is blocked, no second run may start.
    expect(api.fetchWatchlist).toHaveBeenCalledTimes(1);

    h.server.lists.L1.push('TSLA'); // remote change only the follow-up can observe
    h.gates.getList.L1.release();
    await Promise.all([p1, p2, p3]);

    expect(api.fetchWatchlist).toHaveBeenCalledTimes(2);
    expect(store().symbols).toContain('TSLA');
  });

  it('a symbol removed while its PUT is in flight is deleted from the remote on the next sync', async () => {
    await loadList('L1');
    store().addSymbol('NVDA');

    h.gates.add.NVDA = makeGate();
    const p1 = store().syncWithRemote();
    await settle();
    expect(api.addEpicToWatchlist).toHaveBeenCalledWith('NVDA', 'L1');
    store().removeSymbol('NVDA'); // user changes their mind while the PUT is on the wire
    h.gates.add.NVDA.release();
    await p1;

    expect(store().symbols).not.toContain('NVDA');
    await store().syncWithRemote();
    expect(h.server.lists.L1).not.toContain('NVDA');
    expect(store().symbols).not.toContain('NVDA');
  });

  it('a symbol re-added before its queued DELETE is sent is never deleted', async () => {
    await loadList('L1');
    store().removeSymbol('SPY');
    store().removeSymbol('QQQ');

    h.gates.remove.SPY = makeGate();
    const p1 = store().syncWithRemote();
    await settle();
    store().addSymbol('QQQ'); // QQQ's DELETE has not been sent yet
    h.gates.remove.SPY.release();
    await p1;
    await store().syncWithRemote();

    expect(deleteCalls('QQQ')).toBe(0);
    expect(h.server.lists.L1).toContain('QQQ');
    expect(h.server.lists.L1).not.toContain('SPY');
    expect(store().symbols).toContain('QQQ');
  });

  it('edits made before any watchlist id is known are pushed to the first resolved list', async () => {
    expect(store().remoteWatchlistId).toBeNull();
    useWatchlistStore.setState({ symbols: ['SPY'] });
    expect(store().addSymbol('NVDA')).toBe('added');
    store().removeSymbol('SPY');

    await store().syncWithRemote();

    expect(store().remoteWatchlistId).toBe('L1');
    expect(h.server.lists.L1).toEqual(['QQQ', 'IWM', 'NVDA']);
    expect(store().symbols).toEqual(['QQQ', 'IWM', 'NVDA']);
    expect(store().pendingOps).toEqual({});
  });
});

describe('C2: pending queues must not wedge sync', () => {
  it('removing a never-synced (pending) add does not send a DELETE', async () => {
    await loadList('L1');
    store().addSymbol('NVDA');
    store().removeSymbol('NVDA');
    expect(store().pendingOps).toEqual({}); // cancelled, not turned into a DELETE

    await store().syncWithRemote();

    expect(api.addEpicToWatchlist).not.toHaveBeenCalled();
    expect(api.removeEpicFromWatchlist).not.toHaveBeenCalled();
  });

  it('dedupes the deletion queue', async () => {
    await loadList('L1');
    store().removeSymbol('SPY');
    store().removeSymbol('SPY');

    await store().syncWithRemote();

    expect(deleteCalls('SPY')).toBe(1);
  });

  it('drops a permanently rejected add (400) with a toast instead of wedging future syncs', async () => {
    await loadList('L1');
    h.server.failAdd.BOGUS = 400;
    store().addSymbol('BOGUS');

    await expect(store().syncWithRemote()).resolves.toBeUndefined();
    expect(store().symbols).not.toContain('BOGUS');
    expect(h.toast.error).toHaveBeenCalledWith(expect.stringContaining('BOGUS'));

    store().addSymbol('NVDA');
    await expect(store().syncWithRemote()).resolves.toBeUndefined();
    expect(putCalls('BOGUS')).toBe(1); // never retried
    expect(h.server.lists.L1).toContain('NVDA');
  });

  it('drops a permanently rejected delete (400) with a toast and restores the symbol', async () => {
    await loadList('L1');
    h.server.failRemove.SPY = 400;
    store().removeSymbol('SPY');

    await expect(store().syncWithRemote()).resolves.toBeUndefined();
    expect(h.toast.error).toHaveBeenCalledWith(expect.stringContaining('SPY'));
    expect(store().symbols).toContain('SPY'); // still on the remote, so it is shown again

    await store().syncWithRemote();
    expect(deleteCalls('SPY')).toBe(1);
  });

  it('does not re-send items that already succeeded when a later item fails transiently', async () => {
    await loadList('L1');
    h.server.failAdd.TSLA = 500;
    store().addSymbol('NVDA');
    store().addSymbol('TSLA');

    await expect(store().syncWithRemote()).rejects.toThrow();
    expect(h.server.lists.L1).toContain('NVDA');
    expect(store().symbols).toEqual(expect.arrayContaining(['NVDA', 'TSLA'])); // TSLA still pending, still shown

    delete h.server.failAdd.TSLA;
    await store().syncWithRemote();

    expect(putCalls('NVDA')).toBe(1);
    expect(putCalls('TSLA')).toBe(2);
    expect(h.server.lists.L1).toEqual(expect.arrayContaining(['NVDA', 'TSLA']));
  });

  it('keeps items on 401/429 (transient) and retries them on the next sync', async () => {
    await loadList('L1');
    h.server.failAdd.NVDA = 401;
    store().addSymbol('NVDA');

    await expect(store().syncWithRemote()).rejects.toThrow();
    expect(store().symbols).toContain('NVDA');
    expect(h.toast.error).not.toHaveBeenCalled();

    delete h.server.failAdd.NVDA;
    await store().syncWithRemote();
    expect(h.server.lists.L1).toContain('NVDA');
  });

  it('stops pushing the rest of the queue after a 401 (session expired)', async () => {
    await loadList('L1');
    h.server.failAdd.NVDA = 401;
    store().addSymbol('NVDA');
    store().addSymbol('TSLA');

    await expect(store().syncWithRemote()).rejects.toThrow();
    expect(putCalls('TSLA')).toBe(0);
    expect(store().symbols).toEqual(expect.arrayContaining(['NVDA', 'TSLA']));
  });

  it('treats a 404 on DELETE as success', async () => {
    await loadList('L1');
    h.server.failRemove.SPY = 404;
    store().removeSymbol('SPY');

    await expect(store().syncWithRemote()).resolves.toBeUndefined();
    expect(h.toast.error).not.toHaveBeenCalled();
    delete h.server.failRemove.SPY;

    await store().syncWithRemote();
    expect(deleteCalls('SPY')).toBe(1);
  });

  it('treats an epic that already exists on the remote as successfully added', async () => {
    await loadList('L1');
    store().addSymbol('NVDA');
    h.server.lists.L1.push('NVDA'); // added from another device meanwhile

    await expect(store().syncWithRemote()).resolves.toBeUndefined();
    expect(store().symbols.filter((s) => s === 'NVDA')).toHaveLength(1);
    expect(h.toast.error).not.toHaveBeenCalled();

    await store().syncWithRemote();
    expect(putCalls('NVDA')).toBe(0); // no redundant request
    expect(store().symbols).toContain('NVDA');
  });

  it('does not send a DELETE for a symbol that is already gone from the remote', async () => {
    await loadList('L1');
    store().removeSymbol('SPY');
    h.server.lists.L1 = h.server.lists.L1.filter((e) => e !== 'SPY'); // removed elsewhere

    await expect(store().syncWithRemote()).resolves.toBeUndefined();
    expect(deleteCalls('SPY')).toBe(0);
    expect(store().pendingOps).toEqual({});
  });

  it('does not PUT a pending add that was cancelled while an earlier PUT was in flight', async () => {
    await loadList('L1');
    store().addSymbol('NVDA');
    store().addSymbol('TSLA');

    h.gates.add.NVDA = makeGate();
    const p1 = store().syncWithRemote();
    await settle();
    store().removeSymbol('TSLA'); // TSLA's PUT has not been sent yet
    h.gates.add.NVDA.release();
    await p1;
    await store().syncWithRemote();

    expect(putCalls('TSLA')).toBe(0);
    expect(h.server.lists.L1).not.toContain('TSLA');
    expect(store().symbols).not.toContain('TSLA');
    expect(h.server.lists.L1).toContain('NVDA');
  });

  it('treats a 409 on PUT as success', async () => {
    await loadList('L1');
    h.server.failAdd.NVDA = 409;
    store().addSymbol('NVDA');

    await expect(store().syncWithRemote()).resolves.toBeUndefined();
    expect(h.toast.error).not.toHaveBeenCalled();
    await store().syncWithRemote();
    expect(putCalls('NVDA')).toBe(1);
  });

  it('normalizes input and rejects strings that cannot be an epic', async () => {
    await loadList('L1');
    store().addSymbol('  nvda ');
    store().addSymbol('not a symbol!');
    store().addSymbol('../evil');
    expect(store().addSymbol('..')).toBe('invalid'); // would be a path-traversal segment on DELETE

    expect(store().symbols).toContain('NVDA');
    expect(store().symbols).not.toContain('..');
    expect(store().symbols).not.toContain('NOT A SYMBOL!');
    expect(store().symbols.some((s) => s.includes('/'))).toBe(false);
  });
});

describe('C3: setActiveWatchlist', () => {
  it('keeps the current symbols until the new list has been fetched', async () => {
    await loadList('L1');
    const before = [...store().symbols];

    h.gates.getList.L2 = makeGate();
    const switching = store().setActiveWatchlist('L2');
    await settle();
    expect(store().symbols).toEqual(before);

    h.gates.getList.L2.release();
    await switching;
    await settle();
    expect(store().remoteWatchlistId).toBe('L2');
    expect(store().symbols).toEqual(['AAPL', 'MSFT']);
  });

  it('keeps the old list (symbols and id) if fetching the new list fails', async () => {
    await loadList('L1');
    const before = [...store().symbols];
    h.server.failGetList.L2 = 500;

    await store().setActiveWatchlist('L2');
    await settle();

    expect(store().symbols).toEqual(before);
    expect(store().remoteWatchlistId).toBe('L1');
    expect(store().requestedWatchlistId).toBeNull(); // dropdown reverts to the list on screen
    expect(h.toast.error).toHaveBeenCalledWith(expect.stringContaining("Couldn't load watchlist"));
  });

  it('switching back to the loaded list while a switch is loading never shows the abandoned list', async () => {
    await loadList('L1');
    const seenIds: (string | null)[] = [];
    const unsubscribe = useWatchlistStore.subscribe((s) => seenIds.push(s.remoteWatchlistId));

    h.gates.getList.L2 = makeGate();
    const toL2 = store().setActiveWatchlist('L2');
    await settle();
    const backToL1 = store().setActiveWatchlist('L1');
    h.gates.getList.L2.release();
    await Promise.all([toL2, backToL1]);
    unsubscribe();

    expect(seenIds).not.toContain('L2');
    expect(store().remoteWatchlistId).toBe('L1');
    expect(store().requestedWatchlistId).toBeNull();
    expect(store().symbols).toEqual(['SPY', 'QQQ', 'IWM']);
  });

  it('never applies pending ops of the old list to the new list', async () => {
    await loadList('L1');
    store().removeSymbol('SPY');
    store().addSymbol('TSLA');

    await store().setActiveWatchlist('L2');
    await settle();

    expect(deleteCalls('SPY', 'L2')).toBe(0);
    expect(putCalls('TSLA', 'L2')).toBe(0);
    expect(h.server.lists.L2).toEqual(['AAPL', 'MSFT']);
    expect(store().symbols).toEqual(['AAPL', 'MSFT']);
    // The old list's edits are still honoured, against the old list.
    expect(h.server.lists.L1).not.toContain('SPY');
    expect(h.server.lists.L1).toContain('TSLA');
  });
});

describe('C4: reorderSymbols survives a sync', () => {
  it('preserves local order and appends new remote symbols at the end', async () => {
    await loadList('L1');
    store().reorderSymbols(['IWM', 'SPY', 'QQQ']);
    h.server.lists.L1.push('NVDA');
    h.server.lists.L1 = h.server.lists.L1.filter((e) => e !== 'QQQ'); // removed elsewhere

    await store().syncWithRemote();

    expect(store().symbols).toEqual(['IWM', 'SPY', 'NVDA']);
  });

  it('a stale reorder cannot resurrect removed symbols or drop current ones', async () => {
    await loadList('L1');
    const stale = ['IWM', 'SPY', 'QQQ'];
    store().removeSymbol('QQQ');
    store().addSymbol('NVDA');
    store().reorderSymbols(stale);

    expect(store().symbols).toEqual(['IWM', 'SPY', 'NVDA']);
  });
});

describe('persisted state migration', () => {
  it('loads legacy (unversioned) localStorage and still pushes its pending ops to the right list', async () => {
    localStorage.setItem('watchlist-storage', JSON.stringify({
      state: {
        symbols: ['QQQ', 'IWM', 'TSLA'],
        markedSymbols: ['QQQ'],
        pendingAdditions: ['TSLA'],
        pendingDeletions: ['SPY'],
        remoteWatchlistId: 'L1',
        availableWatchlists: [{ id: 'L1', name: 'List L1' }, { id: 'L2', name: 'List L2' }],
      },
      version: 0,
    }));
    await useWatchlistStore.persist.rehydrate();

    expect(store().symbols).toEqual(['QQQ', 'IWM', 'TSLA']);
    expect(store().markedSymbols).toEqual(['QQQ']);
    expect(store().remoteWatchlistId).toBe('L1');

    await store().syncWithRemote();
    expect(h.server.lists.L1).toEqual(['QQQ', 'IWM', 'TSLA']);
    expect(h.server.lists.L2).toEqual(['AAPL', 'MSFT']);
    localStorage.removeItem('watchlist-storage');
  });
});
