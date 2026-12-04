/**
 * Characterization of POST /api/admin/knowledge/items.
 * Previews and error bodies are exact. Fixtures are built in this file.
 */
import { deflateRawSync } from 'node:zlib';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, clearKnowledge, knowledgeApp, knowledgeForm } from './knowledge-helpers.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const MAX_BYTES = 25 * 1024 * 1024;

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

function storedZip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const records: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = enc(file.name);
    const local = new Uint8Array(30 + name.length + file.data.length);
    const view = new DataView(local.buffer);
    const sum = crc32(file.data);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint32(14, sum, true);
    view.setUint32(18, file.data.length, true);
    view.setUint32(22, file.data.length, true);
    view.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(file.data, 30 + name.length);
    const record = new Uint8Array(46 + name.length);
    const recordView = new DataView(record.buffer);
    recordView.setUint32(0, 0x02014b50, true);
    recordView.setUint16(4, 20, true);
    recordView.setUint16(6, 20, true);
    recordView.setUint32(16, sum, true);
    recordView.setUint32(20, file.data.length, true);
    recordView.setUint32(24, file.data.length, true);
    recordView.setUint16(28, name.length, true);
    recordView.setUint32(42, offset, true);
    record.set(name, 46);
    locals.push(local);
    records.push(record);
    offset += local.length;
  }
  const directory = concat(records);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, directory.length, true);
  endView.setUint32(16, offset, true);
  return concat([...locals, directory, end]);
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function wordZip(paragraphs: string[]): Uint8Array {
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`)
    .join('');
  return storedZip([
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
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
      ),
    },
  ]);
}

function workbookZip(): Uint8Array {
  const sheet = (rows: string) =>
    enc(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
    );
  return storedZip([
    {
      name: 'xl/sharedStrings.xml',
      data: enc(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Harbour &amp; co</t></si><si><t>Ten</t></si></sst>',
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: sheet(
        '<row><c t="s"><v>0</v></c><c><v>12</v></c><c t="inlineStr"><is><t>Quay &amp; co</t></is></c></row><row><c t="inlineStr"><is><t>Second</t></is></c></row>',
      ),
    },
    {
      name: 'xl/worksheets/sheet10.xml',
      data: sheet('<row><c t="s"><v>1</v></c></row>'),
    },
    {
      name: 'xl/worksheets/sheet2.xml',
      data: sheet('<row><c t="inlineStr"><is><t>Two</t></is></c></row>'),
    },
  ]);
}

function deckZip(): Uint8Array {
  const slide = (parts: string[]) =>
    enc(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${parts.map((part) => `<a:t>${escapeXml(part)}</a:t>`).join('')}</p:sld>`,
    );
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
  for (const obj of objects) ordered[Number(obj.slice(0, obj.indexOf(' ')))] = obj;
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

beforeEach(clearKnowledge);

