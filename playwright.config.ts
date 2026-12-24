import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';
import { e2eProjects, exclusionNotice, loadEnvFileWithoutOptIns, webServerEnv } from './tests/helpers/e2e-gating';

// Load local environment variables for the broker specs. Opt-ins are taken from
// the shell only: a value left in .env.local never enables a real-broker run.
loadEnvFileWithoutOptIns(process.env, () => dotenv.config({ path: '.env.local' }));
const useMocks = process.env.USE_MOCKS === 'true';

const notice = exclusionNotice(process.env);
if (notice && process.env.TEST_WORKER_INDEX === undefined) console.warn(notice);

// Traces and videos of broker runs would record keys, passwords and session tokens.
const brokerUse = { ...devices['Desktop Chrome'], trace: 'off', video: 'off' } as const;

const projectUse = {
  mocked: { ...devices['Desktop Chrome'], serviceWorkers: 'block' },
  'demo-broker': {
    ...brokerUse,
    // D-01, D-02, D-04: Bypass MSW usage and interact with real Capital.com demo via proxy
    ...(useMocks ? {} : { extraHTTPHeaders: { 'x-bypass-mocks': 'true' } }),
  },
  'live-account': brokerUse,
} as const;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  timeout: 60000,
  workers: 1,
  reporter: [['html', { outputFolder: '.playwright/report' }]],
  outputDir: '.playwright/test-results',
  webServer: {
    command: 'npm run dev',
    port: 3001,
    reuseExistingServer: !process.env.CI,
    timeout: 120 * 1000,
    // The browser tests never touch the setup saved on this Mac (~/.trading-terminal).
    env: { ...webServerEnv(process.env), TERMINAL_STATE_DIR: '.playwright/state' },
  },
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3001',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  // Which specs exist, and the opt-ins for the real-broker ones: tests/helpers/e2e-gating.ts
  projects: e2eProjects(process.env).map((project) => ({ ...project, use: projectUse[project.name] })),
});
