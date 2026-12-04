---
status: awaiting_human_verify
trigger: "Harden the local Capital.com proxy: CORS/Host/Origin, LIVE gating, method/path allow-lists, ping keep-alive + EnvToggle, debug endpoint/error injection/body logging removal, Zod v4 err.issues"
created: 2026-12-04T09:00:00Z
updated: 2026-12-04T16:15:00Z
---

## Current Focus

hypothesis: CONFIRMED - the /api middleware and handlers applied no caller, route or environment restrictions
bug_class: Bohrbug (deterministic, code + config)
next_action: human verification with the real .env.local in the main checkout - DEMO login, order round trip, watchlist edit; set ALLOW_LIVE_TRADING=true only if LIVE is wanted

reasoning_checkpoint:
  hypothesis: "Anyone who could reach the server could use the owner's credentials and forward arbitrary broker calls, because the handlers were written for a serverless deployment (wildcard CORS, pass-through paths, trusted X-Environment) and the local plugin middleware runs before Vite's host/CORS checks."
  confirming_evidence:
    - "live probe on unfixed server: Host evil.example -> 200 with ACAO *"
    - "failing tests before each fix (25 origin/CORS, 15 LIVE, 6 ping/EnvToggle, 64 allow-list, 17 debug/log/echo, 2 Zod)"
  falsification_test: "a foreign Host/Origin, LIVE without the flag, or an unlisted route still reaching a handler or the broker after the fix"
  fix_rationale: "guard the caller in the one middleware every /api request passes; guard environment and route in the handlers that talk to the broker"
  blind_spots: "no real credentials used: real login, real keep-alive 200, real order round trip and real Capital.com epic/deal id formats are unverified; Playwright e2e not run"
  candidate_causes:
    - "code: handlers forward any method/path/environment (CONFIRMED)"
    - "config: Vite default cors allows other localhost origins; plugin runs before host check (CONFIRMED)"
    - "environment: VITE_ prefix on the credential fallback publishes it to the browser in dev (CONFIRMED, unreported)"
  and_gate: "no single AND condition; these are independent contributing causes, each fixed and tested separately"

## Symptoms

expected: only the app itself (same origin, loopback host) can use /api; only the calls the app makes are forwarded; LIVE needs an explicit server opt-in; keep-alive works; LIVE toggle reflects a real server answer; no debug endpoint, error injection, body/identifier logging or internal error echo
actual: wildcard CORS on every proxy; /api/session injects owner credentials for any caller; any method/path forwarded; X-Environment LIVE honoured unconditionally; api/ping.ts proxies /ping; EnvToggle expects {env} from ping so LIVE is always disabled; api/debug.ts and x-inject-error served; request bodies and identifier logged; internal error messages echoed; order.ts reads err.errors
errors: tsc TS2322 in src/components/EnvToggle.tsx(60) (style jsx)
reproduction: see Evidence
started: handlers written for a serverless deployment; now served locally by scripts/vite-api-plugin.ts

## Eliminated

- hypothesis: Vite's own host check already protects /api from DNS rebinding
  evidence: configureServer / configurePreviewServer middlewares are added before Vite's cors and hostCheck middlewares (Vite 5.4.21); the live probe with Host evil.example reached /api/debug
  timestamp: 2026-12-04T09:15:00Z

## Evidence

- timestamp: 2026-12-04T09:00:00Z
  checked: baseline at 667ed5f (fast-forwarded from 69427b1)
  found: vitest 95 files / 677 tests pass; tsc --noEmit -p . reports 10 errors (3 of them style-jsx, 1 in EnvToggle.tsx)
  implication: gate reference

