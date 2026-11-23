import { env } from 'cloudflare:test';
import { ROLE_IDS, SECTIONS } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

/**
 * Worker runtime. Each test fails when one surviving guard conjunct is removed.
 */
const START = 1_700_000_000_000;
const EXTRA = [
  'role_plain',
  'role_plat',
  'role_acc',
  'role_bid_only',
  'role_all',
  'role_held',
  'role_gate',
];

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
      `DELETE FROM role_sections WHERE role_id IN (${EXTRA.map(() => '?').join(', ')})`,
    ).bind(...EXTRA),
    env.DB.prepare(`DELETE FROM roles WHERE id IN (${EXTRA.map(() => '?').join(', ')})`).bind(
      ...EXTRA,
    ),
    env.DB.prepare(`DELETE FROM roles WHERE lower(name) IN ('qa role', 'half created')`),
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

async function audits(action: string, targetId?: string): Promise<number> {
  const row = targetId
    ? await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND target_id = ?`)
        .bind(action, targetId)
        .first<{ n: number }>()
    : await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = ?`)
        .bind(action)
        .first<{ n: number }>();
  return row?.n ?? 0;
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

async function accessOnly(deps: ReturnType<typeof testDeps>) {
  const actor = await signedIn(deps, 'member');
  await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(actor.user.id).run();
  await env.DB.prepare('UPDATE users SET role = ? WHERE id = ?')
    .bind('member', actor.user.id)
    .run();
  await plantRole('role_gate', 'Gate', ['access.admin']);
  await grant(actor.user.id, 'role_gate');
  return actor;
}

