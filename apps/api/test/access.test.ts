import { env } from 'cloudflare:test';
import { FakeScopeSignals, ROLE_IDS, SECTIONS, type ScopeSignals } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const START = 1_700_000_000_000;
const DAY = 86_400_000;

const agreed: ScopeSignals = {
  location: new Set(['paris']),
  team: new Set(['sales-fr']),
  powerbi: new Set(['emea-report']),
};

const mappingBody = {
  directorGroup: 'directors',
  reason: 'Offices were confirmed',
  entries: [
    { kind: 'location', value: 'paris', region: 'emea' },
    { kind: 'location', value: 'chicago', region: 'americas' },
    { kind: 'team', value: 'sales-fr', region: 'emea' },
    { kind: 'team', value: 'sales-us', region: 'americas' },
    { kind: 'team', value: 'exec', region: 'all' },
    { kind: 'powerbi', value: 'emea-report', region: 'emea' },
    { kind: 'powerbi', value: 'us-report', region: 'americas' },
  ],
};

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
    env.DB.prepare(`DELETE FROM roles WHERE system = 0`),
  ]);
});

describe('access routes', () => {
  it('refuses a manager on the access admin routes and a bid manager on upload and every screening', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const manager = await signedIn(deps, 'member');
    const bidder = await signedIn(deps, 'member');
    await setRoles(bidder.user.id, [ROLE_IDS.bidManager]);

    for (const path of [
      '/api/admin/access/mapping',
      '/api/admin/access/reviews',
      '/api/admin/access/roles',
    ]) {
      expect((await call(app, 'GET', path, { cookie: manager.cookie })).status, path).toBe(403);
    }
    expect(
      (
        await call(app, 'GET', `/api/admin/access/decisions?userId=${admin.user.id}`, {
          cookie: manager.cookie,
        })
      ).status,
    ).toBe(403);
    expect(
      (await call(app, 'POST', '/api/admin/uploads', { cookie: bidder.cookie, json: {} })).status,
    ).toBe(403);
    expect(
      (await call(app, 'GET', '/api/shares?scope=all', { cookie: bidder.cookie })).status,
    ).toBe(403);
  });

  it('returns 404 without bid and 403 when bid is held without the sub-section', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const manager = await signedIn(deps, 'member');
    const reviewer = await signedIn(deps, 'member');
    const pricing = await signedIn(deps, 'member');
    await setRoles(reviewer.user.id, [ROLE_IDS.reviewer]);
    await setRoles(pricing.user.id, [ROLE_IDS.pricingApprover]);

    expect((await call(app, 'GET', '/api/bids', { cookie: manager.cookie })).status).toBe(404);
    expect((await call(app, 'GET', '/api/bids/pricing', { cookie: manager.cookie })).status).toBe(
      404,
    );
    expect((await call(app, 'GET', '/api/bids', { cookie: reviewer.cookie })).status).toBe(200);
    expect((await call(app, 'GET', '/api/bids/pricing', { cookie: reviewer.cookie })).status).toBe(
      403,
    );
    expect((await call(app, 'GET', '/api/bids/pricing', { cookie: pricing.cookie })).status).toBe(
      200,
    );
    expect((await call(app, 'GET', '/api/bids/reviews', { cookie: pricing.cookie })).status).toBe(
      403,
    );
  });

  it('keeps the bootstrap admin and refuses to remove the last admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const other = await signedIn(deps, 'admin');
    const bootstrapAdmin = await signedIn(deps, 'admin');
    await env.DB.prepare('UPDATE users SET email = ? WHERE id = ?')
      .bind('admin@mantu.com', bootstrapAdmin.user.id)
      .run();

    const demote = await call(app, 'PATCH', `/api/admin/users/${bootstrapAdmin.user.id}`, {
      cookie: other.cookie,
      json: { role: 'member' },
    });
    expect(demote.status).toBe(409);

    const unassign = await call(
      app,
      'PUT',
      `/api/admin/access/users/${bootstrapAdmin.user.id}/roles`,
      {
        cookie: other.cookie,
        json: { roleIds: [ROLE_IDS.manager], reason: 'Hand the account over' },
      },
    );
    expect(unassign.status).toBe(409);

    await env.DB.prepare('UPDATE users SET disabled_at = ? WHERE id = ?')
      .bind(START, other.user.id)
      .run();
    const last = await call(app, 'PATCH', `/api/admin/users/${bootstrapAdmin.user.id}`, {
      cookie: bootstrapAdmin.cookie,
      json: { role: 'member' },
    });
    expect(last.status).toBe(409);
  });
});

