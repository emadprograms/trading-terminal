import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'http';

/**
 * Shared guards for the api/*.ts handlers. (The `_` prefix keeps this file from
 * being routable.) Who may call /api at all is decided before the handlers run,
 * in scripts/request-guard.ts.
 */

export function sendJson(res: ServerResponse, statusCode: number, body: object): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

export type TradingEnvironment = 'DEMO' | 'LIVE';

/** LIVE trades real money, so the server owner has to opt in explicitly. */
export function isLiveTradingAllowed(): boolean {
  return process.env.ALLOW_LIVE_TRADING === 'true';
}

/** The Capital.com environment a request targets (X-Environment, default DEMO). */
export function requestedEnvironment(req: IncomingMessage): TradingEnvironment {
  const header = req.headers['x-environment'];
  return typeof header === 'string' && header.toUpperCase() === 'LIVE' ? 'LIVE' : 'DEMO';
}

/**
 * The environment to forward the request to, or `null` after refusing it with
 * 403 because it targets LIVE and the server does not allow that.
 */
export function authorizeEnvironment(req: IncomingMessage, res: ServerResponse): TradingEnvironment | null {
  const environment = requestedEnvironment(req);
  if (environment === 'LIVE' && !isLiveTradingAllowed()) {
    sendJson(res, 403, {
      errorCode: 'PROXY_LIVE_TRADING_DISABLED',
      developerMessage: 'LIVE trading is disabled on this server. Set ALLOW_LIVE_TRADING=true in its environment to enable it.',
    });
    return null;
  }
  return environment;
}

const DROPPED_UPSTREAM_HEADERS = new Set(['transfer-encoding', 'content-length', 'connection', 'keep-alive']);

/**
 * Copy the broker's response headers to our response. The app is same-origin, so
 * no `Access-Control-*` grant may reach the browser, including the broker's own.
 */
export function forwardUpstreamHeaders(res: ServerResponse, headers: IncomingHttpHeaders): void {
  for (const [key, value] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (!value || DROPPED_UPSTREAM_HEADERS.has(name) || name.startsWith('access-control-')) continue;
    res.setHeader(key, value);
  }
}
