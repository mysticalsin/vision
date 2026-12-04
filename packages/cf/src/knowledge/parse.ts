// The browser bundle has no types of its own. This names the module for the checker.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./mammoth-browser.d.ts" />
/**
 * Turns an uploaded file into plain text. PDF uses unpdf, DOCX uses mammoth, and XLSX and PPTX
 * are read from their XML with JSZip. TXT and MD are decoded as UTF-8.
 * A library error becomes a fixed validation message: the bytes are not repeated.
 */

import {
  AppError,
  createParserRegistry,
  sha256HexBytes,
  type FormatParser,
  type ParsedDocument,
  type ParsedPage,
  type ParserLimits,
  type Sniffed,
  type SupportedMediaType,
} from '@vision/core';
import mammoth from 'mammoth/mammoth.browser.js';
import { extractText, getDocumentProxy } from 'unpdf';

/** Caps the zip and XML readers already enforce. Name bytes count toward the uncompressed cap. */
export interface OfficeReadLimits {
  maxZipEntries: number;
  maxZipUncompressed: number;
  maxZipRatio: number;
  maxZipNameBytes: number;
  maxXmlChars: number;
  maxXmlMatches: number;
  maxPdfPages: number;
  maxImagePixels: number;
}

export const OFFICE_READ_LIMITS: OfficeReadLimits = {
  maxZipEntries: 64,
  maxZipUncompressed: 8 * 1024 * 1024,
  maxZipRatio: 100,
  maxZipNameBytes: 1024,
  maxXmlChars: 1_000_000,
  maxXmlMatches: 5_000,
  maxPdfPages: 200,
  maxImagePixels: 4_000_000,
};

const PDF_TIMEOUT_MS = 20_000;

export const MAX_KNOWLEDGE_BYTES = 25 * 1024 * 1024;

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' as const;
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' as const;
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation' as const;

function unreadable(): never {
  throw new AppError('validation', 'That file could not be read');
}

function xmlScalar(code: number, raw: string): string {
  if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return raw;
  if (code >= 0xd800 && code <= 0xdfff) return raw;
  return String.fromCodePoint(code);
}

/** One pass. `&amp;lt;` stays `&lt;`, and `&#10;` is a line break. */
function decodeXml(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|lt|gt|quot|apos|amp);/g,
    (match, hex: string | undefined, dec: string | undefined) => {
      if (hex !== undefined) return xmlScalar(Number.parseInt(hex, 16), match);
      if (dec !== undefined) return xmlScalar(Number(dec), match);
      if (match === '&lt;') return '<';
      if (match === '&gt;') return '>';
      if (match === '&quot;') return '"';
      if (match === '&apos;') return "'";
      return '&';
    },
  );
}

/** Reads zip local headers only. A data descriptor or an extreme ratio is refused before inflate. */
function assertZipSafe(bytes: Uint8Array, limits: OfficeReadLimits): void {
  if (bytes.byteLength < 30) throw new AppError('validation', 'That file could not be read');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  let entries = 0;
  let uncompressed = 0;
  while (offset + 30 <= bytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const flags = view.getUint16(offset + 6, true);
    const compressed = view.getUint32(offset + 18, true);
    const rawSize = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    entries += 1;
    if (entries > limits.maxZipEntries) throw new AppError('validation', 'That file is too large');
    if ((flags & 0x08) !== 0 || compressed === 0xffffffff || rawSize === 0xffffffff) {
      throw new AppError('validation', 'That file could not be read');
    }
    if (compressed > 0 && rawSize / compressed > limits.maxZipRatio) {
      throw new AppError('validation', 'That file is too large');
    }
    uncompressed += rawSize + nameLen;
    if (uncompressed > limits.maxZipUncompressed)
      throw new AppError('validation', 'That file is too large');
    const next = offset + 30 + nameLen + extraLen + compressed;
    if (next < offset || next > bytes.byteLength) {
      throw new AppError('validation', 'That file could not be read');
    }
    offset = next;
  }
  if (entries === 0) throw new AppError('validation', 'That file could not be read');
}

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  compressed: number;
  uncompressed: number;
  offset: number;
  dataEnd: number;
  data: Uint8Array;
}

