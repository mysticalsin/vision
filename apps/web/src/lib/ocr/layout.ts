/**
 * Reading order, line repair, and table cells.
 * Unlimited-OCR emits layout blocks and its post-processor merges cross-page
 * tables, dropping at most five repeated header rows, with boxes on 0..1000.
 * This file reimplements those rules for Tesseract word boxes. No Python and
 * no model output is copied. See ./NOTICE.
 */

import type { LayoutPage, LayoutRegion, LineBox, PageText, PlacedWord } from './types';

export type { PageText };

const BOX = 1000;

/** Above this, reading order is skipped and the engine text is kept. */
export const MAX_PAGE_WORDS = 4_000;

export function clampBox(
  box: readonly [number, number, number, number],
): [number, number, number, number] {
  const clamp = (value: number) => {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(BOX, Math.round(value)));
  };
  return [clamp(box[0] ?? 0), clamp(box[1] ?? 0), clamp(box[2] ?? 0), clamp(box[3] ?? 0)];
}

function pageBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  width: number,
  height: number,
): [number, number, number, number] {
  const sx = width <= 0 ? 0 : BOX / width;
  const sy = height <= 0 ? 0 : BOX / height;
  return clampBox([x0 * sx, y0 * sy, x1 * sx, y1 * sy]);
}

function lineOf(words: readonly PlacedWord[]): LineBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let confidence = 100;
  const ordered = [...words].sort((a, b) => a.x0 - b.x0);
  for (const word of ordered) {
    if (word.x0 < x0) x0 = word.x0;
    if (word.y0 < y0) y0 = word.y0;
    if (word.x1 > x1) x1 = word.x1;
    if (word.y1 > y1) y1 = word.y1;
    if (word.confidence < confidence) confidence = word.confidence;
  }
  return {
    text: ordered.map((word) => word.text).join(' '),
    confidence,
    x0,
    y0,
    x1,
    y1,
  };
}

function splitOnGap(words: readonly PlacedWord[], width: number): PlacedWord[][] {
  const ordered = [...words].sort((a, b) => a.x0 - b.x0);
  const first = ordered[0];
  if (!first) return [];
  const gap = Number.isFinite(width) ? Math.max(8, width * 0.08) : Infinity;
  const groups: PlacedWord[][] = [[first]];
  for (let index = 1; index < ordered.length; index += 1) {
    const word = ordered[index];
    const prev = ordered[index - 1];
    const current = groups[groups.length - 1];
    if (!word || !prev || !current) continue;
    if (word.x0 - prev.x1 >= gap) groups.push([word]);
    else current.push(word);
  }
  return groups;
}

/** Words on one baseline become one line, left to right. A wide gap starts a new line. */
export function groupWords(words: readonly PlacedWord[], width = Infinity): LineBox[] {
  if (words.length > MAX_PAGE_WORDS) return [];
  const sorted = [...words].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const groups: { words: PlacedWord[]; top: number; bottom: number }[] = [];
  for (const word of sorted) {
    const height = Math.max(1, word.y1 - word.y0);
    const current = groups[groups.length - 1];
    if (!current) {
      groups.push({ words: [word], top: word.y0, bottom: word.y1 });
      continue;
    }
    const lineHeight = Math.max(1, current.bottom - current.top);
    const overlap = Math.min(word.y1, current.bottom) - Math.max(word.y0, current.top);
    if (overlap >= 0.5 * Math.min(height, lineHeight)) {
      current.words.push(word);
      if (word.y0 < current.top) current.top = word.y0;
      if (word.y1 > current.bottom) current.bottom = word.y1;
    } else {
      groups.push({ words: [word], top: word.y0, bottom: word.y1 });
    }
  }
  return groups.flatMap((group) => splitOnGap(group.words, width).map((part) => lineOf(part)));
}

/**
 * A line-end hyphen before a lowercase letter is a broken word.
 * Before an uppercase letter the hyphen stays and the line break goes.
 */
export function dehyphenateLines(lines: readonly string[]): { lines: string[]; changed: boolean } {
  const out: string[] = [];
  let changed = false;
  let index = 0;
  while (index < lines.length) {
    let current = lines[index] ?? '';
    while (current.endsWith('-') && index + 1 < lines.length) {
      const next = (lines[index + 1] ?? '').trimStart();
      const first = next[0] ?? '';
      if (!/[A-Za-z]/.test(first)) break;
      current = (first >= 'a' && first <= 'z' ? current.slice(0, -1) : current) + next;
      changed = true;
      index += 1;
    }
    out.push(current);
    index += 1;
  }
  return { lines: out, changed };
}

/** Join a wrapped line that continues in lowercase and does not end a sentence. */
export function mergeLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    const first = line[0] ?? '';
    if (prev !== undefined && !/[.!?]$/.test(prev) && first >= 'a' && first <= 'z') {
      out[out.length - 1] = `${prev} ${line}`;
    } else out.push(line);
  }
  return out;
}

