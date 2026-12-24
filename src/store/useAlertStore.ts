import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { usePriceStore } from './usePriceStore';
import { wsManager } from '../lib/ws-manager';
import { newId } from '../lib/newId';
import {
  DEFAULT_CLOSE_TIMEFRAME, alertRepeat, alertCrossing, alertSide, alertTrigger, closeDueCandles, isCrossing, isPrice,
  isRepeat, isTimeframe, isTrigger, localAlert, sharedAlert, stepAlerts, withFired,
  type Alert, type AlertCrossing, type AlertRepeat, type AlertTrigger, type CrossDirection, type PriceSide,
} from '../lib/alertRules';
import type { Timeframe } from '../types';

/**
 * Price alerts: the store, and the engine that feeds it live prices. The rules for when an alert
 * fires are in lib/alertRules.ts, shared with the alert watcher on the Mac (scripts/alert-watcher.ts).
 */
export {
  ALERT_REPEAT_COOLDOWN_MS, ALERT_REPEAT_HISTORY, DEFAULT_CLOSE_TIMEFRAME,
  alertCrossing, alertRepeat, alertSide, alertTrigger, timeframeLabel,
} from '../lib/alertRules';
export type { Alert, AlertCrossing, AlertRepeat, AlertTrigger, CrossDirection, PriceSide } from '../lib/alertRules';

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
    options?: { repeat?: AlertRepeat; crossing?: AlertCrossing; trigger?: AlertTrigger; timeframe?: Timeframe },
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
  /** Fires on (touch or candle close) for new alerts: the one picked last. Persisted. */
  defaultTrigger: AlertTrigger;
  setDefaultTrigger: (trigger: AlertTrigger) => void;
  /** Switch an active alert between bid and ask. Never fires it. Also becomes the default. */
  setAlertSide: (id: string, side: PriceSide) => void;
  /** Side new alerts watch: the one the user picked last. Persisted. */
  defaultSide: PriceSide;
  setDefaultSide: (side: PriceSide) => void;
  removeAlert: (id: string) => void;
  clearTriggered: () => void;
  /** Evaluate one tick for an epic: bid alerts check `bid`, ask alerts check `ask`. */
  evaluatePrice: (epic: string, bid: number, ask?: number, now?: number) => void;
  /** Close alerts: treat every candle whose time is up as closed (run each second by the engine). */
  checkCandleCloses: (now?: number) => void;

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

const currentPrice = (epic: string, side: PriceSide): number | null => {
  const v = usePriceStore.getState?.()?.prices?.[epic]?.[side];
  return isPrice(v) ? v : null;
};

let commit: (next: Alert[], fired: Alert[]) => void = () => {};

export const useAlertStore = create<AlertStore>()(
  persist(
    (set, get) => {
      commit = (next, fired) => {
        // State first, so listeners of the event observe the triggered alert.
        set({ alerts: withFired(next, fired) });

        if (typeof window !== 'undefined') {
          for (const alert of fired) {
            const detail: AlertTriggeredDetail = { alert, currentPrice: alert.triggerPrice!, direction: alert.direction! };
            window.dispatchEvent(new CustomEvent(ALERT_TRIGGERED_EVENT, { detail }));
          }
        }
      };
      return {
      alerts: [],
      defaultSide: 'bid',
      defaultRepeat: 'once',
      defaultCrossing: 'both',
      defaultTrigger: 'touch',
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

      setDefaultTrigger: (trigger) => {
        if (!isTrigger(trigger)) return;
        if (get().defaultTrigger !== trigger) set({ defaultTrigger: trigger });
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
            const restarted = { ...a, side, lastPrice: currentPrice(a.epic, side) };
            if (alertTrigger(a) === 'close') {
              delete restarted.candleTime;
              restarted.candlePrice = null;
            }
            return restarted;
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
        const trigger = isTrigger(options?.trigger) ? options!.trigger : get().defaultTrigger;
        if (trigger === 'close') {
          alert.trigger = 'close';
          alert.timeframe = isTimeframe(options?.timeframe) ? options!.timeframe : DEFAULT_CLOSE_TIMEFRAME;
          alert.candlePrice = null;
        }
        set((state) => ({ alerts: [...state.alerts, alert] }));
        return alert;
      },

      removeAlert: (id) => {
        set((state) => ({ alerts: state.alerts.filter((a) => a.id !== id) }));
      },

      clearTriggered: () => {
        set((state) => ({ alerts: state.alerts.filter((a) => !a.triggered) }));
      },

      evaluatePrice: (epic, bid, ask, now = Date.now()) => {
        const { alerts, fired, changed } = stepAlerts(get().alerts, epic, bid, ask, now);
        if (changed) commit(alerts, fired);
      },

      checkCandleCloses: (now = Date.now()) => {
        const { alerts, fired, changed } = closeDueCandles(get().alerts, now);
        if (changed) commit(alerts, fired);
      },
    };
    },
    {
      name: 'price-alerts',
      version: 3,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        alerts: state.alerts,
        defaultSide: state.defaultSide,
        defaultRepeat: state.defaultRepeat,
        defaultCrossing: state.defaultCrossing,
        defaultTrigger: state.defaultTrigger,
      }),
      // v1 had no sides: its alerts keep watching the bid (alertSide), and new ones start on bid.
      // v2 had no Fires or Direction: old alerts fire once on any cross (alertRepeat, alertCrossing).
      migrate: (persisted: any) => ({
        alerts: Array.isArray(persisted?.alerts) ? persisted.alerts : [],
        defaultSide: persisted?.defaultSide === 'ask' ? 'ask' : 'bid',
        defaultRepeat: isRepeat(persisted?.defaultRepeat) ? persisted.defaultRepeat : 'once',
        defaultCrossing: isCrossing(persisted?.defaultCrossing) ? persisted.defaultCrossing : 'both',
        defaultTrigger: isTrigger(persisted?.defaultTrigger) ? persisted.defaultTrigger : 'touch',
      }),
    },
  ),
);

