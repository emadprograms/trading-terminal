# API

The API of Trading Terminal is a local proxy in front of the Capital.com REST API. The Vite server (`npm run dev` or `npm start`) serves it on the same origin as the app, by default at `http://127.0.0.1:3001/api`. The handlers are the files in `api/*.ts`; the hosting layer is in `scripts/`.

Apart from `/api/config`, `/api/state` and `/api/breakeven`, the proxy defines no data model of its own. It checks a request, adds the API key, forwards it to the broker and streams the broker's answer back. Request and response fields described here are the ones this repository sends, validates or reads. For the full broker schemas, see the Capital.com API documentation.

Live prices are not part of this API. The browser connects to the broker's streaming WebSocket directly (see [ARCHITECTURE.md](ARCHITECTURE.md)).

## Authentication

### Who may call `/api`

The proxy uses your API key and login credentials, so `scripts/request-guard.ts` checks every `/api` request before any handler runs:

| Header | Rule |
|--------|------|
| `Host` | Required. Must be `localhost`, `127.0.0.1` or `[::1]`, or a `TAILNET_HOST` name when the connection comes from a Tailscale address or this machine, with or without a port. |
| `Origin` | Optional. If present, must equal the scheme and `Host` of the request (for example `http://127.0.0.1:3001`). |

A request that fails either rule gets HTTP 403 with `errorCode: PROXY_FORBIDDEN_CALLER`. No `Access-Control-*` headers are sent, including any the broker returns.

These rules keep other websites and other localhost ports in the browser out. They do not authenticate programs: a local process that sends a loopback `Host` and no `Origin` is accepted.

### Broker session

1. Log in with `POST /api/session`. The server adds the API key, and fills in `identifier` and `password` from its environment when the body lacks them.
2. Read the `CST` and `X-SECURITY-TOKEN` response headers.
3. Send both headers on later requests.

```bash
curl -i -X POST http://127.0.0.1:3001/api/session \
  -H 'Content-Type: application/json' \
  -d '{}'

curl http://127.0.0.1:3001/api/accounts/v1/accounts \
  -H 'CST: <cst-from-login>' \
  -H 'X-SECURITY-TOKEN: <token-from-login>'
```

Send at least `{}` as the login body. Credentials are only filled in when there is a JSON body to add them to.

### Request headers

| Header | Sent by the caller | Effect |
|--------|--------------------|--------|
| `CST` | After login | Forwarded to the broker. |
| `X-SECURITY-TOKEN` | After login | Forwarded to the broker. |
| `X-Environment` | Optional | `LIVE` (any letter case) targets the live API. Anything else, or no header, targets DEMO. |

No other request headers are forwarded. The server sets these itself:

- `Content-Type: application/json`
- `X-CAP-API-KEY`, from `CAPITAL_API_KEY_DEMO` or `CAPITAL_API_KEY_LIVE`, falling back to `CAPITAL_API_KEY`
- `CF-Access-Client-Id` and `CF-Access-Client-Secret`, when `VITE_CF_ACCESS_CLIENT_ID` and `VITE_CF_ACCESS_CLIENT_SECRET` are set

### LIVE requests

Every request that would reach the broker with `X-Environment: LIVE`, login included, is refused with HTTP 403 `PROXY_LIVE_TRADING_DISABLED` unless the server has `ALLOW_LIVE_TRADING=true` (exactly that value). See [CONFIGURATION.md](CONFIGURATION.md).

## Endpoints overview

"Tokens" says whether the call needs `CST` and `X-SECURITY-TOKEN`. The proxy does not check them; the broker does.

