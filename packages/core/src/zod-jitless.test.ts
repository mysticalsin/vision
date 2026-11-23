import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = dirname(fileURLToPath(import.meta.url));

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...tsFiles(path));
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) out.push(path);
  }
  return out;
}

/** A value import of zod. A type-only import does not build a schema. */
function importsZod(source: string): boolean {
  return /^import\s+(?!type\b)[^;]*\sfrom\s+['"]zod['"]/m.test(source);
}

describe('zod jitless', () => {
  it('is set before any module builds a schema', () => {
    const setup = readFileSync(join(root, 'zod-jitless.ts'), 'utf8');
    expect(setup).toMatch(/z\.config\(\{\s*jitless:\s*true\s*\}\)/);
    const offenders: string[] = [];
    for (const file of tsFiles(root)) {
      if (file.endsWith('zod-jitless.ts')) continue;
      const source = readFileSync(file, 'utf8');
      if (!importsZod(source)) continue;
      const spec = relative(dirname(file), join(root, 'zod-jitless.js')).replaceAll('\\', '/');
      const from = spec.startsWith('.') ? spec : `./${spec}`;
      const first = source.match(/^import\s[^;]+;/m)?.[0] ?? '';
      if (!first.includes(`'${from}'`) && !first.includes(`"${from}"`)) {
        offenders.push(`${relative(root, file)}: ${first || '(no import)'}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
