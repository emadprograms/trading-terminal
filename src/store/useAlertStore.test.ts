import { describe, it, expect, beforeEach, vi } from 'vitest';

// The alert store holds its own WebSocket subscriptions (A6). Mock only the
// public subscribe/unsubscribe API so we can observe it.
vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

import { useAlertStore, ALERT_REPEAT_COOLDOWN_MS, ALERT_REPEAT_HISTORY } from './useAlertStore';
import { usePriceStore } from './usePriceStore';
import { wsManager } from '../lib/ws-manager';

const store = () => useAlertStore.getState();
const alertOf = (epic: string) => store().alerts.find((a) => a.epic === epic)!;

describe('useAlertStore - crossing engine (A4)', () => {
  beforeEach(() => {
    useAlertStore.setState({ alerts: [], defaultSide: 'bid' });
    usePriceStore.setState({ prices: {} });
    vi.clearAllMocks();
  });

  it('never fires on creation and treats the first tick as the baseline when no price is known', () => {
    store().addAlert('EURUSD', 1.1);
    expect(alertOf('EURUSD').triggered).toBe(false);

    // First real tick is already above the level: no crossing has been observed yet.
    store().evaluatePrice('EURUSD', 1.12);
    expect(alertOf('EURUSD').triggered).toBe(false);
    expect(alertOf('EURUSD').lastPrice).toBe(1.12);

    store().evaluatePrice('EURUSD', 1.105);
    expect(alertOf('EURUSD').triggered).toBe(false);

    // Crosses down through the level.
    store().evaluatePrice('EURUSD', 1.095);
    expect(alertOf('EURUSD').triggered).toBe(true);
    expect(alertOf('EURUSD').direction).toBe('down');
  });

  it('seeds the reference from the live BID in the price store (EURUSD 1.08, alert 1.10 must not fire on the first tick)', () => {
    usePriceStore.getState().updatePrice('EURUSD', 1.08, 1.0802, 1);
    store().addAlert('EURUSD', 1.1);
    expect(alertOf('EURUSD').lastPrice).toBe(1.08);

    store().evaluatePrice('EURUSD', 1.085);
    expect(alertOf('EURUSD').triggered).toBe(false);

    store().evaluatePrice('EURUSD', 1.1001);
    expect(alertOf('EURUSD').triggered).toBe(true);
    expect(alertOf('EURUSD').direction).toBe('up');
    expect(alertOf('EURUSD').triggerPrice).toBe(1.1001);
  });

  it('seeded above the level: does not fire while above, fires on the downward cross', () => {
    usePriceStore.getState().updatePrice('EURUSD', 1.12, 1.1202, 1);
    store().addAlert('EURUSD', 1.1);

    store().evaluatePrice('EURUSD', 1.11);
    expect(alertOf('EURUSD').triggered).toBe(false);

    store().evaluatePrice('EURUSD', 1.0999);
    expect(alertOf('EURUSD').triggered).toBe(true);
    expect(alertOf('EURUSD').direction).toBe('down');
  });

  it('explicit reference price takes precedence over the price store', () => {
    usePriceStore.getState().updatePrice('X', 200, 200.1, 1);
    store().addAlert('X', 100, 90);
    expect(alertOf('X').lastPrice).toBe(90);
    store().evaluatePrice('X', 95);
    expect(alertOf('X').triggered).toBe(false);
    store().evaluatePrice('X', 105);
    expect(alertOf('X').triggered).toBe(true);
  });

  describe('boundary neighbours around the level', () => {
    it('one tick below the level does not fire; touching the level from below fires', () => {
      store().addAlert('X', 1.1, 1.09);
      store().evaluatePrice('X', 1.0999);
      expect(alertOf('X').triggered).toBe(false);
      store().evaluatePrice('X', 1.1);
      expect(alertOf('X').triggered).toBe(true);
      expect(alertOf('X').direction).toBe('up');
    });

    it('one tick above the level does not fire; touching the level from above fires', () => {
      store().addAlert('X', 1.1, 1.11);
      store().evaluatePrice('X', 1.1001);
      expect(alertOf('X').triggered).toBe(false);
      store().evaluatePrice('X', 1.1);
      expect(alertOf('X').triggered).toBe(true);
      expect(alertOf('X').direction).toBe('down');
    });

    it('a baseline exactly at the level does not fire; moving away does not fire; the next crossing fires', () => {
      store().addAlert('X', 100, 100);
      store().evaluatePrice('X', 100);
      expect(alertOf('X').triggered).toBe(false);
      store().evaluatePrice('X', 99);
      expect(alertOf('X').triggered).toBe(false);
      store().evaluatePrice('X', 101);
      expect(alertOf('X').triggered).toBe(true);
      expect(alertOf('X').direction).toBe('up');
    });
  });

  it('ignores ticks for other epics and non-finite prices', () => {
    store().addAlert('X', 100, 90);
    store().evaluatePrice('Y', 150);
    store().evaluatePrice('X', Number.NaN);
    expect(alertOf('X').triggered).toBe(false);
    expect(alertOf('X').lastPrice).toBe(90);
  });

  it('keeps a triggered alert in history and never re-fires it', () => {
    const listener = vi.fn();
    window.addEventListener('alert-triggered', listener);
    store().addAlert('X', 100, 90);
    store().evaluatePrice('X', 101);
    store().evaluatePrice('X', 99);
    store().evaluatePrice('X', 101);
    window.removeEventListener('alert-triggered', listener);

    expect(listener).toHaveBeenCalledTimes(1);
    const a = alertOf('X');
    expect(a.triggered).toBe(true);
    expect(a.triggeredAt).toEqual(expect.any(Number));
    expect(store().alerts).toHaveLength(1);
  });

  it('updates state BEFORE dispatching alert-triggered (listeners see the triggered alert)', () => {
    let seenTriggered: boolean | undefined;
    let detail: any;
    const listener = (e: Event) => {
      detail = (e as CustomEvent).detail;
      seenTriggered = useAlertStore.getState().alerts.find((a) => a.id === detail.alert.id)?.triggered;
    };
    window.addEventListener('alert-triggered', listener);
    store().addAlert('EURUSD', 1.1, 1.09);
    store().evaluatePrice('EURUSD', 1.11);
    window.removeEventListener('alert-triggered', listener);

    expect(seenTriggered).toBe(true);
    expect(detail.alert.epic).toBe('EURUSD');
    expect(detail.currentPrice).toBe(1.11);
    expect(detail.direction).toBe('up');
  });

  it('rejects alerts without an epic or with a non-finite level', () => {
    expect(store().addAlert('', 100)).toBeNull();
    expect(store().addAlert('X', Number.NaN)).toBeNull();
    expect(store().alerts).toHaveLength(0);
  });

  it('removeAlert and clearTriggered', () => {
    const keep = store().addAlert('A', 100, 90)!;
    const fire = store().addAlert('B', 100, 90)!;
    store().evaluatePrice('B', 101);
    store().clearTriggered();
    expect(store().alerts.map((a) => a.id)).toEqual([keep.id]);
    store().removeAlert(keep.id);
    expect(store().alerts).toHaveLength(0);
    expect(fire.id).not.toBe(keep.id);
  });
});

