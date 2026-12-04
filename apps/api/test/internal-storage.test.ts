import { env } from 'cloudflare:test';
import { MEDIA_TOKEN_TTL_MS, signMediaToken } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ORIGIN, csrfHeaders, signedIn, testApp, testDeps } from './helpers.js';

const NOW = 1_700_000_000_000;
const { mediaSecret: CONTAINER_SECRET, mediaTokenSecret: SECRET } = testDeps().config.secrets;
const PREFIX = 'videos/vid-a/versions/ver-a/';
const SOURCE = 'videos/vid-a/source/original.mp4';
const OTHER = 'videos/vid-b/versions/ver-b/';
const MIB = 1024 * 1024;

const mint = (claims: Partial<{ prefix: string; sourceKey: string; exp: number }> = {}) =>
  signMediaToken(
    { prefix: PREFIX, sourceKey: SOURCE, exp: NOW + MEDIA_TOKEN_TTL_MS, ...claims },
    SECRET,
  );

const url = (key: string) => `${ORIGIN}/internal/storage/${key}`;

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

function put(
  app: ReturnType<typeof testApp>,
  key: string,
  token: string | null,
  body: string | Uint8Array | null,
  headers: Record<string, string> = {},
) {
  const size =
    body === null
      ? 0
      : typeof body === 'string'
        ? new TextEncoder().encode(body).length
        : body.length;
  return app.request(url(key), {
    method: 'PUT',
    body,
    headers: {
      'Content-Length': String(size),
      ...(token ? bearer(token) : {}),
      ...headers,
    },
  });
}

const get = (app: ReturnType<typeof testApp>, key: string, token: string | null) =>
  app.request(url(key), { headers: token ? bearer(token) : {} });

async function stored(key: string): Promise<string | null> {
  const object = await env.BUCKET.get(key);
  return object ? object.text() : null;
}

beforeEach(async () => {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
  await env.BUCKET.put(SOURCE, 'source-bytes', { httpMetadata: { contentType: 'video/mp4' } });
  await env.BUCKET.put(`${OTHER}analysis/media.json`, '{"b":1}');
});

describe('GET /internal/storage/*', () => {
  it('streams the source and outputs with their content type, uncacheable', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const token = await mint();
    await env.BUCKET.put(`${PREFIX}poster.jpg`, 'jpeg', {
      httpMetadata: { contentType: 'image/jpeg' },
    });

    const source = await get(app, SOURCE, token);
    expect(source.status).toBe(200);
    expect(new TextDecoder().decode(await source.arrayBuffer())).toBe('source-bytes');
    expect(source.headers.get('content-type')).toBe('video/mp4');
    expect(source.headers.get('content-length')).toBe('12');
    expect(source.headers.get('cache-control')).toBe('no-store');
    expect(source.headers.get('x-content-type-options')).toBe('nosniff');

    const poster = await get(app, `${PREFIX}poster.jpg`, token);
    expect(poster.status).toBe(200);
    expect(poster.headers.get('content-type')).toBe('image/jpeg');
    expect(new TextDecoder().decode(await poster.arrayBuffer())).toBe('jpeg');
  });

  it('answers 404 for a missing key inside the scope (checkpoint probing relies on it)', async () => {
    const res = await get(
      testApp({ clock: { now: () => NOW } }),
      `${PREFIX}analysis/.done-probe`,
      await mint(),
    );
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it('forbids a token for prefix A under prefix B', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const res = await get(app, `${OTHER}analysis/media.json`, await mint());
    expect(res.status).toBe(403);
    expect(await res.text()).not.toContain('"b"');
  });

  it('forbids a key that does not exist and is out of scope the same way (no existence oracle)', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    expect((await get(app, `${OTHER}nothing`, await mint())).status).toBe(403);
  });
});

