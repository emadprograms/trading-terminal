import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { DrawType, KeyboardAction, RayDrawing, RectDrawing, RectPoint } from '../types';
import { useTradeStore } from '../store/useTradeStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { usePriceStore } from '../store/usePriceStore';
import { toast } from 'sonner';
import { stopAtr } from '../store/useIndicatorBarsStore';
import { getTzForTicker } from '../lib/timezones';
import { sizeRules } from '../lib/instrumentClass';
import { useInstrumentDetailsStore } from '../store/useInstrumentDetailsStore';
import { buildOrderRequest, liveLimits, midPrice, resolveBrackets, sizeForOrder, spreadOf, ticketProblem, ORDER_SENT_TEXT } from '../lib/orderTicket';
import { useSessionStore } from '../store/useSessionStore';
import { useInstrumentStore, selectPrecision } from '../store/useInstrumentStore';

interface UseKeyboardShortcutsParams {
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  onUpdateDrawings: (ticker: string, type: 'rays' | 'rects', items: RayDrawing[] | RectDrawing[]) => void;
  ticker: string;
  setShowEth: React.Dispatch<React.SetStateAction<boolean>>;
  isSelected: boolean;
  onNavigateWatchlist: (direction: 1 | -1) => void;
}

// ---------------------------------------------------------------------------
// Global shortcut dispatcher
//
// Every ChartUnit used to install its own window keydown listener and act when
// it was hovered OR selected, so with chart A selected and the pointer over
// chart B a single Alt+Q bought on both. All charts now register with ONE
// window listener that routes each keystroke to exactly one chart.
//
// The modifier double-tap shortcuts (Double Ctrl / Alt / Shift) used to fire on
// any two bare modifier keydowns < 400ms apart, which every chord starts with
// (Alt+Q, Shift+Space, Ctrl+Z, ...). They are now recognised only from two
// clean taps: bare modifier pressed and released with nothing else in between.
//
// No shortcut acts while the user is typing (focus in a text-entry control, or
// IME composition). Such events are left completely alone, so the character or
// native editing behaviour still happens. The only exception is Escape closing
// the ticker/timeframe prompt from its own input. Inputs that take no typing
// (checkbox, radio, range, ...) accept the Alt trade chords only; every other
// key stays with the control.
// ---------------------------------------------------------------------------

/** Max gap between the two presses, and max hold time of each press. */
const DOUBLE_TAP_WINDOW_MS = 400;

type TapModifier = 'Alt' | 'Control' | 'Shift';

interface ShortcutTarget {
  getContainer: () => HTMLElement | null;
  isSelected: () => boolean;
  hasOpenPrompt: () => boolean;
  /** Closes this chart's ticker/timeframe prompt if `el` is its input. */
  dismissFocusedPrompt: (el: EventTarget | null) => boolean;
  getTicker: () => string;
  handleKeyDown: (e: KeyboardEvent) => void;
}

// ---------------------------------------------------------------------------
// Trade keys on non-QWERTY layouts
//
// A key press has two readings: where the key sits (`code`, QWERTY names) and
// what it types (`key`). Matching on either one let the AZERTY key labelled "A"
// (sitting at QWERTY Q) count as both, and BUY won over the intended SELL.
// An order is now placed only when the typed character confirms the position;
// otherwise nothing is traded and the user is told.
// ---------------------------------------------------------------------------

type TradeKey = 'q' | 'w' | 'a' | 's';

const TRADE_KEY_BY_CODE: Record<string, TradeKey> = { KeyQ: 'q', KeyW: 'w', KeyA: 'a', KeyS: 's' };

/**
 * Characters that confirm a physical trade key: the letter itself, or what macOS
 * Option(+Shift) types on that key with the US / ABC / British layouts. They are
 * listed per physical key on purpose: French AZERTY types "æ" at KeyQ.
 */
const CONFIRMING_CHARS: Record<TradeKey, readonly string[]> = {
  q: ['q', 'œ'],
  w: ['w', '∑', '„'],
  a: ['a', 'å'],
  s: ['s', 'ß', 'í'],
};

