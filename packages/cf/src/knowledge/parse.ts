// The browser bundle has no types of its own. This names the module for the checker.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./mammoth-browser.d.ts" />
/**
 * Turns an uploaded file into plain text. PDF uses unpdf, DOCX uses mammoth, and XLSX and PPTX
 * are read from their XML with JSZip. TXT and MD are decoded as UTF-8.
 * A library error becomes a fixed validation message: the bytes are not repeated.
 */

import { AppError } from '@vision/core';
import mammoth from 'mammoth/mammoth.browser.js';
import { extractText, getDocumentProxy } from 'unpdf';

const MAX_ZIP_ENTRIES = 64;
// Declared payload sizes and entry name bytes both count toward this cap.
const MAX_ZIP_UNCOMPRESSED = 8 * 1024 * 1024;
const MAX_ZIP_RATIO = 100;
// A package path fits in 1024 bytes, far under the 16-bit length a zip record can store.
const MAX_ZIP_NAME_BYTES = 1024;
const MAX_XML_CHARS = 1_000_000;
const MAX_XML_MATCHES = 5_000;
const MAX_PDF_PAGES = 200;
const PDF_MAX_IMAGE_PIXELS = 4_000_000;
const PDF_TIMEOUT_MS = 20_000;

export const MAX_KNOWLEDGE_BYTES = 25 * 1024 * 1024;

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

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
function assertZipSafe(bytes: Uint8Array): void {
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
    if (entries > MAX_ZIP_ENTRIES) throw new AppError('validation', 'That file is too large');
    if ((flags & 0x08) !== 0 || compressed === 0xffffffff || rawSize === 0xffffffff) {
      throw new AppError('validation', 'That file could not be read');
    }
    if (compressed > 0 && rawSize / compressed > MAX_ZIP_RATIO) {
      throw new AppError('validation', 'That file is too large');
    }
    uncompressed += rawSize + nameLen;
    if (uncompressed > MAX_ZIP_UNCOMPRESSED)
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
function zipEntries(bytes: Uint8Array): { entries: ZipEntry[]; localEnd: number } {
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
    const name = zipName(bytes.subarray(nameStart, nameStart + nameLen));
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
    if (entries.length > MAX_ZIP_ENTRIES)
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
    const name = zipName(bytes.subarray(nameStart, nameStart + nameLen));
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
async function readZip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  assertZipSafe(bytes);
  const { entries, localEnd } = zipEntries(bytes);
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    const inflated = await inflateCapped(entry.method, entry.data, MAX_ZIP_UNCOMPRESSED - total);
    total += inflated.byteLength;
    if (total > MAX_ZIP_UNCOMPRESSED) throw new AppError('validation', 'That file is too large');
    files.set(entry.name, inflated);
  }
  // Size is decided first. A directory that leaves those entries is refused before any caller reopens the file.
  assertCentralDirectory(bytes, entries, localEnd);
  return files;
}

