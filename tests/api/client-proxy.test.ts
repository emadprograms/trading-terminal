/**
 * Regression tests for session-get-blocked-by-allowlist: the REAL client code drives the REAL
 * /api middleware and handlers, and only the broker (undici) is faked. Mocking /api itself
 * hides a call the proxy refuses; here it fails, even when the client swallows the refusal.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { request } from 'undici';
import { http, HttpResponse } from 'msw';
import { toast } from 'sonner';
import { server } from '../setup';
import { createApiMiddleware } from '../../scripts/api-middleware';
import { api, createSession, DEFAULT_REQUEST_TIMEOUT_MS, fetchSessionAccount, reauthenticate, switchSessionAccount } from '../../src/services/client';
import { tradeApi } from '../../src/services/trade';
import { marketApi } from '../../src/services/market';
import { accountApi } from '../../src/services/account';
import { watchlistApi } from '../../src/services/watchlist';
import { switchAccount } from '../../src/lib/session-lifecycle';
import { useSessionStore } from '../../src/store/useSessionStore';
import { useTradeStore } from '../../src/store/useTradeStore';
import { createMocks, upstream } from './mocks';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock('../../src/lib/ws-manager', () => ({
  wsManager: { connect: vi.fn(), disconnect: vi.fn(), restart: vi.fn(), syncEnvironment: vi.fn() },
}));
vi.mock('undici', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return { ...actual, request: vi.fn() };
});

// ---------------------------------------------------------------------------
// The faked broker

const DEFAULT_ACCOUNT = 'ACC-DEFAULT';
const DEAL = '006011e7-0001-54c4-0000-000080560043';
const REFERENCE = 'o_cf9bf29b-1b4e-4a3c-9d3a-5c1d2e8f0a11';

/**
 * What happens to a PUT /session. "applied late": the answer is lost and the broker switches only
 * after answering the next GET. "no answer yet": nothing happens until `finishSwitch`.
 */
type SwitchFate =
  | 'answered'
  | 'refused'
  | 'applied, answer lost'
  | 'not applied, answer lost'
  | 'applied late, answer lost'
  | 'moved elsewhere, answer lost'
  | 'no answer yet';

interface Broker {
  /** Live sessions by CST. */
  sessions: Map<string, { token: string; account: string }>;
  /** Fates of the coming account switches, in order; then 'answered'. */
  switches: SwitchFate[];
  /** Switches the broker applies only after answering the next GET /session. */
  late: (() => void)[];
  /** Applies and answers the switch left at "no answer yet". */
  finishSwitch?: () => void;
  /** GET /session gets no answer. */
  readLost: boolean;
  /** DELETE of a position is refused while the position stays listed. */
  closeRefused: boolean;
  /** Added to every reply. */
  replyHeaders: Record<string, string>;
}

let broker: Broker;

