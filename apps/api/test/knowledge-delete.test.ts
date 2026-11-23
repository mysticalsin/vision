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

beforeEach(clearKnowledge);

describe('knowledge delete', () => {
  it('removes the rows, the full-text entry and the stored objects', async () => {
    const { app, admin } = await knowledgeApp();
    const created = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(new TextEncoder().encode(`${PHRASE}\n`), 'northwind.txt', {
        title: 'Northwind proposal',
        kind: 'proposal',
        label: 'sales_knowledge',
      }),
    });
    expect(created.status).toBe(201);
    const { item } = (await created.json()) as { item: { id: string } };

    const before = await env.DB.prepare(
      `SELECT count(*) AS n FROM knowledge_fts WHERE knowledge_fts MATCH 'northwind'`,
    ).first<{ n: number }>();
    expect(before?.n).toBeGreaterThan(0);
    const stored = await env.BUCKET.list({ prefix: `knowledge/local/${item.id}/` });
    expect(stored.objects.length).toBe(2);

    const removed = await call(app, 'DELETE', `/api/admin/knowledge/items/${item.id}`, {
      cookie: admin.cookie,
    });
    expect(removed.status).toBe(204);

    expect(await count(`SELECT count(*) AS n FROM source_items WHERE id = '${item.id}'`)).toBe(0);
    expect(
      await count(`SELECT count(*) AS n FROM item_versions WHERE item_id = '${item.id}'`),
    ).toBe(0);
    expect(
      await count(`SELECT count(*) AS n FROM knowledge_chunks WHERE item_id = '${item.id}'`),
    ).toBe(0);
    const after = await env.DB.prepare(
      `SELECT count(*) AS n FROM knowledge_fts WHERE knowledge_fts MATCH 'northwind'`,
    ).first<{ n: number }>();
    expect(after?.n).toBe(0);
    const gone = await env.BUCKET.list({ prefix: `knowledge/local/${item.id}/` });
    expect(gone.objects).toEqual([]);
    expect(
      await count(`SELECT count(*) AS n FROM audit_log WHERE action = 'knowledge.delete'`),
    ).toBe(1);
  });
});
