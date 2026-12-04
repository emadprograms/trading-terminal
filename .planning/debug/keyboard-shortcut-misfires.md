---
status: awaiting_human_verify
trigger: "Unexpected orders and closes (e.g. a close followed by an unexpected opposite order). Reviewer-verified keyboard-shortcut defects (5) modifier double-tap misfires and (6) one keystroke places orders on two charts."
created: 2026-12-04T02:54:53Z
updated: 2026-12-04T03:40:00Z
---

## Current Focus

hypothesis: CONFIRMED and FIXED (see Evidence RED run + Resolution). (5) bare-modifier keydown within 400ms of the previous bare-modifier keydown fired a flatten action with no tracking of intervening keys/keyup; (6) every ChartUnit installed its own window keydown listener and acted when hovered OR selected, so two charts both acted on one keystroke.
next_action: human verification in the real app (multi-chart layout, real keyboard incl. Windows Alt menu behaviour and macOS Option), then archive to resolved/ and append knowledge base.
bug_class: Bohrbug (deterministic; reproducible with synthetic key sequences + fake Date)

tdd_checkpoint:
  test_file: "src/hooks/useKeyboardShortcuts.misfire.test.tsx"
  test_name: "(5) ordinary combos never fire a flatten / (6) exactly one chart handles each shortcut"
  status: "green"
  failure_output: "RED: 19 failed | 20 passed (39). e.g. 'two quick Alt+Q buys do not run flattenHalfSymbol': expected vi.fn() to not be called at all, but actually been called 1 times; 'chart A selected + mouse over chart B: Alt+Q buys once, on B': expected to be called 1 times, but got 2 times. GREEN: 49/49 (+1 audit test)."
  note: "Caller asked for red->green in one run (no blocking); RED recorded here instead of returning a TDD CHECKPOINT."

reasoning_checkpoint:
  hypothesis: "(5) useKeyboardShortcuts treats any bare Alt/Ctrl/Shift keydown <400ms after the previous bare keydown of the same modifier as a double-tap. Every chord (Alt+Q, Shift+Space, Ctrl+Z) begins with such a bare keydown, so two chords in quick succession fire flattenHalfSymbol/closeClosestPosition/flattenSymbol. (6) Each ChartUnit's hook adds its own window keydown listener and acts if `hovered || selected || modalActive`; with A selected and B hovered both pass, so one keystroke runs placeOrder/flatten on both charts."
  confirming_evidence:
    - "RED run: Alt+Q x2 -> flattenHalfSymbol x1; Alt+Shift+Q x2 -> flatten/close; Shift+Space x2 -> closeClosestPosition; Ctrl+J x2 and Ctrl+Z x2 -> flattenSymbol; clean Alt tap then Alt+Q -> flattenHalfSymbol."
    - "RED run: two mounted hooks (A selected, B hovered) -> placeOrder called 2 times for one Alt+Q; double Ctrl -> flattenSymbol twice (AAPL and TSLA); Space navigates both charts."
    - "Code: no keyup listener, timestamp refs only written by bare-modifier keydowns (useKeyboardShortcuts.ts:31-33,74-109); listener per hook instance (227)."
  falsification_test: "If a test that dispatches the exact chord event streams (modifier keydown -> key keydown -> key keyup -> modifier keyup) to a single selected hook did NOT call any flatten action, the timestamp hypothesis would be wrong. If two mounted hooks with only one passing the gate still doubled the order, (6) would be in placeOrder, not the gate."
  fix_rationale: "Replace keydown-to-keydown timing with a single global tap state machine that sees every keydown/keyup/pointerdown/wheel/blur: a tap is a bare modifier press+release with no other input in between, no repeat, not in an editable target; a double-tap is two such taps of the same modifier inside the window, fired on the second release. Replace per-chart window listeners with one module-level listener that resolves exactly one target chart (hovered > focus-within > open keyboard prompt > selected) and invokes only that chart's handler. Both address the mechanism, not the symptom: misfires can no longer be produced because chords are never taps, and a keystroke can only reach one chart by construction."
  blind_spots: "jsdom has no real :hover or OS auto-repeat; hover is stubbed via element.matches. Real-browser modifier event quirks (macOS Chrome suppressing keyup for keys held with Meta, Windows Alt menu activation on keyup, Linux X11 autorepeat as keyup/keydown pairs) not exercised. Hidden (display:none) selected chart while another is maximized could still be chosen when the pointer is outside all charts."
  candidate_causes:
    - "code: double-tap detector keyed on keydown timestamps only (confirmed)"
    - "code/architecture: N window listeners + OR gate (confirmed)"
    - "environment: OS key auto-repeat emitting non-repeat keydowns (eliminated as primary — e.repeat already early-returns; still hardened by requiring clean taps)"
    - "data/config: getOrderSettings returning wrong size causing 'opposite' orders (eliminated — reported opposite orders are explained by flatten + chord sequences, size math unchanged)"
  and_gate: "no for each misfire individually (each defect alone produces a wrong trade); yes for the worst reported symptom 'close then unexpected opposite order' on two tickers: (5) and (6) compound — a double-tap misfire across two charts closes two symbols."

