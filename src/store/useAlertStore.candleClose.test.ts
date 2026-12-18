import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

import { useAlertStore, ALERT_TRIGGERED_EVENT, type AlertTriggeredDetail } from './useAlertStore';
import { usePriceStore } from './usePriceStore';
import { formatAlertMessage } from '../components/AlertToast';

/**
 * Candle-close alerts: they fire only when a candle on the chart's timeframe closes past the
 * level. A wick through the level that closes back does not fire.
 */

const store = () => useAlertStore.getState();
const only = () => store().alerts.filter((a) => !a.sourceId)[0];
const MIN = 60_000;
/** 14:30 UTC: the start of a 5 minute candle. */
const T0 = Date.UTC(2026, 11, 18, 14, 30);

describe('candle-close alerts', () => {
  beforeEach(() => {
    useAlertStore.setState({ alerts: [], defaultSide: 'bid', defaultRepeat: 'once', defaultCrossing: 'both', defaultTrigger: 'touch' });
    usePriceStore.setState({ prices: {} });
  });

  it('keeps the timeframe it was set with', () => {
    const alert = store().addAlert('AAPL', 100, 99, 'bid', { trigger: 'close', timeframe: '5min' })!;
    expect(alert.trigger).toBe('close');
    expect(alert.timeframe).toBe('5min');
  });

  it('does not fire on a wick through the level that closes back', () => {
    store().addAlert('AAPL', 100, 99, 'bid', { trigger: 'close', timeframe: '5min' });
    store().evaluatePrice('AAPL', 99.5, undefined, T0 + 1 * MIN);
    store().evaluatePrice('AAPL', 100.4, undefined, T0 + 2 * MIN); // wick above
    store().evaluatePrice('AAPL', 99.8, undefined, T0 + 4 * MIN); // back below
    expect(only().triggered).toBe(false);

    store().checkCandleCloses(T0 + 5 * MIN + 100); // candle closed at 99.8
    expect(only().triggered).toBe(false);
    expect(only().lastPrice).toBe(99.8);
  });

  it('fires when the candle closes past the level, on the candle\'s time running out', () => {
    const seen: AlertTriggeredDetail[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent<AlertTriggeredDetail>).detail);
    window.addEventListener(ALERT_TRIGGERED_EVENT, listener);

    store().addAlert('AAPL', 100, 99, 'bid', { trigger: 'close', timeframe: '5min' });
    store().evaluatePrice('AAPL', 100.3, undefined, T0 + 1 * MIN);
    expect(only().triggered).toBe(false); // the candle is still open

    store().checkCandleCloses(T0 + 4 * MIN); // same candle: nothing yet
    expect(only().triggered).toBe(false);

    store().checkCandleCloses(T0 + 5 * MIN + 100);
    window.removeEventListener(ALERT_TRIGGERED_EVENT, listener);

    expect(only().triggered).toBe(true);
    expect(only().triggerPrice).toBe(100.3);
    expect(only().direction).toBe('up');
    expect(seen).toHaveLength(1);
    expect(formatAlertMessage(seen[0])).toMatch(/^AAPL 5m candle closed above 100.*close 100\.3/);
  });

  it('also closes the candle on the first tick of the next one', () => {
    store().addAlert('AAPL', 100, 101, 'bid', { trigger: 'close', timeframe: '1min' });
    store().evaluatePrice('AAPL', 99.7, undefined, T0 + 10_000);
    store().evaluatePrice('AAPL', 100.5, undefined, T0 + MIN + 5_000); // new candle: last one closed at 99.7
    expect(only().triggered).toBe(true);
    expect(only().triggerPrice).toBe(99.7);
    expect(only().direction).toBe('down');
  });

  it('respects Up only: a close below does not fire, the next close above does', () => {
    store().addAlert('AAPL', 100, 101, 'bid', { trigger: 'close', timeframe: '1min', crossing: 'up' });
    store().evaluatePrice('AAPL', 99, undefined, T0 + 1_000);
    store().checkCandleCloses(T0 + MIN + 1);
    expect(only().triggered).toBe(false);

    store().evaluatePrice('AAPL', 100.2, undefined, T0 + MIN + 2_000);
    store().checkCandleCloses(T0 + 2 * MIN + 1);
    expect(only().triggered).toBe(true);
    expect(only().direction).toBe('up');
  });

  it('every-time close alerts fire on each close past the level, with no one minute wait', () => {
    store().addAlert('AAPL', 100, 99, 'bid', { trigger: 'close', timeframe: '1min', repeat: 'every' });
    store().evaluatePrice('AAPL', 100.5, undefined, T0 + 1_000);
    store().checkCandleCloses(T0 + MIN + 1);
    store().evaluatePrice('AAPL', 99.5, undefined, T0 + MIN + 2_000);
    store().checkCandleCloses(T0 + 2 * MIN + 1);
    expect(only().triggered).toBe(false);
    expect(only().fireCount).toBe(2);
    expect(store().alerts.filter((a) => a.sourceId)).toHaveLength(2);
  });

  it('touch alerts are unchanged: they fire on the tick', () => {
    store().addAlert('AAPL', 100, 99, 'bid');
    store().evaluatePrice('AAPL', 100.1, undefined, T0 + 1_000);
    expect(only().triggered).toBe(true);
  });

  it('new alerts take the Fires on picked last', () => {
    store().setDefaultTrigger('close');
    const alert = store().addAlert('AAPL', 100, 99, 'bid', { timeframe: '15min' })!;
    expect(alert.trigger).toBe('close');
    expect(alert.timeframe).toBe('15min');
  });
});