| Method | Local path | Broker path | Description | Tokens |
|--------|------------|-------------|-------------|--------|
| `GET` | `/api/config` | none | Server settings the app needs | No |
| `GET`, `PUT`, `POST` | `/api/state` | none | The setup saved on this machine: read the parts changed since a revision, save one part (409 with the current one if it moved on), keep a copy of what a browser had | No |
| `GET`, `POST` | `/api/breakeven` | none | Automatic breakeven, between the page and the server: is it working and what did it do; which DEMO account the terminal is on; which page may move the stop of a LIVE deal | No |
| `POST` | `/api/session` | `/api/v1/session` | Log in | No |
| `GET` | `/api/session` | `/api/v1/session` | Read the active account | Yes |
| `PUT` | `/api/session` | `/api/v1/session` | Switch the active account | Yes |
| `GET` | `/api/ping` | `/api/v1/ping` | Session keep-alive | Yes |
| `GET` | `/api/accounts/v1/accounts` | `/api/v1/accounts` | List accounts and balances | Yes |
| `GET` | `/api/market/v1/markets` | `/api/v1/markets` | Search markets or fetch market details | Yes |
| `GET` | `/api/market/v1/markets/{id}` | `/api/v1/markets/{id}` | One market resource | Yes |
| `GET` | `/api/market/v1/prices/{epic}` | `/api/v1/prices/{epic}` | Historical candles | Yes |
| `GET` | `/api/order/v1/positions` | `/api/v1/positions` | List open positions | Yes |
| `POST` | `/api/order/v1/positions` | `/api/v1/positions` | Place a market order | Yes |
| `PUT` | `/api/order/v1/positions/{dealId}` | `/api/v1/positions/{dealId}` | Amend a position's stop or take profit | Yes |
| `DELETE` | `/api/order/v1/positions/{dealId}` | `/api/v1/positions/{dealId}` | Close a position | Yes |
| `GET` | `/api/order/v1/workingorders` | `/api/v1/workingorders` | List working orders | Yes |
| `POST` | `/api/order/v1/workingorders` | `/api/v1/workingorders` | Place a limit or stop order | Yes |
| `DELETE` | `/api/order/v1/workingorders/{dealId}` | `/api/v1/workingorders/{dealId}` | Cancel a working order | Yes |
| `GET` | `/api/order/v1/confirms/{dealReference}` | `/api/v1/confirms/{dealReference}` | Verdict on a submitted deal | Yes |
| `GET` | `/api/order/v1/history/activity` | `/api/v1/history/activity` | Account activity history | Yes |
| `GET` | `/api/watchlist` | `/api/v1/watchlists` | List watchlists | Yes |
| `GET` | `/api/watchlist/{id}` | `/api/v1/watchlists/{id}` | Read one watchlist | Yes |
| `PUT` | `/api/watchlist/{id}` | `/api/v1/watchlists/{id}` | Add an epic to a watchlist | Yes |
| `DELETE` | `/api/watchlist/{id}/{epic}` | `/api/v1/watchlists/{id}/{epic}` | Remove an epic from a watchlist | Yes |

Anything not in this table is refused.

## Routing and request checks

### URL to handler

`scripts/api-routes.ts` maps a URL to a handler file:

- `/api/<name>` is served by `api/<name>.ts`.
- `/api/<name>/<rest>` is accepted only for `session`, `market`, `order`, `accounts` and `watchlist`.
- Names must be lowercase letters, digits or dashes. Private modules (`_utils`, `_security`), tests and explicit extensions cannot be reached.
- Anything else under `/api`, including `/api` itself and `/api/ping/extra`, returns HTTP 404.

For `market` and `order`, the `/v1` part of the local path is optional: `/api/market/prices/{epic}` and `/api/market/v1/prices/{epic}` reach the same broker path. `session` accepts `/api/session` and `/api/session/v1/session`; `accounts` accepts `/api/accounts` and `/api/accounts/v1/accounts`. `watchlist` paths take no `/v1`.

Query strings are passed to the broker by `accounts`, `market`, `order` and `watchlist`. `session` and `ping` drop them.

### Processing order

1. Caller guard (403 `PROXY_FORBIDDEN_CALLER`).
2. Routing (404).
3. The handler's `ROUTES` allow-list: unknown broker path (403) or method (405, with an `Allow` header).
4. Body validation, for `POST` and `PUT` on `order` only (400).
5. LIVE opt-in (403).
6. API key check (500). The `session` handler skips this step and forwards the request with an empty key.
7. Forward to the broker over HTTP/1.1 with `undici`.

Because validation comes before the LIVE check, an invalid LIVE order body is answered with 400.

`/api/config` is answered after step 2 with only its own method check.

### Path safety

Each path segment must consist of valid URL path characters. Empty segments (including a trailing slash), `.` and `..`, encoded slashes or backslashes, double encoding and control characters are refused with 403 `PROXY_PATH_NOT_ALLOWED`.

### Broker responses

The broker's status code, headers and body are passed through. The `transfer-encoding`, `content-length`, `connection`, `keep-alive` and `access-control-*` headers are removed. The exception is `GET /api/session`: of the broker's headers it forwards only `content-type` and `content-encoding` (so no `CST`, `X-SECURITY-TOKEN` or cookies), and it sets `Cache-Control: no-store`.

## Request and response formats

### Config

`GET /api/config` is answered locally, with `Cache-Control: no-store`. It needs no login and makes no broker call.

```json
{ "liveTradingAllowed": false }
```

### Session

**Log in** (`POST /api/session`). The app sends an empty object. `identifier` and `password` may be supplied for an explicit login; each one that is missing is taken from `CAPITAL_USER` / `CAPITAL_PASSWORD` (fallbacks `VITE_CAPITAL_USER` / `VITE_CAPITAL_PASSWORD`).

