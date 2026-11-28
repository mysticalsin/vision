import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'landings.css'), 'utf8');

describe('landing colour scheme', () => {
  it('keeps the light Amaris sheet on a light native scheme', () => {
    const rule =
      /\.story-page\[data-customer='amaris'\] \.story-cookie\s*\{[^}]*color-scheme:\s*light/;
    expect(css).toMatch(rule);
  });
});
