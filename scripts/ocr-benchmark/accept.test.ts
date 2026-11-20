import { describe, expect, it } from 'vitest';
import { runGlmBenchmark } from './glm-bench.js';

/**
 * Slice A leaves this red: there is no measured GLM report yet.
 * The thresholds live in @vision/core and are not edited to force a pass.
 */
describe('GLM benchmark acceptance', () => {
  it(
    'meets the proposed thresholds on the 60-page corpus',
    async () => {
      const verdict = await runGlmBenchmark();
      expect(verdict.pass, verdict.reasons.join('\n')).toBe(true);
    },
    12 * 60 * 60 * 1000,
  );
});
