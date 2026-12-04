---
status: awaiting_human_verify
trigger: "Manager ran the mocked Playwright project after merging many fixes: 19 passed, 12 failed, 2 skipped. Decide per failure: real app bug or stale/incomplete test."
created: 2026-12-04T18:15:00Z
updated: 2026-12-04T18:50:00Z
---

## Current Focus

bug_class: Bohrbug (all 12 failures reproduce deterministically on port 3021)
hypothesis: confirmed per group, see Evidence and Resolution
test: guardrail and gates passed (see Resolution.verification)
expecting: on the user's own history, one marker and one Order History size per fill
next_action: human check against real account history (does Order History show the true position sizes)

# Note: this checkpoint was written to the file after the edit to tradeSync.ts, not before it
# (the session context was compacted between the diagnosis and the fix). The failing tests
# did precede the fix (7 red).
reasoning_checkpoint:
  hypothesis: "Order History and the chart count one fill twice because f817616 gave every history record its own execution id (dealId_direction_timestamp), so Capital's ACCEPTED record and the OPENED/CLOSED record that follows it for the same fill became two executions."
  confirming_evidence:
    - "working-order-dedup, once the app boots, shows 'BUY 60' for a single 30-unit POSITION reported as ACCEPTED (10:00:01) and OPENED (10:00:02); WORKING_ORDER rows are correctly ignored"
    - "base 69427b1 deduped executions by dealId+action, which collapsed the pair (and wrongly collapsed partial closes, the thing f817616 fixed)"
    - "unit tests reproducing the pair, the ACCEPTED+CLOSED close and the split-read cases failed before the change"
  falsification_test: "if the doubled size came from WORKING_ORDER rows or overlapping day chunks, removing the second status record would not change the size"
  fix_rationale: "identity of a fill, not of a report: reports that agree on deal, side, size and level, differ in status and are at most 5 s apart collapse into one execution; same-status reports stay separate, so partial closes and scale-ins are kept"
  blind_spots: "no captured broker payload: that Capital sends both statuses rests on this repo's own spec and the cf46702/6fba72c history. The documented activity example only shows ACCEPTED. The 5 s window is a heuristic."
  candidate_causes:
    - "code: per-report execution identity in mapActivitiesToExecutions/mergeExecutions (confirmed)"
    - "test/config: over-broad route glob that kept the app from booting and hid the bug (confirmed, separate fix)"
    - "data: WORKING_ORDER rows counted as fills (refuted, filtered by type)"
  and_gate: "yes for the red working-order-dedup test (stale glob AND double count); no for the double count itself (single cause)"

## Symptoms

expected: "npx playwright test --project=mocked" green (or each remaining failure explained)
actual: 19 passed, 12 failed, 2 skipped
errors: |
  advanced-edge-cases:47 no 'Stop Loss updated' toast; :152 no 'mock_error_injected' text
  comprehensive-markers:85 0 markers (module script MIME application/json in console)
  historical-markers:125, multi-timeframe-markers:127 chart never appears
  missing-accepted-order:4, working-order-dedup:4 click on Order History times out
  order-lifecycle:105, :135 no 'Order Submitted'
  stacked-markers:393, :518, :571 hover on marker reports 0 executions
reproduction: temporary uncommitted Playwright config (port 3021, webServerEnv, project mocked, --retries=0)
started: first browser run after the review-sweep merges (69427b1..dd6ac5a)

## Eliminated

- hypothesis: the app fails to boot in five specs because of an application defect
  evidence: the only intercepted source request was /src/services/watchlist.ts, answered by the spec's '**/watchlist*' mock; with globs anchored under /api/ the app boots
  timestamp: 2026-12-04T18:28:00Z
- hypothesis: historical-markers showing 14 markers instead of 2 is a duplicate-marker bug
  evidence: the mock computed 'now - 5h' and 'now - 30h' afresh for each of the 7 day-chunk requests, so 7 x 2 different timestamps; a fill with a stable timestamp and range filtering gives exactly 2
  timestamp: 2026-12-04T18:40:00Z
- hypothesis: limit-order and amendment failures are order pipeline regressions
  evidence: recorded toasts show intentional behaviour ("Enter a valid price level for the BUY LIMIT order." without a quote; amendment waiting for an unmocked /confirms; "Order status unknown, reconciling…" for a 500). With quote and confirmations mocked all pass
  timestamp: 2026-12-04T18:42:00Z
- hypothesis: marker hover hit-testing is broken (stacked-markers)
  evidence: hovering the marker on the chart that owns it (1D) returns the execution; the test took coordinates from the 1D chart's API and offset them by the 5min chart's canvas, and relied on the 22:13Z fill being snapped onto a 5min 00:00 bar
  timestamp: 2026-12-04T18:35:00Z

## Evidence

- timestamp: 2026-12-04T18:15:00Z
  checked: base of the worktree, ports, shell environment, env files
  found: fast-forwarded to dd6ac5a; 3001 held by the user's app (untouched); 3021 free; no E2E_/ALLOW_LIVE vars in the shell; no .env* in the worktree
  implication: safe to run the mocked project against an own server without broker credentials
