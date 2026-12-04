import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createServer,
  loadEnv,
  type Connect,
  type Logger,
  type Plugin,
  type ResolvedConfig,
  type ViteDevServer,
} from 'vite';
import { isApiPath, resolveApiRoute } from './api-routes';

/**
 * Serves the Capital.com proxy handlers in `api/*.ts` from the Vite dev server
 * (`npm run dev`) and the preview server (`npm start`), so the app runs fully
 * locally with credentials from `.env.local`. Nothing is added to the client
 * bundle.
 *
 * Handlers receive the raw Node req/res with the ORIGINAL url (e.g.
 * `/api/session/v1/session`); they strip `/api/<name>` themselves to build the
 * Capital.com path. The request body is left unread so handlers can stream it.
 */

type Handler = (req: IncomingMessage, res: ServerResponse) => unknown;
type ModuleLoader = (file: string) => Promise<Record<string, unknown>>;

const API_KEY_VARS = ['CAPITAL_API_KEY', 'CAPITAL_API_KEY_DEMO', 'CAPITAL_API_KEY_LIVE'];

// Keys this plugin copied from .env files into process.env. Kept on globalThis
// because Vite re-imports the config (and this module) when it restarts after
// a .env edit; without clearing them, loadEnv() would return the stale values.
const INJECTED_KEYS = Symbol.for('trading-terminal.api-plugin.injected-env-keys');
function injectedEnvKeys(): Set<string> {
  const g = globalThis as typeof globalThis & { [INJECTED_KEYS]?: Set<string> };
  return (g[INJECTED_KEYS] ??= new Set());
}

function clearInjectedEnv(): void {
  const keys = injectedEnvKeys();
  for (const key of keys) delete process.env[key];
  keys.clear();
}

/** Copy `.env*` values (all prefixes) into process.env without overriding real env vars. */
function loadServerEnv(config: ResolvedConfig): void {
  clearInjectedEnv();
  const injected = injectedEnvKeys();
  const env = loadEnv(config.mode, config.envDir, '');
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
      injected.add(key);
    }
  }
  if (!API_KEY_VARS.some((key) => process.env[key])) {
    config.logger.warn(
      `[api] none of ${API_KEY_VARS.join(', ')} is set (checked .env files in ${config.envDir}); Capital.com requests will fail.`,
    );
  }
}

function sendJson(res: ServerResponse, statusCode: number, body: object): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

function createApiMiddleware(
  root: string,
  loadModule: ModuleLoader,
  logger: Logger,
  onError?: (err: Error) => void,
): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const url = req.url ?? '';
    if (!isApiPath(url)) return next();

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

/** Vite server used only to compile/load api/*.ts for `vite preview`. */
async function createPreviewLoader(root: string): Promise<ViteDevServer> {
  return createServer({
    configFile: false,
    root,
    appType: 'custom',
    logLevel: 'error',
    clearScreen: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
}

export function apiPlugin(): Plugin {
  let apiDir = '';

  return {
    name: 'local-api',

    // Runs before Vite loads the client env, so a restart after a .env edit
    // never sees values injected by the previous server instance.
    config() {
      clearInjectedEnv();
    },

    configResolved(config) {
      apiDir = path.join(config.root, 'api') + path.sep;
    },

    configureServer(server) {
      loadServerEnv(server.config);
      server.middlewares.use(
        createApiMiddleware(
          server.config.root,
          (file) => server.ssrLoadModule(file),
          server.config.logger,
          (err) => server.ssrFixStacktrace(err),
        ),
      );
    },

    // api/*.ts only run server-side: edits are picked up on the next request
    // (Vite already invalidated them), so don't full-reload the browser.
    handleHotUpdate({ file }) {
      if (path.normalize(file).startsWith(apiDir)) return [];
    },

    configurePreviewServer(server) {
      loadServerEnv(server.config);
      let loader: Promise<ViteDevServer> | undefined;
      server.httpServer.once('close', () => {
        loader?.then((vite) => vite.close());
      });
      server.middlewares.use(
        createApiMiddleware(
          server.config.root,
          async (file) => {
            loader ??= createPreviewLoader(server.config.root).catch((err) => {
              loader = undefined; // retry on the next request
              throw err;
            });
            return (await loader).ssrLoadModule(file);
          },
          server.config.logger,
        ),
      );
    },
  };
}
