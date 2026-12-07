import {
  AppError,
  DOCUMENT_MAGIC_BYTES,
  assessDocumentSafety,
  contentDisposition,
  describeDocumentFile,
  documentDisposition,
  documentPreviewKind,
  parseByteRange,
  type DocumentFileMeta,
  type DocumentPreviewKind,
  type DocumentSafety,
  type Storage,
} from '@vision/core';
import type { Context } from 'hono';
import type { AppEnv } from '../types.js';

export interface DeliverableDocument {
  r2Key: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export interface DocumentInspection {
  fileType: DocumentFileMeta;
  safety: DocumentSafety;
  previewKind: DocumentPreviewKind;
  preview: boolean;
}

export interface InspectableDocument extends DeliverableDocument {
  id: string;
}

export interface InspectedDocumentFile extends DocumentInspection {
  id: string;
  filename: string;
  contentType: string;
  size: number;
}

/** Reads at most 64 leading bytes from storage for magic-byte verification (fail-soft). */
export async function readDocumentMagicHeader(
  storage: Storage,
  key: string,
  sizeBytes: number,
): Promise<Uint8Array | null> {
  if (sizeBytes <= 0) return null;
  try {
    const length = Math.min(sizeBytes, DOCUMENT_MAGIC_BYTES);
    const object = await storage.get(key, { range: { offset: 0, length } });
    if (!object) return null;
    const reader = object.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          finished = true;
          break;
        }
        if (total < length) {
          chunks.push(value);
          total += value.byteLength;
        } else {
          break;
        }
      }
    } finally {
      if (!finished) await reader.cancel().catch(() => undefined);
    }
    if (total === 0) return null;
    const out = new Uint8Array(Math.min(total, length));
    let pos = 0;
    for (const chunk of chunks) {
      const take = Math.min(chunk.byteLength, out.byteLength - pos);
      if (take <= 0) break;
      out.set(chunk.subarray(0, take), pos);
      pos += take;
    }
    return out;
  } catch {
    return null;
  }
}

/** Computes file metadata, safety status (with optional magic-byte verification), and preview capability. */
export function inspectDocument(
  filename: string,
  contentType: string,
  sizeBytes: number,
  headBytes?: Uint8Array | null,
): DocumentInspection {
  const fileType = describeDocumentFile(filename, contentType);
  const safety = assessDocumentSafety(filename, contentType, headBytes);
  const previewKind = documentPreviewKind(contentType, sizeBytes, safety);
  return {
    fileType,
    safety,
    previewKind,
    preview: previewKind !== 'none',
  };
}

/**
 * Inspects 1..N stored documents with bounded concurrency (6 at a time) so multi-file bundles
 * verify every file's 64-byte magic header quickly without exhausting Worker subrequest slots.
 */
export async function inspectDocumentFiles(
  storage: Storage,
  docs: readonly InspectableDocument[],
  verifyMagic = true,
): Promise<InspectedDocumentFile[]> {
  const results: InspectedDocumentFile[] = new Array(docs.length);
  const concurrency = Math.max(1, Math.min(6, docs.length));
  let next = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= docs.length) return;
        const doc = docs[index]!;
        const headBytes = verifyMagic
          ? await readDocumentMagicHeader(storage, doc.r2Key, doc.sizeBytes)
          : null;
        results[index] = {
          id: doc.id,
          filename: doc.filename,
          contentType: doc.contentType,
          size: doc.sizeBytes,
          ...inspectDocument(doc.filename, doc.contentType, doc.sizeBytes, headBytes),
        };
      }
    }),
  );
  return results;
}

/**
 * Streams a stored file with Range support, strict `nosniff`, and magic-byte spoofing protection.
 * Inline disposition is allowed only for verified safe passive media/PDF; mismatched or executable
 * files are always forced to `application/octet-stream` + `attachment`.
 */
export async function serveDocumentFile(
  c: Context<AppEnv>,
  storage: Storage,
  file: DeliverableDocument,
): Promise<Response> {
  const inline = c.req.query('disposition') === 'inline';
  const headBytes = inline
    ? await readDocumentMagicHeader(storage, file.r2Key, file.sizeBytes)
    : null;
  const safety = assessDocumentSafety(file.filename, file.contentType, headBytes);
  const kind = documentDisposition(file.contentType, inline, safety);
  const servedContentType = safety.mismatch ? 'application/octet-stream' : file.contentType;

  const rangeHeader = c.req.header('Range');
  const parsed = parseByteRange(rangeHeader, file.sizeBytes);
  if (parsed.kind === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: {
        'Content-Range': `bytes */${file.sizeBytes}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, no-store',
      },
    });
  }
  const object = await storage.get(
    file.r2Key,
    parsed.kind === 'partial' ? { range: parsed.range } : undefined,
  );
  if (!object) throw new AppError('not_found', 'File not found');
  const length = parsed.kind === 'partial' ? parsed.length : object.size;
  const headers: Record<string, string> = {
    'Content-Type': servedContentType,
    'Content-Length': String(length),
    'Content-Disposition': contentDisposition(file.filename, kind),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (parsed.kind === 'partial') {
    const end = parsed.offset + parsed.length - 1;
    headers['Content-Range'] = `bytes ${parsed.offset}-${end}/${file.sizeBytes}`;
  }
  return new Response(object.body, { status: parsed.kind === 'partial' ? 206 : 200, headers });
}
