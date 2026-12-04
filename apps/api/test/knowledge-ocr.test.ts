/**
 * These four route tests post the reviewed text themselves. They do not open
 * /assets/tesseract and they do not download language files. CI stays offline.
 */
import { env } from 'cloudflare:test';
import { readUpload } from '@vision/cf/knowledge/upload';
import { beforeEach, describe, expect, it } from 'vitest';
import { pdfFixture } from '../../../packages/cf/src/knowledge/fixtures.js';
import { call, clearKnowledge, count, knowledgeApp, knowledgeForm } from './knowledge-helpers.js';

/** Matches OCR_TEXT_MAX_CHARS in packages/cf/src/knowledge/upload.ts. */
const OCR_TEXT_CAP = 100_000;

/** A 1×1 PNG. The worker stores the text the browser reviewed; it does not read the pixels. */
const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  ),
  (char) => char.charCodeAt(0),
);

/** An 8×8 JPEG, same contract as the PNG. */
const JPEG = Uint8Array.from(
  atob(
    '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABgEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAIAAgDASIAAhEAAxEA/9oADAMBAAIRAxEAPwCLAFF/f//Z',
  ),
  (char) => char.charCodeAt(0),
);

/** One page, no text operators. A scan as far as the text layer is concerned. */
function scannedPdf(): Uint8Array {
  const objects = [
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n',
    '2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<<>>>>endobj\n',
    '4 0 obj<</Length 0>>stream\nendstream\nendobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const object of objects) {
    offsets.push(body.length);
    body += object;
  }
  const xrefAt = body.length;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index += 1) {
    xref += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new TextEncoder().encode(body + xref + trailer);
}

const PHRASE = 'Northwind keeps the regional proposal';

beforeEach(clearKnowledge);

