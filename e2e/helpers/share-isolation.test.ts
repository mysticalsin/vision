import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Specs must not create a screening as the shared bootstrap admin. The hourly cap is per user. */
describe('share create isolation', () => {
  it('does not post /api/shares from the shared admin context', () => {
    const dir = new URL('..', import.meta.url);
    const specs = readdirSync(dir).filter((name) => name.endsWith('.spec.ts'));
    const shared = specs.filter((name) =>
      /admin\.post\(\s*['"]\/api\/shares['"]/.test(readFileSync(new URL(name, dir), 'utf8')),
    );
    expect(shared).toEqual([]);
  });
});