function xmlText(bytes: Uint8Array): string {
  const xml = new TextDecoder().decode(bytes);
  if (xml.length > MAX_XML_CHARS) throw new AppError('validation', 'That file is too large');
  return xml;
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

async function extractPdf(bytes: Uint8Array): Promise<string> {
  // pdf.js detaches the buffer it is given. The caller still needs its own copy.
  const copy = copyBytes(bytes);
  const read = async () => {
    const doc = await getDocumentProxy(copy, { maxImageSize: PDF_MAX_IMAGE_PIXELS });
    try {
      if (doc.numPages > MAX_PDF_PAGES) throw new AppError('validation', 'That file is too large');
      const { text } = await extractText(doc, { mergePages: true });
      return (Array.isArray(text) ? text.join('\n') : text).trim();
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
      new Promise<string>((_, reject) => {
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

async function extractDocx(bytes: Uint8Array): Promise<string> {
  const files = await readZip(bytes);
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

function collectText(inner: string, tag: string): string[] {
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
    if (parts.length > MAX_XML_MATCHES) throw new AppError('validation', 'That file is too large');
    cursor = end + close.length;
  }
  return parts;
}

function sharedFromXml(xml: string): string[] {
  if (xml.length > MAX_XML_CHARS) throw new AppError('validation', 'That file is too large');
  const items: string[] = [];
  let cursor = 0;
  while (cursor < xml.length) {
    const at = xml.indexOf('<si', cursor);
    if (at === -1) break;
    const start = xml.indexOf('>', at);
    if (start === -1) break;
    const end = xml.indexOf('</si>', start);
    if (end === -1) break;
    items.push(collectText(xml.slice(start + 1, end), 't').join(''));
    if (items.length > MAX_XML_MATCHES) throw new AppError('validation', 'That file is too large');
    cursor = end + 5;
  }
  return items;
}

function cellValue(attrs: string, inner: string, shared: readonly string[]): string {
  const type = attr(attrs, 't');
  if (type === 'inlineStr') return collectText(inner, 't').join('');
  const raw = decodeXml(collectText(inner, 'v').join(''));
  if (type === 's') return shared[Number(raw)] ?? '';
  return raw;
}

/** One forward pass over rows and cells. An unclosed tag ends the scan. */
function worksheetLines(xml: string, shared: readonly string[]): string[] {
  if (xml.length > MAX_XML_CHARS) throw new AppError('validation', 'That file is too large');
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
      const value = cellValue(row.slice(at + 2, start), row.slice(start + 1, end), shared);
      if (value !== '') values.push(value);
      if (values.length > MAX_XML_MATCHES)
        throw new AppError('validation', 'That file is too large');
      cellAt = end + 4;
    }
    if (values.length > 0) lines.push(values.join('\t'));
    if (lines.length > MAX_XML_MATCHES) throw new AppError('validation', 'That file is too large');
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
async function extractXlsx(bytes: Uint8Array): Promise<string> {
  try {
    const files = await readZip(bytes);
    const shared = sharedFromXml(xmlText(files.get('xl/sharedStrings.xml') ?? new Uint8Array()));
    const names = numberedParts(files.keys(), /^xl\/worksheets\/sheet(\d+)\.xml$/);
    const lines: string[] = [];
    for (const name of names) {
      const file = files.get(name);
      if (!file) continue;
      lines.push(...worksheetLines(xmlText(file), shared));
    }
    return lines.join('\n').trim();
  } catch (err) {
    if (err instanceof AppError) throw err;
    unreadable();
  }
}

async function extractPptx(bytes: Uint8Array): Promise<string> {
  try {
    const files = await readZip(bytes);
    const names = numberedParts(files.keys(), /^ppt\/slides\/slide(\d+)\.xml$/);
    const lines: string[] = [];
    for (const name of names) {
      const file = files.get(name);
      if (!file) continue;
      lines.push(...collectText(xmlText(file), 'a:t'));
      const number = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name)?.[1];
      const notes = number ? files.get(`ppt/notesSlides/notesSlide${number}.xml`) : undefined;
      if (notes) lines.push(...collectText(xmlText(notes), 'a:t'));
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
function zipName(bytes: Uint8Array): string {
  try {
    const name = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    if (bytes.byteLength > MAX_ZIP_NAME_BYTES) {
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

/**
 * Plain text for a supported media type. Unsupported types and unreadable files throw `validation`.
 * This is the parser later slices call; `extractDocument` is the same function.
 */
export async function parseDocument(bytes: Uint8Array, mediaType: string): Promise<string> {
  switch (mediaType) {
    case 'text/plain':
    case 'text/markdown':
    case 'text/x-markdown':
      return decodeUtf8(bytes);
    case 'application/pdf':
      return extractPdf(bytes);
    case DOCX:
      return extractDocx(bytes);
    case XLSX_TYPE:
      return extractXlsx(bytes);
    case PPTX:
      return extractPptx(bytes);
    default:
      throw new AppError('validation', 'That file type is not supported');
  }
}

export const extractDocument = parseDocument;
