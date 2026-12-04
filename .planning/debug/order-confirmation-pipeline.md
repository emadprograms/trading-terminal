---
status: awaiting_human_verify
trigger: "Reviewer-verified defects in useTradeStore.ts / client.ts: (10) HIGH buffered confirmation path skips checks (MARKET check, REJECTED toast, slippage/SL-risk), not idempotent, ACCEPTED working orders treated as fills, suspected phantom opposite position on reducing MARKET orders; (13) MEDIUM 10s ky timeout turns slow-but-successful order POSTs into 'Placement Failed'; (16) MEDIUM working-order type silently flipped from quote (and every BUY becomes STOP with no quote); suspicious GSL with SL=0 sends guaranteedStop:true with no stop."
created: 2026-12-04T00:00:00Z
updated: 2026-12-04T00:00:00Z
---

## Current Focus

hypothesis: |
  H10: two divergent confirmation code paths (addPendingOrder buffered branch vs handleConfirmation registered branch) -> buffered path lacks MARKET/working distinction, REJECTED toast, slippage/SL checks; neither path is idempotent nor reduce-aware; ACCEPTED is used for both "filled" and "working".
  H13: ky default timeout (10s) + retry 0 aborts the client wait but not the broker's execution; placeOrder rethrows every error as a failure.
  H16: placeOrder recomputes LIMIT/STOP from the quote (lines ~127-138) and uses 0 as the quote when absent.
  HGSL: placeOrder forwards guaranteedStop:true regardless of whether any stop exists (~84-88).
test: 23 failing vitest cases (RED) across 3 new test files -> GREEN; plus boundary/mutation hardening tests
expecting: (met) all green; full suite green; tsc unchanged at 19
next_action: human verification in the real app against Capital.com demo (see checkpoint in final report); then archive + knowledge-base entry
reasoning_checkpoint:
  hypothesis: "Confirmation handling was implemented twice (buffered branch in addPendingOrder, registered branch in handleConfirmation) with divergent rules, and ACCEPTED meant both 'filled' and 'working'; placeOrder treated every transport error as failure under a 10s ky timeout, overrode the user's working-order type from the quote, and forwarded guaranteedStop without a stop."
  confirming_evidence:
    - "Code reading of both branches (Evidence 06:05) and the RED run: LIMIT confirmation via buffer -> position wo-1; buffered REJECTED -> no toast; reason undefined for slippage/SL on buffered path"
    - "RED: SELL fill against open BUY -> positions ['pos-long','deal-sell']; duplicate -> 2 toasts; closed position resurrected"
    - "RED: ky POST settled (aborted) at 10.5s; placeOrder rejected with raw 'Request timed out'"
    - "RED: BUY STOP 100 with ask 105 resolved 'o_working' (sent as LIMIT); no quote -> sent; GSL without stop -> sent"
  falsification_test: "If a single shared applyConfirmation + WORKING status + validation did not make the 24 RED cases pass, or reverting the source made them pass, the hypothesis would be wrong. Revert-and-reconfirm: 24 fail on revert, 31/31 pass on reapply."
  fix_rationale: "One evaluateConfirmation() is called from every entry point (buffered, registered, watchdog), so the rules cannot diverge again; idempotency is enforced at that single choke point; WORKING separates resting from filled; client timeout is chosen per method; transport errors map to UNKNOWN + reconcile; working-order type is validated, never rewritten."
  blind_spots: "Real Capital.com payload shapes for affectedDeals statuses on netting fills and whether workingOrderData carries dealReference are unverified (handled both ways); position dealId preference (top-level dealId vs affectedDeals[OPENED].dealId) left as before; no live/E2E run (dev server on 3001 off-limits)."
  candidate_causes:
    - "code: divergent duplicated confirmation logic; overloaded ACCEPTED status; quote-based type rewrite; missing GSL precondition"
    - "config: ky default 10s timeout + retry 0 applied to non-idempotent POSTs"
    - "environment: WS confirmation racing the HTTP response (ordering) and duplicated WS frames"
  and_gate: "yes for #10 - the phantom-position symptom needs BOTH the WS-before-HTTP ordering (environment) AND the missing MARKET check in the buffered branch (code); for #13 needs latency > 10s (environment) AND the 10s/rethrow policy (config+code). Root cause recorded as a set."
