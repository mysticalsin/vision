import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../src/styles/globals.css'),
  'utf8',
);

const root = dirname(fileURLToPath(import.meta.url));

describe('theme background', () => {
  it('paints the body with the theme background, so contrast is not measured on white', () => {
    const body = css.slice(css.indexOf('body {'), css.indexOf('}', css.indexOf('body {')) + 1);
    expect(body).toContain('background: var(--background)');
    expect(body).toContain('color: var(--foreground)');
  });

  it('sets the colour scheme in the stylesheet, not as an inline style', () => {
    const init = readFileSync(join(root, '../public/theme-init.js'), 'utf8');
    const theme = readFileSync(join(root, '../src/lib/theme.tsx'), 'utf8');
    expect(init).not.toMatch(/style\.colorScheme/);
    expect(theme).not.toMatch(/style\.colorScheme/);
    expect(css).toContain('color-scheme: light');
    expect(css).toContain('color-scheme: dark');
  });
});
