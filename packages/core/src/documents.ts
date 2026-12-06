import { safeFilename } from './storage-keys.js';
import { UPLOAD_PART_SIZE } from './schemas/upload.js';
import type { ByteRange } from './ports.js';

/** Largest document (3 GiB). Exactly 384 parts of {@link UPLOAD_PART_SIZE}. */
export const MAX_DOCUMENT_BYTES = 3 * 1024 ** 3;

/** PDF preview stays a normal browser tab. Larger files are download-only. */
export const PDF_PREVIEW_MAX_BYTES = 32 * 1024 * 1024;

/** A PDF at or under {@link PDF_PREVIEW_MAX_BYTES} may open inline. Every other file is a download. */
export function documentCanPreview(contentType: string, size: number): boolean {
  return contentType === 'application/pdf' && size <= PDF_PREVIEW_MAX_BYTES;
}

/**
 * Extensions whose bytes are a known document, image, or archive, and the type stored
 * and served for each. The served type comes from the extension, never from the browser's
 * declared type. Every other extension — disk images, executables, HTML, SVG, scripts,
 * and files with no extension — is stored as `application/octet-stream` and downloaded
 * as an attachment, so a renamed page cannot render inline.
 */
export const DOCUMENT_EXTENSIONS = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pps: 'application/vnd.ms-powerpoint',
  ppsx: 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroenabled.12',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  txt: 'text/plain',
  md: 'text/markdown',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  key: 'application/vnd.apple.keynote',
  pages: 'application/vnd.apple.pages',
  numbers: 'application/vnd.apple.numbers',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  zip: 'application/zip',
} as const;

export type DocumentExtension = keyof typeof DOCUMENT_EXTENSIONS;

const KNOWN_TYPES: Readonly<Record<string, string>> = DOCUMENT_EXTENSIONS;

/** Stored and served when the extension is not a known document, image, or archive. */
export const DOCUMENT_FALLBACK_TYPE = 'application/octet-stream';

export interface ResolvedDocumentType {
  /** Lower-case extension, or empty when the name has none. */
  extension: string;
  contentType: string;
}

/** The last dotted segment, lower case, or empty when the name has none. */
export function documentExtension(filename: string): string {
  const base = filename.trim().split(/[/\\]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/**
 * The type to store and serve. Any filename is shareable. A known extension uses its
 * canonical type. Everything else is {@link DOCUMENT_FALLBACK_TYPE}. The second argument
 * is the browser's type and is ignored, so a `.html` file declared as `text/html`, or a
 * `.pdf` declared as HTML, cannot choose the served type.
 */
export function resolveDocumentType(filename: string, declared: string): ResolvedDocumentType {
  // Callers pass the browser type. It is not allowed to choose what we store or serve.
  void declared;
  const extension = documentExtension(filename);
  return { extension, contentType: KNOWN_TYPES[extension] ?? DOCUMENT_FALLBACK_TYPE };
}

export function documentPartCount(size: number, partSize: number = UPLOAD_PART_SIZE): number {
  return Math.ceil(size / partSize);
}

/** Bytes part `n` (1-based) occupies. The last part carries the remainder. */
export function documentPartLength(
  size: number,
  partNumber: number,
  partSize: number = UPLOAD_PART_SIZE,
): number {
  const count = documentPartCount(size, partSize);
  return partNumber < count ? partSize : size - (count - 1) * partSize;
}

/** Object key for the original bytes. The name is the safe form used in download headers. */
export function documentObjectKey(documentId: string, filename: string): string {
  return `documents/${documentId}/original/${safeFilename(filename)}`;
}

/** `inline` only for a PDF the browser can open. Everything else is a download. */
export function documentDisposition(contentType: string, inline: boolean): 'inline' | 'attachment' {
  return inline && contentType === 'application/pdf' ? 'inline' : 'attachment';
}

/**
 * Content-Disposition that cannot break out of the header. The name is the safe filename
 * (ASCII), repeated as `filename*` for clients that prefer RFC 5987.
 */
export function contentDisposition(filename: string, kind: 'inline' | 'attachment'): string {
  const name = safeFilename(filename);
  return `${kind}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export type ParsedByteRange =
  | { kind: 'full' }
  | { kind: 'partial'; range: ByteRange; offset: number; length: number }
  | { kind: 'unsatisfiable' };

/**
 * One `Range: bytes=` header. A missing header is the whole object.
 * A present header that is not a single satisfiable range is unsatisfiable (416),
 * including multiple ranges and `bytes=0-` on an empty object.
 */
export function parseByteRange(header: string | undefined, size: number): ParsedByteRange {
  if (header === undefined || header.trim() === '') return { kind: 'full' };
  const value = header.trim().toLowerCase();
  if (!value.startsWith('bytes=') || value.includes(',')) return { kind: 'unsatisfiable' };
  const spec = value.slice('bytes='.length);
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return { kind: 'unsatisfiable' };
  const startText = match[1] ?? '';
  const endText = match[2] ?? '';
  if (startText === '' && endText === '') return { kind: 'unsatisfiable' };
  if (size <= 0) return { kind: 'unsatisfiable' };

  if (startText === '') {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' };
    const length = Math.min(suffix, size);
    return {
      kind: 'partial',
      range: { suffix: length },
      offset: size - length,
      length,
    };
  }

  const start = Number(startText);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size) return { kind: 'unsatisfiable' };
  const end = endText === '' ? size - 1 : Number(endText);
  if (!Number.isSafeInteger(end) || end < start) return { kind: 'unsatisfiable' };
  const last = Math.min(end, size - 1);
  const length = last - start + 1;
  return {
    kind: 'partial',
    range: { offset: start, length },
    offset: start,
    length,
  };
}
