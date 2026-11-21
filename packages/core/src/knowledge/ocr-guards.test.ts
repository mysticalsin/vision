/**
 * Repetition guards. The shape follows Baidu Unlimited-OCR (MIT): a no-repeat
 * n-gram, a per-page token cap, and a fixed page window. The code under test is original.
 */
import { describe, expect, it } from 'vitest';
import {
  OCR_NO_REPEAT_NGRAM,
  OCR_PAGE_TOKEN_CAP,
  OCR_PAGE_WINDOW,
  guardOcrPages,
} from './ocr-guards.js';

function gram(prefix: string, length = OCR_NO_REPEAT_NGRAM): string[] {
  return Array.from({ length }, (_, index) => `${prefix}${index}`);
}

describe('ocr repetition guards', () => {
  it('uses a 35-token no-repeat gram, a per-page cap, and windows of 10 pages', () => {
    expect(OCR_NO_REPEAT_NGRAM).toBe(35);
    expect(OCR_PAGE_WINDOW).toBe(10);
    expect(OCR_PAGE_TOKEN_CAP).toBeGreaterThan(OCR_NO_REPEAT_NGRAM);
  });

  it('stops at the second copy of a 35-gram and warns repetition_stopped', () => {
    const tokens = gram('w');
    const guarded = guardOcrPages([{ page: 1, tokens: [...tokens, ...tokens] }]);
    expect(guarded.pages[0]).toEqual({ page: 1, tokens, stopped: true });
    expect(guarded.warnings).toEqual([{ code: 'repetition_stopped', page: 1 }]);
  });

  it('truncates a page at the token cap and warns', () => {
    const tokens = Array.from({ length: OCR_PAGE_TOKEN_CAP + 10 }, (_, index) => `t${index}`);
    const guarded = guardOcrPages([{ page: 3, tokens }]);
    expect(guarded.pages[0]?.tokens).toHaveLength(OCR_PAGE_TOKEN_CAP);
    expect(guarded.pages[0]?.stopped).toBe(true);
    expect(guarded.warnings).toEqual([{ code: 'repetition_stopped', page: 3 }]);
  });

  it('forgets n-grams at each 10-page window', () => {
    const once = gram('g');
    const pages = [
      { page: 1, tokens: once },
      { page: 2, tokens: [...once] },
      ...Array.from({ length: 8 }, (_, index) => ({
        page: index + 3,
        tokens: [`p${index + 3}`],
      })),
      { page: 11, tokens: [...once] },
    ];
    const guarded = guardOcrPages(pages);
    expect(guarded.pages[0]).toMatchObject({ stopped: false, tokens: once });
    expect(guarded.pages[1]).toEqual({ page: 2, tokens: [], stopped: true });
    expect(guarded.pages[10]).toMatchObject({ page: 11, stopped: false, tokens: once });
    expect(guarded.warnings).toEqual([{ code: 'repetition_stopped', page: 2 }]);
  });

  it('leaves a short unique page unchanged', () => {
    const guarded = guardOcrPages([{ page: 1, tokens: ['Harbour', 'note'] }]);
    expect(guarded.pages[0]).toEqual({
      page: 1,
      tokens: ['Harbour', 'note'],
      stopped: false,
    });
    expect(guarded.warnings).toEqual([]);
  });
});
