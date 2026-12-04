---
status: awaiting_human_verify
trigger: "fetchSessionAccount() in src/services/client.ts calls api.get('session'), but api/session.ts's new allow-list permits only POST and PUT on /session, so through the local proxy it gets 405 and always returns null. The app can never learn the active account from the broker: a lost account-switch answer leads to a fresh login, and account restore during re-login with no definite answer disconnects the session."
created: 2026-12-04T16:35:00Z
updated: 2026-12-04T18:15:00Z
---

## Current Focus
<!-- OVERWRITE on each update - reflects NOW -->

follow_up: "caller asked to close the residual risk (blind spot 2), taking the safe option. Base fast-forwarded to ebfee88 (the first fix is merged)"
bug_class: Concurrency (an unanswered switch PUT racing the follow-up GET); reproduced deterministically by ordering the faked broker
hypothesis: CONFIRMED - after a switch PUT with no definite answer, switchAccount and restoreAccount take a GET naming a non-requested account as final, but the broker can still apply the PUT afterwards, leaving the app on a session whose account is not the one shown
test: tests/api/client-proxy.test.ts with broker fates "applied late", "no answer yet" (real client timeout), "moved elsewhere"; oracle is shown account == broker account for the published session
expecting: (observed) red on ebfee88 - the app stays on cst-0 (switch) or on the login's account (re-login)
next_action: fix applied and gates green; human verification on the DEMO account (Resolution.human_verification, read-only), then run archive_session

follow_up_tdd:
  red: "13 failed | 65 passed (78) across client-proxy, session-lifecycle.switch and client.account-replay"
  note: "caller asked for TDD and a commit in one run; RED and GREEN in this session"

follow_up_reasoning_checkpoint:
  hypothesis: "a GET answered while a switch PUT is unanswered is only a snapshot; treating a non-requested account in it as final lets the app show an account the session may leave"
  confirming_evidence:
    - "broker applying the switch after answering GET: app kept cst-0 showing ACC-A while the broker had cst-0 on ACC-B"
    - "real client timeout on the PUT, broker applying afterwards: same mismatch"
    - "same on re-login restore: session published on the login's account and left connected"
  falsification_test: "shown account equal to the broker's account for the published session in the late-apply runs on unfixed code would disprove it"
  fix_rationale: "only the requested account is stable under a late apply; every other answer leads to replacing the session (switch) or disconnecting (re-login restore), as before GET was allowed"
  blind_spots:
    - "assumes a switch is bound to the session (CST) it was sent on, so it cannot move a newer login; not verified against the real broker"
    - "while the PUT is unanswered and the new login is running, the old session is still in use"
  candidate_causes:
    - "code: snapshot treated as final in both recovery paths (CONFIRMED)"
    - "config: 10s client timeout on PUT, so the client can give up while the proxy is still waiting on the broker (CONFIRMED as a trigger)"
    - "environment: broker latency or a lost response between proxy and broker (trigger)"
    - "data: a report naming a third account (same treatment)"
  and_gate: "yes: needs an unanswered PUT, a later apply at the broker, and the client accepting the earlier report. Only the last is under the app's control and it is the one fixed"

## Symptoms
<!-- Written during gathering, then IMMUTABLE -->

expected: |
  fetchSessionAccount() learns the active account from the broker (GET /session) through the local proxy.
  A lost account-switch answer is resolved by asking the broker; account restore during re-login with no
  definite answer is confirmed (or refuted) by the broker instead of disconnecting.
actual: |
  The local proxy answers GET /api/session with 405, so fetchSessionAccount() always returns null:
  a lost account-switch answer leads to a fresh login, and account restore during re-login with no
  definite answer disconnects the session.
errors: HTTP 405 PROXY_METHOD_NOT_ALLOWED on GET /api/session
reproduction: call fetchSessionAccount() with /api requests routed through scripts/api-middleware + api/session.ts
started: integration of two separately merged fixes (local-api-hardening allow-list; order-failure-reporting GET /session) on fix/code-review-sweep @ 474fc43

