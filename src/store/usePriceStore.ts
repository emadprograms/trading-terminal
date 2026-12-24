import { create } from 'zustand';

export interface PriceData {
  bid: number;
  ask: number;
  timestamp: number;
  /** Local time (Date.now()) this quote arrived: how fresh it is, whatever the broker's clock says. */
  receivedAt?: number;
}

/** The broker's last known price, read once with the market details. Not a live quote. */
export interface LastKnownPrice {
  bid: number;
  ask: number;
}

interface PriceState {
  /** Live quotes only, from the price stream. */
  prices: Record<string, PriceData>;
  /**
   * For display until a symbol's first live quote, which can take minutes on a quiet one. Kept
   * apart from `prices` so orders, alerts, candles and P&L never take one for a live quote.
   */
  lastKnown: Record<string, LastKnownPrice>;
  setLastKnown: (quotes: Record<string, LastKnownPrice>) => void;
  updatePrice: (epic: string, bid: number, ask: number, timestamp: number) => void;
  clearPrice: (epic: string) => void;
}

export const usePriceStore = create<PriceState>((set) => ({
  prices: {},
  lastKnown: {},
  setLastKnown: (quotes) => set((state) => ({ lastKnown: { ...state.lastKnown, ...quotes } })),
  updatePrice: (epic, bid, ask, timestamp) =>
    set((state) => ({
      prices: {
        ...state.prices,
        [epic]: { bid, ask, timestamp, receivedAt: Date.now() },
      },
    })),
  clearPrice: (epic) =>
    set((state) => {
      const newPrices = { ...state.prices };
      delete newPrices[epic];
      return { prices: newPrices };
    }),
}));
