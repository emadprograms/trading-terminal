import {
  alertMessage, alertTrigger, closeDueCandles, firedElsewhere, localAlert, sharedAlert, stepAlerts, withFired, type Alert,
} from '../src/lib/alertRules';
import type { InstrumentDetails } from '../src/lib/instrumentClass';
import { MAX_PRECISION, precisionOfPrice } from '../src/lib/pricePrecision';
import { useInstrumentDetailsStore } from '../src/store/useInstrumentDetailsStore';
import type { StateStore } from './state-store';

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

const API_URL = 'https://demo-api-capital.backend-capital.com/api/v1';
const STREAM_URL = 'wss://api-streaming-capital.backend-capital.com/connect';
/** Capital.com streams at most this many instruments per connection. */
export const MAX_EPICS = 40;

const TICK_MS = 250;
/** Silence after which a ping asks whether the stream is still alive, and how long it may take. */
const SILENCE_MS = 15_000;
const ANSWER_MS = 10_000;
/** The login lapses after 10 minutes without a request. */
const KEEP_ALIVE_MS = 4 * 60_000;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;
/** Wrong key or password: more tries could lock the account. */
const MAX_REFUSED_LOGINS = 3;
const REQUEST_TIMEOUT_MS = 15_000;
const STABLE_MS = 60_000;
export const START_DELAY_MS = 5_000;

export interface WatcherLog { info: (message: string) => void; warn: (message: string) => void }

export interface WatcherDeps {
  store: StateStore;
  log: WatcherLog;
  /** Announce a fired alert. Called once per firing. */
  announce: (message: string, alert: Alert) => void;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
}

interface Login { cst: string; securityToken: string }

class RefusedLogin extends Error {}

