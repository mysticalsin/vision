/**
 * One-off diagnosis of the committed GLM report. Does not change a threshold.
 *   node --import tsx scripts/ocr-benchmark/diagnose-hallucination.ts
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collapseOcrText } from '@vision/core';
import { pages } from './corpus.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const report = JSON.parse(
  readFileSync(join(root, 'specs/006-glm-ocr/benchmark/glm-report.json'), 'utf8'),
) as { pages: { id: string; hypothesis: string }[] };

function points(input: string): string[] {
  return [...collapseOcrText(input)];
}

function insertionsOf(
  reference: string,
  hypothesis: string,
): { spans: string[]; count: number; hyp: number } {
  const ref = points(reference);
  const hyp = points(hypothesis);
  const dist: number[][] = Array.from({ length: ref.length + 1 }, () =>
    Array(hyp.length + 1).fill(0),
  );
  for (let i = 1; i <= ref.length; i += 1) dist[i]![0] = i;
  for (let j = 1; j <= hyp.length; j += 1) dist[0]![j] = j;
  for (let i = 1; i <= ref.length; i += 1) {
    for (let j = 1; j <= hyp.length; j += 1) {
      const sub = (dist[i - 1]![j - 1] ?? 0) + (ref[i - 1] === hyp[j - 1] ? 0 : 1);
      dist[i]![j] = Math.min(sub, (dist[i - 1]![j] ?? 0) + 1, (dist[i]![j - 1] ?? 0) + 1);
    }
  }
  const spans: string[] = [];
  let current = '';
  let count = 0;
  let i = ref.length;
  let j = hyp.length;
  const flush = () => {
    if (current !== '') spans.push([...current].reverse().join(''));
    current = '';
  };
  while (i > 0 || j > 0) {
    if (
      i > 0 &&
      j > 0 &&
      (dist[i]![j] ?? 0) === (dist[i - 1]![j - 1] ?? 0) &&
      ref[i - 1] === hyp[j - 1]
    ) {
      flush();
      i -= 1;
      j -= 1;
    } else if (i > 0 && j > 0 && (dist[i]![j] ?? 0) === (dist[i - 1]![j - 1] ?? 0) + 1) {
      flush();
      i -= 1;
      j -= 1;
    } else if (j > 0 && (dist[i]![j] ?? 0) === (dist[i]![j - 1] ?? 0) + 1) {
      current += hyp[j - 1] ?? '';
      count += 1;
      j -= 1;
    } else {
      flush();
      i -= 1;
    }
  }
  flush();
  return { spans: spans.reverse(), count, hyp: hyp.length };
}

const byId = new Map(report.pages.map((page) => [page.id, page.hypothesis]));
const markup = /<\/?[a-zA-Z][^>]*>|&[a-z]+;|border="1"/;

type Row = {
  id: string;
  category: string;
  language: string;
  insertions: number;
  hyp: number;
  markupInsertions: number;
  spans: string[];
};

const rows: Row[] = [];
for (const page of pages) {
  const hypothesis = byId.get(page.id) ?? '';
  const found = insertionsOf(page.text, hypothesis);
  const markupInsertions = found.spans
    .filter((span) => markup.test(span))
    .reduce((sum, span) => sum + [...span].length, 0);
  rows.push({
    id: page.id,
    category: page.category,
    language: page.language,
    insertions: found.count,
    hyp: found.hyp,
    markupInsertions,
    spans: found.spans,
  });
}

function rate(group: Row[]): number {
  const ins = group.reduce((sum, row) => sum + row.insertions, 0);
  const hyp = group.reduce((sum, row) => sum + row.hyp, 0);
  return hyp === 0 ? 0 : ins / hyp;
}

const categories = [...new Set(pages.map((page) => page.category))];
const languages = [...new Set(pages.map((page) => page.language))];
console.log('category');
for (const category of categories) {
  const group = rows.filter((row) => row.category === category);
  const ins = group.reduce((sum, row) => sum + row.insertions, 0);
  const mark = group.reduce((sum, row) => sum + row.markupInsertions, 0);
  console.log(
    `${category}\tpages=${group.length}\trate=${rate(group).toFixed(4)}\tinsertions=${ins}\tmarkup=${mark}\tshare=${ins === 0 ? 0 : (mark / ins).toFixed(3)}`,
  );
}
console.log('language');
for (const language of languages) {
  const group = rows.filter((row) => row.language === language);
  console.log(`${language}\trate=${rate(group).toFixed(4)}`);
}
const totalIns = rows.reduce((sum, row) => sum + row.insertions, 0);
const totalMark = rows.reduce((sum, row) => sum + row.markupInsertions, 0);
const totalHyp = rows.reduce((sum, row) => sum + row.hyp, 0);
console.log(
  `overall rate=${(totalIns / totalHyp).toFixed(4)} markupShareOfInsertions=${(totalMark / totalIns).toFixed(4)}`,
);

const worst = rows
  .flatMap((row) =>
    row.spans.map((span) => ({
      id: row.id,
      category: row.category,
      span,
      length: [...span].length,
    })),
  )
  .sort((a, b) => b.length - a.length)
  .slice(0, 8);
console.log('worst spans');
for (const item of worst) {
  console.log(`--- ${item.id} ${item.category} len=${item.length}`);
  console.log(item.span);
}