function isTradeKey(char: string): char is TradeKey {
  return Object.prototype.hasOwnProperty.call(CONFIRMING_CHARS, char);
}

type TradeKeyReading = { kind: 'trade'; key: TradeKey } | { kind: 'ambiguous' } | null;

/** `null`: not a trade key at all. `ambiguous`: looks like one, but the side is not certain. */
function readTradeKey(e: KeyboardEvent): TradeKeyReading {
  const typed = e.key.toLowerCase();
  const typedLetter = isTradeKey(typed) ? typed : null;
  // Virtual keyboards / remote desktops may send no position: only one reading exists.
  if (!e.code || e.code === 'Unidentified') return typedLetter ? { kind: 'trade', key: typedLetter } : null;
  const physical = TRADE_KEY_BY_CODE[e.code];
  if (physical && CONFIRMING_CHARS[physical].includes(typed)) return { kind: 'trade', key: physical };
  return physical || typedLetter ? { kind: 'ambiguous' } : null;
}

const shortcutTargets = new Set<ShortcutTarget>();

/** Modifier currently held as a tap candidate, and the last completed clean tap. */
let pendingTap: { key: TapModifier; downAt: number } | null = null;
let lastTap: { key: TapModifier; downAt: number } | null = null;

function resetTaps() {
  pendingTap = null;
  lastTap = null;
}

function isTapModifier(key: string): key is TapModifier {
  return key === 'Alt' || key === 'Control' || key === 'Shift';
}

/**
 * Input types that take no typing. Every other type counts as text entry,
 * including unknown ones, which browsers render as a text field.
 */
const NON_TYPING_INPUT_TYPES: ReadonlySet<string> = new Set([
  'button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit',
]);

/** True for focus targets where keystrokes are text entry. */
function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).tagName !== 'string') return false;
  const el = target as HTMLElement;
  const tag = el.tagName;
  if (tag === 'INPUT') return !NON_TYPING_INPUT_TYPES.has((el as HTMLInputElement).type);
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return !!el.closest?.('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
}

/** Any INPUT, whatever its type, or text-entry control: its keys belong to it. */
function isFieldTarget(target: EventTarget | null): boolean {
  return (target as Element | null)?.tagName === 'INPUT' || isTextEntryTarget(target);
}

/** The keystroke is being consumed by an input method (229 covers browsers that only flag it so). */
function isImeKeystroke(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}

/** Keystrokes that are never part of a double-tap, and whose modifiers are not cancelled. */
function isFieldKeystroke(e: KeyboardEvent): boolean {
  return isImeKeystroke(e) || isFieldTarget(e.target);
}

/** A modifier pressed on its own: no other modifier held. */
function isBareModifierPress(e: KeyboardEvent): boolean {
  switch (e.key) {
    case 'Alt': return !e.ctrlKey && !e.shiftKey && !e.metaKey;
    case 'Control': return !e.altKey && !e.shiftKey && !e.metaKey;
    case 'Shift': return !e.altKey && !e.ctrlKey && !e.metaKey;
    default: return false;
  }
}

function trackTapKeyDown(e: KeyboardEvent) {
  const startsTap =
    pendingTap === null &&
    !e.repeat &&
    isTapModifier(e.key) &&
    isBareModifierPress(e) &&
    !isFieldKeystroke(e);
  if (startsTap) {
    pendingTap = { key: e.key as TapModifier, downAt: Date.now() };
    return;
  }
  // Any other key (incl. a second modifier or the other Shift key), auto-repeat,
  // chorded modifier, or field keystroke: whatever was in flight is not a tap.
  resetTaps();
}

