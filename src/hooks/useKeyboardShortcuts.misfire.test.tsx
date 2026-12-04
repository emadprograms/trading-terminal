/**
 * Regression tests for keyboard-shortcut misfires that placed or closed
 * positions the user never intended:
 *
 *  (5) Modifier double-tap shortcuts (Double Ctrl / Double Alt / Double Shift)
 *      fired during ordinary key combos (Alt+Q twice, Shift+Space twice, ...).
 *  (6) One keystroke traded on two charts (one selected, another hovered).
 *
 * Oracle: specified — README "Keyboard Shortcuts & Execution" plus the
 * reviewer's contract: a double-tap is two clean press+release taps of the
 * bare modifier with nothing in between; exactly one chart (hovered, else
 * selected) handles a shortcut.
 */
import { renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { useTradeStore } from '../store/useTradeStore';

vi.mock('../store/useTradeStore', () => ({
  useTradeStore: { getState: vi.fn() },
}));

vi.mock('../store/useSettingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      getOrderSettings: () => ({ tradeSize: 1, stopDistance: 10, guaranteedStop: false }),
    }),
  },
}));

vi.mock('../store/usePriceStore', () => ({
  usePriceStore: { getState: () => ({ prices: {} }) },
}));

vi.mock('sonner', () => ({
  toast: { promise: vi.fn(), error: vi.fn() },
}));

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const trade = {
  placeOrder: vi.fn(),
  flattenSymbol: vi.fn(),
  flattenHalfSymbol: vi.fn(),
  closeClosestPosition: vi.fn(),
};

/** Advance the (faked) wall clock. Only Date is faked so React scheduling is untouched. */
const tick = (ms: number) => vi.setSystemTime(Date.now() + ms);

type Mod = 'Alt' | 'Control' | 'Shift';
const MOD_CODE: Record<Mod, string> = { Alt: 'AltLeft', Control: 'ControlLeft', Shift: 'ShiftLeft' };
const MOD_FLAG: Record<Mod, 'altKey' | 'ctrlKey' | 'shiftKey'> = { Alt: 'altKey', Control: 'ctrlKey', Shift: 'shiftKey' };

function fire(type: 'keydown' | 'keyup', init: KeyboardEventInit, target: EventTarget = document.activeElement ?? document.body) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  });
}

function flags(held: Mod[]): KeyboardEventInit {
  return { altKey: held.includes('Alt'), ctrlKey: held.includes('Control'), shiftKey: held.includes('Shift') };
}

/** A clean press+release of a bare modifier. */
function tap(mod: Mod) {
  fire('keydown', { key: mod, code: MOD_CODE[mod], [MOD_FLAG[mod]]: true });
  tick(40);
  fire('keyup', { key: mod, code: MOD_CODE[mod] });
}

/**
 * Press `mods` in order, press+release `key`, then release `mods` in reverse
 * order — exactly the event stream a browser emits for e.g. Alt+Shift+Q.
 */
function chord(mods: Mod[], key: { key: string; code: string }) {
  const held: Mod[] = [];
  for (const m of mods) {
    held.push(m);
    fire('keydown', { key: m, code: MOD_CODE[m], ...flags(held) });
    tick(15);
  }
  fire('keydown', { ...key, ...flags(held) });
  tick(30);
  fire('keyup', { ...key, ...flags(held) });
  tick(15);
  for (const m of [...mods].reverse()) {
    held.splice(held.indexOf(m), 1);
    fire('keyup', { key: m, code: MOD_CODE[m], ...flags(held) });
    tick(15);
  }
}

const Q = { key: 'q', code: 'KeyQ' };
const S = { key: 's', code: 'KeyS' };
const J = { key: 'j', code: 'KeyJ' };
const Z = { key: 'z', code: 'KeyZ' };
const SPACE = { key: ' ', code: 'Space' };

interface MountOpts {
  ticker: string;
  selected?: boolean;
  hovered?: boolean;
}

