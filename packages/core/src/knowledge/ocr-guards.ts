/**
 * Stops a runaway read.
 *
 * The step follows the design of Baidu Unlimited-OCR (MIT): refuse a repeated
 * n-gram, cap the tokens on one page, and keep that memory inside a window of
 * pages. The implementation below is original and does not include upstream source.
 *
 * MIT License
 *
 * Copyright (c) 2026 Baidu
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

/** A 35-token sequence that has already been emitted is not emitted again. */
export const OCR_NO_REPEAT_NGRAM = 35;

/**
 * Backstop for one page. A normal page fits under this. A loop that dodges the
 * n-gram still stops here.
 */
export const OCR_PAGE_TOKEN_CAP = 2048;

/** Seen n-grams are forgotten at the start of each window. */
export const OCR_PAGE_WINDOW = 10;

export interface GuardedOcrPage {
  page: number;
  tokens: string[];
  stopped: boolean;
}

/**
 * Applies the cap, then drops a repeated n-gram. The seen set lasts for
 * {@link OCR_PAGE_WINDOW} pages and then starts empty.
 */
export function guardOcrPages(pages: readonly { page: number; tokens: readonly string[] }[]): {
  pages: GuardedOcrPage[];
  warnings: { code: 'repetition_stopped'; page: number }[];
} {
  const guarded: GuardedOcrPage[] = [];
  const warnings: { code: 'repetition_stopped'; page: number }[] = [];
  for (let start = 0; start < pages.length; start += OCR_PAGE_WINDOW) {
    const seen = new Set<string>();
    const window = pages.slice(start, start + OCR_PAGE_WINDOW);
    for (const page of window) {
      const capped = page.tokens.length > OCR_PAGE_TOKEN_CAP;
      const source = capped ? page.tokens.slice(0, OCR_PAGE_TOKEN_CAP) : page.tokens;
      const kept: string[] = [];
      let stopped = capped;
      for (const token of source) {
        kept.push(token);
        if (kept.length < OCR_NO_REPEAT_NGRAM) continue;
        const gram = kept.slice(-OCR_NO_REPEAT_NGRAM).join('\0');
        if (seen.has(gram)) {
          kept.splice(kept.length - OCR_NO_REPEAT_NGRAM, OCR_NO_REPEAT_NGRAM);
          stopped = true;
          break;
        }
        seen.add(gram);
      }
      guarded.push({ page: page.page, tokens: kept, stopped });
      if (stopped) warnings.push({ code: 'repetition_stopped', page: page.page });
    }
  }
  return { pages: guarded, warnings };
}
