import {
  alertMessage, alertTrigger, closeDueCandles, firedElsewhere, localAlert, sharedAlert, stepAlerts, withFired, type Alert,
} from '../src/lib/alertRules';
import type { InstrumentDetails } from '../src/lib/instrumentClass';
import { MAX_PRECISION, precisionOfPrice } from '../src/lib/pricePrecision';
import { useInstrumentDetailsStore } from '../src/store/useInstrumentDetailsStore';
import { createBrokerStream, MAX_EPICS, type WatcherLog } from './broker-stream';
import type { StateStore } from './state-store';

export { MAX_EPICS, type WatcherLog };

/**
 * Watches the price alerts from the server itself, so they go off while no page is open. It runs
 * as long as `npm start` or `npm run dev` does and the Mac is awake.
 *
 * It reads the alerts saved on this Mac (state-store.ts), follows their prices over its own
 * streaming connection and judges them with the same rules as the page (alertRules.ts). A fired
 * alert is marked in the saved state, so every page shows it as fired, and is announced once.
 *
 * It only ever reads prices: it logs in to DEMO, also when the page trades LIVE, and has no code
 * that places or changes anything. With no active alert it is not logged in at all.
 */

const TICK_MS = 250;
export const START_DELAY_MS = 5_000;

export interface WatcherDeps {
  store: StateStore;
  log: WatcherLog;
  /** Announce a fired alert. Called once per firing. */
  announce: (message: string, alert: Alert) => void;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
}

