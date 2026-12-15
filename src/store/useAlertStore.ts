import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { usePriceStore } from './usePriceStore';
import { wsManager } from '../lib/ws-manager';

/**
 * Price alerts.
 *
 * PRICE SIDE: each alert watches either the BID or the ASK (its `side`). Alerts
 * saved before sides existed have no `side` and watch the BID. New alerts take
 * `defaultSide`, which is the side the user picked last (form switch or a row's
 * tag) and starts as BID. Chart candles are BID.
 *
 * TRIGGER RULE: an alert fires when its side's price crosses its level, i.e.
 * when the sign of (price - level) changes relative to the last price seen for
 * that alert (touching the level counts). The reference is that side's price at
 * creation when known, otherwise the first tick after creation. Creating an
 * alert, or switching its side, never fires it. A reference exactly at the
 * level is not a side, so nothing fires until the price has been seen on one
 * side and then reaches the other.
 */

export type PriceSide = 'bid' | 'ask';

/** The price an alert watches; alerts from before sides existed watch the bid. */
export const alertSide = (a: { side?: PriceSide }): PriceSide => (a.side === 'ask' ? 'ask' : 'bid');

export type CrossDirection = 'up' | 'down';

export interface Alert {
  id: string;
  epic: string;
  targetPrice: number;
  createdAt: number;
  /** Which price this alert watches. Missing on old alerts, which watch the bid. */
  side?: PriceSide;
  /** Last price seen on this alert's side; null until the first price is known. */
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
  /** Returns the created alert, or null when epic/level are invalid. Never fires.
   *  `side` defaults to `defaultSide`; `referencePrice` is a price on that side. */
  addAlert: (epic: string, targetPrice: number, referencePrice?: number | null, side?: PriceSide) => Alert | null;
  /** Switch an active alert between bid and ask. Never fires it. Also becomes the default. */
  setAlertSide: (id: string, side: PriceSide) => void;
  /** Side new alerts watch: the one the user picked last. Persisted. */
  defaultSide: PriceSide;
  setDefaultSide: (side: PriceSide) => void;
  removeAlert: (id: string) => void;
  clearTriggered: () => void;
  /** Evaluate one tick for an epic: bid alerts check `bid`, ask alerts check `ask`. */
  evaluatePrice: (epic: string, bid: number, ask?: number) => void;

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

const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const currentPrice = (epic: string, side: PriceSide): number | null => {
  const v = usePriceStore.getState?.()?.prices?.[epic]?.[side];
  return isPrice(v) ? v : null;
};

export const useAlertStore = create<AlertStore>()(
  persist(
    (set, get) => ({
      alerts: [],
      defaultSide: 'bid',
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

      setDefaultSide: (side) => {
        if (side !== 'bid' && side !== 'ask') return;
        if (get().defaultSide !== side) set({ defaultSide: side });
      },

      setAlertSide: (id, side) => {
        if (side !== 'bid' && side !== 'ask') return;
        set((state) => ({
          defaultSide: side,
          alerts: state.alerts.map((a) => {
            if (a.id !== id || a.triggered || alertSide(a) === side) return a;
            // The old reference was a price on the other side; start over from this side's price.
            return { ...a, side, lastPrice: currentPrice(a.epic, side) };
          }),
        }));
      },

      addAlert: (epic, targetPrice, referencePrice, side) => {
        const symbol = (epic || '').trim();
        if (!symbol || !isPrice(targetPrice)) return null;

        const alertSideValue: PriceSide = side === 'bid' || side === 'ask' ? side : get().defaultSide;
        const reference = isPrice(referencePrice) ? referencePrice : currentPrice(symbol, alertSideValue);

        const alert: Alert = {
          id: newId(),
          epic: symbol,
          targetPrice,
          side: alertSideValue,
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

      evaluatePrice: (epic, bid, ask) => {
        const fired: Alert[] = [];
        let changed = false;

        const next = get().alerts.map((alert) => {
          if (alert.triggered || alert.epic !== epic) return alert;
          const price = alertSide(alert) === 'ask' ? ask : bid;
          if (!isPrice(price)) return alert;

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
            const detail: AlertTriggeredDetail = { alert, currentPrice: alert.triggerPrice!, direction: alert.direction! };
            window.dispatchEvent(new CustomEvent(ALERT_TRIGGERED_EVENT, { detail }));
          }
        }
      },
    }),
    {
      name: 'price-alerts',
      version: 2,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ alerts: state.alerts, defaultSide: state.defaultSide }),
      // v1 had no sides: its alerts keep watching the bid (alertSide), and new ones start on bid.
      migrate: (persisted: any) => ({
        alerts: Array.isArray(persisted?.alerts) ? persisted.alerts : [],
        defaultSide: persisted?.defaultSide === 'ask' ? 'ask' : 'bid',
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
        useAlertStore.getState().evaluatePrice(epic, tick.bid, tick.ask);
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
