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
  let reader: Promise<OcrReaderSession> | null = null;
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
        const inferred = options.infer
          ? await options.infer(input)
          : await (reader ??= openOcrReader({ models, origin })).then((session) =>
              session.read(input),
            );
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
    async dispose(): Promise<void> {
      const opened = await reader;
      reader = null;
      await opened?.dispose();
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

interface OcrProcessor {
  apply_chat_template: (...args: unknown[]) => unknown;
  _call: (image: unknown, prompt: string) => Promise<Record<string, unknown>>;
  batch_decode: (ids: unknown, options: { skip_special_tokens: boolean }) => string[];
  dispose?: () => Promise<void> | void;
}

interface OcrModel {
  generate: (inputs: Record<string, unknown>) => Promise<unknown>;
  dispose?: () => Promise<void> | void;
}

export interface OcrTransformersModule {
  env: {
    allowRemoteModels: boolean;
    allowLocalModels: boolean;
    useBrowserCache: boolean;
    useFS: boolean;
    useFSCache: boolean;
    useWasmCache: boolean;
    remoteHost: string;
    remotePathTemplate: string;
    fetch: (input: string | URL, init?: RequestInit) => Promise<Response>;
    backends: { onnx: { wasm?: { wasmPaths?: unknown } } };
  };
  AutoProcessor: {
    from_pretrained: (id: string, options: { revision: string }) => Promise<OcrProcessor>;
  };
  AutoModelForImageTextToText: {
    from_pretrained: (id: string, options: Record<string, unknown>) => Promise<OcrModel>;
  };
  RawImage: { fromBlob: (blob: Blob) => Promise<unknown> };
}

export interface OcrReaderSession {
  read(input: OcrInferInput): Promise<{
    text: string;
    tokens: string[];
    confidence: number | null;
  }>;
  dispose(): Promise<void>;
}

/**
 * Loads the processor and the model once. `read` can run for every page.
 * `dispose` releases both. Confidence stays null: this model has no 0–100 score.
 */
export async function openOcrReader(options: {
  origin: string;
  models: ReadonlyMap<string, Uint8Array>;
  signal?: AbortSignal;
  module?: OcrTransformersModule;
}): Promise<OcrReaderSession> {
  if (options.signal?.aborted) throw new Error('cancelled');
  const runtime =
    options.module ??
    ((await import('@huggingface/transformers')) as unknown as OcrTransformersModule);
  const origin = options.origin.replace(/\/$/, '');
  const { env } = runtime;
  env.allowRemoteModels = true;
  env.allowLocalModels = false;
  env.useBrowserCache = false;
  env.useFS = false;
  env.useFSCache = false;
  env.useWasmCache = false;
  env.remoteHost = origin;
  env.remotePathTemplate = 'models/{model}/{revision}/';
  configureOnnxWasm(env, origin);
  const serve = verifiedModelFetch(options.models, origin);
  env.fetch = (url, init) => serve(url, init);
  const processor = await runtime.AutoProcessor.from_pretrained(MODEL_ID, {
    revision: GLM_OCR_REVISION,
  });
  let model: OcrModel;
  try {
    model = await runtime.AutoModelForImageTextToText.from_pretrained(MODEL_ID, {
      revision: GLM_OCR_REVISION,
      dtype: 'q4f16',
      device: 'webgpu',
    });
  } catch (err) {
    await processor.dispose?.();
    throw err;
  }
  return {
    async read(input) {
      if (input.signal?.aborted || options.signal?.aborted) throw new Error('cancelled');
      const page = new ArrayBuffer(input.page.byteLength);
      new Uint8Array(page).set(input.page);
      const image = await runtime.RawImage.fromBlob(new Blob([page], { type: input.mediaType }));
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
      const inputs = await processor._call(image, String(prompt));
      const generated = await model.generate({
        ...inputs,
        max_new_tokens: OCR_PAGE_TOKEN_CAP,
        do_sample: false,
      });
      const ids = asTensor(generated);
      const promptLength = asTensor(inputs['input_ids'])?.dims.at(-1) ?? 0;
      const sliced = ids ? ids.slice(null, [promptLength, null]) : null;
      const decoded = sliced ? processor.batch_decode(sliced, { skip_special_tokens: true }) : [];
      const text = (decoded[0] ?? '').trim();
      const tokens = text === '' ? [] : text.split(/\s+/);
      return { text, tokens, confidence: null };
    },
    async dispose() {
      await model.dispose?.();
      await processor.dispose?.();
    },
  };
}

/** One page, then the session is released. Prefer `openOcrReader` for a document. */
export async function inferOcrPage(input: OcrInferInput): Promise<{
  text: string;
  tokens: string[];
  confidence: number | null;
}> {
  const reader = await openOcrReader(input);
  try {
    return await reader.read(input);
  } finally {
    await reader.dispose();
  }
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
  const session = createOcrWorkerSession({ fetchImpl: fetch });
  worker.addEventListener('message', (event: MessageEvent<OcrWorkerRequest>) => {
    void session.handle(event.data).then((response) => {
      worker.postMessage(response);
    });
  });
}
