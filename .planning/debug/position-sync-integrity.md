---
status: awaiting_human_verify
trigger: "Wrong position state and false exit markers: (3) failed sync wipes positions + fabricates EXIT fills; (4) syncPositions last-writer-wins race; (19) working-order type mapping / pendingOrders lifecycle"
created: 2026-12-04T00:00:00Z
updated: 2026-12-04T07:10:00Z
---

## Current Focus

bug_class: Bohrbug (3, 9a/9b/9c, 19 deterministic) + Concurrency (4: order violation / lost update across awaits)
hypothesis: |
  H3: trade.ts fetchPositions/fetchWorkingOrders swallow errors -> [] ; syncPositions treats [] as authoritative,
      replaces positions, fabricates EXIT per vanished position at current bid/ask, deletes >5s PENDING orders.
  H4: syncPositions reads state, awaits (2 fetches + dynamic import), then set()s a wholesale replacement with
      no generation check and no awareness of local mutations made during the awaits.
  H9b: syncExecutions dedupe key `${dealId}_${action}` collapses partial closes.
  H9c: EXIT classification relies on details.openPrice, which the official Capital docs example does not contain.
  H19: mapping reads data.type (Capital uses orderType); no pruning of terminal pendingOrders; rehydrate polls /confirms with dealIds.
tdd_checkpoint:
  test_file: "src/store/useTradeStore.sync-integrity.test.ts, src/store/useTradeStore.sync-failure.test.ts, src/services/trade.test.ts"
  status: "green"
  failure_output: "RED: 36 new cases failed on unmodified code (see Evidence 06:20Z). GREEN: all pass after the fix (commit f817616)."
reasoning_checkpoint:
  hypothesis: "State corruption is caused by (a) fetch* converting failures into [] so a failed read is indistinguishable from a flat account, (b) syncPositions diffing snapshots to fabricate EXITs and replacing state wholesale after awaits without ordering, (c) syncExecutions keying on dealId+action and guessing EXIT from openPrice"
  confirming_evidence:
    - "429 via mocked HTTP client -> positions [] and EXIT execution created (sync-failure test RED)"
    - "deferred fetch + removePosition mid-request -> P1 resurrected; addPosition mid-request -> P2 erased (RED)"
    - "Capital docs activity example has no openPrice; current code classifies its close as ENTRY and collapses it (RED)"
  falsification_test: "If after making fetch* reject and syncPositions merge by seq/reference-identity the RED tests still fail, the cause lies elsewhere"
  fix_rationale: "Errors propagate so 'failed' != 'flat'; snapshot diff never creates fills; seq drops stale responses; merge respects local mutations since request start; executions keyed per fill"
  blind_spots: "Real Capital activity payload may differ from 2022 docs (actions/openPrice presence unverified live); flatten paths still create local EXITs (other agent); WS-driven updates not covered"
  candidate_causes:
    - "code: swallowed errors in trade.ts fetch* (Error Handling)"
    - "code/concurrency: lost update across awaits in syncPositions"
    - "data: Capital payload shape (orderType, createdDateUTC, activity has no openPrice/unique id)"
    - "config: persistence partialize keeps unbounded pendingOrders; rehydrate polls invalid ids"
  and_gate: "yes for the false-exit symptom: requires a failed/stale snapshot (data/env: 429/5xx/timeout or overlap) AND the snapshot-diff EXIT fabrication (code). Either alone does not produce a false marker."
next_action: human verification in the running app (see Resolution.verification.human_check)
scope_extension: 9a/9b/9c received from coordinator mid-session (phantom exits from persisted positions; merged executions; exit direction)

## Symptoms

expected: |
  A failed /positions or /workingorders poll leaves local state untouched. EXIT executions only
  arise from confirmed closes / activity history. Concurrent syncs cannot resurrect closed positions
  or erase freshly confirmed ones. Synced STOP working orders show as STOP. Terminal pendingOrders are pruned.
actual: |
  (3) fetchPositions/fetchWorkingOrders return [] on any error -> syncPositions sets positions [],
  fabricates EXIT executions at current bid/ask for every open position, deletes working orders >5s old.
  (4) syncPositions callers (placeOrder +3s, 10s interval, session effect) race; last writer wins.
  (19) data.type || 'LIMIT' ignores Capital's orderType; terminal pendingOrders never pruned;
  onRehydrateStorage polls /confirms/{dealId} for synced entries.
