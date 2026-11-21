import { describe, expect, it } from 'vitest';
import {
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

function ruledGrid(horizontal: number, vertical: number) {
  const width = vertical * 2 - 1;
  const height = horizontal * 2 - 1;
  const data = new Uint8Array(width * height);
  data.fill(255);
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 1) data[y * width + x] = 0;
  }
  for (let x = 0; x < width; x += 2) {
    for (let y = 0; y < height; y += 1) data[y * width + x] = 0;
  }
  return findRulingLines({ width, height, data });
}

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
  it('lays out 4000 words and stops at a literal 8000', () => {
    const atCap = Array.from({ length: 4000 }, (_, index) => word('w', 0, index, 1, index + 1));
    expect(groupWords(atCap, 40)).toHaveLength(4000);
    expect(assembleLayout(atCap, 40, 4000).capped).toBeUndefined();
    const over = Array.from({ length: 8000 }, (_, index) => word('w', 0, index, 1, index + 1));
    expect(groupWords(over, 40)).toEqual([]);
    expect(assembleLayout(over, 40, 8000).capped).toBe(true);
    expect(assembleLayout(over, 40, 8000).text).toBe('');
  });

  it('keeps Unicode words and an empty list', () => {
    expect(groupWords([], 40)).toEqual([]);
    expect(assembleLayout([], 40, 10).capped).toBeUndefined();
    const lines = groupWords([word('Москва', 0, 0, 40, 8), word('Αθήνα', 44, 0, 80, 8)], 200);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.text).toBe('Москва Αθήνα');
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

  it('keeps 200 by 50 rules and caps a 220 by 55 grid', () => {
    const kept = ruledGrid(200, 50);
    expect(kept.capped).toBeUndefined();
    expect(kept.horizontal).toHaveLength(200);
    expect(kept.vertical).toHaveLength(50);
    const over = ruledGrid(220, 55);
    expect(over).toEqual({ horizontal: [], vertical: [], capped: true });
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

  it('escapes a backslash, a pipe, a newline, and a backtick', () => {
    expect(
      reconstructTable([word('a\\b|c\nd`e', 1, 1, 4, 4), word('f', 12, 1, 14, 4)], {
        horizontal: [0, 10],
        vertical: [0, 10, 20],
      }),
    ).toBe('a\\\\b\\|c\\nd\\`e | f');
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