function brokerRequest(url: string, options: any) {
  const { pathname } = new URL(url);
  const method: string = options.method;
  const body = options.body?.length ? JSON.parse(options.body.toString()) : undefined;
  const reply = (status: number, payload: object, headers: Record<string, string> = {}) =>
    upstream(status, { ...broker.replyHeaders, ...headers }, payload);
  const lost = () => {
    throw new Error('socket hang up');
  };

  if (options.headers['X-CAP-API-KEY'] !== 'test-api-key') return reply(401, { errorCode: 'error.invalid.api.key' });

  if (method === 'POST' && pathname === '/api/v1/session') {
    if (body?.identifier !== 'owner' || body?.password !== 'secret') return reply(401, { errorCode: 'error.invalid.details' });
    const n = broker.sessions.size + 1;
    broker.sessions.set(`cst-${n}`, { token: `tok-${n}`, account: DEFAULT_ACCOUNT });
    return reply(200, { currentAccountId: DEFAULT_ACCOUNT }, { cst: `cst-${n}`, 'x-security-token': `tok-${n}` });
  }

  const session = broker.sessions.get(options.headers.CST);
  if (!session || session.token !== options.headers['X-SECURITY-TOKEN']) {
    return reply(401, { errorCode: 'error.invalid.session.token' });
  }

  const route = `${method} ${pathname.replace('/api/v1/', '')}`;
  if (route === 'GET session') {
    if (broker.readLost) lost();
    const answer = reply(200, { clientId: 'client-1', accountId: session.account, currency: 'USD' });
    broker.late.splice(0).forEach((apply) => apply());
    return answer;
  }
  if (route === 'PUT session') {
    const fate = broker.switches.shift() ?? 'answered';
    const apply = () => {
      session.account = body.accountId;
    };
    if (fate === 'refused') return reply(400, { errorCode: 'error.invalid.accountId' });
    if (fate === 'not applied, answer lost') lost();
    if (fate === 'applied late, answer lost') {
      broker.late.push(apply);
      lost();
    }
    if (fate === 'moved elsewhere, answer lost') {
      session.account = 'ACC-OTHER';
      lost();
    }
    if (fate === 'no answer yet') {
      return new Promise<ReturnType<typeof reply>>((resolve) => {
        broker.finishSwitch = () => {
          apply();
          resolve(reply(200, { dealingEnabled: true }));
        };
      });
    }
    if (session.account === body.accountId) return reply(400, { errorCode: 'error.not-different.accountId' });
    apply();
    if (fate === 'applied, answer lost') lost();
    return reply(200, { dealingEnabled: true });
  }
  if (route.startsWith('DELETE positions/') && broker.closeRefused) return reply(400, { errorCode: 'error.invalid.request' });

  const position = { position: { dealId: DEAL, size: 2, direction: 'BUY' }, market: { epic: 'US100' } };
  const accepted = { dealReference: REFERENCE };
  const answers: [RegExp, object][] = [
    [/^GET ping$/, { status: 'OK' }],
    [/^GET accounts$/, { accounts: [{ accountId: DEFAULT_ACCOUNT }] }],
    [/^GET prices\/[^/]+$/, { prices: [] }],
    [/^GET markets$/, { markets: [], marketDetails: [] }],
    [/^GET positions$/, { positions: [position] }],
    [/^GET workingorders$/, { workingOrders: [] }],
    [/^POST (positions|workingorders)$/, accepted],
    [/^(PUT|DELETE) positions\/[^/]+$/, accepted],
    [/^(PUT|DELETE) workingorders\/[^/]+$/, accepted],
    [/^GET confirms\/[^/]+$/, { dealStatus: 'ACCEPTED' }],
    [/^GET history\/activity$/, { activities: [] }],
    [/^GET watchlists$/, { watchlists: [{ id: '12345', name: 'Mine' }] }],
    [/^GET watchlists\/[^/]+$/, { markets: [] }],
    [/^PUT watchlists\/[^/]+$/, { status: 'SUCCESS' }],
    [/^DELETE watchlists\/[^/]+\/[^/]+$/, { status: 'SUCCESS' }],
  ];
  const answer = answers.find(([pattern]) => pattern.test(route));
  return answer ? reply(200, answer[1]) : reply(404, { errorCode: 'error.not-found' });
}

// ---------------------------------------------------------------------------
// The real proxy between the client's fetch and the broker

const handlers: Record<string, () => Promise<Record<string, unknown>>> = {
  accounts: () => import('../../api/accounts'),
  config: () => import('../../api/config'),
  market: () => import('../../api/market'),
  order: () => import('../../api/order'),
  ping: () => import('../../api/ping'),
  session: () => import('../../api/session'),
  watchlist: () => import('../../api/watchlist'),
};

const middleware = createApiMiddleware(
  process.cwd(),
  (file) => handlers[file.replace(/^.*\/api\/|\.ts$/g, '')](),
  { error: vi.fn(), warn: vi.fn() } as any,
);