describe('knowledge upload golden output', () => {
  const files = [
    [
      'note.txt',
      enc('Harbour line one\nHarbour line two\n'),
      'text/plain',
      'text/plain',
      'Harbour line one\nHarbour line two\n',
    ],
    [
      'note.md',
      enc('# Harbour\n\nSecond line stays.\n'),
      'text/plain',
      'text/markdown',
      '# Harbour\n\nSecond line stays.\n',
    ],
    [
      'note.pdf',
      pdfPages(['Harbour keeps the regional quay']),
      'application/pdf',
      'application/pdf',
      'Harbour keeps the regional quay',
    ],
    [
      'note.docx',
      wordZip(['Harbour & quay', 'Second paragraph']),
      DOCX,
      DOCX,
      'Harbour & quay\n\nSecond paragraph',
    ],
    [
      'markup.docx',
      wordZip(['Harbour <script>alert(1)</script> & quay']),
      DOCX,
      DOCX,
      'Harbour <script>alert(1)</script> & quay',
    ],
    ['note.xlsx', workbookZip(), XLSX, XLSX, 'Harbour & co\t12\tQuay & co\nSecond\nTwo\nTen'],
    ['note.pptx', deckZip(), PPTX, PPTX, 'Harbour & co\nline\nTwo\nTen'],
  ] as const;

  it.each(files)(
    'stores %s and returns that preview',
    async (name, bytes, type, mediaType, preview) => {
      const { app, admin } = await knowledgeApp();
      const res = await call(app, 'POST', '/api/admin/knowledge/items', {
        cookie: admin.cookie,
        body: knowledgeForm(
          bytes,
          name,
          { title: 'Harbour note', confidentiality: 'internal' },
          type,
        ),
      });
      expect(res.status, await res.clone().text()).toBe(201);
      const created = (await res.json()) as {
        created: boolean;
        item: { id: string; provenance: { locator: { mediaType: string; filename: string } } };
      };
      expect(created.created).toBe(true);
      expect(created.item.provenance.locator).toMatchObject({ mediaType, filename: name });
      const detail = await call(app, 'GET', `/api/admin/knowledge/items/${created.item.id}`, {
        cookie: admin.cookie,
      });
      expect(detail.status).toBe(200);
      expect(((await detail.json()) as { preview: string }).preview).toBe(preview);
    },
  );

  async function rejected(name: string, bytes: Uint8Array, type: string) {
    const { app, admin } = await knowledgeApp();
    const res = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(bytes, name, {}, type),
    });
    const body = await res.text();
    return { status: res.status, body };
  }

  it('rejects .doc and .ppt with the shipped unsupported-type sentence', async () => {
    const ole = Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    const doc = await rejected('legacy.doc', ole, 'application/msword');
    const ppt = await rejected('legacy.ppt', ole, 'application/vnd.ms-powerpoint');
    expect(doc.status).toBe(400);
    expect(ppt.status).toBe(400);
    expect(JSON.parse(doc.body)).toEqual({
      error: { code: 'validation', message: 'That file type is not supported' },
    });
    expect(JSON.parse(ppt.body)).toEqual({
      error: { code: 'validation', message: 'That file type is not supported' },
    });
    expect(doc.body).not.toContain('legacy.doc');
    expect(ppt.body).not.toContain('legacy.ppt');
    expect(doc.body).not.toMatch(/docx|pptx/i);
    expect(ppt.body).not.toMatch(/docx|pptx/i);
  });

  it('rejects an unsupported type, a png named as pdf, an empty file, and a short pdf', async () => {
    const html = await rejected('page.html', enc('<script>Harbour</script>'), 'text/html');
    expect(html.status).toBe(400);
    expect(JSON.parse(html.body)).toEqual({
      error: { code: 'validation', message: 'That file type is not supported' },
    });
    expect(html.body).not.toContain('<script>');

    const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    const mismatch = await rejected('scan.pdf', png, 'application/pdf');
    expect(JSON.parse(mismatch.body)).toEqual({
      error: { code: 'validation', message: 'That file type is not supported' },
    });

    const empty = await rejected('empty.txt', new Uint8Array(), 'text/plain');
    expect(JSON.parse(empty.body)).toEqual({
      error: { code: 'validation', message: 'That file is empty' },
    });

    const scan = await rejected('scan.pdf', pdfPages(['Hi']), 'application/pdf');
    expect(JSON.parse(scan.body)).toEqual({
      error: { code: 'validation', message: 'That file needs text' },
    });
  });

  it('rejects a file past 25 MiB and a zip past the inflate ratio', async () => {
    const marker = 'MARKER-DO-NOT-ECHO-9f3a';
    const oversized = new Uint8Array(MAX_BYTES + 1);
    oversized.set(enc(marker), 0);
    const tooBig = await rejected(`${marker}.txt`, oversized, 'text/plain');
    expect(tooBig.status).toBe(400);
    expect(JSON.parse(tooBig.body)).toEqual({
      error: { code: 'validation', message: 'That file is too large' },
    });
    expect(tooBig.body).not.toContain(marker);

    const compressed = deflateRawSync(enc('Harbour'.repeat(2000)));
    const declared = compressed.length * 101;
    const name = enc('word/document.xml');
    const local = new Uint8Array(30 + name.length + compressed.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(8, 8, true);
    view.setUint32(18, compressed.length, true);
    view.setUint32(22, declared, true);
    view.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(compressed, 30 + name.length);
    const bomb = await rejected('bomb.docx', local, DOCX);
    expect(JSON.parse(bomb.body)).toEqual({
      error: { code: 'validation', message: 'That file is too large' },
    });
    expect(bomb.body).not.toContain('Harbour');
  });
});
