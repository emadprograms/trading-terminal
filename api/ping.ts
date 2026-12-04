import { proxyRequest } from './_utils.js';
import { authorizeRoute, sendJson, type AllowedRoute } from './_security.js';
import type { IncomingMessage, ServerResponse } from 'http';

const UPSTREAM_PATH = '/api/v1/ping';
const ROUTES: readonly AllowedRoute[] = [{ methods: ['GET'], path: /^\/api\/v1\/ping$/ }];

/**
 * Session keep-alive: /api/ping -> Capital.com GET /api/v1/ping (needs the
 * session tokens, which the client attaches).
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (!authorizeRoute(req, res, UPSTREAM_PATH, ROUTES)) return;
    await proxyRequest(req, res, UPSTREAM_PATH);
  } catch (err) {
    console.error('[StabilityTrace] Ping handler CRASH:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }
}
