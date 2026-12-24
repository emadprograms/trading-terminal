# Configuration

Trading Terminal is hosted locally only. The Vite server (`npm run dev` or `npm start`) serves both the app and the `/api` handlers in `api/*.ts`, which add your Capital.com API key and login credentials on the server side before calling the broker. Configuration consists of environment variables, a few TypeScript config files, and settings the app stores in the browser.

## Environment variables

### Where they are read from

`scripts/vite-api-plugin.ts` loads Vite's `.env` files from the project root and copies every variable (with or without the `VITE_` prefix) into `process.env` for the `/api` handlers. Later files in this list override earlier ones:

1. `.env`
2. `.env.local`
3. `.env.[mode]`
4. `.env.[mode].local`

`[mode]` is `development` for `npm run dev` and `production` for `npm start` / `npm run preview`.

A variable already set in the shell, even to an empty string, takes precedence over all of these files.

### Server variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `CAPITAL_API_KEY_DEMO` | Required for DEMO, unless `CAPITAL_API_KEY` is set | none | Capital.com API key for DEMO requests. |
| `CAPITAL_API_KEY_LIVE` | Required for LIVE, unless `CAPITAL_API_KEY` is set | none | Capital.com API key for LIVE requests. |
| `CAPITAL_API_KEY` | Optional | none | Fallback key, used for whichever environment has no specific key. |
| `CAPITAL_USER` | Needed for the app's automatic login and re-login | none | Login identifier, added to `POST /session` when the request carries none. |
| `CAPITAL_PASSWORD` | Needed for the app's automatic login and re-login | none | Login password, added the same way. |
| `VITE_CAPITAL_USER` | Optional | none | Fallback for `CAPITAL_USER`. |
| `VITE_CAPITAL_PASSWORD` | Optional | none | Fallback for `CAPITAL_PASSWORD`. |
| `ALLOW_LIVE_TRADING` | Required for LIVE | LIVE refused | LIVE requests are served only when the value is exactly `true`. |
| `TAILNET_HOST` | Optional | loopback only | This machine's Tailscale names, comma separated. See [below](#opening-the-terminal-over-tailscale). |
| `TERMINAL_STATE_DIR` | Optional | `~/.trading-terminal` | Folder of the saved setup and its backups. |
| `ALERTS_IN_BACKGROUND` | Optional | on | `false` stops the server from watching price alerts while no page is open. |
| `ALERT_NTFY_TOPIC` | Optional | nothing is sent | ntfy topic that fired alerts are sent to: 12 to 64 letters, digits, `-` or `_`. Anyone who knows it can read them. |
| `ALERT_NTFY_SERVER` | Optional | `https://ntfy.sh` | Another ntfy server. |
| `VITE_CF_ACCESS_CLIENT_ID` | Optional | none | If set, sent to the broker URL as the `CF-Access-Client-Id` header. |
| `VITE_CF_ACCESS_CLIENT_SECRET` | Optional | none | If set, sent as the `CF-Access-Client-Secret` header. |

There is one `CAPITAL_USER` / `CAPITAL_PASSWORD` pair for both DEMO and LIVE. Only the API key can differ by environment.

### Minimal `.env.local`

Create `.env.local` in the project root. Git ignores it.

```bash
CAPITAL_API_KEY_DEMO=<your-demo-api-key>
CAPITAL_USER=<your-capital-com-login>
CAPITAL_PASSWORD=<your-password>

# Only for real-money trading:
# CAPITAL_API_KEY_LIVE=<your-live-api-key>
# ALLOW_LIVE_TRADING=true
```

Quoting and escaping:

- Quote a value that contains `#`, otherwise the rest of the line can be read as a comment.
- Vite expands `$NAME` references inside `.env` files. Write a literal dollar sign as `\$`.
- Playwright loads `.env.local` with `dotenv`, which does not remove that backslash, and with the DEMO broker opt-in the dev server it starts inherits those values. If a credential contains `$`, check it separately for browser tests.

### Client-side (`VITE_`) variables

Vite exposes `VITE_`-prefixed variables to browser code through `import.meta.env`. `scripts/client-env.ts` removes every variable starting with `VITE_CAPITAL_` or `VITE_CF_ACCESS_` from that client environment, so those are readable only by the server. Any other `VITE_` variable you add is visible to the browser, so do not put secrets in one.

`VITE_COMMIT_HASH` is not a user setting. `vite.config.ts` sets it from `git rev-parse HEAD`, and `index.html` writes it into the `commit-hash` meta tag.

### Browser test variables

`playwright.config.ts` loads `.env.local` (and only that file) with `dotenv`. `E2E_ALLOW_DEMO_BROKER`, `E2E_ALLOW_LIVE_ACCOUNT` and `ALLOW_LIVE_TRADING` are honoured only when set in the shell: values that come from `.env.local` are removed from the Playwright process.