/** Local headers name the compressed bytes. Declared uncompressed sizes are not trusted. */
function zipEntries(
  bytes: Uint8Array,
  limits: OfficeReadLimits,
): { entries: ZipEntry[]; localEnd: number } {
  if (bytes.byteLength < 30) unreadable();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: ZipEntry[] = [];
  let offset = 0;
  while (offset + 30 <= bytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const compressed = view.getUint32(offset + 18, true);
    const uncompressed = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    if ((flags & 0x08) !== 0 || compressed === 0xffffffff) unreadable();
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const dataEnd = dataStart + compressed;
    if (dataEnd < dataStart || dataEnd > bytes.byteLength) unreadable();
    const name = zipName(bytes.subarray(nameStart, nameStart + nameLen), limits);
    entries.push({
      name,
      method,
      flags,
      compressed,
      uncompressed,
      offset,
      dataEnd,
      data: bytes.subarray(dataStart, dataEnd),
    });
    if (entries.length > limits.maxZipEntries)
      throw new AppError('validation', 'That file is too large');
    offset = dataEnd;
  }
  if (entries.length === 0) unreadable();
  return { entries, localEnd: offset };
}

/** The directory at the end of the file. A record that does not finish the file is ignored. */
function endOfCentralDirectory(bytes: Uint8Array, view: DataView): number {
  if (bytes.byteLength < 22) unreadable();
  const start = Math.max(0, bytes.byteLength - 22 - 65535);
  for (let at = bytes.byteLength - 22; at >= start; at--) {
    if (view.getUint32(at, true) !== 0x06054b50) continue;
    const comment = view.getUint16(at + 20, true);
    if (at + 22 + comment === bytes.byteLength) return at;
  }
  unreadable();
}

/**
 * The central directory has to name the local entries the capped reader walked, and nothing past them.
 * A directory that points elsewhere is the same failure as an unreadable file.
 */
function assertCentralDirectory(
  bytes: Uint8Array,
  entries: readonly ZipEntry[],
  localEnd: number,
  limits: OfficeReadLimits,
): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = endOfCentralDirectory(bytes, view);
  if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) unreadable();
  const total = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (view.getUint16(eocd + 8, true) !== total || total !== entries.length) unreadable();
  // 0xffffffff is already refused here: it is not the walk end, and a directory that
  // large also runs past the end record. A separate marker check cannot fire on its own.
  if (cdOffset !== localEnd) unreadable();
  const cdEnd = cdOffset + cdSize;
  if (cdEnd < cdOffset || cdEnd > eocd) unreadable();
  const byOffset = new Map(entries.map((entry) => [entry.offset, entry]));
  const seen = new Set<number>();
  let at = cdOffset;
  for (let index = 0; index < total; index++) {
    if (at + 46 > cdEnd || view.getUint32(at, true) !== 0x02014b50) unreadable();
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const uncompressed = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const nameStart = at + 46;
    const next = nameStart + nameLen + extraLen + commentLen;
    if (next < nameStart || next > cdEnd) unreadable();
    const name = zipName(bytes.subarray(nameStart, nameStart + nameLen), limits);
    const local = byOffset.get(offset);
    if (
      local === undefined ||
      local.name !== name ||
      local.method !== method ||
      local.flags !== flags ||
      local.compressed !== compressed ||
      local.uncompressed !== uncompressed ||
      local.dataEnd > localEnd
    ) {
      unreadable();
    }
    seen.add(offset);
    at = next;
  }
  if (at !== cdEnd || seen.size !== entries.length) unreadable();
}

/** Inflates one entry and stops once the output would pass `cap`. */
async function inflateCapped(
  method: number,
  compressed: Uint8Array,
  cap: number,
): Promise<Uint8Array> {
  if (compressed.byteLength > cap) throw new AppError('validation', 'That file is too large');
  if (method === 0) return compressed;
  if (method !== 8) unreadable();
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let tooBig = false;
  const payload = new Uint8Array(compressed);
  const writing = (async () => {
    try {
      await writer.write(payload);
      await writer.close();
    } catch {
      // The reader stopped early.
    }
  })();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        tooBig = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
    }
  } catch (err) {
    await writing.catch(() => undefined);
    if (err instanceof AppError) throw err;
    unreadable();
  }
  await writing.catch(() => undefined);
  if (tooBig) throw new AppError('validation', 'That file is too large');
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** Every entry's real inflated bytes, capped as a total. XML parts are also capped before parsing. */
async function readZip(
  bytes: Uint8Array,
  limits: OfficeReadLimits,
): Promise<Map<string, Uint8Array>> {
  assertZipSafe(bytes, limits);
  const { entries, localEnd } = zipEntries(bytes, limits);
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    const inflated = await inflateCapped(
      entry.method,
      entry.data,
      limits.maxZipUncompressed - total,
    );
    total += inflated.byteLength;
    if (total > limits.maxZipUncompressed)
      throw new AppError('validation', 'That file is too large');
    files.set(entry.name, inflated);
  }
  // Size is decided first. A directory that leaves those entries is refused before any caller reopens the file.
  assertCentralDirectory(bytes, entries, localEnd, limits);
  return files;
}

