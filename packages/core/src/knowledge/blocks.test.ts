import { describe, expect, it } from 'vitest';
import { mergeContinuations, toMarkdown } from './blocks.js';
import type { Block, ParsedDocument, TableCell } from './parsed.js';

function cell(text: string, header = false): TableCell {
  return { text, header, colspan: 1, rowspan: 1 };
}

function table(id: string, page: number, rows: TableCell[][], continues?: string): Block {
  const block: Block = { id, page, kind: 'table', text: '', cells: rows };
  if (continues !== undefined) block.continues = continues;
  return block;
}

function doc(blocks: Block[]): Omit<ParsedDocument, 'markdown'> {
  return {
    schema: 1,
    parser: { id: 'text', version: '1' },
    mediaType: 'text/plain',
    sha256: 'abc',
    bytes: 1,
    pages: [{ n: 1, source: 'native', blank: false, low: false, corrected: false }],
    blocks,
    images: [],
    warnings: [],
  };
}

describe('mergeContinuations', () => {
  it('drops a repeated header of at most five rows and points continues at the group root', () => {
    const header = [cell('Name', true), cell('Qty', true)];
    const first = table('p1-b1', 1, [header, [cell('Harbour'), cell('1')]]);
    const second = table('p2-b1', 2, [header, [cell('Quay'), cell('2')]], 'p1-b1');
    const third = table('p3-b1', 3, [header, [cell('Pier'), cell('3')]], 'p2-b1');
    const merged = mergeContinuations([first, second, third]);

    expect(merged[0]?.cells).toEqual([header, [cell('Harbour'), cell('1')]]);
    expect(merged[0]?.continues).toBeUndefined();
    expect(merged[1]?.cells).toEqual([[cell('Quay'), cell('2')]]);
    expect(merged[1]?.continues).toBe('p1-b1');
    expect(merged[2]?.cells).toEqual([[cell('Pier'), cell('3')]]);
    expect(merged[2]?.continues).toBe('p1-b1');
  });

  it('keeps a repeated header longer than five rows', () => {
    const headers = ['A', 'B', 'C', 'D', 'E', 'F'].map((text) => [cell(text, true)]);
    const first = table('p1-b1', 1, [...headers, [cell('Harbour')]]);
    const second = table('p2-b1', 2, [...headers, [cell('Quay')]], 'p1-b1');
    const merged = mergeContinuations([first, second]);
    expect(merged[1]?.cells).toEqual([...headers, [cell('Quay')]]);
    expect(merged[1]?.continues).toBe('p1-b1');
  });
});

