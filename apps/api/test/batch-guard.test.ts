import { env } from 'cloudflare:test';
import { ROLE_IDS, SECTIONS } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

/**
 * Worker runtime (workerd / miniflare) against real D1 batches.
 * These fail while a batch deletes role rows and then re-reads them.
 */
const START = 1_700_000_000_000;

beforeEach(async () => {
  await env.DB.prepare(`DROP TRIGGER IF EXISTS vision_fail_mid`).run();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM scope_reviews'),
    env.DB.prepare('DELETE FROM scope_decisions'),
    env.DB.prepare('DELETE FROM access_scopes'),
    env.DB.prepare('DELETE FROM access_region_map'),
    env.DB.prepare('DELETE FROM user_roles'),
    env.DB.prepare('DELETE FROM audit_log'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM shares'),
    env.DB.prepare('DELETE FROM users'),
    env.DB.prepare(
      `DELETE FROM role_sections WHERE role_id IN ('role_hold', 'role_gate', 'role_bid_only')`,
    ),
    env.DB.prepare(`DELETE FROM roles WHERE id IN ('role_hold', 'role_gate', 'role_bid_only')`),
  ]);
  const sectionValues = SECTIONS.map(() => '(?, ?)').join(', ');
  await env.DB.prepare(`DELETE FROM role_sections WHERE role_id = ?`).bind(ROLE_IDS.admin).run();
  await env.DB.prepare(`INSERT INTO role_sections (role_id, section) VALUES ${sectionValues}`)
    .bind(...SECTIONS.flatMap((section) => [ROLE_IDS.admin, section]))
    .run();
});

async function roleIdsOf(userId: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT role_id FROM user_roles WHERE user_id = ? ORDER BY role_id`,
  )
    .bind(userId)
    .all<{ role_id: string }>();
  return rows.results.map((row) => row.role_id);
}

async function legacyOf(userId: string): Promise<{ role: string; disabledAt: number | null }> {
  const row = await env.DB.prepare(`SELECT role, disabled_at AS disabledAt FROM users WHERE id = ?`)
    .bind(userId)
    .first<{ role: string; disabledAt: number | null }>();
  if (!row) throw new Error('missing user');
  return row;
}

async function sectionsOfRole(roleId: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT section FROM role_sections WHERE role_id = ? ORDER BY section`,
  )
    .bind(roleId)
    .all<{ section: string }>();
  return rows.results.map((row) => row.section);
}

async function audits(action: string, targetId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND target_id = ?`,
  )
    .bind(action, targetId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function consistent(): Promise<void> {
  const skewed = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM users u
     WHERE (u.role = 'admin') <> EXISTS (
       SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_id = ?
     )`,
  )
    .bind(ROLE_IDS.admin)
    .first<{ n: number }>();
  expect(skewed?.n).toBe(0);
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

async function grant(userId: string, roleId: string) {
  await env.DB.prepare(`INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)`)
    .bind(userId, roleId, START)
    .run();
}

