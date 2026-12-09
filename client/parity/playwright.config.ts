import { availableParallelism } from 'node:os';

import { defineConfig } from '@playwright/test';

import { parityPort } from './lib/server';

// Derived from this checkout's path unless PARITY_PORT is set, so parallel worktrees don't share a server.
const port = parityPort();
const baseURL = process.env.PARITY_BASE_URL || `http://127.0.0.1:${port}`;

/**
 * Visual parity harness. See parity/README.md.
 *   npm run parity:baseline   # on the reference branch (main / Vue 2)
 *   npm run parity:check      # on the branch under test
 */
export default defineConfig({
  testDir: './scenarios',
  testMatch: /.*\.scenario\.ts$/,
  outputDir: './report/playwright',
  globalSetup: './lib/globalSetup.ts',
  globalTeardown: './lib/summarize.ts',
  fullyParallel: true,
  // Up to 8: past that the single Vite dev server is the bottleneck and each test just gets slower.
  workers: process.env.PARITY_WORKERS
    ? Number(process.env.PARITY_WORKERS)
    : Math.max(2, Math.min(8, Math.floor(availableParallelism() / 2))),
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: {
    baseURL,
    // PARITY_CHANNEL=chrome uses the system Chrome instead of Playwright's bundled Chromium.
    // Baselines and checks must use the same browser build for pixel diffs to be meaningful.
    channel: process.env.PARITY_CHANNEL || undefined,
    deviceScaleFactor: 1,
    contextOptions: { reducedMotion: 'reduce' },
    colorScheme: 'dark',
    locale: 'en-US',
    timezoneId: 'UTC',
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: '1920x1080', use: { viewport: { width: 1920, height: 1080 } } },
    { name: '1366x768', use: { viewport: { width: 1366, height: 768 } } },
  ],
  webServer: process.env.PARITY_BASE_URL ? undefined : {
    // The Vite dev server for the web-girder app. API calls are answered in-browser by
    // fixtures (parity/lib/mockApi.ts), so no Girder backend is needed.
    command: `npx vite --port ${port} --strictPort --host 127.0.0.1`,
    cwd: '..',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { VITE_PORT: String(port) },
  },
});
