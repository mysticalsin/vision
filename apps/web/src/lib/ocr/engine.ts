/**
 * The engine the upload state machine can call.
 * Tesseract is the default. GLM runs only after the benchmark gate, WebGPU,
 * and Allow. A failed read returns Tesseract and says why.
 */
import {
  GLM_OCR_REVISION,
  OCR_ENGINE_FLAG,
  OCR_MAX_PAGES,
  TESSERACT_VERSION,
  TRANSFORMERS_VERSION,
  glmBeatsTesseract,
  imageExceedsOcrLimits,
  sha256HexBytes,
  toOcrDocument,
  type OcrBenchmarkScores,
  type ParsedDocument,
} from '@vision/core';
import { loadOcrModels, OcrModelRefused } from './loader';
import { OCR_MODEL_FILES, type OcrModelFile } from './manifest';

export interface OcrPageInput {
  bytes: Uint8Array;
  mediaType: 'image/png' | 'image/jpeg';
}

export type OcrProgress =
  | { phase: 'download'; loaded: number; total: number }
  | { phase: 'read'; page: number; pages: number };

export interface OcrInferResult {
  text: string;
  tokens: string[];
  confidence: number | null;
}

export interface OcrReaderSession {
  read(page: OcrPageInput): Promise<OcrInferResult>;
  dispose(): Promise<void>;
}

export interface OcrEngineOptions {
  allowed: boolean;
  origin?: string;
  webgpu?: boolean;
  flag?: 'tesseract' | 'glm';
  benchmark?: OcrBenchmarkScores | null;
  signal?: AbortSignal;
  onProgress?: (progress: OcrProgress) => void;
  files?: readonly OcrModelFile[];
  fetchImpl?: typeof fetch;
  infer?: (page: OcrPageInput, models: ReadonlyMap<string, Uint8Array>) => Promise<OcrInferResult>;
  loadReader?: () => Promise<OcrReaderSession>;
  recogniseTesseract?: (
    pages: readonly OcrPageInput[],
    signal: AbortSignal,
  ) => Promise<{ text: string; confidence: number }[]>;
}

export type OcrEngineResult =
  | { status: 'needs-allow'; totalBytes: number }
  | { status: 'cancelled' }
  | { status: 'done'; document: ParsedDocument }
  | { status: 'fallback'; reason: string; document: ParsedDocument };

const CANNOT_RUN = 'This browser cannot run the in-app reader.';
const CHECKSUM = 'A model file did not match its checksum.';
const FAILED = 'The in-app reader failed.';
const TOO_LARGE = 'A page is too large to read.';
const TOO_MANY = 'There are too many pages to read.';

export interface EngineReview {
  kind: 'review';
  text: string;
  confidence: number;
  script: string | null;
  language: string | null;
  pages: { page: number; confidence: number; script: string | null; language: string | null }[];
}

/** The shape the knowledge review already stores. A score under 80 stays low there. */
export function toReviewedText(document: ParsedDocument): EngineReview {
  const pages = document.pages.map((page) => ({
    page: page.n,
    confidence: page.confidence ?? 0,
    script: null,
    language: null,
  }));
  const confidence =
    pages.length === 0 ? 0 : pages.reduce((min, page) => Math.min(min, page.confidence), 100);
  return {
    kind: 'review',
    text: document.markdown,
    confidence,
    script: null,
    language: null,
    pages,
  };
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function tesseractDocument(
  pages: readonly OcrPageInput[],
  recognise: OcrEngineOptions['recogniseTesseract'],
  signal: AbortSignal,
): Promise<ParsedDocument> {
  const recognised = recognise ? await recognise(pages, signal) : [];
  const reads = pages.map((page, index) => {
    const found = recognised[index];
    const text = found?.text ?? '';
    return {
      text,
      tokens: text.split(/\s+/).filter((token) => token !== ''),
      confidence: found?.confidence ?? 0,
    };
  });
  const bytes = concatBytes(pages.map((page) => page.bytes));
  return toOcrDocument({
    id: 'ocr-tesseract',
    version: TESSERACT_VERSION,
    engine: { name: 'tesseract', revision: TESSERACT_VERSION },
    mediaType: pages[0]?.mediaType ?? 'image/png',
    sha256: await sha256HexBytes(bytes),
    bytes: bytes.byteLength,
    pages: reads,
  });
}

/** True when this browser can compile the q4f16 reader. */
export async function detectWebGpu(): Promise<boolean> {
  const gpu = globalThis.navigator?.gpu;
  if (!gpu?.requestAdapter) return false;
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return false;
    return adapter.features.has('shader-f16');
  } catch {
    return false;
  }
}

async function defaultReader(
  models: ReadonlyMap<string, Uint8Array>,
  origin: string,
  signal: AbortSignal,
): Promise<OcrReaderSession> {
  const { openOcrReader } = await import('./worker');
  const reader = await openOcrReader({ models, origin, signal });
  return {
    read: (page) =>
      reader.read({
        page: page.bytes,
        mediaType: page.mediaType,
        models,
        origin,
        signal,
      }),
    dispose: () => reader.dispose(),
  };
}