bug_class: Bohrbug (deterministic logic divergence between two code paths; timeout is deterministic given latency > 10s)
known_pattern_candidate: none (no knowledge-base.md present; MemPalace not used)
tdd_checkpoint:
  test_file: "src/store/useTradeStore.confirmation.test.ts, src/store/useTradeStore.placeOrder.test.ts, src/services/client.timeout.test.ts"
  test_name: "23 cases (see Evidence)"
  status: "green (31/31 new pipeline tests; red evidence below kept for the record)"
  failure_output: "Tests 23 failed | 8 passed (31) -- e.g. 'expected [ { dealId: wo-1 } ] to have a length of +0 but got 1' (LIMIT confirmation became a position); 'expected ACCEPTED to be WORKING'; 'promise resolved o_working instead of rejecting' (BUY STOP flipped); 'got Request timed out: POST' (timeout reported as failure); 'expected true to be false' (POST aborted at 10s)"

## Symptoms

expected: |
  - A confirmation is processed identically whether it arrives before (buffered) or after (registered) the HTTP response: MARKET-only position creation, REJECTED toast, slippage + SL-risk checks; duplicates are no-ops.
  - ACCEPTED LIMIT/STOP confirmations mean "working", not "filled": order stays in Working Orders, keeps its chart line, stays cancellable; no position is created.
  - ACCEPTED MARKET orders that reduce/net an existing position do not create a phantom opposite position.
  - A slow order POST (>10s) is not reported as failed; timeouts/network errors are an UNKNOWN outcome that triggers reconciliation and says "Order status unknown, reconciling…".
  - An explicit LIMIT/STOP choice is never silently changed; contradictory type or no quote -> clear rejection.
  - GSL checked with no stop -> clear rejection (Capital.com requires a stop when guaranteedStop=true).
actual: |
  - addPendingOrder buffered path (useTradeStore.ts ~994-1032) adds a position for ANY ACCEPTED confirmation (incl. LIMIT/STOP whose level is the order level), no REJECTED toast, no slippage/SL-risk checks.
  - handleConfirmation (~1164-1217) marks LIMIT/STOP orders ACCEPTED (moves them out of Working Orders / chart) and adds a position for any ACCEPTED MARKET confirmation, even an opposite-direction (reducing) one.
  - client.ts uses ky default timeout 10s, retry 0; placeOrder rethrows -> callers toast "Placement Failed".
  - placeOrder (~121-138) recomputes LIMIT/STOP from quote, overriding the user; currentAsk=0 when no quote -> every BUY becomes STOP.
  - placeOrder (~84-88) forwards guaranteedStop:true even when no stop distance/level.
errors: "Placement Failed" toast on slow POST; phantom positions; silent order type flip
reproduction: see Evidence (vitest reproductions)
started: present in current main (69427b1)

## Eliminated

## Evidence

- timestamp: 2026-12-04T06:01Z
  checked: baseline gates on 69427b1
  found: vitest 54 files / 194 tests green; tsc 19 errors (AccountHeader/AccountSelector/EnvToggle jsx style, OrderHistory currentMarket, useTradeManager NodeJS/Coordinate, client.ts `process` x4, market.test.ts never x4, useTradeStore.test.ts isExecuting x2)
  implication: gates match the brief

- timestamp: 2026-12-04T06:05Z
  checked: useTradeStore.ts addPendingOrder buffered branch (994-1032) vs handleConfirmation (1164-1217)
  found: buffered branch adds a position for ANY ACCEPTED confirmation with dealId+entryPrice (no `order.type === 'MARKET'` check), no toast at all, no slippage/SL-risk computation. Registered branch has these, but marks LIMIT/STOP ACCEPTED (TradeLog pendingList / useTradeManager / cancelAllWorkingOrders all filter `status === 'PENDING'`, so the working order vanishes from Working Orders + chart and from Cancel All). Registered branch adds a position for any ACCEPTED MARKET order, ignoring direction vs existing positions and `affectedDeals`.
  implication: H10 confirmed by reading; reviewer's "suspicious" phantom-opposite-position item is real.