describe('scope recompute', () => {
  it('records one review for a missing, unmapped or conflicting signal and the decision behind it', async () => {
    const signals = { ...agreed };
    const deps = testDeps({
      scopeSignals: new FakeScopeSignals(() => signals),
    });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');
    expect(
      (
        await call(app, 'PUT', '/api/admin/access/mapping', {
          cookie: admin.cookie,
          json: mappingBody,
        })
      ).status,
    ).toBe(200);

    const read = () => call(app, 'GET', '/api/me/scope', { cookie: member.cookie });
    const expire = () =>
      env.DB.prepare('DELETE FROM access_scopes WHERE user_id = ?').bind(member.user.id).run();
    // Sign-in caches the scope for its ttl. A later signal is read only after that cache is gone.
    await expire();
    signals.location = null;
    expect(await (await read()).json()).toMatchObject({
      regions: [],
      missing: true,
      reason: 'missing:location',
    });
    await read();
    const repeated = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM scope_decisions WHERE user_id = ? AND reason = 'missing:location'`,
    )
      .bind(member.user.id)
      .first<{ n: number }>();
    expect(repeated?.n).toBe(1);
    const missing = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM scope_reviews WHERE user_id = ? AND reason = 'missing:location' AND status = 'open'`,
    )
      .bind(member.user.id)
      .first<{ n: number }>();
    expect(missing?.n).toBe(1);

    await expire();
    signals.location = new Set(['madrid']);
    expect(await (await read()).json()).toMatchObject({ reason: 'unmapped:location:madrid' });
    await expire();
    signals.location = new Set(['paris']);
    signals.team = new Set(['sales-us']);
    expect(await (await read()).json()).toMatchObject({
      regions: [],
      conflicts: true,
      reason: 'conflict',
    });
    await expire();
    signals.team = new Set(['sales-fr']);
    expect(await (await read()).json()).toMatchObject({
      regions: ['emea'],
      director: false,
      missing: false,
      conflicts: false,
      reason: null,
    });
    await expire();
    signals.team = new Set(['directors']);
    expect(await (await read()).json()).toMatchObject({ regions: 'all', director: true });
    await expire();
    signals.team = new Set(['exec']);
    const exec = (await (await read()).json()) as {
      regions: unknown;
      director: boolean;
      reason: string;
    };
    expect(exec).toMatchObject({ director: false, reason: 'unmapped:team:exec' });
    expect(exec.regions).not.toBe('all');

    const decision = await env.DB.prepare(
      `SELECT inputs, mapping_version, reason FROM scope_decisions WHERE user_id = ? ORDER BY computed_at DESC LIMIT 1`,
    )
      .bind(member.user.id)
      .first<{ inputs: string; mapping_version: number; reason: string }>();
    const inputs = JSON.parse(decision?.inputs ?? '{}') as {
      team?: string[];
      location?: string[];
      powerbi?: string[];
    };
    expect(decision?.mapping_version).toBeGreaterThan(0);
    expect(decision?.reason).toBe('unmapped:team:exec');
    expect(inputs.team).toEqual(['exec']);
    expect(inputs.location).toEqual(['paris']);
    expect(inputs.powerbi).toEqual(['emea-report']);

    const audits = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'access.mapping_update'`,
    ).all<{ metadata: string }>();
    expect(JSON.parse(audits.results[0]?.metadata ?? '{}')).toMatchObject({
      why: 'Offices were confirmed',
    });
  });

  it('expires a 30-day exception and audits it', async () => {
    let current = START;
    const time = { now: () => current };
    const deps = testDeps({
      clock: time,
      scopeSignals: new FakeScopeSignals({
        location: null,
        team: new Set(['sales-fr']),
        powerbi: new Set(['emea-report']),
      }),
    });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');
    expect(
      (
        await call(app, 'PUT', '/api/admin/access/mapping', {
          cookie: admin.cookie,
          json: mappingBody,
        })
      ).status,
    ).toBe(200);
    const first = await call(app, 'GET', '/api/me/scope', { cookie: member.cookie });
    expect(first.status).toBe(200);
    const review = await env.DB.prepare(
      `SELECT id FROM scope_reviews WHERE user_id = ? AND status = 'open'`,
    )
      .bind(member.user.id)
      .first<{ id: string }>();
    const resolved = await call(app, 'POST', `/api/admin/access/reviews/${review?.id}/resolve`, {
      cookie: admin.cookie,
      json: {
        reason: 'Office confirmed for a month',
        exceptionRegions: ['emea'],
        exceptionDays: 30,
      },
    });
    expect(resolved.status).toBe(200);
    expect(
      await (await call(app, 'GET', '/api/me/scope', { cookie: member.cookie })).json(),
    ).toMatchObject({
      regions: ['emea'],
    });

    const tooLong = await call(app, 'POST', `/api/admin/access/reviews/${review?.id}/resolve`, {
      cookie: admin.cookie,
      json: { reason: 'Longer', exceptionRegions: ['emea'], exceptionDays: 31 },
    });
    expect(tooLong.status).toBe(400);

    current = START + 30 * DAY + 1;
    const later = await signedIn(deps, 'member');
    await setRoles(later.user.id, [ROLE_IDS.manager]);
    await env.DB.prepare('DELETE FROM access_scopes WHERE user_id = ?').bind(later.user.id).run();
    // The original member's exception is what expires. Read it on a fresh session for that user.
    const { createSession } = await import('@vision/core');
    const { cookieValue } = await createSession(
      { store: deps.sessionStore, clock: time, pepper: deps.config.secrets.sessionPepper },
      member.user.id,
      { ipPrefix: null, userAgent: null },
    );
    const after = await call(app, 'GET', '/api/me/scope', {
      cookie: `__Host-vision_session=${cookieValue}`,
    });
    const body = (await after.json()) as { regions: string[] | string };
    expect(body.regions).toEqual([]);
    const expired = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'access.exception_expire' AND target_id = ?`,
    )
      .bind(review?.id)
      .first<{ n: number }>();
    expect(expired?.n).toBe(1);
  });

  it('denies when the cached scope has expired and recompute fails', async () => {
    let fail = false;
    const time = { now: () => START };
    const deps = testDeps({
      clock: time,
      scopeSignals: new FakeScopeSignals(() => {
        if (fail) throw new Error('signals down');
        return agreed;
      }),
    });
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const member = await signedIn(deps, 'member');
    expect(
      (
        await call(app, 'PUT', '/api/admin/access/mapping', {
          cookie: admin.cookie,
          json: mappingBody,
        })
      ).status,
    ).toBe(200);
    expect((await call(app, 'GET', '/api/me/scope', { cookie: member.cookie })).status).toBe(200);
    await env.DB.prepare('UPDATE access_scopes SET expires_at = ? WHERE user_id = ?')
      .bind(START - 1, member.user.id)
      .run();
    fail = true;
    expect((await call(app, 'GET', '/api/me/scope', { cookie: member.cookie })).status).toBe(403);
  });
});

