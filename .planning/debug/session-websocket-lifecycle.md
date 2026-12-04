---
status: investigating
trigger: "Reviewer-verified session/WebSocket lifecycle defects: B1 duplicate WebSocket per login (+B1a disconnect doesn't cancel reconnect), B3 subscribe/unsubscribe batches don't cancel, reconnect tight loop + single streaming ping, 14 env/account switch stale state + failed switch logs out, 15 expired session never recovered (+ watchlist 401 race), 7 account selector doesn't switch Capital.com account, 2 VITE_ credentials inlined into client bundle, plus tsc errors in src/services/client.ts"
created: 2026-12-04T06:00:00Z
updated: 2026-12-04T06:00:00Z
---

## Current Focus

hypothesis: WS defects confirmed (see Evidence). Fixing ws-manager.ts: socket-identity guards, idempotent connect keyed on env|cst|token, teardown that detaches handlers, reconnect timer cleared in disconnect/onopen/connect, stable-timer backoff reset, periodic 5-min streaming ping, B3 cross-cancel of pending batches.
test: tests/unit/ws-lifecycle.test.ts must go green; tests/unit/ws-manager.test.ts must stay green
expecting: 12/12 green
next_action: edit src/lib/ws-manager.ts, then run both ws test files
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

## Resolution

root_cause:
fix:
verification:
files_changed: []
