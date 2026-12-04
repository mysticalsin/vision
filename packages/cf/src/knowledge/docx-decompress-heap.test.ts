/**
 * Peak heap on the docx decompress path for one deflated part just under the 25 MiB upload.
 * The figure is heapUsed + external, sampled every millisecond, after a forced GC when
 * node was started with --expose-gc. The fixture is generated. It is not a customer document.
 */
import { createCipheriv } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MAX_KNOWLEDGE_BYTES, parseDocument } from './parse.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PHRASE = 'Harbour quay';
/** 96 MiB. The isolate limit is 128 MiB, and this line leaves a quarter free. */
const HEAP_BOUND = 100_663_296;

const DOC_XML = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${PHRASE}</w:t></w:r></w:p></w:body></w:document>`,
);

function heapBytes(): number {
  const usage = process.memoryUsage();
  return usage.heapUsed + usage.external;
}

function collect(): void {
  const gc = (globalThis as { gc?: () => void }).gc;
  gc?.();
}

function storedPart(name: string, data: Buffer): Buffer {
  const nameBytes = Buffer.from(name);
  const out = Buffer.alloc(30 + nameBytes.length + data.length);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint32(18, data.length, true);
  view.setUint32(22, data.length, true);
  view.setUint16(26, nameBytes.length, true);
  out.set(nameBytes, 30);
  out.set(data, 30 + nameBytes.length);
  return out;
}

function centralPart(
  name: string,
  method: number,
  compressed: number,
  uncompressed: number,
  offset: number,
): Buffer {
  const nameBytes = Buffer.from(name);
  const out = Buffer.alloc(46 + nameBytes.length);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(10, method, true);
  view.setUint32(20, compressed, true);
  view.setUint32(24, uncompressed, true);
  view.setUint16(28, nameBytes.length, true);
  view.setUint32(42, offset, true);
  out.set(nameBytes, 46);
  return out;
}

/**
 * One deflated non-text part just under the 25 MiB upload. Level 0 keeps the
 * compressed size next to the real inflate size, under the upload cap.
 */
function deflatedMediaUpload(): Uint8Array {
  const rawSize = MAX_KNOWLEDGE_BYTES - 16 * 1024;
  const raw = Buffer.allocUnsafe(rawSize);
  const key = Buffer.alloc(32, 1);
  const iv = Buffer.alloc(16, 7);
  const cipher = createCipheriv('aes-256-ctr', key, iv);
  const stream = cipher.update(Buffer.alloc(rawSize));
  cipher.final();
  raw.set(stream);
  const compressed = deflateRawSync(raw, { level: 0 });
  const name = Buffer.from('word/media/blob.bin');
  const media = Buffer.alloc(30 + name.length + compressed.length);
  const view = new DataView(media.buffer, media.byteOffset, media.byteLength);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(8, 8, true);
  view.setUint32(18, compressed.length, true);
  view.setUint32(22, raw.length, true);
  view.setUint16(26, name.length, true);
  media.set(name, 30);
  media.set(compressed, 30 + name.length);
  const doc = storedPart('word/document.xml', DOC_XML);
  const locals = Buffer.concat([doc, media]);
  const cd = Buffer.concat([
    centralPart('word/document.xml', 0, DOC_XML.length, DOC_XML.length, 0),
    centralPart('word/media/blob.bin', 8, compressed.length, raw.length, doc.length),
  ]);
  const eocd = Buffer.alloc(22);
  const end = new DataView(eocd.buffer);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 2, true);
  end.setUint16(10, 2, true);
  end.setUint32(12, cd.length, true);
  end.setUint32(16, locals.length, true);
  const bytes = new Uint8Array(locals.length + cd.length + eocd.length);
  bytes.set(locals, 0);
  bytes.set(cd, locals.length);
  bytes.set(eocd, locals.length + cd.length);
  return bytes;
}

async function peakDuring(bytes: Uint8Array): Promise<number> {
  collect();
  await new Promise((resolve) => setImmediate(resolve));
  collect();
  let peak = heapBytes();
  const timer = setInterval(() => {
    peak = Math.max(peak, heapBytes());
  }, 1);
  try {
    const text = await parseDocument(bytes, DOCX);
    if (!text.includes(PHRASE)) throw new Error('inflate path did not return the document text');
    return Math.max(peak, heapBytes());
  } finally {
    clearInterval(timer);
  }
}

describe('docx decompress heap', () => {
  it('refuses a streamed part whose declared size is past 32 MiB', async () => {
    const compressed = new Uint8Array(8 * 1024 * 1024 + 1);
    const declared = 33 * 1024 * 1024;
    expect(declared / compressed.byteLength).toBeLessThanOrEqual(100);
    const name = Buffer.from('word/media/blob.bin');
    const media = Buffer.alloc(30 + name.length + compressed.byteLength);
    const view = new DataView(media.buffer, media.byteOffset, media.byteLength);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(8, 8, true);
    view.setUint32(18, compressed.byteLength, true);
    view.setUint32(22, declared, true);
    view.setUint16(26, name.length, true);
    media.set(name, 30);
    media.set(compressed, 30 + name.length);
    const doc = storedPart('word/document.xml', DOC_XML);
    const locals = Buffer.concat([doc, media]);
    const cd = Buffer.concat([
      centralPart('word/document.xml', 0, DOC_XML.length, DOC_XML.length, 0),
      centralPart('word/media/blob.bin', 8, compressed.byteLength, declared, doc.length),
    ]);
    const eocd = Buffer.alloc(22);
    const end = new DataView(eocd.buffer);
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, 2, true);
    end.setUint16(10, 2, true);
    end.setUint32(12, cd.length, true);
    end.setUint32(16, locals.length, true);
    const bytes = new Uint8Array(locals.length + cd.length + eocd.length);
    bytes.set(locals, 0);
    bytes.set(cd, locals.length);
    bytes.set(eocd, locals.length + cd.length);
    await expect(parseDocument(bytes, DOCX)).rejects.toThrow(/^That file is too large$/);
  });

  it('returns the document text when the declared size is over the cap and the compressed size is not', async () => {
    const rawSize = 12 * 1024 * 1024;
    const raw = Buffer.alloc(rawSize);
    const window = 32 * 1024;
    const noise = 6 * 1024;
    const key = Buffer.alloc(32, 3);
    const iv = Buffer.alloc(16, 9);
    const cipher = createCipheriv('aes-256-ctr', key, iv);
    const stream = cipher.update(Buffer.alloc(rawSize));
    cipher.final();
    for (let offset = 0; offset < raw.length; offset += window) {
      raw.set(stream.subarray(offset, Math.min(offset + noise, raw.length)), offset);
    }
    const compressed = deflateRawSync(raw, { level: 6 });
    expect(compressed.length).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(raw.length / compressed.length).toBeLessThanOrEqual(100);
    const name = Buffer.from('word/media/blob.bin');
    const media = Buffer.alloc(30 + name.length + compressed.length);
    const view = new DataView(media.buffer, media.byteOffset, media.byteLength);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(8, 8, true);
    view.setUint32(18, compressed.length, true);
    view.setUint32(22, raw.length, true);
    view.setUint16(26, name.length, true);
    media.set(name, 30);
    media.set(compressed, 30 + name.length);
    const doc = storedPart('word/document.xml', DOC_XML);
    const locals = Buffer.concat([doc, media]);
    const cd = Buffer.concat([
      centralPart('word/document.xml', 0, DOC_XML.length, DOC_XML.length, 0),
      centralPart('word/media/blob.bin', 8, compressed.length, raw.length, doc.length),
    ]);
    const eocd = Buffer.alloc(22);
    const end = new DataView(eocd.buffer);
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, 2, true);
    end.setUint16(10, 2, true);
    end.setUint32(12, cd.length, true);
    end.setUint32(16, locals.length, true);
    const bytes = new Uint8Array(locals.length + cd.length + eocd.length);
    bytes.set(locals, 0);
    bytes.set(cd, locals.length);
    bytes.set(eocd, locals.length + cd.length);
    expect(bytes.byteLength).toBeLessThanOrEqual(MAX_KNOWLEDGE_BYTES);
    expect(await parseDocument(bytes, DOCX)).toContain(PHRASE);
  });

  it('samples peak heap for one 25 MiB deflated part', async () => {
    const bytes = deflatedMediaUpload();
    expect(bytes.byteLength).toBeGreaterThan(24 * 1024 * 1024);
    expect(bytes.byteLength).toBeLessThanOrEqual(MAX_KNOWLEDGE_BYTES);
    // The absolute figure needs a forced GC. Without one, the fixture's own
    // copies are still in the heap and are not the decompress path.
    const gc = (globalThis as { gc?: () => void }).gc;
    if (typeof gc !== 'function') {
      expect(await parseDocument(bytes, DOCX)).toContain(PHRASE);
      return;
    }
    const peak = await peakDuring(bytes);
    console.log(`docx 25MiB deflate heap peak=${peak}`);
    expect(peak).toBeLessThanOrEqual(HEAP_BOUND);
  }, 60_000);
});
