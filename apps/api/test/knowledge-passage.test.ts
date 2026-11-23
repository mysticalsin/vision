import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, clearKnowledge, knowledgeApp, knowledgeForm } from './knowledge-helpers.js';

beforeEach(clearKnowledge);

describe('knowledge passages', () => {
  it('returns each match with its exact text and where that text sits', async () => {
    const { app, admin } = await knowledgeApp();
    const created = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: knowledgeForm(
        new TextEncoder().encode('The harbour invoice is filed with the proposal.\n'),
        'note.txt',
        {
          title: 'EU proposal',
          kind: 'proposal',
          label: 'sales_knowledge',
          confidentiality: 'internal',
          region: 'EU',
          year: '2026',
        },
      ),
    });
    expect(created.status).toBe(201);

    const res = await call(
      app,
      'GET',
      '/api/admin/knowledge/search?q=harbour&kind=proposal&label=sales_knowledge&region=EU&year=2026',
      { cookie: admin.cookie },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      hits: {
        text: string;
        location: {
          itemId: string;
          chunkId: string;
          start: number;
          end: number;
          provenance: {
            adapter: string;
            tenantId: string;
            sourceId: string;
            contentSha256: string;
          };
        };
      }[];
    };
    expect(body.hits.length).toBeGreaterThan(0);
    const hit = body.hits[0];
    expect(hit).toBeTruthy();
    const chunk = await env.DB.prepare(
      `SELECT id, text FROM knowledge_chunks WHERE id = ? AND item_id = ?`,
    )
      .bind(hit?.location.chunkId, hit?.location.itemId)
      .first<{ id: string; text: string }>();
    expect(chunk?.text.slice(hit?.location.start, hit?.location.end)).toBe(hit?.text);
    expect(hit?.text.toLowerCase()).toContain('harbour');
    expect(hit?.location.start).toBeGreaterThanOrEqual(0);
    expect(hit?.location.end).toBeGreaterThan(hit?.location.start ?? 0);
    expect(hit?.location.provenance).toMatchObject({
      adapter: 'upload',
      tenantId: 'local',
      sourceId: 'upload',
    });
    expect(hit?.location.provenance.contentSha256).toMatch(/^[a-f0-9]{64}$/);
  });
});