describe('guard conjuncts', () => {
  it('refuses an access-only caller adding platform.admin to a role they do not hold', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    await plantRole('role_plain', 'Plain', ['videos']);
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_plain', {
      cookie: actor.cookie,
      json: { sections: ['videos', 'platform.admin'], reason: 'Take the platform' },
    });
    expect(res.status).toBe(403);
    expect(await sectionsOfRole('role_plain')).toEqual(['videos']);
    expect(await audits('role.sections_update', 'role_plain')).toBe(0);
  });

  it('refuses an access-only caller adding access.admin to a role they do not hold', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    await plantRole('role_plain', 'Plain', ['bid']);
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_plain', {
      cookie: actor.cookie,
      json: { sections: ['bid', 'access.admin'], reason: 'Take access' },
    });
    expect(res.status).toBe(403);
    expect(await sectionsOfRole('role_plain')).toEqual(['bid']);
    expect(await audits('role.sections_update', 'role_plain')).toBe(0);
  });

  it('lets an actual admin add platform.admin to a role, and the saved sections match the response', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await plantRole('role_plain', 'Plain', ['videos']);
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_plain', {
      cookie: admin.cookie,
      json: { sections: ['videos', 'platform.admin'], reason: 'Platform for this role' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { role: { sections: string[] } };
    const stored = await sectionsOfRole('role_plain');
    expect(stored).toEqual(['platform.admin', 'videos']);
    expect([...body.role.sections].sort()).toEqual(stored);
    expect(await audits('role.sections_update', 'role_plain')).toBe(1);
  });

  it('refuses saving the Admin role with fewer than every section', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const before = await sectionsOfRole(ROLE_IDS.admin);
    const res = await call(app, 'PUT', `/api/admin/access/roles/${ROLE_IDS.admin}`, {
      cookie: admin.cookie,
      json: { sections: SECTIONS.slice(0, -1), reason: 'Drop one' },
    });
    expect(res.status).toBe(409);
    expect(await sectionsOfRole(ROLE_IDS.admin)).toEqual(before);
    expect(await audits('role.sections_update', ROLE_IDS.admin)).toBe(0);
  });

  it('refuses a role name that differs only by case', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const first = await call(app, 'POST', '/api/admin/access/roles', {
      cookie: admin.cookie,
      json: { name: 'QA Role', reason: 'First', sections: ['videos'] },
    });
    expect(first.status).toBe(201);
    const second = await call(app, 'POST', '/api/admin/access/roles', {
      cookie: admin.cookie,
      json: { name: 'qa role', reason: 'Same name', sections: ['bid'] },
    });
    expect(second.status).toBe(409);
    const names = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM roles WHERE lower(name) = 'qa role'`,
    ).first<{ n: number }>();
    expect(names?.n).toBe(1);
    expect(await audits('role.create')).toBe(1);
  });

  it('refuses an access-only caller assigning platform.admin to someone else', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    const other = await signedIn(deps, 'member');
    await plantRole('role_plat', 'Platform', ['platform.admin']);
    const before = await roleIdsOf(other.user.id);
    const res = await call(app, 'PUT', `/api/admin/access/users/${other.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [ROLE_IDS.manager, 'role_plat'], reason: 'Give platform' },
    });
    expect(res.status).toBe(403);
    expect(await roleIdsOf(other.user.id)).toEqual(before);
    expect(await legacyOf(other.user.id)).toMatchObject({ role: 'member' });
    expect(await audits('user.roles_change', other.user.id)).toBe(0);
  });

  it('refuses an access-only caller assigning access.admin to someone else, even when they already hold it', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    const other = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(other.user.id).run();
    await plantRole('role_acc', 'Access too', ['access.admin']);
    await grant(other.user.id, 'role_acc');
    const res = await call(app, 'PUT', `/api/admin/access/users/${other.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: ['role_acc'], reason: 'Same access role' },
    });
    expect(res.status).toBe(403);
    expect(await roleIdsOf(other.user.id)).toEqual(['role_acc']);
    expect(await audits('user.roles_change', other.user.id)).toBe(0);
  });

  it('lets an access-only caller assign a non-admin section the other person does not have', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    const other = await signedIn(deps, 'member');
    await plantRole('role_bid_only', 'Pipeline', ['bid']);
    const res = await call(app, 'PUT', `/api/admin/access/users/${other.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [ROLE_IDS.manager, 'role_bid_only'], reason: 'Pipeline too' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roleIds: string[] };
    const stored = await roleIdsOf(other.user.id);
    expect(stored).toEqual([ROLE_IDS.manager, 'role_bid_only'].sort());
    expect(body.roleIds).toEqual(stored);
    expect(await audits('user.roles_change', other.user.id)).toBe(1);
  });

  it('refuses the bootstrap account granting itself the Admin role when it does not already hold it', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const { users } = await import('@vision/db');
    const boss = await users.create(deps.db, {
      email: 'admin@mantu.com',
      role: 'member',
      createdAt: START,
    });
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(boss.id).run();
    await plantRole('role_all', 'Every section', [...SECTIONS]);
    await grant(boss.id, 'role_all');
    const { cookieValue } = await import('@vision/core').then(({ createSession }) =>
      createSession(
        {
          store: deps.sessionStore,
          clock: deps.clock,
          pepper: deps.config.secrets.sessionPepper,
        },
        boss.id,
        { ipPrefix: null, userAgent: null },
      ),
    );
    const res = await call(app, 'PUT', `/api/admin/access/users/${boss.id}/roles`, {
      cookie: `__Host-vision_session=${cookieValue}`,
      json: { roleIds: ['role_all', ROLE_IDS.admin], reason: 'Make myself Admin' },
    });
    expect(res.status).toBe(403);
    expect(await roleIdsOf(boss.id)).toEqual(['role_all']);
    expect(await legacyOf(boss.id)).toMatchObject({ role: 'member' });
    expect(await audits('user.roles_change', boss.id)).toBe(0);
  });

  it('lets an admin re-save the Admin role on themselves, and keeps it', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const res = await call(app, 'PUT', `/api/admin/access/users/${admin.user.id}/roles`, {
      cookie: admin.cookie,
      json: { roleIds: [ROLE_IDS.admin], reason: 'Still admin' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roleIds: string[] };
    expect(await roleIdsOf(admin.user.id)).toEqual([ROLE_IDS.admin]);
    expect(body.roleIds).toEqual([ROLE_IDS.admin]);
    expect(await legacyOf(admin.user.id)).toMatchObject({ role: 'admin' });
    expect(await audits('user.roles_change', admin.user.id)).toBe(1);
  });

  it('lets an admin grant the Admin role to someone else', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const other = await signedIn(deps, 'member');
    const res = await call(app, 'PUT', `/api/admin/access/users/${other.user.id}/roles`, {
      cookie: admin.cookie,
      json: { roleIds: [ROLE_IDS.manager, ROLE_IDS.admin], reason: 'Second admin' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { roleIds: string[] };
    const stored = await roleIdsOf(other.user.id);
    expect(stored).toEqual([ROLE_IDS.admin, ROLE_IDS.manager]);
    expect(body.roleIds).toEqual(stored);
    expect(await legacyOf(other.user.id)).toMatchObject({ role: 'admin' });
    expect(await audits('user.roles_change', other.user.id)).toBe(1);
  });

  it('refuses taking Admin off the bootstrap account while another admin remains', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const { users } = await import('@vision/db');
    const boss = await users.create(deps.db, {
      email: 'admin@mantu.com',
      role: 'admin',
      createdAt: START,
    });
    const res = await call(app, 'PUT', `/api/admin/access/users/${boss.id}/roles`, {
      cookie: admin.cookie,
      json: { roleIds: [ROLE_IDS.manager], reason: 'Step the bootstrap down' },
    });
    expect(res.status).toBe(409);
    expect(await roleIdsOf(boss.id)).toEqual([ROLE_IDS.admin]);
    expect(await legacyOf(boss.id)).toMatchObject({ role: 'admin', disabledAt: null });
    expect(await audits('user.roles_change', boss.id)).toBe(0);
  });

  it('keeps a held role when an admin saves its current sections', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await plantRole('role_held', 'Held', ['bid', 'videos']);
    await grant(admin.user.id, 'role_held');
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_held', {
      cookie: admin.cookie,
      json: { sections: ['bid', 'videos'], reason: 'No change' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { role: { sections: string[] } };
    const stored = await sectionsOfRole('role_held');
    expect(stored).toEqual(['bid', 'videos']);
    expect([...body.role.sections].sort()).toEqual(stored);
    expect(await audits('role.sections_update', 'role_held')).toBe(1);
  });
});

