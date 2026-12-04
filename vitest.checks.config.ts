import { defineConfig } from 'vitest/config';

/**
 * Unit checks that sit outside the workspaces: the attack-run predicate and the presentation lock.
 * Browser checks that launch WebKit live in the Playwright project (`e2e/element-fullscreen.spec.ts`).
 * This config does not launch a browser: CI runs `npm test` without installing Playwright browsers.
 */
export default defineConfig({
  test: {
    include: [
      'scripts/security/**/*.test.ts',
      'scripts/fetch-tessdata.test.ts',
      'scripts/deploy-migrations.test.ts',
      'scripts/facts-debate-signoff.test.ts',
      'scripts/migration-prefix.test.ts',
      'scripts/e2e-server.test.ts',
      'e2e/helpers/**/*.test.ts',
    ],
  },
});