function xmlText(bytes: Uint8Array, limits: OfficeReadLimits): string {
  const xml = new TextDecoder().decode(bytes);
  if (xml.length > limits.maxXmlChars) throw new AppError('validation', 'That file is too large');
  return xml;
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

async function extractPdf(
  bytes: Uint8Array,
  limits: OfficeReadLimits,
): Promise<{ text: string; pageCount: number }> {
  // pdf.js detaches the buffer it is given. The caller still needs its own copy.
  const copy = copyBytes(bytes);
  const read = async () => {
    const doc = await getDocumentProxy(copy, { maxImageSize: limits.maxImagePixels });
    try {
      if (doc.numPages > limits.maxPdfPages)
        throw new AppError('validation', 'That file is too large');
      const { text } = await extractText(doc, { mergePages: true });
      return {
        text: (Array.isArray(text) ? text.join('\n') : text).trim(),
        pageCount: doc.numPages,
      };
    } finally {
      const closer = doc as { destroy?: () => Promise<void> | void };
      try {
        await closer.destroy?.();
      } catch {
        // The text is already in hand.
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<{ text: string; pageCount: number }>((_, reject) => {
        timer = setTimeout(() => reject(new Error('pdf timeout')), PDF_TIMEOUT_MS);
      }),
    ]);
  } catch (err) {
    if (err instanceof AppError) throw err;
    return unreadable();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

/**
 * A stored zip of the files the capped reader already accepted.
 * The Word parser is given this archive, not the upload, so a second end record or a gap
 * cannot point it at bytes the cap did not inflate.
 */
function rebuildStoredZip(files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const names = [...files.keys()].sort();
  const locals: Uint8Array[] = [];
  const records: Uint8Array[] = [];
  let offset = 0;
  for (const name of names) {
    const data = files.get(name) ?? new Uint8Array();
    const nameBytes = new TextEncoder().encode(name);
    // A longer name does not fit in the uint16 length. The leftover bytes would be the next record.
    if (nameBytes.length > 0xffff) unreadable();
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const localView = new DataView(local.buffer);
    const sum = crc32(data);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint32(14, sum, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    locals.push(local);
    const record = new Uint8Array(46 + nameBytes.length);
    const recordView = new DataView(record.buffer);
    recordView.setUint32(0, 0x02014b50, true);
    recordView.setUint16(4, 20, true);
    recordView.setUint16(6, 20, true);
    recordView.setUint32(16, sum, true);
    recordView.setUint32(20, data.length, true);
    recordView.setUint32(24, data.length, true);
    recordView.setUint16(28, nameBytes.length, true);
    recordView.setUint32(42, offset, true);
    record.set(nameBytes, 46);
    records.push(record);
    offset += local.length;
  }
  const localBytes = locals.reduce((sum, part) => sum + part.length, 0);
  const recordBytes = records.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(localBytes + recordBytes + 22);
  let at = 0;
  for (const part of locals) {
    out.set(part, at);
    at += part.length;
  }
  for (const part of records) {
    out.set(part, at);
    at += part.length;
  }
  const end = new DataView(out.buffer);
  end.setUint32(at, 0x06054b50, true);
  end.setUint16(at + 8, names.length, true);
  end.setUint16(at + 10, names.length, true);
  end.setUint32(at + 12, recordBytes, true);
  end.setUint32(at + 16, localBytes, true);
  return out;
}

/** A streamed media part may inflate up to this, then the bytes are dropped. */
const DOCX_STREAMED_ENTRY_BYTES = 32 * 1024 * 1024;

function docxTextPart(name: string): boolean {
  return name.endsWith('.xml') || name.endsWith('.rels');
}

/**
 * A deflated non-text part the office walk refuses before inflate.
 * The walk adds the declared size. A compressed blob already over the retained
 * cap is the same refusal inside inflate. Zip64 markers stay on that walk.
 */
function docxHasOversizedDeflate(bytes: Uint8Array, limits: OfficeReadLimits): boolean {
  if (bytes.byteLength < 30 || bytes.byteLength > MAX_KNOWLEDGE_BYTES) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset + 30 <= bytes.byteLength) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const method = view.getUint16(offset + 8, true);
    const compressed = view.getUint32(offset + 18, true);
    const rawSize = view.getUint32(offset + 22, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const next = nameStart + nameLen + extraLen + compressed;
    if (next < nameStart || next > bytes.byteLength) return false;
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));
    const overCap =
      (compressed !== 0xffffffff && compressed > limits.maxZipUncompressed) ||
      (rawSize !== 0xffffffff && rawSize > limits.maxZipUncompressed);
    if (method === 8 && overCap && !docxTextPart(name)) return true;
    offset = next;
  }
  return false;
}

/**
 * Inflates one part and keeps none of the output. 16 KiB writes stop the
 * decompressor from holding the whole part. The caller already refused a
 * declared size past `cap`.
 */
async function discardInflate(compressed: Uint8Array, cap: number): Promise<void> {
  if (compressed.byteLength > MAX_KNOWLEDGE_BYTES)
    throw new AppError('validation', 'That file is too large');
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  let total = 0;
  let tooBig = false;
  const writing = (async () => {
    try {
      const step = 16 * 1024;
      for (let offset = 0; offset < compressed.byteLength && !tooBig; offset += step) {
        const view = compressed.subarray(offset, Math.min(offset + step, compressed.byteLength));
        const chunk = new Uint8Array(view.byteLength);
        chunk.set(view);
        await writer.write(chunk);
      }
      await writer.close();
    } catch {
      // The reader stopped early.
    }
  })();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        tooBig = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } catch (err) {
    await writing.catch(() => undefined);
    if (err instanceof AppError) throw err;
    unreadable();
  }
  await writing.catch(() => undefined);
  if (tooBig) throw new AppError('validation', 'That file is too large');
}