describe('admin user changes', () => {
  it('demotes an admin and records one audit that matches the stored role', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const other = await signedIn(deps, 'admin');
    const res = await call(app, 'PATCH', `/api/admin/users/${other.user.id}`, {
      cookie: admin.cookie,
      json: { role: 'member' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { role: string; disabledAt: number | null } };
    const stored = await legacyOf(other.user.id);
    expect(stored).toEqual({ role: 'member', disabledAt: null });
    expect(body.user.role).toBe(stored.role);
    expect(body.user.disabledAt).toBe(stored.disabledAt);
    expect(await roleIdsOf(other.user.id)).toEqual([ROLE_IDS.manager]);
    expect(await audits('user.role_change', other.user.id)).toBe(1);
  });

  it('promotes a member and records one audit that matches the stored role', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');
    const res = await call(app, 'PATCH', `/api/admin/users/${member.user.id}`, {
      cookie: admin.cookie,
      json: { role: 'admin' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { role: string; disabledAt: number | null } };
    const stored = await legacyOf(member.user.id);
    expect(stored).toEqual({ role: 'admin', disabledAt: null });
    expect(body.user.role).toBe(stored.role);
    expect(body.user.disabledAt).toBe(stored.disabledAt);
    expect(await roleIdsOf(member.user.id)).toEqual([ROLE_IDS.admin, ROLE_IDS.manager]);
    expect(await audits('user.role_change', member.user.id)).toBe(1);
  });

  it('leaves at least one admin when two demotions race, and one answer is 409', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const first = await signedIn(deps, 'admin');
    const second = await signedIn(deps, 'admin');
    const [a, b] = await Promise.all([
      call(app, 'PATCH', `/api/admin/users/${second.user.id}`, {
        cookie: first.cookie,
        json: { role: 'member' },
      }),
      call(app, 'PATCH', `/api/admin/users/${first.user.id}`, {
        cookie: second.cookie,
        json: { role: 'member' },
      }),
    ]);
    const statuses = [a.status, b.status];
    expect(statuses.filter((status) => status === 409).length).toBeGreaterThanOrEqual(1);
    expect(statuses.filter((status) => status === 200).length).toBeLessThan(2);
    const remaining = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM user_roles ur
       JOIN users u ON u.id = ur.user_id
       WHERE ur.role_id = ? AND u.disabled_at IS NULL AND u.role = 'admin'`,
    )
      .bind(ROLE_IDS.admin)
      .first<{ n: number }>();
    expect(remaining?.n).toBeGreaterThanOrEqual(1);
  });

  it('leaves at least one admin when two disables race, and one answer is 409', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const first = await signedIn(deps, 'admin');
    const second = await signedIn(deps, 'admin');
    const [a, b] = await Promise.all([
      call(app, 'PATCH', `/api/admin/users/${second.user.id}`, {
        cookie: first.cookie,
        json: { disabled: true },
      }),
      call(app, 'PATCH', `/api/admin/users/${first.user.id}`, {
        cookie: second.cookie,
        json: { disabled: true },
      }),
    ]);
    expect([a.status, b.status].filter((status) => status === 409).length).toBeGreaterThanOrEqual(
      1,
    );
    const remaining = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM users
       WHERE role = 'admin' AND disabled_at IS NULL`,
    ).first<{ n: number }>();
    expect(remaining?.n).toBeGreaterThanOrEqual(1);
  });
});

