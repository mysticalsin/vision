/**
 * One page, after the language file is already loaded.
 * Baseline is the previous full-page read. Upgraded prepares the page, then
 * reads columns, tables, and a weak line again. The language file is the one
 * already selected. No extra pack is fetched.
 */

import { cropGray, grayscale, scaleImage } from './image';
import {
  MAX_PAGE_WORDS,
  assembleLayout,
  findRulingLines,
  groupWords,
  reconstructTable,
  retryPlan,
} from './layout';
import { notePipelineBytes, pipelineBytes, prepareGray } from './prepare';
import { ImageTooLargeError, decodeRgba, encodeGrayPng } from './raster';
import type { Gray, PlacedWord } from './types';

export interface OcrWord {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface OcrPageData {
  text: string;
  confidence: number;
  blocks: Array<{ paragraphs: Array<{ lines: Array<{ words: OcrWord[] }> }> }> | null;
}

export interface PageReader {
  recognize(
    image: Blob,
    options?: { rectangle?: { left: number; top: number; width: number; height: number } },
    output?: { text?: boolean; blocks?: boolean },
  ): Promise<{ data: OcrPageData }>;
  setParameters?(params: { tessedit_pageseg_mode: string }): Promise<unknown>;
  terminate?(): Promise<unknown>;
}

/** A page that does not finish is abandoned and the worker is replaced. */
export const PAGE_RECOGNIZE_TIMEOUT_MS = 20_000;

export class RecognizeTimeoutError extends Error {
  constructor() {
    super('That file took too long');
    this.name = 'RecognizeTimeoutError';
  }
}

export interface ReadPageOptions {
  timeoutMs?: number;
  recreate?: () => Promise<PageReader>;
}

export interface PageRead {
  text: string;
  confidence: number;
  table: boolean;
  steps: readonly string[];
  pipelineBytes: number;
}

async function withRecognizeTimeout<T>(
  reader: PageReader,
  work: Promise<T>,
  options: ReadPageOptions | undefined,
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? PAGE_RECOGNIZE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RecognizeTimeoutError()), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } catch (err) {
    if (!(err instanceof RecognizeTimeoutError)) throw err;
    await reader.terminate?.().catch(() => undefined);
    await options?.recreate?.().catch(() => undefined);
    throw err;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function wordsOf(page: OcrPageData): PlacedWord[] {
  const words: PlacedWord[] = [];
  for (const block of page.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        for (const word of line.words) {
          const text = word.text.trim();
          if (text === '') continue;
          words.push({
            text,
            confidence: word.confidence,
            x0: word.bbox.x0,
            y0: word.bbox.y0,
            x1: word.bbox.x1,
            y1: word.bbox.y1,
          });
        }
      }
    }
  }
  return words;
}

interface Prepared {
  blob: Blob;
  gray: Gray | null;
  passthrough: boolean;
  steps: readonly string[];
}

async function prepareBlob(blob: Blob): Promise<Prepared> {
  const rgba = await decodeRgba(blob);
  const gray = grayscale(rgba.data, rgba.width, rgba.height);
  // A short page is treated as 150 DPI. Ink already in the 14–20 px band is
  // scaled toward 300. A full page is not: that raster missed the latency budget.
  const longEdge = Math.max(rgba.width, rgba.height);
  const prepared = prepareGray(gray, longEdge < 1400 ? { sourceDpi: 150 } : undefined);
  if (prepared.passthrough) return { blob, gray, passthrough: true, steps: prepared.steps };
  return {
    blob: await encodeGrayPng(prepared.image),
    gray: prepared.image,
    passthrough: false,
    steps: prepared.steps,
  };
}

function composed(
  raw: string,
  words: PlacedWord[],
  prepared: Prepared,
): { text: string; table: boolean } {
  const gray = prepared.gray;
  if (!gray || words.length === 0 || words.length > MAX_PAGE_WORDS) return { text: raw, table: false };
  const rulings = findRulingLines(gray);
  if (rulings.capped) return { text: raw, table: false };
  const table = reconstructTable(words, rulings);
  if (table) return { text: table, table: true };
  const layout = assembleLayout(words, gray.width, gray.height);
  if (prepared.passthrough && layout.columns < 2 && !layout.dehyphenated) {
    return { text: raw, table: false };
  }
  return { text: layout.text, table: false };
}

