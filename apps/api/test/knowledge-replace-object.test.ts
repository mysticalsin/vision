/**
 * A corrected reading is stored in the object before the database changes.
 * A failed write leaves the previous reading in both places.
 */
import { env } from 'cloudflare:test';
import type { Storage, StorageBody } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { signedIn, testApp, testDeps } from './helpers.js';
import { call, clearKnowledge, knowledgeForm } from './knowledge-helpers.js';

const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  ),
  (char) => char.charCodeAt(0),
);

function failTextPuts(inner: Storage, fail: () => boolean): Storage {
  return {
    put(key: string, body: StorageBody, opts: { contentType: string; size?: number }) {
      if (fail() && key.endsWith('/text.md')) return Promise.reject(new Error('disk full'));
      return inner.put(key, body, opts);
    },
    get: (key, opts) => inner.get(key, opts),
    head: (key) => inner.head(key),
    delete: (key) => inner.delete(key),
    deletePrefix: (prefix) => inner.deletePrefix(prefix),
    list: (prefix) => inner.list(prefix),
    createMultipart: (key, contentType) => inner.createMultipart(key, contentType),
    uploadPart: (key, uploadId, partNumber, body, opts) =>
      inner.uploadPart(key, uploadId, partNumber, body, opts),
    completeMultipart: (key, uploadId, parts) => inner.completeMultipart(key, uploadId, parts),
    abortMultipart: (key, uploadId) => inner.abortMultipart(key, uploadId),
  };
}

beforeEach(clearKnowledge);

describe('knowledge text replace', () => {
  it('keeps the previous reading when the new text cannot be stored', async () => {
    const deps = testDeps();
    let fail = false;
    deps.storage = failTextPuts(deps.storage, () => fail);
    const app = testApp(deps);
    const owner = await signedIn(deps, 'admin');
    const fields = {
      title: 'Scan',
      confidentiality: 'internal',
      ocrText: 'Harbour original',
      ocrConfidence: '90',
      ocrPages: JSON.stringify([{ page: 1, confidence: 90 }]),
    };
    const first = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(PNG, 'scan.png', fields, 'image/png'),
    });
    const created = (await first.json()) as { item: { id: string } };
    expect(first.status).toBe(201);
    const id = created.item.id;

    fail = true;
    const again = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: owner.cookie,
      body: knowledgeForm(
        PNG,
        'scan.png',
        { ...fields, ocrText: 'Harbour corrected', ocrCorrected: '1' },
        'image/png',
      ),
    });
    expect(again.status, await again.text()).toBe(500);

    const preview = (await (
      await call(app, 'GET', `/api/admin/knowledge/items/${id}`, { cookie: owner.cookie })
    ).json()) as { preview: string };
    expect(preview.preview).toContain('Harbour original');
    expect(preview.preview).not.toContain('Harbour corrected');
    const object = await env.BUCKET.get(`knowledge/local/${id}/text.md`);
    expect(await object?.text()).toBe('Harbour original');
  });
});