// ---------------------------------------------------------------------------
// The alerts as saved on the Mac and shared by every device (lib/setupSync.ts).
// ---------------------------------------------------------------------------

type SavedAlerts = Pick<AlertStore, 'alerts' | 'defaultSide' | 'defaultRepeat' | 'defaultCrossing' | 'defaultTrigger'>;

/** The shared part. The last seen prices stay on each device: they change with every tick. */
export function savedAlerts(): SavedAlerts {
  const { alerts, defaultSide, defaultRepeat, defaultCrossing, defaultTrigger } = useAlertStore.getState();
  return { alerts: alerts.map((a) => sharedAlert(a) as Alert), defaultSide, defaultRepeat, defaultCrossing, defaultTrigger };
}

/** An alert another device or the watcher fired is announced here too, unless it is older than this. */
export const REMOTE_FIRE_FRESH_MS = 2 * 60_000;

/**
 * Take over the shared alerts. Never fires an alert by itself: one that is new here starts from
 * the current price. One that fired elsewhere a moment ago shows its message here as well.
 */
export function applySavedAlerts(value: unknown, now = Date.now()): void {
  const saved = (value ?? {}) as Partial<SavedAlerts>;
  const known = new Map(useAlertStore.getState().alerts.map((a) => [a.id, a]));
  const alerts = Array.isArray(saved.alerts) ? saved.alerts.map((a) => localAlert(a, known.get(a?.id), currentPrice)).filter((a) => a !== null) : [];
  useAlertStore.setState({
    alerts,
    ...(saved.defaultSide === 'bid' || saved.defaultSide === 'ask' ? { defaultSide: saved.defaultSide } : {}),
    ...(isRepeat(saved.defaultRepeat) ? { defaultRepeat: saved.defaultRepeat } : {}),
    ...(isCrossing(saved.defaultCrossing) ? { defaultCrossing: saved.defaultCrossing } : {}),
    ...(isTrigger(saved.defaultTrigger) ? { defaultTrigger: saved.defaultTrigger } : {}),
  });

  if (typeof window === 'undefined') return;
  for (const alert of alerts) {
    if (!alert.triggered || !alert.direction || !isPrice(alert.triggerPrice)) continue;
    if (now - (alert.triggeredAt ?? 0) > REMOTE_FIRE_FRESH_MS) continue;
    const before = known.get(alert.id);
    const news = alert.sourceId ? !before && known.has(alert.sourceId) : before !== undefined && !before.triggered;
    if (!news) continue;
    const detail: AlertTriggeredDetail = { alert, currentPrice: alert.triggerPrice, direction: alert.direction };
    window.dispatchEvent(new CustomEvent(ALERT_TRIGGERED_EVENT, { detail }));
  }
}

// ---------------------------------------------------------------------------
// Alert engine: evaluates live ticks and keeps the alert epics streamed.
// ---------------------------------------------------------------------------

/** How often the engine looks for candles whose time is up. */
export const CANDLE_CLOSE_CHECK_MS = 1000;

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

  // Close alerts: a candle closes when its time is up, even if no tick comes after it.
  const closeTimer = setInterval(() => {
    if (useAlertStore.getState().alerts.some((a) => !a.triggered && alertTrigger(a) === 'close')) {
      useAlertStore.getState().checkCandleCloses(Date.now());
    }
  }, CANDLE_CLOSE_CHECK_MS);

  engineTeardown = () => {
    clearInterval(closeTimer);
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
