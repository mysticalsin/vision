import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const styles = dirname(fileURLToPath(import.meta.url));

describe('landing type', () => {
  it('loads every Space Grotesk weight the landing uses', () => {
    const landing = readFileSync(join(styles, 'landings.css'), 'utf8');
    const faces = readFileSync(join(styles, 'globals.css'), 'utf8');
    const weights = [...landing.matchAll(/font-weight:\s*(\d+)/g)].map((match) => match[1]);
    expect(weights.length).toBeGreaterThan(0);
    for (const weight of new Set(weights)) {
      expect(faces, `weight ${weight}`).toContain(`font-weight: ${weight};`);
      expect(faces, `file ${weight}`).toContain(`space-grotesk-latin-${weight}-normal.woff2`);
    }
  });
});
