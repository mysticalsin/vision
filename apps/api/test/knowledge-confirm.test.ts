/**
 * A file alone must not become a knowledge item. Title and confidentiality have to be sent.
 */
import { readUpload } from '@vision/cf/knowledge/upload';
import { AppError } from '@vision/core';
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, clearKnowledge, count, knowledgeApp } from './knowledge-helpers.js';

const bytes = new TextEncoder().encode('Harbour note for the client');

function form(fields: Record<string, string> = {}): FormData {
  const body = new FormData();
  body.set('file', new File([bytes], 'harbour-note.txt', { type: 'text/plain' }));
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  return body;
}

beforeEach(clearKnowledge);

describe('knowledge confirm', () => {
  it('stores nothing until the title and the confidentiality are sent', async () => {
    const { app, admin } = await knowledgeApp();

    for (const fields of [{}, { title: 'Client note' }, { confidentiality: 'named_client' }]) {
      const omitted = await call(app, 'POST', '/api/admin/knowledge/items', {
        cookie: admin.cookie,
        body: form(fields),
      });
      expect(omitted.status).toBe(400);
      expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(0);
      const hidden = await env.BUCKET.list({ prefix: 'knowledge/local/' });
      expect(hidden.objects).toHaveLength(0);
    }

    const saved = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: form({ title: 'Client note', confidentiality: 'named_client' }),
    });
    expect(saved.status).toBe(201);
    const item = ((await saved.json()) as { item: { title: string; confidentiality: string } })
      .item;
    expect(item.title).toBe('Client note');
    expect(item.confidentiality).toBe('named_client');
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(1);
  });

  it('a POST without confidentiality returns 400 and stores no row or object', async () => {
    const { app, admin } = await knowledgeApp();
    const omitted = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: form({ title: 'Client note' }),
    });
    expect(omitted.status).toBe(400);
    expect(await count('SELECT COUNT(*) AS n FROM source_items')).toBe(0);
    const hidden = await env.BUCKET.list({ prefix: 'knowledge/local/' });
    expect(hidden.objects).toHaveLength(0);
  });

  it('readUpload refuses a missing confidentiality instead of filling internal', async () => {
    const file = new File([bytes], 'harbour-note.txt', { type: 'text/plain' });
    await expect(
      readUpload(file, { title: 'Client note' }, '01ADMIN', 1_700_000_000_000),
    ).rejects.toMatchObject({
      name: 'AppError',
      status: 400,
      message: 'Confidentiality is required',
    } satisfies Partial<AppError>);
  });
});
