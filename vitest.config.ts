/// <reference types="vitest" />
import { defineConfig } from 'vite'
import { configDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './tests/setup.ts',
    // A test's last log line can arrive while its worker is closing, which Vitest reports as an
    // error and fails the run with every test passed. On GitHub the logs go out directly.
    disableConsoleIntercept: !!process.env.CI,
    exclude: [
      ...configDefaults.exclude, // node_modules at any depth, .git
      'dist',
      '.idea',
      '.cache',
      '.claude/**', // agent worktrees under here hold full copies of the repo
      'tests/e2e/**', // Playwright
      'tests/live/**', // talks to the real broker
      '**/*.spec.ts',
    ],
  },
})
