# Quickstart: In-app GLM-OCR

No deploy. No remote migration. No production data.

1. Scorer: `npm test -w @vision/core -- src/knowledge/ocr-score.test.ts`
2. Corpus and Tesseract baseline: `node --import tsx scripts/ocr-benchmark/run-tesseract.ts`
3. GLM acceptance, CPU substitute, same pinned weights: `node --import tsx scripts/ocr-benchmark/run-glm.ts`
4. The acceptance test is `npx vitest run --config vitest.checks.config.ts scripts/ocr-benchmark/accept.test.ts`

The node cache for weights is `node_modules/.cache/glm-ocr`. It is not committed. A sha256 mismatch deletes the file and does not score it.

UI flows in Playwright set `__visionGlmStub` and do not download weights.
