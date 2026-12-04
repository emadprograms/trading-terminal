---
status: awaiting_human_verify
trigger: "Chart Alerts Integration milestone (v1.3/v1.4: per-asset price alerts on live ticks with toast + beep; alert lines on chart; clickable '+' on Y-axis crosshair) 'never happened' -- code exists but is effectively broken (reviewer defects A1-A7)."
created: 2026-12-04T00:00:00Z
updated: 2026-12-04T06:40:00Z
mode: find_and_fix, tdd_mode, symptoms_prefilled
---

## Current Focus

hypothesis: CONFIRMED -- seven independent defects (A1-A7) jointly made the alert feature non-functional; each confirmed RED, fixed, GREEN.
test: done (unit RED->GREEN per defect, revert-and-reconfirm, manual mutants, E2E on dev + production build).
expecting: human verification in the real app with live Capital.com ticks.
next_action: Human verifies in the real app (see Resolution.human_verify_steps); on confirmation, move to resolved/ and append KB entry.
reasoning_checkpoint:
  hypothesis: "Alerts never worked end to end because (A1) the '+' effect bails before the parent fills priceSeriesRef and never re-runs (prod only), (A2) the '+' click cannot select its chart, (A3) the panel resolves the epic from a non-reactive, initialTicker-blind, non-persisted selection with a MOCK_EPIC fallback, (A4) direction is fixed at creation against a fake price 100, (A5) the sidebar re-forces Alerts while isPanelOpen stays true, (A6) only chart-streamed epics produce ticks, (A7) toast resource/identity bugs."
  confirming_evidence:
    - "RED unit tests for every defect failed on behaviour (first-tick fire, display none, MOCK_EPIC, snap-back probe, 3 AudioContexts, 0 ws subscriptions)."
    - "Production build with the old guard: chart-alerts E2E fails; dev server with the same code passes (StrictMode masking observed directly)."
  falsification_test: "If the '+' failed in prod for another reason, reinstating only the guard would not toggle prod pass/fail -- it did toggle."
  fix_rationale: "Each fix removes the mechanism (unconditional listeners + lazy ref read; ticker passed down; reactive real-ticker resolution; crossing on last seen price; one-shot request id; own subscriptions; ids/shared context) rather than masking symptoms."
  blind_spots: "Not verified against live Capital.com streaming (mocked broker data only); wsManager ref-count balance with useChartData's unsubscribe-on-ticker-change not audited; no Stryker run."
  candidate_causes:
    - "code: effect ordering / stale ref guard (A1), wrong epic resolution (A3), wrong trigger rule (A4)"
    - "environment: StrictMode dev-only double effects masking A1"
    - "data: price side mismatch (mid vs bid) between creation and evaluation (A4)"
  and_gate: "yes -- the end-to-end failure required several conditions at once (A1 hides the entry point in prod; even in dev, A3+A4 produce a wrong-epic alert that fires immediately). root_cause is therefore a set."
decisions:
  - price side = BID (matches chart candles + live candle updates); reference = BID at creation if known, else first tick.
  - touching the level counts as a crossing; a reference exactly at the level is not a side.
  - lastPrice persisted -> a crossing that happened while the app was closed fires on the first tick after reload.
  - triggered alerts kept as history (triggered/triggeredAt/triggerPrice/direction); clearTriggered() + per-row delete.
  - engine fed by usePriceStore (not ws-manager callback): ws-manager only lost its per-tick dynamic import (3 lines).
  - ws subscriptions held per active alert (wsManager ref-counts per epic).
  - '+' price rounded to 6 significant digits (series priceFormat precision is the LWC default 2 for every symbol, too coarse for FX).
  - ChartCanvas keeps its (now unused) chartRef prop to avoid conflicting with the markers agent; CrosshairAlertButton dropped it.
