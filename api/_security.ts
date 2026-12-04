import type { IncomingHttpHeaders, ServerResponse } from 'http';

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
