---
status: awaiting_human_verify
trigger: "Order/close failures reported as success: (1) SAFETY 401 re-login with failed account restore replays orders on the DEFAULT account; (2) flatten/cancel actions never reject; (3) closes/amends treated as done on HTTP 200 without the confirmation; (4) 500/503 or 200 without dealReference on order POST reported as failure; (5) ghost check misses error.not-found.dealId; (6) 7 history requests every 10s; (7) TradeControls substring isExecuting + 6 tsc errors in tests"
created: 2026-12-04T11:20:00Z
updated: 2026-12-04T13:30:00Z
---

## Current Focus
<!-- OVERWRITE on each update - reflects NOW -->

bug_class: Bohrbug (all seven are deterministic given a mocked HTTP response); Phase 1.25 SBFL skipped (suite fully green, no failing test to rank)
known_pattern_candidate: none (no .planning/debug/knowledge-base.md; MemPalace not used)
hypothesis: H1-H7 confirmed (see Resolution.root_cause)
next_action: human verification on the DEMO account (steps under Resolution.human_verification); after confirmation run archive_session (move to resolved/, append knowledge base)

tdd_checkpoint:
  mode: "tdd_mode true; orchestrator asked not to block, so RED and GREEN ran in the same run for every item"
  status: green

reasoning_checkpoint:
  note: "Recorded AFTER the fixes, not before them as the protocol requires (no block was written before item 1's fix, nor before the later ones). What did precede each fix: the code-reading evidence below and a failing test."
  hypothesis: "Outcomes are misreported, and orders can reach the wrong account, because the client treats 'the call returned' as 'the broker did it' and 'the call failed' as 'nothing happened'."
  confirming_evidence:
    - "performReauth only console.warn'ed a failed account restore; recoverFromUnauthorized replayed every method"
    - "store close/cancel actions caught and resolved; DELETE/PUT dealReference was never confirmed"
    - "new tests failed against the unfixed code, item by item (counts in Evidence), and fail again with the base sources restored"
  falsification_test: "The driving tests passing against the unfixed sources would have disproved it; 167 of them fail there."
  fix_rationale: "Success now needs positive proof (confirmed account, ACCEPTED confirmation, broker list); anything else is refused, rejected or reported unknown and reconciled by reads only."
  blind_spots:
    - "No call to the real broker and no browser run: confirmation payload shapes, whether the stream delivers close confirmations and whether p_ dealReferences are reused per position come from existing code and mocks"
    - "An account switch whose PUT already succeeded server-side but is not yet published to the session store is invisible to the client-side account checks"
    - "The counter-order block lives in memory and does not survive a reload"
  candidate_causes:
    - "code: swallowed errors, confirmation never read, method-agnostic replay, too-narrow status and text classification, substring match, full-range poll"
    - "config: 10s poll combined with the 7 day default look-back"
    - "environment: session expiry, 5xx / timeouts from broker or proxy, rate limiting"
    - "data: Capital's hyphenated error.not-found.dealId; confirmations carrying dealStatus REJECTED after HTTP 200"
  and_gate: "yes for #1 (session expiry AND failed restore AND method-agnostic replay) and #3 (broker rejects after 200 AND the confirmation is ignored): each contributing code condition is fixed. no for the others."

## Symptoms
<!-- Written during gathering, then IMMUTABLE -->

expected: |
  - After a 401, a non-GET request is only replayed when the intended account is confirmed active; otherwise an error is surfaced and the UI shows the really active account.
  - Close/cancel/amend success is only reported once the broker confirmation says ACCEPTED; failures reject or toast clearly and say what is still open; REJECTED keeps/restores local state; unknown outcomes say so and reconcile; no automatic follow-up orders.
  - 500/503 and 200-without-dealReference on order POSTs are unknown outcomes.
  - error.not-found.dealId is recognised.
  - Activity history: full range once per session/account, then latest day, slower full refresh.
  - US500 activity does not disable US5000; tsc shows no errors in useTradeStore.test.ts / market.test.ts.
