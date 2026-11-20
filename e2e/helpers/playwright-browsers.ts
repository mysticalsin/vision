import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** Same directory `playwright.config.ts` installs into. */
export const repoBrowsersPath = fileURLToPath(
  new URL('../../.cache/ms-playwright', import.meta.url),
);

/**
 * Playwright reads `PLAYWRIGHT_BROWSERS_PATH` once, when its module loads, and then
 * uses the default cache (`~/.cache/ms-playwright` on Linux). Setting the variable
 * after `import { webkit } from '@playwright/test'` is too late, which is why a clean
 * `npm test` looked for WebKit in that default cache.
 * Import this module before `@playwright/test`. It points Playwright at the repo cache
 * and installs WebKit there when the browser is missing.
 */
export const browsersPath = (process.env['PLAYWRIGHT_BROWSERS_PATH'] ??= repoBrowsersPath);

const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js');
const installed = spawnSync(process.execPath, [cli, 'install', 'webkit'], {
  env: process.env,
  stdio: 'inherit',
});
if (installed.status !== 0) {
  throw new Error(`playwright install webkit exited ${installed.status ?? 'null'}`);
}
