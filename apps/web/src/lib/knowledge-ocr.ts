/**
 * Decides how a file becomes text before it is uploaded.
 * A text layer is used as-is. A scan or an image is read in this browser with Tesseract,
 * whose wasm and language files are served from /assets/tesseract. No model call.
 */

import { languageAfterDetection, textLayerUsable } from '@vision/core';
import JSZip from 'jszip';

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
}

export type PreparedFile = ReviewedText | DirectFile;

interface OcrEngine {
  recognize(image: Blob): Promise<{ data: { text: string; confidence: number } }>;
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

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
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

const MAX_FILE_BYTES = 25 * 1024 * 1024;

function missedLanguage(): never {
  throw new PrepareError('Language not detected');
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

async function detectScript(blob: Blob, createWorker: CreateWorker): Promise<string | null> {
  const osd = await createWorker(
    'osd',
    0,
    workerOptions(() => undefined, 'detect'),
  );
  try {
    const found = await osd.detect(blob);
    const script = found.data.script?.trim() ?? '';
    return script === '' ? null : script;
  } finally {
    await osd.terminate();
  }
}

async function recogniseBlobs(
  blobs: readonly Blob[],
  onProgress: (ratio: number, detail?: string) => void,
): Promise<ReviewedText> {
  onProgress(0, 'Recognising');
  const createWorker = await loadCreateWorker();
  const first = blobs[0];
  let detectedScript: string | null = null;
  if (first) {
    try {
      detectedScript = await detectScript(first, createWorker);
    } catch (err) {
      logUndetected(err);
      missedLanguage();
    }
  }
  const decision = languageAfterDetection({
    detected: detectedScript !== null,
    ...(detectedScript ? { script: detectedScript } : {}),
    text: '',
  });
  if (decision.undetected || decision.language === null) {
    logUndetected(new Error('undetected'));
    missedLanguage();
  }
  let worker: OcrEngine;
  try {
    worker = await createWorker(decision.language, 1, workerOptions(onProgress, 'read'));
  } catch (err) {
    logUndetected(err);
    missedLanguage();
  }
  try {
    const pages: OcrPage[] = [];
    const parts: string[] = [];
    const read = async (blob: Blob) => {
      const result = await worker.recognize(blob);
      return { text: result.data.text.trim(), confidence: clampConfidence(result.data.confidence) };
    };
    let language = decision.language;
    let start = 0;
    if (first) {
      onProgress(0, `Page 1 of ${blobs.length}`);
      const sample = await read(first);
      const refined = languageAfterDetection({
        detected: true,
        script: decision.script ?? '',
        text: sample.text,
      });
      if (refined.undetected || refined.language === null) {
        logUndetected(new Error('undetected'));
        missedLanguage();
      }
      language = refined.language;
      if (language !== decision.language) {
        try {
          await worker.reinitialize(language);
        } catch (err) {
          logUndetected(err);
          missedLanguage();
        }
      } else {
        pages.push({
          page: 1,
          confidence: sample.confidence,
          script: decision.script,
          language,
        });
        if (sample.text !== '') parts.push(sample.text);
        start = 1;
        onProgress(1 / blobs.length, `Page 1 of ${blobs.length}`);
      }
    }
    for (let index = start; index < blobs.length; index += 1) {
      const blob = blobs[index];
      if (!blob) continue;
      const detail = `Page ${index + 1} of ${blobs.length}`;
      onProgress(index / blobs.length, detail);
      const result = await read(blob);
      pages.push({
        page: index + 1,
        confidence: result.confidence,
        script: decision.script,
        language,
      });
      if (result.text !== '') parts.push(result.text);
      onProgress((index + 1) / blobs.length, detail);
    }
    const confidence =
      pages.length === 0 ? 0 : pages.reduce((min, page) => Math.min(min, page.confidence), 100);
    return {
      kind: 'review',
      text: parts.join('\n\n'),
      confidence,
      pages,
      script: decision.script,
      language,
    };
  } finally {
    await worker.terminate();
  }
}

async function pageImages(file: File): Promise<Blob[]> {
  const { getDocumentProxy, renderPageAsImage } = await import('unpdf');
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await getDocumentProxy(data.slice());
  const pageCount = doc.numPages;
  const closable = doc as { destroy?: () => Promise<void> };
  await closable.destroy?.().catch(() => undefined);
  if (pageCount > 200) throw new PrepareError('That file is too large');
  const blobs: Blob[] = [];
  for (let page = 1; page <= pageCount; page += 1) {
    const png = await renderPageAsImage(data.slice(), page, { width: 1400 });
    blobs.push(new Blob([png], { type: 'image/png' }));
  }
  return blobs;
}

async function pdfText(file: File): Promise<string | null> {
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const data = new Uint8Array(await file.arrayBuffer());
    const doc = await getDocumentProxy(data.slice());
    try {
      const extracted = await extractText(doc, { mergePages: true });
      return extracted.text;
    } finally {
      const closable = doc as { destroy?: () => Promise<void> };
      await closable.destroy?.().catch(() => undefined);
    }
  } catch {
    return null;
  }
}

function isOfficeFile(file: File): boolean {
  const ext = extension(file.name);
  return ext === 'docx' || ext === 'pptx';
}

async function officeReading(file: File): Promise<{ text: string; images: Blob[] }> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const images: Blob[] = [];
  const texts: string[] = [];
  for (const name of Object.keys(zip.files)) {
    const entry = zip.files[name];
    if (!entry || entry.dir) continue;
    if (/\/media\/.+\.(png|jpe?g)$/i.test(name)) {
      const data = await entry.async('uint8array');
      const type = /\.png$/i.test(name) ? 'image/png' : 'image/jpeg';
      const copy = new Uint8Array(data.byteLength);
      copy.set(data);
      images.push(new Blob([copy.buffer], { type }));
      continue;
    }
    if (/^word\/document\.xml$/.test(name) || /^ppt\/slides\/slide\d+\.xml$/.test(name)) {
      const xml = await entry.async('string');
      texts.push(xml.replace(/<[^>]+>/g, ' '));
    }
  }
  return { text: texts.join(' '), images };
}

