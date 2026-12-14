import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { usePriceStore } from './usePriceStore';
import { wsManager } from '../lib/ws-manager';

/**
 * Price alerts.
 *
 * PRICE SIDE: alerts are created and evaluated against the BID. Chart candles
 * (data-adapter.ts) and live candle updates (useChartLifecycle) are BID, so a
 * level picked on the chart and the price that triggers it are on the same side.
 *
 * TRIGGER RULE: an alert fires when the BID crosses its level, i.e. when the
 * sign of (price - level) changes relative to the last price seen for that
 * alert (touching the level counts). The reference is the BID at creation when
 * known, otherwise the first tick after creation. Creating an alert never
 * fires it. A reference exactly at the level is not a side, so nothing fires
 * until the price has been seen on one side and then reaches the other.
 */

export type CrossDirection = 'up' | 'down';

export interface Alert {
  id: string;
  epic: string;
  targetPrice: number;
  createdAt: number;
  /** Last BID seen for this alert's epic; null until the first price is known. */
  lastPrice: number | null;
  triggered: boolean;
  triggeredAt?: number;
  triggerPrice?: number;
  direction?: CrossDirection;
}

export interface AlertTriggeredDetail {
  alert: Alert;
  currentPrice: number;
  direction: CrossDirection;
}

export const ALERT_TRIGGERED_EVENT = 'alert-triggered';

interface AlertStore {
  alerts: Alert[];
  /** Returns the created alert, or null when epic/level are invalid. Never fires. */
  addAlert: (epic: string, targetPrice: number, referencePrice?: number | null) => Alert | null;
  removeAlert: (id: string) => void;
  clearTriggered: () => void;
  /** Evaluate one BID tick for an epic. */
  evaluatePrice: (epic: string, price: number) => void;

  // ---- UI state (not persisted) ----
  /** Price to prefill the AlertsPanel form with (the chart '+' button now creates alerts directly). */
  prefilledPrice: number | null;
  /** Ticker to prefill the AlertsPanel form with. */
  prefilledEpic: string | null;
  /** Monotonic one-shot request for the sidebar to show the Alerts panel. */
  openRequestId: number;
  openPanelWithPrice: (price: number, epic: string) => void;
  /** Clears the prefill (after creating, or when the panel is closed). */
  closePanel: () => void;
  /** chartId -> ticker actually displayed by that mounted chart. */
  chartEpics: Record<string, string>;
  setChartEpic: (chartId: string, epic: string | null) => void;
}

const newId = () =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const currentBid = (epic: string): number | null => {
  const bid = usePriceStore.getState?.()?.prices?.[epic]?.bid;
  return typeof bid === 'number' && Number.isFinite(bid) ? bid : null;
};

