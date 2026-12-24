import path from 'node:path';
import { createServer, loadEnv, type Logger, type Plugin, type ResolvedConfig, type ViteDevServer } from 'vite';
import { createApiMiddleware, type ModuleLoader } from './api-middleware';
import { withholdServerSecrets } from './client-env';
import { parseTailnetHosts } from './tailnet';

/**
 * Serves the Capital.com proxy handlers in `api/*.ts` from the Vite dev server
 * (`npm run dev`) and the preview server (`npm start`), so the app runs fully
 * locally with credentials from `.env.local`. Nothing is added to the client
 * bundle, and the VITE_-prefixed credential fallbacks are withheld from it.
 *
 * Only the app itself may call /api (request-guard.ts); TAILNET_HOST adds
 * this machine's Tailscale names (tailnet.ts).
 *
 * The same process watches the price alerts while no page is open (alert-service.ts), and moves
 * stops to breakeven on DEMO when that option is on (breakeven-service.ts).
 *
 * Handlers receive the raw Node req/res with the ORIGINAL url (e.g.
 * `/api/session/v1/session`); they strip `/api/<name>` themselves to build the
 * Capital.com path. The request body is left unread so handlers can stream it.
 */

const tailnetHosts = () => parseTailnetHosts(process.env.TAILNET_HOST);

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

interface HttpServer {
  listening: boolean;
  once(event: 'listening' | 'close', run: () => void): unknown;
}

/**
 * Start what works with no page open once the server listens: the price alerts, and automatic
 * breakeven on DEMO. Loaded like the api/ handlers rather than imported here: they share code with
 * the app, which should not become part of the Vite config.
 */
function startWatchers(httpServer: HttpServer | null, root: string, load: ModuleLoader, logger: Logger): void {
  httpServer?.once('listening', () => {
    for (const [file, run] of [['alert-service', 'runAlertWatcher'], ['breakeven-service', 'runBreakevenWatcher']]) {
      load(path.join(root, `scripts/${file}.ts`))
        .then((module) => (module[run] as (server: HttpServer, log: Logger) => void)(httpServer, logger))
        .catch((err) => logger.warn(`[${file}] not running: ${err instanceof Error ? err.message : err}`));
    }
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
      withholdServerSecrets(config.env);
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
          tailnetHosts,
        ),
      );
      startWatchers(server.httpServer, server.config.root, (file) => server.ssrLoadModule(file), server.config.logger);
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
      const load: ModuleLoader = async (file) => {
        loader ??= createPreviewLoader(server.config.root).catch((err) => {
          loader = undefined; // retry on the next request
          throw err;
        });
        return (await loader).ssrLoadModule(file);
      };
      server.middlewares.use(
        createApiMiddleware(
          server.config.root,
          load,
          server.config.logger,
          undefined,
          tailnetHosts,
        ),
      );
      startWatchers(server.httpServer, server.config.root, load, server.config.logger);
    },
  };
}
