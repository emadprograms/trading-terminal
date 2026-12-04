import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { toast } from 'sonner';
import { watchlistApi } from '../services/watchlist';

/** Unsynced local edits for one remote watchlist. An epic is never in both lists. */
export interface PendingOps {
  additions: string[];
  deletions: string[];
}

export type AddSymbolResult = 'added' | 'duplicate' | 'invalid' | 'full';

interface WatchlistItem {
  id: string;
  name: string;
}

interface WatchlistState {
  /** Contents of the watchlist identified by `remoteWatchlistId`, in display order. */
  symbols: string[];
  markedSymbols: string[];
  /**
   * Unsynced edits keyed by remote watchlist id. Edits made before any list id is
   * known are kept under UNASSIGNED_WATCHLIST_KEY and attached to the first list
   * a sync resolves.
   */
  pendingOps: Record<string, PendingOps>;
  isInitialized: boolean;
  /** Id of the watchlist whose contents are currently in `symbols`. */
  remoteWatchlistId: string | null;
  /** Watchlist the user switched to that has not finished loading yet. */
  requestedWatchlistId: string | null;
  availableWatchlists: WatchlistItem[];
  addSymbol: (symbol: string) => AddSymbolResult;
  removeSymbol: (symbol: string) => void;
  reorderSymbols: (symbols: string[]) => void;
  toggleMark: (symbol: string) => void;
  setActiveWatchlist: (id: string) => Promise<void>;
  syncWithRemote: () => Promise<void>;
}

type PersistedWatchlistState = Pick<
  WatchlistState,
  'symbols' | 'markedSymbols' | 'pendingOps' | 'remoteWatchlistId' | 'availableWatchlists'
>;

export const MAX_SYMBOLS = 40;
export const UNASSIGNED_WATCHLIST_KEY = '__unassigned__';
const PERSIST_VERSION = 1;

// Capital.com epics are short upper-case identifiers (AAPL, US500, OIL_CRUDE, ...).
// Anything else can never be added remotely and, because the epic is used as a URL
// path segment on DELETE, must not be sent at all.
const EPIC_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,39}$/;

export function normalizeEpic(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const epic = raw.trim().toUpperCase();
  return EPIC_PATTERN.test(epic) ? epic : null;
}

const uniq = (items: string[]) => Array.from(new Set(items));

function normalizeEpicList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return uniq(raw.map(normalizeEpic).filter((e): e is string => e !== null));
}

const EMPTY_OPS: PendingOps = { additions: [], deletions: [] };

const queueKeyFor = (state: { remoteWatchlistId: string | null }) =>
  state.remoteWatchlistId ?? UNASSIGNED_WATCHLIST_KEY;

function updateQueue(
  all: Record<string, PendingOps>,
  key: string,
  update: (ops: PendingOps) => PendingOps,
): Record<string, PendingOps> {
  const next = update(all[key] ?? EMPTY_OPS);
  const copy = { ...all };
  if (next.additions.length === 0 && next.deletions.length === 0) delete copy[key];
  else copy[key] = next;
  return copy;
}

function mergeQueues(base: PendingOps, later: PendingOps): PendingOps {
  return {
    additions: uniq([...base.additions.filter((e) => !later.deletions.includes(e)), ...later.additions]),
    deletions: uniq([...base.deletions.filter((e) => !later.additions.includes(e)), ...later.deletions]),
  };
}

// Adds whose PUT is on the wire right now, keyed by queue key + epic. Removing such a
// symbol must queue a DELETE, because the PUT may land after the user removed it.
const inFlightAdds = new Set<string>();
const flightKey = (queueKey: string, epic: string) => `${queueKey}\u0000${epic}`;

// ---------------------------------------------------------------------------
// Remote response parsing
// ---------------------------------------------------------------------------

interface ParsedIndex {
  available: WatchlistItem[];
  /** Older single-list response shape: the index already contains the epics. */
  single: { id: string | null; epics: string[] } | null;
}