const APP_HEADERS = { host: 'localhost:3001' };

/** Requests the proxy itself refused, as `METHOD url errorCode`. */
let refusals: string[] = [];

async function throughProxy(method: string, url: string, headers: Record<string, string>, body?: string) {
  const { req, res } = createMocks({ method, url, body, headers });
  await (middleware as any)(req, res, vi.fn());
  const refusal = /"errorCode":"(PROXY_[A-Z_]+)"/.exec(res.text)?.[1];
  if (refusal) refusals.push(`${method} ${url} ${refusal}`);
  return res;
}

/** Hand the proxy's answer to the client exactly as the handler produced it. */
function toResponse(res: any) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    for (const item of [value].flat()) headers.append(name, String(item));
  }
  return new HttpResponse(res.text, { status: res.statusCode, headers });
}

const toBroker = () =>
  (request as any).mock.calls.map(([url, options]: [string, any]) => `${options.method} ${new URL(url).pathname}`);

const session = () => useSessionStore.getState();

/** The account the app shows must be the one the broker has for the session the app is using. */
const expectShownAccountToBeReal = () =>
  expect(broker.sessions.get(session().cst!)?.account).toBe(session().selectedAccountId);

/** Run `start` and let the client's own request timeout expire on a switch the broker is sitting on. */
async function afterSwitchTimeout<T>(start: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = start();
    result.catch(() => {}); // awaited below; it may reject while the timers are advanced
    await vi.waitFor(() => expect(broker.finishSwitch).toBeDefined());
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_TIMEOUT_MS);
    vi.useRealTimers();
    return await result;
  } finally {
    vi.useRealTimers();
  }
}

/** A logged-in app whose session the broker has on `account`. */
function loggedIn(account: string) {
  broker.sessions.set('cst-0', { token: 'tok-0', account });
  useSessionStore.setState({ cst: 'cst-0', securityToken: 'tok-0', isAuthenticated: true, environment: 'DEMO', selectedAccountId: account });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CAPITAL_API_KEY', 'test-api-key');
  vi.stubEnv('CAPITAL_USER', 'owner');
  vi.stubEnv('CAPITAL_PASSWORD', 'secret');
  vi.stubEnv('ALLOW_LIVE_TRADING', undefined);
  broker = { sessions: new Map(), switches: [], late: [], readLost: false, closeRefused: false, replyHeaders: {} };
  refusals = [];
  (request as any).mockImplementation(async (url: string, options: any) => brokerRequest(url, options));
  server.use(
    http.all('http://localhost/api/*', async ({ request: incoming }) => {
      const { pathname, search } = new URL(incoming.url);
      // What a browser adds for the app's own origin.
      const headers = {
        ...Object.fromEntries(incoming.headers),
        ...APP_HEADERS,
        ...(incoming.method === 'GET' ? {} : { origin: 'http://localhost:3001' }),
      };
      const body = incoming.method === 'GET' ? undefined : (await incoming.text()) || undefined;
      return toResponse(await throughProxy(incoming.method, pathname + search, headers, body));
    }),
  );
});
afterEach(() => vi.unstubAllEnvs());

// ---------------------------------------------------------------------------

describe('the app can ask the broker which account is active', () => {
  afterEach(() => expect(refusals).toEqual([]));

  it('reads it with the stored session', async () => {
    loggedIn('ACC-B');

    await expect(fetchSessionAccount()).resolves.toBe('ACC-B');

    expect(toBroker()).toEqual(['GET /api/v1/session']);
    const [, options] = (request as any).mock.calls[0];
    expect(options.headers).toMatchObject({ CST: 'cst-0', 'X-SECURITY-TOKEN': 'tok-0', 'X-CAP-API-KEY': 'test-api-key' });
    expect(options.body).toBeUndefined();
  });

  it('reads a session that is not published yet (re-login)', async () => {
    loggedIn('ACC-B');
    const fresh = await createSession('DEMO');

    await expect(fetchSessionAccount(fresh)).resolves.toBe(DEFAULT_ACCOUNT);
  });

  it('answers null for dead tokens without starting a re-login', async () => {
    loggedIn('ACC-B');
    broker.sessions.clear();

    await expect(fetchSessionAccount()).resolves.toBeNull();

    expect(toBroker()).toEqual(['GET /api/v1/session']);
  });
});