actual: |
  - Re-login with failed account restore retries the original order on the default account.
  - TradeLog toast.promise always says "submitted"; batch failures only console.error.
  - REJECTED closes/amends (e.g. market closed) are shown as done.
  - 500/503 / missing dealReference shown as plain failure.
  - Ghost check misses Capital's hyphenated code.
  - 7 history requests every 10s (likely 429).
  - Substring ticker match; 6 pre-existing tsc errors.
errors: none thrown; behavioural
reproduction: mocked HTTP responses in vitest
started: present on fix/code-review-sweep @ 667ed5f

## Eliminated
<!-- APPEND only -->

- hypothesis: the "setSelectedAccountId is not a function" console output in the full run is caused by the item 1 change
  evidence: it is already present in the baseline run on 667ed5f
  timestamp: 2026-12-04T11:50:00Z

- hypothesis: existing tests that failed after confirmation tracking were regressions
  evidence: they mocked a successful DELETE/PUT without any confirmation, or asserted that a failed action resolves (the behaviour being fixed); they pass once the mocks include the confirmation
  timestamp: 2026-12-04T12:50:00Z

- hypothesis: reading only the latest day loses EXIT classification for positions opened earlier
  evidence: useTradeStore.historyPolling.test.ts "keeps older fills and still recognises their exits" (stored ENTRY executions supply the side)
  timestamp: 2026-12-04T13:05:00Z

## Evidence
<!-- APPEND only -->

- timestamp: 2026-12-04T11:17:00Z
  checked: baseline gates on 667ed5f (worktree fast-forwarded from 69427b1)
  found: vitest 95 files / 677 tests green; tsc --noEmit 10 errors (3 style jsx, 1 OrderHistory, 4 market.test.ts, 2 useTradeStore.test.ts)
  implication: matches the brief

- timestamp: 2026-12-04T11:20:00Z
  checked: src/services/client.ts performReauth / recoverFromUnauthorized
  found: |
    switchSessionAccount failure is only console.warn'ed; tokens are published with accountId = session.currentAccountId (default),
    or, when that is null, setSession keeps the OLD selectedAccountId (UI claims an account that is not confirmed).
    recoverFromUnauthorized then ky.retry()s every method, including POST/PUT/DELETE order calls. A switch PUT that times out
    may have succeeded server-side, so "default account" is not even certain.
  implication: H1 confirmed by reading; needs RED test

- timestamp: 2026-12-04T11:25:00Z
  checked: useTradeStore flattenPosition / flattenSymbol / flattenAll / cancelWorkingOrder / cancelAllWorkingOrders / closeDealTracked / updatePosition*; TradeLog; callers (useKeyboardShortcuts `void store.x()`, ChartUnit and useTradeManager call without catch)
  found: |
    all catch and resolve; flattenAll/Symbol and cancelAll only console.error per leg; a generation change mid-batch skips the rest
    silently and a single close that straddles a reset returns 'closed'. DELETE/PUT dealReference is never confirmed.
    Any fix that makes these reject must keep fire-and-forget callers free of unhandled rejections (those files are not mine to edit).
  implication: H2, H3 confirmed by reading

- timestamp: 2026-12-04T11:28:00Z
  checked: closePositionOnce interplay with a refused replay
  found: |
    if a 401'd DELETE is simply not replayed, closePositionOnce would re-verify via GET on the NEW account, not find the deal and
    report "already closed". A 401 must therefore end the close immediately (no re-verification, no counter-order).
  implication: H1 fix must also touch trade.ts

- timestamp: 2026-12-04T11:30:00Z
  checked: isOutcomeUnknownError, tradeApi.placeMarketOrder/placeLimitOrder, fetchTradeApi
  found: OUTCOME_UNKNOWN_STATUSES = {408,502,504}; missing dealReference throws plain Error; response.text() outside try so a body-read abort after 200 is a "definite failure"
  implication: H4 confirmed (plus the body-read variant)

