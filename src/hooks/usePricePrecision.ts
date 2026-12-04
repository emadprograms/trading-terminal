import { useCallback, useEffect } from 'react';
import { useInstrumentStore, selectPrecision } from '../store/useInstrumentStore';
import { useSessionStore } from '../store/useSessionStore';

/** Asks for market details of the epics on screen (again after a new session). */
export function useMarketDetails(epics: readonly string[]) {
  const sessionToken = useSessionStore(state => state.cst);
  const key = epics.filter(Boolean).join(',');
  useEffect(() => {
    if (key) useInstrumentStore.getState().requestDetails(key.split(','));
  }, [key, sessionToken]);
}

/** Decimals to format `prices` of one instrument with. */
export function usePricePrecision(epic: string, ...prices: (number | undefined)[]): number {
  useMarketDetails([epic]);
  return useInstrumentStore(state => selectPrecision(state, epic, ...prices));
}

/** Like `usePricePrecision`, for a list of instruments. */
export function usePrecisionLookup(epics: readonly string[]) {
  useMarketDetails(epics);
  const declared = useInstrumentStore(state => state.declared);
  const observed = useInstrumentStore(state => state.observed);
  return useCallback(
    (epic: string, ...prices: (number | undefined)[]) => selectPrecision({ declared, observed }, epic, ...prices),
    [declared, observed],
  );
}
