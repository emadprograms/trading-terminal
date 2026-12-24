# Architecture

## System overview

Trading Terminal is a single-page React application for charting and trading against a Capital.com account, hosted on the local machine. One Vite server (`npm run dev`, or `npm start` for a built preview) on `127.0.0.1:3001` serves both the UI and the `/api/*` routes, which run the handlers in `api/*.ts` as a thin proxy to Capital.com's REST API. There is no separate backend process and no database. The inputs are user actions (pointer and keyboard), broker REST responses and a streaming WebSocket feed. The outputs are rendered charts, trade state and alerts, and order requests sent to the broker. The style is a layered, store-centric client (components and hooks, Zustand stores, library and service modules) with event-driven updates from the price stream.

## Component diagram

```mermaid
graph TD
    UI["React UI<br/>src/components, src/hooks"]
    Stores["Zustand stores<br/>src/store"]
    Sync["syncCoordinator<br/>candle cache"]
    WS["wsManager<br/>streaming client"]
    Svc["Services and ky client<br/>src/services"]
    Local["local-api Vite plugin<br/>scripts/"]
    Handlers["Proxy handlers<br/>api/*.ts"]
    REST["Capital.com REST API"]
    Stream["Capital.com streaming API"]

    UI --> Stores
    UI --> Sync
    UI --> Svc
    Stores --> Svc
    Stores --> WS
    Sync --> Svc
    Sync --> WS
    WS --> Stores
    WS -->|WebSocket| Stream
    Svc -->|"HTTP /api/*"| Local
    Local --> Handlers
    Handlers -->|undici| REST
```

REST traffic always goes through the local proxy. The WebSocket connects from the browser straight to the broker (the fixed URL `wss://api-streaming-capital.backend-capital.com/connect` in `src/lib/ws-manager.ts`), authenticated with the session tokens.

## Data flow

### Startup and session

