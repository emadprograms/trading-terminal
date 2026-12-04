---
status: awaiting_human_verify
trigger: "Closing an open position sometimes succeeds AND then places another order in the closing direction (close 10 long -> ends up 10 short)."
created: 2026-12-04T00:00:00Z
updated: 2026-12-04T02:00:00Z
---

## Current Focus
<!-- OVERWRITE on each update - reflects NOW -->

bug_class: Mandelbug at system level (trigger depends on timing/network/stale state), but the defect itself is a deterministic Bohrbug once the DELETE fails -> reproducible deterministically with mocked HTTP responses. Route: deterministic reproduction via unit test (SBFL skipped: no failing test exists yet).

hypothesis: H1 (CONFIRMED by RED tests) - tradeApi.closePosition (src/services/trade.ts:114-130) places a full-size opposite-direction market order on ANY DELETE failure without verifying the position still exists. When the DELETE fails while the position is actually gone (404 ghost from stale local state / concurrent close / SL-TP hit) or while the close actually executed server-side (ky 10s timeout, 5xx/502 after upstream success, body-read abort), the counter-order opens a NEW opposite position of the full stale size -> close 10 long ends 10 short. Secondary: flattenHalfSymbol trim order (useTradeStore.ts:446-455) is sized from the local snapshot with no live check.

tdd_checkpoint:
  test_file: "src/services/trade.close.test.ts, src/store/useTradeStore.closeSafety.test.ts"
  test_name: "tradeApi.closePosition - never opens a reverse position (8 failing) / useTradeStore close actions - never open a reverse position (5 failing)"
  status: "red"
  failure_output: "DELETE 404 (ghost) -> expected counter-order calls length 0 but got 1 ['order/v1/positions', {json:{epic:'AAPL',size:10,direction:'SELL'}}]; flattenPosition on ghost long -> expected [] but received [{epic:'AAPL',size:10,direction:'SELL'}]; concurrent closes -> DELETE called 2 times; flattenHalfSymbol stale long -> SELL 5 placed on flat account"
  note: "Orchestrator instructed not to block on checkpoints; proceeding directly to green phase in the same run."

reasoning_checkpoint:
  hypothesis: "closePosition converts every DELETE failure into a full-size opposite market order using the caller's local snapshot; when the failure happens although the position is already closed/closing, that order OPENS a reverse position."
  confirming_evidence:
    - "RED test: DELETE 404 + broker positions [] -> api.post('order/v1/positions', {epic:'AAPL', size:10, direction:'SELL'}) was called (reverse order)."
    - "RED test: DELETE network timeout + broker positions [] -> counter-order placed, usedFallback=true."
    - "RED test (store, real tradeApi): flattenPosition on ghost long 10 -> SELL 10 sent."
    - "RED test: two concurrent closes of the same dealId -> 2 DELETEs, loser 404s -> counter-order."
    - "Code read: trade.ts:114 catch has no status check, no re-fetch; fetchTradeApi drops HTTP status."
  falsification_test: "If, with DELETE failing and broker listing the position as absent, the current code did NOT post a market order, H1 would be false. RED tests show it does."
  fix_rationale: "Root cause is the unconditional fallback. Fix gates it on (a) a definitive (non-ambiguous, non-404) HTTP rejection AND (b) a strict fresh positions fetch that confirms the deal is still open, and sizes it from the confirmed live position. Ambiguous outcomes / unverifiable state / not-found never trade. Per-dealId single-flight removes the concurrent double-close trigger. flattenHalf trim is clamped to the confirmed live net size."
  blind_spots: "Cannot observe real Capital.com error codes/latency for DELETE in this environment; a definitive 4xx rejection coinciding with an SL fill at the same instant could still race (residual, very narrow). Cross-tab concurrent closes are not single-flighted (module-level only)."
  candidate_causes:
    - "code: unconditional counter-order fallback in tradeApi.closePosition (trade.ts:114-130)"
    - "code/state: per-action lock keys allow concurrent DELETE of one dealId (flattenPosition vs flattenSymbol/flattenAll)"
    - "environment: ky default 10s timeout / 5xx gateway responses make DELETE outcome ambiguous while broker executes the close"
    - "data: stale local positions (localStorage persistence, 10s sync interval, syncPositions snapshot overwrite re-adding just-closed deals, SL/TP closes) -> DELETE 404 on ghosts"
  and_gate: "yes - reversal requires the unconditional fallback (code) AND a trigger where DELETE fails while the position is gone/closing (environment timing or stale data). Removing the code condition alone is sufficient to make every trigger safe; triggers are recorded as contributing causes."

tdd_checkpoint_status: "green" - 27/27 regression tests pass on the fix (commit d5d4931); on the reverted pre-fix code 25/27 fail (2 are baseline controls).

