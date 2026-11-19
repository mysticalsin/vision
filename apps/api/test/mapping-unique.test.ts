import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM scope_reviews'),
    env.DB.prepare('DELETE FROM scope_decisions'),
    env.DB.prepare('DELETE FROM access_scopes'),
    env.DB.prepare('DELETE FROM access_region_map'),
    env.DB.prepare('DELETE FROM audit_log'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM users'),
  ]);
});

async function version(): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT MAX(mapping_version) AS version FROM access_region_map',
  ).first<{ version: number | null }>();
  return Number(row?.version ?? 0);
}

describe('PUT /api/admin/access/mapping', () => {
  it('rejects a repeated team value with 400 and saves nothing', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const res = await call(app, 'PUT', '/api/admin/access/mapping', {
      cookie: admin.cookie,
      json: {
        directorGroup: '',
        reason: 'Offices were confirmed',
        entries: [
          { kind: 'team', value: 'sales', region: 'emea' },
          { kind: 'team', value: 'sales', region: 'americas' },
        ],
      },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: { details?: { issues?: { path: string; message: string }[] } };
    };
    expect(body.error.details?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'entries.1.value', message: 'Already in the mapping' }),
      ]),
    );
    expect(await version()).toBe(0);
  });

  it('rejects a director group that repeats a team value and saves nothing', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const res = await call(app, 'PUT', '/api/admin/access/mapping', {
      cookie: admin.cookie,
      json: {
        directorGroup: 'directors',
        reason: 'Offices were confirmed',
        entries: [{ kind: 'team', value: 'directors', region: 'emea' }],
      },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: { details?: { issues?: { path: string; message: string }[] } };
    };
    expect(body.error.details?.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'directorGroup', message: 'Matches a team signal' }),
      ]),
    );
    expect(await version()).toBe(0);
  });
});