describe('an account switch whose answer is lost', () => {
  const originals = { syncPositions: useTradeStore.getState().syncPositions, syncExecutions: useTradeStore.getState().syncExecutions };
  beforeEach(() => {
    // The re-sync after a switch runs unawaited; its calls are covered by the table below.
    useTradeStore.setState({ syncPositions: vi.fn(async () => {}), syncExecutions: vi.fn(async () => {}) });
    loggedIn('ACC-A');
  });
  afterEach(() => {
    useTradeStore.setState(originals);
    expect(refusals).toEqual([]);
  });

  it('is shown as done when the broker already reports it, without a new login', async () => {
    broker.switches = ['applied, answer lost'];

    await expect(switchAccount('ACC-B')).resolves.toBe(true);

    expect(session().selectedAccountId).toBe('ACC-B');
    expect(session().cst).toBe('cst-0');
    expect(toBroker()).toEqual(['PUT /api/v1/session', 'GET /api/v1/session']);
  });

  it.each<[string, SwitchFate, string]>([
    ['has not applied it', 'not applied, answer lost', 'ACC-A'],
    ['applies it only after saying so', 'applied late, answer lost', 'ACC-B'],
    ['reports a third account', 'moved elsewhere, answer lost', 'ACC-OTHER'],
  ])('is not settled when the broker %s: a new session replaces the old one', async (_name, fate, oldSessionEndsOn) => {
    broker.switches = [fate];

    await expect(switchAccount('ACC-B')).resolves.toBe(false);

    expect(broker.sessions.get('cst-0')?.account).toBe(oldSessionEndsOn);
    expect(session().cst).not.toBe('cst-0');
    expect(session().selectedAccountId).toBe('ACC-A');
    expectShownAccountToBeReal();
    expect(toBroker()).toEqual(['PUT /api/v1/session', 'GET /api/v1/session', 'POST /api/v1/session', 'PUT /api/v1/session']);
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/could not switch/i));
  });

  it('is not settled by an old report after a client timeout either', async () => {
    broker.switches = ['no answer yet'];

    await expect(afterSwitchTimeout(() => switchAccount('ACC-B'))).resolves.toBe(false);
    broker.finishSwitch!(); // the broker gets to the switch only now

    expect(broker.sessions.get('cst-0')?.account).toBe('ACC-B');
    expect(session().cst).not.toBe('cst-0');
    expect(session().selectedAccountId).toBe('ACC-A');
    expectShownAccountToBeReal();
  });

  it('disconnects when the new session cannot be confirmed on the account either', async () => {
    broker.switches = ['not applied, answer lost', 'applied late, answer lost'];

    await expect(switchAccount('ACC-B')).resolves.toBe(false);

    expect(session().isAuthenticated).toBe(false);
    expect(session().selectedAccountId).toBeNull();
  });
});

