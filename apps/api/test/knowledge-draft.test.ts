/**
 * A reviewed image is stored before Save. Reloading the page reads that draft back.
 */
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { signedIn, testApp, testDeps } from './helpers.js';
import { call, clearKnowledge, count, knowledgeForm } from './knowledge-helpers.js';

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  ),
  (char) => char.charCodeAt(0),
);

beforeEach(clearKnowledge);

describe('knowledge OCR drafts', () => {
  it('keeps a reviewed image for its owner and saves it into the store', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const owner = await signedIn(deps, 'admin');
    const other = await signedIn(deps, 'admin');

    const saved = await call(app, 'POST', '/api/admin/knowledge/drafts', {
      cookie: owner.cookie,
      body: knowledgeForm(
        PNG,
        'scan.png',
        {
          ocrText: 'Harbour scan',
          ocrConfidence: '90',
          ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
          ocrLanguage: 'eng',
        },
        'image/png',
      ),
    });
    expect(saved.status).toBe(201);
    const draft = ((await saved.json()) as { draft: { id: string; text: string } }).draft;
    expect(draft.text).toBe('Harbour scan');

    const listed = (await (
      await call(app, 'GET', '/api/admin/knowledge/drafts', { cookie: owner.cookie })
    ).json()) as { drafts: { id: string; text: string }[] };
    expect(listed.drafts.map((item) => item.id)).toContain(draft.id);
    expect(listed.drafts.find((item) => item.id === draft.id)?.text).toBe('Harbour scan');

    const hidden = (await (
      await call(app, 'GET', '/api/admin/knowledge/drafts', { cookie: other.cookie })
    ).json()) as { drafts: { id: string }[] };
    expect(hidden.drafts.map((item) => item.id)).not.toContain(draft.id);

    const promoted = await call(app, 'POST', `/api/admin/knowledge/drafts/${draft.id}/save`, {
      cookie: owner.cookie,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Harbour scan',
        confidentiality: 'internal',
        ocrText: 'Harbour scan',
        ocrConfidence: '90',
        ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
        ocrLanguage: 'eng',
      }),
    });
    expect(promoted.status).toBe(201);
    const promotedBody = (await promoted.json()) as {
      created: boolean;
      item: { id: string };
    };
    expect(promotedBody.created).toBe(true);
    const item = promotedBody.item;

    const gone = (await (
      await call(app, 'GET', '/api/admin/knowledge/drafts', { cookie: owner.cookie })
    ).json()) as { drafts: { id: string }[] };
    expect(gone.drafts.map((row) => row.id)).not.toContain(draft.id);
    const visible = (await (
      await call(app, 'GET', '/api/admin/knowledge/items', { cookie: owner.cookie })
    ).json()) as { items: { id: string }[] };
    expect(visible.items.map((row) => row.id)).toContain(item.id);
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(1);
    expect(await env.BUCKET.head(`knowledge/drafts/${draft.id}/original`)).toBeNull();
  });
});
