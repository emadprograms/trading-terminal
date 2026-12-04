---
status: awaiting_human_verify
trigger: "Reviewer-verified session/WebSocket lifecycle defects: B1 duplicate WebSocket per login (+B1a disconnect doesn't cancel reconnect), B3 subscribe/unsubscribe batches don't cancel, reconnect tight loop + single streaming ping, 14 env/account switch stale state + failed switch logs out, 15 expired session never recovered (+ watchlist 401 race), 7 account selector doesn't switch Capital.com account, 2 VITE_ credentials inlined into client bundle, plus tsc errors in src/services/client.ts"
created: 2026-12-04T06:00:00Z
updated: 2026-12-04T08:00:00Z
---

## Current Focus

hypothesis: All defects confirmed (RED) and fixed (GREEN); awaiting human verification in the real app against Capital.com.
test: full vitest + tsc gates (done); manual: login, DEMO<->LIVE switch, account switch, wait >10 min idle, observe single WS in devtools
expecting: one WS in devtools Network/WS tab per session; each confirmation toast once; switching env/account shows only the new account's book
next_action: human verifies in the running app (local only); then archive session and append the knowledge-base entry
decisions:
  - "Trade-state scoping is done by a session-store subscriber (src/lib/session-lifecycle.ts) that runs synchronously inside the store update, i.e. BEFORE React effects start the new session's syncs, so the reset's generation bump cannot drop those syncs. Owner = env + accountId, persisted in localStorage 'trade-storage-owner' (kept outside useTradeStore to avoid touching its persist config, which other agents edit). Legacy persisted state with no owner is treated as foreign (reset once)."
  - "Login and re-login use createSession(env) which never mutates the store; callers publish tokens+env+account atomically via useSessionStore.setSession. The afterResponse token capture for POST /session is kept for generic callers (existing client.test) but skipped via ky context.skipSessionCapture for these flows."
  - "ky retry is { limit: 1, methods: [], statusCodes: [], afterStatusCodes: [] }: ky never auto-retries (same as retry: 0), but limit 1 lets the 401 hook force exactly one retry with ky.retry() after re-auth. A 401 is treated as session expiry only if the request carried the CURRENT CST; requests carrying no token are ignored; older tokens are just retried with the current ones; requests are never replayed against a different X-Environment."
  - "Re-auth restores the previously switched account (PUT /session) BEFORE publishing the new tokens, so no request can run on the default account in between."
  - "Account switch publishes the selection only after PUT /session succeeds (select shows the pending choice, disabled); then wsManager.restart() (account context of confirms stream is unknown, restarting is the safe choice) and an explicit resync. Failure: selection unchanged + toast."
  - "WS token refresh is not driven from ws-manager: an expired CST also 401s the 10s REST poll, which re-authenticates and changes the tokens; useSession then replaces the socket. Avoids coupling ws-manager to the HTTP client."
  - "Reconnect backoff resets after 10s of stable connection (not on first message: the server answers the first ping even for sessions it is about to drop)."
  - "No manual Reconnect button added: on failed re-login the user sees DISCONNECTED/No Active Session plus a toast; App auto-login still runs once per page load (unchanged)."
