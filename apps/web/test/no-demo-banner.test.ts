import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');

describe('retired demo banner', () => {
  it('does not mention demoAiBanner in the Azure or processor docs', () => {
    const deploy = readFileSync(join(root, 'docs/deploy-azure.md'), 'utf8');
    const processors = readFileSync(join(root, 'docs/gdpr/processors.md'), 'utf8');
    expect(deploy).not.toContain('demoAiBanner');
    expect(processors).not.toContain('demoAiBanner');
  });
});
