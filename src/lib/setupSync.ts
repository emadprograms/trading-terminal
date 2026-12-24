import { merge3, sameState } from './merge3';

/**
 * Keeps this browser's setup the same as the one saved on the Mac (api/state.ts).
 *
 * Every browser still keeps its own copy, so the terminal opens and works when the Mac's copy
 * cannot be reached. The Mac's copy is what they share:
 *  - on opening the page it is loaded before anything is drawn (openSetup);
 *  - a change here is sent there half a second later;
 *  - changes made on other devices are picked up every few seconds.
 *
 * Changes are merged, not overwritten: only what this page changed since it last agreed with the
 * Mac is laid over the Mac's copy (merge3.ts).
 *
 * The first time a browser meets a setup that is already on the Mac, whatever only this browser
 * has is added to it, and where both have a different value the Mac's counts. What the browser had
 * is saved on the Mac first; if that fails, the browser keeps its own setup and tries again on the
 * next open.
 */

export interface SetupPart {
  key: string;
  /** The value to share now. Must not include anything that changes with every price. */
  pick: () => object;
  /** What `pick` gives in a browser where nothing was ever set. */
  defaults: () => object;
  apply: (value: unknown) => void;
  /** Calls back after any change that may alter `pick`. */
  subscribe: (onChange: () => void) => () => void;
  /**
   * Changes made elsewhere are taken over while the page is open. Without it they wait for the
   * next open: a chart must not jump to another symbol, or an order size change, in the middle of
   * something because of what is done on another device.
   */
  live: boolean;
}

export interface StateEntry { rev: number; value: unknown }
export interface RemoteState { id: string; rev: number; entries: Record<string, StateEntry | undefined> }

export interface SetupApi {
  read(since: number, signal?: AbortSignal): Promise<RemoteState>;
  /** The new revision, or the current entry when the part moved on since `baseRev`. */
  save(key: string, baseRev: number, value: unknown, last?: boolean): Promise<{ rev: number } | { current: StateEntry }>;
  keepBrowserCopy(copy: Record<string, unknown>): Promise<void>;
  /** This page is closing. */
  pageClosed?(): Promise<void>;
}

export const SAVE_DELAY_MS = 500;
export const CHECK_EVERY_MS = 5_000;
export const RETRY_MS = 5_000;
/** How long opening the page waits for the Mac's copy. */
export const OPEN_TIMEOUT_MS = 2_500;
/** Bookkeeping in this browser: which parts have joined, and changes not confirmed yet. */
export const SYNC_STORAGE_KEY = 'setup-sync';

interface Memory {
  /** Parts this browser shares with the Mac already. */
  joined: Record<string, true>;
  /** Parts changed here and not confirmed saved, with the value the change started from. */
  pending: Record<string, { base: unknown }>;
}

interface PartState {
  part: SetupPart;
  /** False until the Mac's copy of this part was seen by this page. Nothing is sent before that. */
  ready: boolean;
  /** The value this page and the Mac last agreed on; differences from it are this page's changes. */
  base: unknown;
  server: StateEntry;
  timer: ReturnType<typeof setTimeout> | null;
  saving: boolean;
}