describe('PUT /internal/storage/*', () => {
  it('stores the streamed body under the prefix with the request content type', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const res = await put(app, `${PREFIX}analysis/media.json`, await mint(), '{"ok":true}', {
      'Content-Type': 'application/json',
    });
    expect(res.status).toBe(204);
    expect(await stored(`${PREFIX}analysis/media.json`)).toBe('{"ok":true}');
    expect((await env.BUCKET.head(`${PREFIX}analysis/media.json`))?.httpMetadata?.contentType).toBe(
      'application/json',
    );
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('defaults the content type to application/octet-stream and accepts an empty body (checkpoint marker)', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const res = await put(app, `${PREFIX}analysis/.done-probe`, await mint(), null);
    expect(res.status).toBe(204);
    const head = await env.BUCKET.head(`${PREFIX}analysis/.done-probe`);
    expect(head?.size).toBe(0);
    expect(head?.httpMetadata?.contentType).toBe('application/octet-stream');
  });

  it('streams a request body without buffering it as one string', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const bytes = new Uint8Array(3 * MIB).fill(7);
    const res = await put(app, `${PREFIX}hls/480p/seg_00000.ts`, await mint(), bytes);
    expect(res.status).toBe(204);
    expect((await env.BUCKET.head(`${PREFIX}hls/480p/seg_00000.ts`))?.size).toBe(3 * MIB);
  });

  it('forbids a token for prefix A under prefix B and writes nothing', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const res = await put(app, `${OTHER}frames/0.jpg`, await mint(), 'x');
    expect(res.status).toBe(403);
    expect(await stored(`${OTHER}frames/0.jpg`)).toBeNull();
  });

  it('never lets a token overwrite its own source', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const res = await put(app, SOURCE, await mint(), 'overwritten');
    expect(res.status).toBe(403);
    expect(await stored(SOURCE)).toBe('source-bytes');
  });

  it('requires Content-Length (411)', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const res = await app.request(url(`${PREFIX}x`), {
      method: 'PUT',
      body: new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('abc'));
          c.close();
        },
      }),
      headers: bearer(await mint()),
      // @ts-expect-error duplex is required for stream bodies
      duplex: 'half',
    });
    expect(res.status).toBe(411);
    expect(await stored(`${PREFIX}x`)).toBeNull();
  });

  it.each(['abc', '-1', '1.5', '1e3', ' '])(
    'rejects a malformed Content-Length %j with 400',
    async (bad) => {
      const app = testApp({ clock: { now: () => NOW } });
      const res = await put(app, `${PREFIX}x`, await mint(), 'abc', { 'Content-Length': bad });
      expect([400, 411]).toContain(res.status);
      expect(await stored(`${PREFIX}x`)).toBeNull();
    },
  );

  it('rejects a declared size over 100 MiB with 413 before reading the body', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const token = await mint();
    const over = await put(app, `${PREFIX}big.bin`, token, 'x', {
      'Content-Length': String(100 * MIB + 1),
    });
    expect(over.status).toBe(413);
    expect(await stored(`${PREFIX}big.bin`)).toBeNull();
  });

  it('accepts exactly 100 MiB', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const chunk = new Uint8Array(MIB);
    let sent = 0;
    const res = await app.request(url(`${PREFIX}exact.bin`), {
      method: 'PUT',
      headers: { ...bearer(await mint()), 'Content-Length': String(100 * MIB) },
      body: new ReadableStream({
        pull(controller) {
          if (sent === 100) return controller.close();
          sent += 1;
          controller.enqueue(chunk);
        },
      }),
      // @ts-expect-error duplex is required for stream bodies
      duplex: 'half',
    });
    expect(res.status).toBe(204);
    expect((await env.BUCKET.head(`${PREFIX}exact.bin`))?.size).toBe(100 * MIB);
  });

  it('does not need the CSRF header or Origin (token-authenticated, no cookies)', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const res = await put(app, `${PREFIX}ok`, await mint(), 'x');
    expect(res.status).toBe(204);
  });
});

