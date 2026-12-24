import type { IncomingMessage } from 'node:http';

/**
 * Whether the terminal is open in a browser on this Mac. Every open page asks /api/state for
 * changes every few seconds, or about once a minute when its tab is in the background, and says
 * so when it closes. The time limit is only for a page that could not (a crash, a killed browser).
 */
export const PAGE_OPEN_MS = 90_000;

const SEEN = Symbol.for('trading-terminal.local-pages-seen');
type Shared = typeof globalThis & { [SEEN]?: Map<string, number> };

/** When each page on this Mac last asked, by the page's own id. */
const pages = (): Map<string, number> => ((globalThis as Shared)[SEEN] ??= new Map());

/** A connection from this machine to itself: over loopback, or over its own Tailscale address. */
function fromThisMac(req: Pick<IncomingMessage, 'socket'>): boolean {
  const from = req.socket?.remoteAddress?.replace(/^::ffff:/, '');
  const to = req.socket?.localAddress?.replace(/^::ffff:/, '');
  return !!from && (from === to || from === '::1' || from.startsWith('127.'));
}

export function notePage(req: Pick<IncomingMessage, 'socket'>, now = Date.now(), page = ''): void {
  if (!fromThisMac(req)) return;
  for (const [id, seen] of pages()) if (now - seen >= PAGE_OPEN_MS) pages().delete(id);
  pages().set(page, now);
}

/** The page was closed: from now on an alert has to be shown on the Mac, unless another page is open. */
export function notePageClosed(req: Pick<IncomingMessage, 'socket'>, page: string): void {
  if (fromThisMac(req)) pages().delete(page);
}

export const isOpenOnThisMac = (now = Date.now()): boolean => [...pages().values()].some((seen) => now - seen < PAGE_OPEN_MS);
