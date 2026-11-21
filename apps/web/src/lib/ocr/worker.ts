/**
 * Inference boundary. A unit test injects `infer` and never loads the weights.
 * The real read imports transformers.js only after Allow, and only from memory
 * that this origin already checked.
 */
import { OCR_PAGE_TOKEN_CAP } from '@vision/core';
import { loadOcrModels, verifiedModelFetch } from './loader';
import { GLM_OCR_REVISION, type OcrModelFile } from './manifest';
import { configureOnnxWasm } from './ort';

const MODEL_ID = 'onnx-community/GLM-OCR-ONNX';
const PROMPT = 'Text Recognition:';

export interface OcrWorkerLoad {
  type: 'load';
  allowed: boolean;
  origin: string;
  files?: readonly OcrModelFile[];
}

export interface OcrWorkerRead {
  type: 'read';
  page: Uint8Array | ArrayBuffer;
  mediaType: 'image/png' | 'image/jpeg';
}

export type OcrWorkerRequest = OcrWorkerLoad | OcrWorkerRead;

export type OcrWorkerResponse =
  | { type: 'needs-allow' }
  | { type: 'loaded' }
  | { type: 'page'; text: string; tokens: string[]; confidence: number | null }
  | { type: 'error'; message: string };

export interface OcrInferInput {
  page: Uint8Array;
  mediaType: 'image/png' | 'image/jpeg';
  models: ReadonlyMap<string, Uint8Array>;
  origin: string;
  signal?: AbortSignal;
}

export interface OcrWorkerSessionOptions {
  fetchImpl?: typeof fetch;
  infer?: (input: OcrInferInput) => Promise<{
    text: string;
    tokens: string[];
    confidence: number | null;
  }>;
}

function pageBytes(page: Uint8Array | ArrayBuffer): Uint8Array {
  return page instanceof Uint8Array ? page : new Uint8Array(page);
}

/** The state machine can post load and read messages here. */
export function createOcrWorkerSession(options: OcrWorkerSessionOptions = {}) {
  let models: Map<string, Uint8Array> | null = null;
  let origin = '';
  return {
    async handle(message: OcrWorkerRequest): Promise<OcrWorkerResponse> {
      if (message.type === 'load') {
        if (!message.allowed) return { type: 'needs-allow' };
        origin = message.origin;
        models = await loadOcrModels({
          allowed: true,
          origin: message.origin,
          files: message.files ?? [],
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        });
        return { type: 'loaded' };
      }
      if (!models) return { type: 'error', message: 'The in-app reader is not loaded.' };
      try {
        const input: OcrInferInput = {
          page: pageBytes(message.page),
          mediaType: message.mediaType,
          models,
          origin,
        };
        const inferred = options.infer ? await options.infer(input) : await inferOcrPage(input);
        return {
          type: 'page',
          text: inferred.text,
          tokens: inferred.tokens,
          confidence: inferred.confidence,
        };
      } catch (err) {
        const text = err instanceof Error ? err.message : 'The in-app reader failed.';
        return { type: 'error', message: text === '' ? 'The in-app reader failed.' : text };
      }
    },
  };
}

interface GeneratedTensor {
  dims: readonly number[];
  slice(...slices: readonly (number | ReadonlyArray<number | null> | null)[]): GeneratedTensor;
}

function asTensor(value: unknown): GeneratedTensor | null {
  if (!value || typeof value !== 'object') return null;
  if ('slice' in value && 'dims' in value) return value as GeneratedTensor;
  if ('sequences' in value) return asTensor((value as { sequences?: unknown }).sequences);
  return null;
}

/**
 * Runs one page. Called only after the bytes are in memory. Confidence is null:
 * this model does not return a 0–100 score, so the page stays low.
 */
export async function inferOcrPage(input: OcrInferInput): Promise<{
  text: string;
  tokens: string[];
  confidence: number | null;
}> {
  if (input.signal?.aborted) throw new Error('cancelled');
  const { env, AutoProcessor, AutoModelForImageTextToText, RawImage } =
    await import('@huggingface/transformers');
  const origin = input.origin.replace(/\/$/, '');
  env.allowRemoteModels = true;
  env.allowLocalModels = false;
  env.useBrowserCache = false;
  env.useFS = false;
  env.useFSCache = false;
  env.useWasmCache = false;
  env.remoteHost = origin;
  env.remotePathTemplate = 'models/{model}/{revision}/';
  configureOnnxWasm(env, origin);
  const serve = verifiedModelFetch(input.models, origin);
  env.fetch = (url, init) => serve(url, init as RequestInit | undefined);
  const processor = await AutoProcessor.from_pretrained(MODEL_ID, { revision: GLM_OCR_REVISION });
  const model = await AutoModelForImageTextToText.from_pretrained(MODEL_ID, {
    revision: GLM_OCR_REVISION,
    dtype: 'q4f16',
    device: 'webgpu',
  });
  const page = new ArrayBuffer(input.page.byteLength);
  new Uint8Array(page).set(input.page);
  const image = await RawImage.fromBlob(new Blob([page], { type: input.mediaType }));
  const prompt = processor.apply_chat_template(
    [
      {
        role: 'user',
        content: [
          { type: 'image', image },
          { type: 'text', text: PROMPT },
        ],
      },
    ],
    { add_generation_prompt: true, tokenize: false },
  );
  const inputs: Record<string, unknown> = await processor._call(image, String(prompt));
  const generated = await model.generate({
    ...inputs,
    max_new_tokens: OCR_PAGE_TOKEN_CAP,
    do_sample: false,
  });
  const ids = asTensor(generated);
  const promptLength = asTensor(inputs['input_ids'])?.dims.at(-1) ?? 0;
  const sliced = ids ? ids.slice(null, [promptLength, null]) : null;
  const decoded = sliced
    ? processor.batch_decode(sliced as never, { skip_special_tokens: true })
    : [];
  const text = (decoded[0] ?? '').trim();
  const tokens = text === '' ? [] : text.split(/\s+/);
  return { text, tokens, confidence: null };
}

interface OcrWorkerScope {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<OcrWorkerRequest>) => void,
  ): void;
  postMessage(message: OcrWorkerResponse): void;
}

function workerGlobal(): OcrWorkerScope | null {
  if (globalThis.constructor?.name !== 'DedicatedWorkerGlobalScope') return null;
  return globalThis as OcrWorkerScope;
}

const worker = workerGlobal();
if (worker) {
  const session = createOcrWorkerSession({
    fetchImpl: fetch,
    infer: (input) => inferOcrPage(input),
  });
  worker.addEventListener('message', (event: MessageEvent<OcrWorkerRequest>) => {
    void session.handle(event.data).then((response) => {
      worker.postMessage(response);
    });
  });
}