errors: none surfaced (errors swallowed)
reproduction: mock fetch to reject (429/5xx/timeout) during syncPositions with open positions in store
started: always (design defect)

## Eliminated

## Evidence

- timestamp: 2026-12-04T05:50Z
  checked: Phase 0 knowledge base
  found: .planning/debug/knowledge-base.md does not exist; MemPalace not used. No known-pattern candidate.
  implication: open investigation

- timestamp: 2026-12-04T05:52Z
  checked: src/services/trade.ts:169-219
  found: fetchPositions, fetchWorkingOrders, fetchActivityHistory, fetchActivityHistoryRange all wrap fetchTradeApi in try/catch and `return []` on ANY error (fetchTradeApi throws on !response.ok and network errors). `data.positions || []` also maps a 200 with missing/non-JSON body to [].
  implication: callers cannot distinguish "account flat" from "request failed" (Swallowed error pattern)

- timestamp: 2026-12-04T05:53Z
  checked: src/store/useTradeStore.ts syncPositions 794-915
  found: (a) positions replaced wholesale by mappedPositions; (b) for every state.positions entry not in snapshot a new EXIT execution is pushed at current bid/ask (or entryPrice) with timestamp now; (c) PENDING orders not in working-order snapshot and >5s old deleted; (d) `state = get()` read after the two fetch awaits, then `await import('./usePriceStore')`, then set() with the precomputed updatedPending -> lost update of anything changed during the import await; (e) no generation/ordering; (f) type: data.type || 'LIMIT'; level: data.level || data.orderLevel; timestamp from createdDate + 'Z'.
  implication: confirms (3), (4), (19a)

- timestamp: 2026-12-04T05:54Z
  checked: callers of syncPositions
  found: placeOrder setTimeout 3s (line 164), useSession.ts:18 (session effect), useSession.ts:105 (10s interval, also calls syncExecutions() = historyLookbackDays(7) chunked requests every 10s). None await or catch.
  implication: concurrent syncs are routine; syncPositions must never reject (fire-and-forget callers)

- timestamp: 2026-12-04T05:56Z
  checked: Capital.com official API docs (open-api.capital.com, downloaded to scratchpad)
  found: |
    workingOrderData: {dealId, direction, epic, orderSize, orderLevel, createdDate (account-local), createdDateUTC, orderType: "LIMIT"|"STOP", ...} -- NO dealReference, NO type.
    position: {createdDate (account-local, e.g. UTC+3 in example), createdDateUTC, dealId, dealReference "p_...", workingOrderId, size, direction, level, ...}.
    history/activity detailed example for one dealId: open {source USER, type POSITION, status ACCEPTED, details{direction BUY, size 1, level 75.31}}, close {source CLOSE_OUT, type POSITION, status ACCEPTED, details{direction SELL, size 1, level 75.2}}. No openPrice, no actions. Activity has no unique id; details.dealReference is the same for open and close. source enum CLOSE_OUT|DEALER|SL|SYSTEM|TP|USER.
  implication: (19a) orderType confirmed; createdDate+'Z' is wrong for non-UTC accounts (createdDateUTC exists); (9c) close details.direction is the action side; openPrice-based EXIT classification misses real closes (would be classified ENTRY); need dealId pairing/source/status signals.

- timestamp: 2026-12-04T05:57Z
  checked: syncExecutions dedupe (useTradeStore.ts:972-987) + nettingEngine.processNetting
  found: dedupe key `${dealId}_${action}` -> partial closes (multiple EXIT for one dealId) collapse to one; processNetting sums EXITs per dealId for realized P&L, so P&L is wrong. Fabricated EXIT from syncPositions shares the key and survives until a real history EXIT overwrites it.
  implication: confirms (9b)

- timestamp: 2026-12-04T05:57Z
  checked: persist config (useTradeStore.ts:1247-1271), TradeLog.tsx
  found: partialize persists pendingOrders+positions; nothing prunes non-PENDING entries; TradeLog shows only 5 most recent history entries. onRehydrateStorage starts watchdog (GET /confirms/{key}) for every PENDING entry, including sync-created entries keyed by dealId.
  implication: confirms (19b), (19c); (9a) persisted positions closed while app was shut vanish on first sync -> fabricated EXIT at "now"