## Symptoms

expected: Trade/flatten shortcuts fire only for the exact documented gesture, on exactly one chart.
actual: Close followed by an unexpected opposite order; flatten actions fire between ordinary modifier combos; one keystroke trades on two charts.
errors: none (silent wrong actions)
reproduction: (5) Alt+Q twice quickly; Alt+Shift+Q twice; Shift+Space twice; Ctrl+J / Ctrl+Z twice. (6) Select chart A, hover chart B, press Alt+Q.
started: since modifier double-tap + per-chart window listeners were introduced.

## Eliminated

## Evidence

- timestamp: 2026-12-04T02:55:00Z
  checked: src/hooks/useKeyboardShortcuts.ts:55-229
  found: Lines 74-109 handle e.key==='Control'|'Alt'|'Shift' keydowns by comparing Date.now() to the previous bare-modifier keydown timestamp (<400ms) and firing flattenSymbol/flattenHalfSymbol/closeClosestPosition. No keyup listener exists; no other keydown resets the timestamps (the timestamp refs are only written by bare-modifier keydowns). Chords like Alt+Q produce a bare 'Alt' keydown first, so two chords within 400ms look like a double-tap.
  implication: Every reviewer scenario in (5) is explained by reading; needs test confirmation.

- timestamp: 2026-12-04T02:55:00Z
  checked: useKeyboardShortcuts.ts:65-68,227 and ChartUnit.tsx:40-42,81-88; ChartWorkspace.tsx renders one ChartUnit per grid cell
  found: each hook instance calls window.addEventListener('keydown', ..., {capture:true}); gate is `isHovered || isSelected || modalActive`. With A selected and B hovered both pass the gate.
  implication: (6) explained by reading. Same gate also duplicates Space (watchlist nav), Backspace (clear drawings), letters (modal), and double-tap flattens across two charts (possibly two different tickers).

- timestamp: 2026-12-04T02:55:00Z
  checked: README.md "Keyboard Shortcuts & Execution"
  found: Documents Alt+Q/W/A/S, Double Ctrl/Shift/Alt, Space/Shift+Space, Alt+J, Alt+Shift+R, Alt+Shift+E, Backspace/Delete, Escape, letters/numbers. Code additionally accepts Ctrl+J, Ctrl+Shift+R, Ctrl+Shift+E (undocumented) and Shift doubles stop distance on Alt(+Shift)+Q/W/A/S (undocumented).
  implication: Doc discrepancies to report; keep documented behaviour working.

- timestamp: 2026-12-04T02:55:00Z
  checked: grep for textarea/contenteditable in src
  found: none in app code today; TradeControls size/SL/level are <input type=number>, order type is <select>.
  implication: contenteditable/textarea gaps are latent but must be closed (brief requires).

- timestamp: 2026-12-04T02:55:00Z
  checked: knowledge base (.planning/debug/knowledge-base.md)
  found: does not exist; MemPalace not used. No known-pattern candidate.
  implication: open-ended investigation.

