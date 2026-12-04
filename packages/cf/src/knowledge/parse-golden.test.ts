/**
 * Characterization of parseDocument and readUpload as they behave today.
 * Expected strings and error sentences are exact. A later parser registry has to keep them.
 * Every fixture is built in this file. Nothing here is a checked-in document.
 */
import { deflateRawSync } from 'node:zlib';
import { AppError } from '@vision/core';
import { describe, expect, it } from 'vitest';
import { MAX_KNOWLEDGE_BYTES, parseDocument } from './parse.js';
import { readUpload } from './upload.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const TXT = 'Harbour line one\nHarbour line two\n';
const MD = '# Harbour\n\nSecond line stays.\n';
const PDF_ONE = 'Harbour keeps the regional quay';
const PDF_TWO = 'Harbour keeps the regional quay\nSecond page keeps the quay too';
const DOCX_TEXT = 'Harbour & quay\n\nSecond paragraph';
const DOCX_MARKUP = 'Harbour <script>alert(1)</script> & quay';
const XLSX_TEXT = 'Harbour & co\t12\tQuay & co\nSecond\nTwo\nTen';
const PPTX_TEXT = 'Harbour & co\nline\nTwo\nTen';

function enc(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

interface ZipPart {
  name: string;
  data: Uint8Array;
  method?: number;
  declared?: number;
}

function storedZip(parts: ZipPart[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const records: Uint8Array[] = [];
  let offset = 0;
  for (const part of parts) {
    const nameBytes = enc(part.name);
    const declared = part.declared ?? part.data.length;
    const method = part.method ?? 0;
    const local = new Uint8Array(30 + nameBytes.length + part.data.length);
    const localView = new DataView(local.buffer);
    const sum = crc32(part.data);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(8, method, true);
    localView.setUint32(14, sum, true);
    localView.setUint32(18, part.data.length, true);
    localView.setUint32(22, declared, true);
    localView.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(part.data, 30 + nameBytes.length);
    const record = new Uint8Array(46 + nameBytes.length);
    const recordView = new DataView(record.buffer);
    recordView.setUint32(0, 0x02014b50, true);
    recordView.setUint16(4, 20, true);
    recordView.setUint16(6, 20, true);
    recordView.setUint16(10, method, true);
    recordView.setUint32(16, sum, true);
    recordView.setUint32(20, part.data.length, true);
    recordView.setUint32(24, declared, true);
    recordView.setUint16(28, nameBytes.length, true);
    recordView.setUint32(42, offset, true);
    record.set(nameBytes, 46);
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

function localOnly(
  name: string,
  method: number,
  payload: Uint8Array,
  declared: number,
): Uint8Array {
  const nameBytes = enc(name);
  const out = new Uint8Array(30 + nameBytes.length + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(8, method, true);
  view.setUint32(18, payload.length, true);
  view.setUint32(22, declared, true);
  view.setUint16(26, nameBytes.length, true);
  out.set(nameBytes, 30);
  out.set(payload, 30 + nameBytes.length);
  return out;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function wordZip(paragraphs: string[], extra: ZipPart[] = []): Uint8Array {
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`)
    .join('');
  return storedZip([
    {
      name: '[Content_Types].xml',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    },
    {
      name: 'word/document.xml',
      data: enc(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
      ),
    },
    ...extra,
  ]);
}

function sheetXml(rows: string[]): Uint8Array {
  return enc(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join('')}</sheetData></worksheet>`,
  );
}

function workbookZip(): Uint8Array {
  return storedZip([
    {
      name: 'xl/sharedStrings.xml',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Harbour &amp; co</t></si><si><t>Ten</t></si></sst>',
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: sheetXml([
        '<row><c t="s"><v>0</v></c><c><v>12</v></c><c t="inlineStr"><is><t>Quay &amp; co</t></is></c><c><v></v></c></row>',
        '<row><c t="inlineStr"><is><t></t></is></c></row>',
        '<row><c t="inlineStr"><is><t>Second</t></is></c></row>',
      ]),
    },
    {
      name: 'xl/worksheets/sheet10.xml',
      data: sheetXml(['<row><c t="s"><v>1</v></c></row>']),
    },
    {
      name: 'xl/worksheets/sheet2.xml',
      data: sheetXml(['<row><c t="inlineStr"><is><t>Two</t></is></c></row>']),
    },
  ]);
}

function slide(parts: string[]): Uint8Array {
  const runs = parts.map((part) => `<a:t>${escapeXml(part)}</a:t>`).join('');
  return enc(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">${runs}</p:sld>`,
  );
}

function deckZip(): Uint8Array {
  return storedZip([
    { name: 'ppt/slides/slide1.xml', data: slide(['Harbour & co', 'line']) },
    { name: 'ppt/slides/slide10.xml', data: slide(['Ten']) },
    { name: 'ppt/slides/slide2.xml', data: slide(['Two']) },
  ]);
}

function pdfPages(pages: string[]): Uint8Array {
  let next = 3;
  const fontId = next++;
  const pageIds: number[] = [];
  const objects: string[] = [];
  for (const page of pages) {
    const contentId = next++;
    const pageId = next++;
    pageIds.push(pageId);
    const stream = `BT /F1 12 Tf 72 720 Td (${page}) Tj ET`;
    objects.push(
      `${contentId} 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>\nendobj\n`,
    );
  }
  const kids = pageIds.map((id) => `${id} 0 R`).join(' ');
  const ordered: string[] = [];
  ordered[1] = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  ordered[2] = `2 0 obj\n<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>\nendobj\n`;
  ordered[fontId] =
    `${fontId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`;
  for (const obj of objects) {
    const id = Number(obj.slice(0, obj.indexOf(' ')));
    ordered[id] = obj;
  }
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (let id = 1; id < next; id += 1) {
    offsets[id] = body.length;
    body += ordered[id] ?? '';
  }
  let xref = `xref\n0 ${next}\n0000000000 65535 f \n`;
  for (let id = 1; id < next; id += 1) {
    xref += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  const start = body.length;
  body += `${xref}trailer\n<< /Size ${next} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return enc(body);
}

function wordParts(text: string): ZipPart[] {
  return [
    {
      name: '[Content_Types].xml',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      ),
    },
    {
      name: 'word/document.xml',
      data: enc(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
      ),
    },
  ];
}

/** Declared sizes plus entry-name bytes land on `declaredPlusNames`. */
function fourEntryMargin(declaredPlusNames: number): Uint8Array {
  const files = wordParts('name byte margin');
  const padName = 'pad.bin';
  const nameLen = [...files.map((file) => file.name), padName].reduce(
    (sum, name) => sum + enc(name).length,
    0,
  );
  const realDeclared = files.reduce((sum, file) => sum + file.data.length, 0);
  const padDeclared = declaredPlusNames - nameLen - realDeclared;
  const padLength = Math.ceil(padDeclared / 100);
  const parts = [
    ...files.map((file) => ({ name: file.name, data: file.data, declared: file.data.length })),
    { name: padName, data: new Uint8Array(padLength), declared: padDeclared },
  ];
  return storedZip(parts);
}

async function appError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    if (err instanceof AppError) return err;
  }
  throw new Error('expected a rejection');
}

describe('parseDocument golden text', () => {
  it('keeps a text file byte for byte, including the trailing newline', async () => {
    expect(await parseDocument(enc(TXT), 'text/plain')).toBe(TXT);
  });

  it('strips one leading utf-8 bom and leaves the rest', async () => {
    const bytes = concat([Uint8Array.of(0xef, 0xbb, 0xbf), enc('Harbour\n')]);
    expect(await parseDocument(bytes, 'text/plain')).toBe('Harbour\n');
  });

  it('keeps markup characters in a text file', async () => {
    const raw = 'Harbour <script>alert(1)</script> & quay\n';
    expect(await parseDocument(enc(raw), 'text/plain')).toBe(raw);
  });

  it('keeps markdown byte for byte', async () => {
    expect(await parseDocument(enc(MD), 'text/markdown')).toBe(MD);
    expect(await parseDocument(enc(MD), 'text/x-markdown')).toBe(MD);
  });

  it('extracts one pdf page, and joins a second page with a newline', async () => {
    expect(await parseDocument(pdfPages([PDF_ONE]), 'application/pdf')).toBe(PDF_ONE);
    expect(
      await parseDocument(
        pdfPages(['Harbour keeps the regional quay', 'Second page keeps the quay too']),
        'application/pdf',
      ),
    ).toBe(PDF_TWO);
  });

  it('extracts a word file with a blank line between paragraphs', async () => {
    expect(await parseDocument(wordZip(['Harbour & quay', 'Second paragraph']), DOCX)).toBe(
      DOCX_TEXT,
    );
  });

  it('keeps markup characters from a word file', async () => {
    expect(await parseDocument(wordZip([DOCX_MARKUP]), DOCX)).toBe(DOCX_MARKUP);
  });

  it('extracts a workbook with tabs, and reads sheet names in numeric order', async () => {
    expect(await parseDocument(workbookZip(), XLSX)).toBe(XLSX_TEXT);
  });

  it('extracts a deck, and reads slide names in numeric order', async () => {
    expect(await parseDocument(deckZip(), PPTX)).toBe(PPTX_TEXT);
  });
});

describe('parseDocument golden errors', () => {
  it('rejects an unsupported media type', async () => {
    const err = await appError(() => parseDocument(enc('<p>Harbour</p>'), 'text/html'));
    expect(err.code).toBe('validation');
    expect(err.status).toBe(400);
    expect(err.message).toBe('That file type is not supported');
    expect(err.details).toBeUndefined();
  });

  it('rejects invalid utf-8', async () => {
    const err = await appError(() => parseDocument(Uint8Array.of(0xff), 'text/plain'));
    expect(err).toMatchObject({
      code: 'validation',
      status: 400,
      message: 'That file could not be read',
    });
  });

  it('rejects a zip past 64 entries', async () => {
    const bytes = concat(
      Array.from({ length: 65 }, (_, index) =>
        localOnly(`pad-${index}.bin`, 0, Uint8Array.of(1), 1),
      ),
    );
    const err = await appError(() => parseDocument(bytes, XLSX));
    expect(err.message).toBe('That file is too large');
  });

  it('rejects a declared inflate ratio past 100', async () => {
    const compressed = deflateRawSync(enc('Harbour'));
    const declared = compressed.length * 101;
    expect(declared).toBeLessThan(8 * 1024 * 1024);
    const err = await appError(() =>
      parseDocument(localOnly('xl/worksheets/sheet1.xml', 8, compressed, declared), XLSX),
    );
    expect(err.message).toBe('That file is too large');
  });

  it('rejects a deflate whose output passes 8 MiB while the header ratio stays legal', async () => {
    const compressed = deflateRawSync(new Uint8Array(9 * 1024 * 1024));
    const declared = compressed.length * 20;
    expect(declared / compressed.length).toBeLessThanOrEqual(100);
    expect(declared).toBeLessThan(8 * 1024 * 1024);
    const err = await appError(() =>
      parseDocument(localOnly('xl/media/pad.bin', 8, compressed, declared), XLSX),
    );
    expect(err.message).toBe('That file is too large');
  });

  it('rejects a utf-8 entry name past 1024 bytes and reads a name at the cap', async () => {
    const over = await appError(() =>
      parseDocument(
        wordZip(['over the cap'], [{ name: 'n'.repeat(1025), data: Uint8Array.of(1) }]),
        DOCX,
      ),
    );
    expect(over.message).toBe('That file is too large');
    expect(
      await parseDocument(
        wordZip(['at the cap'], [{ name: 'n'.repeat(1024), data: Uint8Array.of(1) }]),
        DOCX,
      ),
    ).toBe('at the cap');
  });

  it('counts entry-name bytes toward the 8 MiB declared cap', async () => {
    const over = await appError(() => parseDocument(fourEntryMargin(8 * 1024 * 1024 + 1), DOCX));
    expect(over.message).toBe('That file is too large');
    expect(await parseDocument(fourEntryMargin(8 * 1024 * 1024), DOCX)).toBe('name byte margin');
  });
});

describe('readUpload golden', () => {
  const at = 1_700_000_000_000;

  async function uploaded(name: string, bytes: Uint8Array, type: string) {
    return readUpload(
      new File([bytes], name, { type }),
      { confidentiality: 'internal' },
      'actor-1',
      at,
    );
  }

  it('returns the same text the parser returns, and the type from the extension', async () => {
    const text = await uploaded('note.txt', enc(TXT), 'text/plain');
    expect(text.mediaType).toBe('text/plain');
    expect(text.item.text).toBe(TXT);

    const markdown = await uploaded('note.md', enc(MD), 'text/plain');
    expect(markdown.mediaType).toBe('text/markdown');
    expect(markdown.item.text).toBe(MD);

    const xmd = await uploaded('note.md', enc(MD), 'text/x-markdown');
    expect(xmd.mediaType).toBe('text/markdown');
    expect(xmd.item.text).toBe(MD);

    const pdf = await uploaded('note.pdf', pdfPages([PDF_ONE]), '');
    expect(pdf.mediaType).toBe('application/pdf');
    expect(pdf.item.text).toBe(PDF_ONE);

    const word = await uploaded('note.docx', wordZip(['Harbour & quay', 'Second paragraph']), '');
    expect(word.mediaType).toBe(DOCX);
    expect(word.item.text).toBe(DOCX_TEXT);

    const sheet = await uploaded('note.xlsx', workbookZip(), 'application/octet-stream');
    expect(sheet.mediaType).toBe(XLSX);
    expect(sheet.item.text).toBe(XLSX_TEXT);

    const deck = await uploaded('note.pptx', deckZip(), PPTX);
    expect(deck.mediaType).toBe(PPTX);
    expect(deck.item.text).toBe(PPTX_TEXT);
  });

  it('rejects .doc and .ppt with the shipped unsupported-type sentence', async () => {
    // The shipped sentence does not tell the person to save as .docx or .pptx.
    const ole = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    const doc = await appError(() => uploaded('legacy.doc', ole, 'application/msword'));
    const ppt = await appError(() => uploaded('legacy.ppt', ole, 'application/vnd.ms-powerpoint'));
    expect(doc.message).toBe('That file type is not supported');
    expect(ppt.message).toBe('That file type is not supported');
    expect(doc.message).not.toMatch(/docx|pptx/i);
    expect(ppt.message).not.toMatch(/docx|pptx/i);
  });

  it('rejects an ole payload named .docx or .pptx before reading it', async () => {
    const ole = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    const docx = await appError(() => uploaded('legacy.docx', ole, DOCX));
    const pptx = await appError(() => uploaded('legacy.pptx', ole, PPTX));
    expect(docx.message).toBe('That file type is not supported');
    expect(pptx.message).toBe('That file type is not supported');
  });

  it('rejects a png payload named as a pdf', async () => {
    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    const err = await appError(() => uploaded('scan.pdf', png, 'application/pdf'));
    expect(err.message).toBe('That file type is not supported');
  });

  it('rejects an empty file and a file past 25 MiB', async () => {
    const empty = await appError(() => uploaded('empty.txt', new Uint8Array(), 'text/plain'));
    expect(empty.message).toBe('That file is empty');
    const big = await appError(() =>
      uploaded('big.txt', new Uint8Array(MAX_KNOWLEDGE_BYTES + 1), 'text/plain'),
    );
    expect(big.message).toBe('That file is too large');
  });

  it('rejects a pdf whose text layer is too short when no review text was sent', async () => {
    const err = await appError(() => uploaded('scan.pdf', pdfPages(['Hi']), 'application/pdf'));
    expect(err.message).toBe('That file needs text');
  });

  it('stores reviewed text for a png and does not parse the image', async () => {
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const view = new DataView(png.buffer);
    view.setUint32(8, 13);
    png.set([0x49, 0x48, 0x44, 0x52], 12);
    view.setUint32(16, 1);
    view.setUint32(20, 1);
    const missing = await appError(() => uploaded('scan.png', png, 'image/png'));
    expect(missing.message).toBe('That file needs text');
    const reviewed = await readUpload(
      new File([png], 'scan.png', { type: 'image/png' }),
      {
        confidentiality: 'internal',
        ocrText: 'Reviewed harbour line',
        ocrConfidence: '80',
        ocrPages: '[]',
        ocrCorrected: '0',
      },
      'actor-1',
      at,
    );
    expect(reviewed.item.text).toBe('Reviewed harbour line');
    expect(reviewed.mediaType).toBe('image/png');
  });
});