- timestamp: 2026-12-04T09:00:00Z
  checked: every client call into /api (src/services/*, useSession, EnvToggle, ws-manager, tests/e2e)
  found: POST+PUT session; GET ping; GET accounts/v1/accounts; GET market/v1/prices/{epic}, market/v1/markets; GET watchlist, watchlist/{id}; PUT watchlist/{id}; DELETE watchlist/{id}/{epic}; order GET/POST v1/positions, PUT/DELETE v1/positions/{dealId}, GET/POST v1/workingorders, DELETE v1/workingorders/{id}, GET v1/confirms/{ref}, GET v1/history/activity
  implication: this is the complete allow-list

- timestamp: 2026-12-04T09:00:00Z
  checked: api/session.ts sub-path handling
  found: /api/session/v1/positions mapped to upstream /api/v1/positions, so the session handler was also an unvalidated pass-through (not in the reported list)
  implication: session needs an allow-list too

- timestamp: 2026-12-04T09:15:00Z
  checked: unfixed `vite` dev server on 127.0.0.1:3021 with fake env vars, raw HTTP probes
  found: Host evil.example -> /api/debug 200, ACAO *; Origin http://evil.example -> 200, ACAO *; foreign preflight on /api/session -> 200, ACAO *; x-inject-error 418 -> 418 mock body
  implication: items 1 and 5 reproduced end to end

- timestamp: 2026-12-04T09:15:00Z
  checked: same server, GET /src/services/client.ts
  found: module body contained the value of VITE_CAPITAL_PASSWORD (Vite injects import.meta.env with every VITE_* var in dev); with Origin http://localhost:9999 it was answered with Access-Control-Allow-Origin for that origin
  implication: NOT in the reported list. The server-side fallback that must be kept was also published to the browser

- timestamp: 2026-12-04T16:00:00Z
  checked: fixed dev server and fixed build + preview server on 127.0.0.1:3021 with fake env vars; server stopped afterwards
  found: foreign Host/Origin/preflight 403 without CORS headers; 127.0.0.1 and localhost origins 200; /api/debug 404; LIVE 403; POST market/session v1/positions 403; %2e%2e traversal 403; keep-alive logged as forwarded to /api/v1/ping (broker answers error.null.client.token without a session); dev source modules contain neither fake credential and keep import.meta.env.MODE; no fake secret in the built bundle
  implication: fixes hold in both servers

## Resolution

root_cause: "handlers inherited from a serverless deployment trusted every caller, method, path and environment; the local middleware ran ahead of Vite's host check; api/ping.ts used the wrong upstream path and EnvToggle expected a response shape that never existed; debug/test features and body/identifier logging shipped in the served app; order.ts used the Zod v3 error field; VITE_-prefixed credential fallbacks were exposed through import.meta.env"
fix: |
  - scripts/request-guard.ts + api-middleware.ts: loopback Host and own Origin only; no CORS headers (upstream ones stripped); server/preview cors false
  - api/_security.ts: LIVE needs ALLOW_LIVE_TRADING=true; per-handler method/path allow-lists; traversal rejection; refusals are 403/405 never 404
  - api/ping.ts -> /api/v1/ping; new GET /api/config; EnvToggle reads liveTradingAllowed
  - api/debug.ts and x-inject-error removed; no body/identifier/raw validation error logs; generic 500/502 messages
  - order.ts uses err.issues, refuses empty POST/PUT bodies; unused Readable import removed
  - scripts/client-env.ts: VITE_CAPITAL_* and VITE_CF_ACCESS_* withheld from the client env
oracle_type: specified
decisions:
  - tdd_mode red/green was run inside one session (caller asked not to block); red results recorded per item
  - session allows POST and PUT only (the app never calls GET or DELETE /session)
  - LIVE flag must be exactly "true"
  - LIVE answer comes from a new local endpoint (/api/config) because ping needs a session
  - VITE_CAPITAL_USER / VITE_CAPITAL_PASSWORD server fallback kept
  - client env withholding added although not requested (separate commit, can be dropped alone)
verification:
  target_test: { result: pass }
  mutation_check: { result: skipped, reason_if_skipped: "Stryker is not installed" }
  no_op_deletion: { result: flagged, deletion_justified_by_rca: true }
  adjacent_tests: { result: pass, suites_run: ["full vitest gate: 101 files / 867 tests, no unhandled errors"] }
  revert_and_reconfirm: { result: pass, bug_returned_on_revert: true, fixed_on_reapply: true, method: "each item's tests ran red on the code without its fix and green with it; before/after live probes" }
  other_gates: "tsc --noEmit -p . 9 errors (baseline 10, none new); separate strict tsc over api/, scripts/ and vite.config.ts clean; vite build to a temp dir succeeds"
  guardrail_verdict: accepted
files_changed:
  - api/_security.ts
  - api/_utils.ts
  - api/accounts.ts
  - api/config.ts
  - api/debug.ts (deleted)
  - api/market.ts
  - api/order.ts
  - api/order.test.ts
  - api/ping.ts
  - api/session.ts
  - api/watchlist.ts
  - scripts/api-middleware.ts
  - scripts/api-routes.ts
  - scripts/api-routes.test.ts
  - scripts/client-env.ts
  - scripts/client-env.test.ts
  - scripts/request-guard.ts
  - scripts/vite-api-plugin.ts
  - src/components/EnvToggle.tsx
  - src/components/EnvToggle.test.tsx
  - tests/setup.ts
  - tests/api/*
  - vite.config.ts
  - README.md