function parseIndex(data: any): ParsedIndex {
  if (data && Array.isArray(data.watchlists) && data.watchlists.length > 0) {
    return {
      available: data.watchlists.map((w: any) => ({ id: w.id, name: w.name || w.id })),
      single: null,
    };
  }
  if (data && Array.isArray(data.epics)) {
    return {
      available: [{ id: data.id || 'default', name: data.name || 'My Watchlist' }],
      single: { id: data.id || null, epics: normalizeEpicList(data.epics) },
    };
  }
  return { available: [], single: null };
}

function extractEpics(listData: any, id: string): string[] {
  let extracted: unknown[] = [];
  if (Array.isArray(listData)) {
    extracted = typeof listData[0] === 'string' ? listData : listData.map((m: any) => m?.epic || m);
  } else if (listData) {
    const activeList = listData.watchlists
      ? listData.watchlists.find((w: any) => w.id === id)
      : listData;
    if (activeList) {
      if (Array.isArray(activeList.epics)) extracted = activeList.epics;
      else if (Array.isArray(activeList.markets)) extracted = activeList.markets.map((m: any) => m?.epic);
      else if (Array.isArray(activeList.instruments)) extracted = activeList.instruments.map((m: any) => m?.epic);
      else if (activeList.epic) extracted = [activeList.epic];
    }
  }
  return normalizeEpicList(extracted);
}

// ---------------------------------------------------------------------------
// Error classification
// ---------------------------------------------------------------------------

/**
 * src/services/watchlist.ts rethrows ky HTTPErrors as plain Errors, so the status
 * only survives in the message ("Request failed with status code 404 Not Found: ...").
 */
function httpStatusOf(error: unknown): number | null {
  const e = error as any;
  const direct = e?.status ?? e?.response?.status;
  if (typeof direct === 'number') return direct;
  const match = typeof e?.message === 'string' ? e.message.match(/status code (\d{3})/) : null;
  return match ? Number(match[1]) : null;
}

type Outcome = 'done' | 'drop' | 'retry' | 'abort';

function classifyFailure(error: unknown, op: 'add' | 'remove'): Outcome {
  const status = httpStatusOf(error);
  if (status === null) return 'retry'; // network error / timeout
  if (op === 'remove' && status === 404) return 'done'; // already gone
  if (op === 'add' && status === 409) return 'done'; // already there
  if (status === 401 || status === 429) return 'abort'; // session expired / rate limited
  if (status === 408) return 'retry';
  if (status >= 400 && status < 500) return 'drop'; // will never succeed
  return 'retry'; // 5xx
}

const describeError = (error: unknown) => {
  const status = httpStatusOf(error);
  return status ? `HTTP ${status}` : (error as any)?.message || 'unknown error';
};

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

type Get = () => WatchlistState;
type SetState = (
  partial: Partial<WatchlistState> | ((state: WatchlistState) => Partial<WatchlistState>),
) => void;

interface SyncContext {
  aborted: boolean;
  retryLater: string[];
}

/**
 * Push one queue to one remote list. Each item is removed from the CURRENT queue as
 * soon as it is settled, so a failure never re-sends items that already succeeded and
 * edits made meanwhile are left alone. `remote` is updated in place to mirror the
 * server so later decisions (and the final merge) see the post-sync contents.
 */
