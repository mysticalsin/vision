import {
  MAX_DOCUMENT_BYTES,
  UPLOAD_PART_SIZE,
  documentPartCount,
  documentPartLength,
  resolveDocumentType,
} from '@vision/core';
import { ApiError, api } from './api';
import { formatBytes } from './format';
import type { ExpiryInput } from './shares';

export interface DocumentUploadFile {
  name: string;
  size: number;
  type: string;
  slice(start: number, end: number): Blob;
}

export interface DocumentUploadInput {
  file: DocumentUploadFile;
  access: 'email' | 'public';
  expiry: ExpiryInput;
  title?: string;
  message?: string;
  onProgress?: (uploadedBytes: number, totalBytes: number) => void;
  fetch?: typeof fetch;
  concurrency?: number;
}

export interface DocumentUploadResult {
  id: string;
  share: { id: string; url: string | null; accessMode: 'email' | 'public' } | null;
}

interface CreatedUpload {
  documentId: string;
  partSize: number;
  partCount: number;
  directUpload: boolean;
  partUrls?: Record<string, string>;
}

/** Why this file cannot be shared, or null when it can. */
export function documentFileProblem(
  file: Pick<DocumentUploadFile, 'name' | 'size' | 'type'>,
): string | null {
  if (file.size <= 0) return `${file.name} is empty.`;
  if (file.size > MAX_DOCUMENT_BYTES) {
    return `${file.name} is ${formatBytes(file.size)}, which is larger than 3 GB.`;
  }
  if (!resolveDocumentType(file.name, file.type)) {
    return `${file.name} has an invalid file name or content type.`;
  }
  return null;
}

const csrf = { 'X-Vision-Request': '1' };

async function readError(res: Response): Promise<ApiError> {
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    payload = undefined;
  }
  const error = (payload as { error?: { code?: string; message?: string } } | undefined)?.error;
  return new ApiError(
    res.status,
    error?.code ?? `http_${res.status}`,
    error?.message ?? 'The upload stopped. Try again.',
  );
}

/**
 * Uploads one document in 8 MiB parts. When the server returns part URLs, those parts go
 * straight to R2. Otherwise each part is PUT through the Worker. The whole file is never
 * one request body.
 */
export async function uploadDocument(input: DocumentUploadInput): Promise<DocumentUploadResult> {
  const problem = documentFileProblem(input.file);
  if (problem) throw new ApiError(400, 'validation', problem);
  const fetchImpl = input.fetch ?? fetch;
  const created = await api<CreatedUpload>('/api/documents', {
    method: 'POST',
    body: {
      filename: input.file.name,
      size: input.file.size,
      contentType: input.file.type || 'application/octet-stream',
      access: input.access,
      expiry: input.expiry,
      ...(input.title?.trim() ? { title: input.title.trim() } : {}),
      ...(input.message?.trim() ? { message: input.message.trim() } : {}),
    },
  });
  const partSize = created.partSize || UPLOAD_PART_SIZE;
  const partCount = created.partCount || documentPartCount(input.file.size, partSize);
  const urls = new Map<number, string>();
  for (const [key, url] of Object.entries(created.partUrls ?? {})) urls.set(Number(key), url);
  const etags = new Map<number, string>();
  let uploaded = 0;
  const report = (extra: number) => input.onProgress?.(uploaded + extra, input.file.size);

  const ensureUrl = async (partNumber: number): Promise<string | null> => {
    if (!created.directUpload) return null;
    const existing = urls.get(partNumber);
    if (existing) return existing;
    const start = partNumber;
    const numbers = Array.from(
      { length: Math.min(100, partCount - start + 1) },
      (_, index) => start + index,
    );
    const signed = await api<{ partUrls: Record<string, string> }>(
      `/api/documents/${created.documentId}/part-urls`,
      { method: 'POST', body: { partNumbers: numbers } },
    );
    for (const [key, url] of Object.entries(signed.partUrls)) urls.set(Number(key), url);
    return urls.get(partNumber) ?? null;
  };

  const sendPart = async (partNumber: number) => {
    const length = documentPartLength(input.file.size, partNumber, partSize);
    const start = (partNumber - 1) * partSize;
    const blob = input.file.slice(start, start + length);
    const directUrl = await ensureUrl(partNumber);
    let attempt = 0;
    for (;;) {
      try {
        if (directUrl) {
          const res = await fetchImpl(directUrl, { method: 'PUT', body: blob });
          if (!res.ok) throw await readError(res);
          const etag = res.headers.get('etag')?.trim();
          if (!etag)
            throw new ApiError(502, 'cors_etag_missing', 'Storage did not return an ETag.');
          etags.set(partNumber, etag);
        } else {
          const res = await fetchImpl(`/api/documents/${created.documentId}/parts/${partNumber}`, {
            method: 'PUT',
            body: blob,
            credentials: 'same-origin',
            headers: csrf,
          });
          if (!res.ok) throw await readError(res);
          const body = (await res.json()) as { etag?: string };
          if (body.etag) etags.set(partNumber, body.etag);
        }
        uploaded += length;
        report(0);
        return;
      } catch (err) {
        attempt += 1;
        const retryable =
          !(err instanceof ApiError) || err.status === 0 || err.status === 429 || err.status >= 500;
        if (!retryable || attempt > 3) throw err;
        await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      }
    }
  };

  const concurrency = Math.max(1, Math.min(input.concurrency ?? 6, partCount));
  let next = 1;
  const workers = Array.from({ length: concurrency }, async () => {
    for (;;) {
      const partNumber = next;
      next += 1;
      if (partNumber > partCount) return;
      await sendPart(partNumber);
    }
  });
  await Promise.all(workers);

  const parts = [...etags.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([partNumber, etag]) => ({ partNumber, etag }));
  return api<DocumentUploadResult>(`/api/documents/${created.documentId}/complete`, {
    method: 'POST',
    body: created.directUpload ? { parts } : {},
  });
}
