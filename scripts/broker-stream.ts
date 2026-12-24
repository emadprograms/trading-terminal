/**
 * The server's own connection to Capital.com's DEMO account: one login, the live price stream, and
 * getting both back after a drop. Used by the alert watcher and the breakeven watcher, each with
 * its own connection. There is no LIVE address in here.
 */

export const API_URL = 'https://demo-api-capital.backend-capital.com/api/v1';
const STREAM_URL = 'wss://api-streaming-capital.backend-capital.com/connect';
/** Capital.com streams at most this many instruments per connection. */
export const MAX_EPICS = 40;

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

export interface WatcherLog { info: (message: string) => void; warn: (message: string) => void }

export interface StreamDeps {
  /** Starts every log line, e.g. "[alerts]". */
  tag: string;
  log: WatcherLog;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  startDelayMs: number;
  retryMaxMs?: number;
  /** The instruments whose prices are wanted now. */
  epics: () => string[];
  onQuote: (epic: string, bid: number, ask: number) => void;
  /** After a login, before the stream opens. Throwing means: try again later. */
  onLogin?: (accountId: string | null) => Promise<void>;
  /** What is followed changed. */
  onFollow?: (added: string[], dropped: string[], all: string[]) => void;
  /** The stream is gone, with the prices it brought. */
  onDrop?: () => void;
  /** The login was refused too often: nothing more is tried until the server restarts. */
  onGaveUp?: (reason: string) => void;
}

export interface BrokerStream {
  /** Keep the connection as it should be. Call often; `wanted` false hangs up and logs out. */
  tick: (wanted: boolean) => void;
  /** Subscribe to what `epics` names now, and drop the rest. */
  follow: () => void;
  /** Logged in and streaming. */
  isUp: () => boolean;
  /** A request to the DEMO account with this login. */
  call: (path: string, init?: RequestInit) => Promise<Response>;
  /** Give up this connection and make a new one, after a pause unless `now`. */
  reconnect: (reason: string, now?: boolean) => void;
  stop: () => void;
}

interface Login { cst: string; securityToken: string }
class RefusedLogin extends Error {}

