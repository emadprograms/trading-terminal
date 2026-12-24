import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { setupParts } from '../../src/lib/setupParts';
import { useDrawings } from '../../src/hooks/useDrawings';
import { ALERT_TRIGGERED_EVENT, useAlertStore } from '../../src/store/useAlertStore';
import { DEFAULT_SIZING_RULES, useSettingsStore } from '../../src/store/useSettingsStore';
import { useWorkspaceStore } from '../../src/store/useWorkspaceStore';
import { useSessionStore } from '../../src/store/useSessionStore';
import { STATE_KEYS } from '../../scripts/state-store';

const part = (key: string) => setupParts().find((p) => p.key === key)!;
const json = (v: unknown) => JSON.parse(JSON.stringify(v));

describe('shared parts of the setup', () => {
  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    useAlertStore.setState({ ...useAlertStore.getInitialState(), alerts: [] });
  });

  it('are exactly the ones the Mac accepts, and a fresh browser has the defaults', () => {
    expect(setupParts().map((p) => p.key).sort()).toEqual([...STATE_KEYS].sort());
    for (const p of setupParts()) expect(json(p.pick()), p.key).toEqual(json(p.defaults()));
  });

  it('hold no login, token or account figures', () => {
    useSessionStore.setState({ cst: 'CST-SECRET', securityToken: 'TOKEN-SECRET' });
    const all = JSON.stringify(setupParts().map((p) => p.pick()));
    expect(all).not.toMatch(/SECRET|cst|token|password/i);
    useSessionStore.setState({ cst: null, securityToken: null });
  });

  it('survive the trip to another browser', () => {
    useSettingsStore.getState().updateSizingRules({ dailyLossLimit: 300, byRisk: true, riskDollars: 50, liveMaxShares: 5 });
    useSettingsStore.getState().updateOrderSettings('AAPL', { tradeSize: 7 });
    useWorkspaceStore.getState().setTheme('light');
    const sent = Object.fromEntries(setupParts().map((p) => [p.key, json(p.pick())]));
    useSettingsStore.setState(useSettingsStore.getInitialState());
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState());
    part('settings').apply(sent.settings);
    // The limits arrive at once; the size waits for the part that only changes on opening.
    expect(useSettingsStore.getState().sizingRules).toEqual({ ...DEFAULT_SIZING_RULES, dailyLossLimit: 300, liveMaxShares: 5 });
    expect(part('orders').live).toBe(false);
    part('orders').apply(sent.orders);
    part('appearance').apply(sent.appearance);
    expect(useSettingsStore.getState().sizingRules.riskDollars).toBe(50);
    expect(useSettingsStore.getState().orderSettings.AAPL.tradeSize).toBe(7);
    expect(useWorkspaceStore.getState().theme).toBe('light');
  });

  it('ignore fields of the wrong kind', () => {
    part('settings').apply({ showVwap: 'yes', chartSettings: null, rules: { dailyLossLimit: 'a lot' }, orderPanelOpen: false });
    const s = useSettingsStore.getState();
    expect([s.showVwap, s.chartSettings, s.sizingRules.dailyLossLimit, s.orderPanelOpen]).toEqual([false, {}, 0, true]);
  });

  it('drawings from another device show on the open chart', () => {
    const { result } = renderHook(() => useDrawings());
    act(() => part('drawings').apply({ AAPL: { rays: [{ price: 150, time: 1 }], rects: [] } }));
    expect(result.current.drawings.AAPL.rays).toHaveLength(1);
    expect(part('drawings').pick()).toEqual({ AAPL: { rays: [{ price: 150, time: 1 }], rects: [] } });
  });

  describe('alerts', () => {
    const fired = vi.fn();
    beforeEach(() => { fired.mockReset(); });
    const listen = (run: () => void) => {
      window.addEventListener(ALERT_TRIGGERED_EVENT, fired);
      run();
      window.removeEventListener(ALERT_TRIGGERED_EVENT, fired);
    };

    it('do not count as changed when only the price moved', () => {
      useAlertStore.getState().addAlert('AAPL', 100, 90);
      const before = JSON.stringify(part('alerts').pick());
      useAlertStore.getState().evaluatePrice('AAPL', 95);
      expect(JSON.stringify(part('alerts').pick())).toBe(before);
    });

    it('keep the last seen price when a copy arrives, so the next cross still fires', () => {
      useAlertStore.getState().addAlert('AAPL', 100, 90);
      const copy = json(part('alerts').pick());
      useAlertStore.getState().evaluatePrice('AAPL', 99);
      listen(() => {
        part('alerts').apply(copy);
        expect(useAlertStore.getState().alerts[0].lastPrice).toBe(99);
        expect(fired).not.toHaveBeenCalled();
        useAlertStore.getState().evaluatePrice('AAPL', 100);
      });
      expect(fired).toHaveBeenCalledTimes(1);
    });

    it('one that fired elsewhere just now is announced here once; an old one is not', () => {
      const a = useAlertStore.getState().addAlert('AAPL', 100, 90)!;
      const b = useAlertStore.getState().addAlert('MSFT', 400, 390)!;
      const copy = json(part('alerts').pick());
      const mark = (id: string, triggeredAt: number, triggerPrice: number) =>
        Object.assign(copy.alerts.find((x: any) => x.id === id), { triggered: true, triggeredAt, triggerPrice, direction: 'up' });
      mark(a.id, Date.now() - 3_000, 100.5);
      mark(b.id, Date.now() - 3_600_000, 401);
      listen(() => { part('alerts').apply(copy); part('alerts').apply(copy); });
      expect(fired).toHaveBeenCalledTimes(1);
      expect(fired.mock.calls[0][0].detail).toMatchObject({ currentPrice: 100.5, direction: 'up', alert: { epic: 'AAPL' } });
    });

    it('a repeating alert gives the same record on every device', () => {
      const a = useAlertStore.getState().addAlert('AAPL', 100, 90, 'bid', { repeat: 'every' })!;
      useAlertStore.getState().evaluatePrice('AAPL', 101);
      expect(useAlertStore.getState().alerts.map((x) => x.id)).toEqual([a.id, `${a.id}:1`]);
    });
  });
});
