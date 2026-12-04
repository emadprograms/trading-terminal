---
status: awaiting_human_verify
trigger: "fetchSessionAccount() in src/services/client.ts calls api.get('session'), but api/session.ts's new allow-list permits only POST and PUT on /session, so through the local proxy it gets 405 and always returns null. The app can never learn the active account from the broker: a lost account-switch answer leads to a fresh login, and account restore during re-login with no definite answer disconnects the session."
created: 2026-12-04T16:35:00Z
updated: 2026-12-04T17:05:00Z
---

## Current Focus
<!-- OVERWRITE on each update - reflects NOW -->

bug_class: Bohrbug (deterministic). Phase 1.25 SBFL skipped (suite green at 474fc43, no failing test to rank)
known_pattern_candidate: none (no .planning/debug/knowledge-base.md; MemPalace not used)
hypothesis: CONFIRMED - api/session.ts ROUTES omits GET, so authorizeRoute answers 405 and fetchSessionAccount returns null
test: tests/api/client-proxy.test.ts - the real client driving the real /api middleware and handlers, only the broker (undici) faked; proxy reply headers passed back unchanged
expecting: (observed) on unfixed code the GET is refused (405), the broker never sees it and the recovery scenarios disconnect or re-login
next_action: human verification on the DEMO account (Resolution.human_verification, read-only); after confirmation run archive_session (move to resolved/, append knowledge base)

tdd_checkpoint:
  test_file: tests/api/client-proxy.test.ts
  test_name: "the app can ask the broker which account is active > reads it with the stored session (plus 14 others)"
  status: green (after fix; red result below)
  failure_output: "15 failed | 30 passed (45); expected null to be 'ACC-B'; GET /api/session PROXY_METHOD_NOT_ALLOWED; lost switch answer produced a new login (cst-2 instead of cst-0)"
  note: "caller asked for fix, gates and commit in one run, so RED and GREEN run in this session without returning a TDD checkpoint"

reasoning_checkpoint:
  hypothesis: "fetchSessionAccount always returns null through the proxy because the session handler's allow-list omits GET, so authorizeRoute answers 405 before the broker is called and the client maps any non-ok answer to null"
  confirming_evidence:
    - "ROUTES in api/session.ts lists POST and PUT only"
    - "real client through real handler: GET /api/session answered PROXY_METHOD_NOT_ALLOWED, broker (faked undici) never called"
    - "same run reproduces both symptoms: new login after a lost switch answer, disconnect during re-login"
  falsification_test: "a GET reaching the faked broker on unfixed code, or the recovery scenarios passing there, would disprove it"
  fix_rationale: "adding GET to the one exact-path route restores the read the client already makes; guard, LIVE gate and POST-only credential injection are unchanged; the GET answer is limited to content headers so the newly opened read cannot hand out tokens or cookies"
  blind_spots:
    - "no real broker call: GET /api/v1/session shape and headers come from public documentation and existing client code"
    - "a switch PUT still in flight at the broker when the following GET is answered would be reported as not done; this path was unreachable before"
  candidate_causes:
    - "code: allow-list entry omits GET (CONFIRMED)"
    - "environment/process: two branches merged separately, one adding the caller and one the allow-list, each green alone (CONFIRMED as why it shipped)"
    - "data/test data: tests mocked /api itself and listed GET /api/session as refused (CONFIRMED as why it was not caught)"
    - "config: Host/Origin guard or LIVE gate refusing the GET (eliminated)"
  and_gate: "no: the missing method alone produces the 405; the other items explain why it went unnoticed"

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
blind_spots:
  - "no call to the real broker and no browser run; GET /api/v1/session returning accountId rests on public documentation and existing client code"
  - "newly reachable: if a switch PUT times out at the client while the broker is still applying it, an immediate GET can name the old account. Before this fix that path logged in again instead. Not changed here"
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