describe('re-login with no definite answer to the account restore', () => {
  afterEach(() => expect(refusals).toEqual([]));

  /** The app is on ACC-B with a session the broker has dropped. */
  beforeEach(() => {
    loggedIn('ACC-B');
    broker.sessions.clear();
  });

  const body = { epic: 'US100', direction: 'BUY', size: 1 };
  const order = () => api.post('order/v1/positions', { json: body });
  /** An order, an amendment and a close, all waiting on the same re-login. */
  const changes = () =>
    Promise.all([
      api.post('order/v1/positions', { json: body, throwHttpErrors: false }),
      api.put(`order/v1/positions/${DEAL}`, { json: { stopLevel: 1 }, throwHttpErrors: false }),
      api.delete(`order/v1/positions/${DEAL}`, { throwHttpErrors: false }),
    ]);
  /** The session each order change reached the broker on. */
  const changesSentOn = () =>
    (request as any).mock.calls
      .filter(([url, options]: [string, any]) => options.method !== 'GET' && url.includes('/api/v1/positions'))
      .map(([, options]: [string, any]) => options.headers.CST);

  const expectDisconnected = () => {
    expect(session().isAuthenticated).toBe(false);
    expect(session().selectedAccountId).toBeNull();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/ACC-B could not be restored/));
  };

  it('replays the order when the broker confirms the account was restored', async () => {
    broker.switches = ['applied, answer lost'];

    expect((await order()).status).toBe(200);

    const { cst } = session();
    expect(session().isAuthenticated).toBe(true);
    expect(session().selectedAccountId).toBe('ACC-B');
    expect(changesSentOn()).toEqual(['cst-0', cst]);
    expectShownAccountToBeReal();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each<[string, SwitchFate]>([
    ['still reports the login account', 'not applied, answer lost'],
    ['restores the account only after saying it had not', 'applied late, answer lost'],
    ['reports a third account', 'moved elsewhere, answer lost'],
  ])('disconnects and replays nothing when the broker %s', async (_name, fate) => {
    broker.switches = [fate];

    const answers = await changes();

    expect(answers.map((answer) => answer.status)).toEqual([401, 401, 401]);
    expect(changesSentOn()).toEqual(['cst-0', 'cst-0', 'cst-0']);
    expect(toBroker().filter((call: string) => call === 'POST /api/v1/session')).toHaveLength(1);
    expectDisconnected();
  });

  it('disconnects and replays nothing after a client timeout on the restore', async () => {
    broker.switches = ['no answer yet'];

    const answers = await afterSwitchTimeout(changes);
    broker.finishSwitch!();

    expect(answers.map((answer) => answer.status)).toEqual([401, 401, 401]);
    expect(changesSentOn()).toEqual(['cst-0', 'cst-0', 'cst-0']);
    expectDisconnected();
  });

  it('stays on the account the broker reports after a refusal, and does not replay on it', async () => {
    broker.switches = ['refused'];

    await expect(order()).rejects.toThrow(new RegExp(DEFAULT_ACCOUNT));

    expect(session().isAuthenticated).toBe(true);
    expect(session().selectedAccountId).toBe(DEFAULT_ACCOUNT);
    expectShownAccountToBeReal();
    expect(changesSentOn()).toEqual(['cst-0']);
  });

  it('disconnects when the broker cannot be asked either', async () => {
    broker.switches = ['not applied, answer lost'];
    broker.readLost = true;

    await expect(order()).rejects.toThrow();

    expect(session().isAuthenticated).toBe(false);
    expect(changesSentOn()).toEqual(['cst-0']);
  });
});

