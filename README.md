# Trading Terminal 🚀

Trading Terminal is a professional-grade, lightning-fast live market terminal connected directly to Capital.com. It is designed for maximum speed, utilizing advanced data caching and a serverless proxy architecture to provide sub-second trade execution and chart switching.

## 🏗️ Architecture

- **Local API Proxy:** Replaces legacy middleware (like Hono/Cloudflare Tunnels) with lightweight Node request handlers (`api/*.ts`) served by the Vite server itself (`scripts/vite-api-plugin.ts`). Requests are proxied via `undici` to securely inject Capital.com API credentials without exposing them to the client.
- **In-Memory Caching Engine:** The `syncCoordinator` manages thousands of historical candles and real-time ticks entirely in-memory using an optimized `Map` to ensure zero-lag switching, keeping the main React thread free without the overhead of database transactions. (SQLite WASM is still available but restricted to static backtesting playback).
- **Intelligent Data Stitching:** Automatically prepends historical REST data via infinite scroll, stitches it with live WebSocket streams, and features a custom resampling engine to generate accurate 1D (Daily) candles strictly for Regular Trading Hours (RTH) using 30-minute intraday data.
- **High-Performance Rendering:** Powered by `lightweight-charts` for fluid price updates, zero-flicker chart reuse, and immediate rendering upon symbol switching.
- **Visual FIFO Netting Engine:** An instantaneous UI-layer netting engine intercepting optimistic counter-orders. It mathematically nets opposing positions in-memory to prevent visual UI flicker and psychological ghost positions while the broker backend executes the actual cleanup.

## ⚡ Keyboard Shortcuts & Execution

The terminal is heavily optimized for keyboard-driven execution to ensure traders never miss an entry.

**Shortcuts are off while you are typing in a field.** While focus is in a text, number or other typed input (order size, stop distance, level, search boxes), a text area, a drop-down list or editable text, or while an input method (IME) is composing, nothing below places, closes or changes anything, and the keys behave as they normally do in that field. Click outside the field (for example on a chart) or tab out of it to use shortcuts again. The one exception is `Escape`, which still closes the ticker/timeframe prompt while you type in it.

With a checkbox, radio button, slider or button-type input focused, `Alt + Q/W/A/S` still trade; all other keys (including `Space`, `Backspace` and the double-taps) are left to that control.

### Order Placement
- **`Alt + Q`**: Buy (Full Size)
- **`Alt + W`**: Buy (Half Size)
- **`Alt + A`**: Sell (Full Size)
- **`Alt + S`**: Sell (Half Size)

### Position Management
- **`Double Ctrl` (Tap twice)**: Flatten Symbol (Close all positions for the active ticker)
- **`Double Shift` (Tap twice)**: Scratch Closest (Close the single position closest to the current market price)
- **`Double Alt` (Tap twice)**: Flatten Half (Dynamically scale out 50% of your position. Features **Smart Fractional Halving** that automatically matches the original order's step size constraints and safely falls back to a full close if the halved size violates the broker's minimum limits).

### Chart & Navigation
- **`Type Letters`**: Instantly switch ticker (e.g., type "AAPL")
- **`Type Numbers`**: Instantly change timeframe (e.g., type "15" for 15m)
- **`Space` / `Shift + Space`**: Navigate forward/backward through your Watchlist
- **`Alt + J`**: Toggle Ray drawing tool
- **`Alt + Shift + R`**: Toggle Rectangle drawing tool
- **`Alt + Shift + E`**: Toggle Extended Trading Hours (ETH) visibility
- **`Backspace` / `Delete`**: Clear all drawings on the current chart
- **`Escape`**: Cancel drawing / Cancel keyboard input

## 🚀 Getting Started

### Prerequisites
- A Capital.com account (Demo or Live).
- Environment variables configured in `.env.local` (read server-side only by the `/api` handlers):
  - `CAPITAL_API_KEY_DEMO`
  - `CAPITAL_API_KEY_LIVE`
  - `CAPITAL_USER` / `CAPITAL_PASSWORD` (optional, injected into the login request; `VITE_CAPITAL_USER` / `VITE_CAPITAL_PASSWORD` are accepted as fallbacks)
  - `ALLOW_LIVE_TRADING=true` (optional; **required for LIVE**, see below)

### LIVE trading is opt-in
The server refuses every `LIVE` request (login included) with HTTP 403 unless `ALLOW_LIVE_TRADING` is exactly `true` in its environment (`.env.local` or the shell). Without it only DEMO works. The app asks the server (`GET /api/config`) and disables the LIVE button accordingly; reload the page after changing the value.

### Running Locally
1. Install dependencies: `npm install`.
2. Development: `npm run dev` (http://127.0.0.1:3001). The Vite server also serves `/api/*` by running the handlers in `api/*.ts` with the keys from `.env.local`; handler edits apply on the next request.
3. Production-like run: `npm start` (builds, then `vite preview` on http://127.0.0.1:3001, serving `/api/*` the same way).

Both servers bind to `127.0.0.1` only; no separate backend process or hosting CLI is needed.

### Local API protection
`/api` uses your key and credentials, so it only serves the app itself:
- the `Host` must be `localhost`, `127.0.0.1` or `[::1]`, and the `Origin`, when sent, must match it (no CORS is granted to anything);
- each handler forwards only the broker methods and paths the app uses. A new broker call must be added to the `ROUTES` list of its `api/*.ts` handler;
- `VITE_CAPITAL_*` and `VITE_CF_ACCESS_*` are withheld from `import.meta.env`, so client code cannot read them.

## 🛠️ Tech Stack

- **Frontend**: React 18, Vite, Lightweight Charts, Zustand (State), React Query.
- **Backend Proxy**: Node request handlers (`api/`) served by Vite (dev and preview), Undici.
- **Data/Cache**: In-Memory `Map` via `syncCoordinator` (Live), Web Worker + `sql.js` (Static Playback).
- **Real-time**: WebSockets for live pricing and account synchronization.

## 📄 License

MIT