function findGutter(words: readonly PlacedWord[], width: number): number | null {
  if (width < 20 || words.length < 2) return null;
  const covered = new Uint8Array(width);
  for (const word of words) {
    const start = Math.max(0, Math.floor(word.x0));
    const end = Math.min(width, Math.ceil(word.x1));
    for (let x = start; x < end; x += 1) covered[x] = 1;
  }
  const minGap = Math.max(8, Math.ceil(width * 0.08));
  const leftBound = width * 0.3;
  const rightBound = width * 0.7;
  let bestStart = -1;
  let bestLen = 0;
  let run = 0;
  let runStart = 0;
  for (let x = 0; x <= width; x += 1) {
    if (x < width && covered[x] === 0) {
      if (run === 0) runStart = x;
      run += 1;
    } else if (run > 0) {
      const center = runStart + run / 2;
      if (run >= minGap && run > bestLen && center >= leftBound && center <= rightBound) {
        bestLen = run;
        bestStart = runStart;
      }
      run = 0;
    }
  }
  if (bestStart < 0) return null;
  const gutter = bestStart + bestLen / 2;
  const left = words.some((word) => (word.x0 + word.x1) / 2 < gutter);
  const right = words.some((word) => (word.x0 + word.x1) / 2 >= gutter);
  return left && right ? gutter : null;
}

function spans(line: LineBox, width: number): boolean {
  return line.x1 - line.x0 >= width * 0.65;
}

/**
 * Headers, then the left column, then the right column, then footers.
 * One column stays top to bottom. Boxes are on the 0..1000 page.
 */
export function assembleLayout(
  words: readonly PlacedWord[],
  width: number,
  height: number,
): LayoutPage {
  if (words.length > MAX_PAGE_WORDS) {
    return { text: '', columns: 1, table: false, dehyphenated: false, regions: [], capped: true };
  }
  const lines = groupWords(
    words.filter((word) => word.text.trim() !== ''),
    width,
  );
  if (lines.length === 0) {
    return { text: '', columns: 1, table: false, dehyphenated: false, regions: [] };
  }
  const headers: LineBox[] = [];
  const footers: LineBox[] = [];
  const body: LineBox[] = [];
  for (const line of lines) {
    const mid = (line.y0 + line.y1) / 2;
    if (spans(line, width) && mid <= height * 0.18) headers.push(line);
    else if (spans(line, width) && mid >= height * 0.85) footers.push(line);
    else body.push(line);
  }
  const bodyWords = body
    .filter((line) => !spans(line, width))
    .flatMap((line) =>
      words.filter(
        (word) =>
          word.x0 >= line.x0 - 1 &&
          word.x1 <= line.x1 + 1 &&
          word.y0 >= line.y0 - 1 &&
          word.y1 <= line.y1 + 1,
      ),
    );
  const gutter = findGutter(bodyWords, width);
  const ordered: { line: LineBox; kind: LayoutRegion['kind'] }[] = [];
  for (const line of headers) ordered.push({ line, kind: 'header' });
  if (gutter === null) {
    for (const line of body) ordered.push({ line, kind: 'text' });
  } else {
    const left = body.filter((line) => (line.x0 + line.x1) / 2 < gutter);
    const right = body.filter((line) => (line.x0 + line.x1) / 2 >= gutter);
    for (const line of left) ordered.push({ line, kind: 'text' });
    for (const line of right) ordered.push({ line, kind: 'text' });
  }
  for (const line of footers) ordered.push({ line, kind: 'footer' });
  const repaired = dehyphenateLines(ordered.map((item) => item.line.text));
  const merged = mergeLines(repaired.lines);
  const regions: LayoutRegion[] = ordered.map((item) => ({
    kind: item.kind,
    box: pageBox(item.line.x0, item.line.y0, item.line.x1, item.line.y1, width, height),
  }));
  return {
    text: merged.join('\n'),
    columns: gutter === null ? 1 : 2,
    table: false,
    dehyphenated: repaired.changed,
    regions,
  };
}

export interface Rulings {
  readonly horizontal: readonly number[];
  readonly vertical: readonly number[];
  /** The page had more rules than a table is allowed to keep. Use the plain text. */
  readonly capped?: true;
}

const MAX_HORIZONTAL_RULES = 200;
const MAX_VERTICAL_RULES = 50;
const MAX_TABLE_CELLS = 5_000;
const MAX_TABLE_CHARS = 100_000;

function rulingCenters(
  length: number,
  dark: (index: number) => boolean,
  cap: number,
): { centers: number[]; capped: boolean } {
  const centers: number[] = [];
  let run = 0;
  let start = 0;
  for (let index = 0; index <= length; index += 1) {
    if (index < length && dark(index)) {
      if (run === 0) start = index;
      run += 1;
    } else if (run > 0) {
      centers.push(Math.round(start + (run - 1) / 2));
      if (centers.length > cap) return { centers: [], capped: true };
      run = 0;
    }
  }
  return { centers, capped: false };
}

