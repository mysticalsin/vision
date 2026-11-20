/**
 * Renders the corpus to JPEG. About 200 dpi is 1654 by 2339 pixels, A4.
 * Every page then gets seeded noise, a 2 to 5 degree skew, and JPEG compression.
 *
 *   node --import tsx scripts/ocr-benchmark/render.ts
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { cellsOf } from '@vision/core';
import { pages, type CorpusPage } from './corpus.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const OUT = join(ROOT, 'specs', '006-glm-ocr', 'benchmark');
const PAGE_W = 1654;
const PAGE_H = 2339;

function fontCss(file: string, family: string): string {
  const bytes = readFileSync(file).toString('base64');
  return `@font-face{font-family:${family};src:url(data:font/ttf;base64,${bytes}) format("truetype");}`;
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function tableMarkup(page: CorpusPage): string {
  const table = page.table;
  if (!table) return '';
  const plain = page.category === 'table-borderless' ? ' plain' : '';
  const byRow = new Map<number, ReturnType<typeof cellsOf>>();
  for (const cell of cellsOf(table)) {
    const list = byRow.get(cell.row) ?? [];
    list.push(cell);
    byRow.set(cell.row, list);
  }
  const rows = [...byRow.keys()]
    .sort((a, b) => a - b)
    .map((row) => {
      const cells = (byRow.get(row) ?? [])
        .sort((a, b) => a.col - b.col)
        .map((cell) => {
          const span = [
            cell.colspan > 1 ? ` colspan="${cell.colspan}"` : '',
            cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : '',
          ].join('');
          const tag = cell.row === 0 ? 'th' : 'td';
          return `<${tag}${span}>${escapeHtml(cell.text)}</${tag}>`;
        })
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  const title = page.text.split('\n')[0] ?? '';
  return `<p>${escapeHtml(title)}</p><table class="${plain.trim()}">${rows}</table>`;
}

function markup(page: CorpusPage): string {
  const klass = [page.category === 'handwriting' ? 'hand' : '', page.language === 'zh' ? 'zh' : '']
    .filter(Boolean)
    .join(' ');
  if (page.table) return tableMarkup(page);
  if (page.category === 'columns') {
    const blocks = page.text.split('\n');
    const leftTitle = blocks[0] ?? '';
    const left = blocks[1] ?? '';
    const rightTitle = blocks[2] ?? '';
    const right = blocks[3] ?? '';
    return `<div class="cols ${klass}"><section><h1>${escapeHtml(leftTitle)}</h1><p>${escapeHtml(left)}</p></section><section><h1>${escapeHtml(rightTitle)}</h1><p>${escapeHtml(right)}</p></section></div>`;
  }
  const lines = page.text.split('\n');
  const body = lines
    .filter((line) => page.stamp === null || line !== page.stamp)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');
  const stamp = page.stamp === null ? '' : `<div class="stamp">${escapeHtml(page.stamp)}</div>`;
  return `<div class="${klass}">${body}${stamp}</div>`;
}

function documentFor(page: CorpusPage, faces: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    ${faces}
    html,body{margin:0;background:#fff}
    #page{position:relative;width:${PAGE_W}px;height:${PAGE_H}px;box-sizing:border-box;padding:120px 110px;background:#fff;color:#161616;font-family:"Liberation Serif",serif;font-size:42px;line-height:1.45}
    h1{font-family:"Liberation Sans",sans-serif;font-size:52px;margin:0 0 24px}
    p{margin:0 0 22px}
    .cols{display:grid;grid-template-columns:1fr 1fr;gap:64px}
    table{border-collapse:collapse;width:100%;font-size:40px}
    td,th{border:2px solid #222;padding:14px 16px;text-align:left;font-weight:400}
    table.plain td,table.plain th{border:none;padding-left:0}
    .stamp{position:absolute;right:160px;top:130px;width:520px;height:200px;border:12px solid #9b1c1c;color:#9b1c1c;border-radius:50%;display:flex;align-items:center;justify-content:center;font-family:"Liberation Sans",sans-serif;font-weight:700;font-size:42px;transform:rotate(-18deg);background:rgba(255,255,255,.15)}
    .hand{font-family:"Patrick Hand",cursive;font-size:68px;line-height:1.35}
    .zh{font-family:"Noto Sans SC",sans-serif}
  </style></head><body><div id="page">${markup(page)}</div></body></html>`;
}

async function degrade(
  browserPage: import('@playwright/test').Page,
  png: Buffer,
  page: CorpusPage,
): Promise<Buffer> {
  const dataUrl = await browserPage.evaluate(
    (payload) =>
      (globalThis as { degradePage?: (value: typeof payload) => Promise<string> }).degradePage?.(
        payload,
      ),
    {
      bytes: png.toString('base64'),
      skew: page.skewDegrees,
      noise: page.noiseAmplitude,
      quality: page.jpegQuality,
      blur: page.blur,
      seed: Number(page.id.slice(1)) + 17,
    },
  );
  if (!dataUrl) throw new Error(`${page.id} did not encode`);
  const comma = dataUrl.indexOf(',');
  return Buffer.from(dataUrl.slice(comma + 1), 'base64');
}

async function main(): Promise<void> {
  const dir = join(OUT, 'pages');
  await mkdir(dir, { recursive: true });
  const faces = [
    fontCss(join(HERE, 'fonts', 'PatrickHand-Regular.ttf'), 'Patrick Hand'),
    fontCss(join(HERE, 'fonts', 'NotoSansSC-Subset.ttf'), 'Noto Sans SC'),
  ].join('\n');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: PAGE_W, height: PAGE_H },
      deviceScaleFactor: 1,
    });
    const view = await context.newPage();
    const only = process.env['OCR_PAGE'];
    for (const page of pages) {
      if (only && page.id !== only) continue;
      await view.setContent(documentFor(page, faces), { waitUntil: 'load' });
      await view.addScriptTag({ path: join(HERE, 'degrade.js') });
      await view.evaluate('document.fonts.ready');
      const png = await view.screenshot({ type: 'png' });
      const jpeg = await degrade(view, png, page);
      if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error(`${page.id} is not a jpeg`);
      await writeFile(join(dir, `${page.id}.jpg`), jpeg);
      process.stdout.write(`${page.id} ${jpeg.length}\n`);
    }
  } finally {
    await browser.close();
  }
  const truth = pages.map((page) => ({
    id: page.id,
    category: page.category,
    language: page.language,
    text: page.text,
    table: page.table,
    stamp: page.stamp,
    fontLimit: page.fontLimit,
    skewDegrees: page.skewDegrees,
    noiseAmplitude: page.noiseAmplitude,
    jpegQuality: page.jpegQuality,
    blur: page.blur,
  }));
  await writeFile(join(OUT, 'corpus.json'), `${JSON.stringify(truth, null, 2)}\n`);
}

const invoked =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invoked) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : 'render failed'}\n`);
    process.exitCode = 1;
  });
}
