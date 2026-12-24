/** The setup saved on this Mac: the file, its backups, and /api/state. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../../api/state';
import { resolveApiRoute } from '../../scripts/api-routes';
import { rejectReason } from '../../scripts/request-guard';
import { KEEP_BACKUPS, StateStore, sharedStateStore } from '../../scripts/state-store';
import { createMocks } from './mocks';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-state-'));
  vi.stubEnv('TERMINAL_STATE_DIR', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const file = () => path.join(dir, 'state.json');
const backups = (prefix = '') => {
  const folder = path.join(dir, 'backups');
  return fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.startsWith(prefix)).sort() : [];
};
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1, 12);

async function call(method: string, body?: unknown, url = '/api/state', headers: Record<string, string> = { 'content-type': 'application/json' }) {
  const { req, res } = createMocks({ method, url, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  await handler(req, res);
  return { status: res.statusCode as number, body: res.text ? JSON.parse(res.text) : null };
}

describe('state store', () => {
  it('saves to a file only the owner can read, and reads it back', () => {
    const store = new StateStore(dir);
    expect(store.put('settings', 0, { showVwap: true })).toEqual({ ok: true, rev: 1 });
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    expect(new StateStore(dir).get('settings')).toEqual({ rev: 1, value: { showVwap: true } });
    expect(fs.readdirSync(dir)).toEqual(['state.json']); // no temporary file left
  });

  it('refuses a save that did not start from the current one', () => {
    const store = new StateStore(dir);
    store.put('alerts', 0, { alerts: [1] });
    expect(store.put('alerts', 0, { alerts: [] })).toEqual({ ok: false, current: { rev: 1, value: { alerts: [1] } } });
    expect(store.put('alerts', 1, { alerts: [2] })).toEqual({ ok: true, rev: 2 });
  });

  it('gives only what changed since a revision', () => {
    const store = new StateStore(dir);
    store.put('alerts', 0, { a: 1 });
    store.put('layout', 0, { b: 1 });
    expect(Object.keys(store.read(0).entries)).toEqual(['alerts', 'layout']);
    expect(Object.keys(store.read(1).entries)).toEqual(['layout']);
    expect(store.read(2)).toMatchObject({ rev: 2, entries: {} });
  });

  it('keeps one backup per day of change, the newest two weeks', () => {
    const store = new StateStore(dir);
    let rev = 0;
    for (let d = 0; d < 20; d++) {
      for (let i = 0; i < 2; i++) {
        const r = store.put('settings', rev, { day: d, i }, T0 + d * DAY);
        if (r.ok) rev = r.rev;
      }
    }
    const kept = backups('state-');
    expect(kept).toHaveLength(KEEP_BACKUPS);
    expect(kept.at(-1)).toBe('state-2026-12-20.json');
    // Taken before the first change of its day: the last state of the day before.
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'backups', kept.at(-1)!), 'utf8')).entries.settings.value).toEqual({ day: 18, i: 1 });
  });

  it('goes back to the newest backup when the file is damaged, and keeps the damaged one', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new StateStore(dir);
    store.put('settings', 0, { v: 1 }, T0);
    store.put('settings', 1, { v: 2 }, T0 + DAY);
    fs.writeFileSync(file(), '{"version":1,"id":"x","re');
    const again = new StateStore(dir);
    expect(again.get('settings')?.value).toEqual({ v: 1 });
    expect(backups('unreadable-')).toHaveLength(1);
  });

  it('does not take a file it may not read for an empty setup', () => {
    const store = new StateStore(dir);
    vi.spyOn(fs, 'readFileSync').mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); });
    expect(() => store.put('settings', 0, {})).toThrow('denied');
  });

  it('is one store however often the module is loaded', () => {
    expect(sharedStateStore()).toBe(sharedStateStore());
    expect(sharedStateStore().dir).toBe(dir);
  });
});

describe('/api/state', () => {
  it('is served, saves a part and returns it', async () => {
    expect(resolveApiRoute('/api/state?since=0')).toBe('api/state.ts');
    expect(await call('PUT', { key: 'drawings', baseRev: 0, value: { AAPL: {} } })).toEqual({ status: 200, body: { rev: 1 } });
    expect((await call('GET')).body).toMatchObject({ rev: 1, entries: { drawings: { rev: 1, value: { AAPL: {} } } } });
    expect((await call('GET', undefined, '/api/state?since=1')).body.entries).toEqual({});
    expect(await call('PUT', { key: 'drawings', baseRev: 0, value: {} })).toEqual({ status: 409, body: { rev: 1, value: { AAPL: {} } } });
  });

  it('refuses unknown parts, anything that is not JSON, and other methods', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const key of ['session', 'cst', '__proto__', 'constructor', '../x', undefined]) {
      expect((await call('PUT', { key, baseRev: 0, value: {} })).status).toBe(400);
    }
    expect((await call('PUT', { key: 'alerts', baseRev: 0, value: 'x' })).status).toBe(400);
    expect((await call('PUT', '{nope')).status).toBe(400);
    expect((await call('PUT', { key: 'alerts', baseRev: 0, value: {} }, '/api/state', { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await call('DELETE')).status).toBe(405);
    expect(fs.existsSync(file())).toBe(false);
  });

  it('refuses a body that is too large', async () => {
    const big = JSON.stringify({ key: 'journal', baseRev: 0, value: { x: 'y'.repeat(9 * 1024 * 1024) } });
    expect((await call('PUT', big)).status).toBe(413);
  });

  it('keeps a copy of what a browser had', async () => {
    expect((await call('POST', { browserCopy: { settings: { a: 1 } } })).status).toBe(200);
    expect((await call('POST', { browserCopy: { password: 'x' } })).status).toBe(400);
    const [copy] = backups('browser-');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'backups', copy), 'utf8'))).toEqual({ settings: { a: 1 } });
  });

  it('is out of reach for other sites and for devices outside Tailscale', () => {
    const from = (headers: Record<string, string>, remoteAddress: string) => rejectReason({ headers, socket: { remoteAddress } } as any, ['mac.tail.ts.net']);
    expect(from({ host: 'mac.tail.ts.net:3001', origin: 'http://mac.tail.ts.net:3001' }, '100.70.1.2')).toBeNull();
    expect(from({ host: 'mac.tail.ts.net:3001', origin: 'http://mac.tail.ts.net:3001' }, '192.168.1.9')).toBe('host');
    expect(from({ host: '127.0.0.1:3001', origin: 'https://evil.example' }, '127.0.0.1')).toBe('origin');
  });

  it('takes note when a page opens and closes, and saves nothing for it', async () => {
    expect((await call('POST', { pageClosed: 'abc' })).status).toBe(200);
    expect(fs.existsSync(file())).toBe(false);
    expect((await call('GET', undefined, '/api/state?since=0&page=abc')).status).toBe(200);
  });
});
