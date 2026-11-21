import { env } from 'cloudflare:test';
import { ROLE_IDS, registerFillBlock } from '@vision/core';
import { createDb, facts, schema } from '@vision/db';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const NOW = 1_700_000_000_000;
const FUTURE = 1_800_000_000_000;
const OTHER = '01ARZ3NDEKTSV4RRFFQ69G5FB1';

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DROP TRIGGER IF EXISTS fail_fact_deleted'),
    env.DB.prepare('DELETE FROM company_fact_revisions'),
    env.DB.prepare('DELETE FROM company_facts'),
    env.DB.prepare('DELETE FROM audit_log'),
  ]);
});

function factBody(over: Record<string, unknown> = {}) {
  return {
    company: 'mantu',
    kind: 'fact',
    subject: 'TEST legal name',
    value: 'TEST Mantu Group',
    source: 'The legal name is TEST Mantu Group.',
    ownerSection: 'bid.qualify',
    reviewDueAt: FUTURE,
    ...over,
  };
}

async function hold(userId: string, roleId: string) {
  await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(userId).run();
  await env.DB.prepare(
    'INSERT INTO user_roles (user_id, role_id, granted_by, granted_at) VALUES (?, ?, NULL, ?)',
  )
    .bind(userId, roleId, NOW)
    .run();
}

async function createFact(
  app: ReturnType<typeof testApp>,
  cookie: string,
  over: Record<string, unknown> = {},
) {
  const created = await call(app, 'POST', '/api/bids/facts', { cookie, json: factBody(over) });
  expect(created.status).toBe(201);
  return ((await created.json()) as { fact: { id: string } }).fact.id;
}

async function counts(id: string) {
  const fact = await env.DB.prepare('SELECT count(*) AS n FROM company_facts WHERE id = ?')
    .bind(id)
    .first<{ n: number }>();
  const revisions = await env.DB.prepare(
    'SELECT count(*) AS n FROM company_fact_revisions WHERE fact_id = ?',
  )
    .bind(id)
    .first<{ n: number }>();
  return { fact: fact?.n ?? 0, revisions: revisions?.n ?? 0 };
}