/** Text layer first. Images, scans, and office files whose pictures are the text come back for review. */
export async function prepareKnowledgeFile(
  file: File,
  onProgress: (ratio: number, detail?: string) => void,
): Promise<PreparedFile> {
  if (file.size > MAX_FILE_BYTES) throw new PrepareError('That file is too large');
  if (isImageFile(file)) {
    try {
      return await recogniseBlobs([file], onProgress);
    } catch (err) {
      if (err instanceof PrepareError) throw err;
      throw new PrepareError('That file could not be read');
    }
  }
  if (isOfficeFile(file)) {
    let reading: { text: string; images: Blob[] };
    try {
      reading = await officeReading(file);
    } catch {
      throw new PrepareError('That file could not be read');
    }
    if (textLayerUsable(reading.text)) return { kind: 'direct' };
    if (reading.images.length === 0) throw new PrepareError('That file needs text');
    return recogniseBlobs(reading.images, onProgress);
  }
  if (!isPdfFile(file)) return { kind: 'direct' };
  const text = await pdfText(file);
  if (text !== null && textLayerUsable(text)) return { kind: 'direct' };
  return recogniseDocument(file, onProgress);
}

/** Used when the server finds no text layer after the browser thought the file was ready. */
export async function recogniseDocument(
  file: File,
  onProgress: (ratio: number, detail?: string) => void,
): Promise<ReviewedText> {
  try {
    if (isImageFile(file)) return await recogniseBlobs([file], onProgress);
    if (!isPdfFile(file)) throw new PrepareError('That file could not be read');
    const blobs = await pageImages(file);
    return await recogniseBlobs(blobs, onProgress);
  } catch (err) {
    if (err instanceof PrepareError) throw err;
    throw new PrepareError('That file could not be read');
  }
}
