import { describe, expect, it } from 'vitest';
import {
  GLM_CER_MAX_LANGUAGE_DEFICIT,
  GLM_CER_MAX_RATIO_OF_TESSERACT,
  GLM_HALLUCINATED_CHAR_RATE_MAX,
  GLM_REPEAT_LOOPS_MAX,
  GLM_TABLE_TEDS_MARGIN,
  GLM_TABLE_TEDS_MIN,
  IDENTICAL_RUNS,
  characterErrorRate,
  evaluateThresholds,
  exactCellMatch,
  hallucinatedCharacterRate,
  repeatLoopCount,
  scorePages,
  stampRecall,
  tableMarkupToPlain,
  tableTeds,
} from './ocr-score.js';

describe('ocr text score', () => {
  it('collapses whitespace and composes characters before the distance', () => {
    expect(characterErrorRate('a  b', 'a b')).toBe(0);
    expect(characterErrorRate('e\u0301', '\u00e9')).toBe(0);
    expect(characterErrorRate('abcd', 'axcd')).toBeCloseTo(0.25);
  });

  it('counts an insertion as a hallucinated character', () => {
    expect(hallucinatedCharacterRate('abcd', 'abXYcd')).toBeCloseTo(2 / 6);
    expect(hallucinatedCharacterRate('abcd', '')).toBe(0);
  });

  it('counts one back-to-back repeat run', () => {
    expect(repeatLoopCount('abc abc abc abc')).toBe(1);
    expect(repeatLoopCount('The harbour note is filed.')).toBe(0);
  });

  it('scores a table by tree edit and by cell identity', () => {
    const table = {
      rows: [
        ['Lot', 'City'],
        ['1847', 'Ribeira'],
      ],
      merges: [],
    };
    const html =
      '<table><tr><td>Lot</td><td>City</td></tr><tr><td>1847</td><td>Ribeira</td></tr></table>';
    expect(tableTeds(table, html)).toBe(1);
    expect(exactCellMatch(table, html)).toBe(1);
    expect(
      exactCellMatch(
        table,
        '<table><tr><td>Lot</td><td>City</td></tr><tr><td>1847</td><td>Lisboa</td></tr></table>',
      ),
    ).toBe(0.75);
  });

  it('recalls a stamp only when the collapsed text contains it', () => {
    expect(stampRecall('VISTO 1847', 'Body VISTO  1847 end')).toBe(1);
    expect(stampRecall('VISTO 1847', 'Body only')).toBe(0);
    expect(stampRecall(null, 'Body')).toBeNull();
  });
});

describe('table plain text, not a gate', () => {
  it('drops html tags before a second character error rate', () => {
    const html =
      '<table border="1"><tr><td>Lot</td><td>City</td></tr><tr><td>1847</td><td>Ribeira</td></tr></table>';
    const truth = 'Lot\nCity\n1847\nRibeira';
    expect(characterErrorRate(truth, html)).toBeGreaterThan(0.5);
    expect(tableMarkupToPlain(html)).toBe('Lot\nCity\n1847\nRibeira');
    expect(characterErrorRate(truth, tableMarkupToPlain(html))).toBe(0);
  });

  it('reports that rate and per-category TEDS without changing the raw gate', () => {
    const page = {
      id: 'p28',
      category: 'table-simple' as const,
      language: 'es' as const,
      text: 'Lot\nCity\n1847\nRibeira',
      table: {
        rows: [
          ['Lot', 'City'],
          ['1847', 'Ribeira'],
        ],
        merges: [],
      },
      stamp: null,
    };
    const html =
      '<table border="1"><tr><td>Lot</td><td>City</td></tr><tr><td>1847</td><td>Ribeira</td></tr></table>';
    const report = scorePages([page], [{ id: 'p28', text: html, tableHtml: html, seconds: 1 }]);
    expect(report.characterErrorRate).toBeGreaterThan(0.5);
    expect(report.tablePlainTextCharacterErrorRate).toBe(0);
    expect(report.tableTedsByCategory).toEqual([{ name: 'table-simple', pages: 1, tableTeds: 1 }]);
    const verdict = evaluateThresholds(report, report, true);
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.join(' ')).toMatch(/character error rate/i);
  });

  it('adds an informational overall rate that uses plain table text and is not the gate', () => {
    const table = {
      id: 'p28',
      category: 'table-simple' as const,
      language: 'es' as const,
      text: 'Lot\nCity\n1847\nRibeira',
      table: {
        rows: [
          ['Lot', 'City'],
          ['1847', 'Ribeira'],
        ],
        merges: [],
      },
      stamp: null,
    };
    const prose = {
      id: 'p00',
      category: 'clean' as const,
      language: 'pt-BR' as const,
      text: 'alpha beta',
      table: null,
      stamp: null,
    };
    const html =
      '<table border="1"><tr><td>Lot</td><td>City</td></tr><tr><td>1847</td><td>Ribeira</td></tr></table>';
    const report = scorePages(
      [table, prose],
      [
        { id: 'p28', text: html, tableHtml: html, seconds: 1 },
        { id: 'p00', text: 'alpha beta', tableHtml: null, seconds: 1 },
      ],
    );
    expect(report.characterErrorRate).toBeGreaterThan(0);
    expect(report.informationalOverallCharacterErrorRate).toBe(0);
    const verdict = evaluateThresholds(report, report, true);
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.join(' ')).toMatch(/character error rate/i);
  });
});

describe('proposed thresholds', () => {
  it('keeps the owner-labelled constants', () => {
    expect(GLM_CER_MAX_RATIO_OF_TESSERACT).toBe(0.5);
    expect(GLM_CER_MAX_LANGUAGE_DEFICIT).toBe(0.005);
    expect(GLM_TABLE_TEDS_MIN).toBe(0.85);
    expect(GLM_TABLE_TEDS_MARGIN).toBe(0.2);
    expect(GLM_HALLUCINATED_CHAR_RATE_MAX).toBe(0.01);
    expect(GLM_REPEAT_LOOPS_MAX).toBe(0);
    expect(IDENTICAL_RUNS).toBe(50);
  });

  it('rejects a reader that only ties Tesseract', () => {
    const page = {
      id: 'p00',
      category: 'clean' as const,
      language: 'pt-BR' as const,
      text: 'A Nota Norte registra o lote 1847.',
      table: null,
      stamp: null,
    };
    const read = {
      id: 'p00',
      text: 'A Nota Norte registra o lote 9999.',
      tableHtml: null,
      seconds: 1,
    };
    const report = scorePages([page], [read]);
    const verdict = evaluateThresholds(report, report, true);
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.join(' ')).toMatch(/character error rate/i);
  });
});
