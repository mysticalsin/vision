import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  call,
  clearKnowledge,
  count,
  knowledgeApp,
  knowledgeForm,
  PHRASE,
} from './knowledge-helpers.js';

const bytes = new TextEncoder().encode(`${PHRASE}\n`);

beforeEach(clearKnowledge);

describe('knowledge upload', () => {
  it('stores one item and adds nothing when the same bytes are uploaded again', async () => {
    const { app, admin } = await knowledgeApp();
    const fields = {
      title: 'Northwind proposal',
      kind: 'proposal',
      label: 'sales_knowledge',
      confidentiality: 'internal',
      region: 'EU',
      year: '2026',
    };
    const first = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(bytes, 'northwind.txt', fields),
    });
    expect(first.status).toBe(201);
    const created = (await first.json()) as { created: boolean; item: { id: string } };
    expect(created.created).toBe(true);

    const again = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(bytes, 'copy-of-northwind.txt', { ...fields, title: 'Other title' }),
    });
    expect(again.status).toBe(200);
    const duplicate = (await again.json()) as { created: boolean; item: { id: string } };
    expect(duplicate.created).toBe(false);
    expect(duplicate.item.id).toBe(created.item.id);

    expect(await count('SELECT count(*) AS n FROM source_items')).toBe(1);
    expect(await count('SELECT count(*) AS n FROM item_versions')).toBe(1);
    expect(await count('SELECT count(*) AS n FROM knowledge_chunks')).toBeGreaterThan(0);
    expect(
      await count(`SELECT count(*) AS n FROM audit_log WHERE action = 'knowledge.create'`),
    ).toBe(1);
    const listed = await env.BUCKET.list({ prefix: `knowledge/local/${created.item.id}/` });
    expect(listed.objects.map((object) => object.key).sort()).toEqual([
      `knowledge/local/${created.item.id}/original`,
      `knowledge/local/${created.item.id}/text.md`,
    ]);
  });

  it('sends the stored file back under the name it was uploaded with', async () => {
    const { app, admin } = await knowledgeApp();
    const uploaded = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(bytes, 'northwind.txt', {
        confidentiality: 'internal',
        title: 'Northwind proposal',
      }),
    });
    expect(uploaded.status).toBe(201);
    const created = (await uploaded.json()) as { item: { id: string } };
    const file = await call(app, 'GET', `/api/admin/knowledge/items/${created.item.id}/file`, {
      cookie: admin.cookie,
    });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toBe('application/octet-stream');
    expect(file.headers.get('cache-control')).toContain('no-store');
    const disposition = file.headers.get('content-disposition') ?? '';
    expect(disposition).toContain('attachment');
    expect(disposition).toContain('northwind.txt');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
    expect(
      await count(`SELECT count(*) AS n FROM audit_log WHERE action = 'knowledge.download'`),
    ).toBe(1);
    const missing = await call(
      app,
      'GET',
      '/api/admin/knowledge/items/01ARZ3NDEKTSV4RRFFQ69G5FAV/file',
      { cookie: admin.cookie },
    );
    expect(missing.status).toBe(404);
  });

  it('accepts a text file at 25 MiB and one byte under, and refuses one byte over', async () => {
    const limit = 25 * 1024 * 1024;
    const { app, admin } = await knowledgeApp();
    const fields = { confidentiality: 'internal', title: 'Sized note' };
    const under = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(new Uint8Array(limit - 1).fill(0x61), 'under.txt', fields),
    });
    expect(under.status, await under.clone().text()).toBe(201);
    const at = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(new Uint8Array(limit).fill(0x62), 'at.txt', fields),
    });
    expect(at.status, await at.clone().text()).toBe(201);
    const over = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(new Uint8Array(limit + 1).fill(0x63), 'over.txt', fields),
    });
    expect(over.status).toBe(400);
    expect(await over.text()).toContain('too large');
  }, 120_000);

  it('types a file from the sanitized name, including bidi around the extension', async () => {
    const { app, admin } = await knowledgeApp();
    const fields = { confidentiality: 'internal', title: 'Clean note' };
    const kept = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(bytes, `note.txt${'\u202E'}${'\u200B'}${'\uFE0F'}`, fields),
    });
    expect(kept.status, await kept.clone().text()).toBe(201);
    const keptBody = (await kept.json()) as {
      item: { provenance: { locator: { filename: string } } };
    };
    expect(keptBody.item.provenance.locator.filename).toBe('note.txt');

    const spoof = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(bytes, `note.txt${'\u202E'}.exe`, fields),
    });
    expect(spoof.status).toBe(400);
    const spoofBody = await spoof.text();
    expect(spoofBody).toContain('That file type is not supported');
    expect(spoofBody).not.toContain('note.txt');
  });

  it('stores a locator filename without control or bidi characters', async () => {
    const { app, admin } = await knowledgeApp();
    const response = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(bytes, `note${'\u202E'}${'\u007F'}${'\u0085'}.txt`, {
        confidentiality: 'internal',
        title: 'Clean note',
      }),
    });
    expect(response.status, await response.clone().text()).toBe(201);
    const body = (await response.json()) as {
      item: { provenance: { locator: { filename: string } } };
    };
    expect(body.item.provenance.locator.filename).toBe('note.txt');
  });
});