export function createSetupSync(
  parts: SetupPart[],
  api: SetupApi,
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage,
) {
  const states = new Map<string, PartState>(parts.map((part) => [part.key, {
    part, ready: false, base: undefined, server: { rev: 0, value: undefined }, timer: null, saving: false,
  }]));
  let remoteId: string | null = null;
  let cursor = 0;
  let stopped = false;
  let checking = false;
  const stops: (() => void)[] = [];

  const memory: Memory = (() => {
    try {
      const saved = JSON.parse(storage?.getItem(SYNC_STORAGE_KEY) ?? 'null');
      return { joined: { ...saved?.joined }, pending: { ...saved?.pending } };
    } catch {
      return { joined: {}, pending: {} };
    }
  })();
  const remember = () => {
    try {
      storage?.setItem(SYNC_STORAGE_KEY, JSON.stringify(memory));
    } catch {
      // Storage full or blocked: a change made in the last half second may be missed on reload.
    }
  };
  const setPending = (key: string, base: unknown) => {
    if (memory.pending[key] && sameState(memory.pending[key].base, base)) return;
    memory.pending[key] = { base: base ?? null };
    remember();
  };
  const clearPending = (key: string) => {
    if (!memory.pending[key]) return;
    delete memory.pending[key];
    remember();
  };

  const applyIfNew = (part: SetupPart, value: unknown) => {
    if (value !== undefined && !sameState(part.pick(), value)) part.apply(value);
  };

  /** Compare with what the Mac has and send the difference, if any, after `delay`. */
  function schedule(s: PartState, delay = SAVE_DELAY_MS) {
    if (stopped || !s.ready || s.timer !== null) return;
    s.timer = setTimeout(() => {
      s.timer = null;
      void save(s);
    }, delay);
  }

  async function save(s: PartState): Promise<void> {
    if (s.saving || !s.ready) return;
    s.saving = true;
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        const mine = s.part.pick();
        if (sameState(s.base, mine)) {
          clearPending(s.part.key);
          return;
        }
        const value = merge3(s.base, mine, s.server.value, 'mine');
        if (sameState(value, s.server.value)) {
          s.base = mine;
          continue;
        }
        setPending(s.part.key, s.base);
        const result = await api.save(s.part.key, s.server.rev, value);
        if (stopped) return;
        if ('rev' in result) {
          s.server = { rev: result.rev, value };
          if (s.part.live) {
            // Anything changed while it was being sent stays on top of what was sent.
            applyIfNew(s.part, merge3(mine, s.part.pick(), value, 'mine'));
            s.base = value;
          } else {
            s.base = mine;
          }
        } else {
          takeOver(s, result.current);
        }
      }
      schedule(s);
    } catch {
      // The Mac did not answer. The change stays here, marked as not sent.
      schedule(s, RETRY_MS);
    } finally {
      s.saving = false;
    }
  }

  /** A newer copy of one part arrived while the page is open. */
  function takeOver(s: PartState, entry: StateEntry) {
    s.server = entry;
    if (!s.part.live) return;
    applyIfNew(s.part, merge3(s.base, s.part.pick(), entry.value, 'mine'));
    s.base = entry.value;
  }

  /** First contact of this page with the Mac's copy of these parts. */
  async function meet(list: PartState[], remote: RemoteState, opening: boolean, signal?: AbortSignal): Promise<void> {
    const plans: { s: PartState; entry?: StateEntry; mine: object; next: unknown; base: unknown }[] = [];
    for (const s of list) {
      const { key, live } = s.part;
      const entry = remote.entries[key];
      const joined = !!memory.joined[key];
      // Joining changes what is on screen; a part that is not live only does that on opening.
      if (!opening && !live && !joined && entry) continue;
      const mine = s.part.pick();
      if (!entry) {
        plans.push({ s, mine, next: mine, base: s.part.defaults() });
      } else if (!joined) {
        plans.push({ s, entry, mine, next: merge3(s.part.defaults(), mine, entry.value, 'theirs'), base: entry.value });
      } else {
        const from = memory.pending[key] ? memory.pending[key].base : mine;
        plans.push({ s, entry, mine, next: merge3(from, mine, entry.value, 'mine'), base: opening || live ? entry.value : from });
      }
    }

    const joining = plans.filter(({ s, entry }) => entry && !memory.joined[s.part.key]);
    if (joining.some(({ s, mine, next }) => !sameState(mine, s.part.defaults()) && !sameState(mine, next))) {
      await api.keepBrowserCopy(Object.fromEntries(joining.map(({ s, mine }) => [s.part.key, mine])));
      // Too late to change the page before it is drawn: the next check joins the live parts.
      if (stopped || signal?.aborted) return;
    }

    for (const { s, entry, next, base } of plans) {
      if (entry && (opening || s.part.live)) applyIfNew(s.part, next);
      s.server = entry ?? { rev: 0, value: undefined };
      s.base = base;
      s.ready = true;
      memory.joined[s.part.key] = true;
      schedule(s, 0);
    }
    remember();
  }

  async function check(opening = false, signal?: AbortSignal): Promise<void> {
    if (checking || stopped) return;
    checking = true;
    try {
      let remote = await api.read(cursor, signal);
      if (stopped || signal?.aborted) return;
      const replaced = (remoteId !== null && remote.id !== remoteId) || remote.rev < cursor;
      if (replaced) {
        // The file on the Mac was replaced (deleted, or a backup put back): read all of it.
        remote = await api.read(0, signal);
        if (stopped || signal?.aborted) return;
        for (const s of states.values()) {
          if (s.ready && !s.saving && !remote.entries[s.part.key]) {
            s.server = { rev: 0, value: undefined };
            s.base = s.part.defaults();
            schedule(s);
          }
        }
      }
      // While a save is on its way its answer decides; the same news comes again next time.
      if ([...states.values()].some((s) => s.saving)) return;
      const waiting = [...states.values()].filter((s) => !s.ready);
      for (const s of states.values()) {
        const entry = remote.entries[s.part.key];
        if (!s.ready || !entry || (entry.rev === s.server.rev && !replaced)) continue;
        takeOver(s, entry);
        schedule(s);
      }
      if (waiting.length) await meet(waiting, cursor === 0 || replaced ? remote : await api.read(0, signal), opening, signal);
      remoteId = remote.id;
      cursor = remote.rev;
    } finally {
      checking = false;
    }
  }

  return {
    /** Load the Mac's setup. Resolves in OPEN_TIMEOUT_MS at the latest, also when that fails. */
    async open(): Promise<void> {
      const abort = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(() => { abort.abort(); resolve(); }, OPEN_TIMEOUT_MS);
      });
      await Promise.race([
        check(true, abort.signal).catch((err) => console.warn('[setup] The setup on the Mac could not be read; using the one in this browser.', err)),
        late,
      ]);
      clearTimeout(timer);
    },

    /** Start sending changes and looking for changes made elsewhere. */
    start(): () => void {
      for (const s of states.values()) stops.push(s.part.subscribe(() => schedule(s)));
      const again = () => { check().catch(() => {}); };
      const interval = setInterval(again, CHECK_EVERY_MS);
      stops.push(() => clearInterval(interval));
      if (typeof document !== 'undefined') {
        const onVisible = () => { if (document.visibilityState === 'visible') again(); };
        document.addEventListener('visibilitychange', onVisible);
        stops.push(() => document.removeEventListener('visibilitychange', onVisible));
      }
      if (typeof window !== 'undefined') {
        const onLeave = () => {
          flush();
          api.pageClosed?.().catch(() => {});
        };
        window.addEventListener('pagehide', onLeave);
        stops.push(() => window.removeEventListener('pagehide', onLeave));
      }
      return () => {
        stopped = true;
        stops.splice(0).forEach((stop) => stop());
        for (const s of states.values()) if (s.timer !== null) clearTimeout(s.timer);
      };
    },
  };

  /** The page is closing: note what was not sent yet, and try to send it. */
  function flush() {
    for (const s of states.values()) {
      if (!s.ready) continue;
      const mine = s.part.pick();
      if (sameState(s.base, mine)) continue;
      setPending(s.part.key, s.base);
      if (!s.saving) api.save(s.part.key, s.server.rev, merge3(s.base, mine, s.server.value, 'mine'), true).catch(() => {});
    }
  }
}
