/**
 * Regression tests for trade shortcuts on non-QWERTY layouts.
 *
 * Alt+Q/W buy and Alt+A/S sell. The hook used to match on the physical key OR
 * the typed character, so on AZERTY the key labelled "A" (physical KeyQ)
 * matched both Q and A, and BUY won although the user meant SELL.
 *
 * Contract: an order is placed only when the typed character confirms the
 * physical key. Otherwise nothing is traded and the user is told.
 *
 * Also: Escape must close the ticker/timeframe prompt while its input has focus,
 * and trade chords typed into a field (that prompt included) are left alone.
 */
import React from 'react';
import { render, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { useTradeStore } from '../store/useTradeStore';
import { toast } from 'sonner';

vi.mock('../store/useTradeStore', () => ({
  useTradeStore: { getState: vi.fn() },
}));

vi.mock('../store/useSettingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      getOrderSettings: () => ({ tradeSize: 2, stopDistance: 10, takeProfitDistance: 20, guaranteedStop: false }),
    }),
  },
}));

const quoteAge = vi.hoisted(() => ({ ms: 0 }));
vi.mock('../store/usePriceStore', () => ({
  // A quote for every symbol, `quoteAge.ms` old: shortcuts refuse to trade without a live price.
  usePriceStore: { getState: () => ({ prices: new Proxy({}, { get: () => ({ bid: 100, ask: 100.1, timestamp: 0, receivedAt: Date.now() - quoteAge.ms }) }) }) },
}));

vi.mock('sonner', () => ({
  toast: { promise: vi.fn(), error: vi.fn() },
}));

const placeOrder = vi.fn();

type Api = ReturnType<typeof useKeyboardShortcuts>;

interface ChartHandle {
  el: HTMLDivElement;
  api: () => Api;
  input: () => HTMLInputElement | null;
  hovered: { value: boolean };
}

function mountChart({ selected = true }: { selected?: boolean } = {}): ChartHandle {
  let latest!: Api;
  const cardRef = React.createRef<HTMLDivElement>();
  const onUpdateDrawings = vi.fn();
  const setShowEth = vi.fn();
  const onNavigateWatchlist = vi.fn();

  function Harness() {
    const api = useKeyboardShortcuts({
      chartContainerRef: cardRef,
      onUpdateDrawings,
      ticker: 'AAPL',
      setShowEth,
      isSelected: selected,
      onNavigateWatchlist,
    });
    latest = api;
    return (
      <div ref={cardRef}>
        <input type="number" data-testid="size" />
        {api.keyboardAction.active && (
          <input
            data-testid="prompt"
            ref={api.keyboardInputRef}
            value={api.keyboardAction.value}
            onChange={(e) => api.updateKeyboardAction({ value: e.target.value })}
          />
        )}
      </div>
    );
  }

  const { container } = render(<Harness />);
  const el = container.firstElementChild as HTMLDivElement;
  const hovered = { value: false };
  vi.spyOn(el, 'matches').mockImplementation((sel: string) => (sel === ':hover' ? hovered.value : false));
  return {
    el,
    api: () => latest,
    input: () => el.querySelector<HTMLInputElement>('[data-testid="prompt"]'),
    hovered,
  };
}

function press(init: KeyboardEventInit, target: EventTarget = document.activeElement ?? document.body) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, ...init }));
  });
  return event;
}

const alt = (key: string, code: string, shift = false): KeyboardEventInit => ({
  key,
  code,
  altKey: true,
  shiftKey: shift,
});

beforeEach(() => {
  vi.clearAllMocks();
  placeOrder.mockResolvedValue('deal-1');
  (useTradeStore.getState as any).mockReturnValue({ placeOrder });
});

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur?.();
});

