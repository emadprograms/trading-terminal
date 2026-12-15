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
 *
 * FIRES: 'once' (default) marks the alert triggered on its first matching cross.
 * 'every' keeps it active: each matching cross adds a fired record (its own row
 * in the Fired list) and alerts again, but not within ALERT_REPEAT_COOLDOWN_MS of
 * the last time, so a price wobbling on the line doesn't flood the user.
 *
 * DIRECTION: 'both' (default) fires on any cross. 'up' fires only when the price
 * crosses from below the level to at or above it, 'down' only from above to at
 * or below. A cross the other way just moves the reference, so the alert stays
 * armed for the next cross in its direction.
 */

export type PriceSide = 'bid' | 'ask';

/** The price an alert watches; alerts from before sides existed watch the bid. */
export const alertSide = (a: { side?: PriceSide }): PriceSide => (a.side === 'ask' ? 'ask' : 'bid');

export type CrossDirection = 'up' | 'down';

/** How often an alert fires: on the first cross, or on every cross. */
export type AlertRepeat = 'once' | 'every';
/** Which crosses fire an alert. */
export type AlertCrossing = 'both' | 'up' | 'down';

/** Minimum time between two alerts from one 'every' alert. */
export const ALERT_REPEAT_COOLDOWN_MS = 60_000;
/** Fired records kept per 'every' alert; older ones are dropped. */
export const ALERT_REPEAT_HISTORY = 50;

export const alertRepeat = (a: { repeat?: AlertRepeat }): AlertRepeat => (a.repeat === 'every' ? 'every' : 'once');
export const alertCrossing = (a: { crossing?: AlertCrossing }): AlertCrossing =>
  a.crossing === 'up' || a.crossing === 'down' ? a.crossing : 'both';

