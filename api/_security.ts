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

/** One entry of a handler's allow-list: which methods may reach which broker paths. */
export interface AllowedRoute {
  methods: readonly string[];
  /** Matched against the upstream pathname (no query string). */
  path: RegExp;
}

/** The URL without its query string or fragment. */
export const pathnameOf = (url: string): string => url.split(/[?#]/, 1)[0];

// RFC 3986 path characters: excludes "/", "\", spaces and a lone "%".
const SEGMENT_RE = /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@]|%[0-9A-Fa-f]{2})+$/;

function isSafeSegment(segment: string): boolean {
  if (!SEGMENT_RE.test(segment)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return false;
  }
  // "%" left after one decoding means double encoding.
  return decoded !== '.' && decoded !== '..' && !/[/\\%\u0000-\u001f\u007f]/.test(decoded);
}

/**
 * True when no segment can change which resource the broker URL points to. The
 * upstream URL parser resolves `%2e%2e` like `..` and treats `\` like `/`, so a
 * prefix check alone could be escaped. Empty segments are refused too.
 */
export function isSafePathname(pathname: string): boolean {
  return pathname.startsWith('/') && pathname.slice(1).split('/').every(isSafeSegment);
}

/**
 * Allow-list check for the broker request a handler is about to make. Returns
 * false after refusing it. Refusals are 403/405 and never 404: the client reads
 * "not found" on a DELETE as "this deal is already closed".
 */
export function authorizeRoute(
  req: IncomingMessage,
  res: ServerResponse,
  upstreamUrl: string,
  allowed: readonly AllowedRoute[],
): boolean {
  const pathname = pathnameOf(upstreamUrl);
  const matches = isSafePathname(pathname) ? allowed.filter((route) => route.path.test(pathname)) : [];
  if (matches.length === 0) {
    sendJson(res, 403, {
      errorCode: 'PROXY_PATH_NOT_ALLOWED',
      developerMessage: 'The local proxy does not forward this path.',
    });
    return false;
  }

  const methods = [...new Set(matches.flatMap((route) => route.methods))];
  if (!methods.includes(req.method || 'GET')) {
    res.setHeader('Allow', methods.join(', '));
    sendJson(res, 405, {
      errorCode: 'PROXY_METHOD_NOT_ALLOWED',
      developerMessage: 'The local proxy does not forward this method for this path.',
    });
    return false;
  }
  return true;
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
