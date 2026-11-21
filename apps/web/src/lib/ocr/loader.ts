/**
 * Fetches pinned model files from this origin and checks them before use.
 * Nothing is requested, and browser storage is not touched, until Allow.
 */
import { sha256HexBytes } from '@vision/core';
import { OCR_MODEL_FILES, modelPublicPath, type OcrModelFile } from './manifest';

export type OcrRefusal = 'not-allowed' | 'checksum' | 'cancelled' | 'unreachable';

export class OcrModelRefused extends Error {
  readonly reason: OcrRefusal;

  constructor(reason: OcrRefusal) {
    super(reason);
    this.name = 'OcrModelRefused';
    this.reason = reason;
  }
}

export interface LoadOcrModelsOptions {
  allowed: boolean;
  origin: string;
  files?: readonly OcrModelFile[];
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (progress: { loaded: number; total: number }) => void;
}

function requestUrl(origin: string, file: OcrModelFile): string {
  const url = new URL(modelPublicPath(file), origin);
  if (url.origin !== new URL(origin).origin || !url.pathname.startsWith('/models/')) {
    throw new OcrModelRefused('unreachable');
  }
  return url.href;
}

/**
 * Returns verified bytes keyed by their public path.
 * A mismatch throws and the bytes are not kept.
 */
export async function loadOcrModels(
  options: LoadOcrModelsOptions,
): Promise<Map<string, Uint8Array>> {
  if (!options.allowed) throw new OcrModelRefused('not-allowed');
  if (options.signal?.aborted) throw new OcrModelRefused('cancelled');
  const files = options.files ?? OCR_MODEL_FILES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const total = files.reduce((sum, file) => sum + file.bytes, 0);
  const loaded = new Map<string, Uint8Array>();
  let received = 0;
  for (const file of files) {
    if (options.signal?.aborted) throw new OcrModelRefused('cancelled');
    const href = requestUrl(options.origin, file);
    const response = await fetchImpl(href, {
      redirect: 'manual',
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (response.status >= 300 && response.status < 400) throw new OcrModelRefused('unreachable');
    if (!response.ok) throw new OcrModelRefused('unreachable');
    const body = new Uint8Array(await response.arrayBuffer());
    const digest = await sha256HexBytes(body);
    if (body.byteLength !== file.bytes || digest !== file.sha256) {
      throw new OcrModelRefused('checksum');
    }
    loaded.set(modelPublicPath(file), body);
    received += body.byteLength;
    options.onProgress?.({ loaded: received, total });
  }
  return loaded;
}

function headerValue(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  name: string,
): string | null {
  if (init?.headers) {
    const headers = new Headers(init.headers);
    const found = headers.get(name);
    if (found) return found;
  }
  if (input instanceof Request) return input.headers.get(name);
  return null;
}

/** A copy whose buffer is a plain ArrayBuffer, which `Response` accepts. */
/** A whole view is the buffer we already verified. A range copies only itself. */
export function responseBody(bytes: Uint8Array): ArrayBuffer {
  const buffer = bytes.buffer;
  if (
    buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === buffer.byteLength
  ) {
    return buffer;
  }
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

/** Serves already-checked bytes. A different origin is refused. */
export function verifiedModelFetch(
  files: ReadonlyMap<string, Uint8Array>,
  origin: string,
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const allowed = new URL(origin).origin;
  return (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(raw, origin);
    } catch {
      return Promise.reject(new OcrModelRefused('unreachable'));
    }
    if (url.origin !== allowed) return Promise.reject(new OcrModelRefused('unreachable'));
    const bytes = files.get(url.pathname);
    if (!bytes) return Promise.resolve(new Response('Not found', { status: 404 }));
    const range = headerValue(input, init, 'Range');
    const slice = sliceRange(bytes, range);
    if (slice.kind === 'partial') {
      return Promise.resolve(
        new Response(responseBody(slice.body), {
          status: 206,
          headers: {
            'Accept-Ranges': 'bytes',
            'Content-Length': String(slice.body.byteLength),
            'Content-Range': `bytes ${slice.start}-${slice.end}/${bytes.byteLength}`,
          },
        }),
      );
    }
    return Promise.resolve(
      new Response(responseBody(bytes), {
        status: 200,
        headers: {
          'Accept-Ranges': 'bytes',
          'Content-Length': String(bytes.byteLength),
        },
      }),
    );
  };
}

function sliceRange(
  bytes: Uint8Array,
  header: string | null,
): { kind: 'full' } | { kind: 'partial'; body: Uint8Array; start: number; end: number } {
  const match = /^bytes=(\d+)-(\d*)$/i.exec(header?.trim() ?? '');
  if (!match) return { kind: 'full' };
  const start = Number(match[1]);
  const last = match[2] === '' ? bytes.byteLength - 1 : Number(match[2]);
  if (!Number.isFinite(start) || start >= bytes.byteLength || last < start) return { kind: 'full' };
  const end = Math.min(last, bytes.byteLength - 1);
  return { kind: 'partial', body: bytes.slice(start, end + 1), start, end };
}
