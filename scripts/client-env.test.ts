/**
 * Regression test for local-api-hardening: the server-side credential fallback
 * (VITE_CAPITAL_*) must not reach the browser through import.meta.env.
 */
import { describe, it, expect } from 'vitest';
import { withholdServerSecrets } from './client-env';

describe('withholdServerSecrets', () => {
  it('removes broker and tunnel secrets from the client env and nothing else', () => {
    const env: Record<string, unknown> = {
      MODE: 'development',
      DEV: true,
      VITE_COMMIT_HASH: 'abc123',
      VITE_CAPITAL_USER: 'owner@example.invalid',
      VITE_CAPITAL_PASSWORD: 'secret',
      VITE_CAPITAL_API_KEY: 'key',
      VITE_CF_ACCESS_CLIENT_ID: 'id',
      VITE_CF_ACCESS_CLIENT_SECRET: 'secret',
    };
    withholdServerSecrets(env);
    expect(env).toEqual({ MODE: 'development', DEV: true, VITE_COMMIT_HASH: 'abc123' });
  });
});
