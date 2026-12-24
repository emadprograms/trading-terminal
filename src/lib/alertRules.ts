import { getBucketTime } from './live-bars';
import { formatLevel } from './pricePrecision';
import { TF_MINUTES, type Timeframe } from '../types';

/**
 * Price alerts: what an alert is and when it fires. No browser or store here, so the page and
 * the alert watcher on the Mac (scripts/alert-watcher.ts) judge every price the same way.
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
export const isTrigger = (v: unknown): v is AlertTrigger => v === 'touch' || v === 'close';
export const isTimeframe = (v: unknown): v is Timeframe => typeof v === 'string' && v in TF_MINUTES;
/** Timeframe a close alert uses when none was given. */
export const DEFAULT_CLOSE_TIMEFRAME: Timeframe = '1H';
/** Short timeframe name for tags and messages: 5m, 1H, 1D. */
export const timeframeLabel = (tf: Timeframe | undefined): string =>
  !tf ? '' : tf.endsWith('min') ? `${tf.replace('min', '')}m` : tf;

export const isRepeat = (v: unknown): v is AlertRepeat => v === 'once' || v === 'every';
export const isCrossing = (v: unknown): v is AlertCrossing => v === 'both' || v === 'up' || v === 'down';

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

export const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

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
          // Same id for the same firing on every page and in the watcher, so it is one record.
          id: `${alert.id}:${still.fireCount}`,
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
  // A repeating alert that already rang for this close, on another page or in the watcher.
  if (alertRepeat(alert) === 'every' && alert.lastFiredAt !== undefined && alert.candleTime !== undefined
    && candleOf(alert, alert.lastFiredAt) > alert.candleTime) return reset({ ...alert, lastPrice: close });
  return reset(crossStep(alert, close, now, fired));
}

export interface AlertStep {
  alerts: Alert[];
  /** What fired, in order: the alert itself ('once'), or its fired record ('every'). */
  fired: Alert[];
  changed: boolean;
}

const candleOf = (alert: Alert, now: number) => getBucketTime(now, alert.timeframe ?? DEFAULT_CLOSE_TIMEFRAME, alert.epic);

/** One tick of an epic: bid alerts check `bid`, ask alerts check `ask`. */
export function stepAlerts(alerts: Alert[], epic: string, bid: number, ask: number | undefined, now: number): AlertStep {
  const fired: Alert[] = [];
  let changed = false;
  const next = alerts.map((alert) => {
    if (alert.triggered || alert.epic !== epic) return alert;
    const price = alertSide(alert) === 'ask' ? ask : bid;
    if (!isPrice(price)) return alert;

    if (alertTrigger(alert) === 'close') {
      const candleTime = candleOf(alert, now);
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
  return { alerts: next, fired, changed };
}

/** Close alerts: treat every candle whose time is up as closed. */
export function closeDueCandles(alerts: Alert[], now: number): AlertStep {
  const fired: Alert[] = [];
  let changed = false;
  const next = alerts.map((alert) => {
    if (alert.triggered || alertTrigger(alert) !== 'close' || alert.candleTime === undefined) return alert;
    if (candleOf(alert, now) === alert.candleTime) return alert;
    changed = true;
    return closeCandle(alert, now, fired);
  });
  return { alerts: next, fired, changed };
}

/** The list with the fired records of repeating alerts added, newest ALERT_REPEAT_HISTORY per alert. */
export function withFired(alerts: Alert[], fired: Alert[]): Alert[] {
  const have = new Set(alerts.map((a) => a.id));
  const records = fired.filter((a) => a.sourceId && !have.has(a.id));
  let next = records.length ? [...alerts, ...records] : alerts;
  for (const sourceId of new Set(records.map((r) => r.sourceId!))) {
    const mine = next.filter((a) => a.sourceId === sourceId);
    if (mine.length > ALERT_REPEAT_HISTORY) {
      const drop = new Set(mine.slice(0, mine.length - ALERT_REPEAT_HISTORY).map((a) => a.id));
      next = next.filter((a) => !drop.has(a.id));
    }
  }
  return next;
}

/** An alert without the last seen prices, which belong to whoever is watching (a page, or the watcher). */
export function sharedAlert(alert: Alert): Omit<Alert, 'lastPrice'> {
  const { lastPrice: _lastPrice, candleTime: _candleTime, candlePrice: _candlePrice, ...shared } = alert;
  return shared;
}

/**
 * A shared alert as this watcher should hold it: with the prices it had already seen for it, or,
 * when the alert is new to it, starting from the price right now. Null for a malformed one.
 */
export function localAlert(
  shared: unknown,
  known: Alert | undefined,
  priceNow: (epic: string, side: PriceSide) => number | null,
): Alert | null {
  const a = shared as Alert | null;
  if (!a || typeof a !== 'object' || typeof a.id !== 'string' || typeof a.epic !== 'string' || !isPrice(a.targetPrice)) return null;
  const clean = { ...(sharedAlert(a) as Alert), triggered: a.triggered === true };
  const same = known && known.epic === a.epic && known.targetPrice === a.targetPrice && alertSide(known) === alertSide(a);
  const out: Alert = { ...clean, lastPrice: same ? known.lastPrice : clean.triggered ? a.triggerPrice ?? null : priceNow(a.epic, alertSide(a)) };
  if (alertTrigger(a) === 'close') {
    out.candlePrice = same ? known.candlePrice ?? null : null;
    if (same && known.candleTime !== undefined) out.candleTime = known.candleTime;
  }
  return out;
}

/** A firing seen elsewhere is announced here too, unless it is older than this. */
export const REMOTE_FIRE_FRESH_MS = 2 * 60_000;

/** Alerts that were still active in `before` and that someone else fired a moment ago. */
export function firedElsewhere(before: ReadonlyMap<string, Alert>, after: Alert[], now: number): Alert[] {
  return after.filter((alert) => {
    if (!alert.triggered || !alert.direction || !isPrice(alert.triggerPrice)) return false;
    if (now - (alert.triggeredAt ?? 0) > REMOTE_FIRE_FRESH_MS) return false;
    const known = before.get(alert.id);
    return alert.sourceId ? !known && before.has(alert.sourceId) : known !== undefined && !known.triggered;
  });
}

/** What a fired alert says, e.g. "EURUSD ask crossed above 1.1000 (now 1.1002)". */
export function alertMessage(alert: Alert, price: number, direction: CrossDirection, precision: number): string {
  if (alertTrigger(alert) === 'close') {
    // e.g. "AAPL 5m candle closed above 180.00 (close 180.12, bid)".
    const closed = direction === 'down' ? 'closed below' : 'closed above';
    return `${alert.epic} ${timeframeLabel(alert.timeframe)} candle ${closed} ${formatLevel(alert.targetPrice, precision)} (close ${price.toFixed(precision)}, ${alertSide(alert)})`;
  }
  const verb = direction === 'down' ? 'crossed below' : 'crossed above';
  return `${alert.epic} ${alertSide(alert)} ${verb} ${formatLevel(alert.targetPrice, precision)} (now ${price.toFixed(precision)})`;
}
