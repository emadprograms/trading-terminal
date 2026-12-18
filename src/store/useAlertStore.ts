import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { usePriceStore } from './usePriceStore';
import { wsManager } from '../lib/ws-manager';
import { newId } from '../lib/newId';
import { getBucketTime } from '../lib/live-bars';
import { TF_MINUTES, type Timeframe } from '../types';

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
 *
 * FIRES ON: 'touch' (default) checks every tick as above. 'close' checks only
 * candle closes on the timeframe of the chart the alert was set on: the price
 * last seen in a candle is its close, and the alert fires when a close is on the
 * other side of the level from the previous close (or from the price when the
 * alert was made). A wick through the level that closes back does not fire. A
 * candle counts as closed when its time is up, or when the first tick of the
 * next candle arrives. 'every' close alerts have no cooldown: one close per
 * candle already spaces them out.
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

/** What fires an alert: any price that reaches the level, or only a candle close past it. */
export type AlertTrigger = 'touch' | 'close';
export const alertTrigger = (a: { trigger?: AlertTrigger }): AlertTrigger => (a.trigger === 'close' ? 'close' : 'touch');
const isTrigger = (v: unknown): v is AlertTrigger => v === 'touch' || v === 'close';
const isTimeframe = (v: unknown): v is Timeframe => typeof v === 'string' && v in TF_MINUTES;
/** Timeframe a close alert uses when none was given. */
export const DEFAULT_CLOSE_TIMEFRAME: Timeframe = '1H';
/** Short timeframe name for tags and messages: 5m, 1H, 1D. */
export const timeframeLabel = (tf: Timeframe | undefined): string =>
  !tf ? '' : tf.endsWith('min') ? `${tf.replace('min', '')}m` : tf;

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
  /** Fires on any price reaching the level (default, also when missing) or on a candle close. */
  trigger?: AlertTrigger;
  /** Close alerts: the candle timeframe (the chart's, when the alert was set). */
  timeframe?: Timeframe;
  /** Close alerts: bar time (unix seconds) of the candle in progress, and the last price in it. */
  candleTime?: number;
  candlePrice?: number | null;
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

const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const currentPrice = (epic: string, side: PriceSide): number | null => {
  const v = usePriceStore.getState?.()?.prices?.[epic]?.[side];
  return isPrice(v) ? v : null;
};

/**
 * One price for a touch alert, or one candle close for a close alert: fire on a cross of the
 * level in the wanted direction, otherwise move the reference. Returns the alert unchanged
 * (same object) when nothing changed. A firing is pushed onto `fired`.
 */
function crossStep(alert: Alert, price: number, now: number, fired: Alert[]): Alert {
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
        alertTrigger(alert) === 'touch' &&
        alert.lastFiredAt !== undefined &&
        now - alert.lastFiredAt < ALERT_REPEAT_COOLDOWN_MS;

      if (wanted && !cooling) {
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
  return { ...alert, lastPrice: price };
}

/** Close alerts: the candle in progress has closed at its last price; check that close. */
function closeCandle(alert: Alert, now: number, fired: Alert[]): Alert {
  const close = alert.candlePrice;
  const reset = (a: Alert): Alert => {
    const out = { ...a, candlePrice: null };
    delete out.candleTime;
    return out;
  };
  if (!isPrice(close)) return reset(alert);
  return reset(crossStep(alert, close, now, fired));
}

let commit: (next: Alert[], fired: Alert[]) => void = () => {};

export const useAlertStore = create<AlertStore>()(
  persist(
    (set, get) => {
      commit = (next, fired) => {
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
        const fired: Alert[] = [];
        let changed = false;

        const next = get().alerts.map((alert) => {
          if (alert.triggered || alert.epic !== epic) return alert;
          const price = alertSide(alert) === 'ask' ? ask : bid;
          if (!isPrice(price)) return alert;

          if (alertTrigger(alert) === 'close') {
            const candleTime = getBucketTime(now, alert.timeframe ?? DEFAULT_CLOSE_TIMEFRAME, alert.epic);
            let updated = alert;
            // First tick of a new candle: the previous candle closed at its last price.
            if (alert.candleTime !== undefined && alert.candleTime !== candleTime) {
              updated = closeCandle(alert, now, fired);
            }
            if (updated.candleTime === candleTime && updated.candlePrice === price) return alert;
            changed = true;
            return { ...updated, candleTime, candlePrice: price };
          }

          const result = crossStep(alert, price, now, fired);
          if (result !== alert) changed = true;
          return result;
        });

        if (changed) commit(next, fired);
      },

      checkCandleCloses: (now = Date.now()) => {
        const fired: Alert[] = [];
        let changed = false;
        const next = get().alerts.map((alert) => {
          if (alert.triggered || alertTrigger(alert) !== 'close' || alert.candleTime === undefined) return alert;
          const candleTime = getBucketTime(now, alert.timeframe ?? DEFAULT_CLOSE_TIMEFRAME, alert.epic);
          if (candleTime === alert.candleTime) return alert;
          changed = true;
          return closeCandle(alert, now, fired);
        });
        if (changed) commit(next, fired);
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
