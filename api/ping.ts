import { proxyRequest } from './_utils.js';
import { sendJson } from './_security.js';
import type { IncomingMessage, ServerResponse } from 'http';

/**
 * Session keep-alive: /api/ping -> Capital.com GET /api/v1/ping (needs the
 * session tokens, which the client attaches).
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    await proxyRequest(req, res, '/api/v1/ping');
  } catch (err) {
    console.error('[StabilityTrace] Ping handler CRASH:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }
}