async function pushQueue(
  get: Get,
  set: SetState,
  queueKey: string,
  listId: string,
  remote: Set<string>,
  ctx: SyncContext,
) {
  const queued = (field: keyof PendingOps) => get().pendingOps[queueKey]?.[field] ?? [];
  const settle = (field: keyof PendingOps, epic: string) =>
    set((s) => ({
      pendingOps: updateQueue(s.pendingOps, queueKey, (q) => ({
        ...q,
        [field]: q[field].filter((e) => e !== epic),
      })),
    }));
  const fail = (op: 'add' | 'remove', field: keyof PendingOps, epic: string, error: unknown) => {
    const outcome = classifyFailure(error, op);
    if (outcome === 'done') {
      if (op === 'add') remote.add(epic);
      else remote.delete(epic);
      settle(field, epic);
    } else if (outcome === 'drop') {
      settle(field, epic);
      const verb = op === 'add' ? `add ${epic} to` : `remove ${epic} from`;
      toast.error(`Couldn't ${verb} the watchlist (${describeError(error)}). The change was discarded.`);
    } else {
      ctx.retryLater.push(`${op} ${epic}`);
      if (outcome === 'abort') ctx.aborted = true;
    }
  };

  // Deletions first so a full remote list has room for the additions.
  for (const epic of [...queued('deletions')]) {
    if (ctx.aborted) return;
    if (!queued('deletions').includes(epic)) continue; // re-added meanwhile
    if (!remote.has(epic)) {
      settle('deletions', epic); // already gone remotely
      continue;
    }
    try {
      await watchlistApi.removeEpicFromWatchlist(epic, listId);
      remote.delete(epic);
      settle('deletions', epic);
    } catch (error) {
      console.warn(`[useWatchlistStore] Failed to remove ${epic}:`, error);
      fail('remove', 'deletions', epic, error);
    }
  }

  for (const epic of [...queued('additions')]) {
    if (ctx.aborted) return;
    if (!queued('additions').includes(epic)) continue; // removed meanwhile
    if (remote.has(epic)) {
      settle('additions', epic); // already exists remotely
      continue;
    }
    const flight = flightKey(queueKey, epic);
    inFlightAdds.add(flight);
    try {
      await watchlistApi.addEpicToWatchlist(epic, listId);
      remote.add(epic);
      settle('additions', epic);
    } catch (error) {
      console.warn(`[useWatchlistStore] Failed to add ${epic}:`, error);
      fail('add', 'additions', epic, error);
    } finally {
      inFlightAdds.delete(flight);
    }
  }
}

