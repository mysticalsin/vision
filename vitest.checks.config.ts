import { defineConfig } from 'vitest/config';

/**
 * Unit checks that sit outside the workspaces: the attack-run predicate and the presentation lock.
 * `e2e/helpers/element-fullscreen.test.ts` launches Playwright WebKit. Without that browser, 3 of
 * these checks fail. Install it with `npx playwright install webkit`.
 */
export default defineConfig({
  test: {
    include: [
      'scripts/security/**/*.test.ts',
      'scripts/fetch-tessdata.test.ts',
      'scripts/deploy-migrations.test.ts',
      'e2e/helpers/**/*.test.ts',
    ],
  },
});
