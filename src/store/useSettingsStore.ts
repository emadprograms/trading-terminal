import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface OrderSettings {
  tradeSize: number;
  stopDistance: number;
  guaranteedStop: boolean;
  /** Take profit distance in points; 0 means none. */
  takeProfitDistance?: number;
}

export type PriceLinePreference = 'bid' | 'ask' | 'both' | 'none';

export interface ChartSettings {
  priceLines: PriceLinePreference;
}

interface SettingsState {
  orderSettings: Record<string, OrderSettings>;
  chartSettings: Record<string, ChartSettings>;
  updateOrderSettings: (ticker: string, settings: Partial<OrderSettings>) => void;
  getOrderSettings: (ticker: string) => OrderSettings;
  updateChartSettings: (ticker: string, settings: Partial<ChartSettings>) => void;
  getChartSettings: (ticker: string) => ChartSettings;
  /** Whether the order panel on the right is expanded. */
  orderPanelOpen: boolean;
  setOrderPanelOpen: (open: boolean) => void;
  /** Whether the watchlist panel on the right is expanded. Only one right panel is open at a time. */
  watchlistPanelOpen: boolean;
  setWatchlistPanelOpen: (open: boolean) => void;
}

const DEFAULT_ORDER_SETTINGS: OrderSettings = {
  tradeSize: 1,
  stopDistance: 0,
  guaranteedStop: false,
  takeProfitDistance: 0,
};

const DEFAULT_CHART_SETTINGS: ChartSettings = {
  priceLines: 'both',
};

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      orderSettings: {},
      chartSettings: {},
      orderPanelOpen: true,
      setOrderPanelOpen: (open) => set(open ? { orderPanelOpen: true, watchlistPanelOpen: false } : { orderPanelOpen: false }),
      watchlistPanelOpen: false,
      setWatchlistPanelOpen: (open) => set(open ? { watchlistPanelOpen: true, orderPanelOpen: false } : { watchlistPanelOpen: false }),
      
      updateOrderSettings: (ticker, settings) => {
        set((state) => {
          const currentSettings = state.orderSettings[ticker] || DEFAULT_ORDER_SETTINGS;
          return {
            orderSettings: {
              ...state.orderSettings,
              [ticker]: { ...currentSettings, ...settings },
            },
          };
        });
      },

      getOrderSettings: (ticker) => {
        return get().orderSettings[ticker] || DEFAULT_ORDER_SETTINGS;
      },

      updateChartSettings: (ticker, settings) => {
        set((state) => {
          const currentSettings = state.chartSettings[ticker] || DEFAULT_CHART_SETTINGS;
          return {
            chartSettings: {
              ...state.chartSettings,
              [ticker]: { ...currentSettings, ...settings },
            },
          };
        });
      },

      getChartSettings: (ticker) => {
        return get().chartSettings[ticker] || DEFAULT_CHART_SETTINGS;
      },
    }),
    {
      name: 'trading-terminal-settings',
    }
  )
);