describe('useAlertStore - live tick feed and subscriptions (A6)', () => {
  beforeEach(() => {
    useAlertStore.setState({ alerts: [] });
    usePriceStore.setState({ prices: {} });
    vi.clearAllMocks();
  });

  it('evaluates ticks that arrive through usePriceStore (the sink ws-manager and replayed buffered ticks write to)', () => {
    store().addAlert('EURUSD', 1.1, 1.09);
    usePriceStore.getState().updatePrice('EURUSD', 1.095, 1.0952, 2);
    expect(alertOf('EURUSD').triggered).toBe(false);

    // Mid would cross (1.1001) but BID (1.0999) has not: BID is the evaluation side.
    usePriceStore.getState().updatePrice('EURUSD', 1.0999, 1.1003, 3);
    expect(alertOf('EURUSD').triggered).toBe(false);

    usePriceStore.getState().updatePrice('EURUSD', 1.1002, 1.1004, 4);
    expect(alertOf('EURUSD').triggered).toBe(true);
    expect(alertOf('EURUSD').lastPrice).toBe(1.1002);
  });

  it('holds one ws subscription per active alert and releases it on trigger and on removal', () => {
    const a = store().addAlert('GBPUSD', 1.3, 1.29)!;
    const b = store().addAlert('GBPUSD', 1.25, 1.29)!;
    expect(wsManager.subscribe).toHaveBeenCalledTimes(2);
    expect(wsManager.subscribe).toHaveBeenCalledWith('GBPUSD');

    store().evaluatePrice('GBPUSD', 1.31); // a fires
    expect(wsManager.unsubscribe).toHaveBeenCalledTimes(1);
    expect(wsManager.unsubscribe).toHaveBeenCalledWith('GBPUSD');

    store().removeAlert(b.id);
    expect(wsManager.unsubscribe).toHaveBeenCalledTimes(2);

    // Removing an already-triggered alert must not unsubscribe twice.
    store().removeAlert(a.id);
    expect(wsManager.unsubscribe).toHaveBeenCalledTimes(2);
  });
});

