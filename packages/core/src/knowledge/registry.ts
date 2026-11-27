/**
 * File-type sniff and the parser registry. Sniff is not used by the upload path:
 * that path still chooses a type from the extension and then checks the leading bytes.
 */
import type { ParsedDocument, ParserId } from './parsed.js';

export type SupportedMediaType =
  | 'text/plain'
  | 'text/markdown'
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  | 'image/png'
  | 'image/jpeg';

export type RejectionCode =
  'unsupported' | 'legacy_office' | 'too_large' | 'type_mismatch' | 'unreadable';

export interface Rejection {
  ok: false;
  code: RejectionCode;
  message: string;
}

export interface Sniffed {
  ok: true;
  mediaType: SupportedMediaType;
  via: 'magic' | 'utf8';
}

export interface ParserLimits {
  maxBytes: number;
  maxPages?: number;
  maxBlocks: number;
  maxCharsPerPage: number;
  maxZipEntries?: number;
  maxZipUncompressed?: number;
  maxZipRatio?: number;
  maxZipNameBytes?: number;
  maxXmlChars?: number;
  maxImagePixels?: number;
}

export interface ParseContext {
  signal: AbortSignal;
  sha256: string;
}

export interface FormatParser {
  readonly id: ParserId;
  readonly version: string;
  readonly accepts: readonly SupportedMediaType[];
  readonly runtime: 'worker' | 'browser';
  readonly limits: Readonly<ParserLimits>;
  parse(bytes: Uint8Array, ctx: ParseContext): Promise<ParsedDocument>;
}

export interface ParserRegistry {
  resolve(sniffed: Sniffed, runtime: FormatParser['runtime']): FormatParser | Rejection;
  list(): readonly FormatParser[];
  /**
   * Resolves a parser and enforces its limits. Over `maxBytes` is `too_large`.
   * Extra pages warn `pages_truncated`. Extra blocks or characters warn `output_capped`.
   * A document inside the limits is returned as the parser produced it.
   */
  parse(
    sniffed: Sniffed,
    runtime: FormatParser['runtime'],
    bytes: Uint8Array,
    ctx: ParseContext,
  ): Promise<ParsedDocument | Rejection>;
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const PDF = 'application/pdf';
const PNG = 'image/png';
const JPEG = 'image/jpeg';

const OLE = [0xd0, 0xcf, 0x11, 0xe0] as const;
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46] as const;
const ZIP_MAGIC = [0x50, 0x4b] as const;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_MAGIC = [0xff, 0xd8, 0xff] as const;

const LEGACY_OFFICE = 'Save it as .docx or .pptx and try again';
const UNSUPPORTED = 'That file type is not supported';
const MISMATCH = 'That file type does not match its contents';
const UNREADABLE = 'That file could not be read';
const TOO_LARGE = 'That file is too large';

const OFFICE = new Set<SupportedMediaType>([DOCX, XLSX, PPTX]);
const KNOWN = new Set<string>([PDF, PNG, JPEG, DOCX, XLSX, PPTX, 'text/plain', 'text/markdown']);

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  if (bytes.byteLength < signature.length) return false;
  return signature.every((byte, index) => bytes[index] === byte);
}

function normalize(declared: string): string {
  const base = declared.split(';')[0] ?? '';
  return base.trim().toLowerCase();
}

function mismatch(): Rejection {
  return { ok: false, code: 'type_mismatch', message: MISMATCH };
}

function unsupported(): Rejection {
  return { ok: false, code: 'unsupported', message: UNSUPPORTED };
}

function agreed(
  mediaType: SupportedMediaType,
  declared: string,
  via: Sniffed['via'],
): Sniffed | Rejection {
  const normal = normalize(declared);
  if (normal === '' || normal === 'application/octet-stream' || normal === mediaType) {
    return { ok: true, mediaType, via };
  }
  return mismatch();
}

function decodesUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** How many continuation bytes a lead needs. Zero means this byte is not a lead. */
function continuationNeed(lead: number): number {
  if ((lead & 0xe0) === 0xc0) return 1;
  if ((lead & 0xf0) === 0xe0) return 2;
  if ((lead & 0xf8) === 0xf0) return 3;
  return 0;
}