```json
{}
```

The tokens arrive in the `CST` and `X-SECURITY-TOKEN` response headers. From the body the app reads `currentAccountId`:

```json
{ "currentAccountId": "<account-id>" }
```

**Read the active account** (`GET /api/session`). The app reads `accountId`:

```json
{ "accountId": "<account-id>" }
```

**Switch account** (`PUT /api/session`):

```json
{ "accountId": "<account-id>" }
```

The app treats the broker error code `error.not-different.accountId` as success, because the requested account is already active.

### Ping

`GET /api/ping` keeps the broker session alive. The app calls it every 5 minutes.

### Accounts

`GET /api/accounts/v1/accounts` returns the broker's account list. The fields the app expects are typed as `Account` in `src/services/account.ts`:

```json
{
  "accounts": [
    {
      "accountId": "<account-id>",
      "accountName": "<name>",
      "accountAlias": null,
      "status": "<status>",
      "accountType": "<type>",
      "currency": "USD",
      "preferred": true,
      "canTransferFrom": true,
      "canTransferTo": true,
      "balance": { "balance": 1000, "available": 900, "deposit": 100, "profitLoss": 0 }
    }
  ]
}
```

### Market data

| Request | Query parameters the app sends | Response field the app reads |
|---------|--------------------------------|------------------------------|
| `GET /api/market/v1/prices/{epic}` | `resolution` (`MINUTE`, `MINUTE_5`, `MINUTE_15`, `MINUTE_30`, `HOUR`, `DAY`); optional `max` (the app caps it at 1000), `from`, `to` (`YYYY-MM-DDTHH:MM:SS`) | `prices` |
| `GET /api/market/v1/markets` | `searchTerm` | `markets` (`epic`, `instrumentName`, `instrumentType`) |
| `GET /api/market/v1/markets` | `epics`, comma-separated (the app sends up to 50) | `marketDetails` (`instrument.epic`, `.type`, `.currency`, `.openingHours`, `snapshot.decimalPlacesFactor`) |

A candle, as typed by `CapitalCandle` in `src/types/index.ts`:

```json
{
  "snapshotTime": "<time>",
  "snapshotTimeUTC": "<time>",
  "openPrice": { "bid": 100.0, "ask": 100.2 },
  "closePrice": { "bid": 100.5, "ask": 100.7 },
  "highPrice": { "bid": 101.0, "ask": 101.2 },
  "lowPrice": { "bid": 99.5, "ask": 99.7 },
  "lastTradedVolume": 1200
}
```

### Order bodies

`api/order.ts` validates `POST` and `PUT` bodies with Zod. A missing body is refused.

| Field | `POST /positions` | `POST /workingorders` | `PUT /positions/{dealId}` |
|-------|-------------------|-----------------------|---------------------------|
| `epic` | Required, non-empty string | Required, non-empty string | not validated |
| `direction` | Required, `BUY` or `SELL` | Required, `BUY` or `SELL` | not validated |
| `size` | Required, positive number | Required, positive number | not validated |
| `level` | not validated | Required, positive number | not validated |
| `type` | not validated | Required, `LIMIT` or `STOP` | not validated |
| `guaranteedStop` | Optional boolean | Optional boolean | Optional boolean |
| `stopLevel` | Optional number | Optional number | Optional number or `null` |
| `stopDistance` | Optional number | Optional number | Optional number or `null` |
| `profitLevel` | Optional number | Optional number | Optional number or `null` |

Validation checks the listed fields only. The original body is forwarded unchanged, so fields marked "not validated" and any other extra fields still reach the broker. `DELETE` bodies are not validated.

Market order:

```json
{ "epic": "US100", "direction": "BUY", "size": 1, "stopDistance": 50, "guaranteedStop": false }
```

Limit or stop order:

```json
{ "epic": "US100", "direction": "SELL", "size": 1, "level": 20000, "type": "LIMIT" }
```

Amendment:

```json
{ "stopLevel": 19800, "profitLevel": null }
```

### Order responses

An accepted order `POST` is expected to return a deal reference:

```json
{ "dealReference": "<deal-reference>" }
```

An HTTP 200 on `POST`, `PUT` or `DELETE` means the broker received the request, not that the deal was accepted. The verdict comes from `GET /api/order/v1/confirms/{dealReference}` (or the stream). The app requires `dealStatus` or `status` in that response, and also reads `dealId`, `level`, `affectedDeals` and the rejection reason when present.

```json
{ "dealStatus": "ACCEPTED", "dealId": "<deal-id>", "affectedDeals": [{ "dealId": "<deal-id>", "status": "OPENED" }] }
```

