---
status: investigating
trigger: "Seven UI correctness leftovers from the code review sweep: (1) AZERTY layouts invert trade shortcut side; Escape does not close ticker/timeframe prompt; (2) AccountHeader shows wrong EQUITY/MARGIN/MARGIN LVL and hard-coded USD; (3) pre-existing tsc errors in AccountHeader/AccountSelector/OrderHistory; (4) 2-decimal price formatting for every symbol; (5) live 1D candles bucket by UTC day; (6) getSessionType caches one NY offset per UTC day; (7) ChartUnit unstable drawings fallback / onFocus."
created: 2026-12-04T11:20:00Z
updated: 2026-12-04T11:20:00Z
---

## Current Focus

hypothesis: seven independent defects (see Symptoms); confirm each by reading, then with a failing test before fixing.
test: baseline gates recorded; now investigating defect 1.
expecting: RED tests reproduce each defect on unmodified code.
next_action: write failing tests for defect 1 (AZERTY side inversion + Escape in prompt input).
bug_class: Bohrbug (all deterministic)

## Symptoms

expected: |
  1. A keyboard shortcut never places a trade on the opposite side from what the user pressed; Escape closes the ticker/timeframe prompt while its input has focus.
  2. Account header shows equity (balance incl. open P&L), real margin used, margin level (or hides it), in the account currency.
  3. tsc clean for AccountHeader.tsx, AccountSelector.tsx, OrderHistory.tsx.
  4. Prices shown/plotted with per-instrument precision (FX keeps 5 decimals) on axis, header, watchlist, alert panel.
  5. Live 1D candles for ET tickers do not start a next-day candle after 00:00 UTC.
  6. Session classification correct on DST change days.
  7. ChartUnit passes referentially stable drawings fallback and onFocus.
actual: |
  1. AZERTY: Alt + key labelled "A" matches Q (physical) and A (character); BUY wins. Escape ignored while prompt input focused.
  2. EQUITY = balance only; MARGIN = deposit; MARGIN LVL hard-coded 100%; always USD.
  3. TS2322 (style jsx) x2, TS2353 (currentMarket) x1.
  4. 2 decimals everywhere.
  5. getBucketTime buckets by UTC day.
  6. One cached NY offset per UTC day.
  7. New object / new function every render.
errors: none (silent wrong behaviour); tsc errors listed above.
reproduction: code review findings; to be reproduced by tests.
started: unknown / since introduction.

## Eliminated

## Evidence

- timestamp: 2026-12-04T11:18:00Z
  checked: base and baseline gates (fast-forwarded worktree to fix/code-review-sweep 667ed5f; node_modules symlinked)
  found: vitest 95 files / 677 tests green; tsc 10 errors (AccountHeader 1, AccountSelector 1, EnvToggle 1, OrderHistory 1, market.test 4, useTradeStore.test 2).
  implication: gates reference. EnvToggle / useTradeStore.test / market.test errors are not in scope.

- timestamp: 2026-12-04T11:19:00Z
  checked: knowledge base (.planning/debug/knowledge-base.md); MemPalace
  found: neither exists. Prior related session keyboard-shortcut-misfires.md (D4/D6) read.
  implication: no known-pattern candidate; keep D4 (trade chords from INPUT/SELECT) and D6 (single-chart routing).

- timestamp: 2026-12-04T11:22:00Z
  checked: defect 1 - useKeyboardShortcuts.ts trade branch (isKeyQ = e.code === 'KeyQ' || key === 'q', etc.) and RED run of src/hooks/useKeyboardShortcuts.layout.test.tsx on unmodified code
  found: CONFIRMED. 17 failed / 17 passed. AZERTY label A (key 'a', code KeyQ) placed an order (BUY because direction = isKeyQ||isKeyW); mac AZERTY 'æ' at KeyQ also BUY; Colemak Alt+Shift+R sold half. Escape on the focused prompt input: handler returns early at the isEditable gate, prompt stays open.
  implication: root cause 1a = OR of two readings with a fixed precedence; 1b = editable gate runs before Escape handling (and routing could pick a hovered chart that does not own the input).

- timestamp: 2026-12-04T11:25:00Z
  checked: GREEN run of all useKeyboardShortcuts tests
  found: 3 files / 84 tests green.
  implication: defect 1 fixed.

## Decisions

- D1 Trade only when the typed character CONFIRMS the physical key (letter, or US/ABC/British macOS Option(+Shift) character for that same physical key). Anything else that looks like a trade key is refused with a toast. Fail closed: German-mac Option+Q/S and non-Latin layouts are refused too (no reliable way to read the key label there).
- D2 No physical code (virtual keyboard / remote desktop sends code ''): the typed letter is the only reading and is used.

## Resolution

root_cause:
fix:
verification:
files_changed: []
