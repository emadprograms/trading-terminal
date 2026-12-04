/**
 * Server-only secrets that carry the VITE_ prefix (api/*.ts accepts them, e.g.
 * VITE_CAPITAL_USER / VITE_CAPITAL_PASSWORD, as fallbacks). Vite publishes every
 * VITE_* variable to the browser through import.meta.env -- the dev server writes
 * the whole object into each module that mentions it -- so they are taken out of
 * the client env. process.env, which the handlers read, is not affected.
 */
const SERVER_ONLY_RE = /^VITE_(?:CAPITAL|CF_ACCESS)_/;

export function withholdServerSecrets(clientEnv: Record<string, unknown>): void {
  for (const key of Object.keys(clientEnv)) {
    if (SERVER_ONLY_RE.test(key)) delete clientEnv[key];
  }
}
