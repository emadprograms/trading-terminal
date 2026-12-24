import { applySavedDrawings, loadDrawings, onDrawingsSaved } from '../hooks/useDrawings';
import { useDailyLossStore } from '../store/dailyLossGuard';
import { applySavedAlerts, savedAlerts, useAlertStore } from '../store/useAlertStore';
import { useJournalStore } from '../store/useJournalStore';
import { DEFAULT_SIZING_RULES, useSettingsStore, type SizingRules } from '../store/useSettingsStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { RemoteState, SetupApi, SetupPart, StateEntry } from './setupSync';

/**
 * What is shared between browsers through the Mac, and how each part is read and set.
 *
 * Not shared: the login and session, positions and orders (they come from the broker), the
 * watchlist (Capital.com keeps it), and what belongs to one screen (panel sizes, open panels).
 */

type Fields = Record<string, unknown>;

/** Only fields this version knows, and only with the kind of value it expects. */
function knownFields(value: unknown, like: Fields): Fields {
  const out: Fields = {};
  if (typeof value !== 'object' || value === null) return out;
  for (const [key, example] of Object.entries(like)) {
    const v = (value as Fields)[key];
    const isObject = typeof v === 'object' && v !== null && !Array.isArray(v);
    if (typeof example === 'object' ? isObject : typeof v === typeof example) out[key] = v;
  }
  return out;
}

const pickFrom = <T extends object, K extends keyof T>(state: T, keys: readonly K[]): Pick<T, K> =>
  Object.fromEntries(keys.map((key) => [key, state[key]])) as Pick<T, K>;

interface StoreLike<T> {
  getState: () => T;
  getInitialState: () => T;
  setState: (partial: Partial<T>) => void;
  subscribe: (listener: () => void) => () => void;
}

function storePart<T extends object>(key: string, live: boolean, store: StoreLike<T>, keys: readonly (keyof T)[]): SetupPart {
  const defaults = () => pickFrom(store.getInitialState(), keys);
  return {
    key,
    live,
    pick: () => pickFrom(store.getState(), keys),
    defaults,
    apply: (value) => store.setState(knownFields(value, defaults() as Fields) as Partial<T>),
    subscribe: (onChange) => store.subscribe(onChange),
  };
}

/** Limits reach open pages at once; how orders are sized waits for the next open (see `live`). */
const LIMITS = ['liveMaxShares', 'liveMaxValue', 'dailyLossLimit'] as const;
const SIZING = ['byRisk', 'riskDollars'] as const;

const sizing = <K extends keyof SizingRules>(keys: readonly K[]) => pickFrom({ ...DEFAULT_SIZING_RULES, ...useSettingsStore.getState().sizingRules }, keys);

/** A settings part that also carries some of the sizing rules, under `rules`. */
function settingsPart(key: string, live: boolean, keys: Parameters<typeof storePart<ReturnType<typeof useSettingsStore.getState>>>[3], rules: readonly (keyof SizingRules)[]): SetupPart {
  const part = storePart(key, live, useSettingsStore, keys);
  return {
    ...part,
    pick: () => ({ ...part.pick(), rules: sizing(rules) }),
    defaults: () => ({ ...part.defaults(), rules: pickFrom(DEFAULT_SIZING_RULES, rules) }),
    apply: (value) => {
      part.apply(value);
      const patch = knownFields((value as Fields | null)?.rules, pickFrom(DEFAULT_SIZING_RULES, rules) as Fields);
      useSettingsStore.getState().updateSizingRules(patch as Partial<SizingRules>);
    },
  };
}

export function setupParts(): SetupPart[] {
  const alertDefaults = { alerts: [], defaultSide: 'bid', defaultRepeat: 'once', defaultCrossing: 'both', defaultTrigger: 'touch' };
  return [
    settingsPart('settings', true, ['chartSettings', 'showPriorDay', 'showVwap', 'showAtr'], LIMITS),
    settingsPart('orders', false, ['orderSettings', 'bracketDefaults'], SIZING),
    storePart('layout', false, useWorkspaceStore, ['tickers', 'groups', 'groupTickers', 'timeframes', 'indicators']),
    storePart('appearance', true, useWorkspaceStore, ['theme', 'bottomBarFigures', 'clockTimeZone']),
    {
      key: 'alerts',
      live: true,
      pick: savedAlerts,
      defaults: () => alertDefaults,
      apply: (value) => applySavedAlerts(value),
      subscribe: (onChange) => useAlertStore.subscribe(onChange),
    },
    {
      key: 'drawings',
      live: true,
      pick: () => loadDrawings(),
      defaults: () => ({}),
      apply: applySavedDrawings,
      subscribe: onDrawingsSaved,
    },
    storePart('journal', true, useJournalStore, ['trades', 'risks']),
    {
      key: 'dailyLoss',
      live: true,
      pick: () => ({ hit: useDailyLossStore.getState().hit }),
      defaults: () => ({ hit: null }),
      apply: (value) => {
        const hit = (value as { hit?: { key?: unknown; limit?: unknown } } | null)?.hit;
        useDailyLossStore.setState({
          hit: typeof hit?.key === 'string' && typeof hit.limit === 'number' ? { key: hit.key, limit: hit.limit } : null,
        });
      },
      subscribe: (onChange) => useDailyLossStore.subscribe(onChange),
    },
  ];
}

const REQUEST_TIMEOUT_MS = 10_000;
/** Tells this page from another tab. (crypto.randomUUID is missing on a plain http:// address.) */
const PAGE_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

async function call(method: string, query: string, body?: object, options: { signal?: AbortSignal; keepalive?: boolean } = {}): Promise<Response> {
  return fetch(`/api/state${query}`, {
    method,
    cache: 'no-store',
    keepalive: options.keepalive,
    signal: options.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
}

const refused = (res: Response) => new Error(`/api/state answered ${res.status}`);

export const macSetupApi: SetupApi = {
  async read(since, signal) {
    const res = await call('GET', `?since=${since}&page=${PAGE_ID}`, undefined, { signal });
    if (!res.ok) throw refused(res);
    const body = await res.json() as RemoteState;
    if (typeof body?.id !== 'string' || typeof body.rev !== 'number' || typeof body.entries !== 'object' || !body.entries) throw new Error('/api/state answered something else');
    return body;
  },
  async save(key, baseRev, value, last) {
    const res = await call('PUT', '', { key, baseRev, value }, { keepalive: last });
    if (res.status === 409) return { current: await res.json() as StateEntry };
    if (!res.ok) throw refused(res);
    return { rev: (await res.json() as { rev: number }).rev };
  },
  async keepBrowserCopy(copy) {
    const res = await call('POST', '', { browserCopy: copy });
    if (!res.ok) throw refused(res);
  },
  async pageClosed() {
    await call('POST', '', { pageClosed: PAGE_ID }, { keepalive: true });
  },
};
