/**
 * Decides how a file becomes text before it is uploaded.
 * A text layer is used as-is. A scan or an image is read in this browser with Tesseract,
 * whose wasm and language files are served from /assets/tesseract. No model call.
 */

import {
  IMAGE_TOO_LARGE,
  IMAGE_UNSUPPORTED,
  MAX_RASTER_BYTES,
  MAX_RASTER_PIXELS,
  guardRasterBytes,
  languageAfterDetection,
  renderedPagePixels,
  textLayerUsable,
} from '@vision/core';
import { joinPages, type PageText } from '@/lib/ocr/layout';
import { ImageTooLargeError, ImageTypeError } from '@/lib/ocr/raster';
import {
  RecognizeTimeoutError,
  readPage,
  type PageRead,
  type PageReader,
  type ReadPageOptions,
} from '@/lib/ocr/run';

export class PrepareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PrepareError';
  }
}

export interface OcrPage {
  page: number;
  confidence: number;
  script: string | null;
  language: string | null;
}

export interface ReviewedText {
  kind: 'review';
  text: string;
  confidence: number;
  pages: OcrPage[];
  script: string | null;
  language: string | null;
}

export interface DirectFile {
  kind: 'direct';
  /** Plain text or a PDF text layer. Null when the server has to read the bytes. */
  text: string | null;
}

export type PreparedFile = ReviewedText | DirectFile;

interface OcrEngine extends PageReader {
  detect(image: Blob): Promise<{ data: { script: string | null } }>;
  reinitialize(langs: string): Promise<unknown>;
  terminate(): Promise<unknown>;
}

interface WorkerOptions {
  workerPath: string;
  corePath: string;
  langPath: string;
  workerBlobURL: boolean;
  gzip: boolean;
  cacheMethod: string;
  /** Loads the core that still has the legacy engine. Script detection needs it. */
  legacyCore?: boolean;
  logger: (message: { status: string; progress: number }) => void;
}

type CreateWorker = (langs: string, oem: number, options: WorkerOptions) => Promise<OcrEngine>;

