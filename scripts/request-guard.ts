import type { IncomingMessage } from 'node:http';

/**
 * /api injects the owner's Capital.com key and credentials, so only the app
 * itself may reach it. The app is served from this same server and calls /api
 * same-origin, which means:
 *
 *  - `Host` must be a loopback name. A DNS-rebinding page reaches 127.0.0.1
 *    under its own host name and is refused here.
 *  - Or, when the owner opts in with TAILNET_HOST (see tailnet.ts), one of
 *    their Tailscale names, and only on a connection that comes from a
 *    Tailscale address or this machine.
 *  - `Origin`, when the browser sends one, must be the origin of that Host.
 *    Other sites (and other localhost ports) are refused.
 *
 * This runs before Vite's own host/CORS middlewares, so nothing else guards /api.
 */

const LOOPBACK_HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const PORT_RE = /^\d{1,5}$/;

export type RejectReason = 'host' | 'origin';

/** Tailscale's address range, 100.64.0.0/10, or loopback (IPv4, IPv6, or IPv4-mapped). */
export function isTailnetOrLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const ip = address.toLowerCase().replace(/^::ffff:/, '');
  if (ip === '::1') return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || (a === 100 && b >= 64 && b <= 127);
}

/** `name` or `name:port`, with `name` exactly one of the allowed host names. */
function isAllowedName(host: string, names: readonly string[]): boolean {
  const colon = host.lastIndexOf(':');
  const name = colon === -1 ? host : host.slice(0, colon);
  if (colon !== -1 && !PORT_RE.test(host.slice(colon + 1))) return false;
  return names.some((n) => n.toLowerCase() === name.toLowerCase());
}

/** Why a request to /api must be refused, or `null` when it may be served. */
export function rejectReason(
  req: Pick<IncomingMessage, 'headers' | 'socket'>,
  tailnetHosts: readonly string[] = [],
): RejectReason | null {
  const host = req.headers.host;
  if (!host) return 'host';
  const allowed =
    LOOPBACK_HOST_RE.test(host) ||
    (tailnetHosts.length > 0 &&
      isAllowedName(host, tailnetHosts) &&
      isTailnetOrLoopbackAddress(req.socket?.remoteAddress));
  if (!allowed) return 'host';

  const origin = req.headers.origin;
  if (origin === undefined) return null;

  const scheme = (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? 'https' : 'http';
  return origin.toLowerCase() === `${scheme}://${host}`.toLowerCase() ? null : 'origin';
}