/** Null when the environment holds no DEMO key or login. */
export function createBrokerStream(deps: StreamDeps): BrokerStream | null {
  const env = deps.env ?? process.env;
  const fetchFn = deps.fetch ?? fetch;
  const Socket = deps.WebSocket ?? WebSocket;
  const { log, tag } = deps;

  const key = env.CAPITAL_API_KEY_DEMO || env.CAPITAL_API_KEY || '';
  const identifier = env.CAPITAL_USER || env.VITE_CAPITAL_USER || '';
  const password = env.CAPITAL_PASSWORD || env.VITE_CAPITAL_PASSWORD || '';
  if (!key || !identifier || !password) return null;

  let stopped = false;
  let login: Login | null = null;
  let socket: WebSocket | null = null;
  let connecting = false;
  /** Grows when the connection being made is no longer wanted. */
  let attempt = 0;
  let streaming = new Set<string>();
  // The page logs in when the server starts too, and Capital.com takes one login per second.
  let retryAt = Date.now() + deps.startDelayMs;
  let failures = 0;
  let refusedLogins = 0;
  let openedAt = 0;
  let lastMessageAt = 0;
  let pingAt: number | null = null;
  /** This stream answered a ping, so silence after one means it is dead. */
  let answersPings = false;
  let keptAliveAt = 0;
  let correlation = 0;

  const headers = () => ({ 'X-CAP-API-KEY': key, ...(login ? { CST: login.cst, 'X-SECURITY-TOKEN': login.securityToken } : {}) });
  const call = (path: string, init: RequestInit = {}) =>
    fetchFn(`${API_URL}${path}`, { ...init, headers: { ...headers(), ...init.headers }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

  async function logIn(): Promise<string | null> {
    login = null;
    const res = await call('/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password }),
    });
    const body: any = await res.json().catch(() => null);
    if (res.status === 401 || res.status === 403 || res.status === 400) throw new RefusedLogin(`Capital.com refused the login (${res.status})`);
    const cst = res.headers.get('CST');
    const securityToken = res.headers.get('X-SECURITY-TOKEN');
    if (!res.ok || !cst || !securityToken) throw new Error(`login failed (${res.status})`);
    login = { cst, securityToken };
    return typeof body?.currentAccountId === 'string' ? body.currentAccountId : null;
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
    deps.onDrop?.();
  }

  function lost(reason: string) {
    // A stream that held for a while and dropped starts over quickly.
    if (openedAt && Date.now() - openedAt > STABLE_MS) failures = 0;
    openedAt = 0;
    hangUp();
    // A new login after a drop: an expired one is a common cause, and it costs one request.
    login = null;
    const delay = Math.min(deps.retryMaxMs ?? RETRY_MAX_MS, RETRY_MIN_MS * 2 ** failures++);
    retryAt = Date.now() + delay;
    if (failures === 1 || failures === 4) log.warn(`${tag} price stream lost (${reason}); trying again.`);
  }

  function onMessage(text: string) {
    let message: any;
    try { message = JSON.parse(text); } catch { return; }
    if (message.status === 'ERROR') {
      const code = String(message.payload?.errorCode ?? message.errorCode ?? '');
      if (/token|session|auth/i.test(code)) lost(code);
      return;
    }
    if (message.destination === 'ping') answersPings = true;
    if (message.destination !== 'quote' || !message.payload) return;
    const { epic, bid, ofr } = message.payload;
    if (typeof epic !== 'string' || !Number.isFinite(bid) || !Number.isFinite(ofr)) return;
    deps.onQuote(epic, bid, ofr);
  }

  async function connect() {
    connecting = true;
    const mine = ++attempt;
    try {
      const accountId = await logIn();
      if (stopped || mine !== attempt) return;
      refusedLogins = 0;
      keptAliveAt = Date.now();
      await deps.onLogin?.(accountId);
      if (stopped || mine !== attempt) return;
      const ws = new Socket(STREAM_URL);
      socket = ws;
      lastMessageAt = Date.now();
      ws.onopen = () => { openedAt = lastMessageAt = Date.now(); send('ping'); follow(); };
      ws.onmessage = (event) => { lastMessageAt = Date.now(); pingAt = null; onMessage(String(event.data)); };
      ws.onclose = () => { if (ws === socket) lost('closed'); };
      ws.onerror = () => {};
    } catch (err) {
      if (stopped || mine !== attempt) return;
      if (err instanceof RefusedLogin && ++refusedLogins >= MAX_REFUSED_LOGINS) {
        stop();
        deps.onGaveUp?.(`${err.message} ${MAX_REFUSED_LOGINS} times`);
        return;
      }
      lost(err instanceof Error ? err.message : 'no connection');
    } finally {
      connecting = false;
    }
  }

  function follow() {
    if (socket?.readyState !== 1) return;
    const wanted = new Set(deps.epics().slice(0, MAX_EPICS));
    const dropped = [...streaming].filter((e) => !wanted.has(e));
    const added = [...wanted].filter((e) => !streaming.has(e));
    if (dropped.length) send('marketData.unsubscribe', { epics: dropped });
    if (added.length) send('marketData.subscribe', { epics: added });
    streaming = wanted;
    if (added.length || dropped.length) deps.onFollow?.(added, dropped, [...wanted]);
  }

  function tick(wanted: boolean) {
    if (stopped) return;
    const now = Date.now();
    if (!wanted) {
      attempt++;
      hangUp();
      login = null;
      return;
    }
    if (!socket) {
      if (!connecting && now >= retryAt) void connect();
      return;
    }
    if (pingAt !== null) {
      if (now - pingAt > ANSWER_MS) lost('no answer');
    } else if (answersPings && now - lastMessageAt > SILENCE_MS) {
      pingAt = now;
      if (socket.readyState === 1) send('ping');
    }
    if (socket && now - keptAliveAt > KEEP_ALIVE_MS) {
      keptAliveAt = now;
      call('/ping').then((res) => { if (res.status === 401 && !stopped) lost('login expired'); }).catch(() => {});
    }
  }

  function stop() {
    stopped = true;
    attempt++;
    hangUp();
    login = null;
  }

  return {
    tick,
    follow,
    call,
    stop,
    isUp: () => !!login && socket?.readyState === 1,
    reconnect: (reason, now = false) => {
      if (stopped) return;
      attempt++;
      if (!now) { lost(reason); return; }
      hangUp();
      login = null;
      retryAt = Date.now();
    },
  };
}
