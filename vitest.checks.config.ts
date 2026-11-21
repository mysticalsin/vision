import { defineConfig } from 'vitest/config';

/** Unit checks that sit outside the workspaces: the attack-run predicate and the presentation lock. */
export default defineConfig({
  test: {
    include: [
      'scripts/security/**/*.test.ts',
      'scripts/fetch-tessdata.test.ts',
      'scripts/deploy-migrations.test.ts',
      'scripts/upload-ocr-models.test.ts',
      'scripts/onnx-pin.test.ts',
      'scripts/ocr-benchmark/**/*.test.ts',
      'e2e/helpers/**/*.test.ts',
    ],
  },
});