describe('GET /api/session is a plain read', () => {
  const tokens = { cst: 'cst-0', 'x-security-token': 'tok-0' };
  beforeEach(() => void broker.sessions.set('cst-0', { token: 'tok-0', account: 'ACC-A' }));

  const read = (headers: Record<string, string> = {}, url = '/api/session', body?: string) =>
    throughProxy('GET', url, { ...APP_HEADERS, ...tokens, ...headers }, body);

  it('sends the broker neither credentials nor a body', async () => {
    const res = await read({}, '/api/session', '{}');

    expect(res.statusCode).toBe(200);
    const [, options] = (request as any).mock.calls[0];
    expect(options.body).toBeUndefined();
    expect(JSON.stringify(options.headers)).not.toMatch(/owner|secret/);
  });

  it('hands back the body only: no tokens, cookies, CORS grant or caching', async () => {
    broker.replyHeaders = {
      cst: 'another-cst',
      'x-security-token': 'another-token',
      'set-cookie': 'CF_Authorization=access-cookie',
      'access-control-allow-origin': '*',
      'cache-control': 'max-age=600',
    };

    const res = await read();

    expect(res.headers).toEqual({ 'content-type': 'application/json', 'cache-control': 'no-store' });
    expect(JSON.parse(res.text)).toMatchObject({ accountId: 'ACC-A' });
  });

  it('forwards no query string', async () => {
    await read({}, '/api/session?fetchSessionTokens=true');

    expect((request as any).mock.calls[0][0]).toBe('https://demo-api-capital.backend-capital.com/api/v1/session');
  });

  it('adds no session tokens of its own', async () => {
    const res = await throughProxy('GET', '/api/session', APP_HEADERS);

    expect(res.statusCode).toBe(401);
    const [, options] = (request as any).mock.calls[0];
    expect(options.headers).not.toHaveProperty('CST');
    expect(options.headers).not.toHaveProperty('X-SECURITY-TOKEN');
  });

  it.each([
    ['a foreign Host', { host: 'evil.example' }],
    ['a foreign Origin', { origin: 'http://evil.example' }],
  ])('is refused to %s', async (_name, headers) => {
    const res = await read(headers as Record<string, string>);

    expect(res.statusCode).toBe(403);
    expect(refusals).toEqual(['GET /api/session PROXY_FORBIDDEN_CALLER']);
    expect(request).not.toHaveBeenCalled();
  });

  it('is behind the LIVE gate', async () => {
    const res = await read({ 'x-environment': 'LIVE' });

    expect(refusals).toEqual(['GET /api/session PROXY_LIVE_TRADING_DISABLED']);
    expect(res.statusCode).toBe(403);
    expect(request).not.toHaveBeenCalled();
  });

  it('reads the LIVE session once LIVE is allowed', async () => {
    vi.stubEnv('ALLOW_LIVE_TRADING', 'true');
    loggedIn('ACC-L');
    useSessionStore.setState({ environment: 'LIVE' });

    await expect(fetchSessionAccount()).resolves.toBe('ACC-L');

    expect((request as any).mock.calls[0][0]).toBe('https://api-capital.backend-capital.com/api/v1/session');
  });
});

