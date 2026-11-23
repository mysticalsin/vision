import { env } from 'cloudflare:test';
import { SECTIONS } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

/**
 * Runs in the Worker runtime (workerd via @cloudflare/vitest-pool-workers / miniflare).
 * Each test is one escalation path. Removing that path's guard fails that test
 * even when the other path's guard is still in place.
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
    env.DB.prepare('DELETE FROM roles WHERE system = 0'),
    env.DB.prepare("DELETE FROM role_sections WHERE role_id NOT LIKE 'role_%'"),
  ]);
  await env.DB.prepare(
    `DELETE FROM role_sections WHERE role_id IN ('role_access_only', 'role_planted')`,
  ).run();
  await env.DB.prepare(`DELETE FROM roles WHERE id IN ('role_access_only', 'role_planted')`).run();
});

async function accessOnly() {
  const deps = testDeps();
  const actor = await signedIn(deps, 'member');
  await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(actor.user.id).run();
  await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?')
    .bind('member', actor.user.id)
    .run();
  await env.DB.prepare(
    `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES ('role_access_only', 'Access only', 0, ?, ?)`,
  )
    .bind(START, START)
    .run();
  await env.DB.prepare(
    `INSERT INTO role_sections (role_id, section) VALUES ('role_access_only', 'access.admin')`,
  ).run();
  await env.DB.prepare(
    `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, 'role_access_only', ?)`,
  )
    .bind(actor.user.id, START)
    .run();
  return { deps, app: testApp(deps), actor };
}

async function sectionsOf(userId: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT section FROM role_sections rs
     JOIN user_roles ur ON ur.role_id = rs.role_id
     WHERE ur.user_id = ?
     ORDER BY section`,
  )
    .bind(userId)
    .all<{ section: string }>();
  return rows.results.map((row) => row.section);
}

describe('workerd self-escalation', () => {
  it('denies editing a held role to add sections and platform.admin, and leaves the role unchanged', async () => {
    const { app, actor } = await accessOnly();
    const before = await env.DB.prepare(
      `SELECT section FROM role_sections WHERE role_id = 'role_access_only' ORDER BY section`,
    ).all<{ section: string }>();
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_access_only', {
      cookie: actor.cookie,
      json: { sections: [...SECTIONS], reason: 'Add every section, including platform' },
    });
    expect(res.status).toBe(403);
    const after = await env.DB.prepare(
      `SELECT section FROM role_sections WHERE role_id = 'role_access_only' ORDER BY section`,
    ).all<{ section: string }>();
    expect(after.results).toEqual(before.results);
    expect(await sectionsOf(actor.user.id)).toEqual(['access.admin']);
  });

  it('denies creating a role with those sections and assigning it to yourself, with no database change', async () => {
    const { deps, app, actor } = await accessOnly();
    const held = await sectionsOf(actor.user.id);
    const created = await call(app, 'POST', '/api/admin/access/roles', {
      cookie: actor.cookie,
      json: {
        name: 'Escalate',
        reason: 'Mine',
        sections: ['videos', 'platform.admin'],
      },
    });
    expect(created.status).toBe(403);
    const planted = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM roles WHERE name = 'Escalate'`,
    ).first<{ n: number }>();
    expect(planted?.n).toBe(0);

    // The assign guard is separate from the create guard. Plant the role directly so
    // removing only the assign guard still fails this test.
    await env.DB.prepare(
      `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES ('role_planted', 'Planted', 0, ?, ?)`,
    )
      .bind(START, START)
      .run();
    await env.DB.prepare(
      `INSERT INTO role_sections (role_id, section) VALUES ('role_planted', 'videos'), ('role_planted', 'platform.admin')`,
    ).run();
    const assigned = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: ['role_access_only', 'role_planted'], reason: 'Mine' },
    });
    expect(assigned.status).toBe(403);
    expect(await sectionsOf(actor.user.id)).toEqual(held);
    expect(deps).toBeDefined();
  });

  it('denies editing a held role to add only bid, a section that is not an admin section', async () => {
    const { app, actor } = await accessOnly();
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_access_only', {
      cookie: actor.cookie,
      json: { sections: ['access.admin', 'bid'], reason: 'Bid only' },
    });
    expect(res.status).toBe(403);
    expect(await sectionsOf(actor.user.id)).toEqual(['access.admin']);
    const audits = await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log`).first<{
      n: number;
    }>();
    expect(audits?.n).toBe(0);
  });

  it('denies assigning a role that grants only bid', async () => {
    const { app, actor } = await accessOnly();
    await env.DB.prepare(
      `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES ('role_bid_only', 'Bid only', 0, ?, ?)`,
    )
      .bind(START, START)
      .run();
    await env.DB.prepare(
      `INSERT INTO role_sections (role_id, section) VALUES ('role_bid_only', 'bid')`,
    ).run();
    const assigned = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: ['role_access_only', 'role_bid_only'], reason: 'Bid only' },
    });
    expect(assigned.status).toBe(403);
    expect(await sectionsOf(actor.user.id)).toEqual(['access.admin']);
    const still = await env.DB.prepare(
      `SELECT role_id FROM user_roles WHERE user_id = ? ORDER BY role_id`,
    )
      .bind(actor.user.id)
      .all<{ role_id: string }>();
    expect(still.results.map((row) => row.role_id)).toEqual(['role_access_only']);
  });

  it('keeps the roles an access-only caller already holds when they re-save them', async () => {
    const { app, actor } = await accessOnly();
    const res = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: ['role_access_only'], reason: 'Same roles' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roleIds: string[] };
    const stored = await env.DB.prepare(
      `SELECT role_id FROM user_roles WHERE user_id = ? ORDER BY role_id`,
    )
      .bind(actor.user.id)
      .all<{ role_id: string }>();
    expect(stored.results.map((row) => row.role_id)).toEqual(['role_access_only']);
    expect(body.roleIds).toEqual(stored.results.map((row) => row.role_id));
    const audits = await env.DB.prepare(
      `SELECT action FROM audit_log WHERE action = 'user.roles_change'`,
    ).all<{ action: string }>();
    expect(audits.results).toHaveLength(1);
  });

  it('keeps a held roles current sections when an access-only caller saves them', async () => {
    const { app, actor } = await accessOnly();
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_access_only', {
      cookie: actor.cookie,
      json: { sections: ['access.admin'], reason: 'Same sections' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { role: { sections: string[] } };
    const stored = await env.DB.prepare(
      `SELECT section FROM role_sections WHERE role_id = 'role_access_only' ORDER BY section`,
    ).all<{ section: string }>();
    expect(stored.results.map((row) => row.section)).toEqual(['access.admin']);
    expect(body.role.sections).toEqual(['access.admin']);
    const audits = await env.DB.prepare(
      `SELECT action FROM audit_log WHERE action = 'role.sections_update'`,
    ).all<{ action: string }>();
    expect(audits.results).toHaveLength(1);
  });
});