describe('trade shortcuts never fire when the physical key and typed character disagree', () => {
  it.each([
    // [description, typed key, physical code, shift]
    ['Windows AZERTY, key labelled A (sits at QWERTY Q): must not BUY', 'a', 'KeyQ', false],
    ['Windows AZERTY, key labelled Q (sits at QWERTY A)', 'q', 'KeyA', false],
    ['Windows AZERTY, key labelled Z (sits at QWERTY W)', 'z', 'KeyW', false],
    ['Windows AZERTY, key labelled W (sits at QWERTY Z)', 'w', 'KeyZ', false],
    ['Windows AZERTY, Shift+key labelled A', 'A', 'KeyQ', true],
    ['mac AZERTY, Option+key labelled A types "æ"', 'æ', 'KeyQ', false],
    ['mac AZERTY, Option+Shift+key labelled A types "Æ"', 'Æ', 'KeyQ', true],
    ['mac AZERTY, Option+key labelled Q', '‡', 'KeyA', false],
    ['mac AZERTY, Option+key labelled Z', 'Â', 'KeyW', false],
    ['Dvorak, key labelled apostrophe at QWERTY Q', "'", 'KeyQ', false],
    ['Colemak, Alt+Shift+key labelled R at QWERTY S: must not SELL', 'R', 'KeyS', true],
    ['dead key at QWERTY Q', 'Dead', 'KeyQ', false],
    ['non-Latin layout: typed character cannot confirm the side', 'й', 'KeyQ', false],
    ['US Option character of another key at QWERTY Q', 'å', 'KeyQ', false],
  ])('%s', (_name, key, code, shift) => {
    mountChart();
    const event = press(alt(key, code, shift));

    expect(placeOrder).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.error).mock.calls[0][0]).toMatch(/no order placed/i);
    expect(event.defaultPrevented).toBe(true);
  });

  it('stays silent in the order-size input, where shortcuts are off', () => {
    const chart = mountChart();
    const size = chart.el.querySelector<HTMLInputElement>('[data-testid="size"]')!;
    size.focus();

    const event = press(alt('a', 'KeyQ'), size);

    expect(placeOrder).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('trade shortcuts still work when the readings agree', () => {
  it.each([
    // [description, typed key, physical code, shift, direction, size, stop]
    ['QWERTY Alt+Q', 'q', 'KeyQ', false, 'BUY', 2, 10],
    ['QWERTY Alt+W', 'w', 'KeyW', false, 'BUY', 1, 10],
    ['QWERTY Alt+A', 'a', 'KeyA', false, 'SELL', 2, 10],
    ['QWERTY Alt+S', 's', 'KeyS', false, 'SELL', 1, 10],
    ['upper-case key (Caps Lock / synthetic input)', 'Q', 'KeyQ', false, 'BUY', 2, 10],
    ['QWERTY Alt+Shift+A doubles the stop', 'A', 'KeyA', true, 'SELL', 2, 20],
    ['US mac Option+Q', 'œ', 'KeyQ', false, 'BUY', 2, 10],
    ['US mac Option+W', '∑', 'KeyW', false, 'BUY', 1, 10],
    ['US mac Option+A', 'å', 'KeyA', false, 'SELL', 2, 10],
    ['US mac Option+S', 'ß', 'KeyS', false, 'SELL', 1, 10],
    ['US mac Option+Shift+Q', 'Œ', 'KeyQ', true, 'BUY', 2, 20],
    ['US mac Option+Shift+W', '„', 'KeyW', true, 'BUY', 1, 20],
    ['US mac Option+Shift+A', 'Å', 'KeyA', true, 'SELL', 2, 20],
    ['US mac Option+Shift+S', 'Í', 'KeyS', true, 'SELL', 1, 20],
    ['no physical code (virtual keyboard): the typed letter is the only reading', 'a', '', false, 'SELL', 2, 10],
  ])('%s', (_name, key, code, shift, direction, size, stopDistance) => {
    mountChart();
    press(alt(key, code, shift));

    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(placeOrder.mock.calls[0][0]).toMatchObject({ epic: 'AAPL', direction, size, stopDistance, profitDistance: 20 });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('sends nothing on a frozen quote, and says why', () => {
    quoteAge.ms = 120_000;
    try {
      mountChart();
      press(alt('q', 'KeyQ'));
      expect(placeOrder).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/No price update/));
    } finally {
      quoteAge.ms = 0;
    }
  });

  it('an unrelated Alt chord is neither traded nor reported', () => {
    mountChart();
    press(alt('x', 'KeyX'));

    expect(placeOrder).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('Escape closes the ticker/timeframe prompt', () => {
  it('while the prompt input has focus', () => {
    const chart = mountChart();
    press({ key: 'm', code: 'KeyM' });
    expect(chart.input()).not.toBeNull();
    expect(document.activeElement).toBe(chart.input());

    press({ key: 'Escape', code: 'Escape' }, chart.input()!);

    expect(chart.api().keyboardAction.active).toBe(false);
    expect(chart.input()).toBeNull();
  });

  it('after a trade chord typed into the prompt was left alone', () => {
    const chart = mountChart();
    press({ key: 'm', code: 'KeyM' });

    const event = press(alt('q', 'KeyQ'), chart.input()!);

    expect(placeOrder).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(chart.input()).not.toBeNull();

    press({ key: 'Escape', code: 'Escape' }, chart.input()!);

    expect(chart.api().keyboardAction.active).toBe(false);
  });

  it('closes the focused prompt even when the pointer is over another chart, which is left alone', () => {
    const a = mountChart({ selected: true });
    const b = mountChart({ selected: false });
    press({ key: '5', code: 'Digit5' });
    expect(a.input()).not.toBeNull();

    act(() => {
      b.api().setIsDrawingMode(true);
    });
    b.hovered.value = true;

    press({ key: 'Escape', code: 'Escape' }, a.input()!);

    expect(a.api().keyboardAction.active).toBe(false);
    expect(b.api().isDrawingMode).toBe(true);
  });

  it('Escape in another text field does not cancel drawing mode', () => {
    const chart = mountChart();
    act(() => {
      chart.api().setIsDrawingMode(true);
    });
    const size = chart.el.querySelector<HTMLInputElement>('[data-testid="size"]')!;
    size.focus();

    press({ key: 'Escape', code: 'Escape' }, size);

    expect(chart.api().isDrawingMode).toBe(true);
  });
});
