import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const deps = testDeps();
const app = testApp(deps);
const COOKIE = 'vision_landing_track=accepted';

async function count(): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM landing_opens').first<{
    n: number;
  }>();
  return row?.n ?? 0;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM landing_opens'),
    env.DB.prepare(`DELETE FROM rate_limits WHERE key = 'landing:open:unknown'`),
  ]);
});

describe('landing opens', () => {
  it('writes a row only after Accept, and a bid holder can read it', async () => {
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');

    const before = await call(app, 'GET', '/api/landing-opens', { cookie: admin.cookie });
    expect(before.status).toBe(200);
    expect(await before.json()).toEqual({ opens: [] });
    expect(await count()).toBe(0);

    const refused = await call(app, 'POST', '/api/landing-opens', {
      json: { pageId: 'amaris', at: 22, label: 'Ada' },
    });
    expect(refused.status).toBe(403);
    expect(await count()).toBe(0);

    const unnamed = await call(app, 'POST', '/api/landing-opens', {
      cookie: COOKIE,
      json: { pageId: 'amaris', at: 22, label: '   ' },
    });
    expect(unnamed.status).toBe(400);
    expect(await count()).toBe(0);

    const created = await call(app, 'POST', '/api/landing-opens', {
      cookie: COOKIE,
      json: { pageId: 'Amaris', at: 22, label: 'Ada' },
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ open: { name: 'Ada', at: 22, page: 'amaris' } });
    expect(await count()).toBe(1);

    const again = await call(app, 'GET', '/api/landing-opens', { cookie: admin.cookie });
    expect(await again.json()).toEqual({ opens: [{ name: 'Ada', at: 22, page: 'amaris' }] });
    expect(await count()).toBe(1);

    const hidden = await call(app, 'GET', '/api/landing-opens', { cookie: member.cookie });
    expect(hidden.status).toBe(404);
    const signedOut = await call(app, 'GET', '/api/landing-opens');
    expect(signedOut.status).toBe(401);
    expect(await count()).toBe(1);
  });

  it('stores a Mantu open on the mantu page', async () => {
    const created = await call(app, 'POST', '/api/landing-opens', {
      cookie: COOKIE,
      json: { pageId: 'Mantu', at: 22, label: 'Ada' },
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ open: { name: 'Ada', at: 22, page: 'mantu' } });
    const old = await call(app, 'POST', '/api/landing-opens', {
      cookie: COOKIE,
      json: { pageId: 'montu', at: 22, label: 'Ada' },
    });
    expect(old.status).toBe(400);
  });
});
