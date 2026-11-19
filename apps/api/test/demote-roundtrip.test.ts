import { env } from 'cloudflare:test';
import { ROLE_IDS } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const START = 1_700_000_000_000;

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM scope_reviews'),
    env.DB.prepare('DELETE FROM scope_decisions'),
    env.DB.prepare('DELETE FROM access_scopes'),
    env.DB.prepare('DELETE FROM access_region_map'),
    env.DB.prepare('DELETE FROM user_roles'),
    env.DB.prepare('DELETE FROM audit_log'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM users'),
    env.DB.prepare('DELETE FROM roles WHERE system = 0'),
  ]);
});

async function roleIdsOf(userId: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    'SELECT role_id AS roleId FROM user_roles WHERE user_id = ? ORDER BY role_id',
  )
    .bind(userId)
    .all<{ roleId: string }>();
  return rows.results.map((row) => row.roleId);
}

async function sectionsOf(userId: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT section FROM role_sections rs
     JOIN user_roles ur ON ur.role_id = rs.role_id
     WHERE ur.user_id = ?`,
  )
    .bind(userId)
    .all<{ section: string }>();
  return rows.results.map((row) => row.section);
}

async function roleChanges(userId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'user.role_change' AND target_id = ?`,
  )
    .bind(userId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function patchRole(
  app: ReturnType<typeof testApp>,
  cookie: string,
  id: string,
  role: 'admin' | 'member',
) {
  return call(app, 'PATCH', `/api/admin/users/${id}`, { cookie, json: { role } });
}

describe('legacy role round trips', () => {
  it('does not give Library or Screenings to a person who had no role', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const plain = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(plain.user.id).run();

    expect((await patchRole(app, admin.cookie, plain.user.id, 'admin')).status).toBe(200);
    expect((await patchRole(app, admin.cookie, plain.user.id, 'member')).status).toBe(200);

    expect(await roleIdsOf(plain.user.id)).toEqual([]);
    const sections = await sectionsOf(plain.user.id);
    expect(sections).not.toContain('videos');
    expect(sections).not.toContain('shares');
    expect(await roleChanges(plain.user.id)).toBe(2);
  });

  it.each([
    ['Bid manager', ROLE_IDS.bidManager],
    ['Bid contributor', ROLE_IDS.bidContributor],
    ['Director', ROLE_IDS.director],
  ])(
    'keeps %s, including Knowledge, and does not add Library or Screenings',
    async (_name, roleId) => {
      const deps = testDeps();
      const app = testApp(deps);
      const admin = await signedIn(deps, 'admin');
      const bidder = await signedIn(deps, 'member');
      await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(bidder.user.id).run();
      await env.DB.prepare('INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)')
        .bind(bidder.user.id, roleId, START)
        .run();

      expect((await patchRole(app, admin.cookie, bidder.user.id, 'admin')).status).toBe(200);
      expect((await patchRole(app, admin.cookie, bidder.user.id, 'member')).status).toBe(200);

      expect(await roleIdsOf(bidder.user.id)).toEqual([roleId]);
      const sections = await sectionsOf(bidder.user.id);
      expect(sections).toContain('bid');
      expect(sections).toContain('knowledge');
      expect(sections).not.toContain('videos');
      expect(sections).not.toContain('shares');
      expect(await roleChanges(bidder.user.id)).toBe(2);
    },
  );
});