async function runSync(get: Get, set: SetState): Promise<void> {
  const start = get();
  const startRequest = start.requestedWatchlistId;
  const wanted = startRequest ?? start.remoteWatchlistId;

  let available: WatchlistItem[];
  let target: string;
  let remoteEpics: string[];
  try {
    const index = parseIndex(await watchlistApi.fetchWatchlist());
    available = index.available;
    let resolved: string | null;
    if (index.single) {
      resolved = index.single.id;
      remoteEpics = index.single.epics;
    } else {
      const ids = available.map((w) => w.id);
      resolved =
        wanted && ids.includes(wanted) ? wanted
        : start.remoteWatchlistId && ids.includes(start.remoteWatchlistId) ? start.remoteWatchlistId
        : ids[0] ?? null;
      remoteEpics = resolved ? extractEpics(await watchlistApi.getWatchlist(resolved), resolved) : [];
    }
    if (!resolved) throw new Error('Watchlist ID is missing');
    target = resolved;
  } catch (error) {
    // Loading failed: keep showing the current list and abandon the switch that
    // triggered this run (unless the user has already picked something else).
    if (startRequest !== null && get().requestedWatchlistId === startRequest) {
      set({ requestedWatchlistId: null });
    }
    throw error;
  }

  const ctx: SyncContext = { aborted: false, retryLater: [] };
  const remote = new Set(remoteEpics);

  await pushQueue(get, set, target, target, remote, ctx);
  await pushQueue(get, set, UNASSIGNED_WATCHLIST_KEY, target, remote, ctx);

  // Edits queued for other lists (e.g. made before a switch) go to their own list.
  const availableIds = new Set(available.map((w) => w.id));
  for (const key of Object.keys(get().pendingOps)) {
    if (ctx.aborted) break;
    if (key === target || key === UNASSIGNED_WATCHLIST_KEY || !availableIds.has(key)) continue;
    try {
      const otherRemote = new Set(extractEpics(await watchlistApi.getWatchlist(key), key));
      await pushQueue(get, set, key, key, otherRemote, ctx);
    } catch (error) {
      console.warn(`[useWatchlistStore] Failed to load watchlist ${key}:`, error);
      ctx.retryLater.push(`watchlist ${key}`);
      if (classifyFailure(error, 'add') === 'abort') ctx.aborted = true;
    }
  }

  set((s) => {
    const next: Partial<WatchlistState> = { availableWatchlists: available, isInitialized: true };
    // The user picked another list while this run was loading: leave the display alone,
    // the follow-up run scheduled by setActiveWatchlist will load the new choice.
    if (s.requestedWatchlistId !== startRequest) return next;

    let pendingOps = s.pendingOps;
    const unassigned = pendingOps[UNASSIGNED_WATCHLIST_KEY];
    if (unassigned) {
      pendingOps = updateQueue(pendingOps, target, (q) => mergeQueues(q, unassigned));
      pendingOps = updateQueue(pendingOps, UNASSIGNED_WATCHLIST_KEY, () => EMPTY_OPS);
    }
    const q = pendingOps[target] ?? EMPTY_OPS;
    const present = (epic: string) =>
      q.additions.includes(epic) || (remote.has(epic) && !q.deletions.includes(epic));
    const candidates = [...remote, ...q.additions].filter(present);
    // Same list: keep the user's order for symbols that survive, append the rest.
    const ordered =
      s.remoteWatchlistId === target
        ? uniq([...s.symbols.filter(present), ...candidates])
        : uniq(candidates);

    return {
      ...next,
      symbols: ordered.slice(0, MAX_SYMBOLS),
      pendingOps,
      remoteWatchlistId: target,
      requestedWatchlistId: null,
    };
  });

  if (ctx.retryLater.length > 0) {
    throw new Error(
      `Watchlist sync incomplete: ${ctx.retryLater.join(', ')} will be retried on the next sync`,
    );
  }
}

// Single-flight: at most one sync runs at a time; calls made while one is running share
// a single follow-up run that starts when it finishes and sees the latest state.
let activeSync: Promise<void> | null = null;
let followUpSync: Promise<void> | null = null;

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/** v0 (unversioned) stored global pendingAdditions/pendingDeletions arrays. */
export function migrateWatchlistState(persisted: unknown, version: number): PersistedWatchlistState {
  const state: Record<string, any> =
    persisted && typeof persisted === 'object' ? { ...(persisted as Record<string, unknown>) } : {};
  if (version < 1) {
    const listId = typeof state.remoteWatchlistId === 'string' ? state.remoteWatchlistId : null;
    const additions = normalizeEpicList(state.pendingAdditions);
    const deletions = normalizeEpicList(state.pendingDeletions).filter((e) => !additions.includes(e));
    delete state.pendingAdditions;
    delete state.pendingDeletions;
    state.pendingOps =
      additions.length > 0 || deletions.length > 0
        ? { [listId ?? UNASSIGNED_WATCHLIST_KEY]: { additions, deletions } }
        : {};
  }
  return state as PersistedWatchlistState;
}