| Variable | Default | Used for |
|----------|---------|----------|
| `E2E_ALLOW_DEMO_BROKER` | unset | Exactly `true` adds the `demo-broker` project, whose specs use the real demo account. Shell only. |
| `E2E_ALLOW_LIVE_ACCOUNT` | unset | Exactly `i-accept-real-money-risk`, together with `ALLOW_LIVE_TRADING=true`, adds the `live-account` project, which logs in to the **LIVE** account. Shell only. |
| `ALLOW_LIVE_TRADING` | unset | Second half of the LIVE spec opt-in. Shell only here. A dev server that Playwright starts always gets `false`. |
| `USE_MOCKS` | unset | When `true`, the `demo-broker` project does not add the `x-bypass-mocks` header, and the tests in `tests/e2e/concurrency-locks.spec.ts` that require it are no longer skipped. |
| `PLAYWRIGHT_BASE_URL` | `http://localhost:3001` | Base URL for browser tests and `tests/e2e/stress-test.ts`. |
| `CI` | unset | When set, forbids `test.only` and stops Playwright from reusing an already running server. |
| `CAPITAL_API_KEY`, `CAPITAL_USER`, `CAPITAL_PASSWORD` | none | Credentials for tests that call the broker. |
| `VITE_CAPITAL_API_KEY`, `VITE_CAPITAL_USER`, `VITE_CAPITAL_PASSWORD` | none | Fallbacks in `tests/e2e/api-proxy.ts`. `tests/live/live-account.spec.ts` reads the user and password only under these names. |
| `CAPITAL_IDENTIFIER` | `test` | Login identifier in `tests/e2e/test-history.spec.ts`, which also reads `CAPITAL_API_KEY` directly from a `.env` file. |

Without an opt-in, `npx playwright test` runs only the `mocked` project, where unmocked broker traffic is blocked, and a dev server that Playwright starts gets empty broker credential variables. An already running server that Playwright reuses keeps its own environment.