describe('useAlertStore - persistence', () => {
  beforeEach(() => {
    useAlertStore.setState({ alerts: [] });
    usePriceStore.setState({ prices: {} });
    vi.clearAllMocks();
  });

  it('persists alerts (versioned) and nothing UI-related', () => {
    store().addAlert('EURUSD', 1.1, 1.08);
    store().openPanelWithPrice(1.2, 'GBPUSD');
    const name = useAlertStore.persist.getOptions().name!;
    const raw = JSON.parse(window.localStorage.getItem(name)!);
    expect(raw.version).toBe(3);
    expect(raw.state.alerts).toHaveLength(1);
    expect(raw.state.alerts[0]).toMatchObject({ epic: 'EURUSD', targetPrice: 1.1, lastPrice: 1.08, side: 'bid' });
    expect(raw.state.defaultSide).toBe('bid');
    expect(raw.state.defaultRepeat).toBe('once');
    expect(raw.state.defaultCrossing).toBe('both');
    expect(raw.state.prefilledPrice).toBeUndefined();
    expect(raw.state.chartEpics).toBeUndefined();
  });

  it('rehydrates alerts after a reload and re-subscribes active ones', async () => {
    const name = useAlertStore.persist.getOptions().name!;
    window.localStorage.setItem(
      name,
      JSON.stringify({
        version: 1,
        state: {
          alerts: [
            { id: 'r1', epic: 'US500', targetPrice: 5000, createdAt: 1, lastPrice: 4990, triggered: false },
            { id: 'r2', epic: 'US500', targetPrice: 4000, createdAt: 1, lastPrice: 4100, triggered: true, triggeredAt: 2, triggerPrice: 3999, direction: 'down' },
          ],
        },
      }),
    );
    await useAlertStore.persist.rehydrate();
    expect(store().alerts.map((a) => a.id)).toEqual(['r1', 'r2']);
    expect(wsManager.subscribe).toHaveBeenCalledTimes(1);
    expect(wsManager.subscribe).toHaveBeenCalledWith('US500');
  });
});

describe('useAlertStore - UI state (A2/A5)', () => {
  beforeEach(() => {
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null });
  });

  it('openPanelWithPrice records the chart epic and issues a one-shot open request', () => {
    const before = store().openRequestId;
    store().openPanelWithPrice(1.1, 'EURUSD');
    expect(store().prefilledPrice).toBe(1.1);
    expect(store().prefilledEpic).toBe('EURUSD');
    expect(store().openRequestId).toBe(before + 1);

    store().closePanel();
    expect(store().prefilledPrice).toBeNull();
    expect(store().prefilledEpic).toBeNull();
  });

  it('tracks the real ticker of each mounted chart', () => {
    store().setChartEpic('0', 'EURUSD');
    store().setChartEpic('1', 'US500');
    expect(store().chartEpics).toEqual({ '0': 'EURUSD', '1': 'US500' });
    store().setChartEpic('1', null);
    expect(store().chartEpics).toEqual({ '0': 'EURUSD' });
  });
});

