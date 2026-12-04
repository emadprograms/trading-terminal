import { proxyRequest, readBody } from './_utils.js';
import { authorizeRoute, sendJson, type AllowedRoute } from './_security.js';
import type { IncomingMessage, ServerResponse } from 'http';
import { z } from 'zod';

const marketOrderSchema = z.object({
  epic: z.string().min(1, 'epic is required'),
  direction: z.enum(['BUY', 'SELL']),
  size: z.number().positive('size must be positive'),
  guaranteedStop: z.boolean().optional(),
  stopLevel: z.number().optional(),
  stopDistance: z.number().optional(),
  profitLevel: z.number().optional()
});

const limitOrderSchema = z.object({
  epic: z.string().min(1, 'epic is required'),
  direction: z.enum(['BUY', 'SELL']),
  size: z.number().positive('size must be positive'),
  level: z.number().positive('level must be positive'),
  type: z.enum(['LIMIT', 'STOP']),
  guaranteedStop: z.boolean().optional(),
  stopLevel: z.number().optional(),
  stopDistance: z.number().optional(),
  profitLevel: z.number().optional()
});

const updatePositionSchema = z.object({
  guaranteedStop: z.boolean().optional(),
  stopLevel: z.number().nullable().optional(),
  stopDistance: z.number().nullable().optional(),
  profitLevel: z.number().nullable().optional()
});

// Every POST/PUT listed here must have a body schema in the handler below.
const ROUTES: readonly AllowedRoute[] = [
  { methods: ['GET', 'POST'], path: /^\/api\/v1\/positions$/ },
  { methods: ['PUT', 'DELETE'], path: /^\/api\/v1\/positions\/[^/]+$/ },
  { methods: ['GET', 'POST'], path: /^\/api\/v1\/workingorders$/ },
  { methods: ['DELETE'], path: /^\/api\/v1\/workingorders\/[^/]+$/ },
  { methods: ['GET'], path: /^\/api\/v1\/confirms\/[^/]+$/ },
  { methods: ['GET'], path: /^\/api\/v1\/history\/activity$/ },
];

/**
 * Granular proxy handler for Order Execution.
 * Handles /api/order/v1/positions/... and /api/order/v1/workingorders/...
 * Routes directly to Capital.com API.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  console.log('[StabilityTrace] Order handler started');
  try {
    const urlPath = req.url?.split('?')[0] || '';
    const fullUrl = req.url || '';
    const subPath = urlPath.replace(/^\/api\/order/, '');

    // Construct the Capital.com API path
    // Input: /v1/positions/{dealId} -> /api/v1/positions/{dealId}
    const targetPath = subPath.startsWith('/v1') ? `/api${subPath}` : `/api/v1${subPath}`;

    // Preserve query string
    const queryIndex = fullUrl.indexOf('?');
    const finalPath = queryIndex >= 0 ? `${targetPath}${fullUrl.substring(queryIndex)}` : targetPath;

    if (!authorizeRoute(req, res, finalPath, ROUTES)) return;
    console.log(`[StabilityTrace] Order handler: method=${req.method}, subPath="${subPath}", finalPath="${finalPath}"`);

    let preParsedBody: Buffer | undefined = undefined;

    if (req.method === 'POST' || req.method === 'PUT') {
      preParsedBody = await readBody(req);
      if (!preParsedBody?.length) {
        sendJson(res, 400, { errorCode: 'PROXY_VALIDATION_ERROR', developerMessage: 'Request body is required' });
        return;
      }
      try {
        const bodyStr = preParsedBody.toString('utf-8');
        const jsonBody = JSON.parse(bodyStr);

        if (req.method === 'POST' && subPath.includes('/workingorders')) {
          limitOrderSchema.parse(jsonBody);
        } else if (req.method === 'POST' && subPath.includes('/positions')) {
          marketOrderSchema.parse(jsonBody);
        } else if (req.method === 'PUT' && subPath.includes('/positions')) {
          updatePositionSchema.parse(jsonBody);
        }
      } catch (err: any) {
        console.error('[StabilityTrace] Validation error:', err);
        if (err instanceof z.ZodError || err.name === 'ZodError') {
          if (!res.headersSent) {
            res.statusCode = 400;
            res.setHeader('Content-Type', 'application/json');
            const errMsg = err.errors ? err.errors.map((e: any) => e.message).join(', ') : err.message;
            res.end(JSON.stringify({
              errorCode: 'PROXY_VALIDATION_ERROR',
              developerMessage: errMsg
            }));
          }
          return;
        }
        // If JSON parse fails, it's also a validation error
        if (!res.headersSent) {
          res.statusCode = 400;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({
            errorCode: 'PROXY_VALIDATION_ERROR',
            developerMessage: 'Invalid JSON payload'
          }));
        }
        return;
      }
    }

    await proxyRequest(req, res, finalPath, preParsedBody);
    console.log('[StabilityTrace] Order handler completed');
  } catch (err) {
    console.error('[StabilityTrace] Order handler CRASH:', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Internal Server Error', message: (err as Error).message }));
    }
  }
}
