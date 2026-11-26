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

  it('does not put the director group back in the table, so the next save is kept', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const body = {
      directorGroup: 'directors',
      reason: 'Offices were confirmed',
      entries: [{ kind: 'team', value: 'sales', region: 'emea' }],
    };
    const saved = await call(app, 'PUT', '/api/admin/access/mapping', {
      cookie: admin.cookie,
      json: body,
    });
    expect(saved.status).toBe(200);
    const first = (await saved.json()) as {
      version: number;
      directorGroup: string;
      entries: { kind: string; value: string; region: string }[];
    };
    expect(first.directorGroup).toBe('directors');
    expect(first.entries).toEqual([{ kind: 'team', value: 'sales', region: 'emea' }]);

    const listed = await call(app, 'GET', '/api/admin/access/mapping', { cookie: admin.cookie });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      version: first.version,
      directorGroup: 'directors',
      entries: [{ kind: 'team', value: 'sales', region: 'emea' }],
    });

    const again = await call(app, 'PUT', '/api/admin/access/mapping', {
      cookie: admin.cookie,
      json: { ...body, reason: 'Add the Chicago office' },
    });
    expect(again.status).toBe(200);
    const second = (await again.json()) as {
      version: number;
      entries: { kind: string; value: string; region: string }[];
    };
    expect(second.version).toBe(first.version + 1);
    expect(second.entries).toEqual([{ kind: 'team', value: 'sales', region: 'emea' }]);
    expect(await version()).toBe(second.version);
  });
});
