import type { IncomingMessage, ServerResponse } from 'http';
import { isLiveTradingAllowed, sendJson } from './_security.js';

/**
 * GET /api/config: server settings the app needs. Answered locally (no broker
 * call, no login required).
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendJson(res, 405, { errorCode: 'PROXY_METHOD_NOT_ALLOWED', developerMessage: 'Only GET is allowed.' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  sendJson(res, 200, { liveTradingAllowed: isLiveTradingAllowed() });
}
