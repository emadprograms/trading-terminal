/**
 * Which Playwright specs may run, and what it takes to opt in to the ones that
 * talk to a real broker. Pure (no Playwright imports) so Vitest can cover it.
 *
 * Deny by default: a spec runs only if it is listed below. A new spec must be
 * added to exactly one list (tests/unit/e2e-gating.test.ts enforces it).
 */

type Env = Record<string, string | undefined>;

export const DEMO_OPT_IN_VAR = 'E2E_ALLOW_DEMO_BROKER';
export const DEMO_OPT_IN_VALUE = 'true';
export const LIVE_OPT_IN_VAR = 'E2E_ALLOW_LIVE_ACCOUNT';
export const LIVE_OPT_IN_VALUE = 'i-accept-real-money-risk';
/** The app's own LIVE gate. The LIVE spec goes around the app server, so it asks for this too. */
export const APP_LIVE_GATE_VAR = 'ALLOW_LIVE_TRADING';

/** Honoured only when set in the shell, never from an env file. */
export const SHELL_ONLY_VARS = [DEMO_OPT_IN_VAR, LIVE_OPT_IN_VAR, APP_LIVE_GATE_VAR] as const;

/** Run by default. Every broker request they do not mock is blocked (tests/e2e/mocked-test.ts). */
export const MOCKED_SPECS = [
  'e2e/advanced-edge-cases.spec.ts',
  'e2e/alerts.spec.ts',
  'e2e/chart-alerts.spec.ts',
  'e2e/comprehensive-markers.spec.ts',
  'e2e/concurrency-locks.spec.ts',
  'e2e/historical-markers.spec.ts',
  'e2e/marker-placement.spec.ts',
  'e2e/missing-accepted-order.spec.ts',
  'e2e/multi-timeframe-markers.spec.ts',
  'e2e/order-history-real.spec.ts',
  'e2e/order-history-sidebar.spec.ts',
  'e2e/order-lifecycle.spec.ts',
  'e2e/order-rejections.spec.ts',
  'e2e/phantom-markers.spec.ts',
  'e2e/stacked-markers.spec.ts',
  'e2e/state-resilience.spec.ts',
  'e2e/watchlist-bug.spec.ts',
  'e2e/watchlist-sync.spec.ts',
  'e2e/working-order-dedup.spec.ts',
] as const;

/** Use the real DEMO account: they can place, close and cancel orders and edit watchlists. */
export const DEMO_BROKER_SPECS = [
  'e2e/browser-logs.spec.ts',
  'e2e/chart-latency.spec.ts',
  'e2e/critical-path.spec.ts',
  'e2e/double-alt.spec.ts',
  'e2e/live-api.spec.ts',
  'e2e/market-data-resilience.spec.ts',
  'e2e/market-data-stitching.spec.ts',
  'e2e/one-day-chart.spec.ts',
  'e2e/one-min-chart-missing-data.spec.ts',
  'e2e/stress-test.ts',
  'e2e/test-history.spec.ts',
  'regression/sync/propagation.spec.ts',
  'regression/viewport/visual.spec.ts',
] as const;

/** Logs in to the LIVE (real money) account. */
export const LIVE_ACCOUNT_SPECS = ['live/live-account.spec.ts'] as const;

export function demoBrokerAllowed(env: Env): boolean {
  return env[DEMO_OPT_IN_VAR] === DEMO_OPT_IN_VALUE;
}

export function liveAccountAllowed(env: Env): boolean {
  return env[LIVE_OPT_IN_VAR] === LIVE_OPT_IN_VALUE && env[APP_LIVE_GATE_VAR] === 'true';
}

const DEMO_HOW = `${DEMO_OPT_IN_VAR}=${DEMO_OPT_IN_VALUE}`;
const LIVE_HOW = `${LIVE_OPT_IN_VAR}=${LIVE_OPT_IN_VALUE} ${APP_LIVE_GATE_VAR}=true`;

export const DEMO_SKIP_MESSAGE = `Uses the real DEMO broker account. To run it, set ${DEMO_HOW} in the shell.`;
export const LIVE_SKIP_MESSAGE = `Logs in to the LIVE (real money) account. To run it, set ${LIVE_HOW} in the shell.`;

export interface E2EProject {
  name: 'mocked' | 'demo-broker' | 'live-account';
  testMatch: string[];
  retries: number;
}

const matchers = (specs: readonly string[]) => specs.map((spec) => `**/tests/${spec}`);

/** The projects that exist for this environment. Without opt-in a broker project is not defined at all. */
export function e2eProjects(env: Env): E2EProject[] {
  const projects: E2EProject[] = [{ name: 'mocked', testMatch: matchers(MOCKED_SPECS), retries: 2 }];
  // retries: 0 - re-running a test that reaches a broker repeats its orders.
  if (demoBrokerAllowed(env)) {
    projects.push({ name: 'demo-broker', testMatch: matchers(DEMO_BROKER_SPECS), retries: 0 });
  }
  if (liveAccountAllowed(env)) {
    projects.push({ name: 'live-account', testMatch: matchers(LIVE_ACCOUNT_SPECS), retries: 0 });
  }
  return projects;
}

/** What to tell the user about specs that are left out, or `null` when none are. */
export function exclusionNotice(env: Env): string | null {
  const lines: string[] = [];
  if (!demoBrokerAllowed(env)) {
    lines.push(`  - ${DEMO_BROKER_SPECS.length} specs that use the real DEMO account: set ${DEMO_HOW}`);
  }
  if (!liveAccountAllowed(env)) {
    lines.push(`  - ${LIVE_ACCOUNT_SPECS.length} spec that logs in to the LIVE account: set ${LIVE_HOW}`);
  }
  if (lines.length === 0) return null;
  return [
    '[e2e] Real-broker specs are excluded, also when named on the command line:',
    ...lines,
    '  Set these in the shell; values in env files are ignored.',
  ].join('\n');
}

const SERVER_CREDENTIAL_VARS = [
  'CAPITAL_API_KEY',
  'CAPITAL_API_KEY_DEMO',
  'CAPITAL_API_KEY_LIVE',
  'CAPITAL_USER',
  'CAPITAL_PASSWORD',
  'VITE_CAPITAL_API_KEY',
  'VITE_CAPITAL_USER',
  'VITE_CAPITAL_PASSWORD',
];

/**
 * Overrides for a dev server that Playwright starts itself (an already running
 * one is reused as it is). The app server never serves LIVE to the tests, and
 * without the DEMO opt-in it gets no broker credentials: a variable that is set,
 * even to "", wins over the env files.
 */
export function webServerEnv(env: Env): Record<string, string> {
  const overrides: Record<string, string> = { [APP_LIVE_GATE_VAR]: 'false' };
  if (!demoBrokerAllowed(env)) {
    for (const name of SERVER_CREDENTIAL_VARS) overrides[name] = '';
  }
  return overrides;
}

/** Run `load` (an env-file loader writing into `env`) without letting it grant an opt-in. */
export function loadEnvFileWithoutOptIns(env: Env, load: () => void): void {
  const fromShell = new Set<string>(SHELL_ONLY_VARS.filter((name) => env[name] !== undefined));
  load();
  for (const name of SHELL_ONLY_VARS) {
    if (!fromShell.has(name)) delete env[name];
  }
}
