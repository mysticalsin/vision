import { defineConfig } from 'vitest/config';

/** Unit checks that sit outside the workspaces: the attack-run predicate and the presentation lock. */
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
