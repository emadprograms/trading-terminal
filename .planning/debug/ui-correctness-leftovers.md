---
status: awaiting_human_verify
trigger: "Seven UI correctness leftovers from the code review sweep: (1) AZERTY layouts invert trade shortcut side; Escape does not close ticker/timeframe prompt; (2) AccountHeader shows wrong EQUITY/MARGIN/MARGIN LVL and hard-coded USD; (3) pre-existing tsc errors in AccountHeader/AccountSelector/OrderHistory; (4) 2-decimal price formatting for every symbol; (5) live 1D candles bucket by UTC day; (6) getSessionType caches one NY offset per UTC day; (7) ChartUnit unstable drawings fallback / onFocus."
created: 2026-12-04T11:20:00Z
updated: 2026-12-04T13:07:00Z
---

## Current Focus

hypothesis: all seven defects confirmed and fixed (see Resolution).
test: full gates plus a combined revert-and-reconfirm.
expecting: done; only checks against a real demo account and a real keyboard remain.
next_action: wait for human verification (margin figures and daily bar stamps on a demo account; AZERTY keyboard).
bug_class: Bohrbug (all deterministic)
tdd_note: each defect had a RED run on unmodified code before its fix (defect 3 used tsc as the failing check). The caller asked not to block, so RED is recorded here instead of returning a TDD checkpoint.

reasoning_checkpoint: (consolidated at close-out; the per-defect evidence below was recorded as each fix was made)
  hypothesis: seven independent causes, listed in Resolution.root_cause
  confirming_evidence:
    - "RED runs on unmodified code per defect (see Evidence)"
    - "reverting all fixed source files to 667ed5f brings back 44 test failures and the 3 tsc errors"
  falsification_test: "any new test still passing, or failing after reapply, with only the source reverted/restored"
  fix_rationale: "each change replaces the faulty rule (ambiguous key reading, wrong payload fields, fixed precision, UTC-day bucket, per-day offset cache, per-render objects) rather than masking its output"
  blind_spots: "no real broker (margin semantics, decimalPlacesFactor, DAY bar timestamps), no physical non-QWERTY keyboard, e2e specs not run"
  candidate_causes:
    - "code: the seven rules above"
    - "environment: keyboard layout (defect 1), clock change dates (defect 6)"
    - "data: Capital.com payload semantics (defects 2 and 4)"
  and_gate: "yes for 1 (non-QWERTY layout AND two readings joined by OR) and 6 (DST day AND an earlier query on the same UTC day); no for the others"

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

- hypothesis: resampling.ts (UTC-date 1D buckets) also puts ET post-market bars on the next daily candle
  evidence: the 1D path only feeds it broker DAY bars (ETH view) or RTH-filtered 30-min bars (RTH view); RTH never crosses UTC midnight (useChartData.ts chartDataResult).
  timestamp: 2026-12-04T13:05:00Z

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

- timestamp: 2026-12-04T11:28:00Z
  checked: defect 2 - payload semantics. Official Capital.com Postman collection and open-api.capital.com samples; Capital.com help "Balance explanation" (via search)
  found: both official samples satisfy balance = deposit + profitLoss (92.89 = 90.38 + 2.51; 124.95 = 125.18 - 0.23). Broker definitions: Equity = Funds + P&L, Available = Equity - Margin, Margin level = Equity / Margin.
  implication: the report's premise "balance excludes open P&L" conflicts with the documented payload; blindly adding profitLoss would double count. So equity = balance, plus P&L only if balance == deposit while P&L != 0. margin = equity - available; deposit is funds, not margin. NEEDS HUMAN CHECK against a live/demo account.