function mountChart({ ticker, selected = false, hovered = false }: MountOpts) {
  const el = document.createElement('div');
  el.dataset.ticker = ticker;
  document.body.appendChild(el);
  const state = { hovered };
  // jsdom has no pointer; drive :hover explicitly.
  vi.spyOn(el, 'matches').mockImplementation((sel: string) => (sel === ':hover' ? state.hovered : false));
  const ref = { current: el };
  const onNavigateWatchlist = vi.fn();
  const onUpdateDrawings = vi.fn();
  const setShowEth = vi.fn();
  const hook = renderHook(
    (p: { isSelected: boolean }) =>
      useKeyboardShortcuts({
        chartContainerRef: ref,
        onUpdateDrawings,
        ticker,
        setShowEth,
        isSelected: p.isSelected,
        onNavigateWatchlist,
      }),
    { initialProps: { isSelected: selected } },
  );
  return { el, state, hook, onNavigateWatchlist, onUpdateDrawings, setShowEth };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(1_000_000);
  for (const fn of Object.values(trade)) fn.mockReset();
  trade.placeOrder.mockResolvedValue('deal-1');
  trade.flattenSymbol.mockResolvedValue(undefined);
  trade.flattenHalfSymbol.mockResolvedValue(undefined);
  trade.closeClosestPosition.mockResolvedValue(undefined);
  (useTradeStore.getState as any).mockReturnValue(trade);
});

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur?.();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const expectNoFlatten = () => {
  expect(trade.flattenSymbol).not.toHaveBeenCalled();
  expect(trade.flattenHalfSymbol).not.toHaveBeenCalled();
  expect(trade.closeClosestPosition).not.toHaveBeenCalled();
};

// ---------------------------------------------------------------------------
// (5) Modifier double-tap
// ---------------------------------------------------------------------------

