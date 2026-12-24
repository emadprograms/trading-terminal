# Trading Terminal

A keyboard-driven live market terminal for trading a Capital.com account (Demo or Live), run entirely on your own machine.

The app is a React single-page application served by Vite. The same local Vite server answers `/api/*` and forwards those requests to Capital.com, adding your API key and login credentials on the server side. Live prices stream to the browser over a Capital.com WebSocket. The app is hosted on your own machine only; no separate backend process, hosting CLI or cloud deployment is needed. Your other Tailscale devices can open it too, if you allow that.

## Features

- Multi-chart workspace with layouts of one to four charts, color-linked symbol groups and `1min`, `5min`, `15min`, `30min`, `1H` and `1D` timeframes (`lightweight-charts`).
- Market, limit and stop orders with stop distance and guaranteed stop settings per ticker.
- Drag a limit or stop order's line on the chart to move it to a new price. Its stop loss and take profit keep their distance and move with it.
- Stop to breakeven: press `Alt + B`, or click **BE** on a position's tag on the chart, to move its stop loss to the entry price. It only moves once price is past the entry.
- Automatic breakeven (**Settings > Orders**, off by default): once a trade is up a set number of times the risk of its first stop, its stop moves to the entry price by itself, once per trade. On DEMO also with the page closed ([more](#automatic-breakeven)).
- A limit or stop price on the wrong side of the market (a buy limit above it, for example) is refused before it is sent.
- Keyboard order entry and position management.
- Watchlists synced with Capital.com, price alerts, trade log and order history.
- Alerts with the page closed: while the server runs and the Mac is awake, it watches the active alerts itself. See [Alerts with the page closed](#alerts-with-the-page-closed).
- "Prices stopped" warning: a red strip across the top while the price stream is down or the login is lost, with how long prices have been standing still.
- Daily loss limit (**Settings > Orders**): new orders are refused once the day's loss reaches your amount, until midnight New York time. Closing always works. Empty by default.
- Trade journal in the **Orders** tab: win rate, average win and loss, R (result divided by the risk planned at entry), the spread paid, a note per trade and a CSV export, for today, 7 days, 30 days or all. The spread is an estimate from Capital.com's one-minute bid and ask prices: half the spread on each fill. It is already inside the profit or loss, so it is never taken off again. Overnight fees are not included.
- Indicators for each chart separately: two EMAs, two SMAs, Bollinger Bands, VWAP, RSI, MACD (12, 26, 9) and ATR (14). Use the **Indicators** button in the chart's header, or the gear menu on a narrow chart. The length of the averages, bands and RSI can be changed. They use the candles on the chart, which are bid prices. VWAP uses Capital.com's own volume and bid candles, so it differs from an exchange VWAP.
- An automatic stop loss that can be sized from the ATR instead of a percent of price (**Settings > Orders**).
- US market hours that know overnight trading, holidays and early closes. The calendar follows the exchange's published rules; a one-off closure is not known to it.
- One setup on every device: settings, chart layout, drawings, alerts and journal are saved on the Mac. See [Saved setup](#saved-setup).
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

Both servers listen on `127.0.0.1` only, unless `TAILNET_HOST` is set.

### Opening it from your other Tailscale devices

Set `TAILNET_HOST` in `.env.local` to this machine's Tailscale names, separated by commas, and restart:

```bash
TAILNET_HOST=my-mac,my-mac.my-tailnet.ts.net
```

The server then listens on the machine's Tailscale address **instead of** `127.0.0.1`. Open `http://my-mac:3001` on every device, this one included. Wi-Fi neighbours cannot reach it. Anyone who can reach this machine on your tailnet can trade with your account and change the saved setup, so limit access in Tailscale if you share the tailnet.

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
| `TAILNET_HOST` | No | This machine's Tailscale names, to open the terminal from your other devices. |
| `ALERT_NTFY_TOPIC` | No | Sends fired alerts to your phone through [ntfy](https://ntfy.sh). 12 to 64 letters, digits, `-` or `_`; keep it secret. |
| `ALERT_NTFY_SERVER` | No | Another ntfy server than `https://ntfy.sh`. |
| `ALERTS_IN_BACKGROUND` | No | `false` stops the server from watching alerts while the page is closed. |
| `TERMINAL_STATE_DIR` | No | Folder of the saved setup. Default `~/.trading-terminal`. |
| `VITE_CF_ACCESS_CLIENT_ID` | No | Sent as the `CF-Access-Client-Id` header on broker requests when set. |
| `VITE_CF_ACCESS_CLIENT_SECRET` | No | Sent as the `CF-Access-Client-Secret` header on broker requests when set. |

See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for more detail.

### LIVE trading is opt-in

The server refuses every `LIVE` request (login included) with HTTP 403 unless `ALLOW_LIVE_TRADING` is exactly `true` in its environment. Without it only DEMO works. The app asks the server (`GET /api/config`) and disables the LIVE button accordingly; reload the page after changing the value.

### Local API protection

`/api` uses your key and credentials, so it only serves the app itself:

- The `Host` header must be `localhost`, `127.0.0.1` or `[::1]`, or a `TAILNET_HOST` name on a connection from a Tailscale address or this machine. The `Origin`, when sent, must match it. No CORS access is granted.
- Each handler forwards only the broker methods and paths the app uses. A new broker call must be added to the `ROUTES` list of its `api/*.ts` handler.
- `VITE_CAPITAL_*` and `VITE_CF_ACCESS_*` variables are withheld from `import.meta.env`, so client code cannot read them.

### Saved setup

Settings, order sizes, chart layout, theme, drawings, alerts, the trade journal and the daily loss limit are saved in `~/.trading-terminal/state.json`, readable by your user only. Every browser and device that opens the terminal uses it. No login, session or API key is stored there. The watchlist stays with Capital.com.

- Changes show on your other open devices within a few seconds. Chart layout, order sizes and the default stop and target wait until a device opens or reloads the page, so nothing jumps while you are trading on it.
- The first time a browser meets a setup that is already on the Mac, what only that browser has is added to it. Where both have a different value, the Mac's counts, and the browser's old copy is kept in `backups/`.
- `backups/` also gets a copy of the file before the first change of each day, for 14 days of changes. To go back, stop the server, copy one over `state.json` and start again.
- If the file cannot be reached, the page works with the browser's own copy and catches up later.

### Starting with the Mac

```bash
npm run autostart:on       # turn it on, and start the server now
npm run autostart:status   # is it on, is it answering
npm run autostart:restart  # after a git pull or a change to .env.local
npm run autostart:off      # stop the server and turn it off
```

This adds a macOS login item (`~/Library/LaunchAgents/com.tradingterminal.server.plist`) that starts the terminal when you log in to the Mac, and again if it stops, so alerts keep working after a restart. It serves a build of the app on the usual address, and holds no keys. The log is `~/Library/Logs/trading-terminal.log`. After a restart of the Mac nothing runs until you have logged in.

Only one copy runs at a time: while it is on, `npm run dev` and `npm start` stop with "Port 3001 is already in use". Turn it off first to work on the code, or before running the Playwright tests.

### Alerts with the page closed

While the server is running (started by hand or [with the Mac](#starting-with-the-mac)) and the Mac is awake, the server follows the prices of your active alerts over its own read-only DEMO login and judges them by the same rules as the page (prices are Capital.com's DEMO prices, also when you trade LIVE). At most 40 symbols are followed.

A fired alert is marked as fired on every device, and shown as a macOS notification when the terminal is not open in a browser on the Mac. That starts as soon as the last page is closed; after a browser crash it takes up to 90 seconds. To get it on your phone as well, install the ntfy app, subscribe to a long random topic name and set the same name as `ALERT_NTFY_TOPIC` in `.env.local`. The text of the alert then passes through the ntfy server, and anyone who knows the topic can read it. Nothing is sent to a phone without that setting.

### Automatic breakeven

Turn it on in **Settings > Orders**. It covers every open position with a stop, but not trailing stops.

- **DEMO:** the server moves the stop, with the page open or closed, over its own DEMO login. It follows the DEMO account the terminal was last on. The Mac must be awake and online.
- **LIVE:** the open page moves the stop, so it works only while the terminal is open. The server never logs in to LIVE.

Each trade is handled once, whatever is reloaded or restarted: if you move the stop back, it stays there. The record is `~/.trading-terminal/breakeven.json`; if that file cannot be read, nothing is moved and the terminal says so. After three failed tries it gives up on that trade and tells you. Messages appear in the terminal, or as a macOS notification when it is closed. They are not sent to your phone.

## Screen Layout

- **Charts** fill the middle. Each chart has its own header with the ticker, timeframe and trade controls.
- **Left bar:** the chart layout picker and Settings sit at its bottom. Settings has Account (DEMO or LIVE), Appearance (theme, the figures in the bottom bar and the time zone) and Orders (default stop loss and take profit, order size, LIVE limits and the daily loss limit).
- **Bottom bar:** Orders, Alerts and Log tabs on the left (each opens a resizable panel), the clock with the market session dot in the middle, and the account figures on the right. The dot is yellow before the open, green in regular hours, blue after hours, dim blue overnight and grey when the US market is closed; hover it for the name, holidays and early closes included.
- **Connection:** there is no connection dot. A red strip across the top appears when prices stop, and the account figures say `No Active Session` when there is no login.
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
| `npm run autostart:on` | Start the server at every login (`:off`, `:restart`, `:status`). macOS only. |
| `npm test` | Run the Vitest suite once. |
| `npx tsc --noEmit` | Type check. |
| `npm run test:watch` | Run Vitest in watch mode. |

GitHub runs the type check, the tests and the build on every push (`.github/workflows/tests.yml`). They use a simulated broker and no secrets.

Playwright specs are separate from `npm test`. A bare `npx playwright test` runs only the mocked specs, with unmocked broker traffic blocked. Specs that use your real demo account need `E2E_ALLOW_DEMO_BROKER=true` set in the shell and can place or close orders. The **LIVE** account spec needs `E2E_ALLOW_LIVE_ACCOUNT=i-accept-real-money-risk` and `ALLOW_LIVE_TRADING=true`. Read a spec before opting in, and see [docs/TESTING.md](docs/TESTING.md) and [tests/e2e/README.md](tests/e2e/README.md).

## Project Layout

| Path | Contents |
|------|----------|
| `src/` | React app: `components/`, `hooks/`, `store/` (Zustand), `services/` (API client), `lib/` (data sync, WebSocket, chart plugins) |
| `api/` | Node request handlers that proxy to Capital.com using `undici`, and `state.ts` for the saved setup |
| `scripts/` | Vite plugin, routing and request guard that serve `api/` locally, the saved setup file and the alert watcher |
| `tests/` | Unit, integration, performance and Playwright tests (more unit tests sit beside source files) |

Historical candles are cached in memory by `src/lib/sync-coordinator.ts` and stitched with live ticks. Each browser keeps its own copy of the setup, the watchlist and the trade state in `localStorage`; the setup is shared through the file described under [Saved setup](#saved-setup).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit together.

## Tech Stack

- **Frontend:** React 18, Vite, TypeScript, Lightweight Charts, Zustand, TanStack Query, ky.
- **Local API:** Node request handlers served by Vite (dev and preview), Undici, Zod.
- **Real-time:** Capital.com WebSocket streaming.
- **Testing:** Vitest, Testing Library, MSW, Playwright.

## License

Private project. There is no license file.