plan (commit per step):
  1. store engine (A4, A6, persist, set-before-dispatch, drop ws-manager per-tick dynamic import)
  2. CrosshairAlertButton + ChartCanvas/ChartUnit wiring (A1, A2)
  3. AlertsPanel + getEffectiveTicker + Sidebar one-shot (A3, A5)
  4. AlertToast (A7)
  5. useChartAlerts (line sync, no theme dep)
  6. E2E specs
resumed: 2026-12-04 after usage-limit cut-off; worktree had only this file (no code changes yet).
bug_class: Bohrbug (deterministic) for A2-A7; A1 is an initialization-order bug that is deterministic in prod builds and masked in dev by StrictMode double-effects (Heisenbug-looking, but deterministic given build mode).
known_pattern_candidate: none (no .planning/debug/knowledge-base.md exists; MemPalace not consulted)

## Symptoms

expected: Hover chart -> '+' button at crosshair Y; click -> Alerts panel opens prefilled with that chart's symbol + price; Create -> orange alert line on that chart; when live price crosses the level -> toast with symbol + beep, line removed; alerts survive reload; panels usable afterwards.
actual: (reviewer) '+' never attaches listeners in prod; alert goes to previously-selected chart / 'MOCK_EPIC' / '' epic; direction computed vs fake price 100 (fires on first tick for FX); sidebar stuck on Alerts; alerts on non-streamed epics never fire; toast lacks symbol, leaks AudioContexts/timeouts; alerts not persisted.
errors: none thrown -- silent functional failures.
reproduction: Production build (no StrictMode double-effects): hover chart -> no '+'. Dev: '+' -> Create -> alert stored under wrong epic; FX alert above price fires on first tick.
started: Since the milestone was "completed"; E2E tests pass only via MOCK_EPIC and price-100 fallbacks.

## Eliminated

## Evidence

- timestamp: 2026-12-04T00:00:00Z
  checked: KB / MemPalace
  found: No .planning/debug/knowledge-base.md; no prior alert sessions.
  implication: No known-pattern hypothesis; investigate from code.

- timestamp: 2026-12-04T00:05:00Z
  checked: Baseline gates
  found: npx vitest run -> 54 files / 194 tests pass. npx tsc --noEmit -p . -> 19 errors, all in AccountHeader, AccountSelector, EnvToggle, OrderHistory, useTradeManager(5), services/client(4), market.test(4), useTradeStore.test(2). None in alert files.
  implication: Gate baselines confirmed; any new tsc error in my files is mine.

- timestamp: 2026-12-04T00:10:00Z
  checked: A1 init order -- ChartUnit.tsx:38 (priceSeriesRef=useRef(null)), useChartInit.ts:132 (sets initPriceSeriesRef in effect), useChartLifecycle.ts:151-154 (copies to ChartUnit ref in a later effect), CrosshairAlertButton.tsx:20-21,61 (child effect, early return, deps are stable ref objects), main.tsx:13 (StrictMode).
  found: Child passive effects run before parent effects in the same commit, so CrosshairAlertButton's effect sees priceSeriesRef.current === null and returns without attaching listeners; deps [chartContainerRef, priceSeriesRef] are ref objects that never change, so it never re-runs. In dev, StrictMode re-runs effects: on the 2nd run the outer priceSeriesRef still holds the 1st-run series (copy effect has no cleanup), so the guard passes and the handler then reads the current ref -> works only in dev. ChartWorkspace keys ChartUnit by `${layoutMode}-${i}`, so a layout change remounts with a fresh null ref.
  implication: A1 confirmed by code path; RED test = render with null ref, fill ref after mount, mousemove -> expect button shown.