- timestamp: 2026-12-04T03:05:00Z
  checked: RED run of src/hooks/useKeyboardShortcuts.misfire.test.tsx against unmodified code
  found: 19 failed / 20 passed of 39. Failing: every reviewer scenario in (5) (Alt+Q x2, Alt+Shift+Q x2, Shift+Space x2, Ctrl+J x2, Ctrl+Z x2), plus clean-tap-then-chord, Alt/Shift/Alt taps, key-held-then-modifier, held-modifier-with-repeat, click-between-taps, blur-between-taps, contenteditable double Shift, textarea Option+S, AltGr+Q; every multi-chart scenario in (6) (Alt+Q, Double Ctrl, Space, Backspace, pointer-follow). Passing (positive controls): documented double-taps, slow taps, typing in number input, documented chords.
  implication: Both reviewer defects CONFIRMED by direct observation. Additional hazards confirmed: textarea Alt+letter (TEXTAREA was whitelisted for trade chords), contenteditable not treated as editable, AltGr (ctrl+alt) chords trade.

- timestamp: 2026-12-04T03:05:00Z
  checked: Stryker availability (node_modules/.bin, @stryker-mutator)
  found: not installed
  implication: mutation_check signal will be skipped with logged reason; substitute manual targeted mutants.

- timestamp: 2026-12-04T03:20:00Z
  checked: GREEN run after fix (misfire + audit), full suite, tsc
  found: 50/50 keyboard tests; full suite 55 files / 243 tests green; tsc 19 errors, all pre-existing, none in changed files.
  implication: fix passes driving and adjacent tests.

- timestamp: 2026-12-04T03:30:00Z
  checked: manual mutation run (21 single-point mutants of the fix site, driving tests = misfire + audit)
  found: 20 killed, 1 survived (M8: `e.key === tap.key` -> true). M8 is equivalent: a foreign keyup can only arrive while a tap is pending if that key went down before the tap; the modifier's own keyup always follows and resets lastTap, so no observable action. First run had 4 survivors (M8, M9 bare-press check, M11 focus-over-selected ordering, M16 blur); tests added for M9/M11/M16 (Windows Alt+Shift layout switch, focus-within ordering, tap-blur-tap).
  implication: regression tests pin each guard individually, not just the symptom.

- timestamp: 2026-12-04T03:35:00Z
  checked: revert-and-reconfirm (HEAD hook copied over the fix, tests run, fix restored, byte-compared)
  found: reverted 27 failed / 22 passed; restored 49/49.
  implication: this change is what fixes the failures.

- timestamp: 2026-12-04T03:35:00Z
  checked: lightweight-charts mousedown handling (node_modules/lightweight-charts dist) and app preventDefault usage
  found: chart pane mousedown does not preventDefault, so clicking a chart canvas moves focus out of another chart's input; focus-within and selection normally agree. Focus-within only diverges from selection while a chart's ticker prompt is auto-focused.
  implication: ranking focus-within above selected is safe (D6).

## Decisions (made without blocking, per caller instruction)