/**
 * A head may end inside one character. Drop that incomplete tail when it is a
 * lead plus fewer than the three continuation bytes the longest character uses.
 */
function withoutIncompleteTail(bytes: Uint8Array): Uint8Array | null {
  let end = bytes.length;
  let continuations = 0;
  while (continuations < 3 && end > 0) {
    const byte = bytes[end - 1] ?? 0;
    if ((byte & 0xc0) !== 0x80) break;
    continuations += 1;
    end -= 1;
  }
  if (end === 0) return null;
  const lead = bytes[end - 1] ?? 0;
  const need = continuationNeed(lead);
  if (need === 0 || continuations >= need) return null;
  return bytes.subarray(0, end - 1);
}

function isUtf8(bytes: Uint8Array): boolean {
  if (decodesUtf8(bytes)) return true;
  const trimmed = withoutIncompleteTail(bytes);
  if (!trimmed) return false;
  return decodesUtf8(trimmed);
}

/**
 * Magic bytes win over the declared type. An OLE2 header is a legacy Office file.
 * A zip header is shared by the three Office packages, so a declared Office type
 * selects which one. The upload path does not call this.
 */
export function sniff(head: Uint8Array, declared: string): Sniffed | Rejection {
  if (startsWith(head, OLE)) {
    return { ok: false, code: 'legacy_office', message: LEGACY_OFFICE };
  }
  if (startsWith(head, PDF_MAGIC)) return agreed(PDF, declared, 'magic');
  if (startsWith(head, PNG_MAGIC)) return agreed(PNG, declared, 'magic');
  if (startsWith(head, JPEG_MAGIC)) return agreed(JPEG, declared, 'magic');
  if (startsWith(head, ZIP_MAGIC)) {
    const normal = normalize(declared);
    if (OFFICE.has(normal as SupportedMediaType)) {
      return { ok: true, mediaType: normal as SupportedMediaType, via: 'magic' };
    }
    if (normal === '' || normal === 'application/octet-stream') return unsupported();
    return mismatch();
  }
  if (!isUtf8(head)) return { ok: false, code: 'unreadable', message: UNREADABLE };
  const normal = normalize(declared);
  if (normal === 'text/plain' || normal === 'text/markdown') {
    return { ok: true, mediaType: normal, via: 'utf8' };
  }
  if (normal === 'text/x-markdown') return { ok: true, mediaType: 'text/markdown', via: 'utf8' };
  if (normal === '' || normal === 'application/octet-stream') {
    return { ok: true, mediaType: 'text/plain', via: 'utf8' };
  }
  if (KNOWN.has(normal)) return mismatch();
  return unsupported();
}

/** The first limit that the usage passes. `null` means the usage fits. */
export function rejectOverLimit(
  usage: { bytes: number; pages?: number; blocks?: number; chars?: number },
  limits: ParserLimits,
): Rejection | null {
  const pagesOver =
    usage.pages !== undefined && limits.maxPages !== undefined && usage.pages > limits.maxPages;
  const blocksOver = usage.blocks !== undefined && usage.blocks > limits.maxBlocks;
  const charsOver = usage.chars !== undefined && usage.chars > limits.maxCharsPerPage;
  if (usage.bytes > limits.maxBytes || pagesOver || blocksOver || charsOver) {
    return { ok: false, code: 'too_large', message: TOO_LARGE };
  }
  return null;
}

function peakPageChars(blocks: readonly { page: number; text: string }[]): number {
  const totals = new Map<number, number>();
  for (const block of blocks) {
    totals.set(block.page, (totals.get(block.page) ?? 0) + block.text.length);
  }
  let peak = 0;
  for (const total of totals.values()) peak = Math.max(peak, total);
  return peak;
}

/**
 * Keeps at most `room` UTF-16 code units and does not stop between the two
 * units of one character. A lead surrogate at the cut is left out.
 */
