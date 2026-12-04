import { useInstrumentDetailsStore } from '../store/useInstrumentDetailsStore';
import { useMarketDetails } from './usePricePrecision';

/**
 * The currency an instrument is priced in, from the broker's market details;
 * undefined until (or unless) known. Figures computed from price differences are
 * in this currency, not in the account's.
 */
export function useInstrumentCurrency(epic: string): string | undefined {
  return useInstrumentDetailsStore(state => state.details[epic]?.currency);
}

/** Like `useInstrumentCurrency` for a list of instruments; asks for their market details. */
export function useCurrencyLookup(epics: readonly string[]) {
  useMarketDetails(epics);
  const details = useInstrumentDetailsStore(state => state.details);
  return (epic: string): string | undefined => details[epic]?.currency;
}
