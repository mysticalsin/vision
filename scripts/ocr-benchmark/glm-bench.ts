import type { ThresholdVerdict } from '@vision/core';

/**
 * Slice A stops here. The Tesseract baseline is measured. GLM is not.
 * Slice B replaces this body with the CPU run on the pinned weights.
 */
export async function runGlmBenchmark(): Promise<ThresholdVerdict> {
  return {
    pass: false,
    reasons: ['GLM has not been measured. The Tesseract baseline is the only report.'],
  };
}
