import { tzForDetails, type TickerTz } from '../lib/timezones';
import { useInstrumentDetailsStore } from '../store/useInstrumentDetailsStore';

/**
 * `getTzForTicker` for components and hooks: re-renders when the market details
 * that classify the instrument arrive. The chart's price-format hook is what
 * requests them.
 */
export function useTickerTz(ticker: string): TickerTz {
  return useInstrumentDetailsStore(state => tzForDetails(state.details[ticker]));
}
