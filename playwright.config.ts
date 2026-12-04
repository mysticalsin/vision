import { defineConfig, devices } from '@playwright/test';

// Browsers are cached inside the repo (the home cache is not writable in the sandbox):
//   PLAYWRIGHT_BROWSERS_PATH=.cache/ms-playwright npx playwright install chromium webkit
process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= new URL(
  './.cache/ms-playwright',
  import.meta.url,
).pathname;

// One server and database per browser, so tests in the two projects never see each other's data. The hosts differ
// (localhost, 127.0.0.1) so the two session cookies fit in one saved storage state (auth.setup.ts).
const SERVERS = {
  chromium: { host: 'localhost', port: 8788 },
  webkit: { host: '127.0.0.1', port: 8789 },
} as const;
const origin = ({ host, port }: { host: string; port: number }) => `https://${host}:${port}`;

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  // Two browsers, two wrangler servers, and playback tests that decode video in real time share one machine: more
  // workers than this makes the video stall and the pages slow, which shows up as timeouts, not as failures of the app.
  workers: process.env['E2E_WORKERS'] ? Number(process.env['E2E_WORKERS']) : 2,
  // A page that is loading its lazy chunks on a busy machine needs more than the 5 s default to show its heading.
  timeout: 60_000,
  expect: { timeout: 15_000 },
  // A focused test fails the run here and in CI. Skips fail too, except the SCREENSHOTS specs.
  forbidOnly: true,
  // Never: a retry would hide exactly the flakiness the suite is gated on.
  retries: 0,
  reporter: process.env['CI']
    ? [['list'], ['./e2e/skip-gate-reporter.ts'], ['html', { open: 'never' }]]
    : [['list'], ['./e2e/skip-gate-reporter.ts']],
  use: {
    // wrangler serves a self-signed certificate locally.
    ignoreHTTPSErrors: true,
    trace: 'retain-on-failure',
    // Entrance animations would otherwise be caught mid-fade by the contrast checks and the screenshots.
    contextOptions: { reducedMotion: 'reduce' },
  },
  projects: [
    { name: 'setup', testMatch: /auth\.setup\.ts/, use: { baseURL: origin(SERVERS.chromium) } },
    {
      name: 'chromium',
      // helpers/*.test.ts are vitest checks. The fullscreen spec has its own WebKit project.
      testIgnore: [
        /auth\.setup\.ts/,
        /helpers\/.*\.test\.ts/,
        /full-app\//,
        /element-fullscreen\.spec\.ts/,
      ],
      dependencies: ['setup'],
      use: {
        ...devices['Desktop Chrome'],
        ...(process.env['PLAYWRIGHT_CHANNEL'] === 'chrome' ? { channel: 'chrome' as const } : {}),
        baseURL: origin(SERVERS.chromium),
      },
    },
    {
      name: 'webkit',
      testIgnore: [
        /auth\.setup\.ts/,
        /helpers\/.*\.test\.ts/,
        /full-app\//,
        /element-fullscreen\.spec\.ts/,
      ],
      dependencies: ['setup'],
      use: { ...devices['Desktop Safari'], baseURL: origin(SERVERS.webkit) },
    },
    {
      // Data URL only. Kept out of the app projects so it does not wait on sign-in setup.
      name: 'webkit-fullscreen',
      testMatch: /element-fullscreen\.spec\.ts/,
      use: { ...devices['Desktop Safari'] },
    },
  ],
  // Started one after the other: the first builds the SPA, the second reuses that build.
  webServer: (['chromium', 'webkit'] as const).map((name, i) => ({
    command: 'node scripts/e2e-server.mjs',
    env: {
      E2E_PORT: String(SERVERS[name].port),
      E2E_HOST: SERVERS[name].host,
      E2E_SKIP_BUILD: i === 0 ? '0' : '1',
    },
    url: `${origin(SERVERS[name])}/`,
    ignoreHTTPSErrors: true,
    reuseExistingServer: !process.env['CI'],
    timeout: 240_000,
    stdout: process.env['E2E_SERVER_LOGS'] ? ('pipe' as const) : ('ignore' as const),
    stderr: 'pipe' as const,
  })),
});
