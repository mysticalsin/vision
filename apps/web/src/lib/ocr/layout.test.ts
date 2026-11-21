import { describe, expect, it } from 'vitest';
import {
  MAX_PAGE_WORDS,
  assembleLayout,
  clampBox,
  dehyphenateLines,
  dropRepeatedHeader,
  findRulingLines,
  groupWords,
  joinPages,
  mergeLines,
  reconstructTable,
  retryPlan,
} from './layout';
import type { Gray, PlacedWord } from './types';

function word(
  text: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  confidence = 90,
): PlacedWord {
  return { text, x0, y0, x1, y1, confidence };
}

describe('word cap', () => {
  it('lays out a page at the cap and falls back above it', () => {
    const atCap = Array.from({ length: MAX_PAGE_WORDS }, (_, index) =>
      word('w', 0, index * 12, 8, index * 12 + 8),
    );
    const over = [
      ...atCap,
      word('w', 0, MAX_PAGE_WORDS * 12, 8, MAX_PAGE_WORDS * 12 + 8),
    ];
    expect(groupWords(atCap, 40)).toHaveLength(MAX_PAGE_WORDS);
    expect(assembleLayout(atCap, 40, MAX_PAGE_WORDS * 12 + 8).capped).toBeUndefined();
    expect(groupWords(over, 40)).toEqual([]);
    expect(assembleLayout(over, 40, MAX_PAGE_WORDS * 12 + 20).capped).toBe(true);
    expect(assembleLayout(over, 40, MAX_PAGE_WORDS * 12 + 20).text).toBe('');
  });
});

describe('line repair', () => {
  it('joins a lowercase continuation and keeps a capital hyphen', () => {
    expect(dehyphenateLines(['The pro-', 'posal holds']).lines).toEqual(['The proposal holds']);
    expect(dehyphenateLines(['ACME-', 'CORP stays']).lines).toEqual(['ACME-CORP stays']);
  });

  it('merges a wrapped lowercase line and keeps a sentence break', () => {
    expect(mergeLines(['The regional', 'proposal holds'])).toEqual(['The regional proposal holds']);
    expect(mergeLines(['Done.', 'Next starts'])).toEqual(['Done.', 'Next starts']);
    expect(mergeLines(['The regional', 'Proposal'])).toEqual(['The regional', 'Proposal']);
  });
});

describe('reading order', () => {
  it('groups words on one baseline', () => {
    const lines = groupWords([word('Brown', 40, 10, 80, 20), word('Quick', 0, 10, 30, 20, 70)]);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.text).toBe('Quick Brown');
    expect(lines[0]?.confidence).toBe(70);
  });

  it('reads the left column before the right, with the header first and the footer last', () => {
    const words = [
      word('Title', 0, 0, 200, 10),
      word('Alpha', 10, 40, 50, 52),
      word('Charlie', 150, 40, 200, 52),
      word('Bravo', 10, 70, 50, 82),
      word('Delta', 150, 70, 200, 82),
      word('End', 0, 180, 200, 190),
    ];
    const page = assembleLayout(words, 220, 200);
    expect(page.columns).toBe(2);
    expect(page.text).toBe('Title\nAlpha\nBravo\nCharlie\nDelta\nEnd');
    expect(page.regions[0]?.kind).toBe('header');
    expect(page.regions[0]?.box[1]).toBe(0);
    expect(page.regions.at(-1)?.kind).toBe('footer');
    expect(page.dehyphenated).toBe(false);
  });

  it('marks a repaired hyphen and clamps a box onto 0..1000', () => {
    const page = assembleLayout(
      [word('pro-', 10, 40, 40, 52), word('posal', 10, 70, 50, 82)],
      200,
      200,
    );
    expect(page.text).toBe('proposal');
    expect(page.dehyphenated).toBe(true);
    expect(clampBox([-5, 10, 1200, 1000])).toEqual([0, 10, 1000, 1000]);
    for (const region of page.regions) {
      for (const value of region.box) expect(value).toBeGreaterThanOrEqual(0);
      for (const value of region.box) expect(value).toBeLessThanOrEqual(1000);
    }
  });
});