describe('(5) modifier double-tap only fires on two clean bare taps', () => {
  describe('documented double-taps still work', () => {
    it('Double Alt flattens half of the active symbol', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Alt');
      tick(80);
      tap('Alt');
      expect(trade.flattenHalfSymbol).toHaveBeenCalledTimes(1);
      expect(trade.flattenHalfSymbol).toHaveBeenCalledWith('AAPL');
      expect(trade.flattenSymbol).not.toHaveBeenCalled();
      expect(trade.closeClosestPosition).not.toHaveBeenCalled();
    });

    it('Double Ctrl flattens the active symbol', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Control');
      tick(80);
      tap('Control');
      expect(trade.flattenSymbol).toHaveBeenCalledTimes(1);
      expect(trade.flattenSymbol).toHaveBeenCalledWith('AAPL');
    });

    it('Double Shift closes the closest position', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Shift');
      tick(80);
      tap('Shift');
      expect(trade.closeClosestPosition).toHaveBeenCalledTimes(1);
      expect(trade.closeClosestPosition).toHaveBeenCalledWith('AAPL');
    });

    it('a triple tap fires once, not twice', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Shift');
      tick(60);
      tap('Shift');
      tick(60);
      tap('Shift');
      expect(trade.closeClosestPosition).toHaveBeenCalledTimes(1);
    });

    it('taps further apart than the double-tap window do nothing', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Control');
      tick(600);
      tap('Control');
      expectNoFlatten();
    });

    it('two different modifiers tapped in a row do nothing', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Alt');
      tick(60);
      tap('Shift');
      tick(60);
      tap('Alt');
      expectNoFlatten();
    });
  });

  describe('ordinary combos never fire a flatten', () => {
    it('two quick Alt+Q buys do not run flattenHalfSymbol', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      chord(['Alt'], Q);
      tick(30);
      chord(['Alt'], Q);
      expect(trade.placeOrder).toHaveBeenCalledTimes(2);
      expectNoFlatten();
    });

    it('Alt+Shift+Q twice does not run closeClosestPosition or flattenHalfSymbol', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      chord(['Alt', 'Shift'], Q);
      tick(30);
      chord(['Alt', 'Shift'], Q);
      expect(trade.placeOrder).toHaveBeenCalledTimes(2);
      expectNoFlatten();
    });

    it('Shift+Space twice (previous watchlist symbol) only navigates', () => {
      const chart = mountChart({ ticker: 'AAPL', selected: true });
      chord(['Shift'], SPACE);
      tick(30);
      chord(['Shift'], SPACE);
      expect(chart.onNavigateWatchlist).toHaveBeenCalledTimes(2);
      expect(chart.onNavigateWatchlist).toHaveBeenNthCalledWith(1, -1);
      expect(chart.onNavigateWatchlist).toHaveBeenNthCalledWith(2, -1);
      expectNoFlatten();
    });

    it('Ctrl+J twice does not run flattenSymbol', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      chord(['Control'], J);
      tick(30);
      chord(['Control'], J);
      expectNoFlatten();
    });

    it('Ctrl+Z twice (undo) does not run flattenSymbol', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      chord(['Control'], Z);
      tick(30);
      chord(['Control'], Z);
      expectNoFlatten();
    });

    it('a clean Alt tap followed quickly by Alt+Q only buys (second press was not a clean tap)', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Alt');
      tick(60);
      chord(['Alt'], Q);
      expect(trade.placeOrder).toHaveBeenCalledTimes(1);
      expectNoFlatten();
    });

    it('a modifier pressed while another key is still held is not a clean tap', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      // Q held, Alt tapped, Q released, then a clean Alt tap.
      fire('keydown', { ...Q });
      tick(20);
      fire('keydown', { key: 'Alt', code: 'AltLeft', altKey: true });
      tick(20);
      fire('keyup', { ...Q, altKey: true });
      tick(20);
      fire('keyup', { key: 'Alt', code: 'AltLeft' });
      tick(40);
      tap('Alt');
      expectNoFlatten();
    });

    it('auto-repeat keydowns (holding the modifier) never count as a tap', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
      tick(50);
      fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true, repeat: true });
      tick(50);
      fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true, repeat: true });
      tick(50);
      fire('keyup', { key: 'Shift', code: 'ShiftLeft' });
      tick(50);
      tap('Shift');
      expectNoFlatten();
    });

    it('a key pressed during a tap cancels it even when released after the modifier (rolled Shift+Space)', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
      tick(20);
      fire('keydown', { ...SPACE, shiftKey: true });
      tick(20);
      fire('keyup', { key: 'Shift', code: 'ShiftLeft' });
      tick(20);
      fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
      tick(20);
      fire('keyup', { key: 'Shift', code: 'ShiftLeft' });
      tick(20);
      fire('keyup', { ...SPACE });
      expectNoFlatten();
    });

    it('pressing the other Shift key during a tap cancels the double-tap', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Shift');
      tick(40);
      fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
      tick(10);
      fire('keydown', { key: 'Shift', code: 'ShiftRight', shiftKey: true });
      tick(10);
      fire('keyup', { key: 'Shift', code: 'ShiftRight', shiftKey: true });
      tick(10);
      fire('keyup', { key: 'Shift', code: 'ShiftLeft' });
      expectNoFlatten();
    });

    it('an auto-repeat keydown is never the start of a tap', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
      act(() => {
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true, repeat: true });
      tick(30);
      fire('keyup', { key: 'Shift', code: 'ShiftLeft' });
      tick(30);
      tap('Shift');
      expectNoFlatten();
    });

    it('holding the second press longer than the window is not a tap', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Alt');
      tick(60);
      fire('keydown', { key: 'Alt', code: 'AltLeft', altKey: true });
      tick(450);
      fire('keyup', { key: 'Alt', code: 'AltLeft' });
      expectNoFlatten();
    });

    it('a mouse click between the taps cancels the double-tap', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Shift');
      tick(40);
      act(() => {
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      tick(40);
      tap('Shift');
      expectNoFlatten();
    });

    it('Shift+wheel (horizontal pan) twice is not a Double Shift', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      for (let i = 0; i < 2; i++) {
        fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
        tick(30);
        act(() => {
          document.body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100, shiftKey: true }));
        });
        tick(30);
        fire('keyup', { key: 'Shift', code: 'ShiftLeft' });
        tick(40);
      }
      expectNoFlatten();
    });

    it('wheel momentum between two clean taps does not swallow an intended Double Ctrl', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Control');
      act(() => {
        document.body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 3 }));
      });
      tick(60);
      tap('Control');
      expect(trade.flattenSymbol).toHaveBeenCalledTimes(1);
    });

    it('losing window focus between the taps cancels the double-tap', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      tap('Alt');
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
      tick(60);
      tap('Alt');
      expectNoFlatten();
    });

    it('Shift tapped twice while Alt is held from before focus (Windows Alt+Shift layout switch) is not a Double Shift', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      // Alt went down while another window had focus, so no Alt keydown was seen.
      for (let i = 0; i < 2; i++) {
        fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true, altKey: true });
        tick(40);
        fire('keyup', { key: 'Shift', code: 'ShiftLeft', altKey: true });
        tick(40);
      }
      expectNoFlatten();
    });
  });

  describe('editable focus never triggers trades', () => {
    it('typing in the order-size box (incl. Shift/Ctrl/Alt taps) never trades', () => {
      const chart = mountChart({ ticker: 'AAPL', selected: true, hovered: true });
      const size = document.createElement('input');
      size.type = 'number';
      chart.el.appendChild(size);
      size.focus();
      for (const k of ['1', '0', '.', '5']) {
        fire('keydown', { key: k, code: `Digit${k}` }, size);
        tick(30);
        fire('keyup', { key: k, code: `Digit${k}` }, size);
        tick(30);
      }
      fire('keydown', { key: 'Backspace', code: 'Backspace' }, size);
      fire('keyup', { key: 'Backspace', code: 'Backspace' }, size);
      for (const m of ['Shift', 'Control', 'Alt'] as Mod[]) {
        tap(m);
        tick(50);
        tap(m);
        tick(600);
      }
      expect(trade.placeOrder).not.toHaveBeenCalled();
      expectNoFlatten();
      expect(chart.onUpdateDrawings).not.toHaveBeenCalled();
    });

    it('a tap pressed inside the order-size box and released outside it does not count', () => {
      const chart = mountChart({ ticker: 'AAPL', selected: true });
      const size = document.createElement('input');
      chart.el.appendChild(size);
      for (let i = 0; i < 2; i++) {
        size.focus();
        fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true }, size);
        size.blur();
        tick(30);
        fire('keyup', { key: 'Shift', code: 'ShiftLeft' }, document.body);
        tick(30);
      }
      expectNoFlatten();
    });

    it('a tap pressed outside and released inside the order-size box does not count', () => {
      const chart = mountChart({ ticker: 'AAPL', selected: true });
      const size = document.createElement('input');
      chart.el.appendChild(size);
      for (let i = 0; i < 2; i++) {
        size.blur();
        fire('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true }, document.body);
        size.focus();
        tick(30);
        fire('keyup', { key: 'Shift', code: 'ShiftLeft' }, size);
        tick(30);
      }
      expectNoFlatten();
    });

    it('double Shift inside a contenteditable element does not close a position', () => {
      const chart = mountChart({ ticker: 'AAPL', selected: true, hovered: true });
      const editor = document.createElement('div');
      editor.setAttribute('contenteditable', 'true');
      editor.tabIndex = 0;
      chart.el.appendChild(editor);
      editor.focus();
      tap('Shift');
      tick(60);
      tap('Shift');
      expectNoFlatten();
    });

    it('Option/Alt+letter inside a textarea types a character and never trades', () => {
      const chart = mountChart({ ticker: 'AAPL', selected: true, hovered: true });
      const notes = document.createElement('textarea');
      chart.el.appendChild(notes);
      notes.focus();
      // macOS Option+S types "ß"
      chord(['Alt'], { key: 'ß', code: 'KeyS' });
      expect(trade.placeOrder).not.toHaveBeenCalled();
    });

    it('AltGr+Q (types "@" on German layouts; reported as Ctrl+Alt) never buys', () => {
      mountChart({ ticker: 'AAPL', selected: true });
      fire('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true });
      fire('keydown', { key: 'AltGraph', code: 'AltRight', ctrlKey: true, altKey: true });
      fire('keydown', { key: '@', code: 'KeyQ', ctrlKey: true, altKey: true });
      fire('keyup', { key: '@', code: 'KeyQ', ctrlKey: true, altKey: true });
      fire('keyup', { key: 'AltGraph', code: 'AltRight', ctrlKey: true });
      fire('keyup', { key: 'Control', code: 'ControlLeft' });
      expect(trade.placeOrder).not.toHaveBeenCalled();
      expectNoFlatten();
    });
  });
});

