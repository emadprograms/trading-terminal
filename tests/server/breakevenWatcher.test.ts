/** Automatic breakeven from the server, against a simulated Capital.com that keeps positions. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../../api/breakeven';
import { BreakevenLedger, MAX_TRIES, RETRY_AFTER_MS } from '../../scripts/breakeven-ledger';
import { POLL_MS, PROBLEM_AFTER_MS, START_DELAY_MS, startBreakevenWatcher } from '../../scripts/breakeven-watcher';
import { StateStore } from '../../scripts/state-store';
import { createMocks } from '../api/mocks';

const ENV = { CAPITAL_API_KEY_DEMO: 'key', CAPITAL_USER: 'user', CAPITAL_PASSWORD: 'secret-password' } as NodeJS.ProcessEnv;
const T0 = Date.UTC(2026, 11, 2, 15, 0);

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.all.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 10); }
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() { this.readyState = 3; }
  quote(epic: string, bid: number, ofr = bid + 0.1) {
    this.onmessage?.({ data: JSON.stringify({ status: 'OK', destination: 'quote', payload: { epic, bid, ofr } }) });
  }
  drop() { this.readyState = 3; this.onclose?.(); }
}
const socket = () => FakeSocket.all.at(-1)!;

interface Pos { dealId: string; epic: string; direction: 'BUY' | 'SELL'; level: number; size: number; stopLevel?: number; profitLevel?: number; guaranteedStop?: boolean; trailingStop?: boolean; createdDateUTC: string }
const long = (over: Partial<Pos> = {}): Pos => ({ dealId: 'D1', epic: 'BTCUSD', direction: 'BUY', level: 100, size: 1, stopLevel: 98, profitLevel: 110, createdDateUTC: '2026-12-02T14:59:00', ...over });

let dir: string;
let store: StateStore;
let ledger: BreakevenLedger;
let positions: Pos[];
let activities: any[];
let active: string;
let calls: { url: string; method: string; body: any }[];
let onPut: (id: string, body: any) => Response | Promise<Response>;
let announce: ReturnType<typeof vi.fn>;
let log: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
let watcher: ReturnType<typeof startBreakevenWatcher> | null = null;

const accept = (id: string, body: any) => {
  positions = positions.map((p) => (p.dealId === id ? { ...p, stopLevel: body.stopLevel, profitLevel: body.profitLevel } : p));
  return Response.json({ dealReference: 'ref' });
};
const broker = (async (input: string, init: RequestInit = {}) => {
  const url = new URL(String(input));
  const at = url.pathname.replace('/api/v1', '');
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : undefined;
  calls.push({ url: String(input), method, body });
  if (at === '/session' && method === 'POST') return Response.json({ currentAccountId: active }, { headers: { CST: 'cst', 'X-SECURITY-TOKEN': 'token' } });
  if (at === '/session' && method === 'PUT') { active = body.accountId; return Response.json({}); }
  if (at === '/session') return Response.json({ accountId: active });
  if (at === '/history/activity') return Response.json({ activities });
  if (at === '/positions' && method === 'GET') return Response.json({ positions: positions.map(({ epic, ...position }) => ({ position, market: { epic } })) });
  if (at.startsWith('/positions/') && method === 'PUT') return onPut(at.split('/')[2], body);
  return Response.json({});
}) as typeof fetch;

const puts = () => calls.filter((c) => c.method === 'PUT' && c.url.includes('/positions/')).map((c) => c.body);
const setOption = (bracketDefaults: object) => { store.put('orders', store.get('orders')?.rev ?? 0, { bracketDefaults }); };
const start = (env = ENV) => { watcher = startBreakevenWatcher({ store, ledger, log, announce: announce as any, env, fetch: broker, WebSocket: FakeSocket as any }); };
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const running = async () => { start(); await wait(START_DELAY_MS + 500); };
/** A price, and time for what follows from it. */
const quote = async (bid: number, ask?: number) => { socket().quote('BTCUSD', bid, ask); await wait(4_000); };

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-breakeven-'));
  store = new StateStore(dir);
  ledger = new BreakevenLedger(dir);
  ledger.setAccount('ACC1');
  setOption({ autoBreakeven: true, breakevenAtR: 1 });
  FakeSocket.all = [];
  positions = [long()];
  activities = [];
  active = 'ACC1';
  calls = [];
  onPut = accept;
  announce = vi.fn();
  log = { info: vi.fn(), warn: vi.fn() };
});
afterEach(() => {
  watcher?.stop();
  watcher = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('automatic breakeven from the server', () => {
  it('moves the stop to the entry at 1x the risk, keeps the target, and says so once', async () => {
    await running();
    await quote(101.9);
    expect(puts()).toEqual([]);
    await quote(102);
    expect(puts()).toEqual([{ stopLevel: 100, profitLevel: 110 }]);
    expect(announce.mock.calls).toEqual([['BTCUSD (DEMO) is up 1x the risk. Stop moved to breakeven (100).']]);
    await quote(105);
    expect(puts()).toHaveLength(1);
  });

  it('a sell is measured on the ask', async () => {
    positions = [long({ direction: 'SELL', stopLevel: 102, profitLevel: undefined })];
    await running();
    await quote(97.95, 98.05);
    expect(puts()).toEqual([]);
    await quote(97.9, 98);
    expect(puts()).toEqual([{ stopLevel: 100 }]);
  });

  it('does not log in while the option is off, and stops when it is turned off', async () => {
    setOption({ autoBreakeven: false });
    await running();
    await wait(60_000);
    expect(calls).toEqual([]);
    setOption({ autoBreakeven: true });
    await wait(1_000);
    expect(socket().readyState).toBe(1);
    setOption({ autoBreakeven: false });
    socket().quote('BTCUSD', 110);
    await wait(5_000);
    expect(puts()).toEqual([]);
    expect(socket().readyState).toBe(3);
  });

  it('talks to DEMO only, and changes nothing but the stop of an open position', async () => {
    positions = [long(), long({ dealId: 'D2', epic: 'AAPL', stopLevel: undefined })];
    await running();
    await quote(103);
    await wait(10 * 60_000);
    for (const c of calls) {
      expect(c.url.startsWith('https://demo-api-capital.backend-capital.com/api/v1/')).toBe(true);
      expect(`${c.method} ${new URL(c.url).pathname}`).toMatch(/^(POST|GET) \/api\/v1\/session$|^GET \/api\/v1\/(positions|history\/activity|ping)$|^PUT \/api\/v1\/positions\/D1$/);
    }
    expect(puts()).toHaveLength(1);
  });

  it('leaves the stop alone when the trader moves it back, also after a restart of the server', async () => {
    await running();
    await quote(102);
    positions = [long({ stopLevel: 97 })];
    await wait(POLL_MS * 2);
    await quote(104);
    watcher!.stop();
    ledger = new BreakevenLedger(dir);
    await running();
    await quote(106);
    expect(puts()).toHaveLength(1);
  });

  it('a stop put at breakeven by hand counts: moved back, it stays back', async () => {
    positions = [long({ stopLevel: 100 })];
    await running();
    positions = [long({ stopLevel: 97 })];
    await wait(POLL_MS * 2);
    await quote(110);
    expect(puts()).toEqual([]);
  });

  it('measures the risk from the first stop, not from one moved closer before it looked', async () => {
    positions = [long({ stopLevel: 99.5 })];
    activities = [{ dealId: 'D1', epic: 'BTCUSD', type: 'POSITION', status: 'ACCEPTED', dateUTC: '2026-12-02T14:59:00', source: 'USER', details: { direction: 'BUY', size: 1, level: 100, stopLevel: 96 } }];
    await running();
    await quote(103.9);
    expect(puts()).toEqual([]);
    await quote(104);
    expect(puts()).toHaveLength(1);
  });

  it('uses the stop and target as they are at that moment', async () => {
    await running();
    positions = [long({ profitLevel: 120 })]; // changed since the last look
    await quote(102);
    expect(puts()).toEqual([{ stopLevel: 100, profitLevel: 120 }]);
  });

  it('keeps a guaranteed stop guaranteed, and leaves a trailing stop alone', async () => {
    positions = [long({ guaranteedStop: true })];
    await running();
    await quote(102);
    expect(puts()).toEqual([{ stopLevel: 100, profitLevel: 110, guaranteedStop: true }]);
    positions = [long({ dealId: 'D9', trailingStop: true })];
    await wait(POLL_MS * 2);
    await quote(110);
    expect(puts()).toHaveLength(1);
  });

  it('does nothing when the trade was closed or the price fell back meanwhile', async () => {
    await running();
    positions = [];
    await quote(102);
    expect(puts()).toEqual([]);
    positions = [long({ dealId: 'D3' })];
    socket().quote('BTCUSD', 101);
    await wait(POLL_MS + 500);
    socket().quote('BTCUSD', 102);
    socket().quote('BTCUSD', 99.9);
    await wait(4_000);
    expect(puts()).toEqual([]);
    expect(announce).not.toHaveBeenCalled();
  });

  it('never acts on an old price', async () => {
    setOption({ autoBreakeven: true, breakevenAtR: 5 });
    await running();
    await quote(103);
    await wait(30_000);
    setOption({ autoBreakeven: true, breakevenAtR: 1 }); // due now, but on a price from 34 seconds ago
    await wait(10_000);
    expect(puts()).toEqual([]);
    await quote(103);
    expect(puts()).toHaveLength(1);
  });

  it('tries three times, then says once that it gave up', async () => {
    onPut = () => Response.json({ errorCode: 'error.invalid.stoploss' }, { status: 400 });
    await running();
    for (let i = 0; i < 60; i++) { positions = [...positions]; await quote(102); }
    expect(puts()).toHaveLength(MAX_TRIES);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce.mock.calls[0][0]).toMatch(/gave up on BTCUSD.*error\.invalid\.stoploss.*Check the stop yourself/);
  });

  it('a lost answer: the positions decide, and it is not sent twice', async () => {
    onPut = (id, body) => { accept(id, body); throw new Error('timeout'); };
    await running();
    await quote(102);
    await quote(103);
    expect(puts()).toHaveLength(1);
    expect(announce.mock.calls[0][0]).toContain('Stop moved to breakeven');
  });

  it('a stop the trader sets during the attempt wins', async () => {
    onPut = () => { positions = [long({ stopLevel: 101 })]; return Response.json({ dealReference: 'ref' }); };
    await running();
    await quote(102);
    await wait(RETRY_AFTER_MS);
    await quote(103);
    expect(puts()).toHaveLength(1);
    expect(announce).not.toHaveBeenCalled();
  });

  it('a crash in the middle does not send it twice in a row', async () => {
    onPut = () => new Promise<Response>(() => {}); // the server dies while waiting
    await running();
    await quote(102);
    watcher!.stop();
    ledger = new BreakevenLedger(dir);
    onPut = accept;
    await running();
    await quote(102);
    expect(puts()).toHaveLength(1); // still within the pause
    await wait(RETRY_AFTER_MS);
    await quote(102);
    expect(puts()).toHaveLength(2);
    expect(positions[0].stopLevel).toBe(100);
  });

  it('connects again after a drop and carries on', async () => {
    await running();
    socket().drop();
    await wait(6_000);
    expect(FakeSocket.all).toHaveLength(2);
    await quote(102);
    expect(puts()).toHaveLength(1);
  });

  it('only acts on the account the terminal is on', async () => {
    active = 'OTHER';
    await running();
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ accountId: 'ACC1' }]);
    active = 'OTHER'; // changed behind its back
    socket().quote('BTCUSD', 102);
    await wait(20);
    expect(puts()).toEqual([]);
    await wait(2_000);
    expect(active).toBe('ACC1');
    ledger.setAccount('ACC2');
    await wait(2_000);
    expect(active).toBe('ACC2');
  });

  it('moves nothing when its record cannot be read, and says why', async () => {
    fs.writeFileSync(path.join(dir, 'breakeven.json'), '{"half');
    ledger = new BreakevenLedger(dir);
    await running();
    await wait(60_000);
    expect(calls).toEqual([]);
    expect(watcher!.status()).toEqual({ on: true, problem: expect.stringContaining('breakeven.json cannot be read') });
    expect(fs.readFileSync(path.join(dir, 'breakeven.json'), 'utf8')).toBe('{"half');
  });

  it('says why it is not working: no login, no account yet, no connection', async () => {
    start({} as NodeJS.ProcessEnv);
    expect(watcher!.status().problem).toContain('no DEMO key');
    watcher!.stop();
    const empty = fs.mkdtempSync(path.join(dir, 'empty-'));
    ledger = new BreakevenLedger(empty);
    start();
    expect(watcher!.status().problem).toContain('open the terminal on DEMO once');
    watcher!.stop();
    ledger = new BreakevenLedger(dir);
    await running();
    expect(watcher!.status()).toEqual({ on: true, problem: null });
    const down = vi.spyOn(FakeSocket.prototype, 'send').mockImplementation(function (this: FakeSocket) { this.drop(); });
    socket().drop();
    await wait(PROBLEM_AFTER_MS + 1_000);
    expect(watcher!.status().problem).toContain('no connection');
    down.mockRestore();
    expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls])).not.toContain('secret-password');
  });
});

