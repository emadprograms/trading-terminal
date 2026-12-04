---
status: awaiting_human_verify
trigger: "A bare `npx playwright test` is dangerous: it logs in to LIVE, trades on the real DEMO account, flattens every position in cleanup, logs API key and session tokens, and retries twice."
created: 2026-12-04T00:00:00Z
updated: 2026-12-04T00:00:00Z
---

## Current Focus
<!-- OVERWRITE on each update - reflects NOW -->

bug_class: Bohrbug (static configuration/test-code defect)
hypothesis: confirmed - see Resolution.root_cause
test: listing with and without opt-ins, unit tests, offline browser smoke check of the guard
expecting: default run lists only mocked specs; unmocked broker traffic is blocked
next_action: user runs the default suite once and reports mocked specs that now fail for lack of a mock; manager updates tests/e2e/README.md

reasoning_checkpoint:
  hypothesis: "A bare run is dangerous because playwright.config.ts matches every spec in one project with retries 2 and no opt-in, specs reach the broker with nothing between them and the network when a mock is missing, and broker specs clean up and log indiscriminately"
  confirming_evidence:
    - "Listing with the original config: 53 tests in 33 files, including live-account, live-api, critical-path, double-alt"
    - "Spec sources: no mocks or mismatched mock paths in several; none mocks the broker WebSocket; watchlist-sync forwards unhandled methods with route.continue()"
    - "live-api afterEach iterates all positions and working orders and deletes each; headers object with key and tokens is passed to console.log"
  falsification_test: "If the default listing with the new config still contained a broker spec, or an unmocked POST in a guarded browser context left the browser, the fix would be wrong"
  fix_rationale: "Deny-by-default spec lists plus shell-only opt-ins remove broker specs from the default run; a context-level block makes a missing mock fail locally; cleanup acts only on deal ids opened by this run's own requests; all secret-bearing output is redacted"
  blind_spots: "No Playwright test was executed, so whether each mocked spec still passes is unknown; the confirm shape used by cleanup (affectedDeals status OPENED) is taken from the app's own handling, not observed from the broker"
  candidate_causes:
    - "config: single catch-all project, retries 2, opt-ins absent, env file loaded into the run"
    - "code: specs with missing/mismatched mocks, flatten-all cleanup, header and frame logging"
    - "environment: a reused dev server may hold real credentials, so an unmocked request from a spec becomes an authenticated broker call"
  and_gate: "yes - a write needs both a spec that runs by default and an unblocked path to the broker; both are closed independently"

## Symptoms
<!-- Written during gathering, then IMMUTABLE -->

expected: A default run includes no spec that can write to a real broker or touch LIVE; real-broker specs need explicit opt-in; no secrets logged; cleanup only removes what the run created
actual: A bare `npx playwright test` runs the LIVE login spec, real-DEMO trading specs, unmocked specs, with retries 2; live-api afterEach closes every position and working order and prints headers with API key and session tokens
errors: none (safety defect)
reproduction: npx playwright test --list (listing only; never execute)
started: always (since specs were added under a single catch-all config)

## Eliminated
<!-- APPEND only - prevents re-investigating -->

## Evidence
<!-- APPEND only - facts discovered -->

- timestamp: 2026-12-04
  checked: playwright.config.ts
  found: testDir './tests', testMatch ['**/*.spec.ts','**/stress-test.ts'], retries 2, single chromium project, dotenv loads .env.local
  implication: all 33 spec files (including tests/live) run by default and are retried twice