// ---------------------------------------------------------------------------
// (6) Exactly one chart handles a shortcut
// ---------------------------------------------------------------------------

describe('(6) exactly one chart handles each shortcut (hovered, else selected)', () => {
  it('chart A selected + mouse over chart B: Alt+Q buys once, on B', () => {
    mountChart({ ticker: 'AAPL', selected: true });
    mountChart({ ticker: 'TSLA', hovered: true });
    chord(['Alt'], Q);
    expect(trade.placeOrder).toHaveBeenCalledTimes(1);
    expect(trade.placeOrder).toHaveBeenCalledWith(expect.objectContaining({ epic: 'TSLA', direction: 'BUY' }));
  });

  it('chart A selected + mouse over chart B: Double Ctrl flattens once, on B', () => {
    mountChart({ ticker: 'AAPL', selected: true });
    mountChart({ ticker: 'TSLA', hovered: true });
    tap('Control');
    tick(60);
    tap('Control');
    expect(trade.flattenSymbol).toHaveBeenCalledTimes(1);
    expect(trade.flattenSymbol).toHaveBeenCalledWith('TSLA');
  });

  it('chart A selected + mouse over chart B: Space navigates only B', () => {
    const a = mountChart({ ticker: 'AAPL', selected: true });
    const b = mountChart({ ticker: 'TSLA', hovered: true });
    chord([], SPACE);
    expect(a.onNavigateWatchlist).not.toHaveBeenCalled();
    expect(b.onNavigateWatchlist).toHaveBeenCalledTimes(1);
    expect(b.onNavigateWatchlist).toHaveBeenCalledWith(1);
  });

  it('chart A selected + mouse over chart B: Backspace clears drawings only on B', () => {
    const a = mountChart({ ticker: 'AAPL', selected: true });
    const b = mountChart({ ticker: 'TSLA', hovered: true });
    chord([], { key: 'Backspace', code: 'Backspace' });
    expect(a.onUpdateDrawings).not.toHaveBeenCalled();
    expect(b.onUpdateDrawings).toHaveBeenCalledWith('TSLA', 'rays', []);
  });

  it('no chart hovered: the selected chart handles the shortcut', () => {
    mountChart({ ticker: 'AAPL', selected: true });
    mountChart({ ticker: 'TSLA' });
    mountChart({ ticker: 'MSFT' });
    chord(['Alt'], S);
    expect(trade.placeOrder).toHaveBeenCalledTimes(1);
    expect(trade.placeOrder).toHaveBeenCalledWith(expect.objectContaining({ epic: 'AAPL', direction: 'SELL' }));
  });

  it('no chart hovered: a chart holding keyboard focus (e.g. its ticker prompt) wins over the selected chart', () => {
    mountChart({ ticker: 'AAPL', selected: true });
    const b = mountChart({ ticker: 'TSLA' });
    const prompt = document.createElement('input');
    b.el.appendChild(prompt);
    prompt.focus();
    chord(['Alt'], Q);
    expect(trade.placeOrder).toHaveBeenCalledTimes(1);
    expect(trade.placeOrder).toHaveBeenCalledWith(expect.objectContaining({ epic: 'TSLA' }));
  });

  it('no chart hovered or selected: nothing happens', () => {
    mountChart({ ticker: 'AAPL' });
    mountChart({ ticker: 'TSLA' });
    chord(['Alt'], Q);
    tap('Control');
    tick(60);
    tap('Control');
    expect(trade.placeOrder).not.toHaveBeenCalled();
    expectNoFlatten();
  });

  it('follows the pointer: moving from B to C routes the next order to C only', () => {
    mountChart({ ticker: 'AAPL', selected: true });
    const b = mountChart({ ticker: 'TSLA', hovered: true });
    const c = mountChart({ ticker: 'MSFT' });
    chord(['Alt'], Q);
    b.state.hovered = false;
    c.state.hovered = true;
    tick(500);
    chord(['Alt'], Q);
    expect(trade.placeOrder).toHaveBeenCalledTimes(2);
    expect(trade.placeOrder.mock.calls.map((call) => call[0].epic)).toEqual(['TSLA', 'MSFT']);
  });

  it('unmounting one chart leaves the others working', () => {
    const a = mountChart({ ticker: 'AAPL', selected: true });
    mountChart({ ticker: 'TSLA' });
    a.hook.unmount();
    chord(['Alt'], Q);
    expect(trade.placeOrder).not.toHaveBeenCalled();
    const c = mountChart({ ticker: 'MSFT', selected: true });
    chord(['Alt'], Q);
    expect(trade.placeOrder).toHaveBeenCalledTimes(1);
    expect(trade.placeOrder).toHaveBeenCalledWith(expect.objectContaining({ epic: 'MSFT' }));
    c.hook.unmount();
  });
});