reasoning_checkpoint:
  hypothesis: "Duplicate sockets come from connect() overwriting this.socket without detaching/closing the previous socket, with handlers that consult shared manager state (isExplicitlyDisconnected) instead of socket identity; the old socket's async onclose sees the flag reset by the following connect() and schedules a reconnect that creates a third socket. B3 comes from two independent pending sets/timers whose firing order is decided by timer creation order, not call order."
  confirming_evidence:
    - "ws-lifecycle test: handleConfirmation called 3 times for one confirms frame after connect()+syncEnvironment()"
    - "ws-lifecycle test: 3 FakeWebSocket instances exist after 60s; only S2 was ever needed"
    - "ws-lifecycle test: sub/unsub/sub results in subscribe batch then unsubscribe batch on the wire"
  falsification_test: "If identity guards + teardown are added and a third socket still appears or a confirmation is still handled twice, the cause is elsewhere (e.g. the hook calling connect from multiple effects)."
  fix_rationale: "Socket-identity guards make stale-socket events inert regardless of flag timing; idempotent connect removes the redundant reconnect; clearing timers in disconnect/connect removes the stray S3; cross-cancelling pending sets makes the last call win."
  blind_spots: "Real Capital.com server behaviour on duplicate subscribe/unsubscribe for an epic is assumed harmless; account-specific streaming semantics unknown (handled by forcing a restart on account switch)."
  candidate_causes:
    - "code: ws-manager connect()/onclose identity bug (confirmed)"
    - "code (hook wiring): useSession runs connect() and syncEnvironment() on the same auth transition (confirmed by reading; covered by hook test)"
    - "environment: browser close() is async, so the race only manifests with real async close semantics (reproduced with FakeWebSocket)"
  and_gate: "yes - the duplicate requires BOTH the hook issuing connect+restart on one transition AND the manager not guarding socket identity; fixing either alone removes the duplicate, both are fixed for defense in depth."
bug_class: Bohrbug (deterministic ordering/state bugs; reproducible with fake timers + fake WebSocket)
known_pattern_candidate: none (no knowledge-base.md exists)

## Symptoms

expected: one live WebSocket per session; each quote/confirmation processed once; subscribe/unsubscribe batches net out; reconnect backs off; env/account switch shows only the new account's state and a failed switch keeps the old session; an expired session is recovered transparently; the account selector changes the account orders go to; no broker credentials in the client bundle.
actual: (B1) every login leaves a duplicate socket (S2) with live handlers -> quotes and handleConfirmation run twice, S2 streams forever; (B1a) disconnect() leaves a pending reconnect timer; (B3) sub(X), unsub(X), sub(X) within 50ms -> server unsubscribed while activeEpics counts 1; (Reconnect) attempts reset on every onopen -> 1s loop with no backoff/token refresh; streaming ping only once on open; (14) trade store never reset on env/account change, persisted pendingOrders env-agnostic, in-flight old-env syncs land in new env view, failed LIVE login leaves user logged out, keepPreviousData shows old balance under new key; (15) any 401 clears tokens and nothing re-logs in; watchlist sync before login can 401 and clear tokens just set; (7) selector only sets local selectedAccountId; (2) import.meta.env.VITE_CAPITAL_USER/PASSWORD inlined into bundle.
errors: none thrown; behavioral duplication / stale state.
reproduction: see per-defect vitest reproductions recorded in Evidence.
started: present since the features were written (no regression commit).

## Eliminated

## Evidence

- timestamp: 2026-12-04T06:00:00Z
  checked: knowledge base (.planning/debug/knowledge-base.md)
  found: file does not exist; MemPalace not used. No prior pattern.
  implication: no known-pattern candidate; investigate fresh.

- timestamp: 2026-12-04T06:00:00Z
  checked: baseline gates
  found: tsc --noEmit -p . => 19 errors (4 in src/services/client.ts: `process` not found at lines 11,13). vitest baseline run in progress.
  implication: client.ts tsc errors are real and in scope.

- timestamp: 2026-12-04T06:00:00Z
  checked: src/lib/ws-manager.ts connect()/disconnect()/onclose/scheduleReconnect, src/hooks/useSession.ts effects
  found: connect() unconditionally creates a new WebSocket and overwrites this.socket without closing/detaching the previous one; handlers close over `this` not the socket, so an old socket's onclose consults the shared isExplicitlyDisconnected flag (reset to false by the subsequent connect()) and schedules a reconnect; disconnect() never clears reconnectTimeout; useSession effect 1 calls connect() and effect 2 calls syncEnvironment() (disconnect+connect) on the same auth transition.
  implication: B1 / B1a mechanism confirmed by code reading; needs a test reproduction.