async function retryWeakLines(
  reader: PageReader,
  gray: Gray,
  words: PlacedWord[],
  options: ReadPageOptions | undefined,
): Promise<{ text: string; confidence: number } | null> {
  if (!reader.setParameters) return null;
  const lines = groupWords(words, gray.width)
    .filter((line) => line.confidence < 80)
    .slice(0, 4);
  if (lines.length === 0) return null;
  let improved = false;
  const replaced = new Map<string, { text: string; confidence: number }>();
  for (const line of lines) {
    const plan = retryPlan({ confidence: line.confidence, attempt: 0, psm: 3 });
    if (!plan) continue;
    const scaled = scaleImage(cropGray(gray, line, 4), plan.scale);
    notePipelineBytes(scaled.data.byteLength);
    const blob = await encodeGrayPng(scaled);
    await reader.setParameters({ tessedit_pageseg_mode: String(plan.psm) });
    try {
      const result = await withRecognizeTimeout(
        reader,
        reader.recognize(blob, {}, { text: true }),
        options,
      );
      const confidence = clamp(result.data.confidence);
      const text = result.data.text.replace(/\s+/g, ' ').trim();
      if (text !== '' && confidence > line.confidence) {
        replaced.set(`${line.x0}:${line.y0}:${line.x1}:${line.y1}`, { text, confidence });
        improved = true;
      }
    } finally {
      await reader.setParameters({ tessedit_pageseg_mode: '3' });
    }
  }
  if (!improved) return null;
  const consumed = new Set<string>();
  const unique: PlacedWord[] = [];
  for (const word of words) {
    let taken = false;
    for (const line of lines) {
      const key = `${line.x0}:${line.y0}:${line.x1}:${line.y1}`;
      const hit = replaced.get(key);
      if (!hit) continue;
      const inside =
        word.x0 >= line.x0 - 1 &&
        word.x1 <= line.x1 + 1 &&
        word.y0 >= line.y0 - 1 &&
        word.y1 <= line.y1 + 1;
      if (!inside) continue;
      taken = true;
      if (!consumed.has(key)) {
        consumed.add(key);
        unique.push({
          text: hit.text,
          confidence: hit.confidence,
          x0: line.x0,
          y0: line.y0,
          x1: line.x1,
          y1: line.y1,
        });
      }
      break;
    }
    if (!taken) unique.push(word);
  }
  const layout = assembleLayout(unique, gray.width, gray.height);
  const confidence = unique.reduce((min, word) => Math.min(min, clamp(word.confidence)), 100);
  return { text: layout.text, confidence };
}

/** `baseline` is the full-page read from main. `upgraded` is the page pipeline. */
export async function readPage(
  reader: PageReader,
  blob: Blob,
  mode: 'baseline' | 'upgraded',
  options?: ReadPageOptions,
): Promise<PageRead> {
  if (reader.setParameters) {
    await reader.setParameters({ tessedit_pageseg_mode: '3' });
  }
  if (mode === 'baseline') {
    const result = await withRecognizeTimeout(
      reader,
      reader.recognize(blob, {}, { text: true }),
      options,
    );
    return {
      text: result.data.text.trim(),
      confidence: clamp(result.data.confidence),
      table: false,
      steps: [],
      pipelineBytes: 0,
    };
  }
  let prepared: Prepared;
  try {
    prepared = await prepareBlob(blob);
  } catch (err) {
    if (err instanceof ImageTooLargeError) throw err;
    prepared = { blob, gray: null, passthrough: true, steps: [] };
  }
  const result = await withRecognizeTimeout(
    reader,
    reader.recognize(prepared.blob, {}, { text: true, blocks: true }),
    options,
  );
  const words = wordsOf(result.data);
  const confidence = clamp(result.data.confidence);
  const page = composed(result.data.text.trim(), words, prepared);
  if (!page.table && prepared.gray && (prepared.steps.length > 0 || confidence < 80)) {
    const retried = await retryWeakLines(reader, prepared.gray, words, options).catch((err) => {
      if (err instanceof RecognizeTimeoutError) throw err;
      return null;
    });
    if (retried && retried.confidence > confidence) {
      return {
        text: retried.text,
        confidence: retried.confidence,
        table: page.table,
        steps: [...prepared.steps, 'retry'],
        pipelineBytes: pipelineBytes(),
      };
    }
  }
  return {
    text: page.text,
    confidence,
    table: page.table,
    steps: prepared.steps,
    pipelineBytes: pipelineBytes(),
  };
}
