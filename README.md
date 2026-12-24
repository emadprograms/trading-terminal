# Trading Terminal

A keyboard-driven live market terminal for trading a Capital.com account (Demo or Live), run entirely on your own machine.

The app is a React single-page application served by Vite. The same local Vite server answers `/api/*` and forwards those requests to Capital.com, adding your API key and login credentials on the server side. Live prices stream to the browser over a Capital.com WebSocket. The app is hosted locally only; no separate backend process, hosting CLI or cloud deployment is needed.

## Features

- Multi-chart workspace with layouts of one to four charts, color-linked symbol groups and `1min`, `5min`, `15min`, `30min`, `1H` and `1D` timeframes (`lightweight-charts`).
- Market, limit and stop orders with stop distance and guaranteed stop settings per ticker.
- Drag a limit or stop order's line on the chart to move it to a new price. Its stop loss and take profit keep their distance and move with it.
- Stop to breakeven: press `Alt + B`, or click **BE** on a position's tag on the chart, to move its stop loss to the entry price. It only moves once price is past the entry.
- Keyboard order entry and position management.
- Watchlists synced with Capital.com, price alerts, trade log and order history.
- Candle-close alerts: in the Alerts form, set **Fires on** to **Candle close** and the alert only fires when a candle on the chart's timeframe closes past the level. A wick through the level that closes back does not fire.
- Yesterday's high, low and close as dotted lines on every chart (regular hours for US stocks), and a Gap up / Gap down flag in the watchlist when today's open (or the price before the open) is outside yesterday's range. One switch in the chart's settings menu turns both off.
- Ray and rectangle drawings, saved across reloads; right-click one to label it OP, CPI, CZI, MAG or Zone. Volume profile and session shading.
- Regular-hours filtering for US shares and ETFs, with a toggle for extended hours. With extended hours hidden, recent daily candles are built from regular-hours 30-minute bars.

## Installation

You need:

- Node.js `>= 22.19.0` (required by the `undici` dependency). Use a 22 LTS or 24+ release.
- Git. The app must run from a git checkout, because `vite.config.ts` reads the current commit hash at startup.
- A Capital.com account (Demo or Live) with an API key.

```bash
git clone https://github.com/emadprograms/trading-terminal.git
cd trading-terminal
npm install
```

## Quick Start

1. Create a `.env.local` file in the project root with your own values:

   ```bash
   CAPITAL_API_KEY_DEMO=your_demo_api_key
   CAPITAL_USER=your_capital_login
   CAPITAL_PASSWORD=your_capital_password
   ```

2. Start the development server:

   ```bash
   npm run dev
   ```

3. Open http://127.0.0.1:3001. The app starts in the DEMO environment and logs in automatically.

For a production-like run, `npm start` builds the app and serves it with `vite preview` on the same address, including `/api/*`.

Both servers bind to `127.0.0.1` only.

## Configuration

Variables are read from `.env*` files in the project root (such as `.env.local`) or from the shell. Values already set in the shell take precedence.

| Variable | Required | Description |
|----------|----------|-------------|
| `CAPITAL_API_KEY_DEMO` | For DEMO | API key used for DEMO requests. |
| `CAPITAL_API_KEY_LIVE` | For LIVE | API key used for LIVE requests. |
| `CAPITAL_API_KEY` | No | Fallback when the environment-specific key is not set. |
| `CAPITAL_USER` | Yes | Login identifier, added to the login request by the local server. `VITE_CAPITAL_USER` is accepted as a fallback. |
| `CAPITAL_PASSWORD` | Yes | Login password, added the same way. `VITE_CAPITAL_PASSWORD` is accepted as a fallback. |
| `ALLOW_LIVE_TRADING` | For LIVE | Must be exactly `true` to permit LIVE requests. |
| `VITE_CF_ACCESS_CLIENT_ID` | No | Sent as the `CF-Access-Client-Id` header on broker requests when set. |
| `VITE_CF_ACCESS_CLIENT_SECRET` | No | Sent as the `CF-Access-Client-Secret` header on broker requests when set. |

See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for more detail.

### LIVE trading is opt-in

The server refuses every `LIVE` request (login included) with HTTP 403 unless `ALLOW_LIVE_TRADING` is exactly `true` in its environment. Without it only DEMO works. The app asks the server (`GET /api/config`) and disables the LIVE button accordingly; reload the page after changing the value.

### Local API protection

`/api` uses your key and credentials, so it only serves the app itself:

- The `Host` header must be `localhost`, `127.0.0.1` or `[::1]`, and the `Origin`, when sent, must match it. No CORS access is granted.
- Each handler forwards only the broker methods and paths the app uses. A new broker call must be added to the `ROUTES` list of its `api/*.ts` handler.
- `VITE_CAPITAL_*` and `VITE_CF_ACCESS_*` variables are withheld from `import.meta.env`, so client code cannot read them.

## Screen Layout

- **Charts** fill the middle. Each chart has its own header with the ticker, timeframe and trade controls.
- **Left bar:** the chart layout picker and Settings sit at its bottom. Settings has Account (DEMO or LIVE), Appearance (theme, profit and loss on or off) and Orders (default stop loss and take profit).
- **Bottom bar:** Orders, Alerts and Log tabs on the left (each opens a resizable panel), the account figures in the middle, and the connection dot and clock on the right. The dot is lit when the session and price stream are both up; hover it to see `Online` or `Disconnected`.
- **Right rail:** Order and Watchlist tabs. One panel opens at a time, and you can drag its left edge to resize it (double-click resets).