describe('knowledge image and scanned pdf uploads', () => {
  it('stores a png only with the reviewed text, and flags low confidence', async () => {
    const { app, admin } = await knowledgeApp();
    const missing = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(PNG, 'scan.png', { title: 'Scan' }, 'image/png'),
    });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { message: string } }).error.message).toBe(
      'That file needs text',
    );
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(0);

    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        PNG,
        'scan.png',
        {
          title: 'Scan',
          confidentiality: 'internal',
          ocrText: PHRASE,
          ocrConfidence: '40',
          ocrPages: JSON.stringify([{ page: 1, confidence: 40 }]),
          ocrCorrected: '1',
        },
        'image/png',
      ),
    });
    expect(saved.status, await saved.clone().text()).toBe(201);
    const body = (await saved.json()) as {
      item: {
        id: string;
        provenance: {
          locator: {
            ocr?: { derived: boolean; confidence: number; low: boolean; corrected: boolean };
          };
        };
      };
    };
    expect(body.item.provenance.locator.ocr).toEqual({
      derived: true,
      source: 'user',
      confidence: 0.4,
      corrected: true,
      low: false,
      language: null,
      script: null,
      pages: [{ page: 1, confidence: 0.4 }],
    });
    const detail = await call(app, 'GET', `/api/admin/knowledge/items/${body.item.id}`, {
      cookie: admin.cookie,
    });
    expect(((await detail.json()) as { preview: string }).preview).toContain(PHRASE);
  });

  it('flags 79 and keeps 80', async () => {
    const { app, admin } = await knowledgeApp();
    const low = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        PNG,
        'low.png',
        {
          title: 'Low',
          confidentiality: 'internal',
          ocrText: PHRASE,
          ocrConfidence: '79',
          ocrPages: JSON.stringify([{ page: 1, confidence: 79 }]),
        },
        'image/png',
      ),
    });
    expect(low.status, await low.clone().text()).toBe(201);
    const lowBody = (await low.json()) as {
      item: { provenance: { locator: { ocr?: { low: boolean; confidence: number } } } };
    };
    expect(lowBody.item.provenance.locator.ocr).toMatchObject({
      source: 'user',
      confidence: 0.79,
      low: false,
    });

    const line = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        JPEG,
        'line.jpg',
        {
          title: 'Line',
          confidentiality: 'internal',
          ocrText: `${PHRASE} line`,
          ocrConfidence: '80',
          ocrPages: JSON.stringify([{ page: 1, confidence: 80 }]),
        },
        'image/jpeg',
      ),
    });
    expect(line.status, await line.clone().text()).toBe(201);
    const lineBody = (await line.json()) as {
      item: { provenance: { locator: { ocr?: { low: boolean; confidence: number } } } };
    };
    expect(lineBody.item.provenance.locator.ocr).toMatchObject({
      source: 'user',
      confidence: 0.8,
      low: false,
    });
  });

  it('stores a jpeg the same way when confidence is high', async () => {
    const { app, admin } = await knowledgeApp();
    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        JPEG,
        'scan.jpg',
        {
          title: 'Photo',
          confidentiality: 'internal',
          ocrText: PHRASE,
          ocrConfidence: '91',
          ocrPages: JSON.stringify([{ page: 1, confidence: 91 }]),
        },
        'image/jpeg',
      ),
    });
    expect(saved.status, await saved.clone().text()).toBe(201);
    const body = (await saved.json()) as {
      item: { provenance: { locator: { ocr?: { low: boolean; derived: boolean } } } };
    };
    expect(body.item.provenance.locator.ocr).toMatchObject({ derived: true, low: false });
  });

  it('refuses a scanned pdf until the reviewed text is supplied', async () => {
    const { app, admin } = await knowledgeApp();
    const bytes = scannedPdf();
    const missing = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(bytes, 'scan.pdf', { title: 'Scan' }, 'application/pdf'),
    });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { message: string } }).error.message).toBe(
      'That file needs text',
    );
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(0);

    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        bytes,
        'scan.pdf',
        {
          title: 'Scan',
          confidentiality: 'internal',
          ocrText: PHRASE,
          ocrConfidence: '88',
          ocrPages: JSON.stringify([{ page: 1, confidence: 55 }]),
        },
        'application/pdf',
      ),
    });
    expect(saved.status, await saved.clone().text()).toBe(201);
    const body = (await saved.json()) as {
      item: {
        id: string;
        provenance: {
          locator: { ocr?: { low: boolean; pages: { page: number; confidence: number }[] } };
        };
      };
    };
    expect(body.item.provenance.locator.ocr?.low).toBe(false);
    expect(body.item.provenance.locator.ocr?.pages).toEqual([{ page: 1, confidence: 0.55 }]);
    const detail = await call(app, 'GET', `/api/admin/knowledge/items/${body.item.id}`, {
      cookie: admin.cookie,
    });
    expect(((await detail.json()) as { preview: string }).preview).toContain(PHRASE);
  });

  it('stores an edited pdf text layer and does not mark it as OCR', async () => {
    const { app, admin } = await knowledgeApp();
    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        pdfFixture(),
        'note.pdf',
        {
          title: 'Note',
          confidentiality: 'internal',
          ocrText: 'Northwind keeps the edited proposal',
          ocrConfidence: '10',
        },
        'application/pdf',
      ),
    });
    expect(saved.status, await saved.clone().text()).toBe(201);
    const body = (await saved.json()) as {
      item: { id: string; provenance: { locator: { ocr?: unknown } } };
    };
    expect(body.item.provenance.locator.ocr).toBeUndefined();
    const detail = await call(app, 'GET', `/api/admin/knowledge/items/${body.item.id}`, {
      cookie: admin.cookie,
    });
    const preview = ((await detail.json()) as { preview: string }).preview;
    expect(preview).toContain('Northwind keeps the edited proposal');
    expect(preview).not.toContain(PHRASE);
  });

  it('keeps a corrected reading when the same image is uploaded again', async () => {
    const { app, admin } = await knowledgeApp();
    const fields = {
      title: 'Scan',
      confidentiality: 'internal',
      ocrText: PHRASE,
      ocrConfidence: '90',
      ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
      ocrCorrected: '0',
    };
    const first = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(PNG, 'scan.png', fields, 'image/png'),
    });
    expect(first.status).toBe(201);
    const created = (await first.json()) as { item: { id: string } };
    const corrected = `${PHRASE} corrected`;
    const again = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        PNG,
        'scan.png',
        { ...fields, ocrText: corrected, ocrCorrected: '1' },
        'image/png',
      ),
    });
    expect(again.status).toBe(200);
    const body = (await again.json()) as { created: boolean; item: { id: string } };
    expect(body.created).toBe(false);
    expect(body.item.id).toBe(created.item.id);
    const detail = await call(app, 'GET', `/api/admin/knowledge/items/${created.item.id}`, {
      cookie: admin.cookie,
    });
    expect(((await detail.json()) as { preview: string }).preview).toContain('corrected');
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(1);
    expect(await count('SELECT COUNT(*) AS n FROM item_versions')).toBe(1);
  });

  it('shows the replaced reading with its line breaks and its ending', async () => {
    const { app, admin } = await knowledgeApp();
    const head = 'First line of the reading.';
    const body = 'word '.repeat(900).trim();
    const tail = 'TAIL-MARKER-SHOULD-SHOW';
    const corrected = `${head}\n${body}\n${tail}`;
    const fields = {
      title: 'Harbour scan',
      confidentiality: 'internal',
      ocrText: 'Harbour original',
      ocrConfidence: '90',
      ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
      ocrCorrected: '0',
    };
    const first = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(PNG, 'harbour-scan.png', fields, 'image/png'),
    });
    expect(first.status).toBe(201);
    const created = (await first.json()) as { item: { id: string } };
    const again = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        PNG,
        'harbour-scan.png',
        { ...fields, ocrText: corrected, ocrCorrected: '1' },
        'image/png',
      ),
    });
    expect(again.status).toBe(200);
    const detail = await call(app, 'GET', `/api/admin/knowledge/items/${created.item.id}`, {
      cookie: admin.cookie,
    });
    const detailBody = (await detail.json()) as { preview: string; previewTruncated: boolean };
    const object = await env.BUCKET.get(`knowledge/local/${created.item.id}/text.md`);
    expect(await object?.text()).toBe(corrected);
    expect(detailBody.preview).toBe(corrected.slice(0, 4000));
    expect(detailBody.previewTruncated).toBe(true);
  });

  it('stores the detected language and flags a reading whose language was not detected', async () => {
    const { app, admin } = await knowledgeApp();
    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        JPEG,
        'scan.jpg',
        {
          title: 'Scan',
          confidentiality: 'internal',
          ocrText: PHRASE,
          ocrConfidence: '90',
          ocrPages: JSON.stringify([
            { page: 1, confidence: 90, script: 'Cyrillic', language: 'rus' },
          ]),
          ocrLanguage: 'rus',
          ocrScript: 'Cyrillic',
        },
        'image/jpeg',
      ),
    });
    expect(saved.status).toBe(201);
    const body = (await saved.json()) as {
      item: {
        provenance: {
          locator: {
            ocr?: {
              language: string | null;
              script: string | null;
              low: boolean;
              pages: { language?: string | null }[];
            };
          };
        };
      };
    };
    expect(body.item.provenance.locator.ocr?.language).toBe('rus');
    expect(body.item.provenance.locator.ocr?.script).toBe('Cyrillic');
    expect(body.item.provenance.locator.ocr?.pages[0]?.language).toBe('rus');
    expect(body.item.provenance.locator.ocr?.low).toBe(false);

    const missed = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        PNG,
        'missed.png',
        {
          title: 'Missed',
          confidentiality: 'internal',
          ocrText: PHRASE,
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
          ocrLanguage: '',
          ocrScript: '',
        },
        'image/png',
      ),
    });
    expect(missed.status).toBe(201);
    const missedBody = (await missed.json()) as {
      item: { provenance: { locator: { ocr?: { language: string | null; low: boolean } } } };
    };
    expect(missedBody.item.provenance.locator.ocr?.language).toBeNull();
    expect(missedBody.item.provenance.locator.ocr?.low).toBe(true);
  });

  it('caps reviewed OCR text at the chunk budget and refuses 600k characters before they are split', async () => {
    const file = new File([PNG], 'scan.png', { type: 'image/png' });
    const meta = {
      confidentiality: 'internal',
      ocrConfidence: '90',
      ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
    };
    const atCap = await readUpload(file, { ...meta, ocrText: 'a'.repeat(OCR_TEXT_CAP) }, 'user', 1);
    expect(atCap.item.text).toHaveLength(OCR_TEXT_CAP);

    const padded = await readUpload(
      file,
      { ...meta, ocrText: ` ${'a'.repeat(OCR_TEXT_CAP)} ` },
      'user',
      1,
    );
    expect(padded.item.text).toHaveLength(OCR_TEXT_CAP);

    await expect(
      readUpload(file, { ...meta, ocrText: 'a'.repeat(OCR_TEXT_CAP + 1) }, 'user', 1),
    ).rejects.toMatchObject({ status: 400, message: 'That file is too large' });

    const { app, admin } = await knowledgeApp();
    const res = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        PNG,
        'scan.png',
        {
          title: 'Scan',
          confidentiality: 'internal',
          ocrText: 'a'.repeat(600_000),
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        },
        'image/png',
      ),
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain('That file is too large');
    expect(text.length).toBeLessThan(500);
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(0);
  });
});
