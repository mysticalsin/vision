import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const reportPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'specs',
  '006-glm-ocr',
  'benchmark',
  'tesseract-baseline.json',
);

describe('tesseract baseline', () => {
  it('records 60 pages and does not claim a GLM run', () => {
    const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
      engine: string;
      substitution: string | null;
      pages: unknown[];
      report: { pages: number };
    };
    expect(report.engine).toBe('tesseract');
    expect(report.substitution).toBeNull();
    expect(report.pages).toHaveLength(60);
    expect(report.report.pages).toBe(60);
  });
});
