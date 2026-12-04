/**
 * Keeps API keys, passwords and session tokens out of test output. Needed even
 * where nothing logs headers on purpose: Playwright appends the request headers
 * to the "Call log" of a failed `request` / `route.fetch` error.
 */
import { inspect } from 'node:util';

export const REDACTED = '[redacted]';

const SECRET_ENV_VARS = [
  'CAPITAL_API_KEY',
  'CAPITAL_API_KEY_DEMO',
  'CAPITAL_API_KEY_LIVE',
  'CAPITAL_USER',
  'CAPITAL_PASSWORD',
  'CAPITAL_IDENTIFIER',
  'VITE_CAPITAL_API_KEY',
  'VITE_CAPITAL_USER',
  'VITE_CAPITAL_PASSWORD',
  'VITE_CF_ACCESS_CLIENT_ID',
  'VITE_CF_ACCESS_CLIENT_SECRET',
];

const KEYS = [
  'x-cap-api-key',
  'x-security-token',
  'securityToken',
  'cst',
  'password',
  'identifier',
  'apiKey',
  'appKey',
  'authorization',
  'cf-access-client-id',
  'cf-access-client-secret',
].join('|');

/** `"cst":"value"`, `cst: 'value'` (util.inspect), also with escaped quotes. */
const QUOTED_PAIR = new RegExp(`\\b((?:${KEYS})(?:\\\\?["'])?\\s*[:=]\\s*\\\\?["'])[^"'\\\\\\n]+`, 'gi');
/** `x-cap-api-key: value` (call logs), `cst=value`. */
const BARE_PAIR = new RegExp(`\\b((?:${KEYS})\\s*[:=][ \\t]*)(?!["'\\\\\\[{])[^\\s,;&}\\]]+`, 'gi');

export function redact(value: unknown, extraSecrets: Array<string | null | undefined> = []): string {
  let text =
    value instanceof Error ? (value.stack ?? value.message)
    : typeof value === 'string' ? value
    : inspect(value, { depth: 6, breakLength: Infinity });

  for (const secret of [...SECRET_ENV_VARS.map((name) => process.env[name]), ...extraSecrets]) {
    // Very short values would shred unrelated text; they are caught by name below.
    if (secret && secret.length >= 4) text = text.split(secret).join(REDACTED);
  }

  return text.replace(QUOTED_PAIR, `$1${REDACTED}`).replace(BARE_PAIR, `$1${REDACTED}`);
}

/** `.catch(rethrowRedacted)`: fail the test without putting secrets in the report. */
export function rethrowRedacted(error: unknown): never {
  throw new Error(redact(error));
}