export const useAlertStore = create<AlertStore>()(
  persist(
    (set, get) => ({
      alerts: [],
      prefilledPrice: null,
      prefilledEpic: null,
      openRequestId: 0,
      chartEpics: {},

      openPanelWithPrice: (price, epic) => {
        set((state) => ({
          prefilledPrice: price,
          prefilledEpic: epic,
          openRequestId: state.openRequestId + 1,
        }));
      },

      closePanel: () => {
        set({ prefilledPrice: null, prefilledEpic: null });
      },

      setChartEpic: (chartId, epic) => {
        set((state) => {
          if (epic) {
            if (state.chartEpics[chartId] === epic) return state;
            return { chartEpics: { ...state.chartEpics, [chartId]: epic } };
          }
          if (!(chartId in state.chartEpics)) return state;
          const next = { ...state.chartEpics };
          delete next[chartId];
          return { chartEpics: next };
        });
      },

      addAlert: (epic, targetPrice, referencePrice) => {
        const symbol = (epic || '').trim();
        if (!symbol || typeof targetPrice !== 'number' || !Number.isFinite(targetPrice)) return null;

        const reference =
          typeof referencePrice === 'number' && Number.isFinite(referencePrice)
            ? referencePrice
            : currentBid(symbol);

        const alert: Alert = {
          id: newId(),
          epic: symbol,
          targetPrice,
          createdAt: Date.now(),
          lastPrice: reference,
          triggered: false,
        };
        set((state) => ({ alerts: [...state.alerts, alert] }));
        return alert;
      },

      removeAlert: (id) => {
        set((state) => ({ alerts: state.alerts.filter((a) => a.id !== id) }));
      },

      clearTriggered: () => {
        set((state) => ({ alerts: state.alerts.filter((a) => !a.triggered) }));
      },

      evaluatePrice: (epic, price) => {
        if (typeof price !== 'number' || !Number.isFinite(price)) return;

        const fired: Alert[] = [];
        let changed = false;

        const next = get().alerts.map((alert) => {
          if (alert.triggered || alert.epic !== epic) return alert;

          const prev = alert.lastPrice;
          if (prev !== null) {
            const prevSide = Math.sign(prev - alert.targetPrice);
            const currSide = Math.sign(price - alert.targetPrice);
            if (prevSide !== 0 && currSide !== prevSide) {
              const triggered: Alert = {
                ...alert,
                lastPrice: price,
                triggered: true,
                triggeredAt: Date.now(),
                triggerPrice: price,
                direction: prevSide < 0 ? 'up' : 'down',
              };
              fired.push(triggered);
              changed = true;
              return triggered;
            }
          }

          if (prev === price) return alert;
          changed = true;
          return { ...alert, lastPrice: price };
        });

        if (!changed) return;

        // State first, so listeners of the event observe the triggered alert.
        set({ alerts: next });

        if (typeof window !== 'undefined') {
          for (const alert of fired) {
            const detail: AlertTriggeredDetail = { alert, currentPrice: price, direction: alert.direction! };
            window.dispatchEvent(new CustomEvent(ALERT_TRIGGERED_EVENT, { detail }));
          }
        }
      },
    }),
    {
      name: 'price-alerts',
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ alerts: state.alerts }),
      migrate: (persisted: any) => ({
        alerts: Array.isArray(persisted?.alerts) ? persisted.alerts : [],
      }),
    },
  ),
);

// ---------------------------------------------------------------------------
// Alert engine: evaluates live ticks and keeps the alert epics streamed.
// ---------------------------------------------------------------------------

/** alertId -> epic for which this store holds a wsManager subscription. */
const heldSubscriptions = new Map<string, string>();
let engineTeardown: (() => void) | null = null;

function reconcileSubscriptions(alerts: Alert[]) {
  const active = new Map<string, string>();
  for (const a of alerts) if (!a.triggered) active.set(a.id, a.epic);

  for (const [id, epic] of heldSubscriptions) {
    if (!active.has(id)) {
      heldSubscriptions.delete(id);
      wsManager.unsubscribe(epic);
    }
  }
  for (const [id, epic] of active) {
    if (!heldSubscriptions.has(id)) {
      heldSubscriptions.set(id, epic);
      wsManager.subscribe(epic);
    }
  }
}

/**
 * Starts the alert engine (idempotent). Ticks are taken from usePriceStore,
 * the sink every live tick goes through (including while a chart sync is
 * buffering), so alerts see the same prices as the charts.
 */
export function startAlertEngine(): () => void {
  if (engineTeardown) return engineTeardown;

  reconcileSubscriptions(useAlertStore.getState().alerts);
  const unsubAlerts = useAlertStore.subscribe((state, prev) => {
    if (state.alerts !== prev.alerts) reconcileSubscriptions(state.alerts);
  });

  const unsubPrices = usePriceStore.subscribe?.((state, prev) => {
    const epics = new Set<string>();
    for (const a of useAlertStore.getState().alerts) if (!a.triggered) epics.add(a.epic);
    for (const epic of epics) {
      const tick = state.prices[epic];
      if (tick && tick !== prev.prices[epic]) {
        useAlertStore.getState().evaluatePrice(epic, tick.bid);
      }
    }
  });

  engineTeardown = () => {
    unsubAlerts();
    if (typeof unsubPrices === 'function') unsubPrices();
    for (const epic of heldSubscriptions.values()) wsManager.unsubscribe(epic);
    heldSubscriptions.clear();
    engineTeardown = null;
  };
  return engineTeardown;
}

export function stopAlertEngine() {
  engineTeardown?.();
}

if (typeof window !== 'undefined') {
  startAlertEngine();
}
