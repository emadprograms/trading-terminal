import { proxyRequest } from './_utils.js';
import { authorizeRoute, sendJson, type AllowedRoute } from './_security.js';
import type { IncomingMessage, ServerResponse } from 'http';

/** The app only lists accounts; switching accounts goes through /api/session. */
const ROUTES: readonly AllowedRoute[] = [{ methods: ['GET'], path: /^\/api\/v1\/accounts$/ }];

/**
 * Granular proxy handler for Account management.
 * Handles /api/accounts/v1/accounts -> Capital.com /api/v1/accounts
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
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

    await proxyRequest(req, res, finalPath);
  } catch (err) {
    console.error('[StabilityTrace] Accounts handler CRASH:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }
}
