import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSetupSync, SYNC_STORAGE_KEY, type SetupApi, type SetupPart, type StateEntry } from './setupSync';

/** The Mac: the same rules as scripts/state-store.ts. */
function mac() {
  let rev = 0;
  let id = 'file-1';
  let entries: Record<string, StateEntry> = {};
  const copies: Record<string, unknown>[] = [];
  let down = false;
  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
  const check = () => { if (down) throw new Error('no answer'); };
  const api: SetupApi = {
    read: async (since) => {
      check();
      return clone({ id, rev, entries: Object.fromEntries(Object.entries(entries).filter(([, e]) => e.rev > since)) });
    },
    save: async (key, baseRev, value) => {
      check();
      if (entries[key] && entries[key].rev !== baseRev) return { current: clone(entries[key]) };
      entries[key] = { rev: ++rev, value: clone(value) };
      return { rev };
    },
    keepBrowserCopy: async (copy) => { check(); copies.push(clone(copy)); },
  };
  return {
    api, copies,
    value: (key: string) => entries[key]?.value as any,
    setDown: (v: boolean) => { down = v; },
    wipe: () => { entries = {}; rev = 0; id = 'file-2'; },
  };
}

const live: ((() => void))[] = [];

/** One browser: its own storage, a live part and a part that only changes on opening. */
function browser(theMac: ReturnType<typeof mac>, initial: { settings?: object; layout?: object } = {}) {
  const disk: Record<string, string> = {};
  const storage = { getItem: (k: string) => disk[k] ?? null, setItem: (k: string, v: string) => { disk[k] = v; } };
  const saved: Record<string, any> = { settings: { color: 'none', lines: [], ...initial.settings }, layout: { symbol: 'SPY', ...initial.layout } };
  const listeners = new Set<() => void>();
  const part = (key: string, isLive: boolean, defaults: object): SetupPart => ({
    key, live: isLive, defaults: () => defaults,
    pick: () => saved[key],
    apply: (v) => { saved[key] = v; listeners.forEach((l) => l()); },
    subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); },
  });
  const open = async () => {
    const sync = createSetupSync([part('settings', true, { color: 'none', lines: [] }), part('layout', false, { symbol: 'SPY' })], theMac.api, storage);
    const opened = sync.open();
    await vi.advanceTimersByTimeAsync(3_000);
    await opened;
    const stop = sync.start();
    live.push(stop);
    return stop;
  };
  return {
    open, saved, disk,
    set: (key: string, patch: object) => { saved[key] = { ...saved[key], ...patch }; listeners.forEach((l) => l()); },
  };
}

const settle = (ms = 12_000) => vi.advanceTimersByTimeAsync(ms);

