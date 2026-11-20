import { existsSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { browsersPath } from './playwright-browsers';
import { webkit } from '@playwright/test';

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

describe('npm test WebKit', () => {
  it('resolves the browser from the cache chosen before Playwright loads', () => {
    const executable = webkit.executablePath();
    expect(isInside(browsersPath, executable)).toBe(true);
    expect(existsSync(executable)).toBe(true);
  });
});
