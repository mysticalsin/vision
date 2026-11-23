import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The shell imports @vision/core while the modules are still loading. That builds zod objects.
// Zod probes `new Function` the first time an object schema is created, and a strict CSP reports
// the caught probe as script-src eval. The probe has to be switched off before that import.
describe('zod jitless', () => {
  it('configures zod before the shell imports anything else', () => {
    const main = readFileSync('src/main.tsx', 'utf8');
    const setup = readFileSync('src/zod-jitless.ts', 'utf8');
    expect(setup).toMatch(/z\.config\(\{\s*jitless:\s*true\s*\}\)/);
    expect(setup).not.toMatch(/@vision\/core/);
    const imports = [...main.matchAll(/^import\s[^;]+;/gm)].map((match) => match[0]);
    expect(imports[0]).toContain('@/zod-jitless');
  });
});
