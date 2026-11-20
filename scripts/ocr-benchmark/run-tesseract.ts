/**
 * Scores the committed corpus with Tesseract LSTM.
 * The language is the page's language. This is the recognition baseline, not a detector test.
 * Traineddata is the pinned naptha/tessdata set, checked by sha256.
 *
 *   node --import tsx scripts/ocr-benchmark/run-tesseract.ts
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createWorker, type Worker } from 'tesseract.js';
import { characterErrorRate, scorePages, type PageRead } from '@vision/core';
import { FONT_LIMIT, pages, TESS_LANGUAGE } from './corpus.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const OUT = join(ROOT, 'specs', '006-glm-ocr', 'benchmark');
const CACHE = join(ROOT, 'node_modules', '.cache', 'tessdata');

interface ManifestFile {
  name: string;
  size: number;
  sha256: string;
}

interface Manifest {
  source: { repo: string; commit: string; path: string };
  files: ManifestFile[];
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function languageFile(manifest: Manifest, code: string): Promise<void> {
  const name = `${code}.traineddata.gz`;
  const entry = manifest.files.find((file) => file.name === name);
  if (!entry) throw new Error(`tessdata manifest has no ${name}`);
  const dest = join(CACHE, name);
  try {
    const cached = await readFile(dest);
    if (cached.length === entry.size && sha256(cached) === entry.sha256) return;
  } catch {
    // A miss downloads the pinned file.
  }
  const url = `https://raw.githubusercontent.com/${manifest.source.repo}/${manifest.source.commit}/${manifest.source.path}/${name}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${name} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256) {
    throw new Error(`${name} does not match the tessdata manifest`);
  }
  await mkdir(CACHE, { recursive: true });
  await writeFile(dest, bytes);
}

async function recognise(
  worker: Worker,
  image: string,
): Promise<{ text: string; seconds: number }> {
  const started = performance.now();
  const result = await worker.recognize(image);
  return { text: result.data.text, seconds: (performance.now() - started) / 1000 };
}

async function main(): Promise<void> {
  const manifest = JSON.parse(
    await readFile(join(ROOT, 'scripts', 'tessdata.manifest.json'), 'utf8'),
  ) as Manifest;
  const codes = [...new Set(pages.map((page) => TESS_LANGUAGE[page.language]))];
  for (const code of codes) await languageFile(manifest, code);
  const reads: PageRead[] = [];
  const detail: {
    id: string;
    category: string;
    language: string;
    characterErrorRate: number;
    seconds: number;
    hypothesis: string;
  }[] = [];
  for (const code of codes) {
    const worker = await createWorker(code, 1, {
      langPath: CACHE,
      gzip: true,
      cacheMethod: 'none',
    });
    try {
      for (const page of pages.filter((item) => TESS_LANGUAGE[item.language] === code)) {
        const image = join(OUT, 'pages', `${page.id}.jpg`);
        const found = await recognise(worker, image);
        reads.push({ id: page.id, text: found.text, tableHtml: null, seconds: found.seconds });
        detail.push({
          id: page.id,
          category: page.category,
          language: page.language,
          characterErrorRate: characterErrorRate(page.text, found.text),
          seconds: found.seconds,
          hypothesis: found.text,
        });
        process.stdout.write(`${page.id} ${found.seconds.toFixed(1)}s\n`);
      }
    } finally {
      await worker.terminate();
    }
  }
  const report = scorePages(pages, reads);
  const body = {
    engine: 'tesseract',
    setup:
      'tesseract.js LSTM. The language is the page language, not a detector guess. Traineddata is naptha/tessdata 4.0.0_best_int at the manifest commit, gzip, sha256 checked.',
    fontLimit: FONT_LIMIT,
    substitution: null,
    report,
    pages: detail,
  };
  await writeFile(join(OUT, 'tesseract-baseline.json'), `${JSON.stringify(body, null, 2)}\n`);
  process.stdout.write(
    `cer ${report.characterErrorRate.toFixed(4)} teds ${report.tableTeds ?? 'n/a'} seconds/page ${report.secondsPerPage.toFixed(2)}\n`,
  );
}

const invoked =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invoked) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : 'tesseract benchmark failed'}\n`);
    process.exitCode = 1;
  });
}
