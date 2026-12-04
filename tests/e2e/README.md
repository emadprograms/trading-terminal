# E2E Testing Strategy

This repository uses Playwright for End-to-End (E2E) testing. 

## Local Mocks vs. Live API Validation

Historically, our E2E tests relied heavily on `page.route` to mock broker API responses (e.g., returning `{ status: 'ACCEPTED' }` instantly). While useful for testing UI state updates and basic frontend logic, **this approach is insufficient for verifying Capital.com's strict matching engine validations**.

We have experienced false positives where our frontend sent payloads that passed our local mocks perfectly, but were rejected silently by Capital.com's live matching engine due to strict validation rules (resulting in 'Unknown reason' WebSocket failures).

### The Live E2E Testing Mandate
To combat false positives, **all future broker API interactions must be verified using the live suite**, not just local mocks.

The file `live-api.spec.ts` is our dedicated live validation suite. It:
1. **Talks to the real Capital.com demo account.** It returns no mocked data, but it does use `page.route`: requests matching `**/api/**` are intercepted by a pass-through proxy that forwards them to `https://demo-api-capital.backend-capital.com`, injecting the API key and, on login, your credentials. Paths that contain `connect` or do not start with `/api/` continue unchanged.
2. Authenticates with the real Capital.com Demo API using `.env.local` credentials.
3. Places a real micro-order.
4. Asserts only that either an `Order Confirmed:` message or a "market is closed" / "currently closed" message becomes visible. It does not inspect any WebSocket frame or deal status, and a market-closed rejection also passes.
5. Cleans up only what the run created. Its `afterEach` reads the confirmation of each position or working-order request the run sent, and closes or cancels only the deals reported as opened by it. When it cannot tell what a request created, when a request also changed a deal the run did not open, or when a removal fails, it prints a `[cleanup]` message and adds a `cleanup needs a manual check` annotation. Check the demo account yourself in that case. Cleanup does not restore an existing position that the order reduced or closed.

## Running the Tests

Which specs exist is decided in `tests/helpers/e2e-gating.ts`. A new spec must be added to exactly one of its lists.

### Mocked specs (default)

A bare `npx playwright test` runs only the `mocked` project:
```bash
npx playwright test
npx playwright test tests/e2e/order-lifecycle.spec.ts
```
These specs import `test` from `./mocked-test`. Requests to `/api` or a Capital.com host that a spec does not mock with `page.route` are blocked with HTTP 403 (`E2E_UNMOCKED_REQUEST_BLOCKED`), except `GET /api/config`. The broker WebSocket opens against nothing, and `request` / `page.request` calls throw. A spec that depends on a request it does not mock may therefore fail.

### Real DEMO account specs (opt-in)

**These change your real demo account.** For example, `double-alt.spec.ts` can close positions it did not create, `critical-path.spec.ts` leaves its order behind, and `market-data-resilience.spec.ts` and `market-data-stitching.spec.ts` add BITCOIN to a watchlist.

To run the live validation suite (requires `.env.local` credentials):
```bash
E2E_ALLOW_DEMO_BROKER=true npx playwright test tests/e2e/live-api.spec.ts
```
With the variable set, a command without a file argument runs every DEMO spec as well as the mocked ones.

### LIVE account spec (opt-in)

`tests/live/live-account.spec.ts` logs in to the **LIVE** (real money) account. It forwards the app's `GET /api` requests there (except those whose path ends in `/session`, which go to the local `/api` server) and aborts other `/api` methods, apart from the app's login, which it answers itself.
```bash
E2E_ALLOW_LIVE_ACCOUNT=i-accept-real-money-risk ALLOW_LIVE_TRADING=true \
  npx playwright test tests/live/live-account.spec.ts
```

The broker projects run with no retries, traces or video. See [docs/TESTING.md](../../docs/TESTING.md) for the full list of specs.

### Environment Variables for Live Tests
Ensure your `.env.local` file contains valid demo account credentials:
```env
CAPITAL_USER=your_email
CAPITAL_PASSWORD=your_password
CAPITAL_API_KEY=your_api_key
```
These are automatically picked up by `playwright.config.ts`. The opt-in variables (`E2E_ALLOW_DEMO_BROKER`, `E2E_ALLOW_LIVE_ACCOUNT` and `ALLOW_LIVE_TRADING`) must be set in the shell; values in `.env.local` are ignored.