- timestamp: 2026-12-04T00:12:00Z
  checked: A2/A3 -- CrosshairAlertButton.tsx:64 stopPropagation vs ChartUnit.tsx:158 onClick(setSelectedId); AlertsPanel.tsx:18-19; useWorkspaceStore.ts:124-133; useChartData.ts:39-45; ChartWorkspace.tsx initialTicker=sessionTicker (or SPY for chart 3 in 4-up); useWorkspaceStore partialize omits selectedId.
  found: Click on '+' never selects its chart, so AlertsPanel targets the previously selected chart. getEffectiveTicker returns tickers[id] || '' while the chart displays tickers[id] || initialTicker -> '' for any chart whose ticker was never explicitly changed (the default case). selectedId is not persisted -> null after reload -> 'MOCK_EPIC'. getEffectiveTicker reads getState() during render -> not reactive to tickers/groups changes.
  implication: Need the chart's real ticker in the alert flow: pass ticker to the '+' button (A2) and have mounted ChartUnits publish their real ticker (data.ticker) for the sidebar path.

- timestamp: 2026-12-04T00:14:00Z
  checked: A4 -- AlertsPanel.tsx:22 (currentPrice falls back to 100), useAlertStore.ts:39 (direction fixed at creation), ws-manager.ts:194 (evaluates with bid), data-adapter.ts (candles use bid), useChartLifecycle.ts:571-573 (live candle uses bid).
  found: With epic 'MOCK_EPIC'/'' there is no price -> 100 -> any FX level (e.g. 1.10 with EURUSD 1.08) gets condition 'below' and fires on the first tick (1.08 <= 1.10). Chart candles and live candle updates are BID.
  implication: Use BID for both creation reference and evaluation (matches what the user clicks on the chart). Replace one-shot direction with crossing detection on per-alert last seen price.

- timestamp: 2026-12-04T00:16:00Z
  checked: A5 Sidebar.tsx:49-53; A6 ws-manager.ts:185-196 (buffered ticks skip evaluation; only subscribed epics produce ticks); A7 AlertToast.tsx.
  found: Sidebar effect depends on [isAlertPanelOpen, activePanel] and isPanelOpen is never reset except via the chevron -> clicking any other panel snaps back to alerts. No code subscribes an alert's epic. Buffered ticks replayed by sync-coordinator via usePriceStore.updatePrice are never alert-evaluated. AlertToast: new AudioContext per alert (never closed), index keys, removal by message text, message lacks symbol, timeouts not cleared.
  implication: Evaluate alerts from the usePriceStore tick sink (covers replayed ticks, removes the per-tick dynamic import and the circular-import concern); alert store holds wsManager.subscribe per active alert.

- timestamp: 2026-12-04T01:00:00Z
  checked: RED run of new src/store/useAlertStore.test.ts against old store
  found: 18/18 fail; behavioural failures: first tick beyond level fires ('expected true to be false'), alert seeded above level fires immediately, baseline-at-level fires on the first tick, listener sees triggered=false (dispatch before set), wsManager.subscribe called 0 times, no persist API.
  implication: A4/A6/persist/event-order confirmed. GREEN after rewrite (18/18); full suite 54 files/209 tests. Committed f015118.

- timestamp: 2026-12-04T01:20:00Z
  checked: RED run of src/components/CrosshairAlertButton.test.tsx (renders ChartCanvas without StrictMode, ref filled after mount)
  found: button display stays 'none' after mousemove (no listeners); prefilledEpic null (no ticker). GREEN after fix (5/5). Revert-and-reconfirm: re-adding the `!priceSeriesRef.current` early return -> 4/5 fail again; restoring -> 5/5 pass.
  implication: A1 and A2 confirmed and fixed. Committed adb0251.

- timestamp: 2026-12-04T02:00:00Z
  checked: RED runs for A3 (src/components/AlertsPanel.test.tsx) and A5 (throwaway probe driving the ORIGINAL Sidebar via isPanelOpen=true)
  found: A3 -- alert created under 'MOCK_EPIC' instead of the chart's 'EURUSD'; no symbol, no delete UI; Create not disabled without a ticker. A5 probe -- after clicking 'Order History' the order-history body never renders (snaps back to Alerts). GREEN after fix (6/6 panel, 3/3 sidebar, 2/2 ChartUnit wiring). Revert check: disabling ChartUnit's setChartEpic -> wiring test fails; restore -> passes.
  implication: A3/A5 confirmed and fixed. Committed 483007e.