- timestamp: 2026-12-04T05:58Z
  checked: baseline gates
  found: vitest 54 files / 194 tests pass; tsc --noEmit 19 errors
  implication: baseline matches coordinator's numbers

- timestamp: 2026-12-04T06:20Z
  checked: TDD RED run (new tests against unmodified code)
  found: |
    src/services/trade.test.ts: 10 new failure-propagation cases FAIL (fetch* resolve [] on 429/500/503/401/timeout/missing array); 3 success cases pass.
    src/store/useTradeStore.sync-failure.test.ts (real tradeApi, mocked HTTP client): 4/5 FAIL -- 429/503/401 on /positions wipes positions and creates EXIT executions; /workingorders timeout deletes the 60s-old working order.
    src/store/useTradeStore.sync-integrity.test.ts: 22 FAIL / 5 pass (guards). Failing: no-EXIT-on-vanish, rehydrated phantom EXIT, stale snapshot resurrects closed position, stale snapshot erases confirmed position, older response overwrites newer, markRecentlyClosed missing, closingDealIds ignored, cancelled working order resurrected, STOP mapped as LIMIT (and not corrected), createdDate used instead of createdDateUTC, no terminal pruning (memory + persisted), rehydrate polls dealId keys, partial closes collapsed, Capital-docs close classified ENTRY, USER close classified ENTRY, EXIT direction = position side, pairing with open position, actions[].actionType ignored, local EXIT replacement.
  implication: all reported defects reproduced deterministically; RED established

## Decisions (made autonomously, per brief)

- fetchPositions/fetchWorkingOrders/fetchActivityHistory*/: errors propagate; a 200 body without the expected array is also a failed read (proxy HTML / empty body must not mean "flat").
- syncPositions never rejects (callers are fire-and-forget); on any fetch/mapping failure it logs and returns without touching state.
- syncPositions no longer creates executions at all. Vanished positions (absent from a SUCCESSFUL snapshot, unchanged locally since the request started) are removed; their EXIT comes only from activity history (syncExecutions runs every 10s) or from the flatten paths' confirmed closes. No extra syncExecutions trigger added (keeps request volume down; interval already covers it).
- Ordering: monotonic request seq + lastApplied seq; a response older than the last applied one is dropped. Merge rule: entries added/modified/removed locally since the request started (reference identity vs the state captured at request start) win over the snapshot. Known limitation: if an older-started sync lands first, the newer one treats the older one's writes as local changes for that round; self-heals on next poll.
- recentlyClosed: module-level Map exported as markRecentlyClosed(dealId) / isRecentlyClosed / clearRecentlyClosed, TTL 30s; honoured for positions and working orders. NOT wired into flatten*/cancel (owned by other agents).
- Pending-order stale rule (PENDING, absent from snapshot, >5s old -> delete) kept as-is (incl. MARKET) but only on a successful snapshot and only for entries unchanged since request start. Not changing ACCEPTED-vs-WORKING semantics (owned by handleConfirmation agent).
- Terminal pruning: non-live entries (live = PENDING or present in the working-orders snapshot) capped at 20 most recent and dropped after 24h; applied in syncPositions, partialize (persisted copy) and merge (legacy stores on load).
- onRehydrateStorage: watchdog only for keys that are real dealReferences (key === dealReference and != dealId/workingOrderId).
- syncExecutions: id `${activity.dealId}_${rawDirection}_${timestampMs}` (unchanged format, unique per fill); dedupe by id; local (non-history) executions replaced one-to-one by the closest same-dealId/same-action history record within 5 min (same size preferred). Execution gains optional `source: 'history' | 'local'`.
- EXIT classification: details.actions[].actionType > status OPENED/CLOSED > source CLOSE_OUT/SL/TP > details.openPrice > dealId pairing (fill opposite to the known entry side from this batch, existing ENTRY executions, or open positions). EXIT direction = opposite of known entry side, else payload direction (docs show the action side).
- Timestamps: prefer createdDateUTC / dateUTC; legacy createdDate fallback keeps old behaviour.

## Resolution

