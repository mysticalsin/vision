import { env } from 'cloudflare:test';
import { UPLOAD_TENANT_ID, type Storage } from '@vision/core';
import type { Db } from '@vision/db';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { csrfHeaders, ORIGIN, signedIn } from './helpers.js';
import {
  call,
  clearKnowledge,
  count,
  knowledgeApp,
  knowledgeForm,
  PHRASE,
} from './knowledge-helpers.js';

const BUDGET = 20;
const WINDOW_MS = 60_000;

beforeEach(clearKnowledge);

function note(label: string): Uint8Array {
  return new TextEncoder().encode(`${PHRASE} ${label}\n`);
}

function upload(
  app: Awaited<ReturnType<typeof knowledgeApp>>['app'],
  cookie: string,
  label: string,
) {
  return call(app, 'POST', '/api/admin/knowledge/items', {
    cookie,
    body: knowledgeForm(note(label), `${label}.txt`, { confidentiality: 'internal' }),
  });
}

/** A chunked body has no Content-Length, so the size cap is the middleware that would buffer it. */
function chunked(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** Larger than the knowledge body cap (25 MiB plus a 64 KiB envelope). */
function overTheCap(): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(1024 * 1024);
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < 26; i += 1) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function postStream(
  app: Awaited<ReturnType<typeof knowledgeApp>>['app'],
  cookie: string,
  body: ReadableStream<Uint8Array>,
) {
  return app.request(`${ORIGIN}/api/admin/knowledge/items`, {
    method: 'POST',
    headers: { ...csrfHeaders, Cookie: cookie },
    body,
    // @ts-expect-error duplex is required for a streamed request body
    duplex: 'half',
  });
}

describe('knowledge upload rate limit', () => {
  it('names a 20-per-minute budget for one user in the upload tenant', async () => {
    const route = await import('../src/routes/admin-knowledge.js');
    expect(route.KNOWLEDGE_UPLOADS_PER_MINUTE).toBe(BUDGET);
    expect(route.KNOWLEDGE_UPLOAD_WINDOW_MS).toBe(WINDOW_MS);
  });

  it('allows 20 uploads for one user; the 21st is 429 with Retry-After, and another user is not limited', async () => {
    const { app, deps, admin } = await knowledgeApp();
    for (let i = 1; i <= BUDGET; i += 1) {
      const res = await upload(app, admin.cookie, `allowed-${i}`);
      expect(res.status, `upload ${i}`).toBe(201);
    }
    const over = await upload(app, admin.cookie, 'over-the-budget');
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBe(String(WINDOW_MS / 1000));
    expect(await over.json()).toMatchObject({ error: { code: 'rate_limited' } });
    expect(await count('SELECT count(*) AS n FROM source_items')).toBe(BUDGET);

    const other = await signedIn(deps, 'admin');
    const theirs = await upload(app, other.cookie, 'other-user');
    expect(theirs.status).toBe(201);
    const again = await upload(app, admin.cookie, 'still-over');
    expect(again.status).toBe(429);

    const keys = (
      await env.DB.prepare('SELECT key, count AS n FROM rate_limits').all<{
        key: string;
        n: number;
      }>()
    ).results;
    const mine = `knowledge:upload:${UPLOAD_TENANT_ID}:${admin.user.id}`;
    const otherKey = `knowledge:upload:${UPLOAD_TENANT_ID}:${other.user.id}`;
    expect(keys.find((row) => row.key === mine)?.n).toBeGreaterThanOrEqual(BUDGET + 1);
    expect(keys.find((row) => row.key === otherKey)?.n).toBe(1);
    expect(mine).not.toBe(otherKey);
  });

  it('answers 429 before a chunked body is read and before an invalid body is parsed', async () => {
    const { app, deps, admin } = await knowledgeApp();
    const withinCap = await signedIn(deps, 'admin');
    const capped = await postStream(app, withinCap.cookie, overTheCap());
    expect(capped.status).toBe(400);
    expect(await capped.text()).toContain('too large');

    for (let i = 1; i <= BUDGET; i += 1) {
      expect((await upload(app, admin.cookie, `fill-${i}`)).status).toBe(201);
    }
    const denied = await postStream(
      app,
      admin.cookie,
      chunked(new TextEncoder().encode('not a knowledge file')),
    );
    expect(denied.status).toBe(429);
    expect(denied.headers.get('retry-after')).toBe(String(WINDOW_MS / 1000));
    const oversized = await postStream(app, admin.cookie, overTheCap());
    expect(oversized.status).toBe(429);
    expect(await oversized.json()).toMatchObject({ error: { code: 'rate_limited' } });

    const parsed = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: admin.cookie,
      body: new FormData(),
    });
    expect(parsed.status).toBe(429);
    expect(await count('SELECT count(*) AS n FROM source_items')).toBe(BUDGET);
  });
});