/**
 * Same local-header and central-directory checks as the office reader.
 * A deflated non-text part over the retained cap is counted and dropped,
 * so the rebuilt archive mammoth reads does not copy that part.
 */
async function readDocxDroppingOversizedDeflate(
  bytes: Uint8Array,
  limits: OfficeReadLimits,
): Promise<Map<string, Uint8Array>> {
  const { entries, localEnd } = zipEntries(bytes, limits);
  const files = new Map<string, Uint8Array>();
  let declared = 0;
  let inflatedTotal = 0;
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    if (entry.compressed > 0 && entry.uncompressed / entry.compressed > limits.maxZipRatio) {
      throw new AppError('validation', 'That file is too large');
    }
    const streamed =
      entry.method === 8 &&
      !docxTextPart(entry.name) &&
      ((entry.compressed !== 0xffffffff && entry.data.byteLength > limits.maxZipUncompressed) ||
        (entry.uncompressed !== 0xffffffff && entry.uncompressed > limits.maxZipUncompressed));
    if (streamed) {
      if (entry.uncompressed > DOCX_STREAMED_ENTRY_BYTES) {
        throw new AppError('validation', 'That file is too large');
      }
      await discardInflate(entry.data, DOCX_STREAMED_ENTRY_BYTES);
      continue;
    }
    declared += entry.uncompressed + new TextEncoder().encode(entry.name).length;
    if (declared > limits.maxZipUncompressed)
      throw new AppError('validation', 'That file is too large');
    const inflated = await inflateCapped(
      entry.method,
      entry.data,
      limits.maxZipUncompressed - inflatedTotal,
    );
    inflatedTotal += inflated.byteLength;
    if (inflatedTotal > limits.maxZipUncompressed)
      throw new AppError('validation', 'That file is too large');
    files.set(entry.name, inflated);
  }
  assertCentralDirectory(bytes, entries, localEnd, limits);
  return files;
}

