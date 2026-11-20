import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FONT_LIMIT, pages } from './corpus.js';

const pagesDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'specs',
  '006-glm-ocr',
  'benchmark',
  'pages',
);

describe('ocr corpus', () => {
  it('is 60 invented pages, weighted and labelled', () => {
    expect(pages).toHaveLength(60);
    const count = (language: string) => pages.filter((page) => page.language === language).length;
    expect(count('pt-BR')).toBe(20);
    expect(count('en')).toBe(12);
    expect(count('fr')).toBe(9);
    expect(count('es')).toBe(9);
    expect(count('de')).toBe(9);
    expect(count('zh')).toBe(1);
    expect(pages.find((page) => page.language === 'zh')?.category).toBe('clean');
    const categories = [
      'clean',
      'poor',
      'columns',
      'table-simple',
      'table-merged',
      'table-borderless',
      'stamp',
      'handwriting',
    ];
    for (const category of categories) {
      expect(pages.some((page) => page.category === category)).toBe(true);
    }
    expect(new Set(pages.map((page) => page.id)).size).toBe(60);
    expect(new Set(pages.map((page) => page.text)).size).toBe(60);
    for (const page of pages) {
      expect(page.skewDegrees).toBeGreaterThanOrEqual(2);
      expect(page.skewDegrees).toBeLessThanOrEqual(5);
      expect(page.text.trim().length).toBeGreaterThan(0);
      if (page.category === 'handwriting') expect(page.fontLimit).toBe(FONT_LIMIT);
      else expect(page.fontLimit).toBeNull();
      if (page.category === 'stamp') expect(page.stamp).toBeTruthy();
      else expect(page.stamp).toBeNull();
    }
  });

  it('stores a jpeg for every page', () => {
    for (const page of pages) {
      const bytes = readFileSync(join(pagesDir, `${page.id}.jpg`));
      expect(bytes[0]).toBe(0xff);
      expect(bytes[1]).toBe(0xd8);
      expect(bytes.length).toBeGreaterThan(1000);
    }
  });
});