scope_extension (from coordinator, 2026-12-04) - all addressed in d5d4931:
  - WS duplicate-socket lead: analysed (see Evidence 00:50); duplicated/out-of-order confirmations cannot fire a counter-order; they can only resurrect a ghost locally, and closing a ghost is now a no-op. Covered by the 'confirmation replayed after the close' test. ws-manager.ts/useSession.ts/handleConfirmation NOT edited.
  - R12 per-deal claims: DONE (claimDealsForClose/closeDealTracked used by flattenPosition/flattenSymbol/flattenAll/flattenHalfSymbol/closeClosestPosition).
  - R11 flattenHalfSymbol + closeClosestPosition leg selection/bookkeeping: DONE.
  - 404 / broker not-found == already closed (never a counter-order): DONE.

next_action: Human verification in the real app against the DEMO account (see CHECKPOINT in final report). After confirmation: archive to resolved/, append knowledge-base entry.

## Symptoms
<!-- Written during gathering, then IMMUTABLE -->

expected: Closing an open position (e.g. 10 shares long) results in a flat position.
actual: Sometimes the close succeeds AND then another order is placed in the closing direction, e.g. close 10 long -> ends up 10 short (a reverse order). Intermittent ("sometimes").
errors: none reported
reproduction: open a position, close it via the UI (close button / flatten / keyboard shortcut). Intermittent.
started: ongoing

## Eliminated
<!-- APPEND only - prevents re-investigating -->

- hypothesis: useTradeManager.ts:127/141/266 build opposite-direction ORDERS
  evidence: They only build ChartMarker objects (SL/TP visual markers and drag phantom) passed to tradePlugin.setItems; no API call.
  timestamp: 2026-12-04T00:15:00Z

