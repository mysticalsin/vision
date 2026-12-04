import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { unexpectedSkip } from './helpers/skip-gate';

/** Fails the Playwright run on an unexpected skip or an expected failure. */
export default class SkipGateReporter implements Reporter {
  private problems: string[] = [];

  onTestEnd(test: TestCase, result: TestResult): void {
    const problem = unexpectedSkip({
      file: test.location.file,
      title: test.title,
      status: result.status,
      expectedStatus: test.expectedStatus,
      annotations: test.annotations,
    });
    if (problem) this.problems.push(problem);
  }

  onEnd(): void {
    if (this.problems.length === 0) return;
    throw new Error(
      [`${this.problems.length} unexpected skip or expected failure:`, ...this.problems].join('\n'),
    );
  }
}
