import { defineConfig, devices } from '@playwright/test';
import { DATA_DIR_METADATA_KEY, E2E_TOKEN, SERVER_URL, WEB_URL } from './e2e/constants';

// Unique per run; globalTeardown removes it. Shared with workers through config metadata.
const dataDir = `/tmp/notes-e2e-${process.pid}`;

export default defineConfig({
  testDir: './e2e',
  outputDir: './test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  metadata: { [DATA_DIR_METADATA_KEY]: dataDir },
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    baseURL: WEB_URL,
    channel: 'chrome',
    headless: true,
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      // Production server bundle; globalSetup seeds its vault and runs rebuild-index.
      command: 'node ../server/dist/index.js',
      env: {
        NOTES_TOKEN: E2E_TOKEN,
        NOTES_DATA_DIR: dataDir,
        PORT: '8787',
        HOST: '127.0.0.1',
        LOG_LEVEL: 'warn',
      },
      url: `${SERVER_URL}/readyz`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'node_modules/.bin/vite --host 127.0.0.1 --port 5173 --strictPort',
      url: WEB_URL,
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
  projects: [
    {
      name: 'desktop',
      testMatch: /notes\.spec\.ts/,
    },
    {
      name: 'mobile',
      testMatch: /mobile\.spec\.ts/,
      use: { ...devices['Pixel 7'], channel: 'chrome', serviceWorkers: 'block' },
    },
    {
      name: 'mobile-small',
      testMatch: /mobile\.spec\.ts/,
      use: {
        viewport: { width: 360, height: 800 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        channel: 'chrome',
        serviceWorkers: 'block',
      },
    },
  ],
});