## Eliminated
<!-- APPEND only -->

- hypothesis: the Host/Origin guard or LIVE gate refuses the GET
  evidence: the refusal recorded on unfixed code is PROXY_METHOD_NOT_ALLOWED; a same-origin DEMO request passes both
  timestamp: 2026-12-04T16:48:00Z

- hypothesis: other client calls are refused by an allow-list too
  evidence: the other 26 rows of the new table and the counter-order sequence pass on unfixed code
  timestamp: 2026-12-04T16:48:00Z

## Evidence
<!-- APPEND only -->

- timestamp: 2026-12-04T16:36:00Z
  checked: api/session.ts ROUTES, api/_security.ts authorizeRoute, src/services/client.ts fetchSessionAccount / restoreAccount, src/lib/session-lifecycle.ts switchAccount
  found: ROUTES = POST, PUT only. fetchSessionAccount uses throwHttpErrors false and maps any non-ok answer to null. Both recovery paths depend on it.
  implication: H1 confirmed by reading; needs a test through the real handler

- timestamp: 2026-12-04T16:38:00Z
  checked: why both suites passed
  found: client.account-replay.test.ts and session-lifecycle.switch.test.ts answer GET */api/session from MSW; route-allowlist.test.ts lists GET /api/session as refused and its forwarding table has no fetchSessionAccount row
  implication: no test joined the real client to the real handler for this call

