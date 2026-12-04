import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';
import { AlertToast } from './AlertToast';

let constructed = 0;
let instances: any[] = [];

class FakeAudioContext {
  state = 'running';
  currentTime = 0;
  destination = {};
  close = vi.fn(() => {
    this.state = 'closed';
    return Promise.resolve();
  });
  resume = vi.fn(() => Promise.resolve());
  constructor() {
    constructed++;
    instances.push(this);
  }
  createOscillator() {
    return { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), frequency: { value: 0 }, type: 'sine', onended: null };
  }
  createGain() {
    return { connect: vi.fn(), disconnect: vi.fn(), gain: { setValueAtTime: vi.fn() } };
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
});
