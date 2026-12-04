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

  it('links a paragraph that runs off the bottom of the page', () => {
    const first = textBlock('p1-b1', 1, 'The quay holds', [0, 900, 1000, 990]);
    const second = textBlock('p2-b1', 2, 'the regional boats', [0, 20, 1000, 120]);
    const merged = mergeContinuations([first, second]);
    expect(merged[0]?.continues).toBeUndefined();
    expect(merged[1]?.continues).toBe('p1-b1');
    expect(merged[1]?.text).toBe('the regional boats');
    expect(first.continues).toBeUndefined();
  });

  it('leaves a finished paragraph and a mid-page paragraph unlinked', () => {
    const finished = textBlock('p1-b1', 1, 'The quay holds.', [0, 900, 1000, 990]);
    const next = textBlock('p2-b1', 2, 'A new sentence', [0, 20, 1000, 120]);
    expect(mergeContinuations([finished, next])[1]?.continues).toBeUndefined();

    const middle = textBlock('p1-b1', 1, 'The quay holds', [0, 400, 1000, 500]);
    const alsoMiddle = textBlock('p2-b1', 2, 'the regional boats', [0, 400, 1000, 500]);
    expect(mergeContinuations([middle, alsoMiddle])[1]?.continues).toBeUndefined();
  });

  it('continues a table across a blank page and keeps the marker', () => {
    const header = ['A', 'B', 'C', 'D', 'E'].map((text) => [cell(text, true)]);
    const first = table('p1-b1', 1, [...header, [cell('Harbour')]]);
    first.bbox = [0, 900, 400, 980];
    const blank: Block = { id: 'p2-b1', page: 2, kind: 'text', text: '' };
    const second = table('p3-b1', 3, [...header, [cell('Quay')]]);
    second.bbox = [0, 10, 400, 80];
    const merged = mergeContinuations([first, blank, second]);
    expect(merged.map((block) => block.id)).toEqual(['p1-b1', 'p2-b1', 'p3-b1']);
    expect(merged[1]?.text).toBe('');
    expect(merged[0]?.continues).toBeUndefined();
    expect(merged[2]?.continues).toBe('p1-b1');
    expect(merged[2]?.cells).toEqual([[cell('Quay')]]);
  });

  it('links paragraphs around a footer and a running header', () => {
    const body = textBlock('p1-b1', 1, 'The quay holds');
    const footer: Block = { id: 'p1-b2', page: 1, kind: 'footer', text: '1' };
    const running: Block = { id: 'p2-b1', page: 2, kind: 'header', text: 'Harbour' };
    const rest = textBlock('p2-b2', 2, 'the regional boats');
    const merged = mergeContinuations([body, footer, running, rest]);
    expect(merged[1]?.continues).toBeUndefined();
    expect(merged[2]?.continues).toBeUndefined();
    expect(merged[3]?.continues).toBe('p1-b1');
  });

  it('keeps an explicit continuation on the same page', () => {
    const left = textBlock('p1-b1', 1, 'Left column');
    const right = textBlock('p1-b2', 1, 'right column');
    right.continues = 'p1-b1';
    const merged = mergeContinuations([left, right]);
    expect(merged[0]?.continues).toBeUndefined();
    expect(merged[1]?.continues).toBe('p1-b1');
    expect(merged[1]?.text).toBe('right column');
  });

  it('clamps a box into 0..1000 and a span into 1..50', () => {
    const block: Block = {
      id: 'p1-b1',
      page: 1,
      kind: 'table',
      text: '',
      bbox: [-20, 0.4, 1000.6, 4000],
      cells: [[{ text: 'A', header: true, colspan: 0, rowspan: 80 }]],
    };
    const merged = mergeContinuations([block]);
    expect(merged[0]?.bbox).toEqual([0, 0, 1000, 1000]);
    expect(merged[0]?.cells?.[0]?.[0]).toMatchObject({ colspan: 1, rowspan: 50 });
    expect(block.bbox).toEqual([-20, 0.4, 1000.6, 4000]);
    expect(block.cells?.[0]?.[0]?.colspan).toBe(0);
    expect(block.cells?.[0]?.[0]?.rowspan).toBe(80);
  });

  it('is idempotent and keeps every box and span inside its bounds', () => {
    let seed = 44;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    for (let sample = 0; sample < 40; sample += 1) {
      const blocks = randomBlocks(rnd);
      const snapshot = structuredClone(blocks);
      const once = mergeContinuations(blocks);
      const twice = mergeContinuations(once);
      expect(twice).toEqual(once);
      expect(blocks).toEqual(snapshot);
      expect(once.map((block) => block.id)).toEqual(blocks.map((block) => block.id));
      once.forEach((block, index) => {
        if (block.bbox) {
          expect(
            block.bbox.every((value) => Number.isInteger(value) && value >= 0 && value <= 1000),
          ).toBe(true);
        }
        for (const row of block.cells ?? []) {
          for (const item of row) {
            expect(Number.isInteger(item.colspan)).toBe(true);
            expect(Number.isInteger(item.rowspan)).toBe(true);
            expect(item.colspan).toBeGreaterThanOrEqual(1);
            expect(item.colspan).toBeLessThanOrEqual(50);
            expect(item.rowspan).toBeGreaterThanOrEqual(1);
            expect(item.rowspan).toBeLessThanOrEqual(50);
          }
        }
        if (block.continues !== undefined) {
          const target = once.findIndex((item) => item.id === block.continues);
          expect(target).toBeGreaterThanOrEqual(0);
          expect(target).toBeLessThan(index);
          expect(once[target]?.continues).toBeUndefined();
        }
        const original = snapshot[index];
        if (original && original.text.trim() === '' && (original.cells?.length ?? 0) === 0) {
          expect(block.text).toBe(original.text);
        }
      });
    }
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

  it('keeps a blank page marker between the pages around it', () => {
    const pages = [false, true, false].map((blank, index): ParsedDocument['pages'][number] => ({
      n: index + 1,
      source: 'native',
      blank,
      low: false,
      corrected: false,
    }));
    const markdown = toMarkdown({
      ...doc([
        { id: 'p1-b1', page: 1, kind: 'text', text: 'One' },
        { id: 'p3-b1', page: 3, kind: 'text', text: 'Three' },
      ]),
      pages,
    });
    expect(markdown).toBe('One\n\n\f\n\nThree');

    const onlyBlank = toMarkdown({
      ...doc([]),
      pages: [1, 2].map((n): ParsedDocument['pages'][number] => ({
        n,
        source: 'native',
        blank: true,
        low: false,
        corrected: false,
      })),
    });
    expect(onlyBlank).toBe('\f\n\n\f');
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

function textBlock(
  id: string,
  page: number,
  text: string,
  bbox?: readonly [number, number, number, number],
): Block {
  const block: Block = { id, page, kind: 'text', text };
  if (bbox) block.bbox = bbox;
  return block;
}

function randomBlocks(rnd: (n: number) => number): Block[] {
  const count = 1 + rnd(8);
  const blocks: Block[] = [];
  for (let index = 0; index < count; index += 1) {
    const page = 1 + rnd(4);
    const roll = rnd(6);
    const kind = roll === 0 ? 'table' : roll === 1 ? 'footer' : roll === 2 ? 'header' : 'text';
    const text = roll === 5 ? '' : `w${rnd(50)}${rnd(4) === 0 ? '.' : ''}`;
    const block: Block = { id: `b${index}`, page, kind, text };
    if (rnd(2) === 0) {
      block.bbox = [rnd(1400) - 200, rnd(1400) - 200, rnd(1400) - 200, rnd(1400) - 200];
    }
    if (kind === 'table') {
      const cols = 1 + rnd(3);
      const rows = 1 + rnd(3);
      block.cells = Array.from({ length: rows }, (_, row) =>
        Array.from({ length: cols }, (_, col) => ({
          text: `c${row}${col}`,
          header: row === 0,
          colspan: rnd(80),
          rowspan: rnd(80),
        })),
      );
      block.text = '';
    }
    const previous = blocks[rnd(index)]?.id;
    if (index > 0 && rnd(4) === 0 && previous !== undefined) block.continues = previous;
    blocks.push(block);
  }
  return blocks;
}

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
