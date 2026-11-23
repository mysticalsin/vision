import { env } from 'cloudflare:test';
import JSZip from 'jszip';
import { beforeEach, describe, expect, it } from 'vitest';
import { pdfFixture, txtFixture } from '../../../packages/cf/src/knowledge/fixtures.js';
import { knowledgeItemPrefix, type Storage } from '@vision/core';
import { call, clearKnowledge, count, knowledgeApp, knowledgeForm } from './knowledge-helpers.js';

beforeEach(clearKnowledge);

function failingStorage(base: Storage, fail: 'put' | 'deletePrefix'): Storage {
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === fail) {
        return async () => {
          throw new Error('storage failed');
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

describe('knowledge upload limits in the worker', () => {
  it('rejects an empty file', async () => {
    const { app, admin } = await knowledgeApp();
    const res = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(new Uint8Array(), 'empty.txt'),
    });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('empty.txt');
  });

  it('rejects a file whose bytes do not match the type', async () => {
    const { app, admin } = await knowledgeApp();
    const asText = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(pdfFixture(), 'note.txt', {}, 'text/plain'),
    });
    expect(asText.status).toBe(400);
    const asPdf = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(txtFixture(), 'note.pdf', {}, 'application/pdf'),
    });
    expect(asPdf.status).toBe(400);
  });

  it('rejects an oversized query or region', async () => {
    const { app, admin } = await knowledgeApp();
    const q = await call(app, 'GET', `/api/admin/knowledge/search?q=${'a'.repeat(300)}`, {
      cookie: admin.cookie,
    });
    expect(q.status).toBe(400);
    const region = await call(app, 'GET', `/api/admin/knowledge/search?region=${'e'.repeat(100)}`, {
      cookie: admin.cookie,
    });
    expect(region.status).toBe(400);
  });

  it('rejects a text that would become too many chunks', async () => {
    const { app, admin } = await knowledgeApp();
    const res = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(new TextEncoder().encode(`${'harbour '.repeat(80_000)}\n`), 'big.txt'),
    });
    expect(res.status).toBe(400);
  });

  it('rejects a zip whose uncompressed size is far above the compressed size', async () => {
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    );
    zip.file(
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    );
    zip.file(
      'word/document.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:p><w:r><w:t>${'A'.repeat(300_000)}</w:t></w:r></w:p></w:body>
</w:document>`,
    );
    const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
    const { app, admin } = await knowledgeApp();
    const res = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        bytes,
        'bomb.docx',
        {},
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    });
    expect(res.status).toBe(400);
  });

  it('does not keep an item when storing the file fails, and does not report a delete that left the file', async () => {
    const phrase = new TextEncoder().encode('Northwind keeps the regional proposal\n');
    const first = await knowledgeApp();
    const failing = failingStorage(first.deps.storage, 'put');
    const app = (await import('../src/app.js')).createApp({ ...first.deps, storage: failing });
    const created = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: first.admin.cookie,
      body: knowledgeForm(phrase, 'note.txt'),
    });
    expect(created.status).toBeGreaterThanOrEqual(500);
    expect(await count('SELECT count(*) AS n FROM source_items')).toBe(0);

    const retry = await call(first.app, 'POST', '/api/admin/knowledge/items', {
      cookie: first.admin.cookie,
      body: knowledgeForm(phrase, 'note.txt'),
    });
    expect(retry.status).toBe(201);
    const id = ((await retry.json()) as { item: { id: string } }).item.id;

    const deleter = await knowledgeApp();
    const broken = failingStorage(deleter.deps.storage, 'deletePrefix');
    const deleteApp = (await import('../src/app.js')).createApp({
      ...deleter.deps,
      storage: broken,
    });
    const removed = await call(deleteApp, 'DELETE', `/api/admin/knowledge/items/${id}`, {
      cookie: deleter.admin.cookie,
    });
    expect(removed.status).not.toBe(204);
    const still = await env.BUCKET.list({ prefix: `knowledge/local/${id}/` });
    expect(still.objects.length).toBeGreaterThan(0);
    expect(await count('SELECT count(*) AS n FROM source_items')).toBe(1);

    const again = await call(deleter.app, 'DELETE', `/api/admin/knowledge/items/${id}`, {
      cookie: deleter.admin.cookie,
    });
    expect(again.status).toBe(204);
    expect(await count('SELECT count(*) AS n FROM source_items')).toBe(0);
    const gone = await env.BUCKET.list({ prefix: `knowledge/local/${id}/` });
    expect(gone.objects.length).toBe(0);
  });

  it('removes an object already stored when a later write fails', async () => {
    const phrase = new TextEncoder().encode('Northwind keeps the regional proposal\n');
    const first = await knowledgeApp();
    const keys: string[] = [];
    const storage: Storage = new Proxy(first.deps.storage, {
      get(target, prop, receiver) {
        if (prop === 'put') {
          return async (key: string, body: Uint8Array | string, opts: { contentType: string }) => {
            keys.push(key);
            await target.put(key, body, opts);
            throw new Error('storage failed');
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const app = (await import('../src/app.js')).createApp({ ...first.deps, storage });
    const created = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: first.admin.cookie,
      body: knowledgeForm(phrase, 'note.txt'),
    });
    expect(created.status).toBeGreaterThanOrEqual(500);
    expect(keys.length).toBeGreaterThan(0);
    const id = keys[0]?.split('/')[2] ?? '';
    const left = await env.BUCKET.list({ prefix: knowledgeItemPrefix(id) });
    expect(left.objects.length).toBe(0);
    expect(await count('SELECT count(*) AS n FROM source_items')).toBe(0);
  });
});
