<!-- generated-by: gsd-doc-writer -->
# Development

How to set up, change and check Trading Terminal on your own machine. The app is hosted locally only. See the [README](../README.md) for what it does, [ARCHITECTURE.md](ARCHITECTURE.md) for how it fits together and [CONFIGURATION.md](CONFIGURATION.md) for every setting.

## Local setup

You need Git and Node.js `>= 22.19.0`. `package.json` has no `engines` field; that floor comes from the `undici` 8.4.0 release used by the local API.

1. Clone the repository, or your fork of it:

   ```bash
   git clone https://github.com/emadprograms/trading-terminal.git
   cd trading-terminal
   ```

2. Install dependencies:

   ```bash
   npm install
   ```

   Use `npm install`, not `npm ci`. `package-lock.json` is listed in `.gitignore` and is not committed, so a fresh clone has no lock file and installed versions can differ between machines.

3. Create `.env.local` in the project root with DEMO credentials. See [CONFIGURATION.md](CONFIGURATION.md#minimal-envlocal).

   Leave `ALLOW_LIVE_TRADING` unset while developing. The server then refuses `LIVE` requests that go through `/api`.

4. Start the dev server and open http://127.0.0.1:3001:

   ```bash
   npm run dev
   ```

   No build step is needed first. The app logs in to the DEMO environment automatically, and orders placed in it go to your real demo account. Trade shortcuts send orders with no confirmation step.

The checkout must be a Git repository with at least one commit, because `vite.config.ts` runs `git rev-parse HEAD` when it loads.

Browser settings are stored per origin, so `localhost:3001` and `127.0.0.1:3001` keep separate state. `strictPort` is not set: if port 3001 is busy, Vite can start on another port, so check the URL it prints.

## Build commands

All scripts defined in `package.json`:

| Command | Description |
|---------|-------------|
| `npm run dev` | Start the Vite dev server on `127.0.0.1:3001`, including the `/api` handlers. |
| `npm run build` | Build the client to `dist/` with `vite build`. |
| `npm run preview` | Serve an existing `dist/` build, including `/api`, on the same address. |
| `npm start` | Run `vite build`, then `vite preview`. |
| `npm test` | Run the Vitest suite once (`vitest run`). |
| `npm run test:watch` | Run Vitest in watch mode. |

There is no script for linting, formatting or type checking.

## Code style

### Linting and formatting

No ESLint, Prettier, Biome or EditorConfig configuration is present. Follow the style of the file you are editing. The only repository-wide text rule is `* text=auto` in `.gitattributes`, which normalizes line endings.

### Type checking

TypeScript runs in strict mode (`noUnusedLocals` and `noUnusedParameters` are off). `vite build` strips types without checking them, so run the compiler yourself:

```bash
npx tsc --noEmit
```

This uses `tsconfig.json`, whose `include` list is only `src/` (tests beside the source included). Files under `api/`, `scripts/` and `tests/` are not listed there, so a clean result does not cover them.

`tsconfig.json` defines the alias `@/*` for `src/*`, but `vite.config.ts` and `vitest.config.ts` do not define it. Use relative imports.

## Working on the code

### When changes take effect

| You edit | With `npm run dev` | With `npm start` / `npm run preview` |
|----------|--------------------|--------------------------------------|
| `src/` | Hot module replacement or page reload | Rebuild with `npm run build` |
| `api/*.ts` | Applies on the next request, without reloading the browser | Restart the server |
| `vite.config.ts`, `scripts/` | Vite restarts the server | Restart the server |
| `.env*` files | Vite restarts the server; reload the page | Restart the server |

### Adding or changing a broker call

The local proxy forwards only what is explicitly allowed, so a new broker request usually touches these places:

1. Add the method and path to the `ROUTES` list of the matching handler in `api/`. Anything else is refused with 403 or 405.
2. For a new `POST` or `PUT` in `api/order.ts`, add a Zod body schema in the same handler.
3. For a new handler file, use a name made of lowercase letters, digits or dashes, export a default `(req, res)` function, call `authorizeRoute()` from `api/_security.ts`, and forward with `proxyRequest()` from `api/_utils.ts` (which applies the `LIVE` opt-in). If it must receive sub-paths (`/api/<name>/...`), add the name to `SUBPATH_HANDLERS` in `scripts/api-routes.ts`.
4. Relative imports between `api/` modules use the `.js` extension, for example `./_utils.js`.
5. Call it from a module in `src/services/` through the shared `api` client in `src/services/client.ts`.
6. Add the call to the table of forwarded requests in `tests/api/route-allowlist.test.ts`.

### Server-side secrets

Keep secrets in variables without the `VITE_` prefix. Vite exposes `VITE_` variables to browser code; only those starting with `VITE_CAPITAL_` or `VITE_CF_ACCESS_` are filtered out (`scripts/client-env.ts`). `.gitignore` covers `.env` and files ending in `.local`, but not `.env.development` or `.env.production`.

### Trading code

Read [Trading safety rules](ARCHITECTURE.md#trading-safety-rules) before changing `src/store/` or `src/services/`. In particular: a close must not open an opposite position, non-idempotent requests are not blindly re-sent, and a failed read is not an empty account.

### Repository root

The loose scripts, patches and JSON files at the repository root (such as `fix_all.ts`, `scratch_probe.sh` and `evolve.patch`) are not referenced by the app or its Vite and Vitest configuration. They are not part of the development workflow.

## Testing during development

```bash
# Whole Vitest suite
npm test

# One file
npx vitest run tests/unit/resampling.test.ts

# Watch mode
npm run test:watch
```

Vitest runs in a `jsdom` environment with global APIs. `tests/setup.ts` starts an MSW server with default broker responses and replaces `localStorage`, `sessionStorage`, `matchMedia`, `ResizeObserver` and the canvas context. Test files are named `*.test.ts` or `*.test.tsx` and live beside the source or under `tests/`. `*.spec.ts` files are excluded from Vitest. For handler tests, `tests/api/mocks.ts` provides a request/response pair and a canned `undici` response.

### Playwright

Playwright specs are not part of `npm test`. By default only the `mocked` project exists, so the commands below do not run the real-broker specs unless you have opted in.

```bash
# Once, to download the browser
npx playwright install chromium

# All mocked specs
npx playwright test

# One named spec
npx playwright test tests/e2e/order-lifecycle.spec.ts
```

In the mocked project, requests that a spec's `page.route` mocks do not cover are blocked if they target `/api` or a Capital.com host (`GET /api/config` is let through).

The real-broker specs need an opt-in set in the shell: `E2E_ALLOW_DEMO_BROKER=true` for the real demo account, or `E2E_ALLOW_LIVE_ACCOUNT=i-accept-real-money-risk` together with `ALLOW_LIVE_TRADING=true` for the **LIVE** account. **Opted-in DEMO specs change your demo account**: for example, `tests/e2e/double-alt.spec.ts` can close positions it did not create, and `tests/e2e/critical-path.spec.ts` leaves its order behind. Read a spec before opting in.

Playwright loads `.env.local`, starts `npm run dev` on port 3001, and, unless `CI` is set, reuses a server that is already running there. See [TESTING.md](TESTING.md#playwright), [tests/e2e/README.md](../tests/e2e/README.md) and [Browser test variables](CONFIGURATION.md#browser-test-variables).

## Debugging the local API

Handlers log to the terminal running the server, mostly with a `[StabilityTrace]` or `[api]` prefix. Refusals made by the local server carry an `errorCode`:

| `errorCode` | Status | Cause |
|-------------|--------|-------|
| `PROXY_FORBIDDEN_CALLER` | 403 | The `Host` header is not a loopback name, or `Origin` does not match it. |
| `PROXY_LIVE_TRADING_DISABLED` | 403 | A `LIVE` request without `ALLOW_LIVE_TRADING=true`. |
| `PROXY_PATH_NOT_ALLOWED` | 403 | The broker path is not in the handler's allow-list. |
| `PROXY_METHOD_NOT_ALLOWED` | 405 | The path is allowed, but not with this method. |
| `PROXY_VALIDATION_ERROR` | 400 | The order body is missing or invalid. |

A `500` with `"message": "API key not configured"` means no API key is set for the requested environment. A `502` with `"error": "Proxy Error"` means the request to the broker failed; the details are in the server log.

## Branch conventions

The default branch is `main`. No branch naming convention is documented; the current working branch, `fix/code-review-sweep`, uses a `<type>/<topic>` form.

Recent commit messages follow a `type(scope): summary` pattern, for example `fix(close): ...`, `refactor(api): ...`, `docs(debug): ...` and `chore: ...`. Merge commits are written as `merge: summary`.

## PR process

There is no pull request template, contributing guide or documented review process, and the repository's only GitHub Actions workflow (`vscode_tunnel.yml`) is a manually triggered development environment that does not check changes. Run the checks yourself before opening a pull request:

- Branch from `main` and open the pull request against `main`.
- Run `npm test`, `npx tsc --noEmit` and `npm run build`.
- Add or update tests for the behaviour you changed, including the route allow-list test for new broker calls.
- Check that no `.env*` file or credential is part of the diff.
- Describe what changed and how you verified it, including anything you tried against a demo account.
