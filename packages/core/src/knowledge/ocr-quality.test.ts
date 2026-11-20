import { describe, expect, it } from 'vitest';
import { LOW_OCR_CONFIDENCE, ocrFacts, pageNeedsReview } from './ocr.js';
import { glmInvented, glmPageLow } from './ocr-quality.js';

describe('glm quality', () => {
  it('flags a prompt echo and a special-token leak, and nothing else', () => {
    expect(glmInvented('Text Recognition:')).toBe(true);
    expect(glmInvented('Table Recognition:')).toBe(true);
    expect(glmInvented('Northwind <|endoftext|>')).toBe(true);
    expect(glmInvented('A Nota Norte registra o lote 1800.')).toBe(false);
    expect(glmInvented('')).toBe(false);
  });

  it('does not turn a missing log-prob into a low page', () => {
    expect(glmPageLow({ repeatLoops: 0, invented: false, meanLogprob: null })).toBe(false);
    expect(glmPageLow({ repeatLoops: 1, invented: false, meanLogprob: null })).toBe(true);
    expect(glmPageLow({ repeatLoops: 0, invented: true, meanLogprob: -0.2 })).toBe(true);
  });

  it('keeps the 80 cutoff for Tesseract and does not invent one for GLM', () => {
    expect(LOW_OCR_CONFIDENCE).toBe(80);
    expect(pageNeedsReview({ page: 1, confidence: 79, engine: 'tesseract' })).toBe(true);
    expect(pageNeedsReview({ page: 1, confidence: 80, engine: 'tesseract' })).toBe(false);
    expect(
      pageNeedsReview({
        page: 1,
        engine: 'glm',
        repeatLoops: 0,
        invented: false,
        meanLogprob: null,
      }),
    ).toBe(false);
    const facts = ocrFacts(
      null,
      [{ page: 1, engine: 'glm', repeatLoops: 0, invented: false, meanLogprob: null }],
      false,
      { language: 'por', script: 'Latin' },
    );
    expect(facts.confidence).toBeNull();
    expect(facts.low).toBe(false);
    expect(facts.pages[0]?.confidence).toBeUndefined();
  });
});
