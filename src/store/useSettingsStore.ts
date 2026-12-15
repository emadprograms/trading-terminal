import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_BRACKET_DEFAULTS } from '../lib/orderTicket';

export interface OrderSettings {
  tradeSize: number;
  stopDistance: number;
  guaranteedStop: boolean;
  /** Take profit distance in points; 0 means none. */
  takeProfitDistance?: number;
  /**
   * Whether orders carry a stop loss. Unset means on only when stopDistance is set, so a symbol
   * saved before the toggle existed keeps its stop. With no stopDistance, an on stop uses the
   * automatic distance (a percent of price, see BracketDefaults).
   */
  stopOn?: boolean;
  /** Whether orders carry a take profit. Unset means on only when takeProfitDistance is set. */
  targetOn?: boolean;
}

/** How the automatic stop loss and take profit are sized when no points are typed for a symbol. */
export interface BracketDefaults {
  /** Stop loss distance as a percent of price, e.g. 0.5 for 0.5%. */
  stopPercent: number;
  /** Take profit distance as a multiple of the stop distance (reward to risk), e.g. 2. */
  rewardRisk: number;
}

export { DEFAULT_BRACKET_DEFAULTS };

export type PriceLinePreference = 'bid' | 'ask' | 'both' | 'none';

export interface ChartSettings {
  priceLines: PriceLinePreference;
}

interface SettingsState {
  orderSettings: Record<string, OrderSettings>;
  chartSettings: Record<string, ChartSettings>;
  updateOrderSettings: (ticker: string, settings: Partial<OrderSettings>) => void;
  /** Automatic stop loss and take profit sizes, shared by every symbol. */
  bracketDefaults: BracketDefaults;
  updateBracketDefaults: (patch: Partial<BracketDefaults>) => void;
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
      bracketDefaults: DEFAULT_BRACKET_DEFAULTS,
      updateBracketDefaults: (patch) => set((state) => ({ bracketDefaults: { ...DEFAULT_BRACKET_DEFAULTS, ...state.bracketDefaults, ...patch } })),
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
