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
  profitLevel: z.number().optional(),
  profitDistance: z.number().positive().optional()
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

const updateWorkingOrderSchema = z.object({
  level: z.number().positive('level must be positive'),
  guaranteedStop: z.boolean().optional(),
  trailingStop: z.boolean().optional(),
  stopLevel: z.number().positive().optional(),
  stopDistance: z.number().positive().optional(),
  profitLevel: z.number().positive().optional(),
  profitDistance: z.number().positive().optional()
});

// Every POST/PUT listed here must have a body schema in the handler below.
const ROUTES: readonly AllowedRoute[] = [
  { methods: ['GET', 'POST'], path: /^\/api\/v1\/positions$/ },
  { methods: ['PUT', 'DELETE'], path: /^\/api\/v1\/positions\/[^/]+$/ },
  { methods: ['GET', 'POST'], path: /^\/api\/v1\/workingorders$/ },
  { methods: ['PUT', 'DELETE'], path: /^\/api\/v1\/workingorders\/[^/]+$/ },
  { methods: ['GET'], path: /^\/api\/v1\/confirms\/[^/]+$/ },
  { methods: ['GET'], path: /^\/api\/v1\/history\/activity$/ },
];

/**
 * Granular proxy handler for Order Execution.
 * Handles /api/order/v1/positions/... and /api/order/v1/workingorders/...
 * Routes directly to Capital.com API.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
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
        } else if (req.method === 'PUT' && subPath.includes('/workingorders')) {
          updateWorkingOrderSchema.parse(jsonBody);
        }
      } catch (err: any) {
        // The error itself is not logged: a JSON SyntaxError quotes the body.
        console.error(`[StabilityTrace] Order body rejected (${err?.name})`);
        // Anything that is not a schema failure here is a JSON parse failure.
        const developerMessage = err instanceof z.ZodError
          ? err.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join(', ')
          : 'Invalid JSON payload';
        if (!res.headersSent) {
          sendJson(res, 400, { errorCode: 'PROXY_VALIDATION_ERROR', developerMessage });
        }
        return;
      }
    }

    await proxyRequest(req, res, finalPath, preParsedBody);
  } catch (err) {
    console.error('[StabilityTrace] Order handler CRASH:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Internal Server Error' });
    }
  }
}