- timestamp: 2026-12-04T06:06Z
  checked: idempotency
  found: neither path dedupes: handleConfirmation re-processes an already ACCEPTED order (toast again, addPosition again); a duplicate after the user closed the position resurrects it (addPosition after removePosition). addPendingOrder on an existing ref resets status to PENDING and restarts the watchdog.
  implication: duplicate WS confirmations (known WS duplication bug) cause double toasts/phantom positions.

- timestamp: 2026-12-04T06:07Z
  checked: flatten path for a fake position created from a working-order confirmation
  found: trade.ts closePosition: DELETE positions/{workingOrderId} fails -> fallback POSTs an opposite MARKET order of the same size -> opens a real reverse position.
  implication: severity HIGH confirmed.

- timestamp: 2026-12-04T06:08Z
  checked: client.ts + ky 2.0.2 internals (core/Ky.js, utils/timeout.js)
  found: ky.create without `timeout` -> 10_000ms default, `retry: 0`; on timeout ky aborts the fetch and throws TimeoutError("Request timed out: POST <url>"); trade.ts fetchTradeApi rewraps as `new Error(sanitizeErrorMessage(e))` (class lost, message kept with URL redacted). placeOrder rethrows; TradeControls/useKeyboardShortcuts toast.promise -> err.message / 'Placement Failed'. ky `init` hooks receive the merged options (incl. method) before the Ky constructor applies the 10s default, so a per-method timeout can be set there; normalized options in beforeRequest are frozen and exclude timeout.
  implication: H13 confirmed; fix possible entirely in client.ts.

- timestamp: 2026-12-04T06:09Z
  checked: placeOrder 120-138
  found: `correctedType = requestedLevel > currentAsk ? 'STOP' : 'LIMIT'` (BUY) / `< currentBid ? 'STOP' : 'LIMIT'` (SELL) unconditionally replaces the user's type; `currentAsk = ofr || price?.ask || 0` so with no quote every BUY with level > 0 becomes STOP; every SELL becomes LIMIT.
  implication: H16 confirmed.

- timestamp: 2026-12-04T06:10Z
  checked: placeOrder 84-88 GSL handling; Capital.com docs: guaranteedStop=true requires stopLevel/stopDistance/stopAmount
  found: `if (params.guaranteedStop) finalParams.guaranteedStop = true` with no check that a stop exists; with stopDistance 0/undefined no stopLevel is computed. Existing test useTradeStore.risk.test.ts 'should include guaranteedStop: true in placeOrder' encodes exactly this (GSL true, no stop).
  implication: HGSL confirmed (broker-side rejection with cryptic message).

- timestamp: 2026-12-04T06:15Z
  checked: RED run of new tests
  found: 23 failed / 8 passed (31). Failures map 1:1 to the defects: LIMIT confirmation -> position; buffered REJECTED -> no toast; buffered slippage/SL reason undefined; STOP -> ACCEPTED not WORKING; cancelAll ignores it; sync duplicates (2 entries) / never drops WORKING; duplicate -> 2 toasts; closed position resurrected; SELL against open BUY -> ['pos-long','deal-sell']; affectedDeals PARTIALLY_CLOSED ignored; BUY STOP below ask / no quote / SELL LIMIT below bid all sent; GSL without stop sent; timeout rejects with raw 'Request timed out'; POST aborted at 10s; no isOutcomeUnknownError/ORDER_REQUEST_TIMEOUT_MS.
  implication: all defects reproduced deterministically -> Bohrbugs; proceed to fix.