1. `src/main.tsx` mounts `App` inside a React Query `QueryClientProvider`.
2. `App` attempts one automatic login. `useSession` calls `createSession()`, which sends `POST /api/session` with an empty body.
3. `api/session.ts` fills in the identifier and password from the server environment and adds the API key. The broker's `CST` and `X-SECURITY-TOKEN` response headers are passed back to the browser.
4. `useSessionStore.setSession()` publishes tokens, environment (`DEMO` or `LIVE`) and account in one update.
5. `useSession` then opens the stream (`wsManager.connect()`), syncs positions and seven days of executions, and starts the periodic jobs listed under [Background reconciliation](#background-reconciliation). `App` also syncs the remote watchlist.

Switching environment (`EnvToggle`) logs in to the target environment first and replaces the current session only if that succeeds. Switching account (`AccountSelector` calls `switchAccount()`) sends `PUT /api/session` and publishes the new selection once it is confirmed, then restarts the stream and re-syncs.

### A request through the local API

1. A service module calls the shared `ky` client in `src/services/client.ts`, which attaches the session tokens and an `X-Environment` header.
2. The `local-api` plugin's middleware (`scripts/api-middleware.ts`) takes every `/api` path. `rejectReason()` refuses a `Host` that is neither loopback nor a `TAILNET_HOST` name reached over Tailscale, or a mismatched `Origin`, with 403.
3. `resolveApiRoute()` maps the URL to a handler file. Private modules (`_utils`, `_security`), tests and unknown names resolve to 404.
4. The handler checks the broker method and path against its own `ROUTES` allow-list (403 or 405). `api/order.ts` also validates `POST` and `PUT` bodies with Zod (400).
5. `authorizeEnvironment()` refuses `LIVE` requests with 403 unless `ALLOW_LIVE_TRADING` is exactly `true`.
6. The handler forwards the request over HTTP/1.1 with `undici`, adding `X-CAP-API-KEY` for the chosen environment, and streams the response back without any `Access-Control-*` headers.

| Handler | Local prefix | Broker requests allowed (under `/api/v1`) |
|---|---|---|
| `api/session.ts` | `/api/session` | `GET`, `POST`, `PUT` `/session` |
| `api/accounts.ts` | `/api/accounts` | `GET /accounts` |
| `api/market.ts` | `/api/market` | `GET /markets`, `/markets/{id}`, `/prices/{epic}` |
| `api/order.ts` | `/api/order` | `GET`, `POST` `/positions` and `/workingorders`; `PUT`, `DELETE` `/positions/{id}`; `DELETE /workingorders/{id}`; `GET /confirms/{ref}` and `/history/activity` |
| `api/watchlist.ts` | `/api/watchlist` | `GET /watchlists`; `GET`, `PUT` `/watchlists/{id}`; `DELETE /watchlists/{id}/{epic}` |
| `api/ping.ts` | `/api/ping` | `GET /ping` |
| `api/config.ts` | `/api/config` | None. Answers locally with `{ liveTradingAllowed }` |
| `api/state.ts` | `/api/state` | None. Reads and writes the setup saved on this machine |
| `api/breakeven.ts` | `/api/breakeven` | None. The record of automatic breakeven on this machine |

A new broker call must be added to the relevant `ROUTES` list.

In `npm run dev` the handlers are loaded with Vite's `ssrLoadModule`, so edits apply on the next request without reloading the browser. In `vite preview` the plugin creates a second Vite server in middleware mode solely to load them. In both cases `.env*` values are copied into `process.env` without overriding variables already set, and `VITE_CAPITAL_*` and `VITE_CF_ACCESS_*` are removed from the client's `import.meta.env` (`scripts/client-env.ts`).

### Market data and charts

1. Each `ChartUnit` runs `useChartData`, which holds one stream subscription for its symbol and calls `syncCoordinator.syncTicker()`.
2. `syncTicker` returns cached candles immediately when present. Otherwise it fetches them (`src/lib/db.ts` to `marketApi.fetchCandles()`), and `src/lib/data-adapter.ts` converts them to bid-priced bars with UTC time strings and a US session tag.
3. Ticks that arrive during the sync are captured in a per-call buffer to detect a gap between REST history and the stream. A gap in cached data triggers a bridging fetch, and an unrecoverable one raises `DataStitchingError`, shown by `StitchingErrorBanner`.
4. `useChartData` resamples to the chosen timeframe and pages in older history on scroll. For a US equity with extended hours hidden, the recent daily bars are rebuilt from regular-session 30-minute bars.
5. `useChartLifecycle` writes the data to `lightweight-charts`.
6. Live quotes flow `wsManager.handleMessage()` to `usePriceStore`. Charts build live candles from the bid (`src/lib/live-bars.ts`) and merge them back after every data reload. The alert engine in `useAlertStore` and the precision tracking in `useInstrumentStore` listen to the same store.

US session rules apply only to instruments that the broker's market details identify as a US share or ETF (`src/lib/instrumentClass.ts`). Everything else, including anything not yet classified, is treated as a 24-hour UTC market.

`WatchlistManager` keeps watchlist symbols subscribed and prefetches their history in the background.

### Placing an order

1. `TradeControls` or a keyboard shortcut calls `useTradeStore.placeOrder()`, which takes a per-symbol lock and validates the order (for example, `LIMIT` and `STOP` levels against the live quote).
2. `tradeApi` sends the `POST` and expects a `dealReference`.
3. The order is registered as pending. The verdict comes from the stream's `confirms` messages or, failing that, from a watchdog that polls `/confirms` after two seconds. A confirmation that arrives before the HTTP response is buffered.
4. If the `POST` outcome is unknown (timeout, network error, 5xx), the order is not reported as failed. `reconcileUnknownOrder()` looks for a matching buffered confirmation and re-reads the broker's state, and the caller receives `OrderOutcomeUnknownError` if nothing is found.

### Closing, cancelling and amending

An HTTP 200 on a `DELETE` or `PUT` only means the broker received the request. `src/store/dealTracker.ts` follows the returned `dealReference` to an accepted or rejected verdict, from the stream or by polling, and reports the outcome as unknown after 8 seconds (a later verdict is still reported for another 60 seconds). Close and cancel remove a position or working order only on a confirmed result, or when the broker reports or lists it as already gone. The close, cancel and amend actions resolve with a `TradeActionReport` or reject with a `TradeActionError` (`src/store/tradeActions.ts`), except `flattenHalfSymbol` and `closeClosestPosition`, which return `Promise<void>`, report problems by toast and do not reject.

### Background reconciliation

| Job | Interval | Where |
|---|---|---|
| Positions, working orders and executions sync | 10 s | `src/hooks/useSession.ts` |
| Account balance refresh | 10 s | `src/components/AccountHeader.tsx` |
| REST session keep-alive (`/api/ping`) | 5 min | `src/hooks/useSession.ts` |
| Stream keep-alive | 5 min | `src/lib/ws-manager.ts` |
| Full activity-history re-read (otherwise only the latest day) | 5 min (1 min after a partial read) | `src/store/tradeSync.ts` |

The activity history can report one fill twice under different statuses (for example `ACCEPTED`, then `OPENED`). `src/store/tradeSync.ts` merges reports that share the deal, side, size and level, differ in status and are at most 5 seconds apart into one execution. Reports with the same status stay separate, so partial closes are kept. The 5-second window is a heuristic that has not been checked against a captured broker payload.

## Key abstractions

| Abstraction | Location | Role |
|---|---|---|
| `apiPlugin()` / `createApiMiddleware()` | `scripts/vite-api-plugin.ts`, `scripts/api-middleware.ts` | Serve `api/*.ts` from the Vite dev and preview servers |
| `authorizeRoute()` / `authorizeEnvironment()` | `api/_security.ts` | Per-handler allow-list and the `LIVE` opt-in |
| `proxyRequest()` | `api/_utils.ts` | Shared forwarding to the broker (`session.ts` has its own) |
| `api` (`ky` instance) | `src/services/client.ts` | Token headers, timeouts (10 s, 30 s for `POST`) and single-flight re-login on 401 |
| `tradeApi` / `TradeApiError` | `src/services/trade.ts`, `src/services/tradeError.ts` | Broker trade calls that distinguish rejection from unknown outcome |
| `useTradeStore` | `src/store/useTradeStore.ts`, actions in `src/store/trade/` | Positions, orders, executions and every trade action |
| `createSetupSync()` / `StateStore` | `src/lib/setupSync.ts`, `scripts/state-store.ts` | One setup for every browser: load, merge and save through `/api/state` |
| `startAlertWatcher()` | `scripts/alert-watcher.ts`, rules in `src/lib/alertRules.ts` | Price alerts while no page is open: a read-only DEMO stream inside the server |
| `startBreakevenWatcher()` / `BreakevenLedger` | `scripts/breakeven-watcher.ts`, `scripts/breakeven-ledger.ts`, rules in `src/lib/autoBreakeven.ts` | Moves stops to breakeven on DEMO from inside the server, once per trade. Its only broker change is `PUT /positions/{id}`. On LIVE `src/hooks/useAutoBreakeven.ts` does it in the page, after asking the server |
| `createBrokerStream()` | `scripts/broker-stream.ts` | The server's own DEMO login and price stream, one each for the alert and breakeven watchers |
| `awaitDealConfirmation()` | `src/store/dealTracker.ts` | Turns a `dealReference` into the broker's verdict |
| `wsManager` (`WebSocketManager`) | `src/lib/ws-manager.ts` | One stream connection, reference-counted subscriptions, reconnect with backoff |
| `syncCoordinator` (`SyncCoordinator`) | `src/lib/sync-coordinator.ts` | In-memory candle cache, history/stream stitching, prefetch |
| `installSessionLifecycle()` / `switchAccount()` | `src/lib/session-lifecycle.ts` | Scope trade state to one environment and account |

Chart overlays (session shading, volume profile, rays, rectangles, trade markers, boundary line) are `lightweight-charts` series primitives in `src/lib/*Plugin.ts` and `src/lib/SessionShading.ts`, attached by `src/hooks/chart/useChartPlugins.ts`.

How the charts keep CPU use down, and what each part relies on:

- **BID/ASK lines** (`useChartLifecycle`) move only on the chart's own new quote, not on every symbol's tick. They are drawn from the quote already in `usePriceStore` as soon as the chart loads or the Price Lines setting changes, and recoloured as soon as the theme changes, so none of these waits for a tick.
- **Reading bars.** Overlays and the view-state timer read bars by logical index through `src/lib/seriesBars.ts` (`seriesIndexRange`, `lastBarIndex`, `barReader`) instead of `series.data()`, which copies every bar on each call. Without `dataByIndex` (test doubles) they fall back to one `data()` copy.
- **Alert tabs** (`src/components/ChartAlertCloseButtons.tsx`) are DOM elements re-placed after each chart paint through an empty primitive on the price series. If the series does not exist yet, they are placed each animation frame only until it does. Unchanged tab styles are not rewritten.
- **Trade badges** (`src/components/TradeBadge.tsx`) are DOM elements positioned by `TradePlugin`. Only a position's badge reads the live price (for its P&L). Badges scale with the chart (`src/lib/badgeScale.ts`) and become coloured markers without text when the chart is too small or is not the selected chart in a multi-chart layout, where the order and position lines are also drawn fainter. Badges keep `BADGE_AXIS_CLEARANCE` pixels clear of the price axis so they do not cover the BID/ASK labels.
- **Watchlist** rows each subscribe to their own symbol's quote, so a tick re-renders one row.
- **Time labels** use one cached `Intl.DateTimeFormat` per zone and layout (`src/lib/chartTimeFormat.ts`).

## Trading safety rules

These constraints shape much of the store and service code. Preserve them when changing it.

- **A close must not open an opposite position.** Close actions claim each `dealId` before sending, and concurrent closes of one deal share a request. The fallback counter-order in `src/services/trade.ts` is sent only after the broker definitely rejected the `DELETE`, a fresh read shows the position still open and the account is unchanged. It is sized from that read. After an unconfirmed attempt, `src/services/counterOrderGuard.ts` blocks counter-orders for that deal for 5 minutes.
- **Non-idempotent requests are not blindly re-sent.** `ky` has no automatic retries. After a 401 and re-login, a non-`GET` request is replayed only if the account it was meant for is confirmed active.
- **Old responses cannot cross accounts.** `resetTradeState()` bumps a generation counter, and asynchronous work started before it discards its result.
- **A failed read is not an empty account.** `syncPositions` keeps local state when a fetch fails, drops out-of-order snapshots and does not let a snapshot undo changes made after it was requested.

`fetchSessionAccount()` (`src/services/client.ts`) asks the broker which account is active with `GET /api/session`. It returns `null` if the request fails, the response is not OK or it names no account. For a `GET`, `api/session.ts` passes back only the `content-type` and `content-encoding` broker headers and sets `Cache-Control: no-store`.

An account switch that gets no definite answer is confirmed only if that read names the requested account. After any other result, `switchAccount()` shows an error and calls `reauthenticate()` for a fresh login, because the broker may still apply the switch. If the session has changed in the meantime, the result is discarded instead.

A re-login tries to restore the selected account and applies the same rule: if the restoring `PUT` gets no definite answer and the following `GET` does not name that account, the session is cleared (disconnected). After a definite refusal, the session continues on the account that the `GET`, or failing that the login response, names, with an error toast if it is not the selected one. It is cleared if neither names an account, or if the login itself fails.

## State and persistence

Session tokens (`useSessionStore`), live prices, candle history and executions are held in memory only. The setup (settings, layout, drawings, alerts, journal, daily loss limit) is saved in `~/.trading-terminal/state.json` and shared by every browser; each browser keeps a copy. The browser's `localStorage` holds:

| Key | Contents |
|---|---|
| `trade-storage` | Positions and pending orders (finished orders are pruned) |
| `trade-storage-owner` | Environment and account that `trade-storage` belongs to |
| `workspace-storage` | Chart tickers, link groups, timeframes, indicators, theme, profit and loss on or off |
| `trading-terminal-settings` | Per-symbol order and chart settings, default stop loss and take profit, right panel width and which right panel is open |
| `watchlist-storage` | Watchlist state, including changes waiting to sync |
| `price-alerts` | Price alerts |
| `lastUsedTicker` | Last session ticker |
| `bottomPanelHeight` | Height of the open bottom bar panel |

API keys and the environment-supplied login credentials stay in the server process.

## Directory structure

```text
.
├── api/          Broker proxy handlers, one per /api/<name>
├── scripts/      Vite plugin, API middleware, router, request guard, client-env filter
├── src/
│   ├── components/   React views: chart workspace, left bar, bottom bar, right dock
│   ├── hooks/        Composition of chart, session, keyboard and trade-overlay behaviour
│   │   └── chart/    Chart init, plugins, drawings, viewport, alert lines
│   ├── store/        Zustand stores and the trade reconciliation helpers
│   ├── services/     HTTP client and broker API wrappers (trade, market, account, watchlist)
│   ├── lib/          Streaming, candle sync, sessions and timezones, chart primitives
│   ├── utils/        Execution netting used by order history
│   └── types/        Shared TypeScript types
├── tests/        Vitest suites by kind, plus Playwright specs (*.spec.ts)
├── public/       Static assets (favicon)
├── index.html    Vite HTML entry
└── vite.config.ts  Loopback host and port, CORS off, React and local-api plugins
```

- **`api/` is separate from `src/`** because it runs only in Node and handles secrets. Nothing in it is part of the client bundle. The `_` prefix marks shared modules that cannot be routed to.
- **`scripts/` holds the hosting layer.** The middleware, router, guard and env filter are kept apart from the Vite plugin wiring so they can be tested on their own.
- **`src/store/` and `src/lib/` hold the logic**, with pure helpers (`tradeSync.ts`, `orderConfirmation.ts`) split out of the trade store.
- **Tests live in two places:** next to the source (`*.test.ts`, `*.test.tsx`) and under `tests/`.
- **Not part of the application:** `dist/` is build output.

`vite.config.ts` runs `git rev-parse HEAD` to stamp a commit hash into `index.html`, so the server and build expect a Git checkout.

For setup and keyboard shortcuts, see the [README](../README.md).