- timestamp: 2026-12-04T18:16:00Z
  checked: mocked specs for hard-coded URLs
  found: historical, multi-timeframe, missing-accepted-order, working-order-dedup and order-history-real did page.goto('http://localhost:3001'), ignoring baseURL
  implication: replaced by page.goto('/') BEFORE the first run (otherwise they would have driven the user's app)
- timestamp: 2026-12-04T18:23:00Z
  checked: full mocked run on 3021
  found: exactly the manager's result, 19 passed / 12 failed / 2 skipped, same 12 tests
  implication: deterministic reproduction
- timestamp: 2026-12-04T18:28:00Z
  checked: requests answered by spec mocks whose path starts with /src/
  found: /src/services/watchlist.ts answered with JSON (static import since bf1fccd; a dynamic one before); app root empty
  implication: common cause of the five group A failures
- timestamp: 2026-12-04T18:33:00Z
  checked: group A with anchored globs
  found: missing-accepted-order passes; comprehensive draws 3 of 4 fills (the 2020 one has no candle); multi-timeframe draws none (fill 4 days before the first candle); historical 14; working-order-dedup BUY 60
  implication: remaining expectations are older behaviour (7b63a10, chart-execution-markers.md Decisions), a mock artifact, and one application bug
- timestamp: 2026-12-04T18:50:00Z
  checked: the two tests the default run skips (USE_MOCKS gate), run with USE_MOCKS=true
  found: spamming double Ctrl sent 0 DELETEs instead of 1 because working orders were unmocked, so no snapshot was applied; with the mock exactly one DELETE
  implication: stale mock, close lock holds

## Resolution

root_cause: |
  Application (1): f817616 made every history record its own execution, so a fill reported as ACCEPTED and again as OPENED/CLOSED was counted twice (Order History size, netting, duplicate markers).
  Tests: over-broad route globs intercepting a source module; expectations of behaviour intentionally changed by 7b63a10 (markers), cbb6229 (quote required), fdd73c8 (5xx unknown), 3c936de/e73dd74 (confirmation required); a history mock with unstable timestamps; hover coordinates taken from the wrong chart.
fix: |
  src/store/tradeSync.ts: collapse reports of one fill (same deal, side, size, level; different status; within 5 s), within a read and across reads; the action stated by any of them applies. src/types/trade.ts: Execution.reports.
  Specs: anchored globs, goto relative to baseURL, quote and confirmation mocks, single-chart marker assertions (tests/e2e/chart-test-utils.ts).
  Recurrence guard: tests/unit/e2e-mock-globs.test.ts.
verification:
  target_test: { result: pass, note: "8 new unit cases red without the fix, green with it; working-order-dedup green" }
  mutation_check: { result: skipped, reason_if_skipped: "Stryker not installed; 8 hand-written mutants of the fix site were all killed by the driving tests" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: false, note: "additive; merging is the intended behaviour and has same-status / size / level / deal boundary tests" }
  adjacent_tests: { result: pass, suites_run: ["vitest 124 files / 2048 tests", "tsc --noEmit 0 errors"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, note: "reverted tradeSync.ts by file copy (shared stash stack not used): 8 unit fails and 'BUY 60'" }
  guardrail_verdict: accepted
  browser: "mocked project 33 passed / 2 skipped / 0 failed; with USE_MOCKS=true 35 passed, and 140/140 over --repeat-each=4"
verdicts:
  - "advanced-edge-cases:47 stale mock (no /confirms; amendment needs confirmation, e73dd74)"
  - "advanced-edge-cases:152 stale behaviour (5xx is an unknown outcome, fdd73c8); rejection path now uses 400, new test covers 500"
  - "comprehensive-markers:85 stale glob + stale count (a fill without a candle is not drawn, 7b63a10)"
  - "historical-markers:125 stale glob + mock with unstable timestamps"
  - "missing-accepted-order:4 stale glob"
  - "multi-timeframe-markers:127 stale glob + stale expectation (7b63a10)"
  - "order-lifecycle:105 stale mock (limit order needs a quote, cbb6229)"
  - "order-lifecycle:135 stale mock/wording (quote, confirmation, 'Order cancelled'; 3c936de, e73dd74)"
  - "stacked-markers:393/518/571 stale test (relied on snapping removed by 7b63a10; canvas of the other chart)"
  - "working-order-dedup:4 stale glob AND application bug (f817616)"
files_changed:
  - src/store/tradeSync.ts
  - src/types/trade.ts
  - src/store/useTradeStore.sync-integrity.test.ts
  - tests/unit/e2e-mock-globs.test.ts
  - tests/e2e/chart-test-utils.ts
  - tests/e2e/advanced-edge-cases.spec.ts
  - tests/e2e/comprehensive-markers.spec.ts
  - tests/e2e/concurrency-locks.spec.ts
  - tests/e2e/historical-markers.spec.ts
  - tests/e2e/missing-accepted-order.spec.ts
  - tests/e2e/multi-timeframe-markers.spec.ts
  - tests/e2e/order-history-real.spec.ts
  - tests/e2e/order-lifecycle.spec.ts
  - tests/e2e/stacked-markers.spec.ts
  - tests/e2e/working-order-dedup.spec.ts
