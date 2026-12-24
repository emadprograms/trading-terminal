import type { IncomingMessage } from 'node:http';

/**
 * Whether the terminal is open in a browser on this Mac. Every open page asks /api/state for
 * changes every few seconds, or about once a minute when its tab is in the background.
 */
export const PAGE_OPEN_MS = 90_000;

const SEEN = Symbol.for('trading-terminal.local-page-seen');
type Shared = typeof globalThis & { [SEEN]?: number };

/** A connection from this machine to itself: over loopback, or over its own Tailscale address. */
function fromThisMac(req: Pick<IncomingMessage, 'socket'>): boolean {
  const from = req.socket?.remoteAddress?.replace(/^::ffff:/, '');
  const to = req.socket?.localAddress?.replace(/^::ffff:/, '');
  return !!from && (from === to || from === '::1' || from.startsWith('127.'));
}

export function notePage(req: Pick<IncomingMessage, 'socket'>, now = Date.now()): void {
  if (fromThisMac(req)) (globalThis as Shared)[SEEN] = now;
}

export const isOpenOnThisMac = (now = Date.now()): boolean => now - ((globalThis as Shared)[SEEN] ?? -Infinity) < PAGE_OPEN_MS;