- timestamp: 2026-12-04T06:16Z
  checked: syncPositions interplay with a new WORKING status (cannot be avoided)
  found: syncPositions keys API working orders by `data.dealReference || data.dealId` (Capital's workingOrderData has dealId, apparently no dealReference) and only cleans up `status === 'PENDING'` entries. A WORKING order keyed by its dealReference would (a) get a PENDING duplicate keyed by dealId and (b) never be removed when filled/cancelled elsewhere.
  implication: a one-line hook in syncPositions (call reconcileWorkingOrders after the stale-cleanup loop) is required for WORKING to be correct. Only cross-lane edit; documented for the merge.

- timestamp: 2026-12-04T06:40Z
  checked: GREEN + guardrail
  found: new tests 31/31 then 51 total new cases green; full suite 58 files / 245 tests green; tsc 19 errors, identical set to baseline. Revert source -> 24/31 fail; reapply -> 31/31 pass. Manual mutation run (Stryker not installed): 24/24 mutants at fix sites killed. Mutation run left no mutant applied (grep for mutant strings empty; cmp vs pre-mutation backup identical for all 5 source files).
  implication: fix accepted by guardrail; awaiting human verification against Capital.com demo.

## Decisions (made without blocking, per brief)

- WORKING status added to OrderStatus. PENDING = awaiting confirmation; WORKING = LIMIT/STOP resting at the broker; ACCEPTED = MARKET filled. Consumers updated: TradeLog (Working Orders list includes WORKING, history excludes it), useTradeManager (chart lines for PENDING|WORKING), cancelAllWorkingOrders. Watchdog/rehydrate only poll PENDING (unchanged), so WORKING is never polled.
- Single cross-lane edit: ONE line in syncPositions (after the stale-PENDING cleanup loop): `reconcileWorkingOrders(updatedPending, rawOrders, now);`. Without it a WORKING order would get a PENDING duplicate keyed by dealId and would never be removed when filled/cancelled. If the sync owner rewrites syncPositions, they must keep a call to reconcileWorkingOrders (or equivalent: match by dealId/workingOrderId and drop WORKING orders absent from /workingorders after 5s).
- Reduce/net detection: affectedDeals with PARTIALLY_CLOSED/FULLY_CLOSED/CLOSED/DELETED, or Capital position `status` CLOSED/... on an ACCEPTED deal -> no optimistic position, immediate syncPositions. Without affectedDeals: an existing opposite-direction position on the same epic -> skip optimistic add and let sync decide (correct for netting and hedging accounts; at worst the position shows up on the sync).
- Position dealId preference (top-level dealId, falling back to affectedDeals[0]) left unchanged: unverified which one Capital.com uses for /positions; sync corrects it.
- Idempotency: applyConfirmation ignores a confirmation when the order is no longer PENDING or when `ref:<dealReference>`/`deal:<dealId>` was already processed (1h TTL registry, cleared by clearOrders); duplicate buffered confirmations are ignored; addPendingOrder refuses to reset a processed order to PENDING; a position is never re-added if its dealId is present.
- Timeout: client.ts `init` hook sets 30s (ORDER_REQUEST_TIMEOUT_MS) for POST, 10s for everything else, unless the caller passes `timeout`. Chosen POST-wide (ky init hooks don't see the URL); POSTs in the app are session login, order placement, and the closePosition counter-order, all of which benefit or are harmless.
- UNKNOWN outcome: isOutcomeUnknownError (client.ts) = ky TimeoutError/NetworkError or their sanitized messages, browser fetch failures, FUNCTION_INVOCATION_TIMEOUT, empty-bodied HTTP 502/504. placeOrder then (holding the per-epic lock) claims an unambiguous buffered WS confirmation (epic + direction/size, received after the POST started) -> resolves with that dealReference; else runs syncPositions + syncExecutions(1), retries the claim, schedules one more pass after 5s, and rejects with OrderOutcomeUnknownError('Order status unknown, reconciling…') which the existing toast.promise callers display.
- #16: validateWorkingOrder: BUY LIMIT <= ask < BUY STOP; SELL STOP < bid <= SELL LIMIT; live price-store quote preferred, params bid/ofr as fallback; no quote or level <= 0 -> rejection with explicit message. The type is never rewritten.
- GSL: guaranteedStop without stopDistance>0 or stopLevel>0 -> rejected with 'A guaranteed stop needs a stop loss: set a stop distance or turn off GSL.' (Capital.com requires a stop when guaranteedStop=true.)
- No duplicate toasts: placeOrder throws; the callers' toast.promise shows err.message.

## Resolution

root_cause: |
  (set, AND-gate) [#10] confirmation logic duplicated in two divergent branches (addPendingOrder buffered branch lacked the MARKET check, REJECTED toast, slippage/SL checks) combined with WS-before-HTTP ordering; ACCEPTED overloaded for filled vs working; no idempotency; reducing MARKET fills treated as new opposite positions. [#13] ky default 10s timeout on non-idempotent order POSTs + placeOrder treating every transport error as a definite failure. [#16] placeOrder rewrote LIMIT/STOP from the quote, with 0 as the quote when absent. [GSL] guaranteedStop forwarded without any stop.
fix: |
  New src/store/orderConfirmation.ts (pure): normalizeConfirmation, evaluateConfirmation (single rule set), confirmationKeys, validateWorkingOrder, findBufferedConfirmation, reconcileWorkingOrders, isLiveWorkingOrder. useTradeStore: applyConfirmation (shared, idempotent) used by buffered/registered/watchdog paths; handleConfirmation buffers with receivedAt and dedupes; addPendingOrder delegates and won't reset processed orders; WORKING status; placeOrder validates GSL + working-order type (no flip) and maps unknown outcomes to reconcileUnknownOrder + OrderOutcomeUnknownError; one-line reconcileWorkingOrders hook in syncPositions; cancelAllWorkingOrders includes WORKING. client.ts: init hook (POST 30s / others 10s, explicit wins), isOutcomeUnknownError. types: WORKING + optional confirmation fields. TradeLog/useTradeManager include WORKING.
verification:
  target_test: { result: pass, detail: "31/31 pipeline tests + 18 orderConfirmation unit tests + 2 TradeLog/client additions" }
  mutation_check: { result: pass, reason_if_skipped: "Stryker not installed -> scripted manual mutants (scratchpad mutate.mjs)", mutant_killed: "24/24" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true, note: "deleted code = the quote-based type flip (the #16 bug itself) and the duplicated buffered-branch logic (replaced by the shared applyConfirmation)" }
  adjacent_tests: { result: pass, suites_run: ["full vitest: 58 files / 245 tests"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, detail: "24/31 fail on revert, 31/31 pass on reapply" }
  typecheck: { result: pass, detail: "tsc 19 errors, identical set to baseline" }
  guardrail_verdict: accepted
oracle_type: specified (expected statuses/positions/toasts/messages per reviewer spec) + boundary neighbors for every price comparison and the 5s grace / 0.5% slippage thresholds
existing_tests_updated:
  - "src/store/useTradeStore.risk.test.ts 'should include guaranteedStop: true in placeOrder': encoded GSL with no stop; now passes stopDistance + quote and asserts stopLevel"
  - "src/store/useTradeStore.test.ts 'should route LIMIT/STOP orders to placeLimitOrder': encoded placing a LIMIT with no quote; now passes bid/ofr"
files_changed:
  - src/store/orderConfirmation.ts (new)
  - src/store/useTradeStore.ts
  - src/services/client.ts
  - src/types/trade.ts
  - src/components/TradeLog.tsx
  - src/hooks/useTradeManager.ts
  - tests: src/store/useTradeStore.confirmation.test.ts (new), src/store/useTradeStore.placeOrder.test.ts (new), src/store/orderConfirmation.test.ts (new), src/services/client.timeout.test.ts (new), src/components/TradeLog.test.tsx, src/store/useTradeStore.risk.test.ts, src/store/useTradeStore.test.ts