function cutText(text: string, room: number): string {
  if (room <= 0) return '';
  if (text.length <= room) return text;
  let end = room;
  const unit = text.charCodeAt(end - 1);
  if (unit >= 0xd800 && unit <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

/** Trims block text so each page stays within `maxCharsPerPage`. `null` means it already fit. */
function capPageText(
  blocks: readonly ParsedDocument['blocks'][number][],
  limits: ParserLimits,
  fileBytes: number,
): ParsedDocument['blocks'] | null {
  const peak = peakPageChars(blocks);
  if (!rejectOverLimit({ bytes: fileBytes, chars: peak }, limits)) return null;
  const used = new Map<number, number>();
  return blocks.map((block) => {
    const usedOnPage = used.get(block.page) ?? 0;
    const room = limits.maxCharsPerPage - usedOnPage;
    if (room <= 0) {
      used.set(block.page, usedOnPage);
      if (block.text === '') return block;
      return { ...block, text: '' };
    }
    if (block.text.length <= room) {
      used.set(block.page, usedOnPage + block.text.length);
      return block;
    }
    const text = cutText(block.text, room);
    used.set(block.page, usedOnPage + text.length);
    return { ...block, text };
  });
}

/**
 * Applies page and output caps after a parser returns. `fileBytes` is already
 * known to fit `maxBytes`, so a rejection from `rejectOverLimit` here is a page,
 * block, or character cap.
 */
function capParsedDocument(
  doc: ParsedDocument,
  limits: ParserLimits,
  fileBytes: number,
): ParsedDocument {
  let pages = doc.pages;
  let blocks = doc.blocks;
  let images = doc.images;
  const warnings = [...doc.warnings];
  let changed = false;

  if (
    limits.maxPages !== undefined &&
    rejectOverLimit({ bytes: fileBytes, pages: pages.length }, limits)
  ) {
    pages = pages.slice(0, limits.maxPages);
    const kept = new Set(pages.map((page) => page.n));
    blocks = blocks.filter((block) => kept.has(block.page));
    images = images.filter((image) => kept.has(image.page));
    warnings.push({ code: 'pages_truncated' });
    changed = true;
  }

  let outputCapped = false;
  if (rejectOverLimit({ bytes: fileBytes, blocks: blocks.length }, limits)) {
    blocks = blocks.slice(0, Math.max(0, limits.maxBlocks));
    outputCapped = true;
    changed = true;
  }

  const capped = capPageText(blocks, limits, fileBytes);
  if (capped) {
    blocks = capped;
    outputCapped = true;
    changed = true;
  }
  if (outputCapped) warnings.push({ code: 'output_capped' });
  if (!changed) return doc;

  return {
    ...doc,
    pages,
    blocks,
    images,
    warnings,
    markdown: blocks
      .map((block) => block.text)
      .filter((text) => text !== '')
      .join('\n\n'),
  };
}

/** Throws when two parsers claim the same media type on the same runtime. The result is frozen. */
export function createParserRegistry(parsers: readonly FormatParser[]): ParserRegistry {
  const byKey = new Map<string, FormatParser>();
  for (const parser of parsers) {
    for (const mediaType of parser.accepts) {
      const key = `${mediaType}\0${parser.runtime}`;
      if (byKey.has(key)) {
        throw new Error(`Duplicate parser for ${mediaType} on ${parser.runtime}`);
      }
      byKey.set(key, parser);
    }
  }
  const list = Object.freeze([...parsers]);
  return Object.freeze({
    resolve(sniffed: Sniffed, runtime: FormatParser['runtime']): FormatParser | Rejection {
      const found = byKey.get(`${sniffed.mediaType}\0${runtime}`);
      if (!found) return unsupported();
      return found;
    },
    list: () => list,
    async parse(
      sniffed: Sniffed,
      runtime: FormatParser['runtime'],
      bytes: Uint8Array,
      ctx: ParseContext,
    ): Promise<ParsedDocument | Rejection> {
      const found = byKey.get(`${sniffed.mediaType}\0${runtime}`);
      if (!found) return unsupported();
      const tooBig = rejectOverLimit({ bytes: bytes.byteLength }, found.limits);
      if (tooBig) return tooBig;
      const doc = await found.parse(bytes, ctx);
      return capParsedDocument(doc, found.limits, bytes.byteLength);
    },
  });
}
