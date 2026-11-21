/**
 * Model files are served from the existing bucket on /models, for a knowledge
 * administrator, with range requests and a miss as 404.
 */
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';
import { ocrModelKey } from '../src/routes/ocr-models.js';

const KEY =
  'models/onnx-community/GLM-OCR-ONNX/aea46198f09e3aa2b63422dd234f1cc66afffe52/config.json';
const PATH = `/${KEY}`;
const BODY = Uint8Array.of(10, 11, 12, 13, 14, 15, 16, 17, 18, 19);

beforeEach(async () => {
  const { objects } = await env.BUCKET.list({ prefix: 'models/' });
  if (objects.length > 0) await env.BUCKET.delete(objects.map((object) => object.key));
  await env.DB.batch(['sessions', 'users'].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

async function putModel(): Promise<void> {
  await env.BUCKET.put(KEY, BODY, {
    httpMetadata: { contentType: 'application/octet-stream' },
  });
}

describe('ocr model route', () => {
  it('refuses a path that would leave the models prefix', () => {
    expect(ocrModelKey(PATH)).toBe(KEY);
    expect(ocrModelKey('/models/a/../../secrets/note')).toBeNull();
    expect(ocrModelKey('/models/..%2Fsecrets/note')).toBeNull();
    expect(ocrModelKey('/models/')).toBeNull();
  });

  it('answers 401 to an anonymous caller and 403 to a member', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const member = await signedIn(deps, 'member');
    await putModel();
    expect((await call(app, 'GET', PATH)).status).toBe(401);
    expect((await call(app, 'GET', PATH, { cookie: member.cookie })).status).toBe(403);
  });

  it('serves the object to a knowledge admin with an immutable cache header', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await putModel();
    const res = await call(app, 'GET', PATH, { cookie: admin.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BODY);
  });

  it('honours a byte range', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await putModel();
    const res = await call(app, 'GET', PATH, {
      cookie: admin.cookie,
      headers: { Range: 'bytes=2-5' },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 2-5/10');
    expect(res.headers.get('content-length')).toBe('4');
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BODY.subarray(2, 6));
  });

  it('answers 416 when the range starts past the end', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await putModel();
    const res = await call(app, 'GET', PATH, {
      cookie: admin.cookie,
      headers: { Range: 'bytes=20-' },
    });
    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe('bytes */10');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('answers 404 when the object is missing', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const res = await call(app, 'GET', `${PATH}.missing`, { cookie: admin.cookie });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } });
  });
});