root_cause: |
  (AND-gate) A failed or stale snapshot, together with snapshot-diff logic that treats the result as authoritative:
  1. src/services/trade.ts fetchPositions/fetchWorkingOrders/fetchActivityHistory* returned [] on any error
     (and `data.positions || []` mapped a 200 with no body to []), so 429/5xx/timeout/401 looked like a flat account.
  2. useTradeStore.syncPositions fabricated an EXIT execution (current bid/ask, time=now) for every position missing
     from the snapshot (including positions rehydrated from storage and legs removed by broker netting), replaced
     positions/pendingOrders wholesale after 2 fetch awaits + a dynamic import (lost updates), and had no request ordering.
  3. syncExecutions deduped by `${dealId}_${action}` (partial closes collapsed, so realized P&L was wrong and the fabricated
     EXIT survived) and classified EXIT only by details.openPrice, which Capital's documented close payload does not
     carry (closes became ENTRYs); EXIT direction was not normalized to the action side.
  4. Working orders mapped `data.type` (Capital sends orderType) and treated account-local createdDate as UTC; terminal
     pendingOrders were never pruned; onRehydrateStorage polled /confirms with sync-created dealId keys.
fix: |
  - trade.ts: fetch* propagate errors; requireArrayField() rejects 200 bodies without the list field.
  - new src/store/tradeSync.ts (pure helpers): request seq (nextSyncSeq/isStaleSync/markSyncApplied), mergePositions,
    reconcilePendingOrders, pruneTerminalOrders, isConfirmableDealReference, mapActivitiesToExecutions, mergeExecutions,
    recentlyClosed (markRecentlyClosed/isRecentlyClosed/clearRecentlyClosed, TTL 30s), createdDateUTC/dateUTC parsing.
  - useTradeStore.syncPositions: parallel fetch; on failure return with state untouched; drop responses older than the
    last applied; single synchronous set() merging against the state captured at request start; never creates executions.
  - useTradeStore.syncExecutions: per-day chunk failures skipped; one execution per fill; additive merge; local
    executions replaced one-to-one by the matching history record (same dealId+action, <=5 min, same size preferred).
  - persist: partialize + merge prune terminal pendingOrders (20 most recent, 24h); rehydrate watchdog only for real dealReferences.
  - types/trade.ts: Execution.source?: 'history' | 'local'.
files_changed:
  - src/services/trade.ts
  - src/store/tradeSync.ts (new)
  - src/store/useTradeStore.ts (imports/re-exports, syncPositions, syncExecutions, persist config only)
  - src/types/trade.ts
  - src/services/trade.test.ts (+16 cases)
  - src/store/useTradeStore.sync-failure.test.ts (new, 5 cases)
  - src/store/useTradeStore.sync-integrity.test.ts (new, 34 cases)
  - src/store/useTradeStore.dedup.test.ts (title/comment only)
  - src/store/useTradeStore.executions.test.ts (comment only)
oracle_type: specified (broker contract from Capital docs + brief invariants), with boundary neighbours (TTL +1ms, count cap N vs N+10, 5s stale rule, equal-distance size tie)
verification:
  target_test: { result: pass }
  mutation_check: { result: pass, reason_if_skipped: "Stryker not installed; ran a manual 29-mutant check over the fix sites (scratchpad mutate.py)", mutant_killed: "29/29 (M12 TTL first survived; added an isolated TTL test, then killed)" }
  no_op_deletion: { result: flagged, deletion_justified_by_rca: true, note: "Deleted the snapshot-diff EXIT fabrication block and the try/catch-return-[] wrappers; both are root causes per the brief and RCA" }
  adjacent_tests: { result: pass, suites_run: ["full vitest: 56 files / 246 tests (baseline 54/194)", "tsc --noEmit: 19 errors, same set as baseline", "7 related store/service suites x5 runs: 71/71 each"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, note: "full source revert: 48/56 new cases fail; reverting only trade.ts (store fix kept): 14 fail, including 429 wiping positions (AND-gate confirmed); reapply: 56/56" }
  guardrail_verdict: accepted
  human_check: "Run the app against DEMO. With positions open, block /api/order/v1/positions in devtools (or force 429) for >10s: positions, working orders and chart markers must stay. Close a position from the Capital web app: it disappears on the next poll with no EXIT marker until activity history supplies the real one. Place a STOP working order from the Capital web app: TradeLog shows STOP."
