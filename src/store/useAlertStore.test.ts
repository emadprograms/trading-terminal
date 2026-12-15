import { describe, it, expect, beforeEach, vi } from 'vitest';

// The alert store holds its own WebSocket subscriptions (A6). Mock only the
// public subscribe/unsubscribe API so we can observe it.
vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

import { useAlertStore } from './useAlertStore';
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
    expect(raw.version).toBe(2);
    expect(raw.state.alerts).toHaveLength(1);
    expect(raw.state.alerts[0]).toMatchObject({ epic: 'EURUSD', targetPrice: 1.1, lastPrice: 1.08, side: 'bid' });
    expect(raw.state.defaultSide).toBe('bid');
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