const isRepeat = (v: unknown): v is AlertRepeat => v === 'once' || v === 'every';
const isCrossing = (v: unknown): v is AlertCrossing => v === 'both' || v === 'up' || v === 'down';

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
  /** Fires once (default, also when missing) or on every cross. */
  repeat?: AlertRepeat;
  /** Which crosses fire it; missing means both. */
  crossing?: AlertCrossing;
  /** 'every' alerts: when it last fired, and how many times. */
  lastFiredAt?: number;
  fireCount?: number;
  /** Fired record of an 'every' alert: the id of the alert that is still active. */
  sourceId?: string;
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
  addAlert: (
    epic: string,
    targetPrice: number,
    referencePrice?: number | null,
    side?: PriceSide,
    options?: { repeat?: AlertRepeat; crossing?: AlertCrossing },
  ) => Alert | null;
  /** Change how often an active alert fires. Never fires it. */
  setAlertRepeat: (id: string, repeat: AlertRepeat) => void;
  /** Change which crosses fire an active alert. Never fires it. */
  setAlertCrossing: (id: string, crossing: AlertCrossing) => void;
  /** Fires and Direction for new alerts: the ones picked last in the form. Persisted. */
  defaultRepeat: AlertRepeat;
  defaultCrossing: AlertCrossing;
  setDefaultRepeat: (repeat: AlertRepeat) => void;
  setDefaultCrossing: (crossing: AlertCrossing) => void;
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
      defaultRepeat: 'once',
      defaultCrossing: 'both',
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

      setDefaultRepeat: (repeat) => {
        if (!isRepeat(repeat)) return;
        if (get().defaultRepeat !== repeat) set({ defaultRepeat: repeat });
      },

      setDefaultCrossing: (crossing) => {
        if (!isCrossing(crossing)) return;
        if (get().defaultCrossing !== crossing) set({ defaultCrossing: crossing });
      },

      setAlertRepeat: (id, repeat) => {
        if (!isRepeat(repeat)) return;
        set((state) => ({
          alerts: state.alerts.map((a) => (a.id === id && !a.triggered && alertRepeat(a) !== repeat ? { ...a, repeat } : a)),
        }));
      },

      setAlertCrossing: (id, crossing) => {
        if (!isCrossing(crossing)) return;
        set((state) => ({
          alerts: state.alerts.map((a) =>
            a.id === id && !a.triggered && alertCrossing(a) !== crossing ? { ...a, crossing } : a,
          ),
        }));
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

      addAlert: (epic, targetPrice, referencePrice, side, options) => {
        const symbol = (epic || '').trim();
        if (!symbol || !isPrice(targetPrice)) return null;

        const alertSideValue: PriceSide = side === 'bid' || side === 'ask' ? side : get().defaultSide;
        const reference = isPrice(referencePrice) ? referencePrice : currentPrice(symbol, alertSideValue);

        const alert: Alert = {
          id: newId(),
          epic: symbol,
          targetPrice,
          side: alertSideValue,
          repeat: isRepeat(options?.repeat) ? options!.repeat : get().defaultRepeat,
          crossing: isCrossing(options?.crossing) ? options!.crossing : get().defaultCrossing,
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
        const now = Date.now();

        const next = get().alerts.map((alert) => {
          if (alert.triggered || alert.epic !== epic) return alert;
          const price = alertSide(alert) === 'ask' ? ask : bid;
          if (!isPrice(price)) return alert;

          const prev = alert.lastPrice;
          if (prev !== null) {
            const prevSide = Math.sign(prev - alert.targetPrice);
            const currSide = Math.sign(price - alert.targetPrice);
            if (prevSide !== 0 && currSide !== prevSide) {
              const direction: CrossDirection = prevSide < 0 ? 'up' : 'down';
              const crossing = alertCrossing(alert);
              const wanted = crossing === 'both' || crossing === direction;
              const cooling =
                alertRepeat(alert) === 'every' &&
                alert.lastFiredAt !== undefined &&
                now - alert.lastFiredAt < ALERT_REPEAT_COOLDOWN_MS;

              if (wanted && !cooling) {
                changed = true;
                if (alertRepeat(alert) === 'once') {
                  const triggered: Alert = {
                    ...alert,
                    lastPrice: price,
                    triggered: true,
                    triggeredAt: now,
                    triggerPrice: price,
                    direction,
                  };
                  fired.push(triggered);
                  return triggered;
                }
                // 'every': stays active; the firing gets its own record in the Fired list.
                const still: Alert = {
                  ...alert,
                  lastPrice: price,
                  lastFiredAt: now,
                  fireCount: (alert.fireCount ?? 0) + 1,
                  triggerPrice: price,
                  direction,
                };
                fired.push({
                  ...still,
                  id: newId(),
                  sourceId: alert.id,
                  triggered: true,
                  triggeredAt: now,
                });
                return still;
              }
              // Wrong direction, or too soon after the last alert: just move the reference.
            }
          }

          if (prev === price) return alert;
          changed = true;
          return { ...alert, lastPrice: price };
        });

        if (!changed) return;

        const records = fired.filter((a) => a.sourceId);
        let alerts = records.length ? [...next, ...records] : next;
        // Keep the newest ALERT_REPEAT_HISTORY fired records per repeating alert.
        for (const sourceId of new Set(records.map((r) => r.sourceId!))) {
          const mine = alerts.filter((a) => a.sourceId === sourceId);
          if (mine.length > ALERT_REPEAT_HISTORY) {
            const drop = new Set(mine.slice(0, mine.length - ALERT_REPEAT_HISTORY).map((a) => a.id));
            alerts = alerts.filter((a) => !drop.has(a.id));
          }
        }

        // State first, so listeners of the event observe the triggered alert.
        set({ alerts });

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
      version: 3,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        alerts: state.alerts,
        defaultSide: state.defaultSide,
        defaultRepeat: state.defaultRepeat,
        defaultCrossing: state.defaultCrossing,
      }),
      // v1 had no sides: its alerts keep watching the bid (alertSide), and new ones start on bid.
      // v2 had no Fires or Direction: old alerts fire once on any cross (alertRepeat, alertCrossing).
      migrate: (persisted: any) => ({
        alerts: Array.isArray(persisted?.alerts) ? persisted.alerts : [],
        defaultSide: persisted?.defaultSide === 'ask' ? 'ask' : 'bid',
        defaultRepeat: isRepeat(persisted?.defaultRepeat) ? persisted.defaultRepeat : 'once',
        defaultCrossing: isCrossing(persisted?.defaultCrossing) ? persisted.defaultCrossing : 'both',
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