- timestamp: 2026-12-04T02:20:00Z
  checked: RED run of src/components/AlertToast.test.tsx
  found: message 'Alert triggered at 1.1002' lacks symbol; 3 AudioContexts for 3 alerts; identical messages removed together at 5s; 1 pending timer after unmount, context never closed. GREEN 4/4 after fix.
  implication: A7 confirmed and fixed. Committed dc4d9bb.

- timestamp: 2026-12-04T02:40:00Z
  checked: RED run of tests/hooks/useChartAlerts.test.ts
  found: applyOptions called on every store update (4x for 4 lastPrice-only updates); theme change removes+recreates the line; lines not drawn when the series appears after mount until the next store change. GREEN 10/10 after fix.
  implication: chart-line sync fixed. Committed 29dbbc3.

- timestamp: 2026-12-04T06:15:00Z
  checked: E2E (Playwright, mocked broker data only, no orders) on a worktree dev server :3117
  found: 1st run failed for two environmental reasons -- Vite's one-time dependency re-optimization reloaded the page mid-test; and the spec hovered once before the series had data (coordinateToPrice null -> button correctly hidden, no further mousemove). Debug spec observed in the real browser: container capture listener fires, button display flex, top follows the pointer. Spec changed to keep moving the mouse until the button appears.
  implication: Not a product bug; spec made robust.

- timestamp: 2026-12-04T06:30:00Z
  checked: E2E on dev :3117 (5x repeat) and production build via vite preview :3118 (3x repeat); revert check with the old guard on a production build :3119 and on dev
  found: dev 10/10, prod 6/6. Old guard: prod chart-alerts.spec FAILS ('+' never visible), dev PASSES -- StrictMode masking directly observed. All servers stopped afterwards.
  implication: A1 root cause confirmed end to end; fix verified in production mode. E2E specs committed 38f21ff.

## Resolution

