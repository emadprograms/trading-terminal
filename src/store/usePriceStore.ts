import { create } from 'zustand';

export interface PriceData {
  bid: number;
  ask: number;
  timestamp: number;
  /** Local time (Date.now()) this quote arrived: how fresh it is, whatever the broker's clock says. */
  receivedAt?: number;
}

interface PriceState {
  prices: Record<string, PriceData>;
  updatePrice: (epic: string, bid: number, ask: number, timestamp: number) => void;
  clearPrice: (epic: string) => void;
}

export const usePriceStore = create<PriceState>((set) => ({
  prices: {},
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
