import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connect, Logger } from 'vite';
import { isApiPath, resolveApiRoute } from './api-routes';
import { rejectReason } from './request-guard';

/**
 * Connect middleware behind /api (see vite-api-plugin.ts). Kept free of runtime
 * `vite` imports so it can be unit tested.
 */

type Handler = (req: IncomingMessage, res: ServerResponse) => unknown;
export type ModuleLoader = (file: string) => Promise<Record<string, unknown>>;

function sendJson(res: ServerResponse, statusCode: number, body: object): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

export function createApiMiddleware(
  root: string,
  loadModule: ModuleLoader,
  logger: Logger,
  onError?: (err: Error) => void,
  tailnetHosts: () => readonly string[] = () => [],
): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const url = req.url ?? '';
    if (!isApiPath(url)) return next();

    const refused = rejectReason(req, tailnetHosts());
    if (refused) {
      logger.warn(`[api] refused ${req.method} ${url.split('?', 1)[0]}: foreign ${refused} header`, {
        timestamp: true,
      });
      sendJson(res, 403, {
        errorCode: 'PROXY_FORBIDDEN_CALLER',
        developerMessage: 'The local API only serves the app itself, opened on localhost, 127.0.0.1 or a TAILNET_HOST name.',
      });
      return;
    }

    const route = resolveApiRoute(url);
    const file = route && path.join(root, route);
    if (!file || !fs.existsSync(file)) {
      sendJson(res, 404, { error: 'Not Found' });
      return;
    }

    try {
      const handler = (await loadModule(file)).default;
      if (typeof handler !== 'function') {
        throw new Error(`${route} has no default export handler`);
      }
      await (handler as Handler)(req, res);
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      onError?.(err);
      logger.error(`[api] ${req.method} ${url.split('?', 1)[0]} failed: ${err.stack ?? err.message}`, {
        timestamp: true,
      });
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal Server Error' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };
}