| Request | Response field the app requires |
|---------|---------------------------------|
| `GET /api/order/v1/positions` | `positions` array; entries carry `position` (`dealId`, `size`, `direction`) and `market` (`epic`) |
| `GET /api/order/v1/workingorders` | `workingOrders` array |
| `GET /api/order/v1/history/activity` | `activities` array |

For activity history the app sends `detailed=true` with either `lastPeriod` (seconds) or `from` and `to`.

### Watchlists

Lists can be read and their contents changed. The proxy does not allow creating or deleting a list.

`GET /api/watchlist` returns the index. The app reads `watchlists`:

```json
{ "watchlists": [{ "id": "<watchlist-id>", "name": "<name>" }] }
```

To add an instrument, send `PUT /api/watchlist/{id}`. The proxy does not validate this body.

```json
{ "epic": "AAPL" }
```

Remove one with `DELETE /api/watchlist/{id}/{epic}`.

## Error codes

### Errors produced by the proxy

Refusals use `errorCode` and `developerMessage`:

```json
{
  "errorCode": "PROXY_VALIDATION_ERROR",
  "developerMessage": "epic: epic is required, size: size must be positive"
}
```

| Status | `errorCode` | Meaning |
|--------|-------------|---------|
| 400 | `PROXY_VALIDATION_ERROR` | Order body is missing (`Request body is required`), is not JSON (`Invalid JSON payload`) or fails the schema (one `field: message` per issue). |
| 403 | `PROXY_FORBIDDEN_CALLER` | `Host` is neither a loopback name nor an allowed `TAILNET_HOST` name, or `Origin` does not match it. |
| 403 | `PROXY_PATH_NOT_ALLOWED` | The handler does not forward this broker path, or the path is unsafe. |
| 403 | `PROXY_LIVE_TRADING_DISABLED` | LIVE request without `ALLOW_LIVE_TRADING=true`. |
| 405 | `PROXY_METHOD_NOT_ALLOWED` | Method not allowed for this path. The `Allow` header lists the permitted methods. This includes `OPTIONS` and `HEAD`. |

Other failures use `error`, sometimes with `message`. Details stay in the server log.

| Status | Body | Meaning |
|--------|------|---------|
| 404 | `{"error":"Not Found"}` | No handler for this URL. |
| 500 | `{"error":"Configuration Error","message":"API key not configured"}` | No API key for the requested environment (all proxied handlers except `session`). |
| 500 | `{"error":"Session Error","message":"The session request failed."}` | The `session` handler failed, including when the broker could not be reached. |
| 500 | `{"error":"Internal Server Error"}` | A handler failed to load or threw. |
| 502 | `{"error":"Proxy Error","message":"The request to the broker failed."}` | The request to the broker failed (other handlers). |

Allow-list refusals are 403 or 405, never 404, because the app reads "not found" on a `DELETE` as "this deal is already closed".

### Broker errors

Errors from Capital.com keep the broker's status and body. The proxy does not rewrite them.

### How the app's client reacts

`src/services/client.ts` and `src/services/trade.ts` apply these rules. A new caller that places orders should keep them in mind.

- Requests time out after 10 seconds, or 30 seconds for `POST`. `ky` does not retry on its own.
- On 401 from any endpoint other than `/api/session`, a request that carried the current session token triggers one shared re-login and is replayed once. A non-`GET` request is replayed only if the account it was meant for is confirmed active.
- For trade calls, a timeout, network error, 408 or any 5xx means the outcome is unknown, not that the request failed.

## Rate limits

The local proxy applies no rate limiting, and `package.json` includes no rate-limiting library. Limits are those of the broker, and an HTTP 429 from it is passed through.

The app handles throttling in a few places:

| Area | Behaviour | Location |
|------|-----------|----------|
| Watchlist sync | Stops the current run on 401 or 429 and keeps the remaining changes queued | `src/store/useWatchlistStore.ts` |
| Market details | Retries a failed batch after 2, 5 and 15 seconds | `src/store/useInstrumentStore.ts` |
| Activity history | After a partial full read, waits 1 minute before the next full read (5 minutes otherwise) | `src/store/tradeSync.ts` |

## Adding or changing a route

1. Add the broker path and method to the `ROUTES` list of the relevant handler in `api/`.
2. For a new `POST` or `PUT` in `api/order.ts`, add a body schema in the handler.
3. For a new handler file, use a lowercase name. Add it to `SUBPATH_HANDLERS` in `scripts/api-routes.ts` if it serves `/api/<name>/...`.
4. Forward through `proxyRequest()` in `api/_utils.ts`.
5. Update the proxy tests in `tests/api/`, including the list of allowed and refused calls in `tests/api/route-allowlist.test.ts`.