describe('section boundaries', () => {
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

  it('refuses the library and a video to a user who only has Bid Pipeline', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const bidder = await signedIn(deps, 'member');
    await setRoles(bidder.user.id, [ROLE_IDS.bidManager]);
    expect((await call(app, 'GET', '/api/library', { cookie: bidder.cookie })).status).toBe(403);
    expect((await call(app, 'GET', '/api/taxonomy', { cookie: bidder.cookie })).status).toBe(403);
    expect((await call(app, 'GET', '/api/search?q=paris', { cookie: bidder.cookie })).status).toBe(
      403,
    );
    expect(
      (await call(app, 'GET', '/api/videos/01HF7YAT006JHFG3D69AQ8PF8M', { cookie: bidder.cookie }))
        .status,
    ).toBe(403);
  });

  it('refuses someone raising their own role to admin', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await signedIn(deps, 'member');
    await setRoles(actor.user.id, []);
    await env.DB.prepare(
      `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES (?, ?, 0, ?, ?)`,
    )
      .bind('role_platform_only', 'Platform only', START, START)
      .run();
    await env.DB.prepare(`INSERT INTO role_sections (role_id, section) VALUES (?, ?)`)
      .bind('role_platform_only', 'platform.admin')
      .run();
    await env.DB.prepare(`INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)`)
      .bind(actor.user.id, 'role_platform_only', START)
      .run();
    const res = await call(app, 'PATCH', `/api/admin/users/${actor.user.id}`, {
      cookie: actor.cookie,
      json: { role: 'admin' },
    });
    expect(res.status).toBe(403);
    const row = await env.DB.prepare(`SELECT role FROM users WHERE id = ?`)
      .bind(actor.user.id)
      .first<{ role: string }>();
    expect(row?.role).toBe('member');
  });

  it('drops admin sections when an admin is demoted', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const other = await signedIn(deps, 'admin');
    await env.DB.prepare(
      `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES (?, ?, 0, ?, ?)`,
    )
      .bind('role_extra_platform', 'Extra platform', START, START)
      .run();
    await env.DB.prepare(`INSERT INTO role_sections (role_id, section) VALUES (?, ?)`)
      .bind('role_extra_platform', 'platform.admin')
      .run();
    await env.DB.prepare(
      `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?), (?, ?, ?)`,
    )
      .bind(other.user.id, 'role_extra_platform', START, other.user.id, ROLE_IDS.bidManager, START)
      .run();
    const res = await call(app, 'PATCH', `/api/admin/users/${other.user.id}`, {
      cookie: admin.cookie,
      json: { role: 'member' },
    });
    expect(res.status).toBe(200);
    const sections = await sectionsOf(other.user.id);
    expect(sections).not.toContain('platform.admin');
    expect(sections).not.toContain('access.admin');
    expect(sections).toContain('videos');
    expect(sections).toContain('bid');
  });
});

