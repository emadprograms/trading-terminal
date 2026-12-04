---
status: awaiting_human_verify
trigger: "npm run dev shows Disconnected; GET /api/ping on Vite dev returns raw TS source of api/ping.ts (text/javascript) instead of executing the handler"
created: 2026-12-04T06:00:00Z
updated: 2026-12-04T07:10:00Z
---

## Current Focus

hypothesis: CONFIRMED - nothing serves /api in `npm run dev` since c503af2; Vite's transform middleware maps /api/ping -> <root>/api/ping.ts and serves the transformed module source
bug_class: Bohrbug (deterministic config regression)
next_action: human verification with the real .env.local in the main checkout (`npm run dev`, log in, header shows ONLINE)

reasoning_checkpoint:
  hypothesis: "The app shows Disconnected because POST /api/session never reaches a handler: Vite has no /api middleware since c503af2, so /api/* falls through to Vite's transform middleware (serving api/*.ts as JS), login never yields CST/X-SECURITY-TOKEN, and the Capital.com WebSocket never connects (header = isAuthenticated && isWsConnected)."
  confirming_evidence:
    - "git show c503af2 -- vite.config.ts: server.proxy['/api'] removed, nothing added in its place"
    - "Manager repro: GET /api/ping -> 200 text/javascript (module source)"
    - "After adding the plugin: /api/ping -> application/json from the handler; POST /api/session reaches Capital.com (401 error.invalid.api.key with a fake key, 33-byte body forwarded)"
  falsification_test: "If, with the plugin in place, /api/* still returned text/javascript or the handler logs showed no request, the hypothesis would be wrong."
  fix_rationale: "Restores the missing server side of /api inside the Vite process (dev + preview) instead of requiring the Vercel CLI; handlers run unmodified with original req.url so their sub-path derivation is identical to the deployed behavior."
  blind_spots: "Not verified with the real .env.local credentials (secret-read guard blocks access from the worktree); end-to-end login + WebSocket ONLINE state needs human check."
  candidate_causes:
    - "config: Vite has no /api middleware/proxy (CONFIRMED)"
    - "environment: CAPITAL_* keys not in process.env for handlers - Vite only exposes VITE_* to the client and never loads .env files into process.env (CONFIRMED as a second required condition; fixed by loadServerEnv)"
    - "code: handler path derivation wrong (ELIMINATED - logs show correct Capital.com targets)"
  and_gate: "yes - even with routing restored, handlers would 500 'API key not configured' unless .env.local values are copied into process.env; both are fixed."

## Symptoms

expected: `npm run dev` (Vite on port 3001) gives a working app that connects to Capital.com using keys in `.env.local`.
actual: app shows "Disconnected". GET http://localhost:3001/api/ping returns 200 text/javascript - Vite serves the raw TypeScript source of api/ping.ts instead of executing it (also leaks server source in dev).
errors: none server-side; client sees non-JSON response
reproduction: npm run dev; curl -i http://localhost:3001/api/ping
started: commit c503af2 (2026-06-06) removed the /api proxy from vite.config.ts

## Eliminated

- hypothesis: handlers derive the Capital.com path incorrectly when served locally
  evidence: dev logs show /api/market/v1/prices/US100 -> /api/v1/prices/US100, /api/accounts/v1/accounts -> /api/v1/accounts, /api/watchlist/123 -> /api/v1/watchlists/123, /api/session/v1/session -> /api/v1/session; /api/debug/x?y=1 echoes url "/api/debug/x?y=1" (original URL preserved)
  timestamp: 2026-12-04T05:56:00Z

## Evidence

