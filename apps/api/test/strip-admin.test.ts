import { env } from 'cloudflare:test';
import { ROLE_IDS, SECTIONS, SEEDED_ROLES } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

/**
 * Worker runtime. An access-only caller must not take Admin, Platform, or Access
 * off someone else. Role changes only go through PUT /api/admin/access/users/:id/roles
 * and PATCH /api/admin/users/:id. There is no multi-user body; two targets are two calls.
 */
const START = 1_700_000_000_000;
const EXTRA = ['role_gate', 'role_plat', 'role_acc', 'role_videos'];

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
      `DELETE FROM role_sections WHERE role_id IN (${EXTRA.map(() => '?').join(', ')})`,
    ).bind(...EXTRA),
    env.DB.prepare(`DELETE FROM roles WHERE id IN (${EXTRA.map(() => '?').join(', ')})`).bind(
      ...EXTRA,
    ),
    env.DB.prepare(`DELETE FROM roles WHERE name IN ('Dup', 'Plain')`),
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

async function audits(action: string, targetId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM audit_log WHERE action = ? AND target_id = ?`,
  )
    .bind(action, targetId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function sectionsOf(roleId: string): Promise<string[]> {
  const rows = await env.DB.prepare(
    `SELECT section FROM role_sections WHERE role_id = ? ORDER BY section`,
  )
    .bind(roleId)
    .all<{ section: string }>();
  return rows.results.map((row) => row.section);
}

async function plant(id: string, name: string, sections: readonly string[]) {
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
  await plant('role_gate', 'Gate', ['access.admin']);
  await grant(actor.user.id, 'role_gate');
  return actor;
}

async function expectUnchanged(res: Response, userId: string, roles: string[], action: string) {
  expect(res.status).toBe(403);
  expect(await roleIdsOf(userId)).toEqual(roles);
  expect(await audits(action, userId)).toBe(0);
}

describe('an access-only caller cannot take Admin off someone else', () => {
  it('refuses an empty role list', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    await signedIn(deps, 'admin');
    const target = await signedIn(deps, 'admin');
    const actor = await accessOnly(deps);
    const res = await call(app, 'PUT', `/api/admin/access/users/${target.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [], reason: 'Clear them' },
    });
    await expectUnchanged(res, target.user.id, [ROLE_IDS.admin], 'user.roles_change');
  });

  it('refuses dropping Admin while keeping Manager', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    await signedIn(deps, 'admin');
    const target = await signedIn(deps, 'admin');
    await grant(target.user.id, ROLE_IDS.manager);
    const actor = await accessOnly(deps);
    const res = await call(app, 'PUT', `/api/admin/access/users/${target.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [ROLE_IDS.manager], reason: 'Keep manager only' },
    });
    await expectUnchanged(
      res,
      target.user.id,
      [ROLE_IDS.admin, ROLE_IDS.manager],
      'user.roles_change',
    );
  });

  it('refuses swapping Admin for Manager', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    await signedIn(deps, 'admin');
    const target = await signedIn(deps, 'admin');
    const actor = await accessOnly(deps);
    const res = await call(app, 'PUT', `/api/admin/access/users/${target.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [ROLE_IDS.manager], reason: 'Swap' },
    });
    await expectUnchanged(res, target.user.id, [ROLE_IDS.admin], 'user.roles_change');
  });

  it('refuses the same strip on a second admin in the same run', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const first = await signedIn(deps, 'admin');
    const second = await signedIn(deps, 'admin');
    const actor = await accessOnly(deps);
    const a = await call(app, 'PUT', `/api/admin/access/users/${first.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [], reason: 'First' },
    });
    const b = await call(app, 'PUT', `/api/admin/access/users/${second.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: [], reason: 'Second' },
    });
    await expectUnchanged(a, first.user.id, [ROLE_IDS.admin], 'user.roles_change');
    await expectUnchanged(b, second.user.id, [ROLE_IDS.admin], 'user.roles_change');
  });

  it('refuses PATCH demotion and disable, and leaves the roles in place', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const target = await signedIn(deps, 'admin');
    const actor = await accessOnly(deps);
    const demote = await call(app, 'PATCH', `/api/admin/users/${target.user.id}`, {
      cookie: actor.cookie,
      json: { role: 'member' },
    });
    const disable = await call(app, 'PATCH', `/api/admin/users/${target.user.id}`, {
      cookie: actor.cookie,
      json: { disabled: true },
    });
    expect(demote.status).toBe(403);
    expect(disable.status).toBe(403);
    expect(await roleIdsOf(target.user.id)).toEqual([ROLE_IDS.admin]);
    const row = await env.DB.prepare(
      `SELECT role, disabled_at AS disabledAt FROM users WHERE id = ?`,
    )
      .bind(target.user.id)
      .first<{ role: string; disabledAt: number | null }>();
    expect(row).toEqual({ role: 'admin', disabledAt: null });
    expect(await audits('user.role_change', target.user.id)).toBe(0);
    expect(await audits('user.disable', target.user.id)).toBe(0);
  });

  it('refuses the same actor giving themselves Admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    const res = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: ['role_gate', ROLE_IDS.admin], reason: 'Promote me' },
    });
    await expectUnchanged(res, actor.user.id, ['role_gate'], 'user.roles_change');
  });

  it('still lets an actual admin replace Admin with Manager, and lets that admin step themselves down', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await signedIn(deps, 'admin');
    const target = await signedIn(deps, 'admin');
    const replaced = await call(app, 'PUT', `/api/admin/access/users/${target.user.id}/roles`, {
      cookie: admin.cookie,
      json: { roleIds: [ROLE_IDS.manager], reason: 'Hand it over' },
    });
    expect(replaced.status).toBe(200);
    const body = (await replaced.json()) as { roleIds: string[] };
    expect(await roleIdsOf(target.user.id)).toEqual([ROLE_IDS.manager]);
    expect(body.roleIds).toEqual([ROLE_IDS.manager]);
    expect(await audits('user.roles_change', target.user.id)).toBe(1);
    const self = await call(app, 'PUT', `/api/admin/access/users/${admin.user.id}/roles`, {
      cookie: admin.cookie,
      json: { roleIds: [ROLE_IDS.manager], reason: 'I step down' },
    });
    expect(self.status).toBe(200);
    expect(await roleIdsOf(admin.user.id)).toEqual([ROLE_IDS.manager]);
  });
});

