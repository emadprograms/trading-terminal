import type { IncomingMessage, ServerResponse } from 'http';
import { Agent, request } from 'undici';
import { authorizeEnvironment, authorizeRoute, forwardUpstreamHeaders, sendJson, type AllowedRoute } from './_security.js';

/**
 * Capital.com API base URLs
 */
const CAPITAL_DEMO_URL = 'https://demo-api-capital.backend-capital.com';
const CAPITAL_LIVE_URL = 'https://api-capital.backend-capital.com';

const sharedAgent = new Agent({ allowH2: false });

/** Log in (POST), read the active account (GET) and switch it (PUT). Nothing else. */
const ROUTES: readonly AllowedRoute[] = [{ methods: ['GET', 'POST', 'PUT'], path: /^\/api\/v1\/session$/ }];

/** The only broker response headers a GET passes back: those needed to read the body. */
const READ_RESPONSE_HEADERS: ReadonlySet<string> = new Set(['content-type', 'content-encoding']);

/**
 * Granular proxy handler for Authentication & Session.
 * Calls Capital.com directly, injecting API key and optional credentials from env.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const method = req.method || 'GET';
  console.log('[StabilityTrace] Session handler started');

  try {
    // Determine the sub-path (e.g., /api/session/v1/session -> /v1/session)
    const urlPath = req.url?.split('?')[0] || '';
    const subPath = urlPath.replace(/^\/api\/session/, '');
    const targetPath = subPath.startsWith('/v1') ? `/api${subPath}` : `/api/v1/session${subPath}`;
    if (!authorizeRoute(req, res, targetPath, ROUTES)) return;

    const environment = authorizeEnvironment(req, res);
    if (!environment) return;
    const isLive = environment === 'LIVE';

    const baseUrl = isLive ? CAPITAL_LIVE_URL : CAPITAL_DEMO_URL;
    const apiKey = isLive
      ? (process.env.CAPITAL_API_KEY_LIVE || process.env.CAPITAL_API_KEY || '')
      : (process.env.CAPITAL_API_KEY_DEMO || process.env.CAPITAL_API_KEY || '');
    const targetUrl = `${baseUrl}${targetPath}`;

    console.log(`[StabilityTrace] Session: ${method} -> ${targetUrl}, env=${environment}`);

    let bodyBuffer: Buffer | undefined;
    if (['POST', 'PUT', 'PATCH'].includes(method)) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      if (chunks.length > 0) {
        bodyBuffer = Buffer.concat(chunks);
      }
    }

    // For POST /session, inject credentials from env if not provided by frontend
    let finalBody = bodyBuffer;
    if (method === 'POST' && bodyBuffer) {
      try {
        const parsed = JSON.parse(bodyBuffer.toString());
        if (!parsed.identifier || !parsed.password) {
          console.log('[StabilityTrace] Injecting credentials from environment');
          const enriched = {
            ...parsed,
            identifier: parsed.identifier || process.env.CAPITAL_USER || process.env.VITE_CAPITAL_USER,
            password: parsed.password || process.env.CAPITAL_PASSWORD || process.env.VITE_CAPITAL_PASSWORD,
          };
          finalBody = Buffer.from(JSON.stringify(enriched));
        }
      } catch (e) {
        // Not JSON, pass through as-is
      }
    }
    
    console.log('[StabilityTrace] Final body length:', finalBody ? finalBody.length : 0);

    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-CAP-API-KEY': apiKey,
    };
    if (process.env.VITE_CF_ACCESS_CLIENT_ID) {
      requestHeaders['CF-Access-Client-Id'] = process.env.VITE_CF_ACCESS_CLIENT_ID;
    }
    if (process.env.VITE_CF_ACCESS_CLIENT_SECRET) {
      requestHeaders['CF-Access-Client-Secret'] = process.env.VITE_CF_ACCESS_CLIENT_SECRET;
    }

    // Forward existing auth tokens (for session refresh/delete)
    const cst = req.headers['cst'] as string;
    const securityToken = req.headers['x-security-token'] as string;
    if (cst) requestHeaders['CST'] = cst;
    if (securityToken) requestHeaders['X-SECURITY-TOKEN'] = securityToken;

    console.log(`[StabilityTrace] Session Auth: API_KEY=${apiKey ? 'PRESENT' : 'MISSING'}, CST=${cst ? 'PRESENT' : 'MISSING'}`);

    const { statusCode, headers, body } = await request(targetUrl, {
      method: method as any,
      headers: requestHeaders,
      body: finalBody,
      dispatcher: sharedAgent,
    });

    console.log(`[StabilityTrace] Capital.com session response: ${statusCode}`);

    if (method === 'GET') {
      // The app only needs the body of a read: no tokens or cookies go back, and nothing
      // may be cached (an old answer could name an account that is no longer active).
      const bodyHeaders = Object.entries(headers).filter(([name]) => READ_RESPONSE_HEADERS.has(name.toLowerCase()));
      forwardUpstreamHeaders(res, Object.fromEntries(bodyHeaders));
      res.setHeader('Cache-Control', 'no-store');
    } else {
      // Forward response headers, especially CST and X-SECURITY-TOKEN
      forwardUpstreamHeaders(res, headers);
    }
    res.statusCode = statusCode;

    if (body) {
      body.pipe(res);
    } else {
      res.end();
    }

    console.log('[StabilityTrace] Session handler completed');
  } catch (err) {
    console.error('[StabilityTrace] Session handler CRASH:', err);
    if (!res.headersSent) {
      // The details stay in the server log above.
      sendJson(res, 500, { error: 'Session Error', message: 'The session request failed.' });
    }
  }
}
