import { create } from 'zustand';
import { usePriceStore } from './usePriceStore';
import { useSessionStore } from './useSessionStore';
import { marketApi } from '../services/market';
import { DEFAULT_PRECISION, precisionOfPrice } from '../lib/pricePrecision';

/**
 * Price precision per instrument. The broker's market details win; until (or
 * unless) they are known, it is learned from the instrument's own prices.
 */
interface InstrumentState {
  /** Decimals declared by the broker's market details. */
  declared: Record<string, number>;
  /** Decimals learned from candles and quotes. Only grows, so formats do not flicker. */
  observed: Record<string, number>;
  observePrices: (epic: string, prices: Iterable<number>) => void;
  /** Fetches market details for epics not asked about yet; calls are batched. */
  requestDetails: (epics: readonly string[]) => void;
}

/** Capital.com accepts up to 50 epics per market-details request. */
const DETAILS_BATCH_SIZE = 50;

/** Epics already answered or in flight. A failed request removes them, so a later call retries. */
const requested = new Set<string>();
let queue: string[] = [];

async function flushDetailsQueue() {
  const epics = queue;
  queue = [];
  for (let start = 0; start < epics.length; start += DETAILS_BATCH_SIZE) {
    const batch = epics.slice(start, start + DETAILS_BATCH_SIZE);
    try {
      const precisions = await marketApi.fetchPrecisions(batch);
      useInstrumentStore.setState(state => ({ declared: { ...state.declared, ...precisions } }));
    } catch (error) {
      batch.forEach(epic => requested.delete(epic));
      console.warn('[Instruments] Market details unavailable; using price decimals instead:', error);
    }
  }
}

export const useInstrumentStore = create<InstrumentState>((set, get) => ({
  declared: {},
  observed: {},

  observePrices: (epic, prices) => {
    const known = get().observed[epic] ?? 0;
    let precision = known;
    for (const price of prices) precision = Math.max(precision, precisionOfPrice(price));
    if (epic && precision !== known) {
      set(state => ({ observed: { ...state.observed, [epic]: precision } }));
    }
  },

  requestDetails: (epics) => {
    if (!useSessionStore.getState().isAuthenticated) return;
    for (const epic of epics) {
      if (!epic || requested.has(epic)) continue;
      requested.add(epic);
      // The microtask runs after the current batch of effects, so they share one request.
      if (queue.push(epic) === 1) queueMicrotask(flushDetailsQueue);
    }
  },
}));

/** Decimals known for the instrument itself; undefined before any detail or price. */
export function selectKnownPrecision(
  state: Pick<InstrumentState, 'declared' | 'observed'>,
  epic: string,
): number | undefined {
  return state.declared[epic] ?? state.observed[epic];
}

/** Decimals to format `prices` of `epic` with. */
export function selectPrecision(
  state: Pick<InstrumentState, 'declared' | 'observed'>,
  epic: string,
  ...prices: (number | undefined)[]
): number {
  const declared = state.declared[epic];
  if (declared !== undefined) return declared;
  let precision = state.observed[epic] ?? 0;
  for (const price of prices) {
    if (price !== undefined) precision = Math.max(precision, precisionOfPrice(price));
  }
  return precision || DEFAULT_PRECISION;
}

// Every live tick goes through the price store: learn from all of them.
usePriceStore.subscribe?.((state, previous) => {
  for (const epic in state.prices) {
    const quote = state.prices[epic];
    if (quote !== previous.prices[epic]) {
      useInstrumentStore.getState().observePrices(epic, [quote.bid, quote.ask]);
    }
  }
});