describe('useAlertStore - bid or ask per alert', () => {
  beforeEach(() => {
    useAlertStore.setState({ alerts: [], defaultSide: 'bid' });
    usePriceStore.setState({ prices: {} });
    vi.clearAllMocks();
  });

  const quote = (epic: string, bid: number, ask: number) => usePriceStore.getState().updatePrice(epic, bid, ask, 1);

  it('new alerts watch the bid until the user picks the ask', () => {
    quote('EURUSD', 1.09, 1.0902);
    const a = store().addAlert('EURUSD', 1.1)!;
    expect(a.side).toBe('bid');
    expect(a.lastPrice).toBe(1.09);
  });

  it('an ask alert takes the live ask as its reference and fires only when the ask crosses', () => {
    quote('EURUSD', 1.0995, 1.0998);
    const a = store().addAlert('EURUSD', 1.1, undefined, 'ask')!;
    expect(a.side).toBe('ask');
    expect(a.lastPrice).toBe(1.0998);

    const fired = vi.fn();
    window.addEventListener('alert-triggered', fired);
    try {
      store().evaluatePrice('EURUSD', 1.0997, 1.0999); // ask still below
      expect(alertOf('EURUSD').triggered).toBe(false);
      store().evaluatePrice('EURUSD', 1.0998, 1.1); // ask touches the level, bid does not
      expect(alertOf('EURUSD').triggered).toBe(true);
      expect(alertOf('EURUSD').triggerPrice).toBe(1.1);
      expect(fired).toHaveBeenCalledTimes(1);
      expect((fired.mock.calls[0][0] as CustomEvent).detail.currentPrice).toBe(1.1);
    } finally {
      window.removeEventListener('alert-triggered', fired);
    }
  });

  it('a bid alert ignores the ask', () => {
    store().addAlert('X', 100, 99.5, 'bid');
    store().evaluatePrice('X', 99.8, 100.2);
    expect(alertOf('X').triggered).toBe(false);
    store().evaluatePrice('X', 100, 100.4);
    expect(alertOf('X').triggered).toBe(true);
  });

  it('an ask alert waits when a tick carries no ask', () => {
    store().addAlert('X', 100, 99.5, 'ask');
    store().evaluatePrice('X', 101);
    expect(alertOf('X').triggered).toBe(false);
    expect(alertOf('X').lastPrice).toBe(99.5);
  });

  it('new alerts use the side picked last', () => {
    store().setDefaultSide('ask');
    expect(store().addAlert('X', 100)!.side).toBe('ask');
    store().setDefaultSide('bid');
    expect(store().addAlert('Y', 100)!.side).toBe('bid');
  });

  it('switching an alert side restarts from that side price, never fires it, and becomes the default', () => {
    quote('X', 99.9, 100.1); // level 100 sits inside the spread
    const a = store().addAlert('X', 100)!;
    expect(a.lastPrice).toBe(99.9);
    store().setAlertSide(a.id, 'ask');
    expect(alertOf('X')).toMatchObject({ side: 'ask', lastPrice: 100.1, triggered: false });
    expect(store().defaultSide).toBe('ask');
    // Ask comes back down through the level: fires.
    store().evaluatePrice('X', 99.8, 99.95);
    expect(alertOf('X').triggered).toBe(true);
  });

  it('a triggered alert keeps its side', () => {
    const a = store().addAlert('X', 100, 99, 'bid')!;
    store().evaluatePrice('X', 101, 101.2);
    store().setAlertSide(a.id, 'ask');
    expect(alertOf('X').side).toBe('bid');
  });

  it('alerts saved before sides existed watch the bid', () => {
    useAlertStore.setState({
      alerts: [{ id: 'old', epic: 'X', targetPrice: 100, createdAt: 1, lastPrice: 99, triggered: false }],
    });
    store().evaluatePrice('X', 99.5, 100.5);
    expect(alertOf('X').triggered).toBe(false);
    store().evaluatePrice('X', 100, 100.5);
    expect(alertOf('X').triggered).toBe(true);
  });

  it('the live feed passes both bid and ask to the engine', () => {
    store().addAlert('X', 100, 99.5, 'ask');
    quote('X', 99.7, 100);
    expect(alertOf('X').triggered).toBe(true);
    expect(alertOf('X').triggerPrice).toBe(100);
  });
});


