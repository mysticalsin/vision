import { env } from 'cloudflare:test';
import { ACTIONS, can, SEEDED_ROLES } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';

const MEMBER_ID = '01ACCESSMEMBER000000000000';
const ADMIN_ID = '01ACCESSADMIN0000000000000';

const ACCESS_TABLES = [
  'access_region_map',
  'access_scopes',
  'role_sections',
  'roles',
  'scope_decisions',
  'scope_reviews',
  'user_roles',
] as const;

function script(name: 'TEST_SQL_0010_UP' | 'TEST_SQL_0010_DOWN'): string {
  const value = (env as unknown as Record<string, unknown>)[name];
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`missing ${name}`);
  return value;
}

async function execScript(sql: string): Promise<void> {
  const parts = sql
    .split('--> statement-breakpoint')
    .map((part) =>
      part
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((part) => part !== '');
  for (const part of parts) await env.DB.exec(part);
}

async function accessTables(): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (${ACCESS_TABLES.map(() => '?').join(', ')}) ORDER BY name`,
  )
    .bind(...ACCESS_TABLES)
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

async function sectionsFor(roleId: string): Promise<string[]> {
  const { results } = await env.DB.prepare('SELECT section FROM role_sections WHERE role_id = ?')
    .bind(roleId)
    .all<{ section: string }>();
  return results.map((row) => row.section).sort();
}

describe('0010_access', () => {
  beforeEach(async () => {
    await env.DB.prepare('DELETE FROM users WHERE id IN (?, ?)').bind(MEMBER_ID, ADMIN_ID).run();
  });

  it('applies up and down on a fresh database and on one that already has rows', async () => {
    const up = script('TEST_SQL_0010_UP');
    const down = script('TEST_SQL_0010_DOWN');
    expect(await accessTables()).toEqual([...ACCESS_TABLES]);

    for (const role of SEEDED_ROLES) {
      expect(await sectionsFor(role.id)).toEqual([...role.sections].sort());
    }
    const manager = SEEDED_ROLES.find((role) => role.name === 'Manager');
    expect(manager).toBeDefined();
    for (const action of ACTIONS) {
      expect(can({ sections: manager?.sections ?? [] }, action), action).toBe(
        can('member', action),
      );
    }

    await execScript(down);
    expect(await accessTables()).toEqual([]);
    await execScript(up);
    expect(await accessTables()).toEqual([...ACCESS_TABLES]);
    // 0010 itself grants videos and shares. Studio is added by 0012, which this replay does not run.
    expect(await sectionsFor('role_manager')).toEqual(['shares', 'videos']);

    await env.DB.prepare(
      `INSERT INTO users (id, email, role, created_at) VALUES (?, 'member.access@mantu.com', 'member', 10)`,
    )
      .bind(MEMBER_ID)
      .run();
    await env.DB.prepare(
      `INSERT INTO users (id, email, role, created_at) VALUES (?, 'admin.access@mantu.com', 'admin', 11)`,
    )
      .bind(ADMIN_ID)
      .run();
    await env.DB.prepare(
      `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES ('role_custom', 'Custom', 0, 10, 10)`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO role_sections (role_id, section) VALUES ('role_custom', 'bid')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, 'role_custom', 10)`,
    )
      .bind(MEMBER_ID)
      .run();
    await env.DB.prepare(
      `INSERT INTO access_region_map (mapping_version, kind, value, region) VALUES (1, 'location', 'paris', 'emea')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO access_scopes (user_id, regions, director, computed_at, expires_at) VALUES (?, '[]', 0, 10, 20)`,
    )
      .bind(MEMBER_ID)
      .run();
    await env.DB.prepare(
      `INSERT INTO scope_decisions (id, user_id, inputs, mapping_version, result, reason, computed_at) VALUES ('decision-1', ?, '{}', 1, '{}', 'missing:location', 10)`,
    )
      .bind(MEMBER_ID)
      .run();
    await env.DB.prepare(
      `INSERT INTO scope_reviews (id, user_id, reason, status, created_at) VALUES ('review-1', ?, 'missing:location', 'open', 10)`,
    )
      .bind(MEMBER_ID)
      .run();

    try {
      await execScript(down);
      expect(await accessTables()).toEqual([]);
      expect(
        await env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(MEMBER_ID).first(),
      ).toEqual({ role: 'member' });
      expect(
        await env.DB.prepare('SELECT role FROM users WHERE id = ?').bind(ADMIN_ID).first(),
      ).toEqual({ role: 'admin' });

      await execScript(up);
      const memberRole = await env.DB.prepare('SELECT role_id FROM user_roles WHERE user_id = ?')
        .bind(MEMBER_ID)
        .all<{ role_id: string }>();
      expect(memberRole.results).toEqual([{ role_id: 'role_manager' }]);
      const adminRole = await env.DB.prepare('SELECT role_id FROM user_roles WHERE user_id = ?')
        .bind(ADMIN_ID)
        .all<{ role_id: string }>();
      expect(adminRole.results).toEqual([{ role_id: 'role_admin' }]);
      expect(
        await env.DB.prepare(`SELECT id FROM roles WHERE id = 'role_custom'`).first(),
      ).toBeNull();
      expect(
        await env.DB.prepare('SELECT COUNT(*) AS n FROM access_region_map').first<{ n: number }>(),
      ).toMatchObject({ n: 0 });
      const memberSections = await env.DB.prepare(
        `SELECT section FROM role_sections WHERE role_id = 'role_manager'`,
      ).all<{ section: string }>();
      const sections = memberSections.results.map((row) => row.section);
      for (const action of ACTIONS) {
        expect(can({ sections }, action), action).toBe(can('member', action));
      }
    } finally {
      if ((await accessTables()).length === 0) await execScript(up);
      await env.DB.prepare('DELETE FROM users WHERE id IN (?, ?)').bind(MEMBER_ID, ADMIN_ID).run();
    }
  });
});