// ---------------------------------------------------------------------------
// Documented shortcuts keep working (README "Keyboard Shortcuts & Execution")
// ---------------------------------------------------------------------------

describe('documented shortcuts keep working', () => {
  it.each([
    [Q, 'BUY', 1],
    [{ key: 'w', code: 'KeyW' }, 'BUY', 0.5],
    [{ key: 'a', code: 'KeyA' }, 'SELL', 1],
    [S, 'SELL', 0.5],
  ])('Alt+%o places a %s of size %d', (key, direction, size) => {
    mountChart({ ticker: 'AAPL', selected: true });
    chord(['Alt'], key);
    expect(trade.placeOrder).toHaveBeenCalledTimes(1);
    expect(trade.placeOrder).toHaveBeenCalledWith(
      expect.objectContaining({ epic: 'AAPL', direction, size, type: 'MARKET', stopDistance: 10 }),
    );
  });

  it('Alt+Shift+Q places a BUY with a doubled stop distance', () => {
    mountChart({ ticker: 'AAPL', selected: true });
    chord(['Alt', 'Shift'], Q);
    expect(trade.placeOrder).toHaveBeenCalledWith(expect.objectContaining({ direction: 'BUY', stopDistance: 20 }));
  });

  it('Alt+Q still works while the order-size input has focus', () => {
    const chart = mountChart({ ticker: 'AAPL', selected: true, hovered: true });
    const size = document.createElement('input');
    size.type = 'number';
    chart.el.appendChild(size);
    size.focus();
    chord(['Alt'], Q);
    expect(trade.placeOrder).toHaveBeenCalledTimes(1);
  });

  it('Alt+J toggles the ray tool, Alt+Shift+R the rectangle tool', () => {
    const chart = mountChart({ ticker: 'AAPL', selected: true });
    chord(['Alt'], J);
    expect(chart.hook.result.current.isDrawingMode).toBe(true);
    expect(chart.hook.result.current.drawType).toBe('ray');
    chord(['Alt', 'Shift'], { key: 'R', code: 'KeyR' });
    expect(chart.hook.result.current.isDrawingMode).toBe(true);
    expect(chart.hook.result.current.drawType).toBe('rect');
    chord([], { key: 'Escape', code: 'Escape' });
    expect(chart.hook.result.current.isDrawingMode).toBe(false);
  });

  it('Alt+Shift+E toggles ETH', () => {
    const chart = mountChart({ ticker: 'AAPL', selected: true });
    chord(['Alt', 'Shift'], { key: 'E', code: 'KeyE' });
    expect(chart.setShowEth).toHaveBeenCalledTimes(1);
  });

  it('Space / Shift+Space navigate the watchlist', () => {
    const chart = mountChart({ ticker: 'AAPL', selected: true });
    chord([], SPACE);
    tick(500);
    chord(['Shift'], SPACE);
    expect(chart.onNavigateWatchlist.mock.calls).toEqual([[1], [-1]]);
  });

  it('Backspace / Delete clear drawings', () => {
    const chart = mountChart({ ticker: 'AAPL', selected: true });
    chord([], { key: 'Delete', code: 'Delete' });
    expect(chart.onUpdateDrawings).toHaveBeenCalledWith('AAPL', 'rays', []);
    expect(chart.onUpdateDrawings).toHaveBeenCalledWith('AAPL', 'rects', []);
  });

  it('typing a letter opens the ticker prompt, a digit the timeframe prompt', () => {
    const chart = mountChart({ ticker: 'AAPL', selected: true });
    chord([], { key: 'm', code: 'KeyM' });
    expect(chart.hook.result.current.keyboardAction).toMatchObject({ active: true, type: 'ticker', value: 'M' });
    chord([], { key: 'Escape', code: 'Escape' });
    expect(chart.hook.result.current.keyboardAction.active).toBe(false);
    chord([], { key: '5', code: 'Digit5' });
    expect(chart.hook.result.current.keyboardAction).toMatchObject({ active: true, type: 'timeframe', value: '5' });
  });
});