describe('useAlertStore - Fires and Direction', () => {
  const st = () => useAlertStore.getState();
  let events: any[];
  const onFire = (e: Event) => events.push((e as CustomEvent).detail);

  beforeEach(() => {
    vi.useRealTimers();
    useAlertStore.setState({ alerts: [], defaultSide: 'bid', defaultRepeat: 'once', defaultCrossing: 'both' });
    usePriceStore.setState({ prices: {} });
    events = [];
    window.addEventListener('alert-triggered', onFire);
    return () => {
      window.removeEventListener('alert-triggered', onFire);
      vi.useRealTimers();
      useAlertStore.setState({ defaultRepeat: 'once', defaultCrossing: 'both' });
    };
  });

  it('old alerts with no settings fire once on any cross', () => {
    useAlertStore.setState({
      alerts: [{ id: 'old', epic: 'X', targetPrice: 10, createdAt: 0, lastPrice: 11, triggered: false }],
    });
    st().evaluatePrice('X', 9.9);
    expect(st().alerts[0]).toMatchObject({ triggered: true, direction: 'down' });
    expect(events).toHaveLength(1);
  });

  it('Down only ignores a cross up and fires on the next cross down', () => {
    st().addAlert('X', 10, 9, 'bid', { crossing: 'down' });
    st().evaluatePrice('X', 10.5); // up through the level: ignored
    expect(st().alerts[0].triggered).toBe(false);
    expect(events).toHaveLength(0);
    st().evaluatePrice('X', 9.8); // down through it: fires
    expect(st().alerts[0]).toMatchObject({ triggered: true, direction: 'down' });
    expect(events).toHaveLength(1);
  });

  it('Up only ignores a cross down', () => {
    st().addAlert('X', 10, 11, 'bid', { crossing: 'up' });
    st().evaluatePrice('X', 9.5);
    expect(st().alerts[0].triggered).toBe(false);
    st().evaluatePrice('X', 10);
    expect(st().alerts[0]).toMatchObject({ triggered: true, direction: 'up' });
  });

  it('Every time stays active, adds a fired record, and waits a minute before firing again', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const a = st().addAlert('X', 10, 9, 'bid', { repeat: 'every' })!;
    st().evaluatePrice('X', 10.2);
    expect(events).toHaveLength(1);
    let active = st().alerts.filter((x) => !x.triggered);
    let fired = st().alerts.filter((x) => x.triggered);
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ id: a.id, fireCount: 1, lastFiredAt: 1_000_000 });
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ sourceId: a.id, triggerPrice: 10.2, direction: 'up' });
    expect(fired[0].id).not.toBe(a.id);

    // Wobble back down within the minute: no alert.
    vi.setSystemTime(1_000_000 + 30_000);
    st().evaluatePrice('X', 9.9);
    expect(events).toHaveLength(1);

    // After the cooldown, the next cross fires again.
    vi.setSystemTime(1_000_000 + ALERT_REPEAT_COOLDOWN_MS + 1);
    st().evaluatePrice('X', 10.1);
    expect(events).toHaveLength(2);
    active = st().alerts.filter((x) => !x.triggered);
    fired = st().alerts.filter((x) => x.triggered);
    expect(active[0].fireCount).toBe(2);
    expect(fired).toHaveLength(2);
  });

  it('Every time with Down only fires only on crosses down', () => {
    vi.useFakeTimers();
    let t = 0;
    st().addAlert('X', 10, 11, 'bid', { repeat: 'every', crossing: 'down' });
    for (const p of [9, 11, 9, 11]) {
      t += ALERT_REPEAT_COOLDOWN_MS + 1;
      vi.setSystemTime(t);
      st().evaluatePrice('X', p);
    }
    expect(events.map((e) => e.direction)).toEqual(['down', 'down']);
  });

  it('keeps only the newest fired records of a repeating alert', () => {
    vi.useFakeTimers();
    let t = 0;
    st().addAlert('X', 10, 9, 'bid', { repeat: 'every' });
    for (let i = 0; i < ALERT_REPEAT_HISTORY + 5; i++) {
      t += ALERT_REPEAT_COOLDOWN_MS + 1;
      vi.setSystemTime(t);
      st().evaluatePrice('X', i % 2 === 0 ? 11 : 9);
    }
    expect(st().alerts.filter((x) => x.triggered)).toHaveLength(ALERT_REPEAT_HISTORY);
    expect(st().alerts.find((x) => !x.triggered)!.fireCount).toBe(ALERT_REPEAT_HISTORY + 5);
  });

  it('changing Fires or Direction never fires and ignores fired alerts', () => {
    const a = st().addAlert('X', 10, 9)!;
    st().setAlertRepeat(a.id, 'every');
    st().setAlertCrossing(a.id, 'up');
    expect(st().alerts[0]).toMatchObject({ repeat: 'every', crossing: 'up', triggered: false });
    expect(events).toHaveLength(0);
    useAlertStore.setState({ alerts: [{ ...st().alerts[0], triggered: true }] });
    st().setAlertCrossing(a.id, 'down');
    expect(st().alerts[0].crossing).toBe('up');
  });

  it('new alerts use the remembered defaults (the chart + included)', () => {
    st().setDefaultRepeat('every');
    st().setDefaultCrossing('down');
    expect(st().addAlert('X', 10)).toMatchObject({ repeat: 'every', crossing: 'down' });
  });

  it('migrates v2 storage: defaults become Once and Both', async () => {
    const name = useAlertStore.persist.getOptions().name!;
    window.localStorage.setItem(
      name,
      JSON.stringify({ version: 2, state: { alerts: [], defaultSide: 'ask' } }),
    );
    await useAlertStore.persist.rehydrate();
    expect(st()).toMatchObject({ defaultSide: 'ask', defaultRepeat: 'once', defaultCrossing: 'both' });
  });
});
