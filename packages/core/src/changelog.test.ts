import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');

function read(name: string): string {
  return readFileSync(join(root, name), 'utf8');
}

describe('CHANGELOG', () => {
  it('lists open pull requests as unreleased and names the production commit', () => {
    const text = read('CHANGELOG.md');
    const start = text.indexOf('## [Unreleased]');
    const next = text.indexOf('\n## ', start + 1);
    const unreleased = text.slice(start, next === -1 ? undefined : next);
    expect(unreleased).toMatch(/not released/i);
    for (const n of [6, 7, 8, 9, 10]) {
      expect(unreleased).toContain(`https://github.com/mysticalsin/vision/pull/${n}`);
    }
    for (const sha of ['df6f62c4', '1e73b84', 'ef33745', 'c4e141d', 'ee8b733', 'd26cba3']) {
      expect(text).toContain(sha);
    }
    expect(text).toContain('docs/deployment-record.md');
    expect(text).not.toContain('6d7ebfac');
    const guide = read('CONTRIBUTING.md');
    expect(guide).toMatch(/Unreleased section of CHANGELOG\.md/);
  });
});