/**
 * Reads page images. The state machine passes `allowed` after the person
 * clicks Allow. Until then a GLM read does not fetch.
 */
export async function runOcrEngine(
  pages: readonly OcrPageInput[],
  options: OcrEngineOptions,
): Promise<OcrEngineResult> {
  const signal = options.signal ?? new AbortController().signal;
  const flag = options.flag ?? OCR_ENGINE_FLAG;
  const benchmark = options.benchmark ?? null;
  const webgpu = options.webgpu ?? (await detectWebGpu());
  const wantsGlm = flag === 'glm' && benchmark !== null && glmBeatsTesseract(benchmark);
  if (!wantsGlm) {
    return {
      status: 'done',
      document: await tesseractDocument(pages, options.recogniseTesseract, signal),
    };
  }
  if (!webgpu) {
    return {
      status: 'fallback',
      reason: CANNOT_RUN,
      document: await tesseractDocument(pages, options.recogniseTesseract, signal),
    };
  }
  if (signal.aborted) return { status: 'cancelled' };
  const files = options.files ?? OCR_MODEL_FILES;
  if (!options.allowed) {
    return { status: 'needs-allow', totalBytes: files.reduce((sum, file) => sum + file.bytes, 0) };
  }
  if (pages.length > OCR_MAX_PAGES) {
    return {
      status: 'fallback',
      reason: TOO_MANY,
      document: await tesseractDocument(pages, options.recogniseTesseract, signal),
    };
  }
  if (pages.some((page) => imageExceedsOcrLimits(page.bytes))) {
    return {
      status: 'fallback',
      reason: TOO_LARGE,
      document: await tesseractDocument(pages, options.recogniseTesseract, signal),
    };
  }
  const origin = options.origin ?? globalThis.location?.origin ?? '';
  try {
    const models = await loadOcrModels({
      allowed: true,
      origin,
      files,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      signal,
      onProgress: (progress) => options.onProgress?.({ phase: 'download', ...progress }),
    });
    const reads = [];
    const injected = options.infer;
    const reader = options.loadReader
      ? await options.loadReader()
      : injected
        ? {
            read: (page: OcrPageInput) => injected(page, models),
            dispose: async () => undefined,
          }
        : await defaultReader(models, origin, signal);
    try {
      for (let index = 0; index < pages.length; index += 1) {
        if (signal.aborted) return { status: 'cancelled' };
        const page = pages[index];
        if (!page) continue;
        options.onProgress?.({ phase: 'read', page: index + 1, pages: pages.length });
        reads.push(await reader.read(page));
      }
    } finally {
      try {
        await reader.dispose();
      } catch {
        // A finished read is kept even if release fails.
      }
    }
    const bytes = concatBytes(pages.map((page) => page.bytes));
    return {
      status: 'done',
      document: toOcrDocument({
        id: 'ocr-glm',
        version: TRANSFORMERS_VERSION,
        engine: { name: 'glm-ocr', revision: GLM_OCR_REVISION },
        mediaType: pages[0]?.mediaType ?? 'image/png',
        sha256: await sha256HexBytes(bytes),
        bytes: bytes.byteLength,
        pages: reads,
      }),
    };
  } catch (err) {
    if (err instanceof OcrModelRefused && err.reason === 'cancelled')
      return { status: 'cancelled' };
    const reason = err instanceof OcrModelRefused && err.reason === 'checksum' ? CHECKSUM : FAILED;
    return {
      status: 'fallback',
      reason,
      document: await tesseractDocument(pages, options.recogniseTesseract, signal),
    };
  }
}

/**
 * Page blobs in, review text out. Used when the flag selects GLM.
 * The fallback is the Tesseract path that already ships.
 */
export async function readBlobsWithEngine(
  blobs: readonly Blob[],
  onProgress: (ratio: number) => void,
  fallback: (blobs: readonly Blob[], onProgress: (ratio: number) => void) => Promise<EngineReview>,
  options: { allowed?: boolean; signal?: AbortSignal } = {},
): Promise<EngineReview> {
  const pages: OcrPageInput[] = [];
  for (const blob of blobs) {
    const mediaType = blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    pages.push({ bytes: new Uint8Array(await blob.arrayBuffer()), mediaType });
  }
  const result = await runOcrEngine(pages, {
    allowed: options.allowed ?? false,
    webgpu: await detectWebGpu(),
    ...(options.signal ? { signal: options.signal } : {}),
    onProgress: (event) => {
      if (event.phase === 'read') onProgress(event.page / event.pages);
    },
    recogniseTesseract: async () => {
      const reviewed = await fallback(blobs, onProgress);
      const pages =
        reviewed.pages.length > 0 ? reviewed.pages : [{ confidence: reviewed.confidence }];
      return pages.map((page, index) => ({
        text: index === 0 ? reviewed.text : '',
        confidence: page.confidence,
      }));
    },
  });
  if (result.status === 'needs-allow') {
    throw new Error('Allow the reader download to continue.');
  }
  if (result.status === 'cancelled') throw new Error('The read was cancelled.');
  if (result.status === 'fallback' || result.status === 'done')
    return toReviewedText(result.document);
  return fallback(blobs, onProgress);
}