export function startAlertWatcher(deps: WatcherDeps): () => void {
  const env = deps.env ?? process.env;
  const fetchFn = deps.fetch ?? fetch;
  const Socket = deps.WebSocket ?? WebSocket;
  const { store, log } = deps;

  const key = env.CAPITAL_API_KEY_DEMO || env.CAPITAL_API_KEY || '';
  const identifier = env.CAPITAL_USER || env.VITE_CAPITAL_USER || '';
  const password = env.CAPITAL_PASSWORD || env.VITE_CAPITAL_PASSWORD || '';
  if (!key || !identifier || !password) {
    log.info('[alerts] not watching with the page closed: no DEMO key or login in the environment.');
    return () => {};
  }

  let alerts: Alert[] = [];
  const prices = new Map<string, { bid: number; ask: number }>();
  const precisions = new Map<string, number>();
  const announced = new Set<string>();

  let stopped = false;
  let login: Login | null = null;
  let socket: WebSocket | null = null;
  let connecting = false;
  let streaming = new Set<string>();
  // The page logs in when the server starts too, and Capital.com takes one login per second.
  let retryAt = Date.now() + START_DELAY_MS;
  let failures = 0;
  let refusedLogins = 0;
  let openedAt = 0;
  let lastMessageAt = 0;
  let pingAt: number | null = null;
  /** This stream answered a ping, so silence after one means it is dead. */
  let answersPings = false;
  let keptAliveAt = 0;
  let tooManyLogged = false;
  let correlation = 0;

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

  const headers = () => ({ 'X-CAP-API-KEY': key, ...(login ? { CST: login.cst, 'X-SECURITY-TOKEN': login.securityToken } : {}) });
  const call = (path: string, init: RequestInit = {}) =>
    fetchFn(`${API_URL}${path}`, { ...init, headers: { ...headers(), ...init.headers }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

  async function logIn(): Promise<Login> {
    login = null;
    const res = await call('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password }),
    });
    await res.arrayBuffer().catch(() => {});
    if (res.status === 401 || res.status === 403 || res.status === 400) throw new RefusedLogin(`Capital.com refused the login (${res.status})`);
    const cst = res.headers.get('CST');
    const securityToken = res.headers.get('X-SECURITY-TOKEN');
    if (!res.ok || !cst || !securityToken) throw new Error(`login failed (${res.status})`);
    return { cst, securityToken };
  }

  /** Decimals for the message, and what decides the trading day of a daily candle. */
  async function readDetails(epics: string[]) {
    const missing = epics.filter((e) => !(e in useInstrumentDetailsStore.getState().details));
    if (!missing.length) return;
    const res = await call(`/markets?epics=${encodeURIComponent(missing.join(','))}`);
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

  function send(destination: string, payload?: object) {
    if (!login || socket?.readyState !== 1) return;
    socket.send(JSON.stringify({ destination, correlationId: String(++correlation), ...login, ...(payload ? { payload } : {}) }));
  }

  function hangUp() {
    const old = socket;
    socket = null;
    streaming = new Set();
    pingAt = null;
    answersPings = false;
    if (!old) return;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try { old.close(); } catch { /* already closed */ }
  }

  function lost(reason: string, newLogin: boolean) {
    // A stream that held for a while and dropped starts over quickly.
    if (openedAt && Date.now() - openedAt > STABLE_MS) failures = 0;
    openedAt = 0;
    hangUp();
    if (newLogin) login = null;
    const delay = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** failures++);
    retryAt = Date.now() + delay;
    if (failures === 1 || failures === 4) log.warn(`[alerts] price stream lost (${reason}); trying again.`);
  }

  function onMessage(text: string) {
    let message: any;
    try { message = JSON.parse(text); } catch { return; }
    if (message.status === 'ERROR') {
      const code = String(message.payload?.errorCode ?? message.errorCode ?? '');
      if (/token|session|auth/i.test(code)) lost(code, true);
      return;
    }
    if (message.destination === 'ping') answersPings = true;
    if (message.destination !== 'quote' || !message.payload) return;
    const { epic, bid, ofr } = message.payload;
    if (typeof epic !== 'string' || !Number.isFinite(bid) || !Number.isFinite(ofr)) return;
    prices.set(epic, { bid, ask: ofr });
    step(stepAlerts(alerts, epic, bid, ofr, Date.now()));
  }

  async function connect() {
    connecting = true;
    try {
      login ??= await logIn();
      refusedLogins = 0;
      keptAliveAt = Date.now();
      await readDetails(activeEpics()).catch(() => {});
      if (stopped) return;
      const ws = new Socket(STREAM_URL);
      socket = ws;
      lastMessageAt = Date.now();
      ws.onopen = () => { openedAt = lastMessageAt = Date.now(); send('ping'); followEpics(); };
      ws.onmessage = (event) => { lastMessageAt = Date.now(); pingAt = null; onMessage(String(event.data)); };
      // A new login after a drop: an expired one is a common cause, and it costs one request.
      ws.onclose = () => { if (ws === socket) lost('closed', true); };
      ws.onerror = () => {};
    } catch (err) {
      if (err instanceof RefusedLogin && ++refusedLogins >= MAX_REFUSED_LOGINS) {
        log.warn(`[alerts] ${err.message} ${MAX_REFUSED_LOGINS} times; not watching with the page closed until the server restarts.`);
        stop();
        return;
      }
      lost(err instanceof Error ? err.message : 'no connection', true);
    } finally {
      connecting = false;
    }
  }

  /** Subscribe to what has an active alert, and drop what no longer has one. */
  function followEpics() {
    if (socket?.readyState !== 1) return;
    const wanted = new Set(activeEpics());
    const drop = [...streaming].filter((e) => !wanted.has(e));
    const add = [...wanted].filter((e) => !streaming.has(e));
    if (drop.length) {
      send('marketData.unsubscribe', { epics: drop });
      // Its price stops here: a later alert on it must not start from an old one.
      drop.forEach((e) => prices.delete(e));
    }
    if (add.length) {
      send('marketData.subscribe', { epics: add });
      if (login) readDetails(add).catch(() => {});
      log.info(`[alerts] watching ${[...wanted].join(', ')}.`);
    }
    streaming = wanted;
  }

  function tick() {
    const now = Date.now();
    if (alerts.some((a) => !a.triggered && alertTrigger(a) === 'close')) step(closeDueCandles(alerts, now));

    if (!alerts.some((a) => !a.triggered)) {
      if (socket) { hangUp(); login = null; prices.clear(); }
      return;
    }
    if (!socket) {
      if (!connecting && now >= retryAt) void connect();
      return;
    }
    if (pingAt !== null) {
      if (now - pingAt > ANSWER_MS) lost('no answer', true);
    } else if (answersPings && now - lastMessageAt > SILENCE_MS) {
      pingAt = now;
      if (socket.readyState === 1) send('ping');
    }
    if (socket && now - keptAliveAt > KEEP_ALIVE_MS) {
      keptAliveAt = now;
      call('/ping').then((res) => { if (res.status === 401 && !stopped) lost('login expired', true); }).catch(() => {});
    }
  }

  const guarded = (run: () => void) => () => {
    // Runs inside the server that trades go through: nothing here may take that down.
    try { run(); } catch (err) { log.warn(`[alerts] ${err instanceof Error ? err.message : err}`); }
  };

  const update = guarded(() => { readAlerts(); followEpics(); });
  const unsubscribe = store.onChange((changed) => { if (changed === 'alerts') update(); });
  const timer = setInterval(guarded(tick), TICK_MS);
  timer.unref?.();
  update();

  function stop() {
    stopped = true;
    clearInterval(timer);
    unsubscribe();
    hangUp();
    login = null;
  }
  return stop;
}