describe('authentication', () => {
  it('answers 401 without a token, with a non-bearer scheme, or with an empty bearer', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    expect((await get(app, SOURCE, null)).status).toBe(401);
    expect(
      (await app.request(url(SOURCE), { headers: { Authorization: 'Basic abc' } })).status,
    ).toBe(401);
    expect((await app.request(url(SOURCE), { headers: { Authorization: 'Bearer ' } })).status).toBe(
      401,
    );
    expect((await put(app, `${PREFIX}x`, null, 'x')).status).toBe(401);
  });

  it('answers 401 for an expired token', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const expired = await mint({ exp: NOW });
    expect((await get(app, SOURCE, expired)).status).toBe(401);
    expect((await put(app, `${PREFIX}x`, expired, 'x')).status).toBe(401);
    const justLeft = await mint({ exp: NOW + 1 });
    expect((await get(app, SOURCE, justLeft)).status).toBe(200);
  });

  it('answers 401 for a tampered token, a token signed with another secret, and garbage', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const token = await mint();
    const [payload = '', sig = ''] = token.split('.');
    const forged = btoa(JSON.stringify({ prefix: OTHER, sourceKey: SOURCE, exp: NOW + 1e9 }))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
    for (const bad of [
      `${forged}.${sig}`,
      `${payload}.${sig.slice(0, -2)}AA`,
      await signMediaToken({ prefix: PREFIX, sourceKey: SOURCE, exp: NOW + 1000 }, 'x'.repeat(40)),
      'garbage',
    ]) {
      expect((await get(app, SOURCE, bad)).status, bad).toBe(401);
      expect((await put(app, `${PREFIX}x`, bad, 'x')).status, bad).toBe(401);
    }
  });

  it('ignores session cookies: a signed-in admin without a token is still 401', async () => {
    const deps = testDeps({ clock: { now: () => NOW } });
    const { cookie } = await signedIn(deps, 'admin');
    const app = createApp(deps);
    const res = await app.request(url(SOURCE), { headers: { Cookie: cookie } });
    expect(res.status).toBe(401);
    const write = await app.request(url(`${PREFIX}x`), {
      method: 'PUT',
      body: 'x',
      headers: { Cookie: cookie, 'Content-Length': '1', ...csrfHeaders },
    });
    expect(write.status).toBe(401);
  });

  it('does not set cookies', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    expect((await get(app, SOURCE, await mint())).headers.get('set-cookie')).toBeNull();
  });
});

describe('signing key', () => {
  it('rejects a token signed with MEDIA_SECRET, which the container knows', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const forged = await signMediaToken(
      { prefix: OTHER, sourceKey: SOURCE, exp: NOW + MEDIA_TOKEN_TTL_MS },
      CONTAINER_SECRET,
    );
    expect(CONTAINER_SECRET).not.toBe(SECRET);
    expect((await get(app, SOURCE, forged)).status).toBe(401);
    expect((await put(app, `${OTHER}frames/0.jpg`, forged, 'x')).status).toBe(401);
  });
});

describe('methods', () => {
  it('answers HEAD like GET without a body (Hono), and still demands the token and scope', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const token = await mint();
    const ok = await app.request(url(SOURCE), { method: 'HEAD', headers: bearer(token) });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('');
    expect((await app.request(url(SOURCE), { method: 'HEAD' })).status).toBe(401);
    const other = await app.request(url(`${OTHER}analysis/media.json`), {
      method: 'HEAD',
      headers: bearer(token),
    });
    expect(other.status).toBe(403);
  });

  it.each(['POST', 'DELETE'])('does not route %s, even with a valid token', async (method) => {
    const app = testApp({ clock: { now: () => NOW } });
    const res = await app.request(url(`${PREFIX}x`), { method, headers: bearer(await mint()) });
    expect([404, 405]).toContain(res.status);
    expect(await stored(SOURCE)).toBe('source-bytes');
  });
});

