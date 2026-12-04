import type { IncomingMessage } from 'node:http';

/**
 * /api injects the owner's Capital.com key and credentials, so only the app
 * itself may reach it. The app is served from this same server on loopback and
 * calls /api same-origin, which means:
 *
 *  - `Host` must be a loopback name. A DNS-rebinding page reaches 127.0.0.1
 *    under its own host name and is refused here.
 *  - `Origin`, when the browser sends one, must be the origin of that Host.
 *    Other sites (and other localhost ports) are refused.
 *
 * This runs before Vite's own host/CORS middlewares, so nothing else guards /api.
 */

const LOOPBACK_HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

export type RejectReason = 'host' | 'origin';

/** Why a request to /api must be refused, or `null` when it may be served. */
export function rejectReason(req: Pick<IncomingMessage, 'headers' | 'socket'>): RejectReason | null {
  const host = req.headers.host;
  if (!host || !LOOPBACK_HOST_RE.test(host)) return 'host';

  const origin = req.headers.origin;
  if (origin === undefined) return null;

  const scheme = (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? 'https' : 'http';
  return origin.toLowerCase() === `${scheme}://${host}`.toLowerCase() ? null : 'origin';
}