describe('tables and page joins', () => {
  it('finds rules and writes cells in row order', () => {
    const width = 30;
    const height = 30;
    const data = new Uint8Array(width * height);
    data.fill(255);
    for (let x = 0; x < width; x += 1) {
      data[5 * width + x] = 0;
      data[20 * width + x] = 0;
    }
    for (let y = 0; y < height; y += 1) {
      data[y * width + 5] = 0;
      data[y * width + 20] = 0;
    }
    const image: Gray = { width, height, data };
    const rulings = findRulingLines(image);
    expect(rulings.horizontal).toEqual([5, 20]);
    expect(rulings.vertical).toEqual([5, 20]);
    const text = reconstructTable(
      [word('A', 6, 6, 10, 10), word('B', 21, 6, 26, 10), word('C', 6, 21, 10, 26)],
      { horizontal: [0, 15, 30], vertical: [0, 15, 30] },
    );
    expect(text).toBe('A | B\nC | ');
  });

  it('drops at most five repeated header rows and joins pages', () => {
    expect(dropRepeatedHeader('Item | Qty\nBolt | 12', 'Item | Qty\nNut | 4')).toBe('Nut | 4');
    const repeated = Array.from({ length: 6 }, () => 'H').join('\n');
    const next = `${repeated}\nTail`;
    const dropped = dropRepeatedHeader(repeated, next).split('\n');
    expect(dropped[0]).toBe('H');
    expect(dropped.at(-1)).toBe('Tail');
    expect(dropped.filter((row) => row === 'H')).toHaveLength(1);
    expect(
      joinPages([
        { text: 'Item | Qty\nBolt | 12', table: true },
        { text: 'Item | Qty\nNut | 4', table: true },
        { text: '', table: false },
        { text: 'After', table: false },
      ]),
    ).toBe('Item | Qty\nBolt | 12\n\nNut | 4\n\nAfter');
  });

  it('does not build a table from a fine grid', () => {
    const width = 120;
    const height = 450;
    const data = new Uint8Array(width * height);
    data.fill(255);
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 1) data[y * width + x] = 0;
    }
    for (let x = 0; x < width; x += 2) {
      for (let y = 0; y < height; y += 1) data[y * width + x] = 0;
    }
    const rulings = findRulingLines({ width, height, data });
    expect(rulings.horizontal.length).toBeLessThanOrEqual(200);
    expect(rulings.vertical.length).toBeLessThanOrEqual(50);
    expect(rulings.capped).toBe(true);
    expect(
      reconstructTable(
        [word('A', 1, 1, 3, 3), word('B', 5, 5, 7, 7)],
        {
          horizontal: Array.from({ length: 80 }, (_, index) => index * 2),
          vertical: Array.from({ length: 80 }, (_, index) => index * 2),
        },
      ),
    ).toBeNull();
    const huge = word('a|'.padEnd(100_001, 'x'), 1, 1, 4, 4);
    expect(
      reconstructTable([huge, word('B', 6, 6, 8, 8)], {
        horizontal: [0, 10, 20],
        vertical: [0, 10, 20],
      }),
    ).toBeNull();
  });

  it('escapes a pipe inside a cell', () => {
    expect(
      reconstructTable([word('a|b', 1, 1, 4, 4), word('c', 12, 1, 14, 4)], {
        horizontal: [0, 10],
        vertical: [0, 10, 20],
      }),
    ).toBe('a\\|b | c');
  });

  it('retries a weak region once, with a different mode and a larger scale', () => {
    expect(retryPlan({ confidence: Number.NaN, attempt: 0, psm: 3 })).toBeNull();
    expect(retryPlan({ confidence: -1, attempt: 0, psm: 3 })).toBeNull();
    expect(retryPlan({ confidence: 90, attempt: 0, psm: 3 })).toBeNull();
    expect(retryPlan({ confidence: 40, attempt: 0, psm: 3 })).toEqual({ psm: 6, scale: 2 });
    expect(retryPlan({ confidence: 70, attempt: 0, psm: 6 })).toEqual({ psm: 7, scale: 1.5 });
    expect(retryPlan({ confidence: 40, attempt: 1, psm: 3 })).toBeNull();
  });
});
