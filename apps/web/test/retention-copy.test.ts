import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const tab = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    '../src/components/admin/settings/RetentionTab.tsx',
  ),
  'utf8',
);

describe('retention tab copy', () => {
  it('does not say the clean-up runs every day in this environment', () => {
    expect(tab).toMatch(/do not schedule/i);
    expect(tab).not.toMatch(/A clean-up runs every day/);
  });
});