export function startAlertWatcher(deps: WatcherDeps): () => void {
  const { store, log } = deps;

  let alerts: Alert[] = [];
  const prices = new Map<string, { bid: number; ask: number }>();
  const precisions = new Map<string, number>();
  const announced = new Set<string>();

  let tooManyLogged = false;

  const activeEpics = (): string[] => {
    const epics = [...new Set(alerts.filter((a) => !a.triggered).map((a) => a.epic))];
    if (epics.length > MAX_EPICS && !tooManyLogged) {
      tooManyLogged = true;
      log.warn(`[alerts] alerts on ${epics.length} symbols; only the first ${MAX_EPICS} can be watched with the page closed.`);
    }
    return epics.slice(0, MAX_EPICS);
  };

  const priceNow = (epic: string, side: 'bid' | 'ask') => prices.get(epic)?.[side] ?? null;

  function announce(fired: Alert[]) {
    for (const alert of fired) {
      if (announced.has(alert.id)) continue;
      announced.add(alert.id);
      const price = alert.triggerPrice!;
      const precision = precisions.get(alert.epic) ?? Math.max(2, precisionOfPrice(alert.targetPrice));
      const message = alertMessage(alert, price, alert.direction!, Math.min(MAX_PRECISION, precision));
      log.info(`[alerts] ${message}`);
      try {
        deps.announce(message, alert);
      } catch {
        log.warn('[alerts] the alert could not be announced.');
      }
    }
  }

  /** Read the saved alerts, keeping the prices already seen for the ones still there. */
  function readAlerts() {
    const value = store.get('alerts')?.value as { alerts?: unknown } | undefined;
    const known = new Map(alerts.map((a) => [a.id, a]));
    alerts = (Array.isArray(value?.alerts) ? value.alerts : [])
      .map((a: any) => localAlert(a, known.get(a?.id), priceNow))
      .filter((a): a is Alert => a !== null);
    // An open page may have been quicker; that alert still has to reach the phone.
    announce(firedElsewhere(known, alerts, Date.now()));
  }

  /** Mark what fired in the saved alerts. Only those alerts are touched, and only if still there. */
  function saveFired(fired: Alert[]) {
    const entry = store.get('alerts');
    const value = entry?.value as { alerts?: Alert[] } | undefined;
    if (!entry || !Array.isArray(value?.alerts)) return;
    const now = new Map(alerts.map((a) => [a.id, a]));
    const changed = new Set(fired.map((a) => a.sourceId ?? a.id));
    const next = value.alerts.map((a) => (changed.has(a.id) && !a.triggered && now.has(a.id) ? sharedAlert(now.get(a.id)!) as Alert : a));
    const records = fired.filter((a) => a.sourceId && next.some((n) => n.id === a.sourceId)).map((a) => sharedAlert(a) as Alert);
    store.put('alerts', entry.rev, { ...value, alerts: withFired(next, records) });
  }

  function step(result: { alerts: Alert[]; fired: Alert[]; changed: boolean }) {
    if (!result.changed) return;
    alerts = withFired(result.alerts, result.fired);
    if (!result.fired.length) return;
    announce(result.fired);
    try {
      saveFired(result.fired);
    } catch (err) {
      log.warn(`[alerts] the fired alert could not be saved: ${err instanceof Error ? err.message : err}`);
    }
  }

  // ---- broker connection -------------------------------------------------------------------

  /** Decimals for the message, and what decides the trading day of a daily candle. */
  async function readDetails(epics: string[]) {
    const missing = epics.filter((e) => !(e in useInstrumentDetailsStore.getState().details));
    if (!missing.length) return;
    const res = await stream!.call(`/markets?epics=${encodeURIComponent(missing.join(','))}`);
    if (!res.ok) return;
    const data = await res.json() as any;
    const details: Record<string, InstrumentDetails> = {};
    for (const entry of Array.isArray(data?.marketDetails) ? data.marketDetails : []) {
      const { epic, type, currency, openingHours } = entry?.instrument ?? {};
      if (typeof epic !== 'string') continue;
      details[epic] = { type, currency, openingHours };
      const decimals = entry?.snapshot?.decimalPlacesFactor;
      if (Number.isInteger(decimals) && decimals >= 0 && decimals <= MAX_PRECISION) precisions.set(epic, decimals);
    }
    useInstrumentDetailsStore.setState((s) => ({ details: { ...s.details, ...details } }));
  }

  const stream = createBrokerStream({
    tag: '[alerts]',
    log,
    env: deps.env,
    fetch: deps.fetch,
    WebSocket: deps.WebSocket,
    startDelayMs: START_DELAY_MS,
    epics: activeEpics,
    onQuote: (epic, bid, ask) => {
      prices.set(epic, { bid, ask });
      step(stepAlerts(alerts, epic, bid, ask, Date.now()));
    },
    onLogin: () => readDetails(activeEpics()).catch(() => {}),
    onFollow: (added, dropped, all) => {
      // Its price stops here: a later alert on it must not start from an old one.
      dropped.forEach((e) => prices.delete(e));
      if (!added.length) return;
      readDetails(added).catch(() => {});
      log.info(`[alerts] watching ${all.join(', ')}.`);
    },
    onGaveUp: (reason) => {
      log.warn(`[alerts] ${reason}; not watching with the page closed until the server restarts.`);
      stop();
    },
  });
  if (!stream) {
    log.info('[alerts] not watching with the page closed: no DEMO key or login in the environment.');
    return () => {};
  }

  function tick() {
    const now = Date.now();
    if (alerts.some((a) => !a.triggered && alertTrigger(a) === 'close')) step(closeDueCandles(alerts, now));

    const active = alerts.some((a) => !a.triggered);
    if (!active) prices.clear();
    stream!.tick(active);
  }

  const guarded = (run: () => void) => () => {
    // Runs inside the server that trades go through: nothing here may take that down.
    try { run(); } catch (err) { log.warn(`[alerts] ${err instanceof Error ? err.message : err}`); }
  };

  const update = guarded(() => { readAlerts(); stream.follow(); });
  const unsubscribe = store.onChange((changed) => { if (changed === 'alerts') update(); });
  const timer = setInterval(guarded(tick), TICK_MS);
  timer.unref?.();
  update();

  function stop() {
    clearInterval(timer);
    unsubscribe();
    stream!.stop();
  }
  return stop;
}