async function stored(): Promise<{
  rows: number;
  versions: number;
  chunks: number;
  keys: string[];
}> {
  const listed = await env.BUCKET.list({ prefix: 'knowledge/' });
  return {
    rows: await count('SELECT count(*) AS n FROM source_items'),
    versions: await count('SELECT count(*) AS n FROM item_versions'),
    chunks: await count('SELECT count(*) AS n FROM knowledge_chunks'),
    keys: listed.objects.map((object) => object.key).sort(),
  };
}

function withPut(
  base: Storage,
  put: (key: string, body: Uint8Array | string, opts: { contentType: string }) => Promise<void>,
): Storage {
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === 'put') return put;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

describe('knowledge upload stores objects before the row', () => {
  it('a failed original put leaves no row and no object, and the row did not exist yet', async () => {
    const first = await knowledgeApp();
    const rowsAtPut: number[] = [];
    const storage = withPut(first.deps.storage, async (key, body, opts) => {
      rowsAtPut.push(await count('SELECT count(*) AS n FROM source_items'));
      await first.deps.storage.put(key, body, opts);
      throw new Error('storage failed');
    });
    const app = createApp({ ...first.deps, storage });
    const res = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: first.admin.cookie,
      body: knowledgeForm(note('original-fails'), 'note.txt', { confidentiality: 'internal' }),
    });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(rowsAtPut).toEqual([0]);
    expect(await stored()).toEqual({ rows: 0, versions: 0, chunks: 0, keys: [] });
  });

  it('a failed text put leaves no row and no object, and neither put saw a row', async () => {
    const first = await knowledgeApp();
    const rowsAtPut: number[] = [];
    const storage = withPut(first.deps.storage, async (key, body, opts) => {
      rowsAtPut.push(await count('SELECT count(*) AS n FROM source_items'));
      await first.deps.storage.put(key, body, opts);
      if (rowsAtPut.length >= 2) throw new Error('storage failed');
    });
    const app = createApp({ ...first.deps, storage });
    const res = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: first.admin.cookie,
      body: knowledgeForm(note('text-fails'), 'note.txt', { confidentiality: 'internal' }),
    });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(rowsAtPut).toEqual([0, 0]);
    expect(await stored()).toEqual({ rows: 0, versions: 0, chunks: 0, keys: [] });
  });

  it('a failed insert leaves no row and no object, and both objects existed first', async () => {
    const first = await knowledgeApp();
    const written: string[] = [];
    let objectsAtInsert = -1;
    const storage = withPut(first.deps.storage, async (key, body, opts) => {
      written.push(key);
      await first.deps.storage.put(key, body, opts);
    });
    const db = new Proxy(first.deps.db, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return () => {
            objectsAtInsert = written.length;
            return Promise.reject(new Error('insert failed'));
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as Db;
    const app = createApp({ ...first.deps, storage, db });
    const res = await call(app, 'POST', '/api/admin/knowledge/items', {
      cookie: first.admin.cookie,
      body: knowledgeForm(note('insert-fails'), 'note.txt', { confidentiality: 'internal' }),
    });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(objectsAtInsert).toBe(2);
    expect(written.map((key) => key.split('/').at(-1)).sort()).toEqual(['original', 'text.md']);
    expect(await stored()).toEqual({ rows: 0, versions: 0, chunks: 0, keys: [] });
  });
});
