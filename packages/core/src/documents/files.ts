export const DOCUMENT_PART_SIZE = 8 * 1024 * 1024;
export const DOCUMENT_MAX_BYTES = 2 * 1024 * 1024 * 1024;
/**
 * pdf-lib rewrites a PDF in memory. A watermarked PDF larger than this is stamped
 * with an incremental update instead.
 */
export const PDF_LIB_STAMP_BYTES = 32 * 1024 * 1024;
/** Office preview has to hold the package. Larger files fail closed. */
export const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;

export const FILE_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

export type FileType = keyof typeof FILE_TYPES;

const EXTENSIONS: Record<string, FileType> = {
  pdf: 'pdf',
  docx: 'docx',
  pptx: 'pptx',
  xlsx: 'xlsx',
};

export function documentPartCount(byteSize: number, partSize = DOCUMENT_PART_SIZE): number {
  if (byteSize <= 0) return 0;
  return Math.ceil(byteSize / partSize);
}

export function detectFileType(filename: string, contentType: string): FileType | null {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const byExt = EXTENSIONS[ext];
  const normalized = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  const byMime = (Object.entries(FILE_TYPES).find(([, mime]) => mime === normalized)?.[0] ??
    null) as FileType | null;
  if (byExt && byMime && byExt !== byMime) return null;
  return byExt ?? byMime;
}

export function containsControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) <= 31) return true;
  }
  return false;
}

function withoutControlChars(value: string): string {
  let out = '';
  for (const char of value) {
    if (char.charCodeAt(0) > 31) out += char;
  }
  return out;
}

/** The stored filename: no path, no controls, at most 200 characters. */
export function documentFilename(filename: string): string | null {
  const base = withoutControlChars(filename.replaceAll('\\', '/').split('/').pop() ?? '').trim();
  if (!base || base.length > 200 || base === '.' || base === '..') return null;
  return base;
}

export function documentUploadAllowed(byteSize: number): boolean {
  return Number.isSafeInteger(byteSize) && byteSize > 0 && byteSize <= DOCUMENT_MAX_BYTES;
}

export type DownloadDecision = 'allow' | 'deny' | 'stamp' | 'unstampable' | 'preview';

function stampableSize(byteSize: number): boolean {
  return Number.isSafeInteger(byteSize) && byteSize > 0 && byteSize <= DOCUMENT_MAX_BYTES;
}

export function documentDownloadDecision(input: {
  downloadAllowed: boolean;
  watermarkEnabled: boolean;
  fileType: FileType;
  byteSize: number;
}): Exclude<DownloadDecision, 'preview'> {
  if (!input.downloadAllowed) return 'deny';
  if (!input.watermarkEnabled) return 'allow';
  if (!stampableSize(input.byteSize)) return 'unstampable';
  return 'stamp';
}

/**
 * View never returns the original bytes when a watermark is required.
 * An Office view without a watermark is a layout preview, not the package.
 * An Office view with a watermark is a layout preview of the stamped package.
 */
export function documentViewDecision(input: {
  watermarkEnabled: boolean;
  fileType: FileType;
  byteSize: number;
}): Exclude<DownloadDecision, 'deny'> {
  if (!stampableSize(input.byteSize)) return 'unstampable';
  if (input.fileType !== 'pdf') {
    if (input.watermarkEnabled) return 'stamp';
    if (input.byteSize > MAX_PREVIEW_BYTES) return 'unstampable';
    return 'preview';
  }
  if (!input.watermarkEnabled) return 'allow';
  return 'stamp';
}