describe('company fact delete', () => {
  it('cascade removes revisions when the fact row goes and writes fact.deleted', async () => {
    const fk = await env.DB.prepare('PRAGMA foreign_keys').first<{ foreign_keys: number }>();
    expect(fk?.foreign_keys).toBe(1);

    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const id = await createFact(app, admin.cookie);
    expect(
      (
        await call(app, 'PATCH', `/api/bids/facts/${id}`, {
          cookie: admin.cookie,
          json: {
            value: 'TEST Mantu Group SAS',
            source: 'The legal name is TEST Mantu Group SAS.',
          },
        })
      ).status,
    ).toBe(200);
    expect((await counts(id)).revisions).toBe(1);

    const removed = await call(app, 'DELETE', `/api/bids/facts/${id}`, { cookie: admin.cookie });
    expect(removed.status).toBe(204);
    expect(await counts(id)).toEqual({ fact: 0, revisions: 0 });
    const audit = await env.DB.prepare(
      `SELECT action, target_id FROM audit_log WHERE action = 'fact.deleted' AND target_id = ?`,
    )
      .bind(id)
      .first<{ action: string; target_id: string }>();
    expect(audit).toEqual({ action: 'fact.deleted', target_id: id });
  });

  it('removes the fact and its revisions in one batch and writes fact.deleted', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const id = await createFact(app, admin.cookie);
    const edited = await call(app, 'PATCH', `/api/bids/facts/${id}`, {
      cookie: admin.cookie,
      json: {
        value: 'TEST Mantu Group SAS',
        source: 'The legal name is TEST Mantu Group SAS.',
      },
    });
    expect(edited.status).toBe(200);
    expect((await counts(id)).revisions).toBe(1);

    const removed = await call(app, 'DELETE', `/api/bids/facts/${id}`, { cookie: admin.cookie });
    expect(removed.status).toBe(204);
    expect(await counts(id)).toEqual({ fact: 0, revisions: 0 });

    const again = await call(app, 'GET', `/api/bids/facts/${id}`, { cookie: admin.cookie });
    expect(again.status).toBe(404);
    const list = await call(app, 'GET', '/api/bids/facts', { cookie: admin.cookie });
    const subjects = ((await list.json()) as { facts: { subject: string }[] }).facts.map(
      (row) => row.subject,
    );
    expect(subjects).not.toContain('TEST legal name');
    expect(registerFillBlock(null, NOW)).toBe('missing');

    const audit = await env.DB.prepare(
      `SELECT action, actor_id, target_id, created_at, metadata FROM audit_log WHERE action = 'fact.deleted'`,
    ).first<{
      action: string;
      actor_id: string;
      target_id: string;
      created_at: number;
      metadata: string;
    }>();
    expect(audit?.action).toBe('fact.deleted');
    expect(audit?.actor_id).toBe(admin.user.id);
    expect(audit?.target_id).toBe(id);
    expect(audit?.created_at).toBe(NOW);
    const metadata = JSON.parse(audit?.metadata ?? '{}') as Record<string, unknown>;
    expect(metadata).toEqual({ tenantId: 'local' });
    expect(audit?.metadata ?? '').not.toMatch(/TEST|legal name|Mantu Group/);
  });

  it('a failed fact.deleted audit rolls the delete back', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const id = await createFact(app, admin.cookie);
    expect(
      (
        await call(app, 'PATCH', `/api/bids/facts/${id}`, {
          cookie: admin.cookie,
          json: {
            value: 'TEST Mantu Group SAS',
            source: 'The legal name is TEST Mantu Group SAS.',
          },
        })
      ).status,
    ).toBe(200);

    await env.DB.exec(
      `CREATE TRIGGER fail_fact_deleted BEFORE INSERT ON audit_log WHEN NEW.action = 'fact.deleted' BEGIN SELECT RAISE(ABORT, 'audit down'); END`,
    );
    const removed = await call(app, 'DELETE', `/api/bids/facts/${id}`, { cookie: admin.cookie });
    expect(removed.status).toBe(500);
    expect(await counts(id)).toEqual({ fact: 1, revisions: 1 });
    const audits = await env.DB.prepare(
      `SELECT count(*) AS n FROM audit_log WHERE action = 'fact.deleted'`,
    ).first<{ n: number }>();
    expect(audits?.n).toBe(0);

    await env.DB.exec('DROP TRIGGER IF EXISTS fail_fact_deleted');
    const retried = await call(app, 'DELETE', `/api/bids/facts/${id}`, { cookie: admin.cookie });
    expect(retried.status).toBe(204);
    expect(await counts(id)).toEqual({ fact: 0, revisions: 0 });
  });

  it('refuses a fact that belongs to another tenant and leaves the row', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    await env.DB.prepare(
      `INSERT INTO company_facts (
        id, tenant_id, company, kind, subject, value, source, owner_section,
        verified_at, review_due_at, created_at, created_by, updated_at, updated_by
      ) VALUES (?, 'other', 'mantu', 'fact', 'TEST other tenant', 'TEST other', 'Source TEST other',
        'bid.qualify', NULL, ?, ?, ?, ?, ?)`,
    )
      .bind(OTHER, FUTURE, NOW, admin.user.id, NOW, admin.user.id)
      .run();
    await env.DB.prepare(
      `INSERT INTO company_fact_revisions (id, fact_id, previous_value, changed_by, changed_at)
       VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FB2', ?, 'TEST other', ?, ?)`,
    )
      .bind(OTHER, admin.user.id, NOW)
      .run();

    const removed = await call(app, 'DELETE', `/api/bids/facts/${OTHER}`, { cookie: admin.cookie });
    expect(removed.status).toBe(404);
    const row = await env.DB.prepare('SELECT tenant_id FROM company_facts WHERE id = ?')
      .bind(OTHER)
      .first<{ tenant_id: string }>();
    expect(row?.tenant_id).toBe('other');
    expect((await counts(OTHER)).revisions).toBe(1);

    const db = createDb(env.DB);
    const [foreign] = await db
      .select()
      .from(schema.companyFacts)
      .where(eq(schema.companyFacts.id, OTHER));
    await facts.deleteFact(db, foreign!, {
      actorType: 'user',
      actorId: admin.user.id,
      action: 'fact.deleted',
      targetType: 'company_fact',
      targetId: OTHER,
      metadata: { tenantId: 'local' },
      at: NOW,
    });
    const kept = await env.DB.prepare('SELECT tenant_id FROM company_facts WHERE id = ?')
      .bind(OTHER)
      .first<{ tenant_id: string }>();
    expect(kept?.tenant_id).toBe('other');
    expect((await counts(OTHER)).revisions).toBe(1);
  });

  it('answers 404 for a missing id', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const missing = await call(app, 'DELETE', '/api/bids/facts/01ARZ3NDEKTSV4RRFFQ69G5FAV', {
      cookie: admin.cookie,
    });
    expect(missing.status).toBe(404);
  });

  it('covers every role on the delete route', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const qualify = await createFact(app, admin.cookie, { subject: 'TEST qualify fact' });

    const manager = await signedIn(deps, 'member');
    expect(
      (await call(app, 'DELETE', `/api/bids/facts/${qualify}`, { cookie: manager.cookie })).status,
    ).toBe(404);

    const nobody = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(nobody.user.id).run();
    expect(
      (await call(app, 'DELETE', `/api/bids/facts/${qualify}`, { cookie: nobody.cookie })).status,
    ).toBe(404);

    expect((await call(app, 'DELETE', `/api/bids/facts/${qualify}`)).status).toBe(401);

    const cases: Array<{ role: string; id: string; status: number }> = [
      { role: ROLE_IDS.reviewer, id: qualify, status: 404 },
      { role: ROLE_IDS.bidContributor, id: qualify, status: 404 },
      { role: ROLE_IDS.pricingApprover, id: qualify, status: 404 },
    ];
    for (const item of cases) {
      const person = await signedIn(deps, 'member');
      await hold(person.user.id, item.role);
      expect(
        (await call(app, 'DELETE', `/api/bids/facts/${item.id}`, { cookie: person.cookie })).status,
        item.role,
      ).toBe(item.status);
    }
    expect(await counts(qualify)).toEqual({ fact: 1, revisions: 0 });

    const solution = await createFact(app, admin.cookie, {
      subject: 'TEST solution fact',
      ownerSection: 'bid.solution',
      value: 'delivery lead',
      source: 'TEST Person is a delivery lead.',
    });
    const contributor = await signedIn(deps, 'member');
    await hold(contributor.user.id, ROLE_IDS.bidContributor);
    expect(
      (await call(app, 'DELETE', `/api/bids/facts/${solution}`, { cookie: contributor.cookie }))
        .status,
    ).toBe(204);
    expect((await counts(solution)).fact).toBe(0);

    const pricing = await createFact(app, admin.cookie, {
      subject: 'TEST price fact',
      ownerSection: 'bid.pricing',
      value: 'EUR 0',
      source: 'The TEST day rate is EUR 0.',
    });
    const approver = await signedIn(deps, 'member');
    await hold(approver.user.id, ROLE_IDS.pricingApprover);
    expect(
      (await call(app, 'DELETE', `/api/bids/facts/${pricing}`, { cookie: approver.cookie })).status,
    ).toBe(204);

    const managed = await createFact(app, admin.cookie, { subject: 'TEST manager fact' });
    const bidManager = await signedIn(deps, 'member');
    await hold(bidManager.user.id, ROLE_IDS.bidManager);
    expect(
      (await call(app, 'DELETE', `/api/bids/facts/${managed}`, { cookie: bidManager.cookie }))
        .status,
    ).toBe(204);

    const directed = await createFact(app, admin.cookie, { subject: 'TEST director fact' });
    const director = await signedIn(deps, 'member');
    await hold(director.user.id, ROLE_IDS.director);
    expect(
      (await call(app, 'DELETE', `/api/bids/facts/${directed}`, { cookie: director.cookie }))
        .status,
    ).toBe(204);

    expect(
      (await call(app, 'DELETE', `/api/bids/facts/${qualify}`, { cookie: admin.cookie })).status,
    ).toBe(204);
    expect((await counts(qualify)).fact).toBe(0);
  });
});