describe('/api/breakeven', () => {
  const call = async (method: string, body?: object, url = '/api/breakeven') => {
    vi.stubEnv('TERMINAL_STATE_DIR', dir);
    const { req, res } = createMocks({ method, url, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    await handler(req, res);
    return { status: res.statusCode as number, body: JSON.parse(res.text) };
  };

  it('lets one page move a LIVE stop, and keeps LIVE and DEMO deals apart', async () => {
    expect((await call('POST', { begin: 'D1' })).body.granted).toBe(true);
    const second = await call('POST', { begin: 'D1' });
    expect(second.body).toEqual({ granted: false, retryAt: T0 + RETRY_AFTER_MS });
    expect((await call('POST', { finish: 'D1', moved: true })).body).toEqual({ gaveUp: false });
    expect((await call('POST', { begin: 'D1' })).body).toEqual({ granted: false, retryAt: null });
    expect(new BreakevenLedger(dir).isDone('LIVE', 'D1')).toBe(true);
    expect(new BreakevenLedger(dir).isDone('DEMO', 'D1')).toBe(false);
  });

  it('refuses other requests, and writes a file only the owner can read', async () => {
    expect((await call('POST', { account: '../x y' })).status).toBe(400);
    expect((await call('DELETE')).status).toBe(405);
    expect((await call('POST', { account: 'ACC7' })).status).toBe(200);
    expect(fs.statSync(path.join(dir, 'breakeven.json')).mode & 0o777).toBe(0o600);
    expect((await call('GET')).body).toMatchObject({ events: [], last: 0 });
  });
});