export const useWatchlistStore = create<WatchlistState>()(
  persist(
    (set, get) => ({
      symbols: ['SPY', 'QQQ', 'IWM', 'AAPL', 'MSFT', 'TSLA', 'NVDA'],
      markedSymbols: [],
      pendingOps: {},
      isInitialized: false,
      remoteWatchlistId: null,
      requestedWatchlistId: null,
      availableWatchlists: [],

      setActiveWatchlist: (id: string) => {
        const state = get();
        const request = id === state.remoteWatchlistId ? null : id;
        if (request === null && state.requestedWatchlistId === null) return Promise.resolve();
        // Symbols stay as they are until the new list has actually been fetched.
        set({ requestedWatchlistId: request });
        return get()
          .syncWithRemote()
          .catch((error: any) => {
            console.error('[useWatchlistStore] setActiveWatchlist error:', error);
            const loaded = get().remoteWatchlistId === id;
            toast.error(
              loaded
                ? error?.message || 'Watchlist sync failed'
                : `Couldn't load watchlist: ${error?.message || 'request failed'}`,
            );
          });
      },

      addSymbol: (symbol) => {
        const epic = normalizeEpic(symbol);
        if (!epic) {
          console.warn(`[useWatchlistStore] Rejected invalid symbol: ${JSON.stringify(symbol)}`);
          return 'invalid';
        }
        const state = get();
        if (state.symbols.includes(epic)) return 'duplicate';
        if (state.symbols.length >= MAX_SYMBOLS) {
          console.warn(`Watchlist is full (max ${MAX_SYMBOLS} symbols)`);
          return 'full';
        }
        const key = queueKeyFor(state);
        set((s) => ({
          symbols: [...s.symbols, epic],
          pendingOps: updateQueue(s.pendingOps, key, (q) => ({
            additions: q.additions.includes(epic) ? q.additions : [...q.additions, epic],
            deletions: q.deletions.filter((e) => e !== epic),
          })),
        }));
        return 'added';
      },

      removeSymbol: (symbol) => {
        set((s) => {
          const target =
            s.symbols.find((x) => x === symbol) ??
            s.symbols.find((x) => x === String(symbol ?? '').trim().toUpperCase());
          if (target === undefined) return s;
          const epic = normalizeEpic(target);
          const key = queueKeyFor(s);
          const pendingOps = epic
            ? updateQueue(s.pendingOps, key, (q) => {
                // A never-synced add only needs cancelling, unless its PUT is on the wire.
                const onRemote = !q.additions.includes(epic) || inFlightAdds.has(flightKey(key, epic));
                return {
                  additions: q.additions.filter((e) => e !== epic),
                  deletions: onRemote && !q.deletions.includes(epic) ? [...q.deletions, epic] : q.deletions,
                };
              })
            : s.pendingOps; // an invalid legacy entry can never exist remotely
          return { symbols: s.symbols.filter((x) => x !== target), pendingOps };
        });
      },

      reorderSymbols: (order) => {
        set((s) => {
          // `order` may be stale (computed before a concurrent add/remove/sync):
          // never resurrect removed symbols or drop ones that were added since.
          const current = new Set(s.symbols);
          const ordered = uniq(order.filter((x) => current.has(x)));
          return { symbols: [...ordered, ...s.symbols.filter((x) => !ordered.includes(x))] };
        });
      },

      toggleMark: (symbol) => {
        set((state) => ({
          markedSymbols: state.markedSymbols.includes(symbol)
            ? state.markedSymbols.filter((s) => s !== symbol)
            : [...state.markedSymbols, symbol],
        }));
      },

      syncWithRemote: () => {
        if (!activeSync) {
          activeSync = runSync(get, set)
            .catch((error) => {
              console.error('[useWatchlistStore] syncWithRemote error:', error);
              throw error;
            })
            .finally(() => {
              activeSync = null;
            });
          return activeSync;
        }
        if (!followUpSync) {
          followUpSync = activeSync
            .catch(() => undefined)
            .then(() => {
              followUpSync = null;
              return get().syncWithRemote();
            });
        }
        return followUpSync;
      },
    }),
    {
      name: 'watchlist-storage',
      version: PERSIST_VERSION,
      storage: createJSONStorage(() => localStorage),
      partialize: (state): PersistedWatchlistState => ({
        symbols: state.symbols,
        markedSymbols: state.markedSymbols,
        pendingOps: state.pendingOps,
        remoteWatchlistId: state.remoteWatchlistId,
        availableWatchlists: state.availableWatchlists,
      }),
      migrate: migrateWatchlistState,
    },
  ),
);
