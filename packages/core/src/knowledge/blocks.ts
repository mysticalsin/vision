/**
 * Cross-page continuation and Markdown for a parsed document.
 *
 * The step follows the design of Baidu Unlimited-OCR (MIT): group continued
 * blocks, and drop a repeated table header of at most five rows from a later
 * fragment. The implementation below is original and does not include upstream
 * source.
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
import type { Block, ParsedDocument, TableCell } from './parsed.js';

const MAX_HEADER_ROWS = 5;

function copyBlock(block: Block): Block {
  const next: Block = { ...block };
  if (block.cells) next.cells = block.cells.map((row) => row.map((cell) => ({ ...cell })));
  return next;
}

function sameCell(left: TableCell, right: TableCell | undefined): boolean {
  if (!right) return false;
  return (
    left.text === right.text &&
    left.header === right.header &&
    left.colspan === right.colspan &&
    left.rowspan === right.rowspan
  );
}

function sameRows(left: readonly TableCell[][], right: readonly (readonly TableCell[])[]): boolean {
  return left.every((row, index) => {
    const other = right[index];
    if (!other || other.length !== row.length) return false;
    return row.every((cell, cellIndex) => sameCell(cell, other[cellIndex]));
  });
}

/** Leading header rows, only when there are between one and five of them. */
function tableHeader(block: Block): TableCell[][] | null {
  if (block.kind !== 'table' || !block.cells) return null;
  const rows: TableCell[][] = [];
  for (const row of block.cells) {
    if (row.length === 0 || !row.every((cell) => cell.header)) break;
    rows.push(row);
  }
  if (rows.length === 0 || rows.length > MAX_HEADER_ROWS) return null;
  return rows;
}

/**
 * Groups blocks that name each other with `continues`. A later table loses a
 * repeated header of at most five rows. Every block after the first in a group
 * points `continues` at that first block.
 */
export function mergeContinuations(blocks: readonly Block[]): Block[] {
  const ids = new Set(blocks.map((block) => block.id));
  const parent = new Map<string, string>();
  for (const block of blocks) parent.set(block.id, block.id);

  const find = (id: string): string => {
    let at = id;
    const seen: string[] = [];
    while (parent.get(at) !== at) {
      seen.push(at);
      const next = parent.get(at);
      if (next === undefined) break;
      at = next;
    }
    for (const item of seen) parent.set(item, at);
    return at;
  };

  const union = (left: string, right: string): void => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent.set(b, a);
  };

  for (const block of blocks) {
    if (block.continues !== undefined && ids.has(block.continues)) union(block.continues, block.id);
  }

  const groups = new Map<string, Block[]>();
  for (const block of blocks) {
    const root = find(block.id);
    const list = groups.get(root);
    if (list) list.push(block);
    else groups.set(root, [block]);
  }

  const rewritten = new Map<string, Block>();
  for (const group of groups.values()) {
    const head = group[0];
    if (!head) continue;
    const header = tableHeader(head);
    for (let index = 0; index < group.length; index += 1) {
      const block = group[index];
      if (!block) continue;
      const next = copyBlock(block);
      if (index === 0) {
        delete next.continues;
      } else {
        next.continues = head.id;
        if (
          header &&
          next.kind === 'table' &&
          next.cells &&
          next.cells.length >= header.length &&
          sameRows(header, next.cells)
        ) {
          next.cells = next.cells.slice(header.length);
        }
      }
      rewritten.set(block.id, next);
    }
  }

  return blocks.map((block) => rewritten.get(block.id) ?? copyBlock(block));
}

const MARKDOWN_CONTROL = new Set([
  '\\',
  '`',
  '*',
  '_',
  '{',
  '}',
  '[',
  ']',
  '(',
  ')',
  '#',
  '+',
  '-',
  '.',
  '!',
  '|',
  '~',
]);

/** HTML first, then markdown controls, then `javascript:` and `data:` schemes. */
function escapeMarkdownText(text: string): string {
  let out = '';
  for (const char of text) {
    if (char === '&') out += '&amp;';
    else if (char === '<') out += '&lt;';
    else if (char === '>') out += '&gt;';
    else if (MARKDOWN_CONTROL.has(char)) out += `\\${char}`;
    else out += char;
  }
  return out
    .replace(/j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t\s*:/gi, 'javascript\\:')
    .replace(/d\s*a\s*t\s*a\s*:/gi, 'data\\:');
}

function escapeCell(text: string): string {
  return escapeMarkdownText(text).replace(/\r?\n/g, ' ');
}

function clampHeading(level: number | undefined): number {
  if (level === undefined || !Number.isFinite(level)) return 1;
  const rounded = Math.round(level);
  if (rounded < 1) return 1;
  if (rounded > 6) return 6;
  return rounded;
}

function isHeading(block: Block): boolean {
  return block.kind === 'title' || block.kind === 'header';
}

/**
 * The first heading is the only root. A missing or non-finite level is 1.
 * Every later heading is strictly deeper, and every level stays in 1..6.
 */
function headingLevels(blocks: readonly Block[]): Map<Block, number> {
  const headings = blocks.filter(isHeading);
  const levels = headings.map((block) => clampHeading(block.level));
  if (levels.length > 0) {
    let root = levels[0] ?? 1;
    for (let index = 1; index < levels.length; index += 1) {
      let level = levels[index] ?? 1;
      if (level <= root) {
        if (root >= 6) {
          root = 5;
          levels[0] = 5;
        }
        level = Math.min(6, root + 1);
      }
      levels[index] = level;
    }
  }
  const planned = new Map<Block, number>();
  headings.forEach((block, index) => {
    const level = levels[index];
    if (level !== undefined) planned.set(block, level);
  });
  return planned;
}

function tableMarkdown(rows: readonly (readonly TableCell[])[]): string {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const render = (row: readonly TableCell[] | undefined): string => {
    const cells = Array.from({ length: width }, (_, index) => escapeCell(row?.[index]?.text ?? ''));
    return `| ${cells.join(' | ')} |`;
  };
  const rule = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`;
  const [head, ...body] = rows;
  return [render(head), rule, ...body.map((row) => render(row))].join('\n');
}

/**
 * HTML and markdown controls in text and table cells are escaped.
 * A table is a GFM pipe table. Headings are clamped to 1..6 with one root.
 */
export function toMarkdown(doc: Omit<ParsedDocument, 'markdown'>): string {
  const levels = headingLevels(doc.blocks);
  const parts: string[] = [];
  for (const block of doc.blocks) {
    if (block.kind === 'table' && block.cells && block.cells.length > 0) {
      parts.push(tableMarkdown(block.cells));
      continue;
    }
    const level = levels.get(block);
    if (level !== undefined) {
      parts.push(`${'#'.repeat(level)} ${escapeMarkdownText(block.text)}`.trimEnd());
      continue;
    }
    if (block.text === '') continue;
    parts.push(escapeMarkdownText(block.text));
  }
  return parts.join('\n\n');
}
