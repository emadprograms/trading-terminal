---
status: investigating
trigger: "Reviewer-verified defects in src/store/useWatchlistStore.ts: (C1) syncWithRemote loses edits made during sync + overlapping syncs double-send; (C2) pending queues wedge sync permanently; (C3) setActiveWatchlist clears symbols eagerly and leaks pending ops across lists; (C4) reorderSymbols lost on next sync. Also remove dead initializeWatchlist/setSymbols."
created: 2026-12-04T00:00:00Z
updated: 2026-12-04T00:00:00Z
---

## Current Focus

hypothesis: CONFIRMED - all four defects reproduce (18/21 new tests RED on unmodified store).
test: tests/unit/useWatchlistStore.test.ts (fake in-memory Capital.com server with request gates + status injection)
expecting: all 21 GREEN after the rewrite of useWatchlistStore.ts
next_action: Rewrite src/store/useWatchlistStore.ts (single-flight sync, per-list pending queues, per-item commit, error classification, order-preserving merge, persist v1 + migrate), then Watchlist.tsx add feedback + Sidebar select value.
bug_class: Bohrbug (deterministic given the interleaving); C1 is an atomicity violation across awaits (concurrency checklist: read-snapshot / await / blind-write).

reasoning_checkpoint:
  hypothesis: "syncWithRemote reads a snapshot, awaits N requests, then blind-writes symbols/pending from that snapshot (C1); pending queues are unscoped, undeduped and all-or-nothing (C2/C3); setActiveWatchlist eagerly empties symbols (C3); merge always rebuilds in remote order (C4)."
  confirming_evidence:
    - "C1: edit during gated GET is gone after sync ('expected [SPY,QQQ,IWM] to include NVDA'); 3 concurrent syncs -> 3 PUTs (single test reached real network only because of the Vitest dynamic-import quirk, see Evidence)."
    - "C2: add+remove of a never-synced symbol sends a DELETE; double remove sends 2 DELETEs; a 400/404/409 rejects the whole sync and leaves the full queue; NVDA re-PUT after TSLA 500 (putCalls 2)."
    - "C3: symbols === [] right after setActiveWatchlist and after a failed fetch; DELETE SPY sent to L2 instead of L1."
    - "C4: [IWM,SPY] reorder came back as [SPY,IWM,...]."
  falsification_test: "If after the rewrite any of the 21 tests still fail, or a concurrent edit is lost under the gated-request tests, the model is wrong."
  fix_rationale: "Single-flight removes overlapping runs (no double-send). Per-item queue removal against CURRENT state + merge against CURRENT symbols removes the blind write (C1). Per-watchlist queues keyed by id + commit-on-success keep ops/lists isolated (C3). Classification turns 404-delete/409-add/remote-precheck into success and 4xx into drop+toast so no item can wedge (C2). Merge keeps local order for surviving symbols (C4)."
  blind_spots: "Real Capital.com error codes for duplicate-add / unknown-epic are not observable here (service discards the body); covered by remote pre-check + status-class rules. A single item that returns 5xx forever keeps every sync rejecting (does not block other items)."
  candidate_causes:
    - "code: snapshot/blind-write in syncWithRemote; unscoped queues; eager clear in setActiveWatchlist"
    - "data: legacy persisted queues contain garbage free-text epics / delete-for-never-synced adds (needs migrate + validation)"
    - "environment: three independent sync triggers (App mount, panel open, refresh) make the race common rather than theoretical"
  and_gate: "yes for C1 data loss: needs (a) snapshot-then-blind-write AND (b) an edit or second sync during the await window; the trigger fan-out (env) makes (b) routine. C2 wedge needs (a) throw-on-any-failure AND (b) a non-retryable item (free-text/garbage or 4xx)."

tdd_checkpoint:
  test_file: "tests/unit/useWatchlistStore.test.ts"
  test_name: "21 tests across C1/C2/C3/C4/migration"
  status: "red"
  failure_output: "18 failed | 3 passed (the 3 passing are guards: 401-retry, already-exists precheck, legacy migration)"

## Symptoms

expected: |
  - Edits (add/remove) made while a sync is in flight survive and are pushed on the next sync.
  - Overlapping sync calls do not double-send PUT/DELETE.
  - A single bad pending item does not wedge every future sync; succeeded items are not re-sent.
  - Removing a never-synced (pending-add) symbol does not queue a DELETE.
  - Switching watchlists keeps the old symbols until the new list loads; pending ops of list A never hit list B.
  - Local drag-reorder survives a sync.
actual: |
  - syncWithRemote snapshots state, awaits several requests, then overwrites symbols and clears both pending queues -> concurrent edits lost.
  - Every caller (App mount, Sidebar panel open, refresh button) can start a sync concurrently -> duplicate PUT/DELETE.
  - removeSymbol always queues a delete (even for local-only adds), duplicates allowed; any rejected request throws and leaves the full queue, so every later sync fails again and re-sends succeeded items.
  - setActiveWatchlist sets symbols: [] immediately; on fetch failure list stays empty; old list's pending ops get applied to the new list id.
  - reorderSymbols is local-only and sync rebuilds in remote order.
errors: none reported (silent data loss / permanent "Sync Failed")
reproduction: see Evidence (unit tests in tests/unit/useWatchlistStore.test.ts)
started: since per-epic PUT/DELETE sync was introduced (watchlist-init-400 fix)

## Eliminated

## Evidence

- timestamp: 2026-12-04T00:00:00Z
  checked: Knowledge base (.planning/debug/knowledge-base.md)
  found: File does not exist; only related prior session is watchlist-init-400 (introduced per-epic add/remove sync loop).
  implication: No known-pattern candidate; the sync loop design from that fix is where these defects live.

- timestamp: 2026-12-04T00:00:00Z
  checked: grep for initializeWatchlist / setSymbols across src, tests, api
  found: No callers outside useWatchlistStore.ts itself.
  implication: Both are dead code and can be removed.

- timestamp: 2026-12-04T00:00:00Z
  checked: src/services/watchlist.ts
  found: Every method catches ky HTTPError and rethrows `new Error(error.message)`, discarding `response.status`. ky 2.0.2 message format is "Request failed with status code 404 Not Found: DELETE http://...".
  implication: Store must classify errors by `status`/`response.status` when present, else parse "status code NNN" from message.

- timestamp: 2026-12-04T00:10:00Z
  checked: Baseline gates
  found: vitest 54 files / 194 tests green; tsc --noEmit 19 errors (saved to scratchpad tsc-baseline.txt).
  implication: Reference point for regressions.

- timestamp: 2026-12-04T00:15:00Z
  checked: New tests/unit/useWatchlistStore.test.ts against unmodified store
  found: 18 failed / 3 passed. Failures map 1:1 onto C1-C4 (see reasoning_checkpoint). Two C1 tests failed with a REAL network error instead of an assertion.
  implication: Defects confirmed. Network error needed explaining before trusting the harness.

- timestamp: 2026-12-04T00:20:00Z
  checked: Probe test - sequential vs Promise.all of 3 dynamic import() of a vi.mock'ed module (Vitest 4.1.8)
  found: ['MOCK','MOCK','REAL','REAL'] - concurrent dynamic imports after the first resolve to the real module.
  implication: Harness quirk, not a product bug. Store's lazy `await import('../services/watchlist')` serves no purpose (App already lazy-loads the store; no import cycle: store -> services/watchlist -> client -> useSessionStore). Switch to a static import.

## Resolution

root_cause:
fix:
verification:
files_changed: []
