import { env } from 'cloudflare:test';
import { ROLE_IDS } from '@vision/core';
import { bidsRepo, createDb, schema } from '@vision/db';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';
import { knowledgeForm } from './knowledge-helpers.js';

const NOW = 1_700_000_000_000;
const OTHER = '01ARZ3NDEKTSV4RRFFQ69G5FB1';

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('DROP TRIGGER IF EXISTS fail_bid_deleted'),
    env.DB.prepare('DELETE FROM bid_shares'),
    env.DB.prepare('DELETE FROM bid_fields'),
    env.DB.prepare('DELETE FROM bids'),
    env.DB.prepare('DELETE FROM audit_log'),
  ]);
});

async function createBid(app: ReturnType<typeof testApp>, cookie: string) {
  const created = await app.request(`${ORIGIN}/api/bids`, {
    method: 'POST',
    headers: { ...csrfHeaders, Cookie: cookie },
    body: knowledgeForm(
      new TextEncoder().encode('Buyer: TEST Harbour\nNeed: A plan\n'),
      'rfp.txt',
      {
        title: 'TEST harbour bid',
        company: 'mantu',
        context: 'Context: The buyer wants the plan in writing.',
      },
    ),
  });
  expect(created.status).toBe(201);
  return ((await created.json()) as { bid: { id: string } }).bid.id;
}

async function counts(id: string) {
  const bid = await env.DB.prepare('SELECT count(*) AS n FROM bids WHERE id = ?')
    .bind(id)
    .first<{ n: number }>();
  const fields = await env.DB.prepare('SELECT count(*) AS n FROM bid_fields WHERE bid_id = ?')
    .bind(id)
    .first<{ n: number }>();
  return { bid: bid?.n ?? 0, fields: fields?.n ?? 0 };
}