- hypothesis: useTradeStore.ts flattenPosition/flattenSymbol/flattenAll/syncPositions (lines 215/303/546/898) contain their own counter-order fallbacks (double fallback)
  evidence: Those lines build local EXIT Execution markers (addExecution / newExecutions) for chart display; no order is sent. The only counter-order fallback layer in the close path is tradeApi.closePosition (trade.ts:114-130). (flattenHalfSymbol's trim placeOrder at :447 and its size-error -> flattenSymbol fallback at :463 are separate; see Evidence.)
  timestamp: 2026-12-04T00:15:00Z

- hypothesis: HTTP client retries DELETE/POST producing duplicate orders
  evidence: src/services/client.ts ky.create({ retry: 0 }); api/order.ts and api/_utils.ts proxyRequest do a single undici request with no retry.
  timestamp: 2026-12-04T00:15:00Z

- hypothesis: api/order.ts server handler converts DELETE into an order
  evidence: api/order.ts only validates POST/PUT bodies and proxies to Capital.com /api/v1{subPath}; DELETE is forwarded verbatim.
  timestamp: 2026-12-04T00:15:00Z

## Evidence
<!-- APPEND only - facts discovered -->

- timestamp: 2026-12-04T00:00:00Z
  checked: .planning/debug/knowledge-base.md (Phase 0)
  found: No knowledge base file exists; MemPalace not configured. No known-pattern candidate.
  implication: Proceed with open investigation.

- timestamp: 2026-12-04T00:10:00Z
  checked: src/services/trade.ts:106-131 closePosition
  found: try { DELETE order/v1/positions/{dealId} } catch (anyError) { POST order/v1/positions { epic, size: position.size, direction: opposite(position.direction) } }. No status inspection, no re-fetch of live positions, no check that the position still exists, size comes from the caller's (possibly stale) local snapshot.
  implication: Any DELETE failure where the position is already gone/closing converts a close into an opening order in the opposite direction of the full size. This is exactly the reported symptom shape (close 10 long -> 10 short).

- timestamp: 2026-12-04T00:11:00Z
  checked: src/services/trade.ts:21-61 fetchTradeApi
  found: Network errors (incl. ky TimeoutError) are rethrown as plain Error(sanitized msg); non-2xx -> plain Error(msg) with no status attached. response.text() is outside the try, so a body-read abort after a 200 also throws.
  implication: closePosition cannot distinguish "server definitively rejected the close" from "outcome unknown" (timeout / 5xx / aborted after success). All are treated identically -> counter-order.

- timestamp: 2026-12-04T00:12:00Z
  checked: node_modules/ky/distribution/core/Ky.js:282 and src/services/client.ts
  found: ky default timeout = 10_000 ms; client sets retry:0 but no timeout override.
  implication: A DELETE that takes >10s client-side throws TimeoutError while Capital.com may still execute the close -> fallback counter-order -> reversal (intermittent trigger #1).

- timestamp: 2026-12-04T00:13:00Z
  checked: src/store/useTradeStore.ts flattenPosition (:180-262) catch block
  found: Store has a "404 / not found -> Ghost position cleared" branch, but when a local position object is passed, tradeApi.closePosition swallows the 404 and places the counter-order first, so the ghost branch is unreachable for known positions.
  implication: Ghost (already-closed) positions are "closed" by opening a reverse position (intermittent trigger #2).

- timestamp: 2026-12-04T00:14:00Z
  checked: src/hooks/useSession.ts:96-105 and useTradeStore.syncPositions (:794-915); persist partialize (:1250)
  found: Positions persisted to localStorage and only re-synced every 10s (+3s after placeOrder). syncPositions overwrites positions wholesale with a snapshot fetched BEFORE a concurrent close finished (no closingDealIds / recently-closed guard), so a just-closed position can reappear; SL/TP/external closes stay visible up to 10s.
  implication: Stale/ghost local positions are common; a user who clicks close on a re-appeared or SL-closed position triggers DELETE 404 -> counter-order -> reversal (trigger #3, explains "sometimes").

- timestamp: 2026-12-04T00:14:30Z
  checked: lock keys in useTradeStore (flattenPos_{dealId}, flattenSymbol_{epic}, flattenHalf_{epic}, flattenAll)
  found: Locks are per-action, not per-dealId across actions. Click-close (flattenPosition) + double-Ctrl (flattenSymbol) or flattenAll can DELETE the same dealId concurrently; the loser gets 404 -> counter-order. flattenSymbol/flattenAll iterate a snapshot taken at entry.
  implication: Concurrent double-close of the same dealId also yields a reversal (trigger #4).

- timestamp: 2026-12-04T00:15:00Z
  checked: useTradeStore.flattenHalfSymbol (:347-476)
  found: (a) Step 1 closes legs via tradeApi.closePosition (with the same unsafe fallback) and never removes them from local state; (b) on any error whose message contains 'size'/'min'/'step'/'amount' it calls flattenSymbol(epic), which re-closes the already-closed (still local) legs -> 404 -> counter-order (second fallback layer); (c) the trim market order (:447) is sized from the local snapshot (incl. ghost legs and PENDING market orders) with no live check, so with a stale leg it can SELL on a flat account.
  implication: flatten-half (double-Alt) has its own reversal paths; needs the trim to be clamped to the confirmed live net position.

- timestamp: 2026-12-04T00:30:00Z
  checked: New regression tests src/services/trade.close.test.ts (9 tests) and src/store/useTradeStore.closeSafety.test.ts (6 tests) against UNFIXED code
  found: 13 failed / 2 passed (the 2 passing are controls: DELETE success baseline and healthy flatten-half). Reverse orders directly observed, e.g. ghost long 10 -> POST order/v1/positions {epic:'AAPL',size:10,direction:'SELL'}; concurrent close -> 2 DELETEs; stale flatten-half -> SELL 5 on a flat account; live long 4 + local 10 -> SELL 5 (flips to short 1).
  implication: H1 confirmed with direct, repeatable evidence. TDD RED established.

- timestamp: 2026-12-04T00:45:00Z
  checked: After first fix (trade.ts gated fallback + single-flight + fetchLivePositions; flattenHalf trim clamp), reran the two regression files
  found: 15/15 pass.
  implication: TDD GREEN for H1 scenarios.

- timestamp: 2026-12-04T00:50:00Z
  checked: WS duplicate-socket lead - src/lib/ws-manager.ts:178-201 handleMessage and useTradeStore.handleConfirmation (:1099-1228)
  found: WS 'confirms' messages only call handleConfirmation. Counter-orders are sent ONLY by tradeApi.closePosition (DELETE-failure path) and the flattenHalfSymbol trim; neither reads confirmations or WS state - decisions use the DELETE HTTP response and (after fix) a strict REST positions fetch. Close requests (DELETE) never create pendingOrders, so close confirmations are only buffered (TTL 30s) and have no effect. A duplicated OPEN confirmation re-runs addPosition, which is idempotent by dealId (filter-then-append) but has no 'already processed' guard: a duplicate/late confirmation processed AFTER the deal was closed can resurrect it as a local ghost (same effect as the syncPositions last-writer-wins race).
  implication: Duplicated/out-of-order confirmations cannot by themselves fire a counter-order; they can only produce ghost local positions. Under the OLD code a close on such a ghost reversed the position (404 -> counter-order); under the fix a ghost close is a no-op (not-found/gone -> alreadyClosed). handleConfirmation idempotency guard is owned by another agent (not edited here); covered by a regression test that resurrects via duplicate confirmation and re-closes.

- timestamp: 2026-12-04T00:52:00Z
  checked: R11/R12 (coordinator) against useTradeStore.ts flatten functions
  found: Confirmed by code read: (R12) only flattenPosition checks its own per-op key; flattenSymbol/flattenAll/flattenHalf never consult closingDealIds, so FLATTEN ALL + double-Ctrl DELETE the same dealId. (R11) flattenHalf :427-432 closes non-best legs larger than remaining in full; legs not filtered by netDirection (closing a hedge leg increases exposure); Step-1 legs never removed locally / never marked closing; halfSize<0.001 path closes only symbolPositions[0] but toasts full close; closeClosestPosition picks worst entry across both directions and can close a leg larger than |net| (flips net direction in a hedged book).
  implication: Additional reversal/over-close paths in the store; fix with per-deal atomic claims shared by all close ops, direction-filtered legs, size cap at remaining, and per-leg bookkeeping.

- timestamp: 2026-12-04T01:30:00Z
  checked: Fix commit d5d4931 - full suite, tsc, manual mutation check, revert-and-reconfirm
  found: npx vitest run -> 56 files / 221 tests pass (baseline 54 / 194; +2 files, +27 tests). npx tsc --noEmit -p . -> 19 errors, identical to the pre-existing baseline set (none in changed files). 12/13 manual mutants at the fix sites were killed by the driving tests; M13 (remove the flat-book early return in closeClosestPosition) survived because it is an equivalent mutant: the size cap (leg.size <= |net|) already rejects every leg when net is 0, so the early return only changes the toast. Reverting trade.ts + useTradeStore.ts to HEAD~1 -> 25/27 new tests fail; restoring -> 27/27 pass.
  implication: Fix accepted by the guardrail.

## Resolution
<!-- OVERWRITE as understanding evolves -->

root_cause: "AND-gate (two conditions together): (1) CODE - tradeApi.closePosition (src/services/trade.ts:106-131 before fix, catch at :114) sent a full-size opposite-direction market order on ANY DELETE failure. It ignored the HTTP status (fetchTradeApi dropped it), did not re-check the broker's positions, and sized the order from the caller's possibly stale local snapshot. (2) TRIGGER - the DELETE fails even though the deal is already closed or closing: a 404 on a ghost position (persisted/stale local state, syncPositions last-writer-wins resurrection, SL/TP fill, a late replayed confirmation), a concurrent second DELETE of the same deal (per-operation lock keys: FLATTEN ALL / double-Ctrl / click), or an unknown outcome (ky default 10s timeout, 5xx/502 gateway). The 'counter-order' then opened a new position the other way. Contributing: flattenHalfSymbol (useTradeStore.ts:347-476) and closeClosestPosition (:478-506) picked legs without regard to direction or remaining size, sized the trim from the local snapshot, and kept no per-leg bookkeeping."
fix: "trade.ts: TradeApiError carries the HTTP status. New strict fetchLivePositions() throws instead of returning []. closePosition is single-flight per dealId. On DELETE failure: 404 or a 4xx 'not found' means already closed (no order). Otherwise it re-fetches positions: if the deal is gone it is already closed (no order); if the state cannot be checked, or the outcome is unknown (no response, 408, 5xx), it rejects with no order. It sends a counter-order only for a definitive 4xx rejection of a deal confirmed open, sized from the live position. useTradeStore.ts (close/flatten actions only): module helpers claimDealsForClose/releaseDealClaims/closeDealTracked/recordExitExecution. Every close action claims each dealId atomically in closingDealIds and skips claimed deals. flattenHalfSymbol claims every leg of the symbol for its whole run, uses only legs in the net direction, never fully closes a leg larger than what is left to close, removes closed legs locally, and limits the trim to the broker-confirmed live net. When half is too small to trade it flattens every leg, and the size-rejection fallback runs only after the claims are released. closeClosestPosition only considers legs in the net direction no larger than |net|, and does nothing when the book is flat."
verification:
  oracle_type: specified (invariant: no POST order/v1/positions that increases or flips exposure on a close; counter-order size == confirmed live size)
  target_test: { result: pass, detail: "27/27 in src/services/trade.close.test.ts + src/store/useTradeStore.closeSafety.test.ts" }
  mutation_check: { result: pass, reason_if_skipped: "Stryker not installed; substituted a scripted manual mutation run (13 mutants at fix sites)", mutant_killed: "12/13 killed; M13 is an equivalent mutant (documented)" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true, detail: "Net change adds gates/claims/bookkeeping. Removed behaviours (unconditional fallback; flattenHalf closing an oversized non-best leg in full; closing hedge legs) are the RCA-identified causes." }
  adjacent_tests: { result: pass, suites_run: ["full suite: 56 files / 221 tests"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, detail: "HEAD~1 sources: 25/27 fail; HEAD: 27/27 pass" }
  tsc: "19 errors == pre-existing baseline set (unchanged)"
  guardrail_verdict: accepted
files_changed:
  - src/services/trade.ts
  - src/store/useTradeStore.ts
  - src/services/trade.close.test.ts (new)
  - src/store/useTradeStore.closeSafety.test.ts (new)