describe('who may grant a section', () => {
  async function onlyAccess(deps: ReturnType<typeof testDeps>) {
    const actor = await signedIn(deps, 'member');
    await setRoles(actor.user.id, []);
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
    return actor;
  }

  it('refuses an access admin on a path that only begins with the access prefix', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await onlyAccess(deps);
    const extra = await call(app, 'GET', '/api/admin/accessories', { cookie: actor.cookie });
    expect(extra.status).toBe(403);
    const mapping = await call(app, 'GET', '/api/admin/access/mapping', { cookie: actor.cookie });
    expect(mapping.status).toBe(200);
  });

  it('refuses an access admin who edits a role they hold to gain every section', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await onlyAccess(deps);
    const res = await call(app, 'PUT', '/api/admin/access/roles/role_access_only', {
      cookie: actor.cookie,
      json: { sections: [...SECTIONS], reason: 'All of them' },
    });
    expect(res.status).toBe(403);
    const held = await env.DB.prepare(
      `SELECT section FROM role_sections WHERE role_id = 'role_access_only'`,
    ).all<{ section: string }>();
    expect(held.results.map((row) => row.section)).toEqual(['access.admin']);
  });

  it('refuses creating an all-sections role and assigning it to yourself', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const actor = await onlyAccess(deps);
    const created = await call(app, 'POST', '/api/admin/access/roles', {
      cookie: actor.cookie,
      json: { name: 'Everything', reason: 'Mine', sections: [...SECTIONS] },
    });
    expect(created.status).toBe(403);
    const bid = await call(app, 'POST', '/api/admin/access/roles', {
      cookie: actor.cookie,
      json: { name: 'Pipeline only', reason: 'Mine', sections: ['bid'] },
    });
    expect(bid.status).toBe(201);
    const roleId = ((await bid.json()) as { role: { id: string } }).role.id;
    const assigned = await call(app, 'PUT', `/api/admin/access/users/${actor.user.id}/roles`, {
      cookie: actor.cookie,
      json: { roleIds: ['role_access_only', roleId], reason: 'Mine' },
    });
    expect(assigned.status).toBe(403);
  });

  it('lets an actual admin grant a section to someone else, and blocks an access admin from granting platform', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const actor = await onlyAccess(deps);
    const other = await signedIn(deps, 'member');
    const created = await call(app, 'POST', '/api/admin/access/roles', {
      cookie: admin.cookie,
      json: { name: 'Library only', reason: 'For a colleague', sections: ['videos'] },
    });
    expect(created.status).toBe(201);
    const roleId = ((await created.json()) as { role: { id: string } }).role.id;
    const granted = await call(app, 'PUT', `/api/admin/access/users/${other.user.id}/roles`, {
      cookie: admin.cookie,
      json: { roleIds: [ROLE_IDS.manager, roleId], reason: 'Library too' },
    });
    expect(granted.status).toBe(200);
    const platform = await call(app, 'POST', '/api/admin/access/roles', {
      cookie: actor.cookie,
      json: { name: 'Platform too', reason: 'No', sections: ['platform.admin'] },
    });
    expect(platform.status).toBe(403);
  });

  it('never disables the bootstrap admin, and requires access admin to disable an admin-section user', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const { users } = await import('@vision/db');
    const boss = await users.create(deps.db, {
      email: 'admin@mantu.com',
      role: 'admin',
      createdAt: START,
    });
    const admin = await signedIn(deps, 'admin');
    const platform = await signedIn(deps, 'member');
    await setRoles(platform.user.id, []);
    await env.DB.prepare(
      `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES ('role_platform_gate', 'Platform gate', 0, ?, ?)`,
    )
      .bind(START, START)
      .run();
    await env.DB.prepare(
      `INSERT INTO role_sections (role_id, section) VALUES ('role_platform_gate', 'platform.admin')`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, 'role_platform_gate', ?)`,
    )
      .bind(platform.user.id, START)
      .run();
    expect(
      (
        await call(app, 'PATCH', `/api/admin/users/${boss.id}`, {
          cookie: admin.cookie,
          json: { disabled: true },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call(app, 'PATCH', `/api/admin/users/${admin.user.id}`, {
          cookie: platform.cookie,
          json: { disabled: true },
        })
      ).status,
    ).toBe(403);
  });
});

describe('region map save', () => {
  it('rejects an empty map and leaves the previous rows and audit where they were', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const saved = await call(app, 'PUT', '/api/admin/access/mapping', {
      cookie: admin.cookie,
      json: mappingBody,
    });
    expect(saved.status).toBe(200);
    const before = (await saved.json()) as { version: number; directorGroup: string };
    const auditsBefore = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'access.mapping_update'`,
    ).first<{ n: number }>();

    const empty = await call(app, 'PUT', '/api/admin/access/mapping', {
      cookie: admin.cookie,
      json: { directorGroup: '   ', reason: 'Clear the map', entries: [] },
    });
    expect(empty.status).toBe(400);
    const emptyBody = (await empty.json()) as { error: { message: string } };
    expect(emptyBody.error.message).toMatch(/region map/i);

    const collapsed = await call(app, 'PUT', '/api/admin/access/mapping', {
      cookie: admin.cookie,
      json: {
        directorGroup: '',
        reason: 'Only a director sentinel',
        entries: [{ kind: 'team', value: 'directors', region: 'all' }],
      },
    });
    expect(collapsed.status).toBe(400);

    const current = await call(app, 'GET', '/api/admin/access/mapping', { cookie: admin.cookie });
    expect(await current.json()).toMatchObject({
      version: before.version,
      directorGroup: 'directors',
    });
    const invented = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM access_region_map WHERE mapping_version = ?`,
    )
      .bind(before.version + 1)
      .first<{ n: number }>();
    expect(invented?.n).toBe(0);
    const auditsAfter = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'access.mapping_update'`,
    ).first<{ n: number }>();
    expect(auditsAfter?.n).toBe(auditsBefore?.n);

    const directorOnly = await call(app, 'PUT', '/api/admin/access/mapping', {
      cookie: admin.cookie,
      json: { directorGroup: 'directors', reason: 'Keep the group', entries: [] },
    });
    expect(directorOnly.status).toBe(200);
    expect(await directorOnly.json()).toMatchObject({
      version: before.version + 1,
      directorGroup: 'directors',
    });
  });
});