async function extractDocx(bytes: Uint8Array, limits: OfficeReadLimits): Promise<string> {
  const files = docxHasOversizedDeflate(bytes, limits)
    ? await readDocxDroppingOversizedDeflate(bytes, limits)
    : await readZip(bytes, limits);
  const document = files.get('word/document.xml');
  if (document) xmlText(document, limits);
  // The browser build (what Workers resolve) accepts arrayBuffer and rejects buffer.
  const packed = rebuildStoredZip(files);
  try {
    const arrayBuffer = packed.buffer.slice(
      packed.byteOffset,
      packed.byteOffset + packed.byteLength,
    ) as ArrayBuffer;
    const result = await mammoth.extractRawText({ arrayBuffer });
    return result.value.trim();
  } catch {
    unreadable();
  }
}

function attr(attrs: string, name: string): string {
  const key = `${name}="`;
  const at = attrs.indexOf(key);
  if (at === -1) return '';
  const start = at + key.length;
  const end = attrs.indexOf('"', start);
  return end === -1 ? '' : attrs.slice(start, end);
}

function collectText(inner: string, tag: string, limits: OfficeReadLimits): string[] {
  const parts: string[] = [];
  const open = `<${tag}`;
  const close = `</${tag}>`;
  let cursor = 0;
  while (cursor < inner.length) {
    const at = inner.indexOf(open, cursor);
    if (at === -1) break;
    const start = inner.indexOf('>', at);
    if (start === -1) break;
    const end = inner.indexOf(close, start);
    if (end === -1) break;
    parts.push(decodeXml(inner.slice(start + 1, end)));
    if (parts.length > limits.maxXmlMatches)
      throw new AppError('validation', 'That file is too large');
    cursor = end + close.length;
  }
  return parts;
}

function sharedFromXml(xml: string, limits: OfficeReadLimits): string[] {
  if (xml.length > limits.maxXmlChars) throw new AppError('validation', 'That file is too large');
  const items: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const at = xml.indexOf('<si', cursor);
    if (at === -1) break;
    const start = xml.indexOf('>', at);
    if (start === -1) break;
    const end = xml.indexOf('</si>', start);
    if (end === -1) break;
    items.push(collectText(xml.slice(start + 1, end), 't', limits).join(''));
    if (items.length > limits.maxXmlMatches)
      throw new AppError('validation', 'That file is too large');
    cursor = end + 5;
  }
  return items;
}

function cellValue(
  attrs: string,
  inner: string,
  shared: readonly string[],
  limits: OfficeReadLimits,
): string {
  const type = attr(attrs, 't');
  if (type === 'inlineStr') return collectText(inner, 't', limits).join('');
  const raw = decodeXml(collectText(inner, 'v', limits).join(''));
  if (type === 's') return shared[Number(raw)] ?? '';
  return raw;
}

/** One forward pass over rows and cells. An unclosed tag ends the scan. */
function worksheetLines(
  xml: string,
  shared: readonly string[],
  limits: OfficeReadLimits,
): string[] {
  if (xml.length > limits.maxXmlChars) throw new AppError('validation', 'That file is too large');
  const lines: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const rowAt = xml.indexOf('<row', cursor);
    if (rowAt === -1) break;
    const rowStart = xml.indexOf('>', rowAt);
    if (rowStart === -1) break;
    const rowEnd = xml.indexOf('</row>', rowStart);
    if (rowEnd === -1) break;
    const row = xml.slice(rowStart + 1, rowEnd);
    const values: string[] = [];
    let cellAt = 0;
    while (cellAt < row.length) {
      const at = row.indexOf('<c', cellAt);
      if (at === -1) break;
      const start = row.indexOf('>', at);
      if (start === -1) break;
      const end = row.indexOf('</c>', start);
      if (end === -1) break;
      const value = cellValue(row.slice(at + 2, start), row.slice(start + 1, end), shared, limits);
      if (value !== '') values.push(value);
      if (values.length > limits.maxXmlMatches)
        throw new AppError('validation', 'That file is too large');
      cellAt = end + 4;
    }
    if (values.length > 0) lines.push(values.join('\t'));
    if (lines.length > limits.maxXmlMatches)
      throw new AppError('validation', 'That file is too large');
    cursor = rowEnd + 6;
  }
  return lines;
}