describe('a zero-row write rolls the batch back', () => {
  it('does not change a role when a new section insert is dropped', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await plantRole('role_plain', 'Plain', ['videos']);
    await env.DB.prepare(
      `CREATE TRIGGER vision_fail_mid BEFORE INSERT ON role_sections
       WHEN NEW.role_id = 'role_plain' AND NEW.section = 'shares'
       BEGIN
         SELECT RAISE(IGNORE);
       END`,
    ).run();
    try {
      const res = await call(app, 'PUT', '/api/admin/access/roles/role_plain', {
        cookie: admin.cookie,
        json: { sections: ['videos', 'shares'], reason: 'Add shares' },
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await sectionsOfRole('role_plain')).toEqual(['videos']);
      expect(await audits('role.sections_update', 'role_plain')).toBe(0);
    } finally {
      await env.DB.prepare(`DROP TRIGGER IF EXISTS vision_fail_mid`).run();
    }
  });

  it('does not promote someone when the Admin role insert is dropped', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');
    await env.DB.prepare(
      `CREATE TRIGGER vision_fail_mid BEFORE INSERT ON user_roles
       WHEN NEW.user_id = '${member.user.id}' AND NEW.role_id = '${ROLE_IDS.admin}'
       BEGIN
         SELECT RAISE(IGNORE);
       END`,
    ).run();
    try {
      const res = await call(app, 'PATCH', `/api/admin/users/${member.user.id}`, {
        cookie: admin.cookie,
        json: { role: 'admin' },
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(await legacyOf(member.user.id)).toEqual({ role: 'member', disabledAt: null });
      expect(await roleIdsOf(member.user.id)).toEqual([ROLE_IDS.manager]);
      expect(await audits('user.role_change', member.user.id)).toBe(0);
    } finally {
      await env.DB.prepare(`DROP TRIGGER IF EXISTS vision_fail_mid`).run();
    }
  });
});