root_cause: "(set; AND-gate) A1: CrosshairAlertButton's effect returned early while ChartUnit's priceSeriesRef was still null (child effects run before the parent effects that create/copy the series) and its deps are stable refs, so in production it never attached listeners; dev worked only via StrictMode's second effect run, and layout-change remounts broke it again. A2: the '+' click stopPropagation prevented chart selection and openPanelWithPrice carried no epic, so the alert went to the previously selected chart. A3: AlertsPanel used getEffectiveTicker (tickers[id] || '', blind to initialTicker, read non-reactively via getState) and a 'MOCK_EPIC' fallback whenever selectedId was null (it is not persisted). A4: direction fixed at creation against currentPrice which fell back to 100 (and mid vs bid mismatch), so FX alerts fired on the first tick. A5: Sidebar forced activePanel='alerts' whenever isPanelOpen was true, and isPanelOpen/prefilledPrice were never reset. A6: ticks only arrive for epics a chart streams; nothing subscribed alert epics, and buffered ticks were never evaluated. A7: AudioContext per alert never closed, index keys + removal by message text, symbol missing, timeouts not cleared."
fix: "Store: crossing engine on per-alert last seen BID (reference = BID at creation or first tick; touch counts; never fires on creation), state set before dispatch, persist v1 (alerts only; triggered kept as history), own wsManager subscription per active alert, evaluation fed by usePriceStore (ws-manager per-tick dynamic import removed), UI state openPanelWithPrice(price, epic)/openRequestId/chartEpics. '+': unconditional listeners reading the ref lazily, non-captured mouseleave, hidden when no price, 6-sig-digit rounding, chart ticker passed via ChartCanvas. Panel: epic = '+' chart ticker > selected chart's real ticker (reported by ChartUnit) > reactive selectEffectiveTicker; no placeholder; symbol/bid shown; rows with symbol + delete; triggered history + Clear. Sidebar: one-shot on openRequestId; prefill consumed and cleared. Toast: shared context closed on unmount, id-keyed toasts with per-id timers cleared on unmount, symbol + direction in message. useChartAlerts: diff-based line sync, no theme dep, isReady dep."
oracle_type: "specified (crossing rule and UI contract written down in useAlertStore.ts header); boundary neighbours: level +/-0.0001 on both sides, baseline exactly at level."
verification:
  target_test: { result: pass, note: "all RED tests now green" }
  mutation_check: { result: pass (manual), reason_if_skipped: "Stryker not configured in package.json -- manual mutants used", mutant_killed: "dropping `prevSide !== 0` killed by 1 test; flipping direction killed by 7 tests" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true, note: "only deletion is ws-manager's per-tick dynamic import; evaluation moved to the usePriceStore-fed engine, covered by 'evaluates ticks that arrive through usePriceStore'" }
  adjacent_tests: { result: pass, suites_run: ["full vitest: 59 files / 233 tests (baseline 54/194)", "tests/integration/selection.test.tsx", "tests/unit/useWorkspaceStore.test.ts", "tests/unit/group-sync.test.ts", "tests/regression/sync/grouping.test.ts", "tests/unit/ws-manager.test.ts"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, note: "A1 unit (4/5 fail on revert), A1 E2E on prod build (fail on revert, pass on dev), ChartUnit registration (fail on revert)" }
  tsc: "19 errors, identical to baseline; 0 new"
  e2e: "alerts.spec + chart-alerts.spec: dev 10/10, prod build 6/6 (mocked broker data, no orders)"
  stability: "alert suites 3x 48/48"
  guardrail_verdict: accepted
human_verify_steps:
  - "Run a production build (or vite preview) logged into DEMO; hover a chart near the price axis -> blue '+' follows the crosshair."
  - "Click '+' on a chart that is NOT selected -> Alerts panel opens showing that chart's symbol and the clicked price; Create."
  - "Orange ALERT line appears on that chart; no toast while the bid stays on the same side."
  - "When the bid crosses the level -> toast '<SYMBOL> crossed above/below <level> (bid ...)' + one beep; line disappears; alert moves to Triggered."
  - "Click another sidebar panel -> it stays; reload -> alerts still listed; change the chart to another symbol -> alert on the old symbol still fires."
files_changed:
  - src/store/useAlertStore.ts
  - src/store/useAlertStore.test.ts
  - src/lib/ws-manager.ts
  - src/components/CrosshairAlertButton.tsx
  - src/components/CrosshairAlertButton.test.tsx
  - src/components/ChartCanvas.tsx
  - src/components/ChartUnit.tsx
  - src/components/AlertsPanel.tsx
  - src/components/AlertsPanel.test.tsx
  - src/components/Sidebar.tsx
  - src/components/Sidebar.alerts.test.tsx
  - src/store/useWorkspaceStore.ts
  - src/components/AlertToast.tsx
  - src/components/AlertToast.test.tsx
  - src/hooks/chart/useChartAlerts.ts
  - tests/hooks/useChartAlerts.test.ts
  - tests/integration/chart-alert-wiring.test.tsx
  - tests/e2e/alerts.spec.ts
  - tests/e2e/chart-alerts.spec.ts
prevention:
  why_not_caught: "E2E ran only against the dev server (StrictMode masks A1) and asserted via MOCK_EPIC/price-100 fallbacks; unit tests covered the store with the same flawed direction semantics; no component tests for the panel/sidebar/button."
  recurrence_guard: "src/components/CrosshairAlertButton.test.tsx (renders without StrictMode, ref filled after mount); crossing + boundary tests in src/store/useAlertStore.test.ts; E2E specs now assert the real ticker, no fire below level, toast with symbol, canvas line drawn/removed."
notes: "KB append and move to resolved/ deferred until human confirmation (protocol)."