function extension(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

export function isPdfFile(file: File): boolean {
  return extension(file.name) === 'pdf' || file.type === 'application/pdf';
}

function isImageFile(file: File): boolean {
  const ext = extension(file.name);
  return (
    ext === 'png' ||
    ext === 'jpg' ||
    ext === 'jpeg' ||
    file.type === 'image/png' ||
    file.type === 'image/jpeg'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asset(path: string): string {
  return new URL(path, window.location.origin).href;
}

function workerOptions(
  onProgress: (ratio: number) => void,
  core: 'detect' | 'read',
): WorkerOptions {
  return {
    workerPath: asset('/assets/tesseract/worker.min.js'),
    corePath: asset(
      core === 'detect'
        ? '/assets/tesseract/tesseract-core.wasm.js'
        : '/assets/tesseract/tesseract-core-lstm.wasm.js',
    ),
    langPath: asset('/assets/tesseract'),
    workerBlobURL: false,
    gzip: true,
    cacheMethod: 'none',
    ...(core === 'detect' ? { legacyCore: true } : {}),
    logger: (message) => {
      if (message.status === 'recognizing text') onProgress(message.progress);
    },
  };
}

/** The error name only. The page image and the recognised text stay out of the log. */
function logUndetected(err: unknown): void {
  console.error(
    JSON.stringify({
      event: 'knowledge.language_not_detected',
      error: err instanceof Error ? err.name : 'undetected',
    }),
  );
}

function undetected(blobs: readonly Blob[]): ReviewedText {
  return {
    kind: 'review',
    text: '',
    confidence: 0,
    script: null,
    language: null,
    pages: blobs.map((_, index) => ({
      page: index + 1,
      confidence: 0,
      script: null,
      language: null,
    })),
  };
}

async function loadCreateWorker(): Promise<CreateWorker> {
  const loaded: unknown = await import('tesseract.js');
  if (isRecord(loaded) && typeof loaded['createWorker'] === 'function') {
    return loaded['createWorker'] as CreateWorker;
  }
  if (
    isRecord(loaded) &&
    isRecord(loaded['default']) &&
    typeof loaded['default']['createWorker'] === 'function'
  ) {
    return loaded['default']['createWorker'] as CreateWorker;
  }
  throw new PrepareError('That file could not be read');
}

const PAGE_DEADLINE_MS = 20_000;

function deadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RecognizeTimeoutError()), ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function gateBlob(blob: Blob): Promise<void> {
  if (blob.size > MAX_RASTER_BYTES) throw new PrepareError(IMAGE_TOO_LARGE);
  if (blob.size === 0) throw new PrepareError(IMAGE_UNSUPPORTED);
  const guard = guardRasterBytes(new Uint8Array(await blob.arrayBuffer()));
  if (!guard.ok) {
    throw new PrepareError(guard.reason === 'too-large' ? IMAGE_TOO_LARGE : IMAGE_UNSUPPORTED);
  }
}

async function detectScript(blob: Blob, createWorker: CreateWorker): Promise<string | null> {
  const osd = await createWorker(
    'osd',
    0,
    workerOptions(() => undefined, 'detect'),
  );
  try {
    const found = await deadline(osd.detect(blob), PAGE_DEADLINE_MS);
    const script = found.data.script?.trim() ?? '';
    return script === '' ? null : script;
  } finally {
    await osd.terminate();
  }
}

async function recogniseBlobs(
  blobs: readonly Blob[],
  onProgress: (ratio: number) => void,
): Promise<ReviewedText> {
  onProgress(0);
  for (const blob of blobs) await gateBlob(blob);
  const createWorker = await loadCreateWorker();
  const first = blobs[0];
  let detectedScript: string | null = null;
  if (first) {
    try {
      detectedScript = await detectScript(first, createWorker);
    } catch (err) {
      if (
        err instanceof PrepareError ||
        err instanceof RecognizeTimeoutError ||
        err instanceof ImageTooLargeError ||
        err instanceof ImageTypeError
      ) {
        throw err;
      }
      const message = err instanceof Error ? err.message : '';
      if (/few characters/i.test(message) || message === '') {
        throw new PrepareError('No text found');
      }
      logUndetected(err);
      throw new PrepareError('No text found');
    }
  }
  const decision = languageAfterDetection({
    detected: detectedScript !== null,
    ...(detectedScript ? { script: detectedScript } : {}),
    text: '',
  });
  if (!detectedScript) throw new PrepareError('No text found');
  if (decision.undetected || decision.language === null) {
    logUndetected(new Error('undetected'));
    return undetected(blobs);
  }
  let worker: OcrEngine;
  try {
    worker = await createWorker(decision.language, 1, workerOptions(onProgress, 'read'));
  } catch (err) {
    logUndetected(err);
    return undetected(blobs);
  }
  try {
    const pages: OcrPage[] = [];
    const pageTexts: PageText[] = [];
    let language = decision.language;
    const read = (blob: Blob) =>
      readPage(worker, blob, 'upgraded', {
        recreate: async () => {
          worker = await createWorker(language, 1, workerOptions(onProgress, 'read'));
          return worker;
        },
      });
    let start = 0;
    if (first) {
      const sample = await read(first);
      const refined = languageAfterDetection({
        detected: true,
        script: decision.script ?? '',
        text: sample.text,
      });
      if (refined.undetected || refined.language === null) {
        logUndetected(new Error('undetected'));
        return undetected(blobs);
      }
      language = refined.language;
      if (language !== decision.language) {
        try {
          await worker.reinitialize(language);
        } catch (err) {
          logUndetected(err);
          return undetected(blobs);
        }
      } else {
        pages.push({
          page: 1,
          confidence: sample.confidence,
          script: decision.script,
          language,
        });
        pageTexts.push({ text: sample.text, table: sample.table });
        start = 1;
      }
    }
    for (let index = start; index < blobs.length; index += 1) {
      const blob = blobs[index];
      if (!blob) continue;
      const result = await read(blob);
      pages.push({
        page: index + 1,
        confidence: result.confidence,
        script: decision.script,
        language,
      });
      pageTexts.push({ text: result.text, table: result.table });
      onProgress((index + 1) / blobs.length);
    }
    const confidence =
      pages.length === 0 ? 0 : pages.reduce((min, page) => Math.min(min, page.confidence), 100);
    const text = joinPages(pageTexts);
    if (text.trim() === '') throw new PrepareError('No text found');
    return {
      kind: 'review',
      text,
      confidence,
      pages,
      script: decision.script,
      language,
    };
  } finally {
    await worker.terminate();
  }
}

const RENDER_WIDTH = 1400;

function pdfPrepareError(err: unknown): PrepareError {
  if (err instanceof PrepareError) return err;
  const name = err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : '';
  if (name === 'PasswordException' || /password/i.test(message)) {
    return new PrepareError('That PDF needs a password');
  }
  return new PrepareError('That PDF could not be read');
}

async function pageImages(file: File): Promise<Blob[]> {
  const { getDocumentProxy, renderPageAsImage } = await import('unpdf');
  const data = new Uint8Array(await file.arrayBuffer());
  let doc: {
    numPages: number;
    getPage: (page: number) => Promise<{
      getViewport: (options: { scale: number }) => { width: number; height: number };
    }>;
    destroy?: () => Promise<void>;
  };
  try {
    doc = await getDocumentProxy(data.slice());
  } catch (err) {
    throw pdfPrepareError(err);
  }
  const pageCount = doc.numPages;
  if (pageCount > 200) {
    await doc.destroy?.().catch(() => undefined);
    throw new PrepareError(IMAGE_TOO_LARGE);
  }
  const blobs: Blob[] = [];
  try {
    for (let page = 1; page <= pageCount; page += 1) {
      const view = (await doc.getPage(page)).getViewport({ scale: 1 });
      if (renderedPagePixels(view.width, view.height, RENDER_WIDTH) > MAX_RASTER_PIXELS) {
        throw new PrepareError(IMAGE_TOO_LARGE);
      }
      const png = await renderPageAsImage(data.slice(), page, { width: RENDER_WIDTH });
      // unpdf 2.2 returns a Uint8Array, which may be a view. Copy it so the blob is those
      // bytes and the part is a Uint8Array<ArrayBuffer>, which Blob accepts.
      blobs.push(new Blob([png.slice()], { type: 'image/png' }));
    }
  } catch (err) {
    throw pdfPrepareError(err);
  } finally {
    await doc.destroy?.().catch(() => undefined);
  }
  return blobs;
}

async function pdfText(file: File): Promise<string> {
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const data = new Uint8Array(await file.arrayBuffer());
    const doc = await getDocumentProxy(data.slice());
    try {
      const extracted = await extractText(doc, { mergePages: true });
      return Array.isArray(extracted.text) ? extracted.text.join('\n') : extracted.text;
    } finally {
      const closable = doc as { destroy?: () => Promise<void> };
      await closable.destroy?.().catch(() => undefined);
    }
  } catch (err) {
    throw pdfPrepareError(err);
  }
}

function isPlainText(file: File): boolean {
  const name = file.name.toLowerCase();
  return (
    file.type === 'text/plain' ||
    file.type === 'text/markdown' ||
    name.endsWith('.txt') ||
    name.endsWith('.md')
  );
}

/** Text layer first. Images, and PDF pages without one, come back for review. */
export async function prepareKnowledgeFile(
  file: File,
  onProgress: (ratio: number) => void,
): Promise<PreparedFile> {
  if (isImageFile(file)) {
    try {
      return await recogniseBlobs([file], onProgress);
    } catch (err) {
      throw prepareFailure(err);
    }
  }
  if (!isPdfFile(file)) {
    return { kind: 'direct', text: isPlainText(file) ? await file.text() : null };
  }
  const text = await pdfText(file);
  if (textLayerUsable(text)) return { kind: 'direct', text };
  return recogniseDocument(file, onProgress);
}

/** English worker for the recognition check. Same assets and cache policy as a scan. */
export async function openEnglishWorker(): Promise<OcrEngine> {
  const createWorker = await loadCreateWorker();
  return createWorker(
    'eng',
    1,
    workerOptions(() => undefined, 'read'),
  );
}

/** One image, either the previous full-page read or the page pipeline. */
export function recogniseBenchBlob(
  blob: Blob,
  mode: 'baseline' | 'upgraded',
  worker: OcrEngine,
  options?: ReadPageOptions,
): Promise<PageRead> {
  return readPage(worker, blob, mode, options);
}

/** Raster pages of a textless PDF, at the same width a scan uses. */
export function renderPdfPages(file: File): Promise<Blob[]> {
  return pageImages(file);
}

/** Used when the server finds no text layer after the browser thought the file was ready. */
export async function recogniseDocument(
  file: File,
  onProgress: (ratio: number) => void,
): Promise<ReviewedText> {
  try {
    if (isImageFile(file)) return await recogniseBlobs([file], onProgress);
    if (!isPdfFile(file)) throw new PrepareError('That file could not be read');
    const blobs = await pageImages(file);
    return await recogniseBlobs(blobs, onProgress);
  } catch (err) {
    throw prepareFailure(err);
  }
}

function prepareFailure(err: unknown): never {
  if (err instanceof PrepareError) throw err;
  if (
    err instanceof ImageTooLargeError ||
    err instanceof ImageTypeError ||
    err instanceof RecognizeTimeoutError
  ) {
    throw new PrepareError(err.message);
  }
  throw new PrepareError('That file could not be read');
}