- timestamp: 2026-12-04T11:32:00Z
  checked: isGhostCloseError; useSession.ts 10s interval; syncExecutions; TradeControls.tsx
  found: ghost check = includes('404') || includes('not found'); interval calls syncExecutions() = historyLookbackDays(7) chunk requests; TradeControls isExecuting = ops.some(op => op.includes(ticker))
  implication: H5, H6, H7 confirmed by reading

- timestamp: 2026-12-04T13:15:00Z
  checked: RED runs, each before its fix
  found: |
    #1 client.account-replay 16 failed | 2 passed (18); session-lifecycle.switch 2 failed | 2 passed
    #4 unknownOutcome 20 failed | 22 passed
    #5 notFound 13 failed | 4 passed
    #2 actionReports 37 failed | 5 passed; TradeLog.reporting 8 failed of 8
    #3 dealConfirmation 50 failed | 6 passed (56); later additions each red first (stream message buffering, slow poll)
    #6 historyPolling 6 failed | 3 passed (9)
    #7 TradeControls 6 failed | 6 passed (12); the 6 tsc errors
  implication: all seven reproduced

- timestamp: 2026-12-04T13:16:00Z
  checked: review of the #3 fix against "a close must never open a reverse position"
  found: |
    keeping an unconfirmed position on screen allows a retry; a refused retry DELETE would then arm the counter-order while the
    first close may still execute. Separately, an account switch between the DELETE and the counter-order would send that order
    to the other account (pre-existing, narrow). 7 tests red (66 in the two files).
  implication: both closed in commit 7c6a002

## Resolution
<!-- OVERWRITE as understanding evolves -->

root_cause: |
  (1) failed account restore swallowed after re-login AND every method replayed AND an unconfirmed account published;
  (2) store close/cancel/amend actions caught their errors and resolved;
  (3) DELETE/PUT HTTP 200 taken as the broker's verdict, the confirmation never read;
  (4) only 408/502/504 and thrown network errors classed as unknown; missing dealReference and unreadable success as failure;
  (5) not-found recognised by loose text that misses error.not-found.dealId;
  (6) every poll read one history request per look-back day;
  (7) substring match on operation keys; tests referencing a removed store flag and a variable narrowed to never.

fix: |
  b0d56fd #1 client.ts: intended account captured per request; non-GET replayed only if it is confirmed active; after re-login the really active account is read and published (session cleared if unreadable); a lost account-switch answer is verified; a 401 DELETE ends the close.
  fdd73c8 #4 any 5xx, 408, no response, unreadable success or missing dealReference is "unknown outcome", also for the counter-order (never re-sent for 5 min).
  a975e8d #5 error.not-found.dealId recognised; only a real 404 or that code clears a position.
  3c936de #2 actions resolve with a report or reject with TradeActionError naming what is still open; per-leg results; ignored promises are pre-handled.
  e73dd74 #3 close/cancel/amend references followed to ACCEPTED / REJECTED / PARTIAL / unknown (dealTracker.ts + evaluateDealAction).
  7c6a002 no counter-order after an unsettled close, nor once the account/environment changed.
  385cf06 a poll answering after the wait ended is reported as a late verdict.
  5f2c984 #6 full history once per session/account, then latest day; full refresh every 5 min, 60s back-off.
  dad05c4 #7 exact operation keys; 6 tsc errors fixed.

decisions:
  - A non-GET is not replayed when the intended account is unknown either; a GET is not replayed on a different account.
  - A close/cancel/amend waits up to 8s for its verdict (polls at 0, 0.3, 1, 2.5, 5.5s); late verdicts are still accepted from the stream for 60s.
  - Unconfirmed close whose position a successful read no longer lists counts as closed, without a local EXIT (history supplies it).
  - Unconfirmed cancel whose order is no longer listed is removed and reported as "may have filled", and is not shielded from later snapshots.
  - Any unsettled close blocks the counter-order for that deal for 5 minutes; the DELETE itself may be retried.
  - SL/TP changes of one position are serialised; a queued one is dropped if the previous one is unconfirmed.
  - No follow-up order is ever sent automatically; a half close whose leg is not confirmed sends no trim.