describe('batch guards keep the rows they claim to write', () => {
  it('keeps the roles from a successful self-edit and writes one audit row', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(actor.user.id).run();
    await plantRole('role_hold', 'Hold', ['access.admin', 'videos']);
    await grant(actor.user.id, 'role_hold');
    const res = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: ['role_hold'], reason: 'Keep what I have, drop nothing new' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roleIds: string[] };
    const stored = await roleIdsOf(actor.user.id);
    expect(stored).toEqual(['role_hold']);
    expect(body.roleIds).toEqual(stored);
    expect(await legacyOf(actor.user.id)).toMatchObject({ role: 'member', disabledAt: null });
    expect(await audits('user.roles_change', actor.user.id)).toBe(1);
    await consistent();
  });

  it('keeps another admins roles when an admin re-saves them, and an access-only admin cannot strip them', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const target = await signedIn(deps, 'admin');
    const kept = await call(app, 'PUT', `/api/admin/access/users/${target.user.id}/roles`, {
      cookie: admin.cookie,
      json: { roleIds: [ROLE_IDS.admin], reason: 'Same admin role' },
    });
    expect(kept.status).toBe(200);
    const keptBody = (await kept.json()) as { roleIds: string[] };
    expect(await roleIdsOf(target.user.id)).toEqual([ROLE_IDS.admin]);
    expect(keptBody.roleIds).toEqual([ROLE_IDS.admin]);
    expect(await audits('user.roles_change', target.user.id)).toBe(1);
    await consistent();

    const actor = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(actor.user.id).run();
    await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?')
      .bind('member', actor.user.id)
      .run();
    await plantRole('role_gate', 'Gate', ['access.admin']);
    await grant(actor.user.id, 'role_gate');
    const before = await roleIdsOf(target.user.id);
    const legacy = await legacyOf(target.user.id);
    const refused = await call(app, 'PUT', `/api/admin/access/users/${target.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [ROLE_IDS.admin], reason: 'Re-save the admin' },
    });
    expect(refused.status).toBe(403);
    expect(await roleIdsOf(target.user.id)).toEqual(before);
    expect(await legacyOf(target.user.id)).toEqual(legacy);
    expect(await audits('user.roles_change', target.user.id)).toBe(1);
    await consistent();
  });

  it('keeps every section when the Admin role is saved with every section', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const res = await call(app, 'PUT', `/api/admin/access/roles/${ROLE_IDS.admin}`, {
      cookie: admin.cookie,
      json: { sections: [...SECTIONS], reason: 'Keep every section' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { role: { sections: string[] } };
    const stored = await sectionsOfRole(ROLE_IDS.admin);
    expect(stored).toEqual([...SECTIONS].filter((section) => section !== 'winloss').sort());
    expect([...body.role.sections].sort()).toEqual(stored);
    expect(await audits('role.sections_update', ROLE_IDS.admin)).toBe(1);
  });

  it('keeps the sections of a role the caller holds when the save only uses sections they hold', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(actor.user.id).run();
    await plantRole('role_hold', 'Hold', ['access.admin', 'videos']);
    await grant(actor.user.id, 'role_hold');
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_hold', {
      cookie: actor.cookie,
      json: { sections: ['access.admin'], reason: 'Drop videos' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { role: { sections: string[] } };
    const stored = await sectionsOfRole('role_hold');
    expect(stored).toEqual(['access.admin']);
    expect(body.role.sections).toEqual(['access.admin']);
    expect(await audits('role.sections_update', 'role_hold')).toBe(1);

    const admin = await signedIn(deps, 'admin');
    await plantRole('role_bid_only', 'Pipeline', ['bid', 'videos']);
    await grant(admin.user.id, 'role_bid_only');
    const again = await call(app, 'PUT', '/api/admin/access/roles/role_bid_only', {
      cookie: admin.cookie,
      json: { sections: ['bid', 'videos', 'shares'], reason: 'Add shares' },
    });
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as { role: { sections: string[] } };
    const againStored = await sectionsOfRole('role_bid_only');
    expect(againStored).toEqual(['bid', 'shares', 'videos']);
    expect([...againBody.role.sections].sort()).toEqual(againStored);
    expect(await audits('role.sections_update', 'role_bid_only')).toBe(1);
  });

  it('refuses a guard failure without a 200 and without changing the database', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(actor.user.id).run();
    await plantRole('role_hold', 'Hold', ['access.admin']);
    await grant(actor.user.id, 'role_hold');
    const beforeRoles = await roleIdsOf(actor.user.id);
    const beforeLegacy = await legacyOf(actor.user.id);
    const beforeSections = await sectionsOfRole('role_hold');
    const res = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [ROLE_IDS.bidContributor], reason: 'Take the pipeline' },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(await roleIdsOf(actor.user.id)).toEqual(beforeRoles);
    expect(await legacyOf(actor.user.id)).toEqual(beforeLegacy);
    expect(await sectionsOfRole('role_hold')).toEqual(beforeSections);
    expect(await audits('user.roles_change', actor.user.id)).toBe(0);
    await consistent();
  });

  it('returns the roles that were stored, in stored order, not the request body', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const target = await signedIn(deps, 'member');
    const res = await call(app, 'PUT', `/api/admin/access/users/${target.user.id}/roles`, {
      cookie: admin.cookie,
      json: { roleIds: [ROLE_IDS.manager, ROLE_IDS.admin], reason: 'Both, request order' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roleIds: string[] };
    const stored = await roleIdsOf(target.user.id);
    expect(stored).toEqual([ROLE_IDS.admin, ROLE_IDS.manager]);
    expect(body.roleIds).toEqual(stored);
    expect(body.roleIds).not.toEqual([ROLE_IDS.manager, ROLE_IDS.admin]);
    expect(await legacyOf(target.user.id)).toMatchObject({ role: 'admin' });
    expect(await audits('user.roles_change', target.user.id)).toBe(1);
    await consistent();
  });

  it('refuses to remove or disable the only real admin, and leaves users.role aligned', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const only = await signedIn(deps, 'admin');
    const actor = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(actor.user.id).run();
    await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?')
      .bind('member', actor.user.id)
      .run();
    await plantRole('role_gate', 'Gate', ['access.admin', 'platform.admin']);
    await grant(actor.user.id, 'role_gate');

    const removed = await call(app, 'PUT', `/api/admin/access/users/${only.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [ROLE_IDS.manager], reason: 'Step down' },
    });
    expect(removed.status).toBe(403);
    expect(await roleIdsOf(only.user.id)).toEqual([ROLE_IDS.admin]);
    expect(await legacyOf(only.user.id)).toEqual({ role: 'admin', disabledAt: null });
    expect(await audits('user.roles_change', only.user.id)).toBe(0);

    const disabled = await call(app, 'PATCH', `/api/admin/users/${only.user.id}`, {
      cookie: actor.cookie,
      json: { disabled: true },
    });
    expect(disabled.status).toBe(409);
    expect(await legacyOf(only.user.id)).toEqual({ role: 'admin', disabledAt: null });
    expect(await roleIdsOf(only.user.id)).toEqual([ROLE_IDS.admin]);
    expect(await audits('user.disable', only.user.id)).toBe(0);
    await consistent();
  });

  it('does not strip the bootstrap admin when their roles are re-saved', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const { users } = await import('@vision/db');
    const boss = await users.create(deps.db, {
      email: 'admin@mantu.com',
      role: 'admin',
      createdAt: START,
    });
    const accessOnly = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(accessOnly.user.id).run();
    await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?')
      .bind('member', accessOnly.user.id)
      .run();
    await plantRole('role_gate', 'Gate', ['access.admin']);
    await grant(accessOnly.user.id, 'role_gate');
    const byAccess = await call(app, 'PUT', `/api/admin/access/users/${boss.id}/roles`, {
      cookie: accessOnly.cookie,
      json: { roleIds: [ROLE_IDS.admin], reason: 'Re-save bootstrap' },
    });
    expect(byAccess.status).toBe(403);
    expect(await roleIdsOf(boss.id)).toEqual([ROLE_IDS.admin]);
    expect(await legacyOf(boss.id)).toMatchObject({ role: 'admin', disabledAt: null });
    expect(await audits('user.roles_change', boss.id)).toBe(0);

    const admin = await signedIn(deps, 'admin');
    const byAdmin = await call(app, 'PUT', `/api/admin/access/users/${boss.id}/roles`, {
      cookie: admin.cookie,
      json: { roleIds: [ROLE_IDS.admin], reason: 'Re-save bootstrap again' },
    });
    expect(byAdmin.status).toBe(200);
    const body = (await byAdmin.json()) as { roleIds: string[] };
    expect(await roleIdsOf(boss.id)).toEqual([ROLE_IDS.admin]);
    expect(body.roleIds).toEqual([ROLE_IDS.admin]);
    expect(await legacyOf(boss.id)).toMatchObject({ role: 'admin' });
    expect(await audits('user.roles_change', boss.id)).toBe(1);
    await consistent();
  });

  it('returns 403, not 409, when a self-grant fails for a reason other than the last admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const other = await signedIn(deps, 'admin');
    const actor = await signedIn(deps, 'admin');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(actor.user.id).run();
    await plantRole('role_gate', 'Gate', ['access.admin']);
    await grant(actor.user.id, 'role_gate');
    const before = await roleIdsOf(actor.user.id);
    const res = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [ROLE_IDS.bidContributor], reason: 'Not mine' },
    });
    expect(res.status).toBe(403);
    expect(await roleIdsOf(actor.user.id)).toEqual(before);
    expect(await legacyOf(actor.user.id)).toMatchObject({ role: 'admin' });
    expect(await roleIdsOf(other.user.id)).toEqual([ROLE_IDS.admin]);
    expect(await audits('user.roles_change', actor.user.id)).toBe(0);
  });

  it('rolls the whole batch back when a statement that should write matches nothing', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const target = await signedIn(deps, 'member');
    const before = await roleIdsOf(target.user.id);
    const legacy = await legacyOf(target.user.id);
    await env.DB.prepare(
      `CREATE TRIGGER vision_fail_mid BEFORE INSERT ON user_roles
       WHEN NEW.user_id = '${target.user.id}' AND NEW.role_id = '${ROLE_IDS.reviewer}'
       BEGIN
         SELECT RAISE(IGNORE);
       END`,
    ).run();
    try {
      const res = await call(app, 'PUT', `/api/admin/access/users/${target.user.id}/roles`, {
        cookie: admin.cookie,
        json: { roleIds: [ROLE_IDS.reviewer], reason: 'Should not land halfway' },
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await roleIdsOf(target.user.id)).toEqual(before);
      expect(await legacyOf(target.user.id)).toEqual(legacy);
      expect(await audits('user.roles_change', target.user.id)).toBe(0);
      await consistent();
    } finally {
      await env.DB.prepare(`DROP TRIGGER IF EXISTS vision_fail_mid`).run();
    }
  });

  it('leaves at least one admin when two requests each try to remove one of the last two', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const first = await signedIn(deps, 'admin');
    const second = await signedIn(deps, 'admin');
    const [a, b] = await Promise.all([
      call(app, 'PUT', `/api/admin/access/users/${first.user.id}/roles`, {
        cookie: first.cookie,
        json: { roleIds: [ROLE_IDS.manager], reason: 'I step down' },
      }),
      call(app, 'PUT', `/api/admin/access/users/${second.user.id}/roles`, {
        cookie: second.cookie,
        json: { roleIds: [ROLE_IDS.manager], reason: 'I step down too' },
      }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses.filter((status) => status >= 400).length).toBeGreaterThanOrEqual(1);
    const remaining = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM user_roles ur
       JOIN users u ON u.id = ur.user_id
       WHERE ur.role_id = ? AND u.disabled_at IS NULL`,
    )
      .bind(ROLE_IDS.admin)
      .first<{ n: number }>();
    expect(remaining?.n).toBeGreaterThanOrEqual(1);
    await consistent();
  });

  it('does not leave an assignable role when its sections never land', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await env.DB.prepare(
      `CREATE TRIGGER vision_fail_mid BEFORE INSERT ON role_sections
       WHEN NEW.section = 'bid'
       BEGIN
         SELECT RAISE(IGNORE);
       END`,
    ).run();
    try {
      const res = await call(app, 'POST', '/api/admin/access/roles', {
        cookie: admin.cookie,
        json: { name: 'Half created', reason: 'Atomic', sections: ['bid'] },
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      const left = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM roles WHERE name = 'Half created'`,
      ).first<{
        n: number;
      }>();
      expect(left?.n).toBe(0);
      expect(await audits('role.create', 'ignored')).toBe(0);
      const created = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'role.create'`,
      ).first<{ n: number }>();
      expect(created?.n).toBe(0);
    } finally {
      await env.DB.prepare(`DROP TRIGGER IF EXISTS vision_fail_mid`).run();
    }
  });

  it('disables a non-admin and records one audit whose target matches the stored user', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const target = await signedIn(deps, 'member');
    const res = await call(app, 'PATCH', `/api/admin/users/${target.user.id}`, {
      cookie: admin.cookie,
      json: { disabled: true },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { role: string; disabledAt: number | null } };
    const stored = await legacyOf(target.user.id);
    expect(stored.role).toBe('member');
    expect(stored.disabledAt).not.toBeNull();
    expect(body.user.role).toBe(stored.role);
    expect(body.user.disabledAt).toBe(stored.disabledAt);
    expect(await roleIdsOf(target.user.id)).toEqual([ROLE_IDS.manager]);
    expect(await audits('user.disable', target.user.id)).toBe(1);
    await consistent();
  });
});
