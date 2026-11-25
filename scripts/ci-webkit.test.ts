import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const workflow = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../.github/workflows/ci.yml'),
  'utf8',
);

it('installs WebKit before the unit tests that launch it', () => {
  const testAt = workflow.indexOf('npm test');
  const installAt = workflow.indexOf('npx playwright install webkit');
  expect(installAt).toBeGreaterThan(-1);
  expect(testAt).toBeGreaterThan(installAt);
});