existing_tests_changed:
  - client.integration (session names its account; login returns currentAccountId)
  - trade-logic, risk, audit, closeSafety, integration (mocks include an ACCEPTED confirmation)
  - trade-logic and integration (failing actions now asserted with rejects; 500 moved from definite to unknown, 503 added)
  - TradeLog (handlers pass notify:false); sync-integrity (reset helper also clears history coverage)
  - useTradeStore.test (removed isExecuting flag replaced by execution lock assertions); market.test (typing); TradeControls (fixture uses a real lock key)

verification:
  target_test: { result: pass }
  mutation_check: { result: skipped, reason_if_skipped: "Stryker not configured; substitute: 16 hand-seeded mutants at the fix sites, all killed by the driving tests, sources restored" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true }
  adjacent_tests: { result: pass, suites_run: ["full vitest gate: 104 files / 885 tests, no unhandled errors (baseline 95 / 677)"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, detail: "8 fixed sources restored to 667ed5f: 10 of 10 driving files failed (167 failed | 43 passed); restored: gate green. 385cf06 came after and had its own red then green." }
  guardrail_verdict: accepted
  other: "tsc 10 -> 4 (AccountHeader, AccountSelector, EnvToggle, OrderHistory: owned by concurrent work); vite build succeeds; real broker never called"

oracle_type: specified (required behaviour from the brief) with mocked broker responses

human_verification:
  - On DEMO, close a position while the market is closed: expect a rejection toast with the reason, position stays, no new order.
  - On DEMO, close, cancel and move SL then TP while the market is open: expect success only after confirmation; check the Network tab that /confirms/{ref} answers for the returned reference with that action's verdict (also on a second action on the same position).
  - Leave the app open for 10 minutes: expect one history/activity request per 10s and a full range every 5 minutes.

residual_risks:
  - If the broker reuses one p_ dealReference per position, GET /confirms might answer with an earlier action's verdict (unverified).
  - Chart SL/TP lines keep the old level until ACCEPTED; a second change of the same level meanwhile is refused; flatten locks disable the symbol's order buttons for the wait.
  - Client-side account checks cannot see a switch that succeeded server-side but is not yet published.
  - The counter-order block is in memory only.

noticed_not_fixed:
  - AccountSelector adopts the preferred account when none is selected without switching the session (owned by concurrent work).
  - closePositionOnce treats any HTTP 404, including a missing proxy route, as already closed.
  - A 429 on DELETE counts as a definite rejection and can lead to the counter-order.
  - With hedging enabled a counter-order opens an opposite position instead of netting (now reported as unknown, not closed).
  - findBufferedConfirmation could attribute a stream REJECTED for a close, arriving before the DELETE answer, to an unknown-outcome order of the same epic/side/size.
  - recordExitExecution de-duplicates by dealId, so a close after a partial close gets no local EXIT marker until history arrives.
  - api/session.ts logs the login identifier server-side (owned by concurrent work).

prevention_draft:
  why_not_caught: "Tests mocked successful transport and asserted the happy path; some encoded the faulty contract (500 definite, failed batch resolves)."
  recurrence_guard: "client.account-replay.test.ts, session-lifecycle.switch.test.ts, useTradeStore.{unknownOutcome,notFound,actionReports,dealConfirmation,historyPolling}.test.ts, TradeLog.reporting.test.tsx, trade.closeOwner.test.ts, TradeControls.test.tsx"

files_changed:
  - src/services/client.ts
  - src/services/trade.ts
  - src/services/tradeError.ts
  - src/services/counterOrderGuard.ts
  - src/lib/session-lifecycle.ts
  - src/store/useTradeStore.ts
  - src/store/tradeActions.ts
  - src/store/dealTracker.ts
  - src/store/orderConfirmation.ts
  - src/store/tradeSync.ts
  - src/components/TradeLog.tsx
  - src/components/TradeControls.tsx
  - tests (see existing_tests_changed and prevention_draft; plus market.test.ts)