describe('toMarkdown', () => {
  it('escapes a script tag in a text block', () => {
    const markdown = toMarkdown(
      doc([
        {
          id: 'p1-b1',
          page: 1,
          kind: 'text',
          text: '<script>alert(1)</script>',
        },
      ]),
    );
    expect(markdown).toBe('&lt;script&gt;alert\\(1\\)&lt;/script&gt;');
    expect(markdown).not.toContain('<script>');
  });

  it('renders a table as a pipe table and escapes html in the cells', () => {
    const markdown = toMarkdown(
      doc([
        table('p1-b1', 1, [
          [cell('<td>Name</td>', true), cell('<th>Qty</th>', true)],
          [cell('<td>Harbour</td>'), cell('2')],
        ]),
      ]),
    );
    expect(markdown).toContain('|');
    expect(markdown).toContain('---');
    expect(markdown).toContain('&lt;td&gt;Name&lt;/td&gt;');
    expect(markdown).toContain('&lt;td&gt;Harbour&lt;/td&gt;');
    expect(markdown).not.toContain('<td>');
    expect(markdown).not.toContain('<th>');
  });

  it('neutralizes link syntax, schemes, backticks and the other markdown controls', () => {
    const markdown = toMarkdown(
      doc([
        {
          id: 'p1-b1',
          page: 1,
          kind: 'text',
          text: 'click [a](javascript:alert(1))',
        },
      ]),
    );
    expect(markdown).toBe('click \\[a\\]\\(javascript\\:alert\\(1\\)\\)');

    const image = toMarkdown(
      doc([
        {
          id: 'p1-b1',
          page: 1,
          kind: 'text',
          text: '![x](data:text/html,hi)',
        },
      ]),
    );
    expect(image).toBe('\\!\\[x\\]\\(data\\:text/html,hi\\)');

    const code = toMarkdown(doc([{ id: 'p1-b1', page: 1, kind: 'text', text: 'use `code`' }]));
    expect(code).toBe('use \\`code\\`');

    const controls = toMarkdown(doc([{ id: 'p1-b1', page: 1, kind: 'text', text: '*_#+-.{|}~' }]));
    expect(controls).toBe('\\*\\_\\#\\+\\-\\.\\{\\|\\}\\~');

    const broken = toMarkdown(
      doc([
        {
          id: 'p1-b1',
          page: 1,
          kind: 'text',
          text: 'java\nscript:alert(1) and DATA :text/plain,x',
        },
      ]),
    );
    expect(broken.toLowerCase()).not.toMatch(/j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/);
    expect(broken.toLowerCase()).not.toMatch(/d\s*a\s*t\s*a\s*:/);
    expect(broken).toContain('javascript\\:');
    expect(broken).toContain('data\\:');
  });

  it('renders a pipe table whose cells escape pipes, controls and schemes', () => {
    const markdown = toMarkdown(
      doc([table('p1-b1', 1, [[cell('a|b'), cell('javascript:alert(1)')]])]),
    );
    expect(markdown).toBe('| a\\|b | javascript\\:alert\\(1\\) |\n| --- | --- |');
  });

  it('clamps a heading to 1..6 and makes the first heading the only root', () => {
    expect(toMarkdown(doc([title('h0', 0, 'Zero')]))).toBe('# Zero');
    expect(toMarkdown(doc([title('h9', 9, 'Nine')]))).toBe('###### Nine');
    expect(toMarkdown(doc([title('hn', Number.NaN, 'Bad')]))).toBe('# Bad');
    expect(toMarkdown(doc([{ id: 'bare', page: 1, kind: 'title', text: 'Hello' }]))).toBe(
      '# Hello',
    );
    expect(toMarkdown(doc([title('a', 2, 'A'), title('b', 1, 'B'), title('c', 1, 'C')]))).toBe(
      '## A\n\n### B\n\n### C',
    );
    expect(toMarkdown(doc([title('a', 1, 'A'), title('b', 1, 'B')]))).toBe('# A\n\n## B');
    expect(toMarkdown(doc([title('a', 9, 'A'), title('b', 8, 'B')]))).toBe('##### A\n\n###### B');
    expect(toMarkdown(doc([title('a', 1, 'A'), title('b', 3, 'B')]))).toBe('# A\n\n### B');
  });

  it('keeps a single heading root for every clamped outline', () => {
    let seed = 4;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    for (let i = 0; i < 30; i += 1) {
      const count = 1 + rnd(6);
      const blocks = Array.from({ length: count }, (_, index) =>
        title(`h${i}-${index}`, rnd(10) - 1, `H${index}`),
      );
      const levels = outlineLevels(toMarkdown(doc(blocks)));
      expect(levels).toHaveLength(count);
      expect(singleRoot(levels)).toBe(true);
    }
  });
});

function title(id: string, level: number, text: string): Block {
  // The cast lets a test pass 0, 9, or NaN. The renderer has to clamp those.
  return { id, page: 1, kind: 'title', level: level as 1, text };
}

function outlineLevels(markdown: string): number[] {
  return markdown
    .split('\n')
    .map((line) => /^(#{1,6}) /.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => match[1]?.length ?? 0);
}

function singleRoot(levels: number[]): boolean {
  if (levels.length === 0) return true;
  const root = levels[0];
  if (root === undefined || root < 1 || root > 6) return false;
  return (
    levels.every((level) => level >= 1 && level <= 6) &&
    levels.filter((level) => level === root).length === 1 &&
    levels.slice(1).every((level) => level > root)
  );
}