describe('bid delete', () => {
  it('removes the bid and its fields in one batch and writes bid.deleted', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const id = await createBid(app, admin.cookie);
    expect((await counts(id)).fields).toBeGreaterThan(0);

    const removed = await call(app, 'DELETE', `/api/bids/${id}`, { cookie: admin.cookie });
    expect(removed.status).toBe(204);
    expect(await counts(id)).toEqual({ bid: 0, fields: 0 });
    expect((await call(app, 'GET', `/api/bids/${id}`, { cookie: admin.cookie })).status).toBe(404);

    const audit = await env.DB.prepare(
      `SELECT action, actor_id, target_id, metadata FROM audit_log WHERE action = 'bid.deleted' AND target_id = ?`,
    )
      .bind(id)
      .first<{ action: string; actor_id: string; target_id: string; metadata: string }>();
    expect(audit?.action).toBe('bid.deleted');
    expect(audit?.actor_id).toBe(admin.user.id);
    expect(audit?.target_id).toBe(id);
    const metadata = JSON.parse(audit?.metadata ?? '{}') as Record<string, unknown>;
    expect(metadata).toEqual({ tenantId: 'local' });
    expect(audit?.metadata ?? '').not.toMatch(/TEST|Harbour|harbour/);
  });

  it('a failed bid.deleted audit rolls the delete back', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const id = await createBid(app, admin.cookie);
    const before = await counts(id);
    await env.DB.exec(
      `CREATE TRIGGER fail_bid_deleted BEFORE INSERT ON audit_log WHEN NEW.action = 'bid.deleted' BEGIN SELECT RAISE(ABORT, 'audit down'); END`,
    );
    const removed = await call(app, 'DELETE', `/api/bids/${id}`, { cookie: admin.cookie });
    expect(removed.status).toBe(500);
    expect(await counts(id)).toEqual(before);
    const audits = await env.DB.prepare(
      `SELECT count(*) AS n FROM audit_log WHERE action = 'bid.deleted'`,
    ).first<{ n: number }>();
    expect(audits?.n).toBe(0);
  });

  it('answers 404 for a missing id and for another tenant, and leaves that row', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const missing = await call(app, 'DELETE', '/api/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV', {
      cookie: admin.cookie,
    });
    expect(missing.status).toBe(404);

    await env.DB.prepare(
      `INSERT INTO bids (
        id, tenant_id, title, company, template_id, template_version, rfp_item_id, rfp_text, context,
        created_by, created_at, updated_at
      ) VALUES (?, 'other', 'TEST other tenant', 'mantu', 'proposal-v1', 1, NULL, '', '', ?, ?, ?)`,
    )
      .bind(OTHER, admin.user.id, NOW, NOW)
      .run();
    await env.DB.prepare(
      `INSERT INTO bid_fields (bid_id, field_id, status, value, reason, owner_section, rule)
       VALUES (?, 'price', 'empty', '', 'Pricing stays empty until Pricing validates it', 'bid.pricing', 'always_validate')`,
    )
      .bind(OTHER)
      .run();

    const removed = await call(app, 'DELETE', `/api/bids/${OTHER}`, { cookie: admin.cookie });
    expect(removed.status).toBe(404);
    const row = await env.DB.prepare('SELECT tenant_id FROM bids WHERE id = ?')
      .bind(OTHER)
      .first<{ tenant_id: string }>();
    expect(row?.tenant_id).toBe('other');
    expect(await counts(OTHER)).toEqual({ bid: 1, fields: 1 });

    const db = createDb(env.DB);
    const [foreign] = await db.select().from(schema.bids).where(eq(schema.bids.id, OTHER));
    await bidsRepo.deleteBid(db, foreign!, {
      actorType: 'user',
      actorId: admin.user.id,
      action: 'bid.deleted',
      targetType: 'bid',
      targetId: OTHER,
      metadata: { tenantId: 'local' },
      at: NOW,
    });
    const kept = await env.DB.prepare('SELECT tenant_id FROM bids WHERE id = ?')
      .bind(OTHER)
      .first<{ tenant_id: string }>();
    expect(kept?.tenant_id).toBe('other');
    expect(await counts(OTHER)).toEqual({ bid: 1, fields: 1 });
  });

  it('refuses a bid holder who lacks an owner section and lets the owner delete', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const id = await createBid(app, admin.cookie);
    const reviewer = await signedIn(deps, 'member');
    await env.DB.prepare('DELETE FROM user_roles WHERE user_id = ?').bind(reviewer.user.id).run();
    await env.DB.prepare(
      'INSERT INTO user_roles (user_id, role_id, granted_by, granted_at) VALUES (?, ?, NULL, ?)',
    )
      .bind(reviewer.user.id, ROLE_IDS.reviewer, NOW)
      .run();

    const refused = await call(app, 'DELETE', `/api/bids/${id}`, { cookie: reviewer.cookie });
    expect(refused.status).toBe(403);
    expect((await counts(id)).bid).toBe(1);
    const none = await env.DB.prepare(
      `SELECT count(*) AS n FROM audit_log WHERE action = 'bid.deleted' AND target_id = ?`,
    )
      .bind(id)
      .first<{ n: number }>();
    expect(none?.n).toBe(0);

    const removed = await call(app, 'DELETE', `/api/bids/${id}`, { cookie: admin.cookie });
    expect(removed.status).toBe(204);
    expect((await counts(id)).bid).toBe(0);
    const audits = await env.DB.prepare(
      `SELECT count(*) AS n FROM audit_log WHERE action = 'bid.deleted' AND target_id = ?`,
    )
      .bind(id)
      .first<{ n: number }>();
    expect(audits?.n).toBe(1);
  });

  it('a second delete of a row that is already gone is not a success', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const id = await createBid(app, admin.cookie);
    const row = await bidsRepo.findBid(deps.db, id);
    expect(row).not.toBeNull();
    const first = await call(app, 'DELETE', `/api/bids/${id}`, { cookie: admin.cookie });
    expect(first.status).toBe(204);
    const again = await bidsRepo.deleteBid(deps.db, row!, {
      actorType: 'user',
      actorId: admin.user.id,
      action: 'bid.deleted',
      targetType: 'bid',
      targetId: id,
      metadata: { tenantId: 'local' },
      at: NOW,
    });
    expect(again).toBe(false);
    const second = await call(app, 'DELETE', `/api/bids/${id}`, { cookie: admin.cookie });
    expect(second.status).toBe(404);
    const audits = await env.DB.prepare(
      `SELECT count(*) AS n FROM audit_log WHERE action = 'bid.deleted' AND target_id = ?`,
    )
      .bind(id)
      .first<{ n: number }>();
    expect(audits?.n).toBe(1);
  });

  it('answers 404 without bid, the same as a missing route', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const id = await createBid(app, admin.cookie);
    const member = await signedIn(deps, 'member');
    expect((await call(app, 'DELETE', `/api/bids/${id}`, { cookie: member.cookie })).status).toBe(
      404,
    );
    expect((await counts(id)).bid).toBe(1);
  });
});
