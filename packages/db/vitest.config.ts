import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const dir = path.dirname(fileURLToPath(import.meta.url));

/** One line, so the worker binding does not stop at the first newline. Comments are dropped. */
function flattenSql(file: string): string {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      return (
        trimmed !== '' && (!trimmed.startsWith('--') || trimmed.includes('statement-breakpoint'))
      );
    })
    .join(' ');
}

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(dir, 'migrations'));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            TEST_SQL_0010_UP: flattenSql(path.join(dir, 'migrations/0010_access.sql')),
            TEST_SQL_0010_DOWN: flattenSql(path.join(dir, 'down/0010_access.sql')),
            TEST_SQL_0012_UP: flattenSql(path.join(dir, 'migrations/0012_upload_claim.sql')),
            TEST_SQL_0012_DOWN: flattenSql(path.join(dir, 'down/0012_upload_claim.sql')),
            TEST_SQL_0013_UP: flattenSql(path.join(dir, 'migrations/0013_pending_upload_abort.sql')),
            TEST_SQL_0013_DOWN: flattenSql(path.join(dir, 'down/0013_pending_upload_abort.sql')),
          },
        },
      }),
    ],
    test: { setupFiles: ['./test/setup.ts'] },
  };
});
