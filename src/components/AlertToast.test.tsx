import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { AlertToast } from './AlertToast';

let constructed = 0;
let instances: any[] = [];
let startState = 'running';

class FakeAudioContext {
  state = startState;
  oscillators: any[] = [];
  gains: any[] = [];
  currentTime = 0;
  destination = {};
  close = vi.fn(() => {
    this.state = 'closed';
    return Promise.resolve();
  });
  resume = vi.fn(() => {
    this.state = 'running';
    return Promise.resolve();
  });
  constructor() {
    constructed++;
    instances.push(this);
  }
  createOscillator() {
    const o = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), frequency: { value: 0 }, type: 'sine', onended: null };
    this.oscillators.push(o);
    return o;
  }
  createGain() {
    const g = { connect: vi.fn(), disconnect: vi.fn(), gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() } };
    this.gains.push(g);
    return g;
  }
}

const fire = (epic: string, targetPrice: number, currentPrice: number, direction: 'up' | 'down', id = Math.random().toString()) =>
  act(() => {
    window.dispatchEvent(
      new CustomEvent('alert-triggered', {
        detail: { alert: { id, epic, targetPrice, triggered: true, direction }, currentPrice, direction },
      }),
    );
  });

const toasts = () => Array.from(document.querySelectorAll('.alert-toast')).map((n) => n.textContent);

describe('AlertToast (A7)', () => {
  beforeEach(() => {
    cleanup();
    constructed = 0;
    instances = [];
    startState = 'running';
    vi.useFakeTimers();
    vi.stubGlobal('AudioContext', FakeAudioContext as any);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('names the symbol, the level and the crossing direction', () => {
    render(<AlertToast />);
    fire('EURUSD', 1.1, 1.1002, 'up');
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0]).toContain('EURUSD');
    expect(toasts()[0]).toContain('1.1');
    expect(toasts()[0]).toMatch(/above/i);
  });

  it('reuses one AudioContext for every beep', () => {
    render(<AlertToast />);
    fire('EURUSD', 1.1, 1.1002, 'up');
    fire('US500', 5000, 4999, 'down');
    fire('GBPUSD', 1.3, 1.3001, 'up');
    expect(constructed).toBe(1);
  });

  it('removes each toast by its own id after 5s, even when messages are identical', () => {
    render(<AlertToast />);
    fire('EURUSD', 1.1, 1.1, 'up', 'a');
    act(() => vi.advanceTimersByTime(3000));
    fire('EURUSD', 1.1, 1.1, 'up', 'b');
    expect(toasts()).toHaveLength(2);

    act(() => vi.advanceTimersByTime(2000)); // first expires
    expect(toasts()).toHaveLength(1);

    act(() => vi.advanceTimersByTime(3000)); // second expires
    expect(toasts()).toHaveLength(0);
  });

  it('clears pending timeouts and closes the AudioContext on unmount', () => {
    const { unmount } = render(<AlertToast />);
    fire('EURUSD', 1.1, 1.1002, 'up');
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(instances[0].close).toHaveBeenCalled();
  });

  it('plays a two-note chime loud enough to hear', () => {
    render(<AlertToast />);
    fire('EURUSD', 1.1, 1.1002, 'up');
    const ctx = instances[0];
    expect(ctx.oscillators.map((o: any) => o.frequency.value)).toEqual([880, 1320]);
    expect(ctx.oscillators.every((o: any) => o.start.mock.calls.length === 1 && o.stop.mock.calls.length === 1)).toBe(true);
    const peak = Math.max(...ctx.gains.flatMap((g: any) => g.gain.linearRampToValueAtTime.mock.calls.map((c: any[]) => c[0])));
    expect(peak).toBeGreaterThanOrEqual(0.3);
  });

  it('turns sound on at the first click, before any alert fires', async () => {
    startState = 'suspended';
    render(<AlertToast />);
    expect(constructed).toBe(0);
    await act(async () => {
      window.dispatchEvent(new Event('pointerdown'));
    });
    expect(constructed).toBe(1);
    expect(instances[0].resume).toHaveBeenCalledTimes(1);
    expect(instances[0].state).toBe('running');

    // Running now: later clicks do nothing, and an alert plays straight away.
    window.dispatchEvent(new Event('pointerdown'));
    expect(instances[0].resume).toHaveBeenCalledTimes(1);
    fire('EURUSD', 1.1, 1.1002, 'up');
    expect(instances[0].oscillators).toHaveLength(2);
  });

  it('waits for a suspended context to resume before scheduling the chime', async () => {
    startState = 'suspended';
    render(<AlertToast />);
    fire('EURUSD', 1.1, 1.1002, 'up');
    const ctx = instances[0];
    expect(ctx.oscillators).toHaveLength(0);
    await act(async () => {
      await Promise.resolve();
    });
    expect(ctx.resume).toHaveBeenCalled();
    expect(ctx.oscillators).toHaveLength(2);
  });

  it('stays quiet without throwing when the browser keeps audio blocked', async () => {
    startState = 'suspended';
    class BlockedAudioContext extends FakeAudioContext {
      resume = vi.fn(() => Promise.reject(new Error('blocked')));
    }
    vi.stubGlobal('AudioContext', BlockedAudioContext as any);
    render(<AlertToast />);
    fire('EURUSD', 1.1, 1.1002, 'up');
    fire('EURUSD', 1.1, 1.1002, 'up');
    await act(async () => {
      await Promise.resolve();
    });
    expect(instances[0].resume).toHaveBeenCalledTimes(2);
    expect(instances[0].oscillators).toHaveLength(0);
    expect(toasts()).toHaveLength(2);
  });

  it('asks for notification permission at the first click and notifies when the tab is hidden', async () => {
    const shown: any[] = [];
    const requestPermission = vi.fn(() => Promise.resolve('granted'));
    class FakeNotification {
      static permission = 'default';
      static requestPermission = requestPermission;
      constructor(public title: string, public options: any) {
        shown.push(this);
      }
    }
    vi.stubGlobal('Notification', FakeNotification as any);
    render(<AlertToast />);
    await act(async () => {
      window.dispatchEvent(new Event('pointerdown'));
    });
    expect(requestPermission).toHaveBeenCalledTimes(1);

    FakeNotification.permission = 'granted';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    try {
      fire('EURUSD', 1.1, 1.1002, 'up', 'n1');
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    }
    expect(shown).toHaveLength(1);
    expect(shown[0].options.body).toContain('EURUSD');
    expect(shown[0].options.tag).toBe('price-alert-n1');
  });

  it('names the price that fired the alert', () => {
    render(<AlertToast />);
    act(() => {
      window.dispatchEvent(
        new CustomEvent('alert-triggered', {
          detail: { alert: { id: 's1', epic: 'EURUSD', targetPrice: 1.1, side: 'ask', triggered: true }, currentPrice: 1.1001, direction: 'up' },
        }),
      );
    });
    expect(toasts()[0]).toMatch(/^EURUSD ask crossed above/);
  });
});

