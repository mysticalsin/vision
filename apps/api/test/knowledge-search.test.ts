import { beforeEach, describe, expect, it } from 'vitest';
import { call, clearKnowledge, knowledgeApp, knowledgeForm } from './knowledge-helpers.js';

const enc = new TextEncoder();

beforeEach(clearKnowledge);

async function upload(
  app: Awaited<ReturnType<typeof knowledgeApp>>['app'],
  cookie: string,
  text: string,
  fields: Record<string, string>,
) {
  const res = await call(app, 'POST', '/api/admin/knowledge/items', {
    cookie,
    body: knowledgeForm(enc.encode(text), 'note.txt', fields),
  });
  expect(res.status).toBe(201);
}

describe('knowledge search', () => {
  it('filters by kind, label, region and year and returns a snippet plus provenance', async () => {
    const { app, admin } = await knowledgeApp();
    const base = { label: 'sales_knowledge', confidentiality: 'internal' };
    await upload(app, admin.cookie, 'The harbour invoice is filed with the proposal.', {
      ...base,
      title: 'EU proposal',
      kind: 'proposal',
      region: 'EU',
      year: '2026',
    });
    await upload(app, admin.cookie, 'The harbour invoice is requested in the rfp.', {
      ...base,
      title: 'EU rfp',
      kind: 'rfp',
      region: 'EU',
      year: '2026',
    });
    await upload(app, admin.cookie, 'The harbour invoice moved to APAC.', {
      ...base,
      title: 'APAC proposal',
      kind: 'proposal',
      region: 'APAC',
      year: '2024',
    });

    const res = await call(
      app,
      'GET',
      '/api/admin/knowledge/search?q=harbour&kind=proposal&label=sales_knowledge&region=EU&year=2026',
      { cookie: admin.cookie },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      hits: {
        snippet: string;
        item: {
          title: string;
          kind: string;
          provenance: {
            adapter: string;
            tenantId: string;
            sourceId: string;
            contentSha256: string;
          };
        };
      }[];
    };
    expect(body.hits).toHaveLength(1);
    expect(body.hits[0]?.item.title).toBe('EU proposal');
    expect(body.hits[0]?.item.kind).toBe('proposal');
    expect(body.hits[0]?.snippet.toLowerCase()).toContain('harbour');
    expect(body.hits[0]?.item.provenance).toMatchObject({
      adapter: 'upload',
      tenantId: 'local',
      sourceId: 'upload',
    });
    expect(body.hits[0]?.item.provenance.contentSha256).toMatch(/^[a-f0-9]{64}$/);
  });
});
