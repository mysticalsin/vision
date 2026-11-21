import { env } from 'cloudflare:test';
import { ROLE_IDS } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const NOW = 1_700_000_000_000;
const PAST = 1_600_000_000_000;
const FUTURE = 1_800_000_000_000;

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM company_fact_revisions'),
    env.DB.prepare('DELETE FROM company_facts'),
    env.DB.prepare('DELETE FROM audit_log'),
    env.DB.prepare(
      `DELETE FROM user_roles WHERE role_id IN ('role_fact_pricing', 'role_fact_solution', 'role_fact_pricing_edit')`,
    ),
    env.DB.prepare(
      `DELETE FROM role_sections WHERE role_id IN ('role_fact_pricing', 'role_fact_solution', 'role_fact_pricing_edit')`,
    ),
    env.DB.prepare(
      `DELETE FROM roles WHERE id IN ('role_fact_pricing', 'role_fact_solution', 'role_fact_pricing_edit')`,
    ),
  ]);
});

async function plant(id: string, name: string, sections: readonly string[]) {
  await env.DB.prepare(
    `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES (?, ?, 0, ?, ?)`,
  )
    .bind(id, name, NOW, NOW)
    .run();
  for (const section of sections) {
    await env.DB.prepare(`INSERT INTO role_sections (role_id, section) VALUES (?, ?)`)
      .bind(id, section)
      .run();
  }
}

async function hold(userId: string, roleId: string) {
  await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(userId).run();
  await env.DB.prepare('INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, ?, ?)')
    .bind(userId, roleId, NOW)
    .run();
  await env.DB.prepare(`UPDATE users SET role = 'member' WHERE id = ?`).bind(userId).run();
}

function factBody(over: Record<string, unknown> = {}) {
  return {
    company: 'mantu',
    kind: 'fact',
    subject: 'legal_name',
    value: 'TEST Mantu Group',
    source: 'The legal name is TEST Mantu Group.',
    ownerSection: 'bid.qualify',
    reviewDueAt: FUTURE,
    ...over,
  };
}

