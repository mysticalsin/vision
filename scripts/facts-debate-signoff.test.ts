import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const debate = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../specs/009-company-facts/debate.md'),
  'utf8',
);

/** Sentinel did not sign the re-created cache re-bind. The file must not say they did. */
it('marks the re-created cache re-bind debate as pending re-review', () => {
  expect(debate).not.toContain('CONSENSUS: AGREED (Devin and Sentinel)');
  expect(debate).toContain('pending re-review');
});