- timestamp: 2026-12-04T06:00:00Z
  checked: git show c503af2 -- vite.config.ts
  found: server.proxy['/api'] -> https://proxy.scanner-backend.uk removed; replaced by comment "Local development now relies on Vercel dev or direct /api handlers". Nothing else serves /api.
  implication: in dev, /api/* falls through to Vite's transform middleware, which maps /api/ping to <root>/api/ping.ts and serves transformed source.

- timestamp: 2026-12-04T06:00:00Z
  checked: api/_utils.ts, session.ts, order.ts, market.ts, accounts.ts, watchlist.ts, ping.ts, debug.ts
  found: handlers use only Node IncomingMessage/ServerResponse APIs (req.url, req.method, req.headers, res.statusCode, res.setHeader, res.end, res.headersSent, stream pipe). Body: req.body if defined (Vercel-only), else request stream. Sub-path derived via req.url.replace(/^\/api\/<name>/, '') - requires the ORIGINAL url. No Vercel helpers (req.query, res.status/json/send) used.
  implication: adapter passes raw Node req/res; must not mount via middlewares.use('/api', ...) (connect strips the prefix).

- timestamp: 2026-12-04T06:00:00Z
  checked: vercel.json rewrites
  found: /api/{session,market,order,accounts,debug,watchlist}/:path* -> /api/<name>; exact /api/<name> served by api/<name>.ts
  implication: route resolver = first segment after /api names the handler; sub-paths only for the 6 prefixes.

- timestamp: 2026-12-04T06:05:00Z
  checked: Vite 5.4.21 handleHMRUpdate/updateModules/propagateUpdate
  found: an SSR-only module with no importers is a propagation dead end -> full browser reload on every api/*.ts edit; moduleGraph.onFileChange already invalidates the module and its importers (ssrModule = null)
  implication: plugin returns [] from handleHotUpdate for api/ files - next request re-loads the handler, browser is not reloaded (verified: 0 "page reload" log lines; _utils.ts edit propagated to ping.ts)

- timestamp: 2026-12-04T06:10:00Z
  checked: Vite loadEnv source
  found: with prefix '' loadEnv merges process.env over file values, and Vite re-imports the config on .env change
  implication: injected keys tracked on globalThis and cleared in the `config` hook + before each load, so .env.local edits apply after Vite's auto-restart (verified: client VITE_ marker one->two, server key PRESENT->MISSING)

- timestamp: 2026-12-04T06:20:00Z
  checked: dev (vite --port 3011) and preview (vite build + vite preview --port 3011) with a fake CAPITAL_API_KEY_DEMO
  found: /api/ping JSON (Capital.com 400 error.null.client.token); /api/_utils, /api/_utils.ts, /api/order.test.ts, /api/ping.ts, /api/nope, /api -> 404 application/json; GET+POST /api/session reach Capital.com (400/401); order validation 400 proves body streaming; throwing handler -> 500 {"error":"Internal Server Error"} with no stack; listener bound to 127.0.0.1 only
  implication: fix verified in both servers

- timestamp: 2026-12-04T07:12:00Z
  checked: revert check - same worktree served by Vite with a config lacking the plugin
  found: /api/ping -> 200 text/javascript, body starts `import { proxyRequest } from "/api/_utils.ts";`
  implication: original symptom returns without the plugin; the plugin is what fixes it

## Resolution

root_cause: Commit c503af2 removed the Vite /api proxy and nothing replaced it for local runs (Vercel CLI not installed), so /api/* fell through to Vite's transform middleware which served api/*.ts source as JS; additionally nothing loaded .env.local into process.env for the server-side handlers.
fix: scripts/vite-api-plugin.ts (configureServer + configurePreviewServer) loads .env files into process.env (no override of real env vars, refreshed on restart), routes /api/* via scripts/api-routes.ts resolveApiRoute (same mapping as the old rewrites, rejects _private/test/extension/traversal names) to api/<name>.ts loaded with ssrLoadModule (dev) or an internal middleware-mode Vite loader (preview), passes the raw Node req/res with the original URL, 404 JSON for unknown routes, 500 JSON without details on throw; no browser reload on api edits. vite.config.ts binds dev+preview to 127.0.0.1:3001; `npm start` = vite build && vite preview. Vercel removed (vercel.json, verify-deployment script, bodyParser config exports, req.body pre-parsed branches, mentions).
verification: vitest 55 files / 223 tests green (baseline 54/194 + new scripts/api-routes.test.ts 29 tests); tsc -p . 19 errors (= baseline); strict tsc on plugin/config/api files clean; curl matrix above on dev and preview.
oracle_type: specified (route table from the former rewrites; status/content-type contracts from the brief)
files_changed: [scripts/vite-api-plugin.ts, scripts/api-routes.ts, scripts/api-routes.test.ts, vite.config.ts, package.json, README.md, api/_utils.ts, api/session.ts, api/accounts.ts, api/market.ts, api/order.ts, api/watchlist.ts, api/debug.ts, src/services/client.ts, src/lib/api-utils.test.ts, tests/e2e/critical-path.spec.ts, tests/e2e/live-api.spec.ts, tests/e2e/stress-test.ts, vercel.json (deleted), scripts/verify-deployment.js (deleted)]