describe('company facts register', () => {
  it('is absent without bid and refuses a value that is not in the source', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const member = await signedIn(deps, 'member');
    expect((await call(app, 'GET', '/api/bids/facts', { cookie: member.cookie })).status).toBe(404);

    const admin = await signedIn(deps, 'admin');
    const bad = await call(app, 'POST', '/api/bids/facts', {
      cookie: admin.cookie,
      json: factBody({ value: 'TEST Other' }),
    });
    expect(bad.status).toBe(400);
    const message = ((await bad.json()) as { error: { message: string } }).error.message;
    expect(message).toBe('The value is not in the source');
    expect(message).not.toContain('TEST Other');
    const count = await env.DB.prepare('SELECT count(*) AS n FROM company_facts').first<{
      n: number;
    }>();
    expect(count?.n).toBe(0);
  });

  it('refuses reviewDueAt 9e15 with 400 and writes no row', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const distant = await call(app, 'POST', '/api/bids/facts', {
      cookie: admin.cookie,
      json: factBody({ reviewDueAt: 9e15 }),
    });
    expect(distant.status).toBe(400);
    const distantBody = (await distant.json()) as { error: { message: string; code: string } };
    expect(distantBody.error.code).toBe('validation');
    expect(distantBody.error.message).toBe(
      'A review date must be after 1970-01-01T00:00:00.000Z and no later than 9999-12-31',
    );
    const stillEmpty = await env.DB.prepare('SELECT count(*) AS n FROM company_facts').first<{
      n: number;
    }>();
    expect(stillEmpty?.n).toBe(0);
  });

  it('refuses reviewDueAt 0 with 400 and writes no row', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const epoch = await call(app, 'POST', '/api/bids/facts', {
      cookie: admin.cookie,
      json: factBody({ reviewDueAt: 0 }),
    });
    expect(epoch.status).toBe(400);
    const body = (await epoch.json()) as { error: { message: string; code: string } };
    expect(body.error.code).toBe('validation');
    expect(body.error.message).toBe(
      'A review date must be after 1970-01-01T00:00:00.000Z and no later than 9999-12-31',
    );
    const stillEmpty = await env.DB.prepare('SELECT count(*) AS n FROM company_facts').first<{
      n: number;
    }>();
    expect(stillEmpty?.n).toBe(0);
  });

  it('stores a fact, a rate card and a skill, and lists an overdue fact only for its owner', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const pricing = await signedIn(deps, 'member');
    const solution = await signedIn(deps, 'member');
    await plant('role_fact_pricing', 'Pricing only', ['bid', 'bid.pricing']);
    await plant('role_fact_solution', 'Solution only', ['bid', 'bid.solution']);
    await hold(pricing.user.id, 'role_fact_pricing');
    await hold(solution.user.id, 'role_fact_solution');

    const created = await call(app, 'POST', '/api/bids/facts', {
      cookie: admin.cookie,
      json: factBody(),
    });
    expect(created.status).toBe(201);
    const fact = ((await created.json()) as { fact: { id: string; verifiedAt: number | null } })
      .fact;
    expect(fact.verifiedAt).toBeNull();

    expect(
      (
        await call(app, 'POST', '/api/bids/facts', {
          cookie: pricing.cookie,
          json: factBody({
            company: 'amaris',
            kind: 'rate_card',
            subject: 'TEST consultant day',
            value: 'EUR 0',
            source: 'The TEST consultant day rate is EUR 0.',
            ownerSection: 'bid.pricing',
            reviewDueAt: PAST,
          }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call(app, 'POST', '/api/bids/facts', {
          cookie: solution.cookie,
          json: factBody({
            kind: 'skill',
            subject: 'TEST Person',
            value: 'delivery lead',
            source: 'TEST Person is a delivery lead.',
            ownerSection: 'bid.solution',
            reviewDueAt: FUTURE,
          }),
        })
      ).status,
    ).toBe(201);

    const refused = await call(app, 'POST', '/api/bids/facts', {
      cookie: pricing.cookie,
      json: factBody({ subject: 'overview', ownerSection: 'bid.solution' }),
    });
    expect(refused.status).toBe(403);

    const pricingOverdue = await call(app, 'GET', '/api/bids/facts/overdue', {
      cookie: pricing.cookie,
    });
    expect(pricingOverdue.status).toBe(200);
    const pricingFacts = ((await pricingOverdue.json()) as { facts: { subject: string }[] }).facts;
    expect(pricingFacts.map((item) => item.subject)).toEqual(['TEST consultant day']);

    const solutionOverdue = await call(app, 'GET', '/api/bids/facts/overdue', {
      cookie: solution.cookie,
    });
    expect(((await solutionOverdue.json()) as { facts: unknown[] }).facts).toEqual([]);

    const adminOverdue = await call(app, 'GET', '/api/bids/facts/overdue', {
      cookie: admin.cookie,
    });
    expect(
      ((await adminOverdue.json()) as { facts: { subject: string }[] }).facts.map(
        (item) => item.subject,
      ),
    ).toContain('TEST consultant day');
  });

  it('keeps the previous value and who changed it, and the audit row omits the value', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const created = await call(app, 'POST', '/api/bids/facts', {
      cookie: admin.cookie,
      json: factBody(),
    });
    const id = ((await created.json()) as { fact: { id: string } }).fact.id;

    const edited = await call(app, 'PATCH', `/api/bids/facts/${id}`, {
      cookie: admin.cookie,
      json: {
        value: 'TEST Mantu Group SAS',
        source: 'The legal name is TEST Mantu Group SAS.',
      },
    });
    expect(edited.status).toBe(200);
    expect(
      ((await edited.json()) as { fact: { verifiedAt: number | null } }).fact.verifiedAt,
    ).toBeNull();

    const detail = await call(app, 'GET', `/api/bids/facts/${id}`, { cookie: admin.cookie });
    expect(detail.status).toBe(200);
    const body = (await detail.json()) as {
      revisions: { previousValue: string; changedBy: { email: string } }[];
    };
    expect(body.revisions[0]?.previousValue).toBe('TEST Mantu Group');
    expect(body.revisions[0]?.changedBy.email).toBe(admin.user.email);

    const audit = await env.DB.prepare(
      `SELECT metadata FROM audit_log WHERE action = 'fact.update' AND target_id = ?`,
    )
      .bind(id)
      .first<{ metadata: string }>();
    expect(audit?.metadata ?? '').not.toContain('TEST Mantu Group');
    expect(audit?.metadata ?? '').not.toContain('legal name');

    const pricing = await signedIn(deps, 'member');
    await plant('role_fact_pricing_edit', 'Pricing edit', ['bid', 'bid.pricing']);
    await hold(pricing.user.id, 'role_fact_pricing_edit');
    expect(
      (
        await call(app, 'PATCH', `/api/bids/facts/${id}`, {
          cookie: pricing.cookie,
          json: { reviewDueAt: PAST },
        })
      ).status,
    ).toBe(404);
  });

  it('stores the same subject in another section and still refuses a duplicate in one section', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const qualify = await call(app, 'POST', '/api/bids/facts', {
      cookie: admin.cookie,
      json: factBody({ subject: 'TEST shared claim' }),
    });
    expect(qualify.status).toBe(201);
    const hidden = ((await qualify.json()) as { fact: { id: string; value: string } }).fact;

    const solution = await signedIn(deps, 'member');
    await plant('role_fact_solution', 'Solution only', ['bid', 'bid.solution']);
    await hold(solution.user.id, 'role_fact_solution');
    const created = await call(app, 'POST', '/api/bids/facts', {
      cookie: solution.cookie,
      json: factBody({
        subject: 'TEST shared claim',
        value: 'TEST Solution Group',
        source: 'The name is TEST Solution Group.',
        ownerSection: 'bid.solution',
      }),
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as {
      fact: { id: string; ownerSection: string; value: string };
    };
    expect(body.fact.ownerSection).toBe('bid.solution');
    expect(body.fact.value).toBe('TEST Solution Group');
    expect(JSON.stringify(body)).not.toContain(hidden.id);
    expect(JSON.stringify(body)).not.toContain(hidden.value);
    const kept = await env.DB.prepare('SELECT value, owner_section FROM company_facts WHERE id = ?')
      .bind(hidden.id)
      .first<{ value: string; owner_section: string }>();
    expect(kept).toEqual({ value: hidden.value, owner_section: 'bid.qualify' });

    const duplicate = await call(app, 'POST', '/api/bids/facts', {
      cookie: solution.cookie,
      json: factBody({
        subject: 'TEST shared claim',
        value: 'TEST Solution Group',
        source: 'The name is TEST Solution Group.',
        ownerSection: 'bid.solution',
      }),
    });
    expect(duplicate.status).toBe(409);
    expect(((await duplicate.json()) as { error: { message: string } }).error.message).toBe(
      'That fact already exists',
    );
  });

  it('uses one 404 body for a hidden fact, another tenant, and a missing id', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const created = await call(app, 'POST', '/api/bids/facts', {
      cookie: admin.cookie,
      json: factBody({ subject: 'TEST hidden fact' }),
    });
    expect(created.status).toBe(201);
    const hidden = ((await created.json()) as { fact: { id: string } }).fact.id;
    const foreign = '01ARZ3NDEKTSV4RRFFQ69G5FB1';
    const missing = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    await env.DB.prepare(
      `INSERT INTO company_facts (
        id, tenant_id, company, kind, subject, value, source, owner_section,
        verified_at, review_due_at, created_at, created_by, updated_at, updated_by
      ) VALUES (?, 'other', 'mantu', 'fact', 'TEST other tenant', 'TEST other', 'Source TEST other',
        'bid.qualify', NULL, ?, ?, ?, ?, ?)`,
    )
      .bind(foreign, FUTURE, NOW, admin.user.id, NOW, admin.user.id)
      .run();

    const reviewer = await signedIn(deps, 'member');
    await hold(reviewer.user.id, ROLE_IDS.reviewer);
    const snapshot = await env.DB.prepare(
      'SELECT value, owner_section FROM company_facts WHERE id = ?',
    )
      .bind(hidden)
      .first<{ value: string; owner_section: string }>();
    const auditsBefore = await env.DB.prepare(
      'SELECT count(*) AS n FROM audit_log WHERE target_id IN (?, ?, ?)',
    )
      .bind(hidden, foreign, missing)
      .first<{ n: number }>();

    const notFound = JSON.stringify({ error: { code: 'not_found', message: 'Not found' } });
    const probes = [
      { name: 'GET', method: 'GET', path: (id: string) => `/api/bids/facts/${id}` },
      {
        name: 'PATCH',
        method: 'PATCH',
        path: (id: string) => `/api/bids/facts/${id}`,
        json: { reviewDueAt: FUTURE },
      },
      { name: 'DELETE', method: 'DELETE', path: (id: string) => `/api/bids/facts/${id}` },
      { name: 'verify', method: 'POST', path: (id: string) => `/api/bids/facts/${id}/verify` },
    ];
    for (const probe of probes) {
      const seen = [];
      for (const id of [hidden, foreign, missing]) {
        const res = await call(app, probe.method, probe.path(id), {
          cookie: reviewer.cookie,
          json: 'json' in probe ? probe.json : undefined,
        });
        seen.push({ status: res.status, body: await res.text() });
      }
      expect(seen[0], probe.name).toEqual(seen[1]);
      expect(seen[1], probe.name).toEqual(seen[2]);
      expect(seen[0], probe.name).toEqual({ status: 404, body: notFound });
    }

    expect(
      await env.DB.prepare('SELECT value, owner_section FROM company_facts WHERE id = ?')
        .bind(hidden)
        .first(),
    ).toEqual(snapshot);
    expect(
      (
        await env.DB.prepare('SELECT tenant_id FROM company_facts WHERE id = ?')
          .bind(foreign)
          .first<{ tenant_id: string }>()
      )?.tenant_id,
    ).toBe('other');
    expect(
      (
        await env.DB.prepare('SELECT count(*) AS n FROM audit_log WHERE target_id IN (?, ?, ?)')
          .bind(hidden, foreign, missing)
          .first<{ n: number }>()
      )?.n,
    ).toBe(auditsBefore?.n);
  });
});
