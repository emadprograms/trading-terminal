import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { DrawType, KeyboardAction, RayDrawing, RectDrawing, RectPoint } from '../types';
import { useTradeStore } from '../store/useTradeStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { usePriceStore } from '../store/usePriceStore';
import { toast } from 'sonner';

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
// ---------------------------------------------------------------------------

/** Max gap between the two presses, and max hold time of each press. */
const DOUBLE_TAP_WINDOW_MS = 400;

type TapModifier = 'Alt' | 'Control' | 'Shift';

interface ShortcutTarget {
  getContainer: () => HTMLElement | null;
  isSelected: () => boolean;
  hasOpenPrompt: () => boolean;
  getTicker: () => string;
  handleKeyDown: (e: KeyboardEvent) => void;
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

/** True for focus targets where keystrokes are text entry. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).tagName !== 'string') return false;
  const el = target as HTMLElement;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return !!el.closest?.('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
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
    !e.isComposing &&
    isTapModifier(e.key) &&
    isBareModifierPress(e) &&
    !isEditableTarget(e.target);
  if (startsTap) {
    pendingTap = { key: e.key as TapModifier, downAt: Date.now() };
    return;
  }
  // Any other key (incl. a second modifier or the other Shift key), auto-repeat,
  // chorded modifier, or text-entry keystroke: whatever was in flight is not a tap.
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
    !isEditableTarget(e.target);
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
  if (e.repeat || e.isComposing) return;
  const target = resolveActiveTarget();
  if (!target) return;
  if (isTapModifier(e.key)) {
    // A bare modifier press is never an action by itself (double-taps fire on release).
    if (!isEditableTarget(e.target)) e.preventDefault();
    return;
  }
  target.handleKeyDown(e);
}

function onWindowKeyUp(e: KeyboardEvent) {
  const doubleTap = trackTapKeyUp(e);
  if (!isTapModifier(e.key)) return;
  const target = resolveActiveTarget();
  if (!target) return;
  // Stops Windows browsers from moving focus to the menu bar on Alt release.
  if (!isEditableTarget(e.target)) e.preventDefault();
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
  // chart is THE active chart; modifier double-taps are handled by the dispatcher.
  const handleKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    handleKeyDownRef.current = (e: KeyboardEvent) => {
      const isEditable = isEditableTarget(e.target);
      const target = e.target as HTMLElement | null;
      // Trade chords stay usable from form controls (e.g. right after editing the
      // order size), but never from free-text fields where Option/Alt+letter types
      // a character (œ, ∑, å, ß on macOS).
      const isFormControl = target?.tagName === 'INPUT' || target?.tagName === 'SELECT';
      const keyLowerForShortcut = e.key.toLowerCase();
      const isTradeShortcutKey = e.code === 'KeyQ' || e.code === 'KeyW' || e.code === 'KeyA' || e.code === 'KeyS' || ['q','w','a','s'].includes(keyLowerForShortcut);
      // Alt only: AltGr is reported as Ctrl+Alt (AltGr+Q types "@" on German layouts).
      const isAltOnlyChord = e.altKey && !e.ctrlKey && !e.metaKey && !e.getModifierState?.('AltGraph');
      const isTradeShortcut = isAltOnlyChord && isTradeShortcutKey;

      if (isEditable && !(isTradeShortcut && isFormControl)) return;

      if (e.altKey || e.ctrlKey) {
        const keyLower = e.key.toLowerCase();

        if (isAltOnlyChord) {
          const isKeyQ = e.code === 'KeyQ' || keyLower === 'q';
          const isKeyW = e.code === 'KeyW' || keyLower === 'w';
          const isKeyA = e.code === 'KeyA' || keyLower === 'a';
          const isKeyS = e.code === 'KeyS' || keyLower === 's';

          if ((isKeyQ || isKeyW || isKeyA || isKeyS)) {
            e.preventDefault();
            
            const ticker = currentTickerRef.current;
            const settings = useSettingsStore.getState().getOrderSettings(ticker);
            const isFullSize = isKeyQ || isKeyA;
            const size = isFullSize ? settings.tradeSize : settings.tradeSize / 2;
            
            if (size <= 0) {
              toast.error('Invalid trade size');
              return;
            }

            const priceData = usePriceStore.getState().prices[ticker];
            const direction = (isKeyQ || isKeyW) ? 'BUY' : 'SELL';
            
            const stopMultiplier = e.shiftKey ? 2 : 1;
            const stopDistance = settings.stopDistance ? settings.stopDistance * stopMultiplier : undefined;
            
            const promise = useTradeStore.getState().placeOrder({
              epic: ticker,
              size,
              direction,
              type: 'MARKET',
              stopDistance,
              guaranteedStop: settings.guaranteedStop,
              bid: priceData?.bid,
              ofr: priceData?.ask
            });
            toast.promise(promise, {
              loading: `Placing ${direction} ${size}...`,
              success: 'Order Submitted',
              error: (err) => err.message || 'Placement Failed'
            });
            return;
          }
        }

        const isKeyJ = e.code === 'KeyJ' || e.keyCode === 74 || keyLower === 'j' || keyLower === '∆';
        const isKeyE = e.code === 'KeyE' || e.keyCode === 69 || keyLower === 'e' || keyLower === '´';
        const isKeyR = e.code === 'KeyR' || e.keyCode === 82 || keyLower === 'r' || keyLower === '‰';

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
    getTicker: () => currentTickerRef.current,
    handleKeyDown: (e) => handleKeyDownRef.current(e),
  }), [chartContainerRef]);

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
