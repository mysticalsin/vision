import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

beforeEach(async () => {
  await env.DB.batch(['sessions', 'users'].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

function call(app: ReturnType<typeof testApp>, method: string, path: string, cookie?: string) {
  return app.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(method === 'GET' ? {} : csrfHeaders),
      ...(cookie ? { Cookie: cookie } : {}),
    },
  });
}

describe('knowledge routes', () => {
  it('answers 401 to an anonymous caller and 403 to a member', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const member = await signedIn(deps, 'member');
    const admin = await signedIn(deps, 'admin');
    const paths: [string, string][] = [
      ['POST', '/api/admin/knowledge/items'],
      ['GET', '/api/admin/knowledge/items'],
      ['GET', '/api/admin/knowledge/items/01ARZ3NDEKTSV4RRFFQ69G5FAV'],
      ['DELETE', '/api/admin/knowledge/items/01ARZ3NDEKTSV4RRFFQ69G5FAV'],
      ['GET', '/api/admin/knowledge/search?q=northwind'],
      ['POST', '/api/admin/knowledge/drafts'],
      ['GET', '/api/admin/knowledge/drafts'],
      ['POST', '/api/admin/knowledge/drafts/01ARZ3NDEKTSV4RRFFQ69G5FAV/save'],
    ];
    for (const [method, path] of paths) {
      expect((await call(app, method, path)).status, `anon ${method}`).toBe(401);
      expect((await call(app, method, path, member.cookie)).status, `member ${method}`).toBe(403);
    }
    expect((await call(app, 'GET', '/api/admin/knowledge/items', admin.cookie)).status).toBe(200);
  });
});