describe('setup shared through the Mac', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { live.splice(0).forEach((stop) => stop()); vi.useRealTimers(); vi.restoreAllMocks(); });

  it('the first browser puts its setup on the Mac, and a new device gets it', async () => {
    const m = mac();
    const a = browser(m, { settings: { color: 'red' }, layout: { symbol: 'AAPL' } });
    await a.open();
    await settle();
    expect(m.value('settings')).toEqual({ color: 'red', lines: [] });
    const phone = browser(m);
    await phone.open();
    expect(phone.saved.settings.color).toBe('red');
    expect(phone.saved.layout.symbol).toBe('AAPL');
    expect(m.copies).toHaveLength(0); // the phone had nothing of its own
  });

  it('a browser with its own setup adds to the one on the Mac, and its old copy is kept first', async () => {
    const m = mac();
    const a = browser(m, { settings: { color: 'red', lines: [{ price: 1 }] } });
    await a.open();
    await settle();
    const b = browser(m, { settings: { color: 'blue', lines: [{ price: 2 }] } });
    await b.open();
    await settle();
    expect(b.saved.settings).toEqual({ color: 'red', lines: [{ price: 1 }, { price: 2 }] });
    expect(m.value('settings').lines).toHaveLength(2);
    expect(a.saved.settings.lines).toHaveLength(2);
    expect(m.copies).toEqual([expect.objectContaining({ settings: { color: 'blue', lines: [{ price: 2 }] } })]);
  });

  it('keeps the browser as it is when its copy cannot be saved', async () => {
    const m = mac();
    const a = browser(m, { settings: { color: 'red' } });
    await a.open();
    await settle();
    const b = browser(m, { settings: { color: 'blue' } });
    const failing = vi.spyOn(m.api, 'keepBrowserCopy').mockRejectedValue(new Error('disk full'));
    await b.open();
    await settle();
    expect(b.saved.settings.color).toBe('blue');
    expect(m.value('settings').color).toBe('red');
    failing.mockRestore();
    await settle();
    expect(b.saved.settings.color).toBe('red');
    expect(m.copies).toHaveLength(1);
  });

  it('carries changes both ways, and a layout only on the next open', async () => {
    const m = mac();
    const a = browser(m, { settings: { color: 'red' } });
    const b = browser(m);
    await a.open(); await settle();
    const closeB = await b.open(); await settle();
    a.set('settings', { color: 'green' });
    a.set('layout', { symbol: 'NVDA' });
    await settle();
    expect(b.saved.settings.color).toBe('green');
    expect(b.saved.layout.symbol).toBe('SPY'); // its open chart does not jump
    b.set('settings', { lines: [{ price: 9 }] });
    await settle();
    expect(a.saved.settings).toEqual({ color: 'green', lines: [{ price: 9 }] });
    expect(m.value('layout').symbol).toBe('NVDA'); // b did not put its old symbol back
    closeB();
    await b.open();
    expect(b.saved.layout.symbol).toBe('NVDA');
  });

  it('a removal on one device is a removal everywhere, also after a reload', async () => {
    const m = mac();
    const a = browser(m, { settings: { lines: [{ price: 1 }, { price: 2 }] } });
    const b = browser(m);
    await a.open(); await settle();
    const closeB = await b.open(); await settle();
    closeB();
    a.set('settings', { lines: [{ price: 2 }] });
    await settle();
    await b.open(); await settle();
    expect(b.saved.settings.lines).toEqual([{ price: 2 }]);
    expect(m.value('settings').lines).toEqual([{ price: 2 }]);
  });

  it('edits made at the same moment on two devices both stay', async () => {
    const m = mac();
    const a = browser(m, { settings: { color: 'red' } });
    const b = browser(m);
    await a.open(); await settle(); await b.open(); await settle();
    a.set('settings', { lines: [{ price: 1 }] });
    b.set('settings', { lines: [{ price: 2 }], color: 'blue' });
    await settle(20_000);
    for (const s of [a.saved.settings, b.saved.settings, m.value('settings')]) {
      expect(s.color).toBe('blue');
      expect(s.lines.map((l: any) => l.price).sort()).toEqual([1, 2]);
    }
  });

  it('works without the Mac, and sends what changed once it is back', async () => {
    const m = mac();
    const a = browser(m, { settings: { color: 'red' } });
    let close = await a.open(); await settle();
    m.setDown(true);
    a.set('settings', { color: 'green' });
    await settle();
    expect(a.saved.settings.color).toBe('green');
    close(); // page closed while the change was not sent yet
    m.setDown(false);
    const b = browser(m); await b.open(); await settle();
    b.set('settings', { lines: [{ price: 5 }] }); await settle();
    await a.open(); await settle();
    expect(a.saved.settings).toEqual({ color: 'green', lines: [{ price: 5 }] });
    expect(m.value('settings')).toEqual({ color: 'green', lines: [{ price: 5 }] });
    expect(JSON.parse(a.disk[SYNC_STORAGE_KEY]).pending).toEqual({});
  });

  it('opens with what the browser has when the Mac does not answer, and joins later', async () => {
    const m = mac();
    const a = browser(m, { settings: { color: 'red' }, layout: { symbol: 'AAPL' } });
    await a.open(); await settle();
    m.setDown(true);
    const b = browser(m, { layout: { symbol: 'TSLA' } });
    const close = await b.open();
    expect(b.saved.settings.color).toBe('none');
    m.setDown(false);
    await settle();
    expect(b.saved.settings.color).toBe('red');
    expect(b.saved.layout.symbol).toBe('TSLA'); // not in the middle of something
    close();
    await b.open();
    expect(b.saved.layout.symbol).toBe('AAPL');
  });

  it('puts the setup back when the file on the Mac was deleted', async () => {
    const m = mac();
    const a = browser(m, { settings: { color: 'red' }, layout: { symbol: 'AAPL' } });
    await a.open(); await settle();
    m.wipe();
    await settle();
    expect(m.value('settings').color).toBe('red');
    expect(m.value('layout').symbol).toBe('AAPL');
    expect(a.saved.settings.color).toBe('red');
  });

  it('sends a last change when the page closes', async () => {
    const m = mac();
    const a = browser(m, { settings: { color: 'red' } });
    await a.open(); await settle();
    a.set('settings', { color: 'pink' });
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(m.value('settings').color).toBe('pink');
  });

  it('says when the page closes, so alerts reach the Mac at once', async () => {
    const m = mac();
    const pageClosed = vi.fn(async () => {});
    m.api.pageClosed = pageClosed;
    await browser(m).open();
    await settle();
    expect(pageClosed).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pagehide'));
    expect(pageClosed).toHaveBeenCalledTimes(1);
  });
});
