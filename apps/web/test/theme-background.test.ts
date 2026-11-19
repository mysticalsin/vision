import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../src/styles/globals.css'),
  'utf8',
);

describe('theme background', () => {
  it('paints the body with the theme background, so contrast is not measured on white', () => {
    const body = css.slice(css.indexOf('body {'), css.indexOf('}', css.indexOf('body {')) + 1);
    expect(body).toContain('background: var(--background)');
    expect(body).toContain('color: var(--foreground)');
  });
});