describe('admin section paths', () => {
  async function withSection(deps: ReturnType<typeof testDeps>, roleId: string, section: string) {
    const actor = await signedIn(deps, 'member');
    await setRoles(actor.user.id, []);
    await env.DB.prepare(
      `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES (?, ?, 0, ?, ?)`,
    )
      .bind(roleId, roleId, START, START)
      .run();
    await env.DB.prepare(`INSERT INTO role_sections (role_id, section) VALUES (?, ?)`)
      .bind(roleId, section)
      .run();
    await env.DB.prepare(`INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)`)
      .bind(actor.user.id, roleId, START)
      .run();
    return actor;
  }

  it('matches /api/admin/access as a path segment and not as a prefix of accessibility', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const accessOnly = await withSection(deps, 'role_access_path', 'access.admin');
    const platformOnly = await withSection(deps, 'role_platform_path', 'platform.admin');
    const knowledgeOnly = await withSection(deps, 'role_knowledge_path', 'knowledge');

    expect(
      (await call(app, 'GET', '/api/admin/access/mapping', { cookie: accessOnly.cookie })).status,
    ).toBe(200);
    expect(
      (await call(app, 'GET', '/api/admin/access', { cookie: accessOnly.cookie })).status,
    ).toBe(404);
    expect(
      (await call(app, 'GET', '/api/admin/accessibility', { cookie: accessOnly.cookie })).status,
    ).toBe(403);
    expect(
      (await call(app, 'GET', '/api/admin/accessories', { cookie: accessOnly.cookie })).status,
    ).toBe(403);
    expect(
      (
        await call(app, 'GET', '/api/admin/accessibility?section=access', {
          cookie: accessOnly.cookie,
        })
      ).status,
    ).toBe(403);

    expect(
      (await call(app, 'GET', '/api/admin/accessibility', { cookie: platformOnly.cookie })).status,
    ).toBe(404);
    expect(
      (await call(app, 'GET', '/api/admin/access/mapping', { cookie: platformOnly.cookie })).status,
    ).toBe(403);

    expect(
      (await call(app, 'GET', '/api/admin/knowledge/items', { cookie: knowledgeOnly.cookie }))
        .status,
    ).toBe(200);
    expect(
      (await call(app, 'GET', '/api/admin/knowledgeable', { cookie: knowledgeOnly.cookie })).status,
    ).toBe(403);
  });
});