- timestamp: 2026-12-04T11:30:00Z
  checked: RED run of new AccountHeader tests on unmodified code
  found: 8 failed / 3 passed (margin shows deposit $90.38; EUR shown as $; zeros for missing values; no unavailable state; another account's figures borrowed when selected id missing).
  implication: confirmed. GREEN after fix. One older mock lacked `currency` (real payload always has it) and was made realistic.

- timestamp: 2026-12-04T11:33:00Z
  checked: defect 3 - tsc
  found: `<style jsx>` (no styled-jsx in Vite) in AccountHeader/AccountSelector; OrderHistory wrote `currentMarket`, a field that does not exist in TradeState and that no app code reads (only tests/e2e/order-history-real.spec.ts).
  implication: removed the attribute and the dead write; e2e assertion now checks the chart's persisted ticker. tsc 10 -> 7, none left in the three files.

- timestamp: 2026-12-04T11:45:00Z
  checked: defect 4 - useChartInit (no priceFormat -> library default precision 2), ChartHeader/Watchlist toFixed(2), AlertsPanel/AlertToast toPrecision(8); app never requested market details; Capital.com docs show snapshot.decimalPlacesFactor on GET /markets?epics=
  found: CONFIRMED. RED run of tests/unit/pricePrecision.ui.test.tsx on unmodified code: 9 failed / 3 passed. GREEN after fix (plus 2 tests for crosshair/toast).
  implication: precision is now declared (market details, batched request) else learned from candles+ticks (sticky max; floor 4 below 10, ceiling ~8 significant digits).

- timestamp: 2026-12-04T13:01:00Z
  checked: defect 5 - getBucketTime (now in src/lib/live-bars.ts) bucketed 1D by UTC day; getExecutionBucketTime used the trading date
  found: CONFIRMED. RED: 2 failed (AAPL tick at Dec 3 19:30 ET created a Dec 4 candle) / 24h control passed. GREEN: rule moved into getBucketTime(ts, tf, ticker); getExecutionBucketTime delegates to it. 10 files / 64 related tests green.
  implication: live ticks and execution markers now share one bucketing rule.

- timestamp: 2026-12-04T13:02:00Z
  checked: defect 6 - src/lib/timezones.ts getSessionType cached one NY offset per UTC day (lastDay/dayOffset)
  found: CONFIRMED. RED: 4 failed (result depended on which time of a DST day was classified first). GREEN with an offset cache per UTC hour; shading performance test still passes.
  implication: classification is order independent and correct across both transitions.

- timestamp: 2026-12-04T13:03:00Z
  checked: defect 7 - ChartUnit passed `allDrawings[ticker] || { rays: [], rects: [] }` and an inline onFocus
  found: CONFIRMED. RED: 2 failed / 1 passed in tests/unit/ChartUnit.stability.test.tsx. GREEN with a module constant and useCallback.
  implication: useChartLifecycle's own stabilisers remain as a backstop.

- timestamp: 2026-12-04T13:06:00Z
  checked: combined revert-and-reconfirm (16 fixed source files restored to 667ed5f, tests kept), then reapplied; full gates; production build to a scratch outDir
  found: reverted: 6 files / 44 tests failed, tsc 11 errors incl. the 3 target ones. Reapplied: 99 files / 744 tests green, no unhandled errors, tsc 7 errors (EnvToggle 1, market.test 4, useTradeStore.test 2). vite build succeeded.
  implication: the fixes are what make the defects go away.

- timestamp: 2026-12-04T13:06:30Z
  checked: side effect of defect 5 on instruments getTzForTicker classifies as US equities although they are not (e.g. EURGBP, DE40, GOLD: no "USD" or "/")
  found: by code reading, their live 1D candle now rolls at New York midnight instead of 00:00 UTC, the same rule execution markers already used. A tick older than the last broker bar is ignored on the chart (useChartLifecycle guard), not an error.
  implication: pre-existing misclassification, outside this session; reported to the caller.

## Decisions

- D5 Added one batched read-only request (GET market/v1/markets?epics=) for epics on screen; failure falls back to price decimals and retries only on a later mount / new session.
- D6 Alert toast and crosshair-picked price follow the same precision; user-typed alert levels are never truncated.
- D3 MARGIN LVL hidden while no margin is in use; any figure the payload cannot support is hidden; failed/empty/selected-account-missing shows "Account data unavailable" instead of $0.00 or another account's figures.
- D4 Currency from account.currency; no USD assumption when absent.
- D1 Trade only when the typed character CONFIRMS the physical key (letter, or US/ABC/British macOS Option(+Shift) character for that same physical key). Anything else that looks like a trade key is refused with a toast. Fail closed: German-mac Option+Q/S and non-Latin layouts are refused too (no reliable way to read the key label there).
- D2 No physical code (virtual keyboard / remote desktop sends code ''): the typed letter is the only reading and is used.

## Resolution

root_cause: "(1) trade key = physical code OR typed character with BUY precedence; Escape handled after the editable-target gate. (2) AccountHeader read the wrong payload fields, hard-coded margin level and USD. (3) styled-jsx attribute without styled-jsx; write to a store field that does not exist. (4) library default and toFixed(2) precision, market details never requested. (5) live 1D bucket used the UTC date. (6) NY offset cached per UTC day. (7) new drawings object and onFocus per render."
fix: "(1) trade only when the typed character confirms the physical key, otherwise refuse with a toast; dismiss the focused prompt on Escape. (2) accountMetrics derivation, hide what cannot be computed, account currency. (3) remove attribute and dead write. (4) per-instrument precision store (market details, else observed prices) applied to axis, header, watchlist, alerts. (5) shared getBucketTime(ts, tf, ticker). (6) offset cache per UTC hour. (7) module constant and useCallback."
oracle_type: "specified (1, 3, 5, 7); derived from broker docs and samples (2, 4); derived from the platform time-zone database (6)"
verification:
  target_test: { result: pass }
  mutation_check: { result: skipped, reason_if_skipped: "Stryker is not installed or configured", mutant_killed: n/a }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true, note: "net additive; removals are an invalid attribute, a dead write and render logging; refusing ambiguous shortcuts is the intended fail-closed behaviour" }
  adjacent_tests: { result: pass, suites_run: ["full vitest excluding e2e and live: 99 files / 744 tests"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true }
  guardrail_verdict: accepted
  not_run: "tests/e2e (port 3001 not allowed), tests/live (real broker)"
files_changed:
  - src/hooks/useKeyboardShortcuts.ts
  - src/lib/accountMetrics.ts
  - src/components/AccountHeader.tsx
  - src/components/AccountSelector.tsx
  - src/components/OrderHistory.tsx
  - src/lib/pricePrecision.ts
  - src/store/useInstrumentStore.ts
  - src/hooks/usePricePrecision.ts
  - src/services/market.ts
  - src/hooks/chart/useChartInit.ts
  - src/hooks/useChartLifecycle.ts
  - src/components/ChartHeader.tsx
  - src/components/Watchlist.tsx
  - src/components/AlertsPanel.tsx
  - src/components/AlertToast.tsx
  - src/components/CrosshairAlertButton.tsx
  - src/lib/live-bars.ts
  - src/lib/executionMarkers.ts
  - src/lib/timezones.ts
  - src/components/ChartUnit.tsx
  - src/components/AccountHeader.test.tsx
  - src/components/OrderHistory.test.tsx
  - src/hooks/useKeyboardShortcuts.layout.test.tsx
  - tests/unit/pricePrecision.ui.test.tsx
  - tests/unit/ChartUnit.stability.test.tsx
  - tests/unit/timezones.test.ts
  - tests/hooks/useChartLifecycle.live.test.ts
  - tests/e2e/order-history-real.spec.ts
