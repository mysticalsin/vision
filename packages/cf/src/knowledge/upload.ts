/**
 * The upload source. It reads one file into a knowledge item and stops at the port:
 * the store and the object keys live with the caller.
 */

import {
  AppError,
  CONFIDENTIALITY,
  IMAGE_TOO_LARGE,
  IMAGE_UNSUPPORTED,
  MAX_KNOWLEDGE_CHUNKS,
  chunkDocument,
  feedKnowledge,
  guardRasterBytes,
  locatorName,
  ocrFacts,
  sha256HexBytes,
  textLayerUsable,
  titleFromFilename,
  uploadKnowledgeSource,
  visibleText,
  type Confidentiality,
  type KnowledgeKind,
  type OcrPageFact,
  type RightsFacts,
} from '@vision/core';
import { extractDocument, MAX_KNOWLEDGE_BYTES } from './parse.js';

export { locatorName };

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const PNG = 'image/png';
const JPEG = 'image/jpeg';

const BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  docx: DOCX,
  xlsx: XLSX,
  pptx: PPTX,
  txt: 'text/plain',
  md: 'text/markdown',
  png: PNG,
  jpg: JPEG,
  jpeg: JPEG,
};

const UNREVIEWED: RightsFacts = {
  status: 'unreviewed',
  audience: null,
  channels: [],
  expiresAt: null,
  reviewDueAt: null,
};

export interface UploadDraft {
  item: ReturnType<typeof feedKnowledge>;
  bytes: Uint8Array;
  mediaType: string;
}

function extensionOf(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

/** Extension decides the type. An empty or generic browser type is accepted; a conflicting type is not. */
export function mediaTypeFor(filename: string, declared: string): string | null {
  const mediaType = BY_EXTENSION[extensionOf(filename)];
  if (!mediaType) return null;
  if (declared === '' || declared === 'application/octet-stream' || declared === mediaType)
    return mediaType;
  if (
    mediaType === 'text/markdown' &&
    (declared === 'text/plain' || declared === 'text/x-markdown')
  ) {
    return mediaType;
  }
  return null;
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.byteLength < signature.length) return false;
  return signature.every((byte, index) => bytes[index] === byte);
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46];
const ZIP_MAGIC = [0x50, 0x4b];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

function isPdf(bytes: Uint8Array): boolean {
  return startsWith(bytes, PDF_MAGIC);
}

function isZip(bytes: Uint8Array): boolean {
  return startsWith(bytes, ZIP_MAGIC);
}

/** The claimed type has to match the leading bytes. Text must not be a PDF or a zip. */
function magicMatches(mediaType: string, bytes: Uint8Array): boolean {
  if (mediaType === 'application/pdf') return isPdf(bytes);
  if (mediaType === DOCX || mediaType === XLSX || mediaType === PPTX) return isZip(bytes);
  if (mediaType === PNG) return startsWith(bytes, PNG_MAGIC);
  if (mediaType === JPEG) return startsWith(bytes, JPEG_MAGIC);
  if (mediaType === 'text/plain' || mediaType === 'text/markdown')
    return !isPdf(bytes) && !isZip(bytes) && !startsWith(bytes, PNG_MAGIC);
  return false;
}

/** Client-supplied OCR text. Longer than this is refused. About twenty-five thousand tokens, under the chunk cap. */
export const OCR_TEXT_MAX_CHARS = 100_000;

function confidenceOf(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  const confidence = Number(trimmed);
  return Number.isFinite(confidence) ? confidence : null;
}

function pagesOf(value: string | undefined): OcrPageFact[] | null {
  if (value === undefined || value.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length > 200) return null;
  const pages: OcrPageFact[] = [];
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null) return null;
    const page = (entry as { page?: unknown }).page;
    const confidence = (entry as { confidence?: unknown }).confidence;
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 200) return null;
    if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return null;
    const pageFact: OcrPageFact = { page, confidence };
    const record = entry as { script?: unknown; language?: unknown };
    if (typeof record.script === 'string' && record.script.trim() !== '') {
      pageFact.script = record.script.trim();
    }
    if (typeof record.language === 'string' && record.language.trim() !== '') {
      pageFact.language = record.language.trim();
    }
    pages.push(pageFact);
  }
  return pages;
}

