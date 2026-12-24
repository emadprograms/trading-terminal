import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Timeframe } from '../types';
import { DEFAULT_BRACKET_DEFAULTS, type DefaultBrackets } from '../lib/orderTicket';

export interface OrderSettings {
  tradeSize: number;
  stopDistance: number;
  guaranteedStop: boolean;
  /** Take profit distance in points; 0 means none. */
  takeProfitDistance?: number;
  /**
   * Whether orders carry a stop loss. Unset follows BracketDefaults.startWith. With no
   * stopDistance, an on stop uses the automatic distance (a percent of price).
   */
  stopOn?: boolean;
  /** Whether orders carry a take profit. Unset follows BracketDefaults.startWith. */
  targetOn?: boolean;
}

/** Which of SL and TP a symbol starts with, and how they are sized when no points are typed for it. */
export interface BracketDefaults {
  /** What every symbol starts with until its own toggle is clicked. */
  startWith: DefaultBrackets;
  /** Stop loss distance as a percent of price, e.g. 0.5 for 0.5%. */
  stopPercent: number;
  /** Take profit distance as a multiple of the stop distance (reward to risk), e.g. 2. */
  rewardRisk: number;
  /** What the automatic stop is sized from: a percent of price (also when unset) or the ATR. */
  stopBy?: 'percent' | 'atr';
  /** With stopBy 'atr': the stop is this many times the ATR (14) of `atrTimeframe` candles. */
  atrMultiple?: number;
  atrTimeframe?: Timeframe;
  /** Move a stop to the entry by itself once the trade is up `breakevenAtR` times its risk. Unset is off. */
  autoBreakeven?: boolean;
  breakevenAtR?: number;
}

export { DEFAULT_BREAKEVEN_AT_R } from '../lib/autoBreakeven';

export { DEFAULT_BRACKET_DEFAULTS };

/** How order sizes are set, and the limits on LIVE orders. Shared by every symbol. */
export interface SizingRules {
  /** Size from a dollar risk instead of the fixed size saved per symbol. */
  byRisk: boolean;
  /** Dollars lost if the stop is hit; shares = this / stop distance. */
  riskDollars: number;
  /** LIVE only: most shares one order may have. 0 = no limit. */
  liveMaxShares: number;
  /** LIVE only: most one order may be worth (size x price). 0 = no limit. */
  liveMaxValue: number;
  /** DEMO and LIVE: new orders are refused once the day's loss reaches this. 0 = no limit. */
  dailyLossLimit: number;
}

export const DEFAULT_SIZING_RULES: SizingRules = { byRisk: false, riskDollars: 0, liveMaxShares: 0, liveMaxValue: 0, dailyLossLimit: 0 };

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
  /** Width in px of the open right panel (Order or Watchlist), set by dragging its left edge. */
  rightPanelWidth: number;
  setRightPanelWidth: (width: number) => void;
  /** Yesterday's high, low and close lines on every chart, and the gap flag in the watchlist. */
  showPriorDay: boolean;
  setShowPriorDay: (on: boolean) => void;
  /** The VWAP line on every intraday chart. */
  showVwap: boolean;
  setShowVwap: (on: boolean) => void;
  /** The ATR (14) figure in the corner of every chart. */
  showAtr: boolean;
  setShowAtr: (on: boolean) => void;
  sizingRules: SizingRules;
  updateSizingRules: (patch: Partial<SizingRules>) => void;
}

export const RIGHT_PANEL_DEFAULT_WIDTH = 220;
export const RIGHT_PANEL_MIN_WIDTH = 180;
export const RIGHT_PANEL_MAX_WIDTH = 600;

export function clampRightPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return RIGHT_PANEL_DEFAULT_WIDTH;
  return Math.round(Math.min(RIGHT_PANEL_MAX_WIDTH, Math.max(RIGHT_PANEL_MIN_WIDTH, width)));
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
      updateBracketDefaults: (patch) => set((state) => {
        const bracketDefaults = { ...DEFAULT_BRACKET_DEFAULTS, ...state.bracketDefaults, ...patch };
        if (patch.startWith === undefined) return { bracketDefaults };
        // A new default applies to every symbol: forget the on/off clicked on each one.
        const orderSettings = Object.fromEntries(Object.entries(state.orderSettings).map(([epic, s]) => {
          const { stopOn: _stopOn, targetOn: _targetOn, ...rest } = s;
          return [epic, rest];
        }));
        return { bracketDefaults, orderSettings };
      }),
      orderPanelOpen: true,
      setOrderPanelOpen: (open) => set(open ? { orderPanelOpen: true, watchlistPanelOpen: false } : { orderPanelOpen: false }),
      watchlistPanelOpen: false,
      setWatchlistPanelOpen: (open) => set(open ? { watchlistPanelOpen: true, orderPanelOpen: false } : { watchlistPanelOpen: false }),
      rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH,
      setRightPanelWidth: (width) => set({ rightPanelWidth: clampRightPanelWidth(width) }),
      showPriorDay: true,
      setShowPriorDay: (on) => set({ showPriorDay: on }),
      showVwap: false,
      setShowVwap: (on) => set({ showVwap: on }),
      showAtr: false,
      setShowAtr: (on) => set({ showAtr: on }),
      sizingRules: DEFAULT_SIZING_RULES,
      updateSizingRules: (patch) => set((state) => ({ sizingRules: { ...DEFAULT_SIZING_RULES, ...state.sizingRules, ...patch } })),
      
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