describe('every call the app makes is accepted by the proxy', () => {
  beforeEach(() => loggedIn('ACC-A'));

  const order = { epic: 'US100', size: 1, direction: 'BUY' as const };

  /** [caller, call, what must reach the broker] */
  const calls: [string, () => Promise<unknown>, string[]][] = [
    ['client.createSession', () => createSession('DEMO'), ['POST /api/v1/session']],
    ['client.fetchSessionAccount', () => fetchSessionAccount(), ['GET /api/v1/session']],
    ['client.switchSessionAccount', () => switchSessionAccount('ACC-B'), ['PUT /api/v1/session']],
    ['client.reauthenticate', () => reauthenticate(), ['POST /api/v1/session', 'PUT /api/v1/session']],
    ['useSession keep-alive', () => api.get('ping?_t=1'), ['GET /api/v1/ping']],
    ['EnvToggle server config', () => api.get('config').json(), []],
    ['accountApi.fetchAccounts', () => accountApi.fetchAccounts(), ['GET /api/v1/accounts']],
    ['marketApi.fetchCandles', () => marketApi.fetchCandles('BRK.B', '1min', { max: 10, from: '2026-01-01T00:00:00', to: '2026-01-02T00:00:00' }), ['GET /api/v1/prices/BRK.B']],
    ['marketApi.fetchMarketDetails', () => marketApi.fetchMarketDetails(['US100', 'OIL_CRUDE']), ['GET /api/v1/markets']],
    ['marketApi.searchMarkets', () => marketApi.searchMarkets('natural gas'), ['GET /api/v1/markets']],
    ['tradeApi.fetchPositions', () => tradeApi.fetchPositions(), ['GET /api/v1/positions']],
    ['tradeApi.fetchLivePositions', () => tradeApi.fetchLivePositions(), ['GET /api/v1/positions']],
    ['tradeApi.placeMarketOrder', () => tradeApi.placeMarketOrder({ ...order, guaranteedStop: true, stopLevel: 1 }), ['POST /api/v1/positions']],
    ['tradeApi.updatePosition', () => tradeApi.updatePosition(DEAL, { stopLevel: 1, profitLevel: null }), [`PUT /api/v1/positions/${DEAL}`]],
    ['tradeApi.closePosition', () => tradeApi.closePosition(DEAL), [`DELETE /api/v1/positions/${DEAL}`]],
    ['tradeApi.flattenPosition', () => tradeApi.flattenPosition(DEAL), [`DELETE /api/v1/positions/${DEAL}`]],
    ['tradeApi.fetchWorkingOrders', () => tradeApi.fetchWorkingOrders(), ['GET /api/v1/workingorders']],
    ['tradeApi.placeLimitOrder', () => tradeApi.placeLimitOrder({ ...order, level: 10, type: 'STOP' }), ['POST /api/v1/workingorders']],
    ['tradeApi.cancelWorkingOrder', () => tradeApi.cancelWorkingOrder(DEAL), [`DELETE /api/v1/workingorders/${DEAL}`]],
    ['tradeApi.updateWorkingOrder', () => tradeApi.updateWorkingOrder(DEAL, { level: 10, stopDistance: 1, profitDistance: 2 }), [`PUT /api/v1/workingorders/${DEAL}`]],
    ['tradeApi.getConfirmation', () => tradeApi.getConfirmation(REFERENCE), [`GET /api/v1/confirms/${REFERENCE}`]],
    ['tradeApi.fetchActivityHistory', () => tradeApi.fetchActivityHistory(3600), ['GET /api/v1/history/activity']],
    ['tradeApi.fetchActivityHistoryRange', () => tradeApi.fetchActivityHistoryRange('2026-01-01T00:00:00', '2026-01-02T00:00:00'), ['GET /api/v1/history/activity']],
    ['watchlistApi.fetchWatchlist', () => watchlistApi.fetchWatchlist(), ['GET /api/v1/watchlists']],
    ['watchlistApi.getWatchlists', () => watchlistApi.getWatchlists(), ['GET /api/v1/watchlists']],
    ['watchlistApi.getWatchlist', () => watchlistApi.getWatchlist('12345'), ['GET /api/v1/watchlists/12345']],
    ['watchlistApi.addEpicToWatchlist', () => watchlistApi.addEpicToWatchlist('AAPL', '12345'), ['PUT /api/v1/watchlists/12345']],
    ['watchlistApi.removeEpicFromWatchlist', () => watchlistApi.removeEpicFromWatchlist('BRK.B', '12345'), ['DELETE /api/v1/watchlists/12345/BRK.B']],
  ];

  it.each(calls)('%s', async (_caller, call, expected) => {
    await call();

    expect(refusals).toEqual([]);
    expect(toBroker()).toEqual(expected);
  });

  it('the counter-order sequence of a refused close', async () => {
    broker.closeRefused = true;

    await expect(tradeApi.closePosition(DEAL)).resolves.toMatchObject({ usedFallback: true });

    expect(refusals).toEqual([]);
    expect(toBroker()).toEqual([`DELETE /api/v1/positions/${DEAL}`, 'GET /api/v1/positions', 'POST /api/v1/positions']);
  });

  it('has a row for every service method', () => {
    const services = { accountApi, marketApi, tradeApi, watchlistApi };
    const methods = Object.entries(services).flatMap(([name, service]) => Object.keys(service).map((method) => `${name}.${method}`));

    expect(calls.map(([caller]) => caller)).toEqual(expect.arrayContaining(methods));
  });
});