/** Returns the modifier when this keyup completes a clean double-tap. */
function trackTapKeyUp(e: KeyboardEvent): TapModifier | null {
  const tap = pendingTap;
  pendingTap = null;
  const isCleanTap =
    tap !== null &&
    e.key === tap.key &&
    Date.now() - tap.downAt < DOUBLE_TAP_WINDOW_MS &&
    !isFieldKeystroke(e);
  if (!isCleanTap) {
    lastTap = null;
    return null;
  }
  if (lastTap && lastTap.key === tap.key && tap.downAt - lastTap.downAt < DOUBLE_TAP_WINDOW_MS) {
    lastTap = null;
    return tap.key;
  }
  lastTap = tap;
  return null;
}

function isPointerOver(el: HTMLElement): boolean {
  try {
    return el.matches(':hover');
  } catch {
    return false;
  }
}

/** Exactly one chart: hovered, else the one holding focus, else one with an open prompt, else selected. */
function resolveActiveTarget(): ShortcutTarget | null {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  const hasFocusedElement = !!active && active !== document.body;
  let focused: ShortcutTarget | null = null;
  let prompting: ShortcutTarget | null = null;
  let selected: ShortcutTarget | null = null;
  for (const target of shortcutTargets) {
    const el = target.getContainer();
    if (!el) continue;
    if (isPointerOver(el)) return target;
    if (!focused && hasFocusedElement && el.contains(active)) focused = target;
    if (!prompting && target.hasOpenPrompt()) prompting = target;
    if (!selected && target.isSelected()) selected = target;
  }
  return focused ?? prompting ?? selected;
}

function onWindowKeyDown(e: KeyboardEvent) {
  trackTapKeyDown(e);
  if (e.repeat || isImeKeystroke(e)) return;
  // Escape inside a prompt input belongs to the chart that owns it, wherever the pointer is.
  if (e.key === 'Escape') {
    for (const owner of shortcutTargets) {
      if (owner.dismissFocusedPrompt(e.target)) {
        e.preventDefault();
        return;
      }
    }
  }
  if (isTextEntryTarget(e.target)) return;
  const target = resolveActiveTarget();
  if (!target) return;
  if (isTapModifier(e.key)) {
    // A bare modifier press is never an action by itself (double-taps fire on release).
    if (!isFieldTarget(e.target)) e.preventDefault();
    return;
  }
  target.handleKeyDown(e);
}

function onWindowKeyUp(e: KeyboardEvent) {
  const doubleTap = trackTapKeyUp(e);
  if (!isTapModifier(e.key) || isFieldKeystroke(e)) return;
  const target = resolveActiveTarget();
  if (!target) return;
  // Stops Windows browsers from moving focus to the menu bar on Alt release.
  e.preventDefault();
  if (!doubleTap) return;
  const ticker = target.getTicker();
  const store = useTradeStore.getState();
  if (doubleTap === 'Control') void store.flattenSymbol(ticker);
  else if (doubleTap === 'Alt') void store.flattenHalfSymbol(ticker);
  else void store.closeClosestPosition(ticker);
}

const KEY_LISTENER_OPTIONS: AddEventListenerOptions = { capture: true };
const POINTER_LISTENER_OPTIONS: AddEventListenerOptions = { capture: true, passive: true };

function onVisibilityChange() {
  if (document.visibilityState !== 'visible') resetTaps();
}

/**
 * Scrolling while the modifier is down (Shift+wheel pan, Ctrl+wheel zoom) makes
 * it a chord, not a tap. Wheel events between taps are ignored so trackpad
 * momentum scrolling does not swallow an intended double-tap.
 */
function onWheel() {
  if (pendingTap !== null) resetTaps();
}

function attachGlobalListeners() {
  window.addEventListener('keydown', onWindowKeyDown, KEY_LISTENER_OPTIONS);
  window.addEventListener('keyup', onWindowKeyUp, KEY_LISTENER_OPTIONS);
  window.addEventListener('pointerdown', resetTaps, POINTER_LISTENER_OPTIONS);
  window.addEventListener('mousedown', resetTaps, POINTER_LISTENER_OPTIONS);
  window.addEventListener('wheel', onWheel, POINTER_LISTENER_OPTIONS);
  window.addEventListener('blur', resetTaps);
  document.addEventListener('visibilitychange', onVisibilityChange);
}

