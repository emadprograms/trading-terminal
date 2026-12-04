---
status: investigating
trigger: "Order/close failures reported as success: (1) SAFETY 401 re-login with failed account restore replays orders on the DEFAULT account; (2) flatten/cancel actions never reject; (3) closes/amends treated as done on HTTP 200 without the confirmation; (4) 500/503 or 200 without dealReference on order POST reported as failure; (5) ghost check misses error.not-found.dealId; (6) 7 history requests every 10s; (7) TradeControls substring isExecuting + 6 tsc errors in tests"
created: 2026-12-04T11:20:00Z
updated: 2026-12-04T11:40:00Z
---

## Current Focus
<!-- OVERWRITE on each update - reflects NOW -->

bug_class: Bohrbug (all seven are deterministic given a mocked HTTP response); Phase 1.25 SBFL skipped (suite fully green, no failing test to rank)
known_pattern_candidate: none (no .planning/debug/knowledge-base.md; MemPalace not used)
hypothesis: |
  H1 client.ts performReauth swallows a failed account restore and publishes the default account; recoverFromUnauthorized then replays any method.
  H2 store close/cancel actions catch and resolve, so callers cannot see failure.
  H3 DELETE/PUT 200 is treated as final; the returned dealReference is never confirmed.
  H4 isOutcomeUnknownError omits 500/503; missing dealReference throws a plain Error.
  H5 isGhostCloseError matches "404"/"not found" only.
  H6 syncExecutions always fetches historyLookbackDays chunks.
  H7 TradeControls uses op.includes(ticker); two stale tests reference removed/never-narrowed types.
test: write failing tests per item against unmodified code (tdd_mode), then fix item by item, safety item first
expecting: each new test RED before its fix and GREEN after; existing close-safety/sync/session/confirmation guarantees stay green
next_action: write failing test src/services/client.account-replay.test.ts for H1 and run it against unmodified client.ts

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

## Resolution
<!-- OVERWRITE as understanding evolves -->

root_cause:
fix:
verification:
files_changed: []
