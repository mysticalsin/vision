import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import SkipGateReporter from '../skip-gate-reporter';
import {
  SCREENSHOT_SKIP_REASON,
  SCREENSHOT_SPEC_FILES,
  screenshotSkipAllowed,
  unexpectedSkip,
  type SkipFact,
} from './skip-gate';

const e2eDir = fileURLToPath(new URL('..', import.meta.url));

function fact(partial: Partial<SkipFact> & Pick<SkipFact, 'file' | 'title'>): SkipFact {
  return {
    status: 'skipped',
    expectedStatus: 'skipped',
    annotations: [{ type: 'skip', description: SCREENSHOT_SKIP_REASON }],
    ...partial,
  };
}

describe('screenshot skip allowlist', () => {
  it('allows a SCREENSHOTS skip in a gated spec and in the player screenshot test', () => {
    expect(
      screenshotSkipAllowed(
        fact({ file: '/repo/e2e/screenshots.spec.ts', title: 'sign-in desktop' }),
      ),
    ).toBe(true);
    expect(
      screenshotSkipAllowed(fact({ file: '/repo/e2e/player.spec.ts', title: 'screenshots' })),
    ).toBe(true);
  });

  it('rejects a different reason, a different player test, and any other spec', () => {
    expect(
      screenshotSkipAllowed(
        fact({
          file: '/repo/e2e/screenshots.spec.ts',
          title: 'sign-in desktop',
          annotations: [{ type: 'skip', description: 'flaky' }],
        }),
      ),
    ).toBe(false);
    expect(
      screenshotSkipAllowed(fact({ file: '/repo/e2e/player.spec.ts', title: 'playback' })),
    ).toBe(false);
    expect(screenshotSkipAllowed(fact({ file: '/repo/e2e/viewer.spec.ts', title: 'watch' }))).toBe(
      false,
    );
  });

  it('fails the run for an unexpected skip or an expected failure, and passes a real result', () => {
    expect(unexpectedSkip(fact({ file: '/repo/e2e/viewer.spec.ts', title: 'watch' }))).toMatch(
      /unexpected skip/,
    );
    expect(
      unexpectedSkip(fact({ file: '/repo/e2e/screenshots-admin.spec.ts', title: 'dashboard' })),
    ).toBeNull();
    expect(
      unexpectedSkip({
        file: '/repo/e2e/admin.spec.ts',
        title: 'known bug',
        status: 'failed',
        expectedStatus: 'failed',
        annotations: [],
      }),
    ).toMatch(/unexpected expected failure/);
    expect(
      unexpectedSkip({
        file: '/repo/e2e/admin.spec.ts',
        title: 'saves',
        status: 'passed',
        expectedStatus: 'passed',
        annotations: [],
      }),
    ).toBeNull();
  });

  it('names every spec that calls test.skip, and no other spec does', () => {
    const specs = readdirSync(e2eDir).filter((name) => name.endsWith('.spec.ts'));
    const skipped = specs.filter((name) =>
      readFileSync(path.join(e2eDir, name), 'utf8').includes('test.skip('),
    );
    expect(skipped.sort()).toEqual(
      [...SCREENSHOT_SPEC_FILES.map((file) => file.slice('e2e/'.length)), 'player.spec.ts'].sort(),
    );
    for (const name of skipped) {
      expect(readFileSync(path.join(e2eDir, name), 'utf8')).toContain(SCREENSHOT_SKIP_REASON);
    }
  });

  it('throws from the reporter when a collected result is an unexpected skip', () => {
    const reporter = new SkipGateReporter();
    reporter.onTestEnd(
      {
        title: 'watch',
        location: { file: '/repo/e2e/viewer.spec.ts', line: 1, column: 1 },
        expectedStatus: 'skipped',
        annotations: [{ type: 'skip', description: 'not installed' }],
      } as Parameters<SkipGateReporter['onTestEnd']>[0],
      { status: 'skipped' } as Parameters<SkipGateReporter['onTestEnd']>[1],
    );
    expect(() => reporter.onEnd()).toThrow(/unexpected skip/);
  });

  it('lets the reporter finish when the only skips are SCREENSHOTS specs', () => {
    const reporter = new SkipGateReporter();
    reporter.onTestEnd(
      {
        title: 'dashboard',
        location: { file: '/repo/e2e/screenshots-admin.spec.ts', line: 1, column: 1 },
        expectedStatus: 'skipped',
        annotations: [{ type: 'skip', description: SCREENSHOT_SKIP_REASON }],
      } as Parameters<SkipGateReporter['onTestEnd']>[0],
      { status: 'skipped' } as Parameters<SkipGateReporter['onTestEnd']>[1],
    );
    expect(() => reporter.onEnd()).not.toThrow();
  });
});
