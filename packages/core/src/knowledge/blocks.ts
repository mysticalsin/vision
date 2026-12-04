/**
 * Cross-page continuation and Markdown for a parsed document.
 *
 * The step follows the design of Baidu Unlimited-OCR (MIT): group a cross-page
 * paragraph or table with union-find, drop a repeated table header of at most
 * five rows, keep a blank-page marker, and clamp a box to 0..1000. The
 * implementation below is original and does not include upstream source.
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
import { clampBBox, clampSpan, type Block, type ParsedDocument, type TableCell } from './parsed.js';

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

const EDGE_TOP = 150;
const EDGE_BOTTOM = 850;
const CHROME = new Set<Block['kind']>(['header', 'footer', 'page_number']);

function normalizeBlock(block: Block): Block {
  const next = copyBlock(block);
  if (block.bbox) next.bbox = clampBBox(block.bbox);
  if (next.cells) {
    next.cells = next.cells.map((row) =>
      row.map((item) => ({
        ...item,
        colspan: clampSpan(item.colspan),
        rowspan: clampSpan(item.rowspan),
      })),
    );
  }
  return next;
}

function isBlankMarker(block: Block): boolean {
  return block.text.trim() === '' && (block.cells?.length ?? 0) === 0;
}

function isContent(block: Block): boolean {
  return !isBlankMarker(block) && !CHROME.has(block.kind);
}

function ended(text: string): boolean {
  const trimmed = text.trim();
  const last = trimmed[trimmed.length - 1];
  return last === undefined || '.!?。'.includes(last);
}

function columnCount(block: Block): number {
  return (block.cells ?? []).reduce((max, row) => Math.max(max, row.length), 0);
}

function atBottom(block: Block): boolean {
  return block.bbox === undefined || block.bbox[3] >= EDGE_BOTTOM;
}

function atTop(block: Block): boolean {
  return block.bbox === undefined || block.bbox[1] <= EDGE_TOP;
}

/** A paragraph that has not ended, or a table of the same width, across a page boundary. */
function canContinue(prev: Block, next: Block): boolean {
  if (prev.page >= next.page) return false;
  if (!atBottom(prev) || !atTop(next)) return false;
  if (prev.kind === 'text' && next.kind === 'text') {
    return prev.text.trim() !== '' && next.text.trim() !== '' && !ended(prev.text);
  }
  if (prev.kind === 'table' && next.kind === 'table') {
    const width = columnCount(prev);
    return width > 0 && width === columnCount(next);
  }
  return false;
}

/** Pairs the last content block on a page with the first on the next page that has content. */
function inferredPairs(blocks: readonly Block[]): Array<[string, string]> {
  const pages = new Map<number, Block[]>();
  for (const block of blocks) {
    const list = pages.get(block.page) ?? [];
    list.push(block);
    pages.set(block.page, list);
  }
  const numbers = [...pages.keys()].sort((left, right) => left - right);
  const pairs: Array<[string, string]> = [];
  for (let index = 0; index < numbers.length; index += 1) {
    const page = numbers[index];
    if (page === undefined) continue;
    const last = [...(pages.get(page) ?? [])].reverse().find(isContent);
    if (!last) continue;
    for (let nextIndex = index + 1; nextIndex < numbers.length; nextIndex += 1) {
      const nextPage = numbers[nextIndex];
      if (nextPage === undefined) continue;
      const first = (pages.get(nextPage) ?? []).find(isContent);
      if (!first) continue;
      if (canContinue(last, first)) pairs.push([last.id, first.id]);
      break;
    }
  }
  return pairs;
}

/**
 * Groups an explicit `continues` link and a cross-page paragraph or table.
 * A later table loses a repeated header of at most five rows. Every block
 * after the first in a group points `continues` at that first block. Blank
 * markers stay, and every box and span is clamped.
 */
export function mergeContinuations(blocks: readonly Block[]): Block[] {
  const normalized = blocks.map(normalizeBlock);
  const ids = new Set(normalized.map((block) => block.id));
  const parent = new Map<string, string>();
  for (const block of normalized) parent.set(block.id, block.id);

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

  for (const block of normalized) {
    if (block.continues !== undefined && ids.has(block.continues)) union(block.continues, block.id);
  }
  for (const [earlier, later] of inferredPairs(normalized)) union(earlier, later);

  const groups = new Map<string, Block[]>();
  for (const block of normalized) {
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
      const next = copyBlock(block); // already normalized; copy so a later pass can trim cells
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

  return normalized.map((block) => rewritten.get(block.id) ?? block);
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

function renderBlock(block: Block, levels: Map<Block, number>): string | null {
  if (block.kind === 'table' && block.cells && block.cells.length > 0) {
    return tableMarkdown(block.cells);
  }
  const level = levels.get(block);
  if (level !== undefined) {
    return `${'#'.repeat(level)} ${escapeMarkdownText(block.text)}`.trimEnd();
  }
  if (block.text === '') return null;
  return escapeMarkdownText(block.text);
}

/**
 * HTML and markdown controls in text and table cells are escaped.
 * A table is a GFM pipe table. Headings are clamped to 1..6 with one root.
 * A blank page stays as a form feed so the pages after it keep their place.
 */
export function toMarkdown(doc: Omit<ParsedDocument, 'markdown'>): string {
  const levels = headingLevels(doc.blocks);
  if (!doc.pages.some((page) => page.blank)) {
    const parts: string[] = [];
    for (const block of doc.blocks) {
      const text = renderBlock(block, levels);
      if (text !== null) parts.push(text);
    }
    return parts.join('\n\n');
  }

  const pieces: { page: number; order: number; text: string }[] = [];
  let order = 0;
  for (const page of doc.pages) {
    if (page.blank) pieces.push({ page: page.n, order, text: '\f' });
    order += 1;
  }
  for (const block of doc.blocks) {
    const text = renderBlock(block, levels);
    if (text !== null) pieces.push({ page: block.page, order, text });
    order += 1;
  }
  pieces.sort((left, right) => left.page - right.page || left.order - right.order);
  return pieces.map((piece) => piece.text).join('\n\n');
}
