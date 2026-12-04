---
status: awaiting_human_verify
trigger: "Reviewer-verified defects in src/store/useWatchlistStore.ts: (C1) syncWithRemote loses edits made during sync + overlapping syncs double-send; (C2) pending queues wedge sync permanently; (C3) setActiveWatchlist clears symbols eagerly and leaks pending ops across lists; (C4) reorderSymbols lost on next sync. Also remove dead initializeWatchlist/setSymbols."
created: 2026-12-04T00:00:00Z
updated: 2026-12-04T06:15:00Z
---

## Current Focus

hypothesis: CONFIRMED and FIXED - all four defects reproduced (18/21 RED) and are green after the rewrite.
test: tests/unit/useWatchlistStore.test.ts (27 cases) + tests/unit/Watchlist.addValidation.test.tsx (2 cases)
expecting: human confirms in the real app (switch lists, add/remove during a sync, drag-reorder then refresh, bad free-text add)
next_action: Await human verification; then archive to resolved/ and append the knowledge-base entry.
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
  status: "green"
  failure_output: "RED was 18 failed | 3 passed (the 3 passing were guards: 401-retry, already-exists precheck, legacy migration); GREEN 27/27"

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

- timestamp: 2026-12-04T06:05:00Z
  checked: Rewrite of useWatchlistStore.ts against the 21 RED tests
  found: 21/21 green first run; tsc error set identical to baseline (19).
  implication: Model of the defects was correct.

- timestamp: 2026-12-04T06:08:00Z
  checked: Hand-seeded mutation sweep (22 mutants at fix sites)
  found: First pass 18 killed / 4 survived (M13 no re-check before PUT; M15/M16 remote pre-checks; M18 pending-add removal queues DELETE). Survivors showed the fake server was too forgiving (accepted duplicate PUT / absent DELETE) and one real race (a cancelled pending add PUT anyway) was untested. Added 6 cases + stricter fake -> 22/22 killed.
  implication: Every fix site is pinned by a test that fails if it regresses.

## Decisions (made without blocking; reversible)

- Error status is parsed from the ky message ("status code NNN") because src/services/watchlist.ts rethrows `new Error(message)`; `error.status` / `error.response.status` are honoured first if a future service change preserves them. services/watchlist.ts left untouched (conflict-avoidance brief).
- Classification: DELETE 404 and PUT 409 = success; remote pre-check (epic already present / already absent) = success without a request; 401 and 429 = keep + abort the rest of this run; 408, 5xx, network = keep + continue with other items; any other 4xx = drop + toast. 403 follows the reviewer rule (dropped) - revisit if Capital.com uses 403 for session problems.
- A sync that leaves transient items rejects (so the refresh button shows an error) but still commits what succeeded and the fetched remote state.
- Pending queues are keyed by watchlist id (`pendingOps`); edits made before any id is known go to `__unassigned__` and attach to the first list a sync resolves (preserves the old behaviour). Each sync also pushes queues of OTHER existing lists to their own list (fetching that list first for the pre-check); queues for ids no longer in the account index are kept but not processed.
- `remoteWatchlistId` now means "the list shown in `symbols`"; a new transient `requestedWatchlistId` (not persisted) holds a pending switch. Sidebar's select shows `requestedWatchlistId ?? remoteWatchlistId`. A failed load resets the request (dropdown reverts) and toasts "Couldn't load watchlist". If the user picks another list mid-load, the stale run does not swap the display.
- Epic validation: trim + upper-case + /^[A-Z0-9][A-Z0-9._-]{0,39}$/ (blocks spaces, '/', '..' path segments). `addSymbol` now returns 'added' | 'duplicate' | 'invalid' | 'full'; Watchlist.tsx shows an inline error for invalid/full.
- reorderSymbols ignores unknown symbols in a stale order and appends current symbols missing from it.
- Persist: version 1, explicit partialize allowlist (symbols, markedSymbols, pendingOps, remoteWatchlistId, availableWatchlists); migrate from v0 moves pendingAdditions/pendingDeletions into pendingOps[remoteWatchlistId ?? __unassigned__], dropping entries that are not valid epics.
- Static import of watchlistApi (see dynamic-import evidence); dead initializeWatchlist / setSymbols removed (no callers in src/tests/api).
- No retry cap for an item that 5xx's forever: it no longer blocks other items, but every sync keeps reporting it. Not addressed (would need persisted attempt counters).

## Resolution

root_cause: "syncWithRemote did read-snapshot -> await N requests -> blind-write (symbols from snapshot, both global queues cleared), with three independent triggers (App mount, panel open, refresh) and no single-flight, so concurrent edits were lost and PUT/DELETE double-sent (C1); queues were global and undeduped, removeSymbol always queued a DELETE, and any failed item threw with the whole queue retained, so one bad epic wedged every later sync and successes were re-sent (C2); setActiveWatchlist emptied symbols before loading and the unscoped queues were applied to whichever list was active (C3); the merge always rebuilt in remote order (C4)."
fix: "Rewrote useWatchlistStore.ts: single-flight sync with one shared follow-up; per-item settle against the CURRENT queue; final merge against CURRENT symbols/queues preserving local order; per-watchlist pendingOps with in-flight-add tracking; remote pre-check + status classification (drop+toast / retry / abort); switch keeps the old list until the new one loads; epic validation; persist v1 + migrate; dead code removed. Watchlist.tsx shows add errors; Sidebar select shows the pending switch."
verification:
  target_test: { result: pass, detail: "27/27 store tests, 2/2 Watchlist component tests" }
  mutation_check: { result: pass, reason_if_skipped: "Stryker not configured - substituted 22 hand-seeded mutants at fix sites", mutant_killed: "22/22" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true, detail: "only deletions are dead initializeWatchlist/setSymbols (no callers) and the snapshot-based sync body replaced by the new algorithm" }
  adjacent_tests: { result: pass, suites_run: ["full vitest: 56 files / 223 tests (baseline 54/194)"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, detail: "old store -> 18 failed | 3 passed; reapplied -> 21/21" }
  stability: "20/20 repeated runs of the watchlist suites green"
  typecheck: "tsc --noEmit: 19 errors, identical set to baseline"
  e2e: "not run (needs a dev server; brief forbids port 3001). tests/e2e/watchlist-sync.spec.ts flows traced by hand: happy path and 500 failure path still behave as asserted."
  guardrail_verdict: accepted
oracle_type: "specified (server end state + exact request counts against a fake API); boundary neighbours: duplicate add, absent delete, unassigned list id, '..' epic"
files_changed:
  - src/store/useWatchlistStore.ts
  - src/components/Watchlist.tsx
  - src/components/Sidebar.tsx
  - tests/unit/useWatchlistStore.test.ts
  - tests/unit/Watchlist.addValidation.test.tsx
