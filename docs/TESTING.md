# Testing

`npm test` runs Vitest only and is the everyday command. A bare `npx playwright test` runs only the `mocked` Playwright project, in which broker traffic that a spec does not mock is blocked.

> **Warning: the opt-in browser specs act on real broker accounts.** Setting `E2E_ALLOW_DEMO_BROKER=true` adds specs that change your real **demo** account, and the LIVE opt-in adds a spec that logs in to your **LIVE** (real money) account. Read a spec before opting in to it (see [Playwright specs and the broker](#playwright-specs-and-the-broker)).

## Test framework and setup

| Tool | Version (`package.json`) | Used for | Config |
|------|--------------------------|----------|--------|
| Vitest | `^4.1.7` | Unit, hook, component, integration, API proxy and performance tests | `vitest.config.ts` |
| jsdom | `^29.1.1` | DOM environment for Vitest | `vitest.config.ts` |
| React Testing Library | `@testing-library/react ^16.3.2`, `@testing-library/jest-dom ^6.9.1` | Rendering components and hooks, DOM matchers | `tests/setup.ts` |
| MSW | `^2.14.6` | Mocking HTTP requests in Vitest | `tests/setup.ts` |
| Playwright | `@playwright/test ^1.60.0` | Browser specs (Chromium) | `playwright.config.ts` |

Install dependencies once.

```bash
npm install
```

Playwright also needs a browser binary.

```bash
npx playwright install chromium
```

Vitest needs no broker credentials for its mocked tests, and neither does the default Playwright project. The opt-in broker specs do. See [CONFIGURATION.md](CONFIGURATION.md) for environment variables.

### Vitest configuration

`vitest.config.ts` sets `globals: true`, the `jsdom` environment and `tests/setup.ts` as the setup file. Its exclude list keeps Vitest's default exclusions and adds `dist`, `.idea`, `.cache`, `.claude/**`, `tests/e2e/**`, `tests/live/**` and `**/*.spec.ts`, so Playwright files are not part of the Vitest run.

`tests/setup.ts` runs before every test file and provides:

- `@testing-library/jest-dom` matchers.
- Stand-ins for browser APIs: `ResizeObserver`, `localStorage`, `sessionStorage`, `window.matchMedia` and `HTMLCanvasElement.prototype.getContext`.
- A shared MSW server, exported as `server`, with default handlers for `POST */session`, `GET */accounts`, `GET */ping` and `GET */api/config` (which reports `liveTradingAllowed: false`). Handlers added during a test are reset after each test.

The MSW server uses `onUnhandledRequest: 'warn'`. A request with no matching handler prints a warning and is **not** blocked, so mock every request your test makes.

## Running tests

### Vitest

Run the whole Vitest suite once (`vitest run`):

```bash
npm test
```

Watch mode (`vitest`):

```bash
npm run test:watch
```

A single file, or every file under a directory:

```bash
npx vitest run src/services/trade.test.ts
npx vitest run tests/api
```

Tests whose name matches a pattern:

```bash
npx vitest run -t "re-authenticates"
```

The suite includes `tests/performance/`, some of which assert on elapsed time. Results there can depend on how busy the machine is.

The chart CPU savings described in `docs/ARCHITECTURE.md` are covered by `tests/unit/cpuUsage.test.tsx` and `tests/unit/cpuFix.paths.test.tsx` (each changed path gives the same result as before), `tests/hooks/useChartLifecycle.bidAskLines.test.ts` (BID/ASK lines without waiting for a tick) and the badge tests in `tests/unit/badgeScale.test.tsx`, `tests/unit/TradePlugin.dimmed.test.ts` and `tests/unit/TradePlugin.badgeRight.test.ts`.

### Playwright

Run the default project (`mocked`), or a single spec file from it:

```bash
npx playwright test
npx playwright test tests/e2e/order-lifecycle.spec.ts
```

In this project, a request that a spec mocks with `page.route` is answered by that mock. Any other request to the app's `/api` or to a Capital.com host is blocked (see [Playwright specs and the broker](#playwright-specs-and-the-broker)). A spec that depends on a request it does not mock therefore gets an error response and may fail.

To see which tests a command selects without running them, add `--list`:

```bash
npx playwright test --list
```

#### Opting in to the real-broker specs

The specs that use a real account are defined only when you opt in. Without the opt-in they are left out even when you name them on the command line, and Playwright prints a notice that says how to include them.

| Project | Runs when these are set in the shell |
|---------|--------------------------------------|
| `mocked` | Always |
| `demo-broker` | `E2E_ALLOW_DEMO_BROKER=true` |
| `live-account` | `E2E_ALLOW_LIVE_ACCOUNT=i-accept-real-money-risk` **and** `ALLOW_LIVE_TRADING=true` |

The values must match exactly. They are honoured only from the shell: `playwright.config.ts` ignores them in `.env.local`.

Set the variable on the command itself and name the spec:

```bash
# Places an order on the real DEMO account
E2E_ALLOW_DEMO_BROKER=true npx playwright test tests/e2e/live-api.spec.ts

# Logs in to the LIVE (real money) account
E2E_ALLOW_LIVE_ACCOUNT=i-accept-real-money-risk ALLOW_LIVE_TRADING=true \
  npx playwright test tests/live/live-account.spec.ts
```

While an opt-in is set, a command without a file argument also runs every spec of the opted-in project, and so does the "run all" button in `--ui` mode. Arguments after `test` are filters on file paths, so a broad filter such as `tests/e2e` selects every spec in that directory that belongs to a defined project. Avoid exporting the opt-in variables for a whole shell session.

Open the HTML report from the last run:

```bash
npx playwright show-report .playwright/report
```

Settings from `playwright.config.ts` that affect how a run behaves:

| Setting | Value |
|---------|-------|
| `testDir` / projects | `./tests`. Each project lists its spec files in `tests/helpers/e2e-gating.ts`; a file that is not listed does not run |
| Web server | Starts `npm run dev` on port `3001`; reuses an already running server unless `CI` is set. A server that Playwright starts gets `ALLOW_LIVE_TRADING=false` and, without the DEMO opt-in, empty broker credential variables. A reused server keeps its own environment |
| `baseURL` | `PLAYWRIGHT_BASE_URL`, or `http://localhost:3001`. `browser-logs.spec.ts` (demo-broker) hardcodes `http://localhost:3001` |
| `retries` | `2` for `mocked`; `0` for `demo-broker` and `live-account`, so a retry does not repeat orders |
| `workers` / `fullyParallel` | `1` / `false` |
| `forbidOnly` | On when `CI` is set |
| `timeout` | 60 seconds per test (some specs set their own) |
| Environment file | Loads `.env.local` before running, ignoring the opt-in variables and `ALLOW_LIVE_TRADING` in it |
| Artifacts | Report in `.playwright/report`, results in `.playwright/test-results`; screenshot on failure. Trace on first retry for `mocked`; trace and video are off for the broker projects |
| Service workers | Blocked in the `mocked` project |
| `USE_MOCKS` | Unless it is `true`, the `demo-broker` project adds an `x-bypass-mocks: true` header. `USE_MOCKS=true` is also required by two tests in `concurrency-locks.spec.ts`, which are skipped otherwise. It does not turn on any global mocking |

### Playwright specs and the broker

#### Mocked project

The specs in this project import `test` from `tests/e2e/mocked-test.ts`, which installs a network guard (`tests/helpers/e2e-network-guard.ts`) on the browser context:

- A spec's own `page.route` mocks take precedence.
- Any other request to a `/api` path or a Capital.com host is answered locally with HTTP 403 and `errorCode: E2E_UNMOCKED_REQUEST_BLOCKED`. The block is printed as a warning and added to the test's annotations.
- `GET /api/config`, which the app server answers itself, is let through.
- The broker WebSocket opens against nothing, so no frame leaves the browser.
- Calls through the `request` fixture or `page.request` throw, because they would bypass `page.route`.

Write route globs under `/api/` (a broad glob such as `**/watchlist*` also matches the dev server's source modules and stops the app from loading) and navigate to relative URLs. `tests/unit/e2e-mock-globs.test.ts` fails if a mocked spec breaks either rule.

#### Broker projects

In the `demo-broker` project, a spec that does not intercept a request sends it through the local dev server, which fills in your credentials and uses the demo environment unless a request asks for LIVE. **Opted-in DEMO specs change the real demo account.**

| Specs | Project | Notes |
|-------|---------|-------|
| `tests/live/live-account.spec.ts` | `live-account` (**LIVE broker**) | Logs in directly with `CAPITAL_API_KEY`, `VITE_CAPITAL_USER` and `VITE_CAPITAL_PASSWORD`, then forwards the app's `GET /api` requests to LIVE with the live session tokens, except those whose path ends in `/session` (such as `GET /api/session`), which go to the local `/api` server. Other `/api` methods are aborted, apart from the app's login, which the spec answers itself. It checks chart markers |
| `tests/e2e/live-api.spec.ts` | `demo-broker` | Clicks BUY, then accepts either an order confirmation or a "market closed" message. Cleanup is limited to deals the run created (see below) |
| `chart-latency`, `one-day-chart`, `one-min-chart-missing-data`, `market-data-resilience`, `market-data-stitching` (in `tests/e2e/`) | `demo-broker` | Use `setupLiveApiProxy` from `tests/e2e/api-proxy.ts`, which forwards `/api` requests to the demo broker. Some of these also intercept price requests. `market-data-resilience` and `market-data-stitching` add BITCOIN to a watchlist |
| `tests/e2e/critical-path.spec.ts` | `demo-broker` | Clicks Buy through the local server with no request mocking and no cleanup, so its order stays on the account |
| `tests/e2e/double-alt.spec.ts` | `demo-broker` | Presses Alt repeatedly with no request mocking. A double Alt tap closes half of the position in the active chart's symbol, so it **can close positions it did not create** |
| `tests/e2e/browser-logs.spec.ts`, `tests/regression/sync/propagation.spec.ts`, `tests/regression/viewport/visual.spec.ts` | `demo-broker` | Use the app through the local server with no `page.route` interception |
| `tests/e2e/test-history.spec.ts` | `demo-broker` | Logs in directly and prints the activity history. Reads `CAPITAL_API_KEY` from a `.env` file in the working directory |
| `tests/e2e/stress-test.ts` | `demo-broker` | Sends 50 rapid requests to `/api/market/tick` on the local server, a path that is not on the market proxy's allow-list |

**`live-api.spec.ts` cleanup.** The spec records the position and working-order requests that its run sends. Afterwards it reads each confirmation and closes or cancels only the deals reported as opened by those requests (`tests/helpers/run-deals.ts`). When it cannot tell what a request created, when a request also changed a deal the run did not open, or when a removal fails, it prints a `[cleanup]` message and adds a `cleanup needs a manual check` annotation. Check the demo account by hand in that case. Cleanup does not restore an existing position that the order reduced or closed.

**Secrets in output.** API keys, passwords and session tokens are no longer printed: broker specs pass output that could carry them, such as payloads, WebSocket frames and request errors, through `tests/helpers/redact.ts`. Output and failure screenshots can still contain account data.

Credentials for the demo-broker specs are `CAPITAL_USER`, `CAPITAL_PASSWORD` and `CAPITAL_API_KEY` in `.env.local`, except in `test-history.spec.ts`, which logs in with `CAPITAL_IDENTIFIER` and `CAPITAL_PASSWORD` (each falling back to `test`) and reads `CAPITAL_API_KEY` from a `.env` file in the working directory. `setupLiveApiProxy` also accepts the `VITE_`-prefixed names. [`tests/e2e/README.md`](../tests/e2e/README.md) explains why some behaviour is validated against the real demo broker rather than mocks.

## Writing new tests

### Naming and location

| Pattern | Runner |
|---------|--------|
| `*.test.ts`, `*.test.tsx` | Vitest |
| `*.spec.ts` | Playwright (when under `tests/` and listed in `tests/helpers/e2e-gating.ts`) |

Vitest tests live either next to the code they cover or under `tests/`.

| Location | Contents |
|----------|----------|
| `src/**` | Tests beside components, hooks, services, stores and libraries |
| `api/`, `scripts/` | Tests beside proxy handlers and local server code |
| `tests/unit/` | Unit and component tests (hook tests for chart data are in `tests/unit/hooks/`) |
| `tests/hooks/` | Chart and trade hook tests |
| `tests/integration/` | Tests spanning several modules |
| `tests/api/` | Local `/api` proxy tests: routing, origin checks, LIVE gate, log hygiene |
| `tests/performance/` | Timing and render-count tests |
| `tests/regression/` | `sync/` and `viewport/` regressions, with both Vitest and Playwright files |
| `tests/e2e/`, `tests/live/` | Playwright only |

### Shared helpers

| File | Provides |
|------|----------|
| `tests/setup.ts` | The MSW `server` and default handlers |
| `tests/api/mocks.ts` | `createMocks()` for a Node request/response pair, `upstream()` for a canned broker response, `corsHeaderNames()` |
| `tests/helpers/market-details.ts` | `authenticate()`, `marketDetailsHandler()`, `loadMarketDetails()`. Each epic is requested only once per test file, so use fresh epics in each test |
| `tests/helpers/instruments.ts` | Instrument fixtures (`US_SHARE`, `UK_SHARE`, `FX`, `COMMODITY`, `INDEX`), `weekdayHours()`, `seedUsShares()` |
| `tests/helpers/primitive-env.ts` | Bar fixtures and a chart stand-in (`makeBars()`, `makeEnv()`) for chart primitive tests |
| `tests/helpers/chart-simulation.ts` | Chart API mocks (`createChartMock`, `mockChart`, `mockSeries`) |
| `tests/e2e/mocked-test.ts` | Playwright `test` and `expect` with the broker-traffic block |
| `tests/helpers/e2e-gating.ts` | The spec list of each Playwright project, and the opt-in checks |
| `tests/helpers/e2e-network-guard.ts` | `blockBrokerTraffic()` and `refuseApiRequests()`, used by `mocked-test.ts` |
| `tests/helpers/run-deals.ts` | `RunDeals`, cleanup limited to the deals a run created |
| `tests/helpers/redact.ts` | `redact()` and `rethrowRedacted()`, which keep secrets out of test output |

### Mocking requests

For client code, override handlers on the shared server. Under Vitest the API client uses the base URL `http://localhost/api`, so `*/api/...` patterns match.

```ts
import { describe, it, expect } from 'vitest'
import { http, HttpResponse } from 'msw'
import { server } from '../../tests/setup'
import { api } from './client' // for a test in src/services/

describe('example', () => {
  it('reads a mocked response', async () => {
    server.use(
      http.get('*/api/ping', () => HttpResponse.json({ status: 'OK' }))
    )

    await expect(api.get('ping').json()).resolves.toEqual({ status: 'OK' })
  })
})
```

For the proxy handlers in `api/`, mock `request` from `undici` so nothing reaches the broker, and set variables with `vi.stubEnv` instead of relying on local environment files.

```ts
import { vi } from 'vitest'
import { request } from 'undici'
import { createMocks, upstream } from './mocks' // for a test in tests/api/

vi.mock('undici', async (importOriginal) => {
  const actual = (await importOriginal()) as any
  return { ...actual, request: vi.fn() }
})
```

### New Playwright specs

Add every new spec to exactly one list in `tests/helpers/e2e-gating.ts`; `tests/unit/e2e-gating.test.ts` fails otherwise.

- **Mocked spec** (`MOCKED_SPECS`): put it in `tests/e2e/`, start with `import { test, expect } from './mocked-test';`, and mock the session request and every other request the test relies on with `page.route`. `tests/e2e/order-lifecycle.spec.ts` shows the pattern. To pass a request on, use `route.fallback()`. The unit test rejects ways around the block, such as `route.continue()`, `route.fetch()` or a new browser context.
- **DEMO broker spec** (`DEMO_BROKER_SPECS`): only when the spec is deliberately meant to use the real demo account. It must contain the line `test.skip(!demoBrokerAllowed(process.env), DEMO_SKIP_MESSAGE);`.
- **LIVE spec** (`LIVE_ACCOUNT_SPECS`): must skip itself with `test.skip(!liveAccountAllowed(process.env), LIVE_SKIP_MESSAGE);`.

## Coverage requirements

No coverage threshold configured. `vitest.config.ts` has no `coverage` section, and `package.json` lists neither a coverage script nor a coverage provider package.

## CI integration

`.github/workflows/tests.yml` runs `npx tsc --noEmit`, `npm test` and `npm run build` on every push, on Node 22, with no secrets. It does not run Playwright. The result is on the repository's **Actions** tab. Run the same three commands locally before merging changes.
