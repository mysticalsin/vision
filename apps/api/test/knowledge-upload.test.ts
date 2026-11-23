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
});