/** Long dark rules. A text row is not dark enough to count. */
export function findRulingLines(src: { width: number; height: number; data: Uint8Array }): Rulings {
  const { width, height, data } = src;
  const darkAt = (x: number, y: number) => (data[y * width + x] ?? 255) < 80;
  const horizontal = rulingCenters(
    height,
    (y) => {
      let dark = 0;
      for (let x = 0; x < width; x += 1) if (darkAt(x, y)) dark += 1;
      return dark >= width * 0.6;
    },
    MAX_HORIZONTAL_RULES,
  );
  if (horizontal.capped) return { horizontal: [], vertical: [], capped: true };
  const vertical = rulingCenters(
    width,
    (x) => {
      let dark = 0;
      for (let y = 0; y < height; y += 1) if (darkAt(x, y)) dark += 1;
      return dark >= height * 0.6;
    },
    MAX_VERTICAL_RULES,
  );
  if (vertical.capped) return { horizontal: [], vertical: [], capped: true };
  return { horizontal: horizontal.centers, vertical: vertical.centers };
}

/** Cell text in row order. Null when the rules do not form a grid. */
export function reconstructTable(words: readonly PlacedWord[], rulings: Rulings): string | null {
  const horizontal = [...rulings.horizontal].sort((a, b) => a - b);
  const vertical = [...rulings.vertical].sort((a, b) => a - b);
  if (rulings.capped || horizontal.length < 2 || vertical.length < 2) return null;
  const rows = horizontal.length - 1;
  const cols = vertical.length - 1;
  if (rows * cols > MAX_TABLE_CELLS) return null;
  const cells: string[][] = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => ''),
  );
  let filled = 0;
  let written = 0;
  for (const word of words) {
    const cx = (word.x0 + word.x1) / 2;
    const cy = (word.y0 + word.y1) / 2;
    let row = -1;
    let col = -1;
    for (let index = 0; index < rows; index += 1) {
      const top = horizontal[index] ?? 0;
      const bottom = horizontal[index + 1] ?? 0;
      if (cy >= top && cy < bottom) row = index;
    }
    for (let index = 0; index < cols; index += 1) {
      const left = vertical[index] ?? 0;
      const right = vertical[index + 1] ?? 0;
      if (cx >= left && cx < right) col = index;
    }
    if (row < 0 || col < 0) continue;
    const rowCells = cells[row];
    if (!rowCells) continue;
    const previous = rowCells[col] ?? '';
    const cell = word.text
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .replace(/\n/g, '\\n')
      .replace(/`/g, '\\`');
    const next = previous === '' ? cell : `${previous} ${cell}`;
    written += next.length - previous.length;
    if (written > MAX_TABLE_CHARS) return null;
    rowCells[col] = next;
    if (previous === '') filled += 1;
  }
  if (filled < 2) return null;
  const text = cells.map((row) => row.join(' | ')).join('\n');
  if (text.length > MAX_TABLE_CHARS) return null;
  return text;
}

/** Drop up to five leading rows that repeat the previous page's table header. */
export function dropRepeatedHeader(previous: string, next: string, maxRows = 5): string {
  const prevRows = previous.split('\n');
  const nextRows = next.split('\n');
  const limit = Math.max(0, Math.min(5, maxRows));
  let skip = 0;
  while (
    skip < limit &&
    skip < prevRows.length &&
    skip < nextRows.length &&
    prevRows[skip] !== '' &&
    prevRows[skip] === nextRows[skip]
  ) {
    skip += 1;
  }
  return nextRows.slice(skip).join('\n');
}

/** Page blocks in order. Empty pages stay out of the string, as they do today. */
export function joinPages(pages: readonly PageText[]): string {
  const parts: string[] = [];
  for (const page of pages) {
    if (page.text.trim() === '') continue;
    const previous = parts[parts.length - 1];
    const text =
      page.table && previous !== undefined ? dropRepeatedHeader(previous, page.text) : page.text;
    if (text.trim() === '') continue;
    parts.push(text);
  }
  return parts.join('\n\n');
}

export interface RetryPlan {
  readonly psm: number;
  readonly scale: number;
}

/**
 * One more look at a weak region: a different page-segmentation mode and a
 * larger scale. A second attempt, or a page already at the review cutoff, stops.
 */
export function retryPlan(input: {
  confidence: number;
  attempt: number;
  psm: number;
}): RetryPlan | null {
  if (!Number.isFinite(input.confidence) || input.confidence < 0) return null;
  if (!Number.isFinite(input.attempt) || input.attempt < 0) return null;
  if (input.attempt >= 1 || input.confidence >= 80) return null;
  return { psm: input.psm === 6 ? 7 : 6, scale: input.confidence < 50 ? 2 : 1.5 };
}
