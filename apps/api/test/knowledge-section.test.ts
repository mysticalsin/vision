import { env } from 'cloudflare:test';
import { ROLE_IDS } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

/**
 * Worker runtime (workerd via miniflare). Knowledge is its own section.
 * These fail until the route guard, /api/me, and the grant rule treat `knowledge`
 * the way the other sections are treated.
 */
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
    env.DB.prepare(
      `DELETE FROM roles WHERE id IN ('role_access_only', 'role_knowledge', 'role_platform_only')`,
    ),
    env.DB.prepare(
      `DELETE FROM role_sections WHERE role_id IN ('role_access_only', 'role_knowledge', 'role_platform_only')`,
    ),
  ]);
});

async function setRoles(userId: string, roleIds: readonly string[]) {
  await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(userId).run();
  for (const roleId of roleIds) {
    await env.DB.prepare('INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)')
      .bind(userId, roleId, START)
      .run();
  }
  await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?')
    .bind(roleIds.includes(ROLE_IDS.admin) ? 'admin' : 'member', userId)
    .run();
}

async function plantRole(id: string, name: string, sections: readonly string[]) {
  await env.DB.prepare(
    `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES (?, ?, 0, ?, ?)`,
  )
    .bind(id, name, START, START)
    .run();
  for (const section of sections) {
    await env.DB.prepare(`INSERT INTO role_sections (role_id, section) VALUES (?, ?)`)
      .bind(id, section)
      .run();
  }
}

async function sectionsOf(userId: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT DISTINCT rs.section FROM role_sections rs
     JOIN user_roles ur ON ur.role_id = rs.role_id
     WHERE ur.user_id = ?
     ORDER BY rs.section`,
  )
    .bind(userId)
    .all<{ section: string }>();
  return rows.results.map((row) => row.section);
}

async function meSections(app: ReturnType<typeof testApp>, cookie: string): Promise<string[]> {
  const res = await call(app, 'GET', '/api/me', { cookie });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { user: { sections: string[] } };
  return body.user.sections;
}

describe('knowledge section path', () => {
  it('does not treat a longer path as the knowledge section', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const holder = await signedIn(deps, 'member');
    await plantRole('role_knowledge', 'Knowledge only', ['knowledge']);
    await setRoles(holder.user.id, ['role_knowledge']);
    const platform = await signedIn(deps, 'member');
    await plantRole('role_platform_only', 'Platform only', ['platform.admin']);
    await setRoles(platform.user.id, ['role_platform_only']);

    expect(
      (await call(app, 'GET', '/api/admin/knowledge/items', { cookie: holder.cookie })).status,
    ).toBe(200);
    expect(
      (await call(app, 'GET', '/api/admin/knowledgeX', { cookie: holder.cookie })).status,
    ).toBe(403);
    expect(
      (await call(app, 'GET', '/api/admin/knowledge/items', { cookie: platform.cookie })).status,
    ).toBe(403);
    expect(
      (await call(app, 'GET', '/api/admin/knowledgeX', { cookie: platform.cookie })).status,
    ).not.toBe(403);
  });
});

describe('knowledge section', () => {
  it('returns 403 without the section and 200 with it', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const platform = await signedIn(deps, 'member');
    const holder = await signedIn(deps, 'member');
    const bidder = await signedIn(deps, 'member');
    await plantRole('role_platform_only', 'Platform only', ['platform.admin']);
    await plantRole('role_knowledge', 'Knowledge only', ['knowledge']);
    await setRoles(platform.user.id, ['role_platform_only']);
    await setRoles(holder.user.id, ['role_knowledge']);
    await setRoles(bidder.user.id, [ROLE_IDS.pricingApprover]);

    const paths = [
      ['GET', '/api/admin/knowledge/items'],
      ['GET', '/api/admin/knowledge/search?q=northwind'],
    ] as const;
    for (const [method, path] of paths) {
      expect((await call(app, method, path, { cookie: platform.cookie })).status, path).toBe(403);
      expect((await call(app, method, path, { cookie: bidder.cookie })).status, path).toBe(403);
      expect((await call(app, method, path, { cookie: holder.cookie })).status, path).toBe(200);
    }
  });

  it('lists knowledge on /api/me only for a role that holds it', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const manager = await signedIn(deps, 'member');
    const bidder = await signedIn(deps, 'member');
    await setRoles(bidder.user.id, [ROLE_IDS.bidManager]);

    expect(await meSections(app, admin.cookie)).toContain('knowledge');
    expect(await meSections(app, manager.cookie)).not.toContain('knowledge');
    const bid = await meSections(app, bidder.cookie);
    expect(bid).not.toContain('knowledge.read');
    expect(bid).not.toContain('knowledge.admin');
    expect(bid).toContain('knowledge');
  });

  it('refuses an access-only caller granting knowledge to themselves, and allows it when they already hold it', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await signedIn(deps, 'member');
    await setRoles(actor.user.id, []);
    await plantRole('role_access_only', 'Access only', ['access.admin']);
    await plantRole('role_knowledge', 'Knowledge only', ['knowledge']);
    await setRoles(actor.user.id, ['role_access_only']);

    const denied = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: ['role_access_only', 'role_knowledge'], reason: 'Give myself knowledge' },
    });
    expect(denied.status).toBe(403);
    expect(await sectionsOf(actor.user.id)).toEqual(['access.admin']);

    const edited = await call(app, 'PUT', '/api/admin/access/roles/role_access_only', {
      cookie: actor.cookie,
      json: { sections: ['access.admin', 'knowledge'], reason: 'Add knowledge' },
    });
    expect(edited.status).toBe(403);
    expect(await sectionsOf(actor.user.id)).toEqual(['access.admin']);

    await env.DB.prepare(
      `INSERT INTO role_sections (role_id, section) VALUES ('role_access_only', 'knowledge')`,
    ).run();
    const kept = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: ['role_access_only', 'role_knowledge'], reason: 'I already hold it' },
    });
    expect(kept.status).toBe(200);
    expect(await sectionsOf(actor.user.id)).toEqual(['access.admin', 'knowledge']);
  });
});