describe('admin sections on a custom role', () => {
  it('refuses an access-only caller removing platform.admin from a role they do not hold', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    await plant('role_plat', 'Platform', ['platform.admin', 'videos']);
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_plat', {
      cookie: actor.cookie,
      json: { sections: ['videos'], reason: 'Drop platform' },
    });
    expect(res.status).toBe(403);
    expect(await sectionsOf('role_plat')).toEqual(['platform.admin', 'videos']);
    expect(await audits('role.sections_update', 'role_plat')).toBe(0);
  });

  it('refuses an access-only caller removing access.admin from a role they do not hold', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    await plant('role_acc', 'Access', ['access.admin', 'bid']);
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_acc', {
      cookie: actor.cookie,
      json: { sections: ['bid'], reason: 'Drop access' },
    });
    expect(res.status).toBe(403);
    expect(await sectionsOf('role_acc')).toEqual(['access.admin', 'bid']);
    expect(await audits('role.sections_update', 'role_acc')).toBe(0);
  });

  it('refuses an access-only caller deleting a role that holds platform.admin or access.admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    await plant('role_plat', 'Platform', ['platform.admin']);
    await plant('role_acc', 'Access', ['access.admin']);
    const platform = await call(app, 'DELETE', '/api/admin/access/roles/role_plat', {
      cookie: actor.cookie,
      json: { reason: 'Remove it' },
    });
    const access = await call(app, 'DELETE', '/api/admin/access/roles/role_acc', {
      cookie: actor.cookie,
      json: { reason: 'Remove it' },
    });
    expect(platform.status).toBe(403);
    expect(access.status).toBe(403);
    expect(await sectionsOf('role_plat')).toEqual(['platform.admin']);
    expect(await sectionsOf('role_acc')).toEqual(['access.admin']);
    expect(await audits('role.delete', 'role_plat')).toBe(0);
    expect(await audits('role.delete', 'role_acc')).toBe(0);
  });

  it('lets an actual admin remove platform.admin and delete that role', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await plant('role_plat', 'Platform', ['platform.admin', 'videos']);
    const saved = await call(app, 'PUT', '/api/admin/access/roles/role_plat', {
      cookie: admin.cookie,
      json: { sections: ['videos'], reason: 'Drop platform' },
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { role: { sections: string[] } };
    expect(await sectionsOf('role_plat')).toEqual(['videos']);
    expect(body.role.sections).toEqual(['videos']);
    const removed = await call(app, 'DELETE', '/api/admin/access/roles/role_plat', {
      cookie: admin.cookie,
      json: { reason: 'Gone' },
    });
    expect(removed.status).toBe(200);
    const left = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM roles WHERE id = 'role_plat'`,
    ).first<{
      n: number;
    }>();
    expect(left?.n).toBe(0);
  });

  it('refuses an actual admin deleting a seeded role, including Admin and Manager', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const seeded = SEEDED_ROLES.filter(
      (role) => role.id === ROLE_IDS.admin || role.id === ROLE_IDS.manager,
    );
    expect(seeded.map((role) => role.id)).toEqual([ROLE_IDS.admin, ROLE_IDS.manager]);
    for (const role of SEEDED_ROLES) {
      const before = await sectionsOf(role.id);
      expect(before).toEqual([...role.sections].sort());
      const res = await call(app, 'DELETE', `/api/admin/access/roles/${role.id}`, {
        cookie: admin.cookie,
        json: { reason: 'Remove the seeded role' },
      });
      expect(res.status).toBe(409);
      const body = (await res.json()) as { error: { message: string } };
      expect(body.error.message).toBe('A seeded role cannot be deleted');
      expect(await sectionsOf(role.id)).toEqual(before);
      const row = await env.DB.prepare(`SELECT system FROM roles WHERE id = ?`)
        .bind(role.id)
        .first<{ system: number }>();
      expect(row?.system).toBe(1);
      expect(await audits('role.delete', role.id)).toBe(0);
    }
  });
});

describe('duplicate sections and the remaining conjuncts', () => {
  it('refuses a repeated section on create and on update', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const created = await call(app, 'POST', '/api/admin/access/roles', {
      cookie: admin.cookie,
      json: { name: 'Dup', reason: 'Twice', sections: ['bid', 'bid'] },
    });
    expect(created.status).toBe(400);
    const names = await env.DB.prepare(`SELECT COUNT(*) AS n FROM roles WHERE name = 'Dup'`).first<{
      n: number;
    }>();
    expect(names?.n).toBe(0);
    await plant('role_videos', 'Plain', ['videos']);
    const updated = await call(app, 'PUT', '/api/admin/access/roles/role_videos', {
      cookie: admin.cookie,
      json: { sections: ['bid', 'bid'], reason: 'Twice' },
    });
    expect(updated.status).toBe(400);
    expect(await sectionsOf('role_videos')).toEqual(['videos']);
  });

  it('refuses an access-only caller creating a role whose only admin section is access.admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await accessOnly(deps);
    const res = await call(app, 'POST', '/api/admin/access/roles', {
      cookie: actor.cookie,
      json: { name: 'Access only role', reason: 'Mine', sections: ['access.admin'] },
    });
    expect(res.status).toBe(403);
    const names = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM roles WHERE name = 'Access only role'`,
    ).first<{ n: number }>();
    expect(names?.n).toBe(0);
    const created = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'role.create'`,
    ).first<{ n: number }>();
    expect(created?.n).toBe(0);
  });

  it('refuses a platform-only caller changing a role or disabling someone who holds access.admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(actor.user.id).run();
    await plant('role_plat', 'Platform gate', ['platform.admin']);
    await grant(actor.user.id, 'role_plat');
    const holder = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(holder.user.id).run();
    await plant('role_acc', 'Access holder', ['access.admin']);
    await grant(holder.user.id, 'role_acc');
    const member = await signedIn(deps, 'member');
    const demote = await call(app, 'PATCH', `/api/admin/users/${member.user.id}`, {
      cookie: actor.cookie,
      json: { role: 'admin' },
    });
    const disable = await call(app, 'PATCH', `/api/admin/users/${holder.user.id}`, {
      cookie: actor.cookie,
      json: { disabled: true },
    });
    expect(demote.status).toBe(403);
    expect(disable.status).toBe(403);
    expect(await roleIdsOf(member.user.id)).toEqual([ROLE_IDS.manager]);
    expect(await roleIdsOf(holder.user.id)).toEqual(['role_acc']);
    const row = await env.DB.prepare(`SELECT disabled_at AS disabledAt FROM users WHERE id = ?`)
      .bind(holder.user.id)
      .first<{ disabledAt: number | null }>();
    expect(row?.disabledAt).toBeNull();
    expect(await audits('user.role_change', member.user.id)).toBe(0);
    expect(await audits('user.disable', holder.user.id)).toBe(0);
  });
});
