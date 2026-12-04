/**
 * URL -> handler-file routing for the local /api server (see vite-api-plugin.ts).
 *
 * Rules:
 *   /api/<name>            -> api/<name>.ts
 *   /api/<prefix>/<rest>   -> api/<prefix>.ts   (only for SUBPATH_HANDLERS)
 *
 * Handler names must be lowercase letters, digits or dashes. That excludes
 * private modules (`_utils`), tests (`order.test`), explicit extensions
 * (`ping.ts`), traversal (`..`) and percent-encoded tricks (`%5Futils`).
 */

/** Handlers that receive every request under `/api/<name>/...`. */
export const SUBPATH_HANDLERS: ReadonlySet<string> = new Set([
  'session',
  'market',
  'order',
  'accounts',
  'debug',
  'watchlist',
]);

const API_PATH_RE = /^\/api\/([^/]+)(\/.*)?$/;
const HANDLER_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

/** True when the request path belongs to the /api namespace. */
export function isApiPath(url: string): boolean {
  const pathname = url.split(/[?#]/, 1)[0];
  return pathname === '/api' || pathname.startsWith('/api/');
}

/**
 * Map a request URL (path + optional query) to the handler file that serves it,
 * relative to the project root (e.g. `api/session.ts`), or `null` when no
 * handler may serve it. Does not check that the file exists.
 */
export function resolveApiRoute(url: string): string | null {
  const pathname = url.split(/[?#]/, 1)[0];
  const match = API_PATH_RE.exec(pathname);
  if (!match) return null;

  const [, name, subPath] = match;
  if (!HANDLER_NAME_RE.test(name)) return null;
  if (subPath !== undefined && !SUBPATH_HANDLERS.has(name)) return null;

  return `api/${name}.ts`;
}