Charts shade the pre-market, after-hours and overnight sessions.

## Keyboard Shortcuts

Shortcuts act on exactly one chart: the one under the pointer, otherwise the one holding focus, one with an open symbol or interval prompt, or the selected chart.

Trade shortcuts send orders immediately, with no confirmation step.

**Shortcuts are off while you are typing in a field.** While focus is in a text, number or other typed input (order size, stop distance, level, search boxes), a text area, a drop-down list or editable text, or while an input method (IME) is composing, nothing below places, closes or changes anything, and the keys behave as they normally do in that field. Click outside the field (for example on a chart) or tab out of it to use shortcuts again. The one exception is `Escape`, which still closes the symbol or interval prompt while you type in it.

With a checkbox, radio button, slider or button-type input focused, `Alt + Q/W/A/S` still trade; all other keys (including `Space`, `Backspace` and the double-taps) are left to that control.

### Order placement

These place market orders using the ticker's configured order size, stop distance and guaranteed stop setting.

| Shortcut | Action |
|----------|--------|
| `Alt + Q` | Buy, full size |
| `Alt + W` | Buy, half size |
| `Alt + A` | Sell, full size |
| `Alt + S` | Sell, half size |

Adding `Shift` to any of these doubles the configured stop distance. With **Settings > Orders > Order size > Dollar risk**, the size is the risk divided by the stop distance (rounded down to whole shares, or to the broker's size step for crypto, forex and indices; half size uses half the risk), so a doubled stop gives half the shares. On LIVE, an order over the **LIVE limits per order** (max shares, max value) is refused. If the typed character does not match the key's QWERTY position (for example on an AZERTY layout), no order is placed and a warning is shown.

### Position management

A double-tap is two clean presses of the modifier on its own, in quick succession.

| Shortcut | Action |
|----------|--------|
| Double `Ctrl` | Flatten symbol: close all open positions on the chart's ticker |
| Double `Shift` | Scratch one position: close the one with the worst entry price in the net direction, without reversing the net position |
| Double `Alt` | Flatten half: reduce the net position by half, closing worst entries first and trimming the remainder with an opposite market order. Closes the whole symbol if the half is too small or the broker rejects its size |
| `Alt + B` | Stop to breakeven: move the stop loss of each open position on the chart's ticker to its entry price. Only once price is past the entry |
| `Alt + Shift + F` | Flatten all: close every open position on every symbol (same as FLATTEN ALL in the Log tab). Limit and stop orders keep working |
| `Alt + Shift + X` | Flatten everything: close every open position **and** cancel every limit and stop order, then check with the broker that nothing is left. It also catches an order that fills while it is being cancelled |

### Chart and navigation

| Shortcut | Action |
|----------|--------|
| Type letters, then `Enter` | Switch ticker (for example `AAPL`) |
| Type a number, then `Enter` | Switch timeframe (`1`, `5`, `15`, `30`, `60`, `1H`, `1D`) |
| `Space` / `Shift + Space` | Next / previous watchlist symbol |
| `Alt + J` | Toggle the ray drawing tool |
| `Alt + Shift + R` | Toggle the rectangle drawing tool |
| `Alt + Shift + E` | Toggle extended trading hours (ETH) |
| `Backspace` / `Delete` | Clear all drawings for the chart's ticker |
| `Escape` | Close the prompt, or cancel drawing mode |

## Development

| Command | Description |
|---------|-------------|
| `npm run dev` | Start the Vite dev server with the local `/api` handlers. Handler edits apply on the next request. |
| `npm start` | Build, then serve the build with `vite preview`. |
| `npm run build` | Build to `dist/`. |
| `npm run preview` | Serve an existing build. |
| `npm test` | Run the Vitest suite once. |
| `npm run test:watch` | Run Vitest in watch mode. |

Playwright specs are separate from `npm test`. A bare `npx playwright test` runs only the mocked specs, with unmocked broker traffic blocked. Specs that use your real demo account need `E2E_ALLOW_DEMO_BROKER=true` set in the shell and can place or close orders. The **LIVE** account spec needs `E2E_ALLOW_LIVE_ACCOUNT=i-accept-real-money-risk` and `ALLOW_LIVE_TRADING=true`. Read a spec before opting in, and see [docs/TESTING.md](docs/TESTING.md) and [tests/e2e/README.md](tests/e2e/README.md).

## Project Layout

| Path | Contents |
|------|----------|
| `src/` | React app: `components/`, `hooks/`, `store/` (Zustand), `services/` (API client), `lib/` (data sync, WebSocket, chart plugins) |
| `api/` | Node request handlers that proxy to Capital.com using `undici` |
| `scripts/` | Vite plugin, routing and request guard that serve `api/` locally |
| `tests/` | Unit, integration, performance and Playwright tests (more unit tests sit beside source files) |

Historical candles are cached in memory by `src/lib/sync-coordinator.ts` and stitched with live ticks. Settings, workspace, watchlist, alerts, trade state and drawings (`trading-terminal-drawings`) persist in the browser's `localStorage`.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit together.

## Tech Stack

- **Frontend:** React 18, Vite, TypeScript, Lightweight Charts, Zustand, TanStack Query, ky.
- **Local API:** Node request handlers served by Vite (dev and preview), Undici, Zod.
- **Real-time:** Capital.com WebSocket streaming.
- **Testing:** Vitest, Testing Library, MSW, Playwright.

## License

Private project. There is no license file.