**Warning:** opted-in specs use real broker accounts. DEMO specs change the demo account: for example, `tests/e2e/double-alt.spec.ts` can close positions it did not create, and `tests/e2e/critical-path.spec.ts` leaves its order behind. See [TESTING.md](TESTING.md#playwright-specs-and-the-broker).

## Config file format

The application has no JSON, YAML or TOML settings file of its own. Behaviour outside environment variables is set in these files:

| File | Controls |
|------|----------|
| `vite.config.ts` | React plugin, the local API plugin, `VITE_COMMIT_HASH`, and the dev and preview server host, port and CORS settings. |
| `vitest.config.ts` | Unit tests: `jsdom` environment, global APIs, setup file `tests/setup.ts`, and exclusions that include Vitest's defaults, `.claude/**`, `tests/e2e/**`, `tests/live/**` and `**/*.spec.ts`. |
| `playwright.config.ts` | Browser tests: test directory `./tests`, projects `mocked` (2 retries) and the opt-in `demo-broker` and `live-account` (no retries), 1 worker, 60 s timeout, Chromium, web server `npm run dev` on port 3001, output under `.playwright/`. |
| `tsconfig.json` | Strict TypeScript settings for `src/`, with the path alias `@/*` for `src/*` (no matching alias is defined in `vite.config.ts`). |
| `tsconfig.node.json` | TypeScript settings for `vite.config.ts`. |

Server settings in `vite.config.ts`:

```ts
server: {
  host,          // 127.0.0.1, or the Tailscale address when TAILNET_HOST is set
  allowedHosts,  // the TAILNET_HOST names, if any
  port: 3001,
  strictPort: true,
  cors: false,
},
// preview: the same
```

With `strictPort`, Vite stops when 3001 is busy instead of picking another port. Playwright expects 3001.

## Required vs optional settings

No missing environment variable stops the server from starting. Problems show up as warnings or failed requests:

| Condition | Result |
|-----------|--------|
| None of `CAPITAL_API_KEY`, `CAPITAL_API_KEY_DEMO`, `CAPITAL_API_KEY_LIVE` is set | Startup warning: `[api] none of ... is set (checked .env files in <dir>); Capital.com requests will fail.` |
| No API key for the requested environment | Proxied requests return HTTP 500 with `"message": "API key not configured"`. The login handler (`api/session.ts`) does not make this check and forwards the request with an empty key. |
| No credentials in the environment | The app's login sends no identifier or password to the broker, so it cannot sign in. |
| LIVE request without `ALLOW_LIVE_TRADING=true` | HTTP 403, `errorCode: PROXY_LIVE_TRADING_DISABLED`: `LIVE trading is disabled on this server. Set ALLOW_LIVE_TRADING=true in its environment to enable it.` |

One requirement is not an environment variable: `vite.config.ts` runs `git rev-parse HEAD`, so loading the config fails outside a Git checkout that has at least one commit.

There is no `engines` field in `package.json` to pin a Node.js version. The `undici` release the proxy is currently installed with (8.4.0) declares `node >=22.19.0`.

### Opening the terminal over Tailscale

`TAILNET_HOST=my-mac,my-mac.my-tailnet.ts.net` makes the server listen on the Tailscale address that the first name resolves to, instead of `127.0.0.1` (never on all interfaces), and accept those names. The server does not start if the name does not resolve to a Tailscale address. Everyone who can reach this machine on the tailnet can then use the terminal, orders and saved setup included.

### Local API access rules

Apart from `TAILNET_HOST`, these are fixed in code and have no environment switch:

- `scripts/request-guard.ts` serves `/api` only when the `Host` header is `localhost`, `127.0.0.1` or `[::1]` (any port), or a `TAILNET_HOST` name on a connection from a Tailscale address (100.64.0.0/10) or this machine, and the `Origin` header, if sent, matches it. Other callers get HTTP 403 `PROXY_FORBIDDEN_CALLER`.
- Each proxy handler has a `ROUTES` allow-list of broker paths and methods. A new broker call must be added to the matching list.

## Defaults

### Server and connection values

These are constants in source code. Change them by editing the listed file.

| Setting | Value | Set in |
|---------|-------|--------|
| Server host and port | `127.0.0.1:3001`, or the Tailscale address with `TAILNET_HOST` | `vite.config.ts` |
| Trading environment at page load | `DEMO` | `src/store/useSessionStore.ts` |
| DEMO REST base URL | `https://demo-api-capital.backend-capital.com` | `api/_utils.ts`, `api/session.ts` |
| LIVE REST base URL | `https://api-capital.backend-capital.com` | `api/_utils.ts`, `api/session.ts` |
| Streaming URL (browser connects directly) | `wss://api-streaming-capital.backend-capital.com/connect` | `src/lib/ws-manager.ts` |
| Request timeout, GET / PUT / DELETE | 10 s | `src/services/client.ts` |
| Request timeout, POST | 30 s | `src/services/client.ts` |
| Session keep-alive ping | every 5 minutes | `src/hooks/useSession.ts` |
| Position and execution sync | every 10 s | `src/hooks/useSession.ts` |
| Streaming ping | every 4 minutes, and after 10 s without a message (no answer in 5 s: reconnect) | `src/lib/ws-manager.ts` |
| Streaming reconnect delay | 1 s base, 30 s maximum | `src/lib/ws-manager.ts` |

### Settings stored on the Mac and in the browser

The setup is saved in `~/.trading-terminal/state.json` and shared by every browser that opens the terminal (`src/lib/setupSync.ts`; see the README's [Saved setup](../README.md#saved-setup)). Each browser also keeps its own copy in `localStorage`, scoped to the origin you open, and uses that when the file cannot be reached. The watchlist, trade state and last ticker are per browser.

| Key | Contents | Default |
|-----|----------|---------|
| `trading-terminal-settings` | Order and chart settings per ticker | Trade size `1`, stop distance `0`, guaranteed stop off, price lines `both` |
| `workspace-storage` | Chart tickers, timeframes, indicators, link groups, theme | Theme `oled`, each link group on `SPY`, no indicators |
| `watchlist-storage` | Watchlist symbols, marks, pending remote changes | `SPY`, `QQQ`, `IWM`, `AAPL`, `MSFT`, `TSLA`, `NVDA` |
| `price-alerts` | Price alerts | Empty |
| `trading-terminal-drawings` | Rays and boxes per ticker | Empty |
| `trade-journal` | Closed trades with planned risk, spread paid and notes, per account | Empty |
| `daily-loss-limit` | Whether today's daily loss limit was reached | Not reached |
| `setup-sync` | Which parts are shared with the Mac, and changes not sent yet | Empty |
| `lastUsedTicker` | Last active ticker | `SPY` |
| `trade-storage` | Persisted trade state, including pending orders and positions | Empty |
| `trade-storage-owner` | Environment and account that the trade state belongs to | Not set |

## Per-environment overrides

### DEMO and LIVE (broker environment)

The broker environment is chosen in the app, not by a Vite mode. Each request carries an `X-Environment` header; any value other than `LIVE` is treated as `DEMO`. The server selects the base URL and API key from it.

To enable LIVE:

1. Set `CAPITAL_API_KEY_LIVE` (or `CAPITAL_API_KEY`).
2. Set `ALLOW_LIVE_TRADING=true`.
3. Restart the server if needed (see below), then reload the page. The app reads `GET /api/config` to decide whether the LIVE button is enabled.

LIVE trades use real money.

### Development and preview (Vite mode)

| Command | Mode | Mode-specific files |
|---------|------|---------------------|
| `npm run dev` | `development` | `.env.development`, `.env.development.local` |
| `npm start` (`vite build && vite preview`) | `production` | `.env.production`, `.env.production.local` |

`.gitignore` covers `.env` and any file ending in `.local`. It does not cover `.env.development` or `.env.production`, so keep secrets out of those two.

### Applying changes

- `npm run dev`: Vite restarts the server when one of its `.env` files changes. Reload the page afterwards.
- `npm start` or `npm run preview`: environment variables are loaded when the preview server starts. Restart it after a change.
- Shell variables: restart the server from the updated shell.
