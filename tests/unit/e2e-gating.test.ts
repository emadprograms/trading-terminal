import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEMO_BROKER_SPECS,
  DEMO_OPT_IN_VAR,
  LIVE_ACCOUNT_SPECS,
  LIVE_OPT_IN_VALUE,
  LIVE_OPT_IN_VAR,
  MOCKED_SPECS,
  demoBrokerAllowed,
  e2eProjects,
  exclusionNotice,
  liveAccountAllowed,
  loadEnvFileWithoutOptIns,
  webServerEnv,
} from '../helpers/e2e-gating';

const DEMO = { [DEMO_OPT_IN_VAR]: 'true' };
const LIVE = { [LIVE_OPT_IN_VAR]: LIVE_OPT_IN_VALUE, ALLOW_LIVE_TRADING: 'true' };

const names = (env: Record<string, string>) => e2eProjects(env).map((p) => p.name);

describe('which Playwright projects exist', () => {
  it('only the mocked specs without any opt-in', () => {
    expect(names({})).toEqual(['mocked']);
    // The app's own LIVE gate alone opts in to nothing.
    expect(names({ ALLOW_LIVE_TRADING: 'true' })).toEqual(['mocked']);
  });

  it.each(['', '1', 'yes', 'TRUE', 'false'])('does not take %o as the DEMO opt-in', (value) => {
    expect(demoBrokerAllowed({ [DEMO_OPT_IN_VAR]: value })).toBe(false);
  });

  it('adds the DEMO specs, without retries, on the DEMO opt-in', () => {
    const projects = e2eProjects(DEMO);
    expect(projects.map((p) => p.name)).toEqual(['mocked', 'demo-broker']);
    expect(projects[1].retries).toBe(0);
  });

  it('never lets the DEMO opt-in reach the LIVE spec', () => {
    expect(liveAccountAllowed({ ...DEMO, ALLOW_LIVE_TRADING: 'true' })).toBe(false);
    expect(liveAccountAllowed({ [LIVE_OPT_IN_VAR]: 'true', ALLOW_LIVE_TRADING: 'true' })).toBe(false);
  });

  it('needs both the phrase and the app gate for LIVE', () => {
    expect(liveAccountAllowed({ [LIVE_OPT_IN_VAR]: LIVE_OPT_IN_VALUE })).toBe(false);
    const projects = e2eProjects(LIVE);
    expect(projects.map((p) => p.name)).toEqual(['mocked', 'live-account']);
    expect(projects[1].retries).toBe(0);
  });

  it('says how to opt in for as long as something is excluded', () => {
    expect(exclusionNotice({})).toContain(`${DEMO_OPT_IN_VAR}=true`);
    expect(exclusionNotice({})).toContain(`${LIVE_OPT_IN_VAR}=${LIVE_OPT_IN_VALUE} ALLOW_LIVE_TRADING=true`);
    expect(exclusionNotice(DEMO)).not.toContain(DEMO_OPT_IN_VAR);
    expect(exclusionNotice({ ...DEMO, ...LIVE })).toBeNull();
  });
});

describe('env files cannot opt in', () => {
  it('drops opt-ins an env file introduced and keeps the rest of it', () => {
    const env: Record<string, string | undefined> = {};
    loadEnvFileWithoutOptIns(env, () => Object.assign(env, DEMO, LIVE, { CAPITAL_USER: 'someone' }));
    expect(env).toEqual({ CAPITAL_USER: 'someone' });
  });

  it('keeps opt-ins that came from the shell', () => {
    const env: Record<string, string | undefined> = { ...DEMO };
    loadEnvFileWithoutOptIns(env, () => Object.assign(env, { ALLOW_LIVE_TRADING: 'true' }));
    expect(env).toEqual(DEMO);
  });
});

describe('a dev server started by Playwright', () => {
  it('gets no broker credentials and no LIVE without the DEMO opt-in', () => {
    expect(webServerEnv({})).toMatchObject({ ALLOW_LIVE_TRADING: 'false', CAPITAL_API_KEY: '', CAPITAL_PASSWORD: '' });
  });

  it('keeps the credentials with the DEMO opt-in, still without LIVE', () => {
    expect(webServerEnv({ ...DEMO, ...LIVE })).toEqual({ ALLOW_LIVE_TRADING: 'false' });
  });
});

const TESTS_DIR = path.resolve(__dirname, '..');

function specFiles(dir = TESTS_DIR): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return specFiles(full);
    return /\.spec\.[cm]?[jt]sx?$|(^|\/)stress-test\.ts$/.test(full)
      ? [path.relative(TESTS_DIR, full).split(path.sep).join('/')]
      : [];
  });
}

const read = (spec: string) => readFileSync(path.join(TESTS_DIR, spec), 'utf8');

describe('the spec files', () => {
  const all: string[] = [...MOCKED_SPECS, ...DEMO_BROKER_SPECS, ...LIVE_ACCOUNT_SPECS];

  it('are each listed exactly once (add a new spec to one list in e2e-gating.ts)', () => {
    expect([...all].sort()).toEqual(specFiles().sort());
  });

  it.each([...MOCKED_SPECS])('%s runs behind the broker-traffic block and has no way around it', (spec) => {
    const source = read(spec);
    expect(source).toMatch(/^import \{ test, expect \} from '\.\/mocked-test';$/m);
    expect(source).not.toMatch(/import \{[^}]*\btest\b[^}]*\} from '@playwright\/test'/);
    // Direct broker access, passing a request to the network, or a context without the block.
    expect(source).not.toMatch(/capital\.com|api-proxy|\.continue\(|connectToServer|route\.fetch\(/);
    expect(source).not.toMatch(/newContext\(|\.launch\w*\(|context(\(\))?\.unroute/);
  });

  it.each([...DEMO_BROKER_SPECS])('%s skips itself without the DEMO opt-in', (spec) => {
    expect(read(spec)).toMatch(/^test\.skip\(!demoBrokerAllowed\(process\.env\), DEMO_SKIP_MESSAGE\);$/m);
  });

  it.each([...LIVE_ACCOUNT_SPECS])('%s skips itself without the LIVE opt-in', (spec) => {
    expect(read(spec)).toMatch(/^test\.skip\(!liveAccountAllowed\(process\.env\), LIVE_SKIP_MESSAGE\);$/m);
  });

  it('only the LIVE-account list may name the LIVE REST host', () => {
    const naming = specFiles().filter((spec) => /\/\/api-capital\.backend-capital\.com/.test(read(spec)));
    expect(naming).toEqual([...LIVE_ACCOUNT_SPECS]);
  });
});