/** sheet2 before sheet10. A plain string sort reads the tenth part first. */
function numberedParts(names: Iterable<string>, pattern: RegExp): string[] {
  return [...names]
    .filter((name) => pattern.test(name))
    .sort((left, right) => {
      const a = Number(pattern.exec(left)?.[1]);
      const b = Number(pattern.exec(right)?.[1]);
      return a - b;
    });
}

/** Worksheet text from the package XML: inline strings, shared strings and plain values. */
async function extractXlsx(bytes: Uint8Array, limits: OfficeReadLimits): Promise<string> {
  try {
    const files = await readZip(bytes, limits);
    const shared = sharedFromXml(
      xmlText(files.get('xl/sharedStrings.xml') ?? new Uint8Array(), limits),
      limits,
    );
    const names = numberedParts(files.keys(), /^xl\/worksheets\/sheet(\d+)\.xml$/);
    const lines: string[] = [];
    for (const name of names) {
      const file = files.get(name);
      if (!file) continue;
      lines.push(...worksheetLines(xmlText(file, limits), shared, limits));
    }
    return lines.join('\n').trim();
  } catch (err) {
    if (err instanceof AppError) throw err;
    unreadable();
  }
}

async function extractPptx(bytes: Uint8Array, limits: OfficeReadLimits): Promise<string> {
  try {
    const files = await readZip(bytes, limits);
    const names = numberedParts(files.keys(), /^ppt\/slides\/slide(\d+)\.xml$/);
    const lines: string[] = [];
    for (const name of names) {
      const file = files.get(name);
      if (!file) continue;
      lines.push(...collectText(xmlText(file, limits), 'a:t', limits));
      const number = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name)?.[1];
      const notes = number ? files.get(`ppt/notesSlides/notesSlide${number}.xml`) : undefined;
      if (notes) lines.push(...collectText(xmlText(notes, limits), 'a:t', limits));
    }
    return lines.join('\n').trim();
  } catch (err) {
    if (err instanceof AppError) throw err;
    unreadable();
  }
}

/**
 * Invalid UTF-8 is refused. A replacement character would re-encode to three bytes and can
 * wrap a 16-bit name length.
 */
function zipName(bytes: Uint8Array, limits: OfficeReadLimits): string {
  try {
    const name = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    if (bytes.byteLength > limits.maxZipNameBytes) {
      throw new AppError('validation', 'That file is too large');
    }
    return name;
  } catch (err) {
    if (err instanceof AppError) throw err;
    unreadable();
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
      .decode(bytes)
      .replace(/^\uFEFF/, '');
  } catch {
    unreadable();
  }
}

/** A missing, negative, or non-finite value uses the default. A larger value is the default. */
function tighten(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) return fallback;
  return Math.min(value, fallback);
}

function clampDocxLimits(limits: ParserLimits): ParserLimits {
  return {
    maxBytes: tighten(limits.maxBytes, MAX_KNOWLEDGE_BYTES),
    maxBlocks: tighten(limits.maxBlocks, OFFICE_READ_LIMITS.maxXmlMatches),
    maxCharsPerPage: tighten(limits.maxCharsPerPage, OFFICE_READ_LIMITS.maxXmlChars),
    maxPages: tighten(limits.maxPages, OFFICE_READ_LIMITS.maxPdfPages),
    maxZipEntries: tighten(limits.maxZipEntries, OFFICE_READ_LIMITS.maxZipEntries),
    maxZipUncompressed: tighten(limits.maxZipUncompressed, OFFICE_READ_LIMITS.maxZipUncompressed),
    maxZipRatio: tighten(limits.maxZipRatio, OFFICE_READ_LIMITS.maxZipRatio),
    maxZipNameBytes: tighten(limits.maxZipNameBytes, OFFICE_READ_LIMITS.maxZipNameBytes),
    maxXmlChars: tighten(limits.maxXmlChars, OFFICE_READ_LIMITS.maxXmlChars),
    maxImagePixels: tighten(limits.maxImagePixels, OFFICE_READ_LIMITS.maxImagePixels),
  };
}

