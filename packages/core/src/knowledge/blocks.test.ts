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
    expect(markdown).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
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
});
