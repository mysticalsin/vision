import { defineConfig } from '@playwright/test';

process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= new URL(
  './.cache/ms-playwright',
  import.meta.url,
).pathname;

const origin = 'https://localhost:8791';

const chrome = {
  channel: 'chrome' as const,
  baseURL: origin,
  storageState: 'e2e/.auth/admin.json',
};

/** Drop-RFP and provider checks in installed Google Chrome, desktop and phone. */
export default defineConfig({
  testDir: './e2e',
  testMatch: /bid-pipeline\.spec\.ts|spotlight-chrome\.spec\.ts/,
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: 'list',
  use: {
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    contextOptions: { reducedMotion: 'reduce' },
  },
  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
      use: { channel: 'chrome', baseURL: origin },
    },
    {
      name: 'chrome-desktop',
      dependencies: ['setup'],
      use: { ...chrome, viewport: { width: 1440, height: 900 } },
    },
    {
      name: 'chrome-phone',
      dependencies: ['setup'],
      use: {
        ...chrome,
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: 'node scripts/e2e-server.mjs',
    env: {
      E2E_PORT: '8791',
      E2E_HOST: 'localhost',
      E2E_SKIP_BUILD: '0',
    },
    url: `${origin}/`,
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