const DOCX_LIMITS: ParserLimits = {
  maxBytes: MAX_KNOWLEDGE_BYTES,
  maxBlocks: OFFICE_READ_LIMITS.maxXmlMatches,
  maxCharsPerPage: OFFICE_READ_LIMITS.maxXmlChars,
  maxPages: OFFICE_READ_LIMITS.maxPdfPages,
  maxZipEntries: OFFICE_READ_LIMITS.maxZipEntries,
  maxZipUncompressed: OFFICE_READ_LIMITS.maxZipUncompressed,
  maxZipRatio: OFFICE_READ_LIMITS.maxZipRatio,
  maxZipNameBytes: OFFICE_READ_LIMITS.maxZipNameBytes,
  maxXmlChars: OFFICE_READ_LIMITS.maxXmlChars,
  maxImagePixels: OFFICE_READ_LIMITS.maxImagePixels,
};

function officeOf(limits: ParserLimits): OfficeReadLimits {
  return {
    maxZipEntries: limits.maxZipEntries ?? OFFICE_READ_LIMITS.maxZipEntries,
    maxZipUncompressed: limits.maxZipUncompressed ?? OFFICE_READ_LIMITS.maxZipUncompressed,
    maxZipRatio: limits.maxZipRatio ?? OFFICE_READ_LIMITS.maxZipRatio,
    maxZipNameBytes: limits.maxZipNameBytes ?? OFFICE_READ_LIMITS.maxZipNameBytes,
    maxXmlChars: limits.maxXmlChars ?? OFFICE_READ_LIMITS.maxXmlChars,
    maxXmlMatches: OFFICE_READ_LIMITS.maxXmlMatches,
    maxPdfPages: limits.maxPages ?? OFFICE_READ_LIMITS.maxPdfPages,
    maxImagePixels: limits.maxImagePixels ?? OFFICE_READ_LIMITS.maxImagePixels,
  };
}

function legacyDocument(input: {
  id: ParsedDocument['parser']['id'];
  version: string;
  engine?: { name: string; revision: string };
  mediaType: SupportedMediaType;
  bytes: Uint8Array;
  sha256: string;
  text: string;
  source: ParsedPage['source'];
  pageCount?: number;
}): ParsedDocument {
  const count = Math.max(1, input.pageCount ?? 1);
  const blank = input.text.trim() === '';
  const pages: ParsedPage[] = Array.from({ length: count }, (_, index) => ({
    n: index + 1,
    source: input.source,
    blank,
    low: false,
    corrected: false,
  }));
  return {
    schema: 1,
    parser: input.engine
      ? { id: input.id, version: input.version, engine: input.engine }
      : { id: input.id, version: input.version },
    mediaType: input.mediaType,
    sha256: input.sha256,
    bytes: input.bytes.byteLength,
    pages,
    blocks: [{ id: 'p1-b1', page: 1, kind: 'text', text: input.text }],
    images: [],
    // The extractor string. Running it through toMarkdown would escape `<` and `&`.
    markdown: input.text,
    warnings: [],
  };
}

function aborted(signal: AbortSignal): void {
  if (signal.aborted) throw new AppError('validation', 'That file could not be read');
}

function createTextParser(): FormatParser {
  return {
    id: 'text',
    version: '1',
    accepts: ['text/plain', 'text/markdown'],
    runtime: 'worker',
    limits: {
      maxBytes: MAX_KNOWLEDGE_BYTES,
      maxBlocks: OFFICE_READ_LIMITS.maxXmlMatches,
      maxCharsPerPage: MAX_KNOWLEDGE_BYTES,
    },
    async parse(bytes, ctx) {
      aborted(ctx.signal);
      return legacyDocument({
        id: 'text',
        version: '1',
        mediaType: 'text/plain',
        bytes,
        sha256: ctx.sha256,
        text: decodeUtf8(bytes),
        source: 'native',
      });
    },
  };
}

export function createDocxParser(limits: ParserLimits): FormatParser {
  const clamped = clampDocxLimits(limits);
  const office = officeOf(clamped);
  return {
    id: 'docx',
    version: '1.13.0',
    accepts: [DOCX],
    runtime: 'worker',
    limits: clamped,
    async parse(bytes, ctx) {
      aborted(ctx.signal);
      const text = await extractDocx(bytes, office);
      return legacyDocument({
        id: 'docx',
        version: '1.13.0',
        engine: { name: 'mammoth', revision: '1.13.0' },
        mediaType: DOCX,
        bytes,
        sha256: ctx.sha256,
        text,
        source: 'native',
      });
    },
  };
}

