<!-- generated-by: gsd-doc-writer -->
# Getting Started

This guide takes you from a fresh checkout to a running Trading Terminal on your own machine. The app is hosted locally only: one Vite server serves both the UI and the `/api` routes that talk to Capital.com.

## Prerequisites

| Requirement | Version or detail |
|-------------|-------------------|
| Node.js | `>= 22.19.0` on the 22 line, or `>= 24.0.0`. The installed `undici` release (8.4.0) requires `>=22.19.0`, and `jsdom` (used by the tests) does not list Node 23. `package.json` has no `engines` field and there is no `.nvmrc`, so check with `node --version`. |
| npm | Ships with Node.js. |
| Git | The app must run from a git checkout with at least one commit, because `vite.config.ts` runs `git rev-parse HEAD` at startup. A ZIP download does not work. |
| Capital.com account | A Demo account is enough to start. You need your login, password and an API key. <!-- VERIFY: how to create a Capital.com API key and which password it is used with --> |

## Installation steps

1. Clone the repository:

   ```bash
   git clone https://github.com/emadprograms/trading-terminal.git
   ```

   <!-- VERIFY: the remote default branch contains the local API plugin (scripts/vite-api-plugin.ts) and the `npm start` script; the locally known origin/main does not yet include them -->

2. Change into the project directory:

   ```bash
   cd trading-terminal
   ```

3. Install dependencies:

   ```bash
   npm install
   ```

   `package-lock.json` is listed in `.gitignore` and is not committed, so a fresh clone installs the newest versions that the ranges in `package.json` allow.

4. Create a file named `.env.local` in the project root. The repository has no `.env.example` to copy, so write it yourself with your own values:

   ```bash
   CAPITAL_API_KEY_DEMO=your_demo_api_key
   CAPITAL_USER=your_capital_login
   CAPITAL_PASSWORD=your_capital_password
   ```

   Git ignores this file. The local server reads these values and adds them to broker requests, so they are not part of the browser code. Leave LIVE trading off while you set up. All variables are described in [CONFIGURATION.md](CONFIGURATION.md).

## First run

1. Start the development server:

   ```bash
   npm run dev
   ```

2. Open http://127.0.0.1:3001 in your browser. If Vite prints a different port, use the URL it prints.

3. The app starts in the DEMO environment and logs in automatically. When the session and the price stream are both connected, the status indicator in the header changes from `DISCONNECTED` to `ONLINE`.

Order shortcuts and trade buttons act on your broker account, including the demo account. Keyboard trade shortcuts send orders with no confirmation step, so read the [keyboard shortcuts](../README.md#keyboard-shortcuts) before pressing keys over a chart.

To run a built copy instead, use `npm start`. It runs `vite build` and then `vite preview` on the same address, with `/api` included. Both servers listen on `127.0.0.1` only.

### Check the install without credentials

The unit and integration tests do not need a Capital.com account:

```bash
npm test
```

This runs Vitest once and skips the Playwright `*.spec.ts` files. To check that the app compiles into a bundle, run `npm run build`.

## Common setup issues

### Install warns about the Node.js version, or the local API fails to load

Run `node --version`. Versions below `22.19.0` do not meet the `undici` requirement. Switch to a supported release and run `npm install` again.

### The server fails at startup with a git error

`vite.config.ts` calls `git rev-parse HEAD`. Make sure `git` is on your `PATH` and that the folder is a clone (or an initialised repository with at least one commit).

### The header stays `DISCONNECTED` or shows `No Active Session`

The login did not succeed. Check the following:

- `.env.local` is in the project root and contains `CAPITAL_API_KEY_DEMO` (or `CAPITAL_API_KEY`), `CAPITAL_USER` and `CAPITAL_PASSWORD`.
- The terminal running the server. A warning that starts with `[api] none of CAPITAL_API_KEY, ...` means no API key was found. The login log lines show `API_KEY=PRESENT` or `API_KEY=MISSING` and the status code Capital.com returned.
- Your shell. A variable already set there, even to an empty string, takes precedence over `.env.local`.

After fixing the values, reload the page, because the automatic login is attempted once per page load. `npm run dev` restarts itself when a `.env` file changes. With `npm start`, restart the server.

### A password containing `#` or `$` is rejected

Quote a value that contains `#`. Vite expands `$NAME` references inside `.env` files, so write a literal dollar sign as `\$`.

### The LIVE button is disabled

This is the default. The server refuses LIVE requests unless `ALLOW_LIVE_TRADING` is exactly `true`, and LIVE also needs `CAPITAL_API_KEY_LIVE` (or `CAPITAL_API_KEY`). LIVE trades use real money. See [CONFIGURATION.md](CONFIGURATION.md#per-environment-overrides).

### Port 3001 is already in use

`vite.config.ts` does not set `strictPort`, so Vite can move to another port. Use the printed URL, or stop the other process and restart. Browser-local data, such as settings and symbol marks, is stored per origin, so a different port or host name starts with its own copy. Watchlist contents also sync from Capital.com once the app has a session, but unsynced watchlist edits stay with the origin where you made them. `http://localhost:3001` and `http://127.0.0.1:3001` are also separate origins.

### `/api` requests return 403 `PROXY_FORBIDDEN_CALLER`

The local API only serves the app itself. Open the app on `127.0.0.1` or `localhost`, not through another host name, a LAN address or a tunnel.

## Next steps

- [DEVELOPMENT.md](DEVELOPMENT.md): local development setup, scripts and conventions.
- [TESTING.md](TESTING.md): test suites and how to run them. A bare `npx playwright test` runs only the mocked browser specs, with unmocked broker traffic blocked. Do not set `E2E_ALLOW_DEMO_BROKER` or `E2E_ALLOW_LIVE_ACCOUNT` before reading the opt-in section there: those specs use your real broker accounts.
- [CONFIGURATION.md](CONFIGURATION.md): environment variables, config files and defaults.
- [ARCHITECTURE.md](ARCHITECTURE.md): how the app is put together.
- [README](../README.md): features and keyboard shortcuts.
