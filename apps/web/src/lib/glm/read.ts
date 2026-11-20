import {
  GLM_PAGE_TIMEOUT_MS,
  GLM_WEIGHT_BYTES,
  glmPageLow,
  pageNeedsReview,
  type OcrEngineId,
} from '@vision/core';
import {
  prepareKnowledgeFile,
  recogniseDocument,
  scanBlobs,
  type PreparedFile,
  type ReviewedText,
} from '@/lib/knowledge-ocr';
import { glmDeviceReady } from './capability';
import { browserWeightCache, downloadWeights, removeWeights, weightsStored } from './weights';

export { GLM_WEIGHT_BYTES, pageNeedsReview, removeWeights, weightsStored };

export interface ReadPage {
  page: number;
  confidence?: number;
  script: string | null;
  language: string | null;
  engine: OcrEngineId;
  repeatLoops?: number;
  invented?: boolean;
  meanLogprob?: number | null;
}

export interface ReadReview extends Omit<ReviewedText, 'pages' | 'confidence'> {
  confidence: number | null;
  pages: ReadPage[];
}

export interface ReadHooks {
  onProgress: (ratio: number) => void;
  onPage?: (page: number, total: number) => void;
  requestConsent: (bytes: number) => Promise<boolean>;
  signal?: AbortSignal;
}

interface WorkerDone {
  type: 'done';
  index: number;
  text: string;
  repeatLoops: number;
  invented: boolean;
  meanLogprob: number | null;
}

interface WorkerFallback {
  type: 'fallback';
  index: number;
}

type WorkerReply = WorkerDone | WorkerFallback;

interface InstalledStub {
  text: string;
}

function installedStub(): InstalledStub | null {
  const value = (globalThis as { __visionGlmStub?: InstalledStub }).__visionGlmStub;
  if (!value || typeof value.text !== 'string') return null;
  return value;
}

function stampTesseract(reviewed: ReviewedText): ReadReview {
  return {
    ...reviewed,
    pages: reviewed.pages.map((page) => ({ ...page, engine: 'tesseract' as const })),
  };
}

async function tesseractFile(file: File, onProgress: (ratio: number) => void): Promise<ReadReview> {
  return stampTesseract(await recogniseDocument(file, onProgress));
}

async function tesseractBlob(blob: Blob): Promise<{ page: ReadPage; text: string }> {
  const file = new File([blob], 'page.png', { type: blob.type || 'image/png' });
  const reviewed = await recogniseDocument(file, () => undefined);
  const first = reviewed.pages[0];
  return {
    text: reviewed.text,
    page: {
      page: 1,
      confidence: first?.confidence ?? reviewed.confidence,
      script: reviewed.script,
      language: reviewed.language,
      engine: 'tesseract',
    },
  };
}

function workerFor(): Worker {
  return new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' });
}

async function readGlmPage(
  worker: Worker,
  index: number,
  blob: Blob,
  signal: AbortSignal,
): Promise<WorkerReply> {
  const buffer = await blob.arrayBuffer();
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ type: 'fallback', index }), GLM_PAGE_TIMEOUT_MS);
    const finish = (reply: WorkerReply) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      worker.removeEventListener('message', onMessage);
      resolve(reply);
    };
    const onAbort = () => finish({ type: 'fallback', index });
    const onMessage = (event: MessageEvent<WorkerReply>) => {
      if (event.data.index !== index) return;
      finish(event.data);
    };
    signal.addEventListener('abort', onAbort);
    worker.addEventListener('message', onMessage);
    worker.postMessage({ type: 'read', index, buffer }, [buffer]);
  });
}

async function readScans(blobs: Blob[], hooks: ReadHooks): Promise<ReadReview> {
  const signal = hooks.signal ?? new AbortController().signal;
  const stub = installedStub();
  if (stub) {
    hooks.onProgress(1);
    return {
      kind: 'review',
      text: stub.text,
      confidence: null,
      script: null,
      language: null,
      pages: blobs.map((_, index) => ({
        page: index + 1,
        engine: 'glm' as const,
        repeatLoops: 0,
        invented: false,
        meanLogprob: null,
        script: null,
        language: null,
      })),
    };
  }
  const worker = workerFor();
  const parts: string[] = [];
  const pages: ReadPage[] = [];
  try {
    for (let index = 0; index < blobs.length; index += 1) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      const blob = blobs[index];
      if (!blob) continue;
      hooks.onPage?.(index + 1, blobs.length);
      const reply = await readGlmPage(worker, index, blob, signal);
      if (reply.type === 'done' && !glmPageLow(reply)) {
        pages.push({
          page: index + 1,
          engine: 'glm',
          repeatLoops: reply.repeatLoops,
          invented: reply.invented,
          meanLogprob: reply.meanLogprob,
          script: null,
          language: null,
        });
        if (reply.text !== '') parts.push(reply.text);
      } else {
        const fallback = await tesseractBlob(blob);
        pages.push({ ...fallback.page, page: index + 1 });
        if (fallback.text !== '') parts.push(fallback.text);
      }
      hooks.onProgress((index + 1) / blobs.length);
    }
  } finally {
    worker.terminate();
  }
  const confidences = pages
    .map((page) => page.confidence)
    .filter((value): value is number => value !== undefined);
  return {
    kind: 'review',
    text: parts.join('\n\n'),
    confidence: confidences.length === 0 ? null : Math.min(...confidences),
    script: pages.find((page) => page.script)?.script ?? null,
    language: pages.find((page) => page.language)?.language ?? null,
    pages,
  };
}

/** Scans may use GLM after Allow. Everything else stays on the existing reader. */
export async function readKnowledgeFile(
  file: File,
  hooks: ReadHooks,
): Promise<PreparedFile | ReadReview> {
  const blobs = await scanBlobs(file);
  if (!blobs) return prepareKnowledgeFile(file, hooks.onProgress);
  if (hooks.signal?.aborted) throw new DOMException('aborted', 'AbortError');
  const stub = installedStub();
  const ready = stub ? true : await glmDeviceReady();
  if (!ready) return tesseractFile(file, hooks.onProgress);
  const stored = stub ? false : await weightsStored();
  if (!stored) {
    const allowed = await hooks.requestConsent(GLM_WEIGHT_BYTES);
    if (!allowed) return tesseractFile(file, hooks.onProgress);
    if (!stub) {
      try {
        await downloadWeights(fetch, await browserWeightCache());
      } catch {
        return tesseractFile(file, hooks.onProgress);
      }
    }
  }
  try {
    return await readScans(blobs, hooks);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return tesseractFile(file, hooks.onProgress);
  }
}

export async function rereadKnowledgeFile(file: File, hooks: ReadHooks): Promise<ReadReview> {
  const read = await readKnowledgeFile(file, hooks);
  if (read.kind === 'direct') return tesseractFile(file, hooks.onProgress);
  return {
    kind: 'review',
    text: read.text,
    confidence: read.confidence,
    script: read.script,
    language: read.language,
    pages: read.pages.map((page) => ({
      page: page.page,
      ...(page.confidence !== undefined ? { confidence: page.confidence } : {}),
      script: page.script,
      language: page.language,
      engine: 'engine' in page && page.engine ? page.engine : 'tesseract',
      ...('repeatLoops' in page && page.repeatLoops !== undefined
        ? { repeatLoops: page.repeatLoops }
        : {}),
      ...('invented' in page && page.invented !== undefined ? { invented: page.invented } : {}),
      ...('meanLogprob' in page && page.meanLogprob !== undefined
        ? { meanLogprob: page.meanLogprob }
        : {}),
    })),
  };
}