- D1 Double-tap fires on the SECOND RELEASE (keyup), not the second press, so "both taps clean" can be checked. Window: second press within 400ms of the first press (original DOUBLE_PRESS_DELAY), and each tap held < 400ms.
- D2 Anything between/within taps cancels: any other keydown/keyup (incl. other modifiers), auto-repeat, mousedown/pointerdown, wheel, window blur, document hidden. A tap pressed while another modifier flag is set is not a bare tap.
- D3 Double-taps never fire when focus is in INPUT/SELECT/TEXTAREA/contenteditable (unchanged for inputs; new for contenteditable).
- D4 Trade chords Alt+Q/W/A/S keep working while focus is in INPUT/SELECT (existing deliberate behaviour; lets the trader edit size then fire). Blocked in TEXTAREA/contenteditable (free text: macOS Option+letter types œ/∑/å/ß) and during IME composition.
- D5 Trade chords require Alt without Ctrl/Meta/AltGraph. AltGr on Windows reports ctrlKey+altKey; German AltGr+Q types "@" and was a BUY.
- D6 Exactly one chart per keystroke via one module-level window listener: hovered chart, else the chart containing focus, else a chart with an open ticker/timeframe prompt, else the selected chart. Applies to ALL chart shortcuts (trade, double-tap, Space, Backspace, letters, drawing tools), since all of them duplicated before.
- D7 Ctrl+J / Ctrl+Shift+R / Ctrl+Shift+E (undocumented aliases of Alt+...) left as-is to avoid scope creep; reported as doc discrepancy.
- D8 Wheel cancels only an in-flight press (Shift+wheel pan / Ctrl+wheel zoom are chords), not a completed tap, so trackpad momentum between taps does not swallow an intended emergency flatten.
- D9 No ChartUnit.tsx change needed: the hook keeps its signature; the dispatcher lives in the hook module.
- D10 README not edited (out of the allowed file scope); discrepancies reported instead.

## Resolution

root_cause: "(5) src/hooks/useKeyboardShortcuts.ts recognised Double Ctrl/Alt/Shift from keydown timestamps alone (two bare-modifier keydowns <400ms apart), with no keyup tracking and no reset on intervening keys; every chord (Alt+Q, Alt+Shift+Q, Shift+Space, Ctrl+J, Ctrl+Z) starts with such a keydown, so two chords in quick succession ran flattenHalfSymbol / closeClosestPosition / flattenSymbol. ; (6) each ChartUnit's useKeyboardShortcuts instance added its own window keydown listener gated by `hovered || selected || promptOpen`, so with one chart selected and another hovered both handled the same keystroke (placeOrder, flatten, Space navigation, Backspace clear, letter prompt)."
fix: "Single module-level dispatcher in useKeyboardShortcuts.ts: charts register (registerShortcutTarget) instead of each adding a window listener; one capture-phase keydown/keyup listener resolves exactly one chart (pointer-over, else focus-within, else open prompt, else selected) and calls only its handler. Double-tap is a clean-tap state machine: a tap = bare modifier (no other modifier flags, not repeat, not composing, not in an editable) pressed and released within 400ms with no other keydown/keyup, pointer/mouse down, wheel-during-press, window blur or tab hide in between; the double fires on the second clean release if the presses are <400ms apart. Also: contenteditable counts as editable; trade chords allowed from INPUT/SELECT only (not TEXTAREA/contenteditable); trade chords require Alt without Ctrl/Meta/AltGraph."
verification:
  target_test: { result: pass, detail: "src/hooks/useKeyboardShortcuts.misfire.test.tsx 49/49; audit test 1/1; 5 consecutive runs 50/50" }
  mutation_check: { result: pass, reason_if_skipped: "Stryker not installed; substituted 21 manual single-point mutants at the fix site", mutant_killed: "20/21; survivor M8 is an equivalent mutant (see Evidence)" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true, detail: "Deleted code is the timestamp-only double-press blocks and the per-chart window listener, i.e. exactly the root causes; replaced by new behaviour (dispatcher + tap state machine), not a short-circuit." }
  adjacent_tests: { result: pass, suites_run: ["npx vitest run (55 files / 243 tests, baseline 54/194 + 49 new)", "tests/integration/selection.test.tsx", "tests/integration/sync-lag.test.tsx"] }
  typecheck: { result: pass, detail: "npx tsc --noEmit -p . -> 19 errors, all pre-existing (AccountHeader, AccountSelector, EnvToggle, OrderHistory, useTradeManager, services/client, market.test, useTradeStore.test); 0 in changed files" }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, detail: "HEAD hook swapped in: 27 failed / 22 passed; fix restored: 49/49" }
  guardrail_verdict: accepted
oracle_type: specified (README shortcut list + reviewer contract for clean double-tap and single-chart routing)
files_changed: [src/hooks/useKeyboardShortcuts.ts, src/hooks/useKeyboardShortcuts.misfire.test.tsx]
