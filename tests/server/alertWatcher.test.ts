/** The alert watcher that runs in the server, against a simulated Capital.com. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { phoneSettings, sendToPhone, showOnMac } from '../../scripts/alert-notify';
import { START_DELAY_MS, startAlertWatcher } from '../../scripts/alert-watcher';
import { isOpenOnThisMac, notePage, notePageClosed, PAGE_OPEN_MS } from '../../scripts/open-pages';
import { StateStore } from '../../scripts/state-store';
import { useInstrumentDetailsStore } from '../../src/store/useInstrumentDetailsStore';

const ENV = { CAPITAL_API_KEY_DEMO: 'key', CAPITAL_USER: 'user', CAPITAL_PASSWORD: 'secret-password' } as NodeJS.ProcessEnv;
const T0 = Date.UTC(2026, 11, 2, 15, 0); // a Wednesday, 10:00 New York

class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) { FakeSocket.all.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 10); }
  send(text: string) {
    const m = JSON.parse(text);
    this.sent.push(m);
    if (m.destination === 'ping' && this.answers) this.onmessage?.({ data: JSON.stringify({ status: 'OK', destination: 'ping' }) });
  }
  answers = true;
  close() { this.readyState = 3; }
  quote(epic: string, bid: number, ofr = bid + 0.02) {
    this.onmessage?.({ data: JSON.stringify({ status: 'OK', destination: 'quote', payload: { epic, bid, ofr, timestamp: Date.now() } }) });
  }
  drop() { this.readyState = 3; this.onclose?.(); }
}
const socket = () => FakeSocket.all.at(-1)!;
const epicsOf = (s: FakeSocket, destination: string) => s.sent.filter((m) => m.destination === destination).flatMap((m) => m.payload.epics);

let dir: string;
let store: StateStore;
let calls: { url: string; method: string }[];
let loginStatus: number;
let announce: ReturnType<typeof vi.fn>;
let log: { info: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };
let stop: () => void = () => {};

const broker = (async (url: string, init: RequestInit = {}) => {
  calls.push({ url: String(url), method: init.method ?? 'GET' });
  if (String(url).endsWith('/session')) {
    return new Response('{}', { status: loginStatus, headers: loginStatus === 200 ? { CST: 'cst', 'X-SECURITY-TOKEN': 'token' } : {} });
  }
  if (String(url).includes('/markets')) {
    return Response.json({ marketDetails: [{ instrument: { epic: 'AAPL', type: 'SHARES', currency: 'USD' }, snapshot: { decimalPlacesFactor: 2 } }] });
  }
  return new Response('{}');
}) as typeof fetch;

const alert = (id: string, patch: object = {}) => ({ id, epic: 'AAPL', targetPrice: 180, createdAt: T0, side: 'bid', triggered: false, ...patch });
const saveAlerts = (alerts: object[]) => {
  const entry = store.get('alerts');
  store.put('alerts', entry?.rev ?? 0, { defaultSide: 'bid', alerts });
};
const saved = () => (store.get('alerts')!.value as { alerts: any[] }).alerts;
const start = (env = ENV) => { stop = startAlertWatcher({ store, log, announce: announce as any, env, fetch: broker, WebSocket: FakeSocket as any }); };
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const startStreaming = async () => { start(); await wait(START_DELAY_MS + 500); };

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-watch-'));
  store = new StateStore(dir);
  FakeSocket.all = [];
  calls = [];
  loginStatus = 200;
  announce = vi.fn();
  log = { info: vi.fn(), warn: vi.fn() };
  useInstrumentDetailsStore.setState({ details: {} });
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('alert watcher', () => {
  it('fires a crossed alert once, marks it as fired and says what happened', async () => {
    saveAlerts([alert('a'), alert('b', { epic: 'MSFT', targetPrice: 400 })]);
    await startStreaming();
    expect(epicsOf(socket(), 'marketData.subscribe')).toEqual(['AAPL', 'MSFT']);
    socket().quote('AAPL', 179.5);
    expect(announce).not.toHaveBeenCalled(); // the first price is only where it starts from
    socket().quote('AAPL', 180.02);
    socket().quote('AAPL', 179);
    socket().quote('AAPL', 181);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce.mock.calls[0][0]).toBe('AAPL bid crossed above 180.00 (now 180.02)');
    expect(saved()).toEqual([
      expect.objectContaining({ id: 'a', triggered: true, triggerPrice: 180.02, direction: 'up' }),
      expect.objectContaining({ id: 'b', triggered: false }),
    ]);
    expect(saved()[0]).not.toHaveProperty('lastPrice');
    expect(epicsOf(socket(), 'marketData.unsubscribe')).toEqual(['AAPL']);
  });

  it('only reads from DEMO: one login, market details and a keep-alive', async () => {
    saveAlerts([alert('a')]);
    await startStreaming();
    const timer = setInterval(() => socket().quote('AAPL', 170), 5_000);
    await wait(10 * 60_000);
    clearInterval(timer);
    expect(FakeSocket.all).toHaveLength(1);
    for (const c of calls) {
      expect(c.url.startsWith('https://demo-api-capital.backend-capital.com/api/v1/')).toBe(true);
      expect(`${c.method} ${new URL(c.url).pathname}`).toMatch(/^(POST \/api\/v1\/session|GET \/api\/v1\/(markets|ping))$/);
    }
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(calls.some((c) => c.url.endsWith('/ping'))).toBe(true);
  });

  it('is not logged in while there is no active alert, and picks up one made later', async () => {
    await startStreaming();
    await wait(60_000);
    expect(calls).toHaveLength(0);
    saveAlerts([alert('a')]);
    await wait(500);
    expect(epicsOf(socket(), 'marketData.subscribe')).toEqual(['AAPL']);
    saveAlerts([]);
    await wait(500);
    expect(socket().readyState).toBe(3);
    socket().quote('AAPL', 200);
    expect(announce).not.toHaveBeenCalled();
  });

  it('announces an alert that an open page fired first, once', async () => {
    saveAlerts([alert('a')]);
    await startStreaming();
    saveAlerts([alert('a', { triggered: true, triggeredAt: Date.now(), triggerPrice: 180.1, direction: 'up' })]);
    saveAlerts([alert('a', { triggered: true, triggeredAt: Date.now(), triggerPrice: 180.1, direction: 'up' }), alert('c', { targetPrice: 1 })]);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('a repeating alert rings at most once a minute and adds a fired record each time', async () => {
    saveAlerts([alert('r', { repeat: 'every' })]);
    await startStreaming();
    for (const p of [179, 181, 179, 181]) socket().quote('AAPL', p);
    expect(announce).toHaveBeenCalledTimes(1);
    await wait(61_000);
    socket().quote('AAPL', 179);
    expect(announce).toHaveBeenCalledTimes(2);
    expect(saved().map((a) => a.id)).toEqual(['r', 'r:1', 'r:2']);
    expect(saved()[0]).toMatchObject({ triggered: false, fireCount: 2 });
  });

  it('a candle close alert waits for the close, and does not ring twice for a close a page announced', async () => {
    saveAlerts([alert('k', { trigger: 'close', timeframe: '1min', repeat: 'every' })]);
    await startStreaming();
    socket().quote('AAPL', 179);
    await wait(60_000); // first close, below: the reference
    socket().quote('AAPL', 181);
    expect(announce).not.toHaveBeenCalled();
    await wait(60_000);
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce.mock.calls[0][0]).toBe('AAPL 1m candle closed above 180.00 (close 181.00, bid)');
    socket().quote('AAPL', 178);
    // The next candle closes; a page saves its firing just before the watcher looks.
    await wait(60_000 - (Date.now() % 60_000) - 1);
    const page = saved().map((a) => (a.id === 'k' ? { ...a, fireCount: 2, lastFiredAt: Date.now() + 50 } : a));
    saveAlerts([...page, { ...page[0], id: 'k:2', sourceId: 'k', triggered: true, triggeredAt: Date.now() + 50, triggerPrice: 178, direction: 'down' }]);
    await wait(2_000);
    expect(announce).toHaveBeenCalledTimes(2);
    expect(saved().map((a) => a.id)).toEqual(['k', 'k:1', 'k:2']);
  });

  it('connects again after a drop and still fires a cross it did not see happen', async () => {
    saveAlerts([alert('a')]);
    await startStreaming();
    socket().quote('AAPL', 179);
    socket().drop();
    await wait(6_000);
    expect(FakeSocket.all).toHaveLength(2);
    socket().quote('AAPL', 182);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('notices a stream that went silent without closing', async () => {
    saveAlerts([alert('a')]);
    await startStreaming();
    socket().answers = false;
    await wait(40_000);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
  });

  it('stops trying after three refused logins, and never logs the password', async () => {
    loginStatus = 401;
    saveAlerts([alert('a')]);
    await startStreaming();
    await wait(60 * 60_000);
    expect(calls).toHaveLength(3);
    expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls])).not.toContain('secret-password');
  });

  it('does nothing without a key or login', async () => {
    saveAlerts([alert('a')]);
    start({} as NodeJS.ProcessEnv);
    await wait(60_000);
    expect(calls).toHaveLength(0);
  });
});

describe('where a fired alert goes', () => {
  it('nothing goes to a phone until a topic is set, and a short one is refused', () => {
    expect(phoneSettings({} as any)).toBeNull();
    expect(phoneSettings({ ALERT_NTFY_TOPIC: 'emad' } as any)).toHaveProperty('problem');
    expect(phoneSettings({ ALERT_NTFY_TOPIC: 'terminal-9f3kd82ksl' } as any)).toEqual({ url: 'https://ntfy.sh/terminal-9f3kd82ksl' });
    expect(phoneSettings({ ALERT_NTFY_TOPIC: 'terminal-9f3kd82ksl', ALERT_NTFY_SERVER: 'file:///x' } as any)).toHaveProperty('problem');
  });

  it('tries again when the server is busy, and says so when it fails, without the topic', async () => {
    const answers = [503, 200];
    const send = vi.fn(async () => new Response('', { status: answers.shift() ?? 500 }));
    const now = async () => {};
    await sendToPhone({ url: 'https://ntfy.sh/terminal-topic-x' }, 'AAPL', send as any, now);
    expect(send).toHaveBeenCalledTimes(2);
    expect((send.mock.calls[0] as any)[1]).toMatchObject({ method: 'POST', body: 'AAPL' });
    const error = await sendToPhone({ url: 'https://ntfy.sh/terminal-topic-x' }, 'AAPL', send as any, now).catch((e) => e);
    expect(error.message).toContain('answered 500');
    expect(error.message).not.toContain('topic');
  });

  it('shows a Mac notification with the text as an argument, and only on a Mac', async () => {
    const run = vi.fn((_f: string, _a: string[], _o: object, done: (e: null) => void) => done(null));
    await showOnMac('AAPL "quoted"', run as any, 'darwin');
    expect(run.mock.calls[0][1].at(-1)).toBe('AAPL "quoted"');
    expect(run.mock.calls[0][1].slice(0, -1).join(' ')).not.toContain('AAPL');
    await showOnMac('x', run as any, 'linux');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('knows whether a page is open on this Mac, not on another device', () => {
    const now = Date.now();
    notePage({ socket: { remoteAddress: '100.70.0.9', localAddress: '100.70.0.1' } } as any, now);
    expect(isOpenOnThisMac(now)).toBe(false);
    notePage({ socket: { remoteAddress: '100.70.0.1', localAddress: '100.70.0.1' } } as any, now);
    expect(isOpenOnThisMac(now)).toBe(true);
    expect(isOpenOnThisMac(now + PAGE_OPEN_MS + 1)).toBe(false);
  });

  it('counts a closed page as closed at once, unless another one is open', () => {
    const now = Date.now() + 10 * PAGE_OPEN_MS;
    const here = { socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' } } as any;
    const elsewhere = { socket: { remoteAddress: '100.70.0.9', localAddress: '100.70.0.1' } } as any;
    notePage(here, now, 'a');
    notePage(here, now, 'b');
    notePageClosed(here, 'a');
    expect(isOpenOnThisMac(now)).toBe(true);
    notePageClosed(elsewhere, 'b'); // another device cannot close a page here
    expect(isOpenOnThisMac(now)).toBe(true);
    notePageClosed(here, 'b');
    expect(isOpenOnThisMac(now)).toBe(false);
  });
});
