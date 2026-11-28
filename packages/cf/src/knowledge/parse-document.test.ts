import { deflateRawSync, inflateRawSync } from 'node:zlib';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import mammoth from 'mammoth/mammoth.browser.js';
import { parseDocument } from '@vision/cf';
import {
  docxFixture,
  mdFixture,
  pdfFixture,
  pptxFixture,
  txtFixture,
  xlsxFixture,
} from './fixtures.js';

const PHRASE = 'Northwind keeps the regional proposal';

describe('parseDocument', () => {
  it('is the reusable parser for every supported file', async () => {
    const files = [
      [txtFixture(), 'text/plain'],
      [mdFixture(), 'text/markdown'],
      [pdfFixture(), 'application/pdf'],
      [docxFixture(), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      [xlsxFixture(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
      [pptxFixture(), 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ] as const;
    for (const [bytes, mediaType] of files) {
      expect(await parseDocument(bytes, mediaType)).toContain(PHRASE);
    }
  });

  it('reads slide 2 before slide 10, and sheet 2 before sheet 10', async () => {
    const slide = (text: string) => `<p:sld><a:t>${text}</a:t></p:sld>`;
    const deck = new JSZip();
    deck.file('ppt/slides/slide10.xml', slide('Tenth'));
    deck.file('ppt/slides/slide2.xml', slide('Second'));
    deck.file('ppt/slides/slide1.xml', slide('First'));
    const pptx = await deck.generateAsync({ type: 'uint8array', compression: 'STORE' });
    expect(
      await parseDocument(
        pptx,
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ),
    ).toBe('First\nSecond\nTenth');

    const book = new JSZip();
    const sheet = (text: string) =>
      `<?xml version="1.0"?><worksheet><sheetData><row><c t="inlineStr"><is><t>${text}</t></is></c></row></sheetData></worksheet>`;
    book.file('xl/worksheets/sheet10.xml', sheet('Tenth'));
    book.file('xl/worksheets/sheet2.xml', sheet('Second'));
    book.file('xl/worksheets/sheet1.xml', sheet('First'));
    const xlsx = await book.generateAsync({ type: 'uint8array', compression: 'STORE' });
    expect(
      await parseDocument(
        xlsx,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ),
    ).toBe('First\nSecond\nTenth');
  });

  it('reads a line break stored as an XML character reference', async () => {
    const book = new JSZip();
    book.file(
      'xl/worksheets/sheet1.xml',
      '<?xml version="1.0"?><worksheet><sheetData><row><c t="inlineStr"><is><t>A&#xA;B&#10;C &amp; D &amp;#10;</t></is></c></row></sheetData></worksheet>',
    );
    const xlsx = await book.generateAsync({ type: 'uint8array', compression: 'STORE' });
    expect(
      await parseDocument(
        xlsx,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ),
    ).toBe('A\nB\nC & D &#10;');
  });

  it('keeps the speaker notes with the slide', async () => {
    const deck = new JSZip();
    deck.file('ppt/slides/slide1.xml', '<p:sld><a:t>Cover</a:t></p:sld>');
    deck.file('ppt/notesSlides/notesSlide1.xml', '<p:notes><a:t>Said on the call</a:t></p:notes>');
    const pptx = await deck.generateAsync({ type: 'uint8array', compression: 'STORE' });
    expect(
      await parseDocument(
        pptx,
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ),
    ).toBe('Cover\nSaid on the call');
  });

  it('rejects a spreadsheet whose local header hides a large inflate', async () => {
    const row = '<row><c t="inlineStr"><is><t>Harbour</t></is></c></row>';
    const xml = `<?xml version="1.0"?><worksheet><sheetData>${row.repeat(200_000)}</sheetData></worksheet>`;
    const zip = new JSZip();
    zip.file('xl/worksheets/sheet1.xml', xml);
    const raw = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const lied = new Uint8Array(raw);
    const view = new DataView(lied.buffer, lied.byteOffset, lied.byteLength);
    let offset = 0;
    while (offset + 30 <= lied.byteLength) {
      if (view.getUint32(offset, true) !== 0x04034b50) break;
      view.setUint32(offset + 22, 100, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      const compressed = view.getUint32(offset + 18, true);
      offset += 30 + nameLen + extraLen + compressed;
    }
    await expect(
      parseDocument(lied, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    ).rejects.toThrow(/too large|could not be read/);
  });

  const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const sheet =
    '<?xml version="1.0"?><worksheet><sheetData><row><c t="inlineStr"><is><t>Hi</t></is></c></row></sheetData></worksheet>';

  function concat(parts: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }

  /** One local header. `declared` is the size the header claims, which can disagree with `payload`. */
  function localEntry(
    name: string,
    method: number,
    payload: Uint8Array,
    declared: number,
    flags = 0,
  ): Uint8Array {
    const nameBytes = new TextEncoder().encode(name);
    const out = new Uint8Array(30 + nameBytes.length + payload.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(6, flags, true);
    view.setUint16(8, method, true);
    view.setUint32(18, payload.length, true);
    view.setUint32(22, declared, true);
    out.set(nameBytes, 30);
    view.setUint16(26, nameBytes.length, true);
    out.set(payload, 30 + nameBytes.length);
    return out;
  }

  function sheetEntry(): Uint8Array {
    const payload = new TextEncoder().encode(sheet);
    return localEntry('xl/worksheets/sheet1.xml', 0, payload, payload.length);
  }

  it('rejects a zip past the entry cap', async () => {
    // The last header carries a data descriptor. The entry-count check is the one that reports
    // the size error; without it this file is refused as unreadable instead.
    const bytes = concat([
      ...Array.from({ length: 64 }, (_, index) =>
        localEntry(`pad-${index}`, 0, Uint8Array.of(index & 0xff), 1),
      ),
      localEntry('xl/worksheets/sheet1.xml', 0, Uint8Array.of(0), 1, 0x08),
    ]);
    await expect(parseDocument(bytes, xlsx)).rejects.toThrow(/too large/);
  });

  it('rejects a zip past the declared ratio cap', async () => {
    const compressed = deflateRawSync(new TextEncoder().encode(sheet));
    const declared = compressed.length * 101;
    expect(declared).toBeLessThan(8 * 1024 * 1024);
    expect(declared / compressed.length).toBeGreaterThan(100);
    await expect(
      parseDocument(localEntry('xl/worksheets/sheet1.xml', 8, compressed, declared), xlsx),
    ).rejects.toThrow(/too large/);
  });

  it('rejects a zip past the declared size cap', async () => {
    const tail = '</sheetData></worksheet>';
    const head =
      '<?xml version="1.0"?><worksheet><sheetData><row><c t="inlineStr"><is><t>Hi</t></is></c></row>';
    const payload = new TextEncoder().encode(head + tail);
    const stored = new Uint8Array(100_000);
    stored.set(payload);
    const declared = 8 * 1024 * 1024 + 1;
    expect(declared / stored.byteLength).toBeLessThanOrEqual(100);
    expect(stored.byteLength).toBeLessThan(8 * 1024 * 1024);
    await expect(
      parseDocument(localEntry('xl/worksheets/sheet1.xml', 0, stored, declared), xlsx),
    ).rejects.toThrow(/too large/);
  });

  it('rejects a payload past the byte cap when the header size stays small', async () => {
    const payload = new Uint8Array(8 * 1024 * 1024 + 1);
    const stored = concat([localEntry('xl/media/pad.bin', 0, payload, 100), sheetEntry()]);
    // An unknown method still has to report the size error. The method is only considered
    // after the compressed length is under the cap.
    const unknown = localEntry('xl/media/pad.bin', 99, payload, 100);
    await expect(parseDocument(stored, xlsx)).rejects.toThrow(/too large/);
    await expect(parseDocument(unknown, xlsx)).rejects.toThrow(/too large/);
  });

  it('rejects a deflate past the output cap when the header ratio stays under the limit', async () => {
    const bomb = new Uint8Array(9 * 1024 * 1024);
    const compressed = deflateRawSync(bomb);
    const declared = compressed.length * 20;
    expect(declared).toBeLessThan(8 * 1024 * 1024);
    expect(declared / compressed.length).toBeLessThanOrEqual(100);
    expect(compressed.length).toBeLessThan(8 * 1024 * 1024);
    await expect(
      parseDocument(localEntry('xl/media/pad.bin', 8, compressed, declared), xlsx),
    ).rejects.toThrow(/too large/);
  });

  it('stops inflating once the output passes the cap', async () => {
    const outputCap = 8 * 1024 * 1024;
    // One decompressor chunk past the cap. The rest of a 9 MiB bomb must not be read.
    const inflateStop = outputCap + 4096;
    const bomb = new Uint8Array(9 * 1024 * 1024);
    const compressed = deflateRawSync(bomb);
    const declared = compressed.length * 20;
    const scope = globalThis as typeof globalThis & {
      DecompressionStream: new (format: string) => {
        writable: WritableStream<Uint8Array>;
        readable: ReadableStream<Uint8Array>;
      };
    };
    const real = scope.DecompressionStream;
    let inflated = 0;
    function Counting(this: unknown, format: string) {
      if (new.target === undefined) throw new TypeError('DecompressionStream');
      const stream = new real(format);
      const source = stream.readable.getReader();
      const readable = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const next = await source.read();
          if (next.done) {
            controller.close();
            return;
          }
          inflated += next.value.byteLength;
          controller.enqueue(next.value);
        },
        cancel(reason) {
          return source.cancel(reason);
        },
      });
      return { writable: stream.writable, readable };
    }
    scope.DecompressionStream = Counting as unknown as typeof real;
    try {
      await expect(
        parseDocument(localEntry('xl/media/pad.bin', 8, compressed, declared), xlsx),
      ).rejects.toThrow(/too large/);
    } finally {
      scope.DecompressionStream = real;
    }
    expect(inflated).toBeGreaterThan(outputCap);
    expect(inflated).toBeLessThanOrEqual(inflateStop);
  });

  it('rejects a deflated spreadsheet whose header ratio is past the limit', async () => {
    const zip = new JSZip();
    zip.file('xl/media/pad.bin', new Uint8Array(9 * 1024 * 1024));
    zip.file(
      'xl/worksheets/sheet1.xml',
      '<?xml version="1.0"?><worksheet><sheetData><row><c t="inlineStr"><is><t>Hi</t></is></c></row></sheetData></worksheet>',
    );
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    await expect(
      parseDocument(bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    ).rejects.toThrow(/too large/);
  });

  function crc32(data: Uint8Array): number {
    let crc = ~0;
    for (const byte of data) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    return ~crc >>> 0;
  }

  function storedLocal(name: string, data: Uint8Array): Uint8Array {
    const nameBytes = new TextEncoder().encode(name);
    const out = new Uint8Array(30 + nameBytes.length + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint32(14, crc32(data), true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    out.set(nameBytes, 30);
    out.set(data, 30 + nameBytes.length);
    return out;
  }

  function centralEntry(name: string, data: Uint8Array, offset: number): Uint8Array {
    const nameBytes = new TextEncoder().encode(name);
    const out = new Uint8Array(46 + nameBytes.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint32(16, crc32(data), true);
    view.setUint32(20, data.length, true);
    view.setUint32(24, data.length, true);
    view.setUint16(28, nameBytes.length, true);
    view.setUint32(42, offset, true);
    out.set(nameBytes, 46);
    return out;
  }

  /** A small stored docx, then a central directory that points past it at a second copy. */
  function docxWithCentralDirectoryPastTheCap(safeText: string, hiddenText: string): Uint8Array {
    const part = (text: string): [string, Uint8Array][] => {
      const enc = (value: string) => new TextEncoder().encode(value);
      return [
        [
          '[Content_Types].xml',
          enc(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
          ),
        ],
        [
          '_rels/.rels',
          enc(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
          ),
        ],
        [
          'word/document.xml',
          enc(
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
          ),
        ],
      ];
    };
    const safe = concat(part(safeText).map(([name, data]) => storedLocal(name, data)));
    const hidden = part(hiddenText);
    const hiddenLocals = hidden.map(([name, data]) => storedLocal(name, data));
    const cdSize = hidden.reduce(
      (sum, [name]) => sum + 46 + new TextEncoder().encode(name).length,
      0,
    );
    let cursor = safe.length + cdSize + 22;
    const directory = concat(
      hidden.map(([name, data]) => {
        const entry = centralEntry(name, data, cursor);
        cursor += storedLocal(name, data).length;
        return entry;
      }),
    );
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, hidden.length, true);
    view.setUint16(10, hidden.length, true);
    view.setUint32(12, directory.length, true);
    view.setUint32(16, safe.length, true);
    return concat([safe, directory, end, concat(hiddenLocals)]);
  }

  const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  async function expectUnread(bytes: Uint8Array): Promise<void> {
    const extract = mammoth.extractRawText;
    let calls = 0;
    mammoth.extractRawText = async (input) => {
      calls += 1;
      return extract.call(mammoth, input);
    };
    try {
      await parseDocument(bytes, DOCX);
      throw new Error('parser accepted the file');
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      expect(message).toBe('That file could not be read');
      expect(calls).toBe(0);
    } finally {
      mammoth.extractRawText = extract;
    }
  }

  it('refuses a docx whose central directory points outside the capped local entries', async () => {
    await expectUnread(docxWithCentralDirectoryPastTheCap('capped reader', 'outside the cap'));
  });

  function u16(value: number): Uint8Array {
    const out = new Uint8Array(2);
    new DataView(out.buffer).setUint16(0, value, true);
    return out;
  }

  function u32(value: number): Uint8Array {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value >>> 0, true);
    return out;
  }

  function u64(value: number): Uint8Array {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setUint32(0, value >>> 0, true);
    return out;
  }

  function wordDocument(text: string): Uint8Array {
    return new TextEncoder().encode(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    );
  }

  function wordPackage(
    text: string,
    extra: { name: string; data: Uint8Array }[] = [],
  ): {
    name: string;
    data: Uint8Array;
  }[] {
    return [
      {
        name: '[Content_Types].xml',
        data: new TextEncoder().encode(
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        ),
      },
      {
        name: '_rels/.rels',
        data: new TextEncoder().encode(
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        ),
      },
      { name: 'word/document.xml', data: wordDocument(text) },
      ...extra,
    ];
  }

  interface LocalPart {
    name: string;
    data: Uint8Array;
    method?: number;
    flags?: number;
    /** Header uncompressed size, when it should disagree with the stored payload. */
    declared?: number;
  }

  interface CentralPart extends LocalPart {
    offset: number;
    compressed?: number;
    uncompressed?: number;
    comment?: Uint8Array;
  }

  function partLocal(part: LocalPart): Uint8Array {
    const nameBytes = new TextEncoder().encode(part.name);
    const out = new Uint8Array(30 + nameBytes.length + part.data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, part.flags ?? 0, true);
    view.setUint16(8, part.method ?? 0, true);
    view.setUint32(14, crc32(part.data), true);
    view.setUint32(18, part.data.length, true);
    view.setUint32(22, part.declared ?? part.data.length, true);
    view.setUint16(26, nameBytes.length, true);
    out.set(nameBytes, 30);
    out.set(part.data, 30 + nameBytes.length);
    return out;
  }

  function centralRecord(part: CentralPart): Uint8Array {
    const nameBytes = new TextEncoder().encode(part.name);
    const compressed = part.compressed ?? part.data.length;
    const uncompressed = part.uncompressed ?? part.declared ?? part.data.length;
    const comment = part.comment ?? new Uint8Array();
    const out = new Uint8Array(46 + nameBytes.length + comment.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, part.flags ?? 0, true);
    view.setUint16(10, part.method ?? 0, true);
    view.setUint32(16, crc32(part.data), true);
    view.setUint32(20, compressed, true);
    view.setUint32(24, uncompressed, true);
    view.setUint16(28, nameBytes.length, true);
    view.setUint16(32, comment.length, true);
    view.setUint32(42, part.offset >>> 0, true);
    out.set(nameBytes, 46);
    if (comment.length > 0) out.set(comment, 46 + nameBytes.length);
    return out;
  }

  function zipPackage(
    locals: LocalPart[],
    records: Uint8Array[],
    options: {
      gap?: number;
      disk?: number;
      startDisk?: number;
      count?: number;
      total?: number;
      cdOffset?: number;
      cdSize?: number;
      trailing?: Uint8Array;
      between?: Uint8Array;
      comment?: Uint8Array;
    } = {},
  ): Uint8Array {
    const localBlob = concat(locals.map((part) => partLocal(part)));
    const gap = new Uint8Array(options.gap ?? 0);
    const directory = concat(records);
    const between = options.between ?? new Uint8Array();
    const trailing = options.trailing ?? new Uint8Array();
    const comment = options.comment ?? new Uint8Array();
    const end = new Uint8Array(22 + comment.length);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(4, options.disk ?? 0, true);
    view.setUint16(6, options.startDisk ?? 0, true);
    view.setUint16(8, options.count ?? records.length, true);
    view.setUint16(10, options.total ?? records.length, true);
    view.setUint32(12, options.cdSize ?? directory.length, true);
    view.setUint32(16, (options.cdOffset ?? localBlob.length + gap.length) >>> 0, true);
    view.setUint16(20, comment.length, true);
    if (comment.length > 0) end.set(comment, 22);
    return concat([localBlob, gap, directory, between, end, trailing]);
  }

  function placed(parts: LocalPart[]): { locals: LocalPart[]; rows: CentralPart[] } {
    let offset = 0;
    const rows: CentralPart[] = [];
    for (const part of parts) {
      rows.push({ ...part, offset });
      offset += partLocal(part).length;
    }
    return { locals: parts, rows };
  }

  it('reads a word file whose directory sits on the end of the capped walk', async () => {
    const { locals, rows } = placed(wordPackage('exact cap'));
    const text = await parseDocument(
      zipPackage(
        locals,
        rows.map((row) => centralRecord(row)),
      ),
      DOCX,
    );
    expect(text).toBe('exact cap');
  });

  it('refuses a directory one byte past the capped walk', async () => {
    const { locals, rows } = placed(wordPackage('one past'));
    await expectUnread(
      zipPackage(
        locals,
        rows.map((row) => centralRecord(row)),
        { gap: 1 },
      ),
    );
  });

  it('refuses a directory that does not start where the capped walk stopped', async () => {
    const { locals, rows } = placed(wordPackage('shifted directory'));
    await expectUnread(
      zipPackage(
        locals,
        rows.map((row) => centralRecord(row)),
        { gap: 8 },
      ),
    );
  });

  it('refuses a central directory hidden in a skipped local payload', async () => {
    const hidden = partLocal({
      name: 'word/document.xml',
      data: wordDocument('hidden past the walk'),
    });
    const padName = new TextEncoder().encode('pad.bin');
    const { locals } = placed([{ name: 'pad.bin', data: hidden }]);
    await expectUnread(
      zipPackage(locals, [
        centralRecord({
          name: 'word/document.xml',
          data: wordDocument('hidden past the walk'),
          offset: 30 + padName.length,
        }),
      ]),
    );
  });

  it('refuses a directory count that is not the walked entry count', async () => {
    const data = wordDocument('total');
    const { locals } = placed([{ name: 'word/document.xml', data }]);
    const record = centralRecord({ name: 'word/document.xml', data, offset: 0 });
    await expectUnread(zipPackage(locals, [record, record], { count: 2, total: 2 }));
  });

  it('refuses a directory offset of 0xffffffff because it is not the walk end', async () => {
    const data = wordDocument('zip64');
    const name = new TextEncoder().encode('word/document.xml');
    const local = partLocal({ name: 'word/document.xml', data });
    const extra = concat([u16(1), u16(8), u64(0)]);
    const record = new Uint8Array(46 + name.length + extra.length);
    const view = new DataView(record.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 45, true);
    view.setUint16(6, 45, true);
    view.setUint32(16, crc32(data), true);
    view.setUint32(20, data.length, true);
    view.setUint32(24, data.length, true);
    view.setUint16(28, name.length, true);
    view.setUint16(30, extra.length, true);
    view.setUint32(42, 0xffffffff, true);
    record.set(name, 46);
    record.set(extra, 46 + name.length);
    const zip64 = concat([
      u32(0x06064b50),
      u64(44),
      u16(45),
      u16(45),
      u32(0),
      u32(0),
      u64(1),
      u64(1),
      u64(record.length),
      u64(local.length),
    ]);
    const locator = concat([u32(0x07064b50), u32(0), u64(local.length + record.length), u32(1)]);
    await expectUnread(
      zipPackage([{ name: 'word/document.xml', data }], [record], {
        count: 1,
        total: 1,
        cdOffset: 0xffffffff,
        between: concat([zip64, locator]),
      }),
    );
  });

  const ZIP64_LOCATOR_SIGNATURE = Uint8Array.of(0x50, 0x4b, 0x06, 0x07);

  /** Final stored deflate block. The compressed bytes contain `payload` literally. */
  function deflateStored(payload: Uint8Array): Uint8Array {
    const out = new Uint8Array(5 + payload.length);
    const view = new DataView(out.buffer);
    out[0] = 0x01;
    view.setUint16(1, payload.length, true);
    view.setUint16(3, payload.length ^ 0xffff, true);
    out.set(payload, 5);
    return out;
  }

  function signatureHits(bytes: Uint8Array, signature: Uint8Array): number[] {
    const hits: number[] = [];
    for (let at = 0; at + signature.length <= bytes.length; at++) {
      if (signature.every((byte, index) => bytes[at + index] === byte)) hits.push(at);
    }
    return hits;
  }

  /**
   * The end-record search matches PK\x05\x06, not PK\x06\x07. These fixtures pin
   * that the locator signature still parses in stored bytes, a file name, a
   * comment, or the 20 bytes before an end record that already names the capped walk.
   */
  function endRecordOffset(bytes: Uint8Array): number {
    return bytes.length - 22;
  }

  /** Offsets whose end-record comment length reaches the last byte of `bytes`. */
  function finishingEndRecords(bytes: Uint8Array): number[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const start = Math.max(0, bytes.byteLength - 22 - 65535);
    const hits: number[] = [];
    for (let at = start; at <= bytes.byteLength - 22; at++) {
      if (view.getUint32(at, true) !== 0x06054b50) continue;
      const comment = view.getUint16(at + 20, true);
      if (at + 22 + comment === bytes.byteLength) hits.push(at);
    }
    return hits;
  }

  function storedWord(text: string, name: string, data: Uint8Array): Uint8Array {
    const parts: LocalPart[] = [
      ...wordPackage(text),
      { name, data, method: 0, declared: data.length },
    ];
    const { locals, rows } = placed(parts);
    return zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
    );
  }

  it('reads a word file whose compressed entry contains the ZIP64 locator signature', async () => {
    const compressed = deflateStored(ZIP64_LOCATOR_SIGNATURE);
    expect(new Uint8Array(inflateRawSync(compressed))).toEqual(ZIP64_LOCATOR_SIGNATURE);
    const parts: LocalPart[] = [
      ...wordPackage('signed entry'),
      {
        name: 'word/media/blob.bin',
        data: compressed,
        method: 8,
        declared: ZIP64_LOCATOR_SIGNATURE.length,
      },
    ];
    const { locals, rows } = placed(parts);
    const bytes = zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
    );
    const localEnd = locals.reduce((sum, part) => sum + partLocal(part).length, 0);
    const hits = signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE);
    expect(hits).toEqual([localEnd - ZIP64_LOCATOR_SIGNATURE.length]);
    expect(hits[0]).toBeLessThan(localEnd);
    expect(await parseDocument(bytes, DOCX)).toBe('signed entry');
  });

  it('reads a word file whose stored entry starts with the ZIP64 locator signature', async () => {
    const data = new Uint8Array(8);
    data.set(ZIP64_LOCATOR_SIGNATURE, 0);
    const parts: LocalPart[] = [
      ...wordPackage('stored head'),
      { name: 'word/media/blob.bin', data, method: 0, declared: data.length },
    ];
    const { locals, rows } = placed(parts);
    const bytes = zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
    );
    const localEnd = locals.reduce((sum, part) => sum + partLocal(part).length, 0);
    expect(signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE)).toEqual([localEnd - data.length]);
    expect(await parseDocument(bytes, DOCX)).toBe('stored head');
  });

  it('reads a word file whose stored entry ends with the ZIP64 locator signature', async () => {
    const data = new Uint8Array(8);
    data.set(ZIP64_LOCATOR_SIGNATURE, data.length - ZIP64_LOCATOR_SIGNATURE.length);
    const parts: LocalPart[] = [
      ...wordPackage('stored tail'),
      { name: 'word/media/blob.bin', data, method: 0, declared: data.length },
    ];
    const { locals, rows } = placed(parts);
    const bytes = zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
    );
    const localEnd = locals.reduce((sum, part) => sum + partLocal(part).length, 0);
    expect(signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE)).toEqual([
      localEnd - ZIP64_LOCATOR_SIGNATURE.length,
    ]);
    expect(bytes[localEnd - 1]).toBe(0x07);
    expect(await parseDocument(bytes, DOCX)).toBe('stored tail');
  });

  it('reads a word file whose file name contains the ZIP64 locator signature', async () => {
    const name = `word/media/${String.fromCharCode(0x50, 0x4b, 0x06, 0x07)}.bin`;
    const nameBytes = new TextEncoder().encode(name);
    expect(signatureHits(nameBytes, ZIP64_LOCATOR_SIGNATURE)).toEqual(['word/media/'.length]);
    const bytes = storedWord('named mark', name, Uint8Array.of(1));
    expect(signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE).length).toBeGreaterThan(0);
    expect(await parseDocument(bytes, DOCX)).toBe('named mark');
  });

  it('reads a real ZIP64 locator in front of an end record that names the capped walk', async () => {
    const { locals, rows } = placed(wordPackage('real locator'));
    const records = rows.map((row) => centralRecord(row));
    const localEnd = locals.reduce((sum, part) => sum + partLocal(part).length, 0);
    const cdSize = records.reduce((sum, record) => sum + record.length, 0);
    const zip64Record = concat([
      u32(0x06064b50),
      u64(44),
      u16(45),
      u16(45),
      u32(0),
      u32(0),
      u64(records.length),
      u64(records.length),
      u64(cdSize),
      u64(localEnd),
    ]);
    const locator = concat([u32(0x07064b50), u32(0), u64(localEnd + cdSize), u32(1)]);
    expect(locator.subarray(0, 4)).toEqual(ZIP64_LOCATOR_SIGNATURE);
    expect(locator).toHaveLength(20);
    const bytes = zipPackage(locals, records, { between: concat([zip64Record, locator]) });
    const eocd = endRecordOffset(bytes);
    expect(signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE)).toEqual([eocd - 20]);
    expect(await parseDocument(bytes, DOCX)).toBe('real locator');
  });

  it('reads a ZIP64 locator signature at the last offset before the locator slot', async () => {
    const gap = new Uint8Array(21);
    gap.set(ZIP64_LOCATOR_SIGNATURE, 0);
    const { locals, rows } = placed(wordPackage('one before the slot'));
    const bytes = zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
      { between: gap },
    );
    const eocd = endRecordOffset(bytes);
    expect(signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE)).toEqual([eocd - 21]);
    expect(await parseDocument(bytes, DOCX)).toBe('one before the slot');
  });

  it('reads a ZIP64 locator signature in the 20 bytes before the end record', async () => {
    const gap = new Uint8Array(21);
    gap.set(ZIP64_LOCATOR_SIGNATURE, 1);
    const { locals, rows } = placed(wordPackage('in the slot'));
    const bytes = zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
      { between: gap },
    );
    const eocd = endRecordOffset(bytes);
    expect(signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE)).toEqual([eocd - 20]);
    expect(await parseDocument(bytes, DOCX)).toBe('in the slot');
  });

  it('reads an end-record comment that contains the ZIP64 locator signature', async () => {
    const comment = concat([Uint8Array.of(1), ZIP64_LOCATOR_SIGNATURE, Uint8Array.of(2)]);
    const { locals, rows } = placed(wordPackage('end comment'));
    const bytes = zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
      { comment },
    );
    const eocd = bytes.length - 22 - comment.length;
    expect(signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE)).toEqual([eocd + 23]);
    expect(await parseDocument(bytes, DOCX)).toBe('end comment');
  });

  it('reads an end-record comment of 65535 bytes that starts and ends with the ZIP64 locator signature', async () => {
    const comment = new Uint8Array(65535);
    comment.set(ZIP64_LOCATOR_SIGNATURE, 0);
    comment.set(ZIP64_LOCATOR_SIGNATURE, comment.length - ZIP64_LOCATOR_SIGNATURE.length);
    const { locals, rows } = placed(wordPackage('full comment'));
    const bytes = zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
      { comment },
    );
    const eocd = bytes.length - 22 - comment.length;
    expect(eocd).toBe(Math.max(0, bytes.length - 22 - 65535));
    expect(signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE)).toEqual([
      eocd + 22,
      eocd + 22 + comment.length - ZIP64_LOCATOR_SIGNATURE.length,
    ]);
    expect(await parseDocument(bytes, DOCX)).toBe('full comment');
  });

  it('reads the later end record when an earlier one also finishes the file', async () => {
    const pad = new Uint8Array(32);
    const { locals, rows } = placed(wordPackage('later record', [{ name: 'pad.bin', data: pad }]));
    const bytes = zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
    );
    const localEnd = locals.reduce((sum, part) => sum + partLocal(part).length, 0);
    const dataStart = localEnd - pad.length;
    bytes[dataStart] = 0x50;
    bytes[dataStart + 1] = 0x4b;
    bytes[dataStart + 2] = 0x05;
    bytes[dataStart + 3] = 0x06;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint16(dataStart + 4, 1, true);
    const span = bytes.length - 22 - dataStart;
    expect(span).toBeGreaterThanOrEqual(22);
    expect(span).toBeLessThanOrEqual(65535);
    view.setUint16(dataStart + 20, span, true);
    const real = bytes.length - 22;
    expect(finishingEndRecords(bytes)).toEqual([dataStart, real]);
    expect(view.getUint16(dataStart + 4, true)).not.toBe(0);
    expect(view.getUint16(real + 4, true)).toBe(0);
    expect(await parseDocument(bytes, DOCX)).toBe('later record');
  });

  it('reads a central-directory comment that contains the ZIP64 locator signature', async () => {
    const { locals, rows } = placed(wordPackage('directory comment'));
    const bytes = zipPackage(
      locals,
      rows.map((row) =>
        centralRecord(
          row.name === 'word/document.xml' ? { ...row, comment: ZIP64_LOCATOR_SIGNATURE } : row,
        ),
      ),
    );
    const localEnd = locals.reduce((sum, part) => sum + partLocal(part).length, 0);
    const hits = signatureHits(bytes, ZIP64_LOCATOR_SIGNATURE);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toBeGreaterThanOrEqual(localEnd);
    expect(await parseDocument(bytes, DOCX)).toBe('directory comment');
  });

  it('refuses a central-directory name that is not the local name', async () => {
    const { locals, rows } = placed(wordPackage('cd name'));
    await expectUnread(
      zipPackage(
        locals,
        rows.map((row) =>
          centralRecord(
            row.name === 'word/document.xml' ? { ...row, name: 'word/other.xml' } : row,
          ),
        ),
      ),
    );
  });

  it('refuses a compression method that is not the local method', async () => {
    const { locals, rows } = placed(
      wordPackage('method', [{ name: 'pad.bin', data: Uint8Array.of(1, 2, 3, 4) }]),
    );
    await expectUnread(
      zipPackage(
        locals,
        rows.map((row) => centralRecord(row.name === 'pad.bin' ? { ...row, method: 8 } : row)),
      ),
    );
  });

  it('refuses general-purpose flags that are not the local flags', async () => {
    const { locals, rows } = placed(wordPackage('flags'));
    await expectUnread(
      zipPackage(
        locals,
        rows.map((row) =>
          centralRecord(row.name === 'word/document.xml' ? { ...row, flags: 0x800 } : row),
        ),
      ),
    );
  });

  it('refuses a compressed size that is not the local size', async () => {
    const { locals, rows } = placed(
      wordPackage('compressed', [{ name: 'pad.bin', data: Uint8Array.of(1, 2, 3, 4) }]),
    );
    await expectUnread(
      zipPackage(
        locals,
        rows.map((row) => centralRecord(row.name === 'pad.bin' ? { ...row, compressed: 3 } : row)),
      ),
    );
  });

  it('refuses an uncompressed size that is not the local size', async () => {
    const { locals, rows } = placed(
      wordPackage('uncompressed', [{ name: 'pad.bin', data: Uint8Array.of(1, 2, 3, 4) }]),
    );
    await expectUnread(
      zipPackage(
        locals,
        rows.map((row) =>
          centralRecord(row.name === 'pad.bin' ? { ...row, uncompressed: 3 } : row),
        ),
      ),
    );
  });

  it('refuses a zip split across disks', async () => {
    const { locals, rows } = placed(wordPackage('disk'));
    await expectUnread(
      zipPackage(
        locals,
        rows.map((row) => centralRecord(row)),
        { disk: 1, startDisk: 1 },
      ),
    );
  });

  it('refuses a directory that names the same local entry twice', async () => {
    const data = wordDocument('seen');
    const locals = [
      { name: 'word/document.xml', data },
      { name: 'pad.bin', data: Uint8Array.of(9) },
    ];
    const record = centralRecord({ name: 'word/document.xml', data, offset: 0 });
    await expectUnread(zipPackage(locals, [record, record]));
  });

  function endRecord(
    count: number,
    cdSize: number,
    cdOffset: number,
    comment: Uint8Array<ArrayBufferLike> = new Uint8Array(),
  ): Uint8Array {
    const out = new Uint8Array(22 + comment.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, count, true);
    view.setUint16(10, count, true);
    view.setUint32(12, cdSize, true);
    view.setUint32(16, cdOffset, true);
    view.setUint16(20, comment.length, true);
    if (comment.length > 0) out.set(comment, 22);
    return out;
  }

  /** Same part sizes, two different documents. The second parser can be aimed at either copy. */
  function twinArchives(
    safeText: string,
    hiddenText: string,
  ): {
    safeLocals: Uint8Array;
    safeDirectory: Uint8Array;
    hiddenLocals: Uint8Array;
    localEnd: number;
  } {
    const safe = placed(wordPackage(safeText));
    const hidden = placed(wordPackage(hiddenText));
    return {
      safeLocals: concat(safe.locals.map((part) => partLocal(part))),
      safeDirectory: concat(safe.rows.map((row) => centralRecord(row))),
      hiddenLocals: concat(hidden.locals.map((part) => partLocal(part))),
      localEnd: safe.rows.reduce((end, row) => end + partLocal(row).length, 0),
    };
  }

  function absoluteDirectory(text: string, base: number): Uint8Array {
    const { rows } = placed(wordPackage(text));
    return concat(rows.map((row) => centralRecord({ ...row, offset: base + row.offset })));
  }

  it('reads the capped document when a later end record sits in the comment', async () => {
    const safeText = 'capped walk';
    const hiddenText = 'hidden bomb';
    const twin = twinArchives(safeText, hiddenText);
    const prefix = concat([twin.safeLocals, twin.safeDirectory]);
    const hiddenAt = prefix.length + 22;
    const hiddenDirectory = absoluteDirectory(hiddenText, hiddenAt);
    const fake = endRecord(3, hiddenDirectory.length, hiddenAt + twin.localEnd);
    const comment = concat([twin.hiddenLocals, hiddenDirectory, fake, Uint8Array.of(0x11)]);
    const bytes = concat([prefix, endRecord(3, twin.safeDirectory.length, twin.localEnd, comment)]);
    expect(await parseDocument(bytes, DOCX)).toBe(safeText);
  });

  it('reads the capped document when bytes sit between the directory and the end record', async () => {
    const safeText = 'capped walk';
    const hiddenText = 'hidden bomb';
    const twin = twinArchives(safeText, hiddenText);
    const hiddenDirectory = absoluteDirectory(hiddenText, 0);
    const bytes = concat([
      twin.safeLocals,
      twin.safeDirectory,
      twin.hiddenLocals,
      hiddenDirectory,
      endRecord(3, twin.safeDirectory.length, twin.localEnd),
    ]);
    expect(await parseDocument(bytes, DOCX)).toBe(safeText);
  });

  it('refuses a zip whose end record does not finish the file', async () => {
    const { locals, rows } = placed(wordPackage('trail'));
    await expectUnread(
      zipPackage(
        locals,
        rows.map((row) => centralRecord(row)),
        { trailing: Uint8Array.of(0) },
      ),
    );
  });

  /** A stored zip whose entry names are raw bytes, including names that are not valid UTF-8. */
  function rawEntryZip(parts: { name: Uint8Array; data: Uint8Array }[]): Uint8Array {
    let offset = 0;
    const locals: Uint8Array[] = [];
    const records: Uint8Array[] = [];
    for (const part of parts) {
      const local = new Uint8Array(30 + part.name.length + part.data.length);
      const localView = new DataView(local.buffer);
      const sum = crc32(part.data);
      localView.setUint32(0, 0x04034b50, true);
      localView.setUint16(4, 20, true);
      localView.setUint32(14, sum, true);
      localView.setUint32(18, part.data.length, true);
      localView.setUint32(22, part.data.length, true);
      localView.setUint16(26, part.name.length, true);
      local.set(part.name, 30);
      local.set(part.data, 30 + part.name.length);
      const record = new Uint8Array(46 + part.name.length);
      const recordView = new DataView(record.buffer);
      recordView.setUint32(0, 0x02014b50, true);
      recordView.setUint16(4, 20, true);
      recordView.setUint16(6, 20, true);
      recordView.setUint32(16, sum, true);
      recordView.setUint32(20, part.data.length, true);
      recordView.setUint32(24, part.data.length, true);
      recordView.setUint16(28, part.name.length, true);
      recordView.setUint32(42, offset, true);
      record.set(part.name, 46);
      locals.push(local);
      records.push(record);
      offset += local.length;
    }
    const directory = concat(records);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, parts.length, true);
    endView.setUint16(10, parts.length, true);
    endView.setUint32(12, directory.length, true);
    endView.setUint32(16, offset, true);
    return concat([...locals, directory, end]);
  }

  /**
   * The carrier name is invalid UTF-8. Each rejected byte becomes U+FFFD and re-encodes to
   * three bytes, so the rebuilt name is longer than 65535. The rebuilt archive writes that
   * length with a 16-bit field, and the overflow is a central record. The record points
   * Mammoth at the carrier payload as a deflated `word/document.xml`, which is inflated
   * with no cap. The upload's own directory names only the carrier, inside the cap.
   */
  function documentHiddenInName(): Uint8Array {
    const fileName = new TextEncoder().encode('word/document.xml');
    const hidden =
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:body><w:p><w:r><w:t>hidden bomb</w:t></w:r></w:p>' +
      `<!--${' '.repeat(71)}--></w:body></w:document>`;
    const document = new TextEncoder().encode(hidden);
    const compressed = deflateRawSync(document);
    // The smuggled record has to stay valid UTF-8, so these sizes are part of the fixture.
    expect(document.length).toBe(0x100);
    expect(compressed.length).toBeGreaterThanOrEqual(0x80);
    expect(compressed.length).toBeLessThan(0xc0);
    const declared = fileName.length;
    const encoded = new Uint8Array(0x10000 + declared);
    encoded.set(new TextEncoder().encode('a'.repeat(declared)));
    const record = new Uint8Array(46 + fileName.length);
    const recordView = new DataView(record.buffer);
    recordView.setUint32(0, 0x02014b50, true);
    recordView.setUint16(4, 20, true);
    recordView.setUint16(6, 20, true);
    recordView.setUint16(10, 8, true);
    // 0xC2 and the compressed-size byte are one UTF-8 sequence. The CRC is not checked.
    recordView.setUint32(16, 0xc2 << 24, true);
    recordView.setUint32(20, compressed.length, true);
    recordView.setUint32(24, document.length, true);
    recordView.setUint16(28, fileName.length, true);
    recordView.setUint32(42, 0x10000, true);
    record.set(fileName, 46);
    encoded.set(record, declared);
    const headerAt = 0x10000 - 30;
    const padAt = declared + record.length;
    const asciiPad = (headerAt - padAt) % 3;
    for (let i = 0; i < asciiPad; i++) encoded[padAt + i] = 0x78;
    for (let at = padAt + asciiPad; at < headerAt; at += 3) {
      encoded[at] = 0xef;
      encoded[at + 1] = 0xbf;
      encoded[at + 2] = 0xbd;
    }
    const header = new Uint8Array(30);
    const headerView = new DataView(header.buffer);
    headerView.setUint32(0, 0x04034b50, true);
    headerView.setUint16(4, 20, true);
    headerView.setUint16(26, fileName.length, true);
    encoded.set(header, headerAt);
    encoded.set(fileName, headerAt + 30);
    const raw: number[] = [];
    let cursor = 0;
    while (cursor < encoded.length) {
      const byte = encoded[cursor];
      const next = encoded[cursor + 1];
      const third = encoded[cursor + 2];
      if (byte === 0xef && next === 0xbf && third === 0xbd) {
        raw.push(0xff);
        cursor += 3;
      } else if (byte === undefined) {
        break;
      } else {
        raw.push(byte);
        cursor += 1;
      }
    }
    const rawName = Uint8Array.from(raw);
    const roundTrip = new TextEncoder().encode(new TextDecoder().decode(rawName));
    expect(rawName.length).toBeLessThanOrEqual(0xffff);
    expect(roundTrip.length).toBeGreaterThan(0xffff);
    expect(roundTrip).toEqual(encoded);
    return rawEntryZip([{ name: rawName, data: compressed }]);
  }

  function wordWithNamedPad(name: string, text: string): Uint8Array {
    const { locals, rows } = placed(wordPackage(text, [{ name, data: Uint8Array.of(1) }]));
    return zipPackage(
      locals,
      rows.map((row) => centralRecord(row)),
    );
  }

  describe('zip entry names', () => {
    it('rejects an invalid utf-8 name that smuggles a central record', async () => {
      await expect(parseDocument(documentHiddenInName(), DOCX)).rejects.toThrow(
        /^That file could not be read$/,
      );
    });

    it('rejects a short invalid utf-8 zip name', async () => {
      const parts = [
        ...wordPackage('ordinary paragraph').map((part) => ({
          name: new TextEncoder().encode(part.name),
          data: part.data,
        })),
        { name: Uint8Array.of(0xff), data: Uint8Array.of(1) },
      ];
      await expect(parseDocument(rawEntryZip(parts), DOCX)).rejects.toThrow(
        /^That file could not be read$/,
      );
    });

    it('rejects a valid utf-8 zip name over the name cap', async () => {
      await expect(
        parseDocument(wordWithNamedPad('n'.repeat(1025), 'over the cap'), DOCX),
      ).rejects.toThrow(/^That file is too large$/);
    });

    it('reads a valid utf-8 zip name at the name cap', async () => {
      expect(await parseDocument(wordWithNamedPad('n'.repeat(1024), 'at the cap'), DOCX)).toBe(
        'at the cap',
      );
    });

    it('reads the ordinary word fixture', async () => {
      expect(await parseDocument(docxFixture(), DOCX)).toContain(PHRASE);
    });
  });

  /**
   * Four stored parts. Three are a real word package. The fourth declares the rest of
   * `declaredPlusNames` after the name bytes, and its payload stays inside the ratio cap.
   */
  function fourEntryMargin(declaredPlusNames: number): Uint8Array {
    const files = wordPackage('margin probe');
    const padName = 'pad.bin';
    const nameLen = [...files.map((file) => file.name), padName].reduce(
      (sum, name) => sum + new TextEncoder().encode(name).length,
      0,
    );
    const realDeclared = files.reduce((sum, file) => sum + file.data.length, 0);
    const padDeclared = declaredPlusNames - nameLen - realDeclared;
    const padLength = Math.ceil(padDeclared / 100);
    expect(padDeclared).toBeGreaterThan(0);
    expect(padDeclared / padLength).toBeLessThanOrEqual(100);
    const parts = [
      ...files.map((file) => ({ name: file.name, data: file.data, declared: file.data.length })),
      { name: padName, data: new Uint8Array(padLength), declared: padDeclared },
    ];
    const declared = parts.reduce((sum, part) => sum + part.declared, 0);
    const names = parts.reduce((sum, part) => sum + new TextEncoder().encode(part.name).length, 0);
    expect(parts).toHaveLength(4);
    expect(declared).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(declared + names).toBe(declaredPlusNames);
    let offset = 0;
    const locals: Uint8Array[] = [];
    const records: Uint8Array[] = [];
    for (const part of parts) {
      const encoded = new TextEncoder().encode(part.name);
      const local = new Uint8Array(30 + encoded.length + part.data.length);
      const localView = new DataView(local.buffer);
      const sum = crc32(part.data);
      localView.setUint32(0, 0x04034b50, true);
      localView.setUint16(4, 20, true);
      localView.setUint32(14, sum, true);
      localView.setUint32(18, part.data.length, true);
      localView.setUint32(22, part.declared, true);
      localView.setUint16(26, encoded.length, true);
      local.set(encoded, 30);
      local.set(part.data, 30 + encoded.length);
      const record = new Uint8Array(46 + encoded.length);
      const recordView = new DataView(record.buffer);
      recordView.setUint32(0, 0x02014b50, true);
      recordView.setUint16(4, 20, true);
      recordView.setUint16(6, 20, true);
      recordView.setUint32(16, sum, true);
      recordView.setUint32(20, part.data.length, true);
      recordView.setUint32(24, part.declared, true);
      recordView.setUint16(28, encoded.length, true);
      recordView.setUint32(42, offset, true);
      record.set(encoded, 46);
      locals.push(local);
      records.push(record);
      offset += local.length;
    }
    const directory = concat(records);
    const end = new Uint8Array(22);
    const endView = new DataView(end.buffer);
    endView.setUint32(0, 0x06054b50, true);
    endView.setUint16(8, parts.length, true);
    endView.setUint16(10, parts.length, true);
    endView.setUint32(12, directory.length, true);
    endView.setUint32(16, offset, true);
    return concat([...locals, directory, end]);
  }

  describe('accepts the cap boundary', () => {
    it('reads a word file with exactly 64 entries', async () => {
      const pads = Array.from({ length: 61 }, (_, index) => ({
        name: `pad-${index}.bin`,
        data: Uint8Array.of(index & 0xff),
      }));
      const parts = wordPackage('sixty four', pads);
      expect(parts).toHaveLength(64);
      const { locals, rows } = placed(parts);
      expect(
        await parseDocument(
          zipPackage(
            locals,
            rows.map((row) => centralRecord(row)),
          ),
          DOCX,
        ),
      ).toBe('sixty four');
    });

    it('reads a word file whose declared ratio is exactly 100', async () => {
      const parts: LocalPart[] = wordPackage('exact ratio').map((part) =>
        part.name === 'word/document.xml' ? { ...part, declared: part.data.length * 100 } : part,
      );
      const document = parts.find((part) => part.name === 'word/document.xml');
      if (document?.declared === undefined) throw new Error('missing document');
      expect(document.declared / document.data.length).toBe(100);
      const { locals, rows } = placed(parts);
      expect(
        await parseDocument(
          zipPackage(
            locals,
            rows.map((row) => centralRecord(row)),
          ),
          DOCX,
        ),
      ).toBe('exact ratio');
    });
  });

  describe('declared cap counts name bytes', () => {
    it('refuses a four-entry document whose names push the declared cap over by one byte', async () => {
      await expect(parseDocument(fourEntryMargin(8 * 1024 * 1024 + 1), DOCX)).rejects.toThrow(
        /^That file is too large$/,
      );
    });

    it('reads a four-entry document whose names sit exactly on the declared cap', async () => {
      expect(await parseDocument(fourEntryMargin(8 * 1024 * 1024), DOCX)).toBe('margin probe');
    });
  });

  it('finishes a pathological sheet within two seconds', async () => {
    const xml = `<?xml version="1.0"?><worksheet>${'<row>'.repeat(100_000)}</worksheet>`;
    const zip = new JSZip();
    zip.file('xl/worksheets/sheet1.xml', xml);
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
    const started = Date.now();
    await parseDocument(
      bytes,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ).catch(() => undefined);
    expect(Date.now() - started).toBeLessThan(2_000);
  }, 2_500);
});