- timestamp: 2026-12-04T06:00:00Z
  checked: api/session.ts (read only - owned by another agent)
  found: POST /session injects credentials only when the JSON body lacks identifier/password; falls back to process.env.VITE_CAPITAL_USER / VITE_CAPITAL_PASSWORD after CAPITAL_USER / CAPITAL_PASSWORD. PUT /session is proxied to /api/v1/session with CST/X-SECURITY-TOKEN forwarded (so account switch works through the proxy).
  implication: client can send `{}` as the login body; account switch can use PUT session.

- timestamp: 2026-12-04T06:20:00Z
  checked: baseline vitest
  found: 54 files / 194 tests green.
  implication: gate baseline confirmed.

- timestamp: 2026-12-04T06:25:00Z
  checked: TDD RED - tests/unit/ws-lifecycle.test.ts (FakeWebSocket with async close, fake timers) on baseline code
  found: 10/12 fail. connect()+syncEnvironment() => 2 live sockets after 60s; one confirms message delivered to all sockets => handleConfirmation called 3 TIMES (S1 is closing, S2 live, S3 from stray reconnect); connect() twice => 2 sockets; old socket's quote reaches updatePrice after replacement; disconnect() after a drop still reconnects (B1a); isWsConnected stays true after disconnect(); sub/unsub/sub => net unsubscribed while activeEpics=1 (B3); sub(sent)/unsub/sub/unsub => net SUBSCRIBED while activeEpics empty (B3 inverse: streams forever); open-then-close loop retries at 1s twice (no backoff); only one streaming ping in 10 min.
  implication: B1, B1a, B3, reconnect-loop and single-ping defects all reproduced deterministically (Bohrbug).

- timestamp: 2026-12-04T06:40:00Z
  checked: GREEN for ws-manager fix (commit 86d9fe4)
  found: ws-lifecycle 12/12, legacy ws-manager.test 4/4, sync-coordinator + useChartData green.
  implication: WS part of B1/B1a/B3/reconnect fixed; hook-side redundancy (effect 2) still to fix in useSession.

- timestamp: 2026-12-04T06:45:00Z
  checked: TDD RED - src/services/client.session.test.ts on baseline client.ts
  found: 9/10 fail. Any 401 -> HTTPError surfaces, no re-login, no retry; a 401 for a request sent WITHOUT tokens (pre-login watchlist sync) clears tokens set by a concurrent login (store cst null instead of fresh-cst); createSession/switchSessionAccount absent.
  implication: defect 15 and the watchlist/auto-login race confirmed at the client layer: the 401 hook cannot tell "this session expired" from "this request carried no/old token".

- timestamp: 2026-12-04T06:55:00Z
  checked: GREEN for client.ts rewrite
  found: client.session 10/10, existing client/trade/market/account tests green; tsc 19 -> 15 (the 4 `process` errors removed via import.meta.env.MODE; none added).
  implication: 401 recovery fixed; ky retry limit set to 1 with methods: [] so ky never auto-retries but ky.retry() can force the single post-reauth retry.

- timestamp: 2026-12-04T07:10:00Z
  checked: TDD RED - src/store/useTradeStore.reset.test.ts
  found: resetTradeState missing; after adding it WITHOUT generation checks (manual mutation: guards replaced by `if (false)`), the two in-flight sync tests fail (stale DEMO positions/executions written after reset).
  implication: generation guard is load-bearing; mutants killed.

- timestamp: 2026-12-04T07:30:00Z
  checked: TDD RED - useSession.lifecycle, AccountSelector, AccountHeader, App.session-order tests on pre-fix hook/components
  found: login POST body was '{"identifier":"leak@example.com","password":"hunter2"}' when VITE_CAPITAL_* set (credentials inlined); wsManager.syncEnvironment called on every login (B1 hook side); failed LIVE login left cst=null (logged out); successful switch left selectedAccountId null and trade state from DEMO; logout and foreign persisted owner left trade state; account <select> change sent NO PUT /session (selection changed locally only); previous account balance shown under the new key (keepPreviousData); remote watchlist synced before auth; static scan found VITE_CAPITAL_ in src/hooks/useSession.ts.
  implication: defects 2, 7, 14, 15-race and B1 hook wiring confirmed.