function detachGlobalListeners() {
  window.removeEventListener('keydown', onWindowKeyDown, KEY_LISTENER_OPTIONS);
  window.removeEventListener('keyup', onWindowKeyUp, KEY_LISTENER_OPTIONS);
  window.removeEventListener('pointerdown', resetTaps, POINTER_LISTENER_OPTIONS);
  window.removeEventListener('mousedown', resetTaps, POINTER_LISTENER_OPTIONS);
  window.removeEventListener('wheel', onWheel, POINTER_LISTENER_OPTIONS);
  window.removeEventListener('blur', resetTaps);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  resetTaps();
}

function registerShortcutTarget(target: ShortcutTarget): () => void {
  if (shortcutTargets.size === 0) attachGlobalListeners();
  shortcutTargets.add(target);
  return () => {
    if (!shortcutTargets.delete(target)) return;
    if (shortcutTargets.size === 0) detachGlobalListeners();
  };
}

export function useKeyboardShortcuts({
  chartContainerRef,
  onUpdateDrawings,
  ticker,
  setShowEth,
  isSelected,
  onNavigateWatchlist,
}: UseKeyboardShortcutsParams) {
  const [isDrawingMode, setIsDrawingMode] = useState(false);
  const [drawType, setDrawType] = useState<DrawType>('ray');
  const [rectAnchor, setRectAnchor] = useState<RectPoint | null>(null);
  const [ghostPoint, setGhostPoint] = useState<RectPoint | null>(null);
  const [keyboardAction, setKeyboardAction] = useState<KeyboardAction>({ active: false, type: null, value: '' });

  const keyboardInputRef = useRef<HTMLInputElement>(null);
  const keyboardActionRef = useRef(keyboardAction);

  const updateKeyboardAction = useCallback((newState: Partial<KeyboardAction>) => {
    const merged = { ...keyboardActionRef.current, ...newState } as KeyboardAction;
    keyboardActionRef.current = merged;
    setKeyboardAction(merged);
  }, []);

  useEffect(() => {
    if (keyboardAction.active && keyboardInputRef.current) {
      keyboardInputRef.current.focus();
    }
  }, [keyboardAction.active]);

  const currentTickerRef = useRef(ticker);
  useEffect(() => {
    currentTickerRef.current = ticker;
  }, [ticker]);

  const isSelectedRef = useRef(isSelected);
  useEffect(() => {
    isSelectedRef.current = isSelected;
  }, [isSelected]);

  // Chart-scoped key handling. Only invoked by the global dispatcher when this
  // chart is THE active chart and the user is not typing; modifier double-taps
  // are handled by the dispatcher.
  const handleKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    handleKeyDownRef.current = (e: KeyboardEvent) => {
      // Alt only: AltGr is reported as Ctrl+Alt (AltGr+Q types "@" on German layouts).
      const isAltOnlyChord = e.altKey && !e.ctrlKey && !e.metaKey && !e.getModifierState?.('AltGraph');
      const tradeKey = isAltOnlyChord ? readTradeKey(e) : null;

      // Only inputs that take no typing get this far; they keep all but the trade chords.
      if (!tradeKey && isFieldTarget(e.target)) return;

      if (e.altKey || e.ctrlKey) {
        const keyLower = e.key.toLowerCase();

        if (tradeKey) {
          e.preventDefault();

          if (tradeKey.kind === 'ambiguous') {
            toast.error('Shortcut ignored: no order placed', {
              id: 'trade-shortcut-layout',
              description: `Alt + "${e.key}" does not match that key's QWERTY position, so buy or sell is not certain. Use a QWERTY layout or the BUY / SELL buttons.`,
            });
            return;
          }

          const ticker = currentTickerRef.current;
          const settings = useSettingsStore.getState().getOrderSettings(ticker);
          const isFullSize = tradeKey.key === 'q' || tradeKey.key === 'a';
          const sizingRules = useSettingsStore.getState().sizingRules;

          const priceData = usePriceStore.getState().prices[ticker];
          const direction: 'BUY' | 'SELL' = tradeKey.key === 'q' || tradeKey.key === 'w' ? 'BUY' : 'SELL';

          // Same stop and target as the chart's buttons, including their SL / TP toggles.
          const brackets = resolveBrackets(
            settings,
            useSettingsStore.getState().bracketDefaults,
            midPrice(priceData?.bid, priceData?.ask),
            selectPrecision(useInstrumentStore.getState(), ticker, priceData?.bid, priceData?.ask),
            spreadOf(priceData?.bid, priceData?.ask),
            stopAtr(ticker, getTzForTicker(ticker) === 'America/New_York'),
          );
          const stopMultiplier = e.shiftKey ? 2 : 1;
          const stopDistance = brackets.stopDistance * stopMultiplier;
          // Fixed size, or shares for the dollar risk at this stop (the wider Shift stop gives fewer).
          const steps = sizeRules(useInstrumentDetailsStore.getState().details[ticker]);
          const { size, sizedByRisk, riskDollars, minSize } = sizeForOrder(settings.tradeSize, sizingRules, stopDistance, isFullSize ? 1 : 0.5, steps);

          if (size <= 0 && !sizedByRisk) {
            toast.error('Invalid trade size');
            return;
          }

          // Same checks and the same take profit as the chart's BUY / SELL buttons.
          const ticket = {
            epic: ticker,
            direction,
            type: 'MARKET' as const,
            size,
            stopDistance,
            takeProfitDistance: brackets.takeProfitDistance,
            guaranteedStop: brackets.guaranteedStop,
            stopOn: brackets.stopOn,
            targetOn: brackets.targetOn,
            bid: priceData?.bid,
            ask: priceData?.ask,
            quoteReceivedAt: priceData?.receivedAt,
            sizedByRisk,
            riskDollars,
            minSize,
            stopByAtr: useSettingsStore.getState().bracketDefaults?.stopBy === 'atr',
            ...liveLimits(useSessionStore.getState().environment, sizingRules),
          };
          const problem = ticketProblem(ticket);
          if (problem) {
            toast.error(problem);
            return;
          }

          const promise = useTradeStore.getState().placeOrder(buildOrderRequest(ticket));
          toast.promise(promise, {
            loading: `Sending ${direction} ${size}...`,
            success: ORDER_SENT_TEXT,
            error: (err) => err.message || 'Placement Failed'
          });
          return;
        }

        const isKeyJ = e.code === 'KeyJ' || e.keyCode === 74 || keyLower === 'j' || keyLower === '∆';
        const isKeyE = e.code === 'KeyE' || e.keyCode === 69 || keyLower === 'e' || keyLower === '´';
        const isKeyR = e.code === 'KeyR' || e.keyCode === 82 || keyLower === 'r' || keyLower === '‰';
        const isKeyB = e.code === 'KeyB' || e.keyCode === 66 || keyLower === 'b' || keyLower === '∫';
        const isKeyX = e.code === 'KeyX' || e.keyCode === 88 || keyLower === 'x' || keyLower === '˛';
        const isKeyF = e.code === 'KeyF' || e.keyCode === 70 || keyLower === 'f' || keyLower === 'ƒ';

        // Alt+Shift+F: close every open position, on every symbol (same as FLATTEN ALL in the Log tab).
        if (isKeyF && isAltOnlyChord && e.shiftKey) {
          e.preventDefault();
          const store = useTradeStore.getState();
          if ((store.positions?.length ?? 0) === 0) {
            toast.info('No open positions to close.', { id: 'flatten-all-hotkey' });
            return;
          }
          const report = store.flattenAll({ notify: false });
          toast.promise(report, {
            id: 'flatten-all-hotkey',
            loading: 'Closing all positions...',
            success: (result) => result?.message ?? 'Done',
            error: (error) => error?.message || 'Request failed',
          });
          return;
        }

        // Alt+Shift+X: close every open position and cancel every resting order. Always asks the
        // broker, so it also clears what was opened or placed on another device.
        if (isKeyX && isAltOnlyChord && e.shiftKey) {
          e.preventDefault();
          toast.promise(useTradeStore.getState().flattenEverything({ notify: false }), {
            id: 'flatten-everything-hotkey',
            loading: 'Closing all positions and cancelling all orders...',
            success: (result) => result?.message ?? 'Done',
            error: (error) => error?.message || 'Request failed',
          });
          return;
        }

        // Alt+B: every open position on this chart's symbol gets its stop moved to its entry.
        if (isKeyB && isAltOnlyChord && !e.shiftKey) {
          e.preventDefault();
          void useTradeStore.getState().moveSymbolStopsToBreakeven(currentTickerRef.current);
          return;
        }

        if (isKeyJ && !e.shiftKey) {
          e.preventDefault();
          setDrawType('ray');
          setIsDrawingMode(prev => !prev || drawType !== 'ray');
          setRectAnchor(null);
        }
        if (isKeyE && e.shiftKey) {
          e.preventDefault();
          setShowEth(prev => !prev);
        }
        if (isKeyR && e.shiftKey) {
          e.preventDefault();
          setDrawType('rect');
          setIsDrawingMode(prev => !prev || drawType !== 'rect');
          setRectAnchor(null);
        }
        return;
      }

      if (e.key === 'Escape') {
        if (keyboardActionRef.current.active) {
          updateKeyboardAction({ active: false, type: null, value: '' });
          return;
        }
        setIsDrawingMode(false);
        setRectAnchor(null);
        return;
      }

      if (e.key === ' ' || e.code === 'Space') {
        if (!keyboardActionRef.current.active) {
          e.preventDefault();
          onNavigateWatchlist(e.shiftKey ? -1 : 1);
          return;
        }
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (keyboardActionRef.current.active) {
          updateKeyboardAction({ value: keyboardActionRef.current.value.slice(0, -1) });
          return;
        }
        onUpdateDrawings(currentTickerRef.current, 'rays', []);
        onUpdateDrawings(currentTickerRef.current, 'rects', []);
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
        if (keyboardActionRef.current.active) {
          // If already active but input not yet focused, append to value
          updateKeyboardAction({ value: (keyboardActionRef.current.value + e.key).toUpperCase() });
          return;
        }

        const isNum = /^[0-9]$/.test(e.key);
        const isLetter = /^[a-zA-Z]$/.test(e.key);

        if (isNum) {
          e.preventDefault();
          updateKeyboardAction({ active: true, type: 'timeframe', value: e.key });
        } else if (isLetter) {
          e.preventDefault();
          updateKeyboardAction({ active: true, type: 'ticker', value: e.key.toUpperCase() });
        }
      }
    };
  }, [drawType, onUpdateDrawings, setShowEth, updateKeyboardAction, onNavigateWatchlist]);

  // Register once per mount with the single window-level dispatcher.
  useEffect(() => registerShortcutTarget({
    getContainer: () => chartContainerRef.current,
    isSelected: () => isSelectedRef.current,
    hasOpenPrompt: () => keyboardActionRef.current.active,
    dismissFocusedPrompt: (el) => {
      if (!keyboardActionRef.current.active || !el || el !== keyboardInputRef.current) return false;
      updateKeyboardAction({ active: false, type: null, value: '' });
      return true;
    },
    getTicker: () => currentTickerRef.current,
    handleKeyDown: (e) => handleKeyDownRef.current(e),
  }), [chartContainerRef, updateKeyboardAction]);

  return {
    isDrawingMode,
    setIsDrawingMode,
    drawType,
    setDrawType,
    rectAnchor,
    setRectAnchor,
    ghostPoint,
    setGhostPoint,
    keyboardAction,
    updateKeyboardAction,
    keyboardInputRef,
  };
}