describe('keys are decoded once and checked before any prefix comparison', () => {
  const forbidden = [
    ['dot-dot segment', `${PREFIX}a/..%2Fb`],
    ['dot-dot inside a name', `${PREFIX}a..b`],
    ['encoded dot-dot name', `${PREFIX}%2E%2E%2F${OTHER}x`],
    ['encoded slashes', `${PREFIX}a%2F%2Fb`],
    ['encoded backslash', `${PREFIX}a%5Cb`],
    ['encoded NUL', `${PREFIX}a%00b`],
    ['encoded newline', `${PREFIX}a%0Ab`],
    ['encoded DEL', `${PREFIX}a%7Fb`],
    ['leading slash', `%2F${PREFIX}x`],
    ['traversal into another prefix', `${PREFIX}..%2F..%2F${OTHER}analysis/media.json`],
  ] as const;

  it.each(forbidden)('forbids %s (GET and PUT)', async (_name, key) => {
    const app = testApp({ clock: { now: () => NOW } });
    const token = await mint();
    expect((await get(app, key, token)).status).toBe(403);
    expect((await put(app, key, token, 'x')).status).toBe(403);
    expect((await env.BUCKET.list()).objects.map((o) => o.key).sort()).toEqual(
      [SOURCE, `${OTHER}analysis/media.json`].sort(),
    );
  });

  it('forbids an empty key', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    expect(
      (await app.request(`${ORIGIN}/internal/storage/`, { headers: bearer(await mint()) })).status,
    ).toBe(403);
  });

  it('rejects malformed percent-encoding with 400', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    expect((await get(app, `${PREFIX}%E0%A4%A`, await mint())).status).toBe(400);
  });

  it('decodes exactly once: a double-encoded name is a literal key, not a traversal', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const token = await mint();
    const res = await put(app, `${PREFIX}a%252e%252e%252fb`, token, 'x');
    expect(res.status).toBe(204);
    expect(await stored(`${PREFIX}a%2e%2e%2fb`)).toBe('x');
    expect((await get(app, `${PREFIX}a%252e%252e%252fb`, token)).status).toBe(200);
  });

  it('round-trips percent-encoded spaces and unicode', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    const token = await mint();
    const res = await put(app, `${PREFIX}frames/caf%C3%A9%20one.jpg`, token, 'x');
    expect(res.status).toBe(204);
    expect(await stored(`${PREFIX}frames/café one.jpg`)).toBe('x');
    expect(await (await get(app, `${PREFIX}frames/caf%C3%A9%20one.jpg`, token)).text()).toBe('x');
  });
});

describe('POST /internal/media/callback', () => {
  it('wakes the bound workflow run when authenticated with a runId-scoped media token', async () => {
    const notified: { instanceId: string; eventType: string; payload: unknown }[] = [];
    const app = testApp({
      clock: { now: () => NOW },
      workflow: {
        start: async (_v, id) => id,
        notify: async (instanceId, eventType, payload) => {
          notified.push({ instanceId, eventType, payload });
        },
      },
    });
    const token = await signMediaToken(
      { prefix: PREFIX, sourceKey: SOURCE, exp: NOW + 60_000, runId: 'run-abc-1' },
      env.MEDIA_TOKEN_SECRET,
    );
    const res = await app.request(`${ORIGIN}/internal/media/callback`, {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: 'done' }),
    });
    expect(res.status).toBe(204);
    expect(notified).toEqual([
      { instanceId: 'run-abc-1', eventType: 'media-done', payload: { state: 'done' } },
    ]);
  });

  it('forbids tokens without a runId claim and rejects missing/expired tokens with 401', async () => {
    const app = testApp({ clock: { now: () => NOW } });
    expect(
      (
        await app.request(`${ORIGIN}/internal/media/callback`, {
          method: 'POST',
          headers: bearer(await mint()),
        })
      ).status,
    ).toBe(403);
    expect(
      (await app.request(`${ORIGIN}/internal/media/callback`, { method: 'POST' })).status,
    ).toBe(401);
    const expired = await signMediaToken(
      { prefix: PREFIX, sourceKey: SOURCE, exp: NOW, runId: 'run-old' },
      env.MEDIA_TOKEN_SECRET,
    );
    expect(
      (
        await app.request(`${ORIGIN}/internal/media/callback`, {
          method: 'POST',
          headers: bearer(expired),
        })
      ).status,
    ).toBe(401);
  });
});
