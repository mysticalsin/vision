/**
 * Synthetic CER/WER gate. GLM is ahead only when both rates are lower.
 * The headed runner is not executed here.
 */
import { describe, expect, it } from 'vitest';
import {
  characterErrorRate,
  glmBeatsTesseract,
  runBenchmark,
  runHeadedBenchmark,
  syntheticDocuments,
  wordErrorRate,
} from './score.ts';

describe('ocr benchmark scores', () => {
  it('measures character and word error on collapsed text', () => {
    expect(characterErrorRate('abc', 'abc')).toBe(0);
    expect(characterErrorRate('ab', 'ax')).toBe(0.5);
    expect(characterErrorRate('a  b', 'a b')).toBe(0);
    expect(wordErrorRate('one two', 'one three')).toBe(0.5);
    expect(wordErrorRate('one two', 'one two')).toBe(0);
  });

  it('requires GLM to beat Tesseract on both CER and WER', () => {
    expect(
      glmBeatsTesseract({
        glm: { cer: 0.1, wer: 0.2 },
        tesseract: { cer: 0.4, wer: 0.5 },
      }),
    ).toBe(true);
    expect(
      glmBeatsTesseract({
        glm: { cer: 0.5, wer: 0.1 },
        tesseract: { cer: 0.4, wer: 0.5 },
      }),
    ).toBe(false);
    expect(
      glmBeatsTesseract({
        glm: { cer: 0.2, wer: 0.2 },
        tesseract: { cer: 0.2, wer: 0.5 },
      }),
    ).toBe(false);
  });

  it('scores synthetic documents with injected readers and does not download a model', async () => {
    const docs = syntheticDocuments();
    expect(docs.length).toBeGreaterThanOrEqual(4);
    expect(docs.every((doc) => doc.text.length > 20 && doc.language.length > 0)).toBe(true);
    const report = await runBenchmark(docs, {
      glm: async (doc) => doc.text,
      tesseract: async (doc) => doc.text.replaceAll('the', 'teh'),
    });
    expect(report.glm.cer).toBe(0);
    expect(report.tesseract.cer).toBeGreaterThan(0);
    expect(report.glmBeatsTesseract).toBe(true);
    const worse = await runBenchmark(docs, {
      glm: async () => 'xxxx',
      tesseract: async (doc) => doc.text,
    });
    expect(worse.glmBeatsTesseract).toBe(false);
  });

  it('refuses the headed run outside a browser', async () => {
    await expect(runHeadedBenchmark()).rejects.toThrow(/headed browser/i);
  });
});
