import { proxyRequest } from './_utils.js';
import { authorizeRoute, type AllowedRoute } from './_security.js';
import type { IncomingMessage, ServerResponse } from 'http';

/** The app only lists accounts; switching accounts goes through /api/session. */
const ROUTES: readonly AllowedRoute[] = [{ methods: ['GET'], path: /^\/api\/v1\/accounts$/ }];

/**
 * Granular proxy handler for Account management.
 * Handles /api/accounts/v1/accounts -> Capital.com /api/v1/accounts
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  console.log('[StabilityTrace] Accounts handler started');
  try {
    const urlPath = req.url?.split('?')[0] || '';
    const fullUrl = req.url || '';
    const subPath = urlPath.replace(/^\/api\/accounts/, '');

    // Construct the Capital.com API path
    const targetPath = subPath.startsWith('/v1') ? `/api${subPath}` : `/api/v1/accounts${subPath}`;

    // Preserve query string
    const queryIndex = fullUrl.indexOf('?');
    const finalPath = queryIndex >= 0 ? `${targetPath}${fullUrl.substring(queryIndex)}` : targetPath;

    if (!authorizeRoute(req, res, finalPath, ROUTES)) return;
    console.log(`[StabilityTrace] Accounts handler: method=${req.method}, subPath="${subPath}", finalPath="${finalPath}"`);

    await proxyRequest(req, res, finalPath);
    console.log('[StabilityTrace] Accounts handler completed');
  } catch (err) {
    console.error('[StabilityTrace] Accounts handler CRASH:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Internal Server Error', message: (err as Error).message }));
    }
  }
}