- timestamp: 2026-12-04T16:42:00Z
  checked: every call into /api from src (services/*, client.ts, useSession, EnvToggle, session-lifecycle, stores, components) against each handler's ROUTES; order bodies built by useTradeStore/trade.ts against api/order.ts schemas
  found: only GET /session is refused. All other method+path pairs are listed. marketApi.fetchMarketDetails, GET config, fetchLivePositions, flattenPosition and the counter-order sequence are allowed but absent from the forwarding table.
  implication: one mismatch; the new test should hold a row for every service method and fail when a method has none

- timestamp: 2026-12-04T16:44:00Z
  checked: header and query handling in api/session.ts and forwardUpstreamHeaders; Capital.com GET /api/v1/session sample (open-api.capital.com via web search)
  found: the session handler drops the query string; forwardUpstreamHeaders copies every upstream header except hop-by-hop and access-control-*, so cst, x-security-token, set-cookie (e.g. Cloudflare) or cache headers on a GET answer would reach the browser. Documented body: clientId, accountId, timezoneOffset, locale, currency, streamEndpoint (not verified against the real broker).
  implication: opening GET must narrow the forwarded response headers; the client needs only status and body

- timestamp: 2026-12-04T16:47:00Z
  checked: tests/api/client-proxy.test.ts on the unfixed handler (RED)
  found: 15 failed | 30 passed (45); every failure involves GET /api/session answered 405
  implication: bug and both symptoms reproduced through the real proxy

- timestamp: 2026-12-04T17:00:00Z
  checked: strict tsc over api/session.ts (api/ is outside the tsc -p . gate)
  found: the first version of the GET header narrowing had 2 TS2322 errors; replaced by filtering the upstream header entries, then clean
  implication: the project gate alone does not type-check api/

- timestamp: 2026-12-04T18:07:00Z
  checked: follow-up RED on ebfee88 (client-proxy, session-lifecycle.switch, client.account-replay)
  found: 13 failed | 65 passed (78). With the broker applying the switch after the GET, or after a real client timeout, the app kept a session whose broker account differed from the one shown; re-login published a non-requested account and stayed connected
  implication: residual risk reproduced in both recovery paths

## Resolution
<!-- OVERWRITE as understanding evolves -->

root_cause: "api/session.ts allow-list omitted GET on /session although fetchSessionAccount reads it: two branches merged separately (the allow-list and the caller), and no test joined the real client to the real handler"
fix: |
  - api/session.ts: ROUTES allows GET, POST, PUT on exactly /api/v1/session; a GET answer passes back only content-type / content-encoding and sets Cache-Control: no-store (no tokens, cookies or broker caching headers). Credential injection stays POST-only; Host/Origin guard and LIVE gate unchanged; POST/PUT header forwarding unchanged.
  - tests/api/client-proxy.test.ts (new): real client -> real middleware and handlers -> faked broker; recovery scenarios, GET read-only checks, one row per app call, and a check that every service method has a row
  - tests/api/route-allowlist.test.ts: GET /api/session moved to the forwarded table; more refusals added (HEAD, OPTIONS, DELETE alias, trailing slash, encryptionKey and positions sub-paths)
  - tests/api/live-gate.test.ts: GET session row; tests/api/proxy.test.ts: Allow header value
  - separate commit requested by the caller: vitest.config.ts exclude widened (af28614)
oracle_type: specified
other_mismatches: "none: every other method+path the app sends is allowed, and order bodies pass api/order.ts schemas"
verification:
  target_test: { result: pass }
  mutation_check: { result: skipped, reason_if_skipped: "Stryker is not installed; manual mutant (GET header narrowing disabled) was killed by 'hands back the body only'" }
  no_op_deletion: { result: pass }
  adjacent_tests: { result: pass, suites_run: ["npm test and the exclude-flag vitest command: 120 files / 1884 tests", "new file repeated 10 times: 0 failures"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, method: "api/session.ts restored to HEAD: 21 failed | 225 passed in tests/api; fix restored" }
  other_gates: "tsc --noEmit -p . clean; strict tsc over api/session.ts and api/_security.ts clean"
  guardrail_verdict: accepted
follow_up:
  root_cause: "after a switch PUT with no definite answer, switchAccount and restoreAccount treated a GET naming a non-requested account as final; the broker can still apply the PUT after that read"
  fix: |
    - src/lib/session-lifecycle.ts: without a definite refusal only a GET naming the requested account confirms; anything else (old, third, unreadable) logs in again, which restores the selected account on a new session or disconnects
    - src/services/client.ts restoreAccount: same rule during re-login, where the other outcome is disconnect (nothing replayed)
    - definite refusals behave as before in both paths
  decision: "a report naming a third account is treated like the old account (the pending switch may overtake it); one existing account-replay test used HTTP 500 as a 'refusal' and now uses 400, with a 500 case added that disconnects"
  verification:
    target_test: { result: pass }
    mutation_check: { result: skipped, reason_if_skipped: "Stryker is not installed" }
    no_op_deletion: { result: pass, note: "the removed publish of a reported non-requested account is the behaviour being fixed" }
    adjacent_tests: { result: pass, suites_run: ["npm test and the exclude-flag vitest command: 120 files / 1895 tests", "three recovery files repeated 10 times: 0 failures"] }
    revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, method: "reverting client.ts alone: 7 failed | 71 passed; reverting session-lifecycle.ts alone: 7 failed | 71 passed" }
    other_gates: "tsc --noEmit -p . clean"
    guardrail_verdict: accepted
blind_spots:
  - "no call to the real broker and no browser run; GET /api/v1/session returning accountId rests on public documentation and existing client code"
  - "assumes a switch is bound to the session (CST) it was sent on, so a late apply cannot move a newer login; not verified against the real broker"
  - "while a switch is unanswered and the new login is running, the old session is still in use: an order submitted then goes on it (also true during the PUT itself, and before GET was allowed). Blocking order entry for that window was not done"
human_verification: |
  DEMO only, read-only. npm run dev, log in, then in the browser console:
  const s = __sessionStore.getState();
  await fetch('/api/session', { headers: { CST: s.cst, 'X-SECURITY-TOKEN': s.securityToken } }).then(r => r.json())
  Expect HTTP 200 and an accountId equal to the account shown in the account selector.
files_changed:
  - api/session.ts
  - tests/api/client-proxy.test.ts
  - tests/api/route-allowlist.test.ts
  - tests/api/live-gate.test.ts
  - tests/api/proxy.test.ts
  - vitest.config.ts
  - src/services/client.ts
  - src/lib/session-lifecycle.ts
  - src/lib/session-lifecycle.switch.test.ts
  - src/services/client.account-replay.test.ts