- timestamp: 2026-12-04
  checked: all 33 spec files
  found: LIVE - tests/live/live-account.spec.ts (direct LIVE login, forwards every /api request and method to LIVE). Real DEMO on purpose - live-api, test-history, chart-latency, market-data-resilience, market-data-stitching, one-day-chart, one-min-chart-missing-data, stress-test.ts. No mocks at all - critical-path (clicks Buy), double-alt (presses Alt), browser-logs, regression/sync/propagation, regression/viewport/visual, order-history-sidebar. No session mock, so real auto-login - alerts, chart-alerts, order-history-real (their history mock path does not match the app's /api/order/v1/history/activity). Partial mocks - order-lifecycle, concurrency-locks, advanced-edge-cases (accounts mock misses /api/accounts/v1/accounts), state-resilience, order-rejections, watchlist-bug (misses /api/watchlist/<id>), watchlist-sync (route.continue() for unhandled methods)
  implication: no spec mocks the broker WebSocket; several can reach the real DEMO account
- timestamp: 2026-12-04
  checked: secret logging in specs
  found: live-api.spec.ts logs full proxied headers (API key, CST, security token) on POST positions; market-data-stitching Test 4 logs sent WebSocket frames, which carry cst and securityToken; Playwright APIRequestContext errors include request headers in their call log (api-proxy.ts and live-api.spec.ts print error.message; live-account and test-history let them surface)
  implication: redaction is needed in more places than the reported one
- timestamp: 2026-12-04
  checked: tests/e2e/api-cleanup.ts
  found: flatten-all helper (DELETE on the positions and workingorders collections), imported by two mocked specs, called by none
  implication: removed rather than kept as a trap
- timestamp: 2026-12-04
  checked: installed Playwright 1.60 runner
  found: list mode runs only load and report tasks (no webServer, no global setup); a file-level test.skip(true) is a static skip so hooks do not run; page.request is context.request
  implication: --list is a safe verification; the spec-level gate is effective defense in depth
- timestamp: 2026-12-04
  checked: offline browser smoke script (library only, dead proxy and no DNS, no app, no server, not a test run)
  found: unmocked POST/DELETE/GET /api and direct broker REST answered 403 locally; spec page.route mock wins; route.fallback reaches the guard; broker WebSocket opens with nothing behind it; page.request.post refused; GET /api/config passed through
  implication: the guard behaves as designed in a real browser context
- timestamp: 2026-12-04
  checked: base moved during the work (474fc43 -> ebfee88 -> f28ec77)
  found: fast-forwarded to f28ec77 before final gates; no overlap with these changes
  implication: final gates ran on the current base

## Resolution
<!-- OVERWRITE as understanding evolves -->

root_cause: playwright.config.ts ran every spec in one project with retries 2 and no opt-in; nothing blocked broker traffic a spec failed to mock; live-api cleanup deleted everything on the account; headers, frames and request-error call logs carrying secrets were printed
fix: deny-by-default project lists with shell-only opt-ins (E2E_ALLOW_DEMO_BROKER=true; E2E_ALLOW_LIVE_ACCOUNT=i-accept-real-money-risk plus ALLOW_LIVE_TRADING=true), spec-level skips, retries 0 and no trace/video on broker projects; mocked-test fixture blocks unmocked /api and broker REST/WebSocket and refuses request/page.request; Playwright-started dev server gets no LIVE and, without the DEMO opt-in, no credentials; run-deals cleanup limited to deals opened by this run; redaction helper; LIVE spec made read-only; unused flatten-all helper deleted
verification:
  target_test: { result: pass, note: "listing - default 33 tests/19 files, all mocked; DEMO opt-in 52/32; LIVE opt-in 34/20; both 53/33; named broker specs without opt-in give No tests found plus the opt-in notice. Unit tests in tests/unit/e2e-*.test.ts pass" }
  mutation_check: { result: skipped, reason_if_skipped: "Stryker not configured" }
  no_op_deletion: { result: flagged, deletion_justified_by_rca: true, note: "api-cleanup.ts (unused flatten-all) and the flatten-all afterEach are removed on purpose" }
  adjacent_tests: { result: pass, suites_run: ["vitest 123 files / 1995 tests", "tsc --noEmit -p . zero errors"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, note: "original config lists 53 tests in 33 files; new config 33 in 19" }
  guardrail_verdict: accepted
  not_verified: "No Playwright test executed (by instruction). alerts, chart-alerts, order-history-real and order-history-sidebar relied on a real auto-login before and may now need a mock"
files_changed:
  - playwright.config.ts
  - tests/helpers/e2e-gating.ts
  - tests/helpers/e2e-network-guard.ts
  - tests/helpers/redact.ts
  - tests/helpers/run-deals.ts
  - tests/e2e/mocked-test.ts
  - tests/e2e/api-cleanup.ts (deleted)
  - tests/e2e/api-proxy.ts
  - tests/e2e/*.spec.ts, tests/e2e/stress-test.ts, tests/live/live-account.spec.ts, tests/regression/**/*.spec.ts
  - tests/unit/e2e-gating.test.ts
  - tests/unit/e2e-network-guard.test.ts
  - tests/unit/e2e-run-deals.test.ts