function optional(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** A missing or unknown value is a 400. Nothing here fills in `internal`. */
function confidentialityOf(value: string | undefined): Confidentiality {
  const chosen = optional(value);
  if (chosen === null || !(CONFIDENTIALITY as readonly string[]).includes(chosen)) {
    throw new AppError('validation', 'Choose a confidentiality');
  }
  return chosen as Confidentiality;
}

function yearOf(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  if (!/^\d{4}$/.test(value.trim())) throw new AppError('validation', 'That year is not available');
  return Number(value.trim());
}

/**
 * Checks size and type before reading the text. Errors are fixed sentences: the name and the
 * bytes are not copied into them.
 */
export async function readUpload(
  file: File,
  meta: {
    title?: string | undefined;
    kind?: string | undefined;
    label?: string | undefined;
    confidentiality?: string | undefined;
    region?: string | undefined;
    client?: string | undefined;
    sector?: string | undefined;
    year?: string | undefined;
    author?: string | undefined;
    webUrl?: string | undefined;
    ocrText?: string | undefined;
    ocrConfidence?: string | undefined;
    ocrPages?: string | undefined;
    ocrCorrected?: string | undefined;
    ocrLanguage?: string | undefined;
    ocrScript?: string | undefined;
  },
  actorId: string,
  at: number,
): Promise<UploadDraft> {
  if (file.size === 0) throw new AppError('validation', 'That file is empty');
  if (file.size > MAX_KNOWLEDGE_BYTES) throw new AppError('validation', 'That file is too large');
  const filename = locatorName(file.name);
  const mediaType = mediaTypeFor(filename, file.type);
  if (!mediaType) throw new AppError('validation', 'That file type is not supported');

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0) throw new AppError('validation', 'That file is empty');
  if (bytes.byteLength > MAX_KNOWLEDGE_BYTES)
    throw new AppError('validation', 'That file is too large');
  if (!magicMatches(mediaType, bytes))
    throw new AppError('validation', 'That file type is not supported');
  // Hash a stable copy. Parsers may detach the buffer they receive.
  const stored = new Uint8Array(bytes.byteLength);
  stored.set(bytes);
  const contentSha256 = await sha256HexBytes(stored);
  const image = mediaType === PNG || mediaType === JPEG;
  if (image) {
    const guard = guardRasterBytes(stored);
    if (!guard.ok) {
      throw new AppError(
        'validation',
        guard.reason === 'too-large' ? IMAGE_TOO_LARGE : IMAGE_UNSUPPORTED,
      );
    }
  }
  // Images have no text layer. A PDF with too little text is a scan. Everything else is read here.
  const extracted = image ? '' : await extractDocument(stored.slice(), mediaType);
  const needsReviewed = image || (mediaType === 'application/pdf' && !textLayerUsable(extracted));
  let text = extracted;
  let ocr: ReturnType<typeof ocrFacts> | undefined;
  const provided = optional(meta.ocrText);
  if (needsReviewed) {
    const confidence = confidenceOf(meta.ocrConfidence);
    if (provided === null || confidence === null)
      throw new AppError('validation', 'That file needs text');
    if (
      provided.length > OCR_TEXT_MAX_CHARS ||
      chunkDocument('ocr', provided).length > MAX_KNOWLEDGE_CHUNKS
    ) {
      throw new AppError('validation', 'That file is too large');
    }
    const pages = pagesOf(meta.ocrPages);
    if (pages === null) throw new AppError('validation', 'That file could not be read');
    text = provided;
    const language = optional(meta.ocrLanguage);
    const script = optional(meta.ocrScript);
    ocr = ocrFacts(confidence, pages, meta.ocrCorrected === '1', {
      language,
      script,
      undetected: meta.ocrLanguage !== undefined && language === null,
    });
  } else if (provided !== null) {
    text = provided;
  }
  const supplied = optional(meta.title);
  const cleaned = supplied === null ? null : visibleText(supplied);
  const title = cleaned !== null && cleaned !== '' ? cleaned : titleFromFilename(filename);
  const item = feedKnowledge(uploadKnowledgeSource(), {
    provenance: {
      adapter: 'upload',
      tenantId: 'local',
      sourceId: 'upload',
      locator: {
        adapter: 'upload',
        filename,
        mediaType,
        byteSize: bytes.byteLength,
        ...(ocr === undefined ? {} : { ocr }),
      },
      title,
      webUrl: optional(meta.webUrl),
      author: optional(meta.author),
      sourceModifiedAt: null,
      retrievedAt: at,
      retrievedBy: actorId,
      contentSha256,
      rights: UNREVIEWED,
      confidentiality: confidentialityOf(meta.confidentiality),
      region: optional(meta.region),
    },
    text,
    kind: (optional(meta.kind) ?? 'other') as KnowledgeKind,
    label: optional(meta.label) ?? 'sales_knowledge',
    client: optional(meta.client),
    sector: optional(meta.sector),
    year: yearOf(meta.year),
  });
  return { item, bytes, mediaType };
}
