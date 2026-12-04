import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const serverPath = join(dirname(fileURLToPath(import.meta.url)), 'e2e-server.mjs');

describe('e2e-server.mjs', () => {
  it('runs D1 migrations without an interactive confirm (CI=1 for wrangler)', () => {
    const source = readFileSync(serverPath, 'utf8');
    expect(source).toMatch(/CI:\s*['"]1['"]/);
  });
});