function createXlsxParser(limits: ParserLimits): FormatParser {
  const office = officeOf(limits);
  return {
    id: 'xlsx',
    version: '1',
    accepts: [XLSX_TYPE],
    runtime: 'worker',
    limits,
    async parse(bytes, ctx) {
      aborted(ctx.signal);
      const text = await extractXlsx(bytes, office);
      return legacyDocument({
        id: 'xlsx',
        version: '1',
        mediaType: XLSX_TYPE,
        bytes,
        sha256: ctx.sha256,
        text,
        source: 'native',
      });
    },
  };
}

function createPptxParser(limits: ParserLimits): FormatParser {
  const office = officeOf(limits);
  return {
    id: 'pptx',
    version: '1',
    accepts: [PPTX],
    runtime: 'worker',
    limits,
    async parse(bytes, ctx) {
      aborted(ctx.signal);
      const text = await extractPptx(bytes, office);
      return legacyDocument({
        id: 'pptx',
        version: '1',
        mediaType: PPTX,
        bytes,
        sha256: ctx.sha256,
        text,
        source: 'native',
      });
    },
  };
}

function createPdfParser(limits: ParserLimits): FormatParser {
  const office = officeOf(limits);
  return {
    id: 'pdf-layer',
    version: '1.9.1',
    accepts: ['application/pdf'],
    runtime: 'worker',
    limits,
    async parse(bytes, ctx) {
      aborted(ctx.signal);
      const extracted = await extractPdf(bytes, office);
      return legacyDocument({
        id: 'pdf-layer',
        version: '1.9.1',
        engine: { name: 'unpdf', revision: '1.9.1' },
        mediaType: 'application/pdf',
        bytes,
        sha256: ctx.sha256,
        text: extracted.text,
        source: 'layer',
        pageCount: extracted.pageCount,
      });
    },
  };
}

export const docxParser = createDocxParser(DOCX_LIMITS);

const workerRegistry = createParserRegistry([
  createTextParser(),
  createPdfParser(DOCX_LIMITS),
  docxParser,
  createXlsxParser(DOCX_LIMITS),
  createPptxParser(DOCX_LIMITS),
]);

const SUPPORTED = new Set<string>([
  'text/plain',
  'text/markdown',
  'application/pdf',
  DOCX,
  XLSX_TYPE,
  PPTX,
]);

function asSupported(mediaType: string): SupportedMediaType | null {
  if (mediaType === 'text/x-markdown') return 'text/markdown';
  if (SUPPORTED.has(mediaType)) return mediaType as SupportedMediaType;
  return null;
}

/**
 * The registry entry for a type the caller already decided. Sniff is not used here:
 * the upload path still decides the type, and this function keeps that decision.
 */
export async function parseKnowledgeDocument(
  bytes: Uint8Array,
  mediaType: string,
): Promise<ParsedDocument> {
  const supported = asSupported(mediaType);
  if (!supported) throw new AppError('validation', 'That file type is not supported');
  const sniffed: Sniffed = {
    ok: true,
    mediaType: supported,
    via: supported === 'text/plain' || supported === 'text/markdown' ? 'utf8' : 'magic',
  };
  const resolved = workerRegistry.resolve(sniffed, 'worker');
  if (!('parse' in resolved)) throw new AppError('validation', resolved.message);
  // One text parser accepts both plain text and markdown. The stored type is the one the caller named.
  if (resolved.id === 'text') {
    return legacyDocument({
      id: 'text',
      version: '1',
      mediaType: supported,
      bytes,
      sha256: await sha256HexBytes(bytes),
      text: decodeUtf8(bytes),
      source: 'native',
    });
  }
  return resolved.parse(bytes, {
    signal: new AbortController().signal,
    sha256: await sha256HexBytes(bytes),
  });
}

/**
 * Plain text for a supported media type. Unsupported types and unreadable files throw `validation`.
 * This is the parser later slices call; `extractDocument` is the same function.
 */
export async function parseDocument(bytes: Uint8Array, mediaType: string): Promise<string> {
  return (await parseKnowledgeDocument(bytes, mediaType)).markdown;
}

export const extractDocument = parseDocument;
