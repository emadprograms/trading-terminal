import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { GroupColor } from '../types';
import { clampLength, type ChartIndicators, type IndicatorChoice, type IndicatorKey } from '../lib/chartIndicators';
import { DEFAULT_CLOCK_TIME_ZONE, normalizeClockTimeZone } from '../lib/clockTimeZones';

/** Account figures that can be shown in the bottom bar. Chosen in Settings > Appearance > Bottom bar. */
export type BottomBarFigure = 'equity' | 'margin' | 'available' | 'pnl';
export type BottomBarFigures = Record<BottomBarFigure, boolean>;
export const DEFAULT_BOTTOM_BAR_FIGURES: BottomBarFigures = {
  equity: true, margin: true, available: true, pnl: true,
};

interface WorkspaceState {
  selectedId: string | null;
  tickers: Record<string, string>; // chartId -> ticker
  groups: Record<string, GroupColor>; // chartId -> group color
  groupTickers: Record<string, string>; // group color -> ticker
  timeframes: Record<string, import('../types').Timeframe>; // chartId -> timeframe
  indicators: Record<string, ChartIndicators>; // chartId -> its indicators
  theme: 'light' | 'dark' | 'oled';
  /** Which account figures show in the bottom bar. */
  bottomBarFigures: BottomBarFigures;
  /** Time zone of the bottom bar clock (an IANA name, or 'local' for the computer's own). */
  clockTimeZone: string;

  // Actions
  setSelectedId: (id: string) => void;
  setTicker: (id: string, ticker: string) => void;
  setGroup: (id: string, group: GroupColor) => void;
  setGroupTicker: (group: GroupColor, ticker: string) => void;
  setTimeframe: (id: string, tf: import('../types').Timeframe) => void;
  setIndicator: (id: string, key: IndicatorKey, patch: IndicatorChoice) => void;
  cycleTheme: () => void;
  setTheme: (theme: 'light' | 'dark' | 'oled') => void;
  setBottomBarFigure: (figure: BottomBarFigure, shown: boolean) => void;
  setClockTimeZone: (timeZone: string) => void;
}

const validateTicker = (ticker: string): string => {
  const sanitized = ticker.trim().toUpperCase();
  if (sanitized.length === 0 || sanitized.length > 20) {
    console.warn(`Invalid ticker length: ${ticker}`);
  }
  if (!/^[A-Z0-9.\- ]+$/.test(sanitized)) {
    console.warn(`Invalid ticker characters: ${ticker}`);
  }
  return sanitized;
};

export const useWorkspaceStore = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      selectedId: null,
      tickers: {},
      groups: {},
      groupTickers: { red: 'SPY', blue: 'SPY', green: 'SPY', yellow: 'SPY' },
      timeframes: {},
      indicators: {},
      theme: 'oled',
      bottomBarFigures: { ...DEFAULT_BOTTOM_BAR_FIGURES },
      clockTimeZone: DEFAULT_CLOCK_TIME_ZONE,

      setSelectedId: (id) => set({ selectedId: id }),
      
      setTicker: (id, ticker) => {
        const validated = validateTicker(ticker);
        set((state) => {
          const group = state.groups[id] || 'none';
          const nextTickers = { ...state.tickers, [id]: validated };
          const nextGroupTickers = { ...state.groupTickers };
          
          if (group !== 'none') {
            nextGroupTickers[group] = validated;
          }
          
          return {
            tickers: nextTickers,
            groupTickers: nextGroupTickers
          };
        });
      },

      setGroup: (id, group) => {
        const allowedGroups: GroupColor[] = ['none', 'red', 'blue', 'green', 'yellow'];
        if (!allowedGroups.includes(group)) {
          console.warn(`Invalid group color provided: ${group}. Reverting to 'none'.`);
          set((state) => ({
            groups: { ...state.groups, [id]: 'none' },
          }));
          return;
        }

        set((state) => {
          const nextGroups = { ...state.groups, [id]: group };
          const nextTickers = { ...state.tickers };
          const nextGroupTickers = { ...state.groupTickers };
          
          if (group !== 'none') {
            if (!nextGroupTickers[group]) {
              // If group has no ticker yet, adopt the chart's current ticker
              nextGroupTickers[group] = state.tickers[id] || 'SPY';
            }
            // Ensure individual ticker matches group ticker
            nextTickers[id] = nextGroupTickers[group];
          }

          return {
            groups: nextGroups,
            tickers: nextTickers,
            groupTickers: nextGroupTickers
          };
        });
      },

      setGroupTicker: (group, ticker) => {
        if (group === 'none') return;
        const validated = validateTicker(ticker);
        set((state) => ({
          groupTickers: { ...state.groupTickers, [group]: validated },
        }));
      },

      setTimeframe: (id, tf) => {
        set((state) => ({
          timeframes: { ...state.timeframes, [id]: tf },
        }));
      },
      
      setIndicator: (id, key, patch) => set((state) => {
        const chart = state.indicators?.[id];
        const next = { ...chart?.[key], ...patch };
        if (next.length !== undefined) next.length = clampLength(next.length, 14);
        return { indicators: { ...state.indicators, [id]: { ...chart, [key]: next } } };
      }),

      setTheme: (theme) => set({ theme }),

      setBottomBarFigure: (figure, shown) =>
        set((state) => ({ bottomBarFigures: { ...state.bottomBarFigures, [figure]: shown } })),

      setClockTimeZone: (timeZone) => set({ clockTimeZone: normalizeClockTimeZone(timeZone) }),

      cycleTheme: () => {
        set((state) => {
          const nextTheme = state.theme === 'oled' ? 'dark' : state.theme === 'dark' ? 'light' : 'oled';
          return { theme: nextTheme };
        });
      },
    }),
    {
      name: 'workspace-storage', // unique name for localStorage key
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ groups: state.groups, groupTickers: state.groupTickers, tickers: state.tickers, timeframes: state.timeframes, indicators: state.indicators, theme: state.theme, bottomBarFigures: state.bottomBarFigures, clockTimeZone: state.clockTimeZone }),
      // Older saves kept only a PnL on/off (showPnl); carry it over and show every other figure.
      // Margin level is no longer a figure, so a choice for it left in an older save is dropped.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<WorkspaceState> & { showPnl?: boolean };
        const { showPnl, ...rest } = saved;
        const savedFigures = { ...(saved.bottomBarFigures ?? {}) } as Partial<BottomBarFigures> & { marginLevel?: boolean };
        delete savedFigures.marginLevel;
        return {
          ...current,
          ...rest,
          bottomBarFigures: {
            ...DEFAULT_BOTTOM_BAR_FIGURES,
            ...(showPnl === false ? { pnl: false } : {}),
            ...savedFigures,
          },
          clockTimeZone: normalizeClockTimeZone(saved.clockTimeZone),
        };
      },
    }
  )
);

/**
 * Pure selector form of getEffectiveTicker, usable with useWorkspaceStore(...)
 * so components re-render when tickers/groups change. Mirrors the ticker a
 * chart displays (useChartData): group ticker, else tickers[id], else
 * `fallback` (the chart's initialTicker, which this store does not know).
 */
export const selectEffectiveTicker = (
  state: Pick<WorkspaceState, 'groups' | 'groupTickers' | 'tickers'>,
  id: string,
  fallback = '',
): string => {
  const group = state.groups[id] || 'none';

  if (group !== 'none' && state.groupTickers[group]) {
    return state.groupTickers[group];
  }

  return state.tickers[id] || fallback;
};

export const getEffectiveTicker = (id: string, fallback = '') =>
  selectEffectiveTicker(useWorkspaceStore.getState(), id, fallback);