- timestamp: 2026-12-04T07:50:00Z
  checked: GREEN + guards
  found: full vitest 61 files / 238 tests green (baseline 54/194); tsc 15 errors (baseline 19; the 4 client.ts `process` errors removed, no new ones - an initial 4 new node-typing errors in the new App test were removed by switching to import.meta.glob ?raw). Credential static guard verified to fail on a planted probe file (probe deleted). Lifecycle refinement-rule mutant initially SURVIVED (test did not reproduce a null account because setSession keeps the account within an env); test rewritten to the reload scenario and the mutant is now killed.
  implication: fixes accepted by automated signals; human verification pending.

## Resolution

root_cause: "Lifecycle/ordering bugs across the session stack (AND-gate: several independent contributing causes): (B1) ws-manager.connect() overwrote this.socket without detaching/closing the previous socket and its handlers consulted shared flags instead of socket identity, while useSession issued connect() AND syncEnvironment() on the same auth transition; disconnect() never cancelled a pending reconnect (B1a); onopen reset backoff unconditionally and the streaming ping was sent once. (B3) two independent pending sets/timers fired in timer-creation order, not call order. (14) no trade-state reset on env/account/logout, env-agnostic persisted state, no stale-response guard, and env switch cleared tokens before the new login. (15) the 401 hook cleared tokens on ANY 401 (including requests sent without a token, racing auto-login) and nothing re-logged in. (7) AccountSelector only set local state; nothing called PUT /session. (2) useSession read import.meta.env.VITE_CAPITAL_USER/PASSWORD, which Vite inlines into the bundle."
fix: "ws-manager: socket-identity guards, idempotent connect per env|cst|token, handler-detaching teardown, timers cleared in disconnect/onopen/connect, 10s-stable backoff reset, 5-min streaming ping, cross-cancelling sub/unsub batches. client.ts: single-flight re-login on 401 for requests carrying the current token + one ky.retry, account restore, failure -> clear + toast; createSession/switchSessionAccount primitives; import.meta.env.MODE. useSessionStore.setSession (atomic). useTradeStore.resetTradeState + generation guards in the two syncs. session-lifecycle.ts: owner-scoped reset subscriber + switchAccount. useSession: one stream effect, login-before-replace, empty login body. AccountSelector: PUT /session via switchAccount with revert + toast. AccountHeader: no keepPreviousData. App: watchlist sync after auth. EnvToggle: failure toast."
verification:
  target_test: { result: pass }
  mutation_check: { result: pass, reason_if_skipped: "Stryker not configured; manual mutants used instead", mutant_killed: "generation guards (2/2 killed); owner refinement rule (killed after test fix); credential scan (planted probe detected)" }
  no_op_deletion: { result: pass, deletion_justified_by_rca: true, note: "deleted: useSession effect 2 (redundant syncEnvironment - RCA B1), VITE_ credential fallback (RCA 2), keepPreviousData (RCA 14), clearTokens-before-login (RCA 14), unconditional clearTokens on 401 (replaced by recovery)" }
  adjacent_tests: { result: pass, suites_run: ["full vitest: 61 files / 238 tests"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, note: "every new test was run RED against the pre-fix code first (recorded above), then GREEN after the fix" }
  guardrail_verdict: accepted
  oracle_type: specified
files_changed:
  - src/lib/ws-manager.ts
  - src/services/client.ts
  - src/store/useSessionStore.ts
  - src/store/useTradeStore.ts
  - src/lib/session-lifecycle.ts
  - src/hooks/useSession.ts
  - src/components/AccountSelector.tsx
  - src/components/AccountHeader.tsx
  - src/components/EnvToggle.tsx
  - src/services/account.ts
  - src/App.tsx
tests_added:
  - tests/unit/ws-lifecycle.test.ts
  - src/services/client.session.test.ts
  - src/store/useTradeStore.reset.test.ts
  - src/hooks/useSession.lifecycle.test.tsx
  - src/lib/session-lifecycle.test.ts
  - src/components/AccountSelector.test.tsx
  - src/components/AccountHeader.test.tsx (1 new case)
  - src/App.session-order.test.tsx
