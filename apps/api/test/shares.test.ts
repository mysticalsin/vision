import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  completionRatio,
  CONSENT_POLICY_VERSION,
  createSession,
  MailerDisabledError,
  newId,
  sha256Hex,
  type Mailer,
} from '@vision/core';
import { createDb, notifications, schema, videos } from '@vision/db';
import { call, csrfHeaders, ORIGIN, signedIn, testApp, testConfig, testDeps } from './helpers.js';

const START = 1_700_000_000_000;
const DAY = 86_400_000;
const db = createDb(env.DB);
const clock = { t: START, now: () => clock.t };

beforeEach(async () => {
  clock.t = START;
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'notifications',
      'audit_log',
      'dev_outbox',
      'view_events',
      'view_stats',
      'viewer_sessions',
      'assumption_entries',
      'calculator_opens',
      'champion_briefs',
      'buyer_content_clock',
      'proof_bindings',
      'problem_templates',
      'share_questions',
      'viewers',
      'share_recipients',
      'share_items',
      'shares',
      'video_customers',
      'customers',
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  ]);
});

async function setup(overrides: Parameters<typeof testDeps>[0] = {}) {
  const deps = testDeps({ clock, ...overrides });
  const app = testApp(deps);
  const admin = await signedIn(deps, 'admin');
  const member = await signedIn(deps, 'member');
  const other = await signedIn(deps, 'member');
  return { app, deps, admin, member, other };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function seedVideo(
  ctx: Ctx,
  o: { title?: string; status?: string; durationMs?: number; customers?: string[] } = {},
) {
  const videoId = newId(START);
  const versionId = newId(START);
  const status = o.status ?? 'published';
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: o.title ?? 'Invoice matching',
    sourceKey: `videos/${videoId}/a.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ctx.admin.user.id,
    at: START,
  });
  await env.DB.prepare(
    `UPDATE video_versions SET status = 'ready', poster_key = 'p', duration_ms = ? WHERE id = ?`,
  )
    .bind(o.durationMs ?? 90_000, versionId)
    .run();
  await env.DB.prepare(
    `UPDATE videos SET status = ?, section = 'customers', published_version_id = ?, published_at = ? WHERE id = ?`,
  )
    .bind(status, status === 'processing' ? null : versionId, START, videoId)
    .run();
  for (const name of o.customers ?? []) {
    const customerId = newId(START);
    await db.insert(schema.customers).values({ id: customerId, name, createdAt: START });
    await db.insert(schema.videoCustomers).values({ videoId, customerId });
  }
  return videoId;
}

/** A fresh session cookie for `who` at the current test time (staff sessions idle out after 8 hours). */
async function reSignIn<T extends { user: { id: string } }>(ctx: Ctx, who: T): Promise<T> {
  const { cookieValue } = await createSession(
    { store: ctx.deps.sessionStore, clock, pepper: ctx.deps.config.secrets.sessionPepper },
    who.user.id,
    { ipPrefix: null, userAgent: null },
  );
  return { ...who, cookie: `__Host-vision_session=${cookieValue}` };
}

const create = (ctx: Ctx, as: { cookie: string }, json: Record<string, unknown>) =>
  call(ctx.app, 'POST', '/api/shares', { cookie: as.cookie, json });
const base = { recipients: [], expiry: { kind: 'days', days: 7 }, watermark: true };

function stat(
  shareId: string,
  viewerId: string,
  videoId: string,
  o: { maxPositionMs: number; completed: boolean },
) {
  return {
    shareId,
    viewerId,
    videoId,
    opens: 1,
    plays: 1,
    watchedMs: 0,
    maxPositionMs: o.maxPositionMs,
    completed: o.completed,
    lastAt: START,
  };
}

async function seedViewing(shareId: string, videoId: string) {
  const viewerId = newId(START);
  const second = newId(START);
  await db.insert(schema.viewers).values([
    {
      id: viewerId,
      shareId,
      email: 'jane@client.com',
      domain: 'client.com',
      origin: 'invited',
      firstVerifiedAt: START + 10,
      lastSeenAt: START + 500,
    },
    {
      id: second,
      shareId,
      email: 'bob@other.com',
      domain: 'other.com',
      origin: 'forward',
      firstVerifiedAt: START + 20,
      lastSeenAt: START + 30,
    },
  ]);
  await db.insert(schema.viewStats).values([
    {
      shareId,
      viewerId,
      videoId,
      opens: 2,
      plays: 1,
      watchedMs: 40_000,
      maxPositionMs: 45_000,
      completed: false,
      lastAt: START + 500,
    },
    {
      shareId,
      viewerId: second,
      videoId,
      opens: 1,
      plays: 1,
      watchedMs: 5_000,
      maxPositionMs: 90_000,
      completed: true,
      lastAt: START + 30,
    },
  ]);
  await db.insert(schema.viewEvents).values([
    { id: newId(START + 1), shareId, viewerId, videoId, type: 'open', createdAt: START + 100 },
    { id: newId(START + 2), shareId, viewerId, videoId, type: 'play', createdAt: START + 200 },
  ]);
}

describe('POST /api/shares', () => {
  it('stores a fully public screening and refuses a public link that is also organisation-locked', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const created = await create(ctx, ctx.member, { ...base, videoIds: [v], access: 'public' });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { id: string };
    expect(
      await env.DB.prepare('SELECT access_mode, domain_lock FROM shares WHERE id = ?')
        .bind(body.id)
        .first(),
    ).toEqual({ access_mode: 'public', domain_lock: null });

    const plain = await create(ctx, ctx.member, { ...base, videoIds: [v] });
    expect(plain.status).toBe(201);
    const plainBody = (await plain.json()) as { id: string };
    expect(
      await env.DB.prepare('SELECT access_mode FROM shares WHERE id = ?')
        .bind(plainBody.id)
        .first(),
    ).toEqual({ access_mode: 'email' });

    const locked = await create(ctx, ctx.member, {
      ...base,
      videoIds: [v],
      access: 'public',
      domainLock: ['client.com'],
    });
    expect(locked.status).toBe(400);
  });

  it('allows 30 screenings per hour per user; the 31st is 429 with the shared error shape', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    for (let i = 0; i < 30; i += 1) {
      expect((await create(ctx, ctx.member, { ...base, videoIds: [v] })).status).toBe(201);
    }
    const over = await create(ctx, ctx.member, { ...base, videoIds: [v] });
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).not.toBeNull();
    expect(await over.json()).toMatchObject({ error: { code: 'rate_limited' } });
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM shares').first('n')).toBe(30);

    // Per user: a colleague is unaffected, and the window ends after an hour.
    expect((await create(ctx, ctx.other, { ...base, videoIds: [v] })).status).toBe(201);
    clock.t = START + 3_600_000;
    const later = await reSignIn(ctx, ctx.member);
    expect((await create(ctx, later, { ...base, videoIds: [v] })).status).toBe(201);
  });

  it('counts two addresses as one bucket for the same user, and a second user as another', async () => {
    const ctx = await setup({ config: testConfig({ ENVIRONMENT: 'e2e' }) });
    const v = await seedVideo(ctx);
    const post = (cookie: string, ip: string) =>
      call(ctx.app, 'POST', '/api/shares', {
        cookie,
        json: { ...base, videoIds: [v] },
        headers: { 'CF-Connecting-IP': ip },
      });
    for (let i = 0; i < 30; i += 1) {
      expect((await post(ctx.member.cookie, '203.0.113.10')).status).toBe(201);
    }
    const sameUserOtherIp = await post(ctx.member.cookie, '198.51.100.20');
    expect(sameUserOtherIp.status).toBe(429);
    expect(await sameUserOtherIp.json()).toMatchObject({ error: { code: 'rate_limited' } });
    expect((await post(ctx.other.cookie, '203.0.113.10')).status).toBe(201);
  });

  it('creates a share: url carries the token, only its SHA-256 is stored, expiry is exactly now + 30 days', async () => {
    const ctx = await setup();
    const v1 = await seedVideo(ctx, { title: 'First' });
    const v2 = await seedVideo(ctx, { title: 'Second' });
    const res = await create(ctx, ctx.member, {
      ...base,
      videoIds: [v2, v1],
      expiry: { kind: 'days', days: 30 },
      recipients: ['Jane@Client.com'],
      message: 'Hello',
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; url: string; emailDelivery: string };
    expect(body.emailDelivery).toBe('dev-outbox');
    const origin = ctx.deps.config.appOrigin;
    expect(body.url.startsWith(`${origin}/s/`)).toBe(true);
    const token = body.url.slice(`${origin}/s/`.length);
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const row = await env.DB.prepare('SELECT * FROM shares WHERE id = ?').bind(body.id).first();
    expect(row).toMatchObject({
      token_hash: await sha256Hex(token),
      expires_at: START + 30 * DAY,
      created_by: ctx.member.user.id,
      title: 'Second + 1 more',
      message: 'Hello',
      named_ack_at: null,
    });
    // The token itself is stored nowhere: not in the share row, not in the audit log.
    for (const table of ['shares', 'audit_log', 'share_recipients']) {
      const all = JSON.stringify((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results);
      expect(all).not.toContain(token);
    }
    const items = await env.DB.prepare(
      'SELECT video_id, position FROM share_items WHERE share_id = ? ORDER BY position',
    )
      .bind(body.id)
      .all();
    expect(items.results).toEqual([
      { video_id: v2, position: 0 },
      { video_id: v1, position: 1 },
    ]);
    const recipients = await env.DB.prepare('SELECT email FROM share_recipients').all();
    expect(recipients.results).toEqual([{ email: 'jane@client.com' }]);
    const audit = await env.DB.prepare(
      `SELECT * FROM audit_log WHERE action = 'share.create'`,
    ).all();
    expect(audit.results).toHaveLength(1);
    expect(audit.results[0]).toMatchObject({ actor_id: ctx.member.user.id, target_id: body.id });

    const mail = await env.DB.prepare('SELECT * FROM dev_outbox').all();
    expect(mail.results).toHaveLength(1);
    expect(JSON.stringify(mail.results[0])).toContain(token);
  });

  it('handles never and a custom date, and rejects a past date or one beyond five years', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const never = await create(ctx, ctx.member, {
      ...base,
      videoIds: [v],
      expiry: { kind: 'never' },
    });
    expect(never.status).toBe(201);
    const row = await env.DB.prepare('SELECT expires_at FROM shares').first();
    expect(row).toEqual({ expires_at: null });

    const at = START + 3 * DAY;
    const dated = await create(ctx, ctx.member, {
      ...base,
      videoIds: [v],
      expiry: { kind: 'date', at },
    });
    expect(dated.status).toBe(201);
    expect(
      await env.DB.prepare('SELECT 1 FROM shares WHERE expires_at = ?').bind(at).first(),
    ).not.toBeNull();

    for (const bad of [START, START - DAY, START + 6 * 366 * DAY]) {
      const res = await create(ctx, ctx.member, {
        ...base,
        videoIds: [v],
        expiry: { kind: 'date', at: bad },
      });
      expect(res.status).toBe(400);
    }
  });

  it('only shares published videos: anything else is a 409 listing the ids', async () => {
    const ctx = await setup();
    const ok = await seedVideo(ctx);
    const archived = await seedVideo(ctx, { status: 'archived' });
    const processing = await seedVideo(ctx, { status: 'processing' });
    const missing = newId(START);
    const res = await create(ctx, ctx.member, {
      ...base,
      videoIds: [ok, archived, processing, missing],
    });
    expect(res.status).toBe(409);
    const err = (await res.json()) as { error: { code: string; details: { videoIds: string[] } } };
    expect(err.error.code).toBe('conflict');
    expect(err.error.details.videoIds).toEqual([archived, processing, missing]);
    expect((await env.DB.prepare('SELECT count(*) AS n FROM shares').first())?.n).toBe(0);
  });

  it('named customers: 409 without acknowledgement, 201 with it (named_ack_at and an audit row)', async () => {
    const ctx = await setup();
    const named = await seedVideo(ctx, { title: 'Acme demo', customers: ['Acme', 'Beta'] });
    const plain = await seedVideo(ctx, { title: 'Generic' });

    for (const ack of [undefined, false]) {
      const res = await create(ctx, ctx.member, {
        ...base,
        videoIds: [plain, named],
        ...(ack === undefined ? {} : { acknowledgeNamedCustomers: ack }),
      });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: {
          code: 'conflict',
          message: 'This screening names customers',
          details: { namedCustomers: [{ videoId: named, customers: ['Acme', 'Beta'] }] },
        },
      });
    }
    expect((await env.DB.prepare('SELECT count(*) AS n FROM shares').first())?.n).toBe(0);

    const res = await create(ctx, ctx.member, {
      ...base,
      videoIds: [plain, named],
      acknowledgeNamedCustomers: true,
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = await env.DB.prepare('SELECT named_ack_at FROM shares WHERE id = ?')
      .bind(id)
      .first();
    expect(row).toEqual({ named_ack_at: START });
    const audit = await env.DB.prepare(
      `SELECT * FROM audit_log WHERE action = 'share.named_ack'`,
    ).all();
    expect(audit.results).toHaveLength(1);
    expect(audit.results[0]).toMatchObject({ target_id: id, actor_id: ctx.member.user.id });
  });

  it('dedupes videos and recipients before the limits apply, keeping first-occurrence order', async () => {
    const ctx = await setup();
    const a = await seedVideo(ctx, { title: 'A' });
    const b = await seedVideo(ctx, { title: 'B' });
    const res = await create(ctx, ctx.member, {
      ...base,
      videoIds: [b, a, b, ...Array.from({ length: 30 }, () => a)],
      recipients: [...Array.from({ length: 60 }, () => ' X@Client.com '), 'y@client.com'],
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const items = await env.DB.prepare(
      'SELECT video_id FROM share_items WHERE share_id = ? ORDER BY position',
    )
      .bind(id)
      .all();
    expect(items.results.map((r) => r.video_id)).toEqual([b, a]);
    const rec = await env.DB.prepare('SELECT email FROM share_recipients ORDER BY email').all();
    expect(rec.results.map((r) => r.email)).toEqual(['x@client.com', 'y@client.com']);
  });

  it('uses a given title, trimmed, else the default title', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Invoice matching' });
    await create(ctx, ctx.member, { ...base, videoIds: [v], title: '  Q4 pitch ' });
    await create(ctx, ctx.member, { ...base, videoIds: [v], title: '   ' });
    const titles = await env.DB.prepare('SELECT title FROM shares ORDER BY created_at, id').all();
    expect(titles.results.map((r) => r.title).sort()).toEqual(['Invoice matching', 'Q4 pitch']);
  });

  it('reports emailDelivery none, disabled and failed, and the share exists in every case', async () => {
    const send = (impl: Mailer['send']): Partial<Parameters<typeof testDeps>[0]> => ({
      mailer: { send: impl },
    });
    const cases: [string, Mailer['send'] | null, string[]][] = [
      ['none', null, []],
      [
        'disabled',
        async () => {
          throw new MailerDisabledError();
        },
        ['a@client.com'],
      ],
      [
        'failed',
        async () => {
          throw new Error('smtp down');
        },
        ['a@client.com'],
      ],
    ];
    for (const [expected, impl, recipients] of cases) {
      const ctx = await setup(impl ? send(impl) : {});
      const v = await seedVideo(ctx);
      const before = (await env.DB.prepare('SELECT count(*) AS n FROM shares').first())
        ?.n as number;
      const res = await create(ctx, ctx.member, { ...base, videoIds: [v], recipients });
      expect(res.status).toBe(201);
      expect(((await res.json()) as { emailDelivery: string }).emailDelivery).toBe(expected);
      expect((await env.DB.prepare('SELECT count(*) AS n FROM shares').first())?.n).toBe(
        before + 1,
      );
    }
  });

  it('reports a partial failure with the count invited and the recipients that failed', async () => {
    const ctx = await setup({
      mailer: {
        async send(msg) {
          if (msg.to === 'bad@client.com') throw new Error('mailbox unavailable');
        },
      },
    });
    const v = await seedVideo(ctx);
    const res = await create(ctx, ctx.member, {
      ...base,
      videoIds: [v],
      recipients: ['ok@client.com', 'bad@client.com', 'fine@client.com'],
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      emailDelivery: 'partial',
      invitedCount: 2,
      failedRecipients: ['bad@client.com'],
    });

    const all = await create(ctx, ctx.member, {
      ...base,
      videoIds: [v],
      recipients: ['bad@client.com'],
    });
    expect(await all.json()).toMatchObject({
      emailDelivery: 'failed',
      invitedCount: 0,
      failedRecipients: ['bad@client.com'],
    });
    const ok = await create(ctx, ctx.member, {
      ...base,
      videoIds: [v],
      recipients: ['ok@client.com'],
    });
    expect(await ok.json()).toMatchObject({
      emailDelivery: 'dev-outbox',
      invitedCount: 1,
      failedRecipients: [],
    });
  });

  it('does not log the link when delivery fails', async () => {
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      const ctx = await setup({
        mailer: {
          async send(msg) {
            throw new Error(`failed for ${msg.to} with ${msg.text}`);
          },
        },
      });
      const v = await seedVideo(ctx);
      const res = await create(ctx, ctx.member, {
        ...base,
        videoIds: [v],
        recipients: ['a@client.com'],
      });
      const { url } = (await res.json()) as { url: string };
      const token = url.split('/s/')[1] ?? 'missing';
      expect(logged.length).toBeGreaterThan(0);
      expect(JSON.stringify(logged)).not.toContain(token);
      expect(JSON.stringify(logged)).not.toContain('a@client.com');
    } finally {
      console.error = original;
    }
  });

  it('requires a session and a valid body', async () => {
    const ctx = await setup();
    expect((await call(ctx.app, 'POST', '/api/shares', { json: base })).status).toBe(401);
    expect((await create(ctx, ctx.member, { ...base, videoIds: [] })).status).toBe(400);
  });
});

describe('GET /api/shares', () => {
  it('lists own shares by default with derived status and counts; all needs admin', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const mine = (await (await create(ctx, ctx.member, { ...base, videoIds: [v, v] })).json()) as {
      id: string;
    };
    clock.t += 1;
    const theirs = (await (await create(ctx, ctx.other, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    await seedViewing(mine.id, v);

    const res = await call(ctx.app, 'GET', '/api/shares', { cookie: ctx.member.cookie });
    const list = (await res.json()) as {
      items: Record<string, unknown>[];
      nextCursor: string | null;
    };
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toEqual({
      id: mine.id,
      title: 'Invoice matching',
      createdBy: { id: ctx.member.user.id, name: ctx.member.user.name ?? ctx.member.user.email },
      createdAt: START,
      expiresAt: START + 7 * DAY,
      revokedAt: null,
      flaggedAt: null,
      status: 'active',
      itemCount: 1,
      viewerCount: 2,
      opens: 3,
      plays: 2,
    });
    expect(JSON.stringify(list)).not.toContain('token');

    expect(
      (await call(ctx.app, 'GET', '/api/shares?scope=all', { cookie: ctx.member.cookie })).status,
    ).toBe(403);
    const all = (await (
      await call(ctx.app, 'GET', '/api/shares?scope=all', { cookie: ctx.admin.cookie })
    ).json()) as {
      items: { id: string }[];
    };
    expect(all.items.map((i) => i.id)).toEqual([theirs.id, mine.id]);
  });

  it('filters by derived status, with the expiry boundary at now >= expires_at', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const mk = async (expiry: Record<string, unknown>) => {
      clock.t += 1;
      return (
        (await (await create(ctx, ctx.member, { ...base, videoIds: [v], expiry })).json()) as {
          id: string;
        }
      ).id;
    };
    const active = await mk({ kind: 'never' });
    const boundary = await mk({ kind: 'days', days: 7 });
    const revoked = await mk({ kind: 'days', days: 15 });
    await call(ctx.app, 'POST', `/api/shares/${revoked}/revoke`, { cookie: ctx.member.cookie });

    const ids = async (status: string) =>
      (
        (await (
          await call(ctx.app, 'GET', `/api/shares?status=${status}`, { cookie: ctx.member.cookie })
        ).json()) as {
          items: { id: string }[];
        }
      ).items.map((i) => i.id);

    const created = (
      await env.DB.prepare('SELECT expires_at FROM shares WHERE id = ?').bind(boundary).first()
    )?.expires_at as number;
    clock.t = created - 1;
    ctx.member = await reSignIn(ctx, ctx.member);
    expect(await ids('active')).toContain(boundary);
    expect(await ids('expired')).not.toContain(boundary);
    clock.t = created;
    ctx.member = await reSignIn(ctx, ctx.member);
    expect(await ids('active')).not.toContain(boundary);
    expect(await ids('expired')).toEqual([boundary]);
    expect(await ids('revoked')).toEqual([revoked]);
    expect(await ids('active')).toEqual([active]);
  });

  it('pages with a cursor', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const made: string[] = [];
    for (let i = 0; i < 3; i++) {
      clock.t += 1;
      made.push(
        (
          (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
            id: string;
          }
        ).id,
      );
    }
    const page1 = (await (
      await call(ctx.app, 'GET', '/api/shares?limit=2', { cookie: ctx.member.cookie })
    ).json()) as {
      items: { id: string }[];
      nextCursor: string;
    };
    expect(page1.items.map((i) => i.id)).toEqual([made[2], made[1]]);
    const page2 = (await (
      await call(ctx.app, 'GET', `/api/shares?limit=2&cursor=${page1.nextCursor}`, {
        cookie: ctx.member.cookie,
      })
    ).json()) as { items: { id: string }[]; nextCursor: string | null };
    expect(page2.items.map((i) => i.id)).toEqual([made[0]]);
    expect(page2.nextCursor).toBeNull();
  });
});

describe('GET /api/shares/:id', () => {
  it('keeps a viewer who declined tracking on the detail and out of the count', async () => {
    const ctx = await setup();
    const videoId = await seedVideo(ctx, { title: 'Demo', durationMs: 90_000 });
    const { id } = (await (
      await create(ctx, ctx.member, { ...base, videoIds: [videoId], title: 'Declined only' })
    ).json()) as { id: string };
    const viewerId = newId(START);
    await db.insert(schema.viewers).values({
      id: viewerId,
      shareId: id,
      email: 'viewer5@client.com',
      domain: 'client.com',
      origin: 'invited',
      firstVerifiedAt: START + 10,
      lastSeenAt: START + 20,
    });
    await db.insert(schema.viewerConsents).values({
      id: newId(START + 11),
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      decidedAt: START + 11,
    });

    const res = await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      viewers: {
        email: string;
        opens: number | null;
        plays: number | null;
        watchedMs: number | null;
        completionByVideo: unknown;
      }[];
      totals: { viewers: number; opens: number; plays: number };
      timeline: unknown[];
    };
    expect(body.totals.viewers).toBe(0);
    expect(body.totals.opens).toBe(0);
    expect(body.totals.plays).toBe(0);
    expect(body.timeline).toEqual([]);
    expect(body.viewers).toEqual([
      expect.objectContaining({
        email: 'viewer5@client.com',
        origin: 'invited',
        opens: null,
        plays: null,
        watchedMs: null,
        completionByVideo: null,
      }),
    ]);
  });

  it('returns items, viewers with completion, totals and timeline, and never the token hash', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { title: 'Demo', durationMs: 90_000 });
    const gone = await seedVideo(ctx, { title: 'Old' });
    const { id } = (await (
      await create(ctx, ctx.member, { ...base, videoIds: [v, gone] })
    ).json()) as {
      id: string;
    };
    await seedViewing(id, v);
    await env.DB.prepare(`UPDATE videos SET status = 'archived' WHERE id = ?`).bind(gone).run();

    const res = await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain('token');
    const body = JSON.parse(text) as Record<string, unknown>;
    expect(body.share).toMatchObject({
      id,
      title: 'Demo + 1 more',
      status: 'active',
      createdBy: { id: ctx.member.user.id },
      expiresAt: START + 7 * DAY,
      watermark: true,
    });
    expect(body.items).toEqual([
      { videoId: v, title: 'Demo', posterUrl: `/api/videos/${v}/poster`, status: 'available' },
      { videoId: gone, title: 'Old', posterUrl: null, status: 'unavailable' },
    ]);
    expect(body.videoCompletion).toEqual([
      { videoId: v, average: 0.75, started: 2 },
      { videoId: gone, average: null, started: 0 },
    ]);
    expect(body.viewers).toEqual([
      {
        email: 'jane@client.com',
        origin: 'invited',
        id: expect.any(String),
        opens: 2,
        plays: 1,
        watchedMs: 40_000,
        completionByVideo: { [v]: 0.5 },
        firstSeen: START + 10,
        lastSeen: START + 500,
      },
      {
        email: 'bob@other.com',
        origin: 'forward',
        id: expect.any(String),
        opens: 1,
        plays: 1,
        watchedMs: 5_000,
        completionByVideo: { [v]: 1 },
        firstSeen: START + 20,
        lastSeen: START + 30,
      },
    ]);
    expect(body.viewersTruncated).toBe(false);
    expect(body.totals).toEqual({
      opens: 3,
      plays: 2,
      watchedMs: 45_000,
      viewers: 2,
      forwards: 1,
      averageCompletion: 0.75,
    });
    expect(body.timeline).toEqual([
      { email: 'jane@client.com', type: 'play', videoId: v, at: START + 200 },
      { email: 'jane@client.com', type: 'open', videoId: v, at: START + 100 },
    ]);
  });

  it('caps the viewers at 500 (most recently seen first) while totals still cover everyone', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { id } = (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    const N = 520;
    const rows = Array.from({ length: N }, (_, i) => ({
      id: newId(START + i),
      shareId: id,
      email: `viewer${i}@client.com`,
      domain: 'client.com',
      origin: (i % 2 === 0 ? 'invited' : 'forward') as 'invited' | 'forward',
      firstVerifiedAt: START + i,
      lastSeenAt: START + i,
    }));
    for (let i = 0; i < N; i += 10) {
      await db.insert(schema.viewers).values(rows.slice(i, i + 10));
      await db.insert(schema.viewStats).values(
        rows.slice(i, i + 10).map((r) => ({
          shareId: id,
          viewerId: r.id,
          videoId: v,
          opens: 1,
          plays: 2,
          watchedMs: 1000,
          maxPositionMs: 45_000,
          completed: false,
          lastAt: START,
        })),
      );
    }
    const res = await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie });
    const body = (await res.json()) as {
      viewers: { email: string; opens: number; completionByVideo: Record<string, number> }[];
      viewersTruncated: boolean;
      totals: Record<string, number>;
      videoCompletion: { videoId: string; average: number | null; started: number }[];
    };
    expect(body.viewers).toHaveLength(500);
    expect(body.viewersTruncated).toBe(true);
    expect(body.viewers[0]?.email).toBe(`viewer${N - 1}@client.com`);
    expect(body.viewers[499]?.email).toBe('viewer20@client.com');
    expect(body.viewers[0]).toMatchObject({ opens: 1, completionByVideo: { [v]: 0.5 } });
    expect(body.totals).toEqual({
      opens: N,
      plays: 2 * N,
      watchedMs: 1000 * N,
      viewers: N,
      forwards: N / 2,
      averageCompletion: 0.5,
    });
    expect(body.videoCompletion).toEqual([{ videoId: v, average: 0.5, started: N }]);
  });

  it('completion covers viewers the 500 cap hides, and clamps like the per-viewer ratio', async () => {
    const ctx = await setup();
    const a = await seedVideo(ctx, { title: 'Demo', durationMs: 90_000 });
    const b = await seedVideo(ctx, { title: 'Zero', durationMs: 0 });
    const { id } = (await (
      await create(ctx, ctx.member, { ...base, videoIds: [a, b] })
    ).json()) as { id: string };

    const ratios = await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie });
    const empty = (await ratios.json()) as {
      totals: { averageCompletion: number | null };
      videoCompletion: { videoId: string; average: number | null; started: number }[];
    };
    expect(empty.totals.averageCompletion).toBeNull();
    expect(empty.videoCompletion).toEqual([
      { videoId: a, average: null, started: 0 },
      { videoId: b, average: null, started: 0 },
    ]);

    const [v0, v1, v2] = [0, 1, 2].map((i) => newId(START + i));
    if (!v0 || !v1 || !v2) throw new Error('viewer ids');
    const ratioViewers = [v0, v1, v2];
    await db.insert(schema.viewers).values(
      ratioViewers.map((viewerId, i) => ({
        id: viewerId,
        shareId: id,
        email: `ratio${i}@client.com`,
        domain: 'client.com',
        origin: 'invited' as const,
        firstVerifiedAt: START + i,
        lastSeenAt: START + i,
      })),
    );
    await db.insert(schema.viewStats).values([
      // 45s of a 90s video.
      stat(id, v0, a, { maxPositionMs: 45_000, completed: false }),
      // Past the end: clamped to 1, same as completionRatio.
      stat(id, v1, a, { maxPositionMs: 200_000, completed: false }),
      // Completed wins over a position of 0.
      stat(id, v2, a, { maxPositionMs: 0, completed: true }),
      // No positive duration, so an unfinished row is 0.
      stat(id, v0, b, { maxPositionMs: 5_000, completed: false }),
      stat(id, v1, b, { maxPositionMs: 0, completed: true }),
    ]);

    const mixed = (await (
      await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie })
    ).json()) as {
      totals: { averageCompletion: number };
      videoCompletion: { videoId: string; average: number | null; started: number }[];
    };
    expect(mixed.totals.averageCompletion).toBeCloseTo(3.5 / 5);
    expect(mixed.videoCompletion[0]).toMatchObject({ videoId: a, started: 3 });
    expect(mixed.videoCompletion[0]?.average).toBeCloseTo(2.5 / 3);
    expect(mixed.videoCompletion[1]).toEqual({ videoId: b, average: 0.5, started: 2 });

    const N = 520;
    const hidden = 20;
    const people = Array.from({ length: N }, (_, i) => ({
      id: newId(START + 100 + i),
      shareId: id,
      email: `cap${i}@client.com`,
      domain: 'client.com',
      origin: 'invited' as const,
      firstVerifiedAt: START + 100 + i,
      lastSeenAt: START + 100 + i,
    }));
    for (let i = 0; i < N; i += 10) {
      await db.insert(schema.viewers).values(people.slice(i, i + 10));
      await db.insert(schema.viewStats).values(
        people.slice(i, i + 10).map((r, offset) =>
          stat(id, r.id, a, {
            // The oldest 20 are the ones the page drops. They finished; the rest are halfway.
            maxPositionMs: i + offset < hidden ? 0 : 45_000,
            completed: i + offset < hidden,
          }),
        ),
      );
    }
    const capped = (await (
      await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie })
    ).json()) as {
      viewers: { email: string }[];
      viewersTruncated: boolean;
      totals: { viewers: number; averageCompletion: number };
      videoCompletion: { videoId: string; average: number | null; started: number }[];
    };
    expect(capped.viewersTruncated).toBe(true);
    expect(capped.viewers).toHaveLength(500);
    expect(capped.viewers.some((viewer) => viewer.email.startsWith('cap'))).toBe(true);
    expect(capped.viewers.some((viewer) => viewer.email === 'cap0@client.com')).toBe(false);
    // The page keeps the 500 most recently seen (cap20..cap519, all halfway). The three ratio
    // viewers and cap0..cap19 are older, so a mean of the shown rows is exactly 0.5.
    const full = (3.5 + hidden + (N - hidden) * 0.5) / (5 + N);
    expect(capped.totals.viewers).toBe(3 + N);
    expect(capped.totals.averageCompletion).toBeCloseTo(full);
    expect(capped.totals.averageCompletion).not.toBeCloseTo(0.5);
    expect(capped.videoCompletion[0]?.started).toBe(3 + N);
    expect(capped.videoCompletion[0]?.average).toBeCloseTo(
      (2.5 + hidden + (N - hidden) * 0.5) / (3 + N),
    );
  });

  it('keeps totals identical at 500 viewers and includes the one viewer past that cap', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { durationMs: 90_000 });
    const { id } = (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    const halfway = completionRatio(45_000, 90_000, false);
    const insert = async (count: number) => {
      const rows = Array.from({ length: count }, (_, i) => ({
        id: newId(START + i),
        shareId: id,
        email: `viewer${i}@example.com`,
        domain: 'example.com',
        origin: 'invited' as const,
        firstVerifiedAt: START + i,
        lastSeenAt: START + i,
      }));
      for (let i = 0; i < count; i += 10) {
        await db.insert(schema.viewers).values(rows.slice(i, i + 10));
        await db.insert(schema.viewStats).values(
          rows.slice(i, i + 10).map((r, offset) => ({
            ...stat(id, r.id, v, {
              maxPositionMs: i + offset === 0 && count > 500 ? 0 : 45_000,
              completed: i + offset === 0 && count > 500,
            }),
            watchedMs: 1_000,
          })),
        );
      }
    };

    await insert(500);
    const atCap = (await (
      await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie })
    ).json()) as {
      viewers: { email: string }[];
      viewersTruncated: boolean;
      totals: {
        viewers: number;
        opens: number;
        plays: number;
        watchedMs: number;
        averageCompletion: number;
      };
    };
    expect(atCap.viewersTruncated).toBe(false);
    expect(atCap.viewers).toHaveLength(500);
    expect(atCap.totals.viewers).toBe(500);
    expect(atCap.totals.opens).toBe(500);
    expect(atCap.totals.plays).toBe(500);
    expect(atCap.totals.watchedMs).toBe(500_000);
    expect(atCap.totals.averageCompletion).toBeCloseTo(halfway);

    await env.DB.prepare('DELETE FROM view_stats WHERE share_id = ?').bind(id).run();
    await env.DB.prepare('DELETE FROM viewers WHERE share_id = ?').bind(id).run();
    await insert(501);
    const past = (await (
      await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie })
    ).json()) as {
      viewers: { email: string; completionByVideo: Record<string, number> }[];
      viewersTruncated: boolean;
      totals: { viewers: number; watchedMs: number; averageCompletion: number };
      videoCompletion: { average: number | null; started: number }[];
    };
    const finished = completionRatio(0, 90_000, true);
    const expected = (finished + 500 * halfway) / 501;
    expect(past.viewersTruncated).toBe(true);
    expect(past.viewers).toHaveLength(500);
    expect(past.viewers.some((viewer) => viewer.email === 'viewer0@example.com')).toBe(false);
    expect(past.viewers[0]?.completionByVideo[v]).toBeCloseTo(halfway);
    expect(past.totals.viewers).toBe(501);
    expect(past.totals.watchedMs).toBe(501_000);
    expect(past.totals.averageCompletion).toBeCloseTo(expected, 6);
    expect(past.totals.averageCompletion).not.toBe(halfway);
    expect(past.videoCompletion[0]).toMatchObject({ started: 501 });
    expect(past.videoCompletion[0]?.average).toBeCloseTo(expected);
  });

  it('uses the same completion ratio when the published duration is missing', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx, { durationMs: 90_000 });
    await env.DB.prepare('UPDATE video_versions SET duration_ms = NULL WHERE duration_ms = ?')
      .bind(90_000)
      .run();
    const { id } = (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    const [openId, doneId] = [newId(START), newId(START + 1)];
    if (!openId || !doneId) throw new Error('viewer ids');
    await db.insert(schema.viewers).values([
      {
        id: openId,
        shareId: id,
        email: 'open@example.com',
        domain: 'example.com',
        origin: 'invited',
        firstVerifiedAt: START,
        lastSeenAt: START + 2,
      },
      {
        id: doneId,
        shareId: id,
        email: 'done@example.com',
        domain: 'example.com',
        origin: 'invited',
        firstVerifiedAt: START + 1,
        lastSeenAt: START + 1,
      },
    ]);
    await db.insert(schema.viewStats).values([
      { ...stat(id, openId, v, { maxPositionMs: 50_000, completed: false }), watchedMs: 4_000 },
      { ...stat(id, doneId, v, { maxPositionMs: 0, completed: true }), watchedMs: 1_000 },
    ]);
    const openRatio = completionRatio(50_000, null, false);
    const doneRatio = completionRatio(0, null, true);
    const body = (await (
      await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie })
    ).json()) as {
      viewers: { email: string; watchedMs: number; completionByVideo: Record<string, number> }[];
      totals: { opens: number; plays: number; watchedMs: number; averageCompletion: number };
      videoCompletion: { average: number | null; started: number }[];
    };
    const openViewer = body.viewers.find((viewer) => viewer.email === 'open@example.com');
    const doneViewer = body.viewers.find((viewer) => viewer.email === 'done@example.com');
    expect(openRatio).toBe(0);
    expect(doneRatio).toBe(1);
    expect(openViewer?.completionByVideo[v]).toBe(openRatio);
    expect(doneViewer?.completionByVideo[v]).toBe(doneRatio);
    expect(openViewer?.watchedMs).toBe(4_000);
    expect(doneViewer?.watchedMs).toBe(1_000);
    expect(body.totals.opens).toBe(2);
    expect(body.totals.plays).toBe(2);
    expect(body.totals.watchedMs).toBe(5_000);
    expect(body.totals.averageCompletion).toBe((openRatio + doneRatio) / 2);
    expect(body.videoCompletion[0]).toEqual({
      videoId: v,
      average: (openRatio + doneRatio) / 2,
      started: 2,
    });
  });

  it('is 404 for another member and for an unknown id, but open to an admin', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { id } = (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    expect(
      (await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.other.cookie })).status,
    ).toBe(404);
    expect(
      (await call(ctx.app, 'GET', `/api/shares/${newId(START)}`, { cookie: ctx.member.cookie }))
        .status,
    ).toBe(404);
    expect(
      (await call(ctx.app, 'GET', '/api/shares/nope', { cookie: ctx.member.cookie })).status,
    ).toBe(404);
    expect(
      (await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.admin.cookie })).status,
    ).toBe(200);
    expect((await call(ctx.app, 'GET', `/api/shares/${id}`)).status).toBe(401);
  });

  it('shows the share as expired exactly at its expiry', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { id } = (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    const status = async () =>
      (
        (await (
          await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie })
        ).json()) as {
          share: { status: string };
        }
      ).share.status;
    clock.t = START + 7 * DAY - 1;
    ctx.member = await reSignIn(ctx, ctx.member);
    expect(await status()).toBe('active');
    clock.t = START + 7 * DAY;
    ctx.member = await reSignIn(ctx, ctx.member);
    expect(await status()).toBe('expired');
  });
});

describe('PATCH /api/shares/:id and revoke', () => {
  it('extends an active share and an expired one, with an audit row each', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { id } = (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    const patch = (expiry: unknown, as = ctx.member) =>
      call(ctx.app, 'PATCH', `/api/shares/${id}`, { cookie: as.cookie, json: { expiry } });

    let res = await patch({ kind: 'days', days: 30 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id, expiresAt: START + 30 * DAY, status: 'active' });

    clock.t = START + 40 * DAY;
    ctx.member = await reSignIn(ctx, ctx.member);
    expect(
      (
        (await (
          await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie })
        ).json()) as {
          share: { status: string };
        }
      ).share.status,
    ).toBe('expired');
    res = await patch({ kind: 'days', days: 15 });
    expect(await res.json()).toEqual({ id, expiresAt: clock.t + 15 * DAY, status: 'active' });

    expect((await patch({ kind: 'date', at: clock.t })).status).toBe(400);
    expect((await patch({ kind: 'date', at: clock.t + 6 * 366 * DAY })).status).toBe(400);
    expect((await patch({ kind: 'weeks' })).status).toBe(400);
    expect((await patch({ kind: 'never' })).status).toBe(200);
    expect(
      (await env.DB.prepare('SELECT expires_at FROM shares WHERE id = ?').bind(id).first())
        ?.expires_at,
    ).toBeNull();

    const audit = await env.DB.prepare(
      `SELECT * FROM audit_log WHERE action = 'share.extend'`,
    ).all();
    expect(audit.results).toHaveLength(3);
  });

  it('refuses to extend a revoked share', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { id } = (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    await call(ctx.app, 'POST', `/api/shares/${id}/revoke`, { cookie: ctx.member.cookie });
    const res = await call(ctx.app, 'PATCH', `/api/shares/${id}`, {
      cookie: ctx.member.cookie,
      json: { expiry: { kind: 'never' } },
    });
    expect(res.status).toBe(409);
    expect(
      (await env.DB.prepare('SELECT expires_at FROM shares WHERE id = ?').bind(id).first())
        ?.expires_at,
    ).toBe(START + 7 * DAY);
    expect(
      (
        await env.DB.prepare(
          `SELECT count(*) AS n FROM audit_log WHERE action = 'share.extend'`,
        ).first()
      )?.n,
    ).toBe(0);
  });

  it('makes an organisation-locked screening public, then requires email again', async () => {
    const ctx = await setup();
    const videoId = await seedVideo(ctx);
    const created = await create(ctx, ctx.member, {
      ...base,
      videoIds: [videoId],
      domainLock: ['client.com'],
    });
    expect(created.status).toBe(201);
    const { id, url } = (await created.json()) as { id: string; url: string };
    const token = url.split('/s/')[1] ?? '';
    const reel = () => ctx.app.request(`${ORIGIN}/api/public/s/${token}/reel`);
    expect((await reel()).status).toBe(401);

    const opened = await call(ctx.app, 'PATCH', `/api/shares/${id}`, {
      cookie: ctx.member.cookie,
      json: { access: 'public' },
    });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toEqual({ id, accessMode: 'public', domainLock: null });
    expect(
      await env.DB.prepare('SELECT access_mode, domain_lock FROM shares WHERE id = ?')
        .bind(id)
        .first(),
    ).toEqual({ access_mode: 'public', domain_lock: null });
    expect((await reel()).status).toBe(200);

    const versionId = (
      await env.DB.prepare('SELECT published_version_id AS id FROM videos WHERE id = ?')
        .bind(videoId)
        .first<{ id: string }>()
    )?.id;
    const prefix = `videos/${videoId}/versions/${versionId}/hls/`;
    await env.DB.prepare('UPDATE video_versions SET hls_prefix = ? WHERE id = ?')
      .bind(prefix, versionId)
      .run();
    await env.BUCKET.put(
      `${prefix}master.m3u8`,
      '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720\n720p/index.m3u8\n',
    );
    const grantRes = await ctx.app.request(
      `${ORIGIN}/api/public/s/${token}/videos/${videoId}/playback-grant`,
      { method: 'POST', headers: csrfHeaders },
    );
    expect(grantRes.status).toBe(200);
    const { grant } = (await grantRes.json()) as { grant: string };
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/master.m3u8`)).status).toBe(200);

    const closed = await call(ctx.app, 'PATCH', `/api/shares/${id}`, {
      cookie: ctx.member.cookie,
      json: { access: 'email' },
    });
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({ id, accessMode: 'email', domainLock: null });
    expect((await reel()).status).toBe(401);
    expect((await ctx.app.request(`${ORIGIN}/api/play/${grant}/master.m3u8`)).status).toBe(403);
    expect(
      (
        await env.DB.prepare(
          `SELECT count(*) AS n FROM audit_log WHERE action = 'share.access'`,
        ).first<{ n: number }>()
      )?.n,
    ).toBe(2);

    await call(ctx.app, 'POST', `/api/shares/${id}/revoke`, { cookie: ctx.member.cookie });
    expect(
      (
        await call(ctx.app, 'PATCH', `/api/shares/${id}`, {
          cookie: ctx.member.cookie,
          json: { access: 'public' },
        })
      ).status,
    ).toBe(409);
  });

  it('revoke is idempotent: the first revoked_at and a single audit row stay', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { id } = (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    const revoke = () =>
      call(ctx.app, 'POST', `/api/shares/${id}/revoke`, { cookie: ctx.member.cookie });

    clock.t = START + 1000;
    const first = await revoke();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ id, revokedAt: START + 1000 });
    clock.t = START + 9000;
    const second = await revoke();
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ id, revokedAt: START + 1000 });
    expect(
      (await env.DB.prepare('SELECT revoked_at FROM shares WHERE id = ?').bind(id).first())
        ?.revoked_at,
    ).toBe(START + 1000);
    expect(
      (
        await env.DB.prepare(
          `SELECT count(*) AS n FROM audit_log WHERE action = 'share.revoke'`,
        ).first()
      )?.n,
    ).toBe(1);
    const status = (
      (await (
        await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie })
      ).json()) as {
        share: { status: string };
      }
    ).share.status;
    expect(status).toBe('revoked');
  });

  it('members change only their own shares (404 otherwise), admins any', async () => {
    const ctx = await setup();
    const v = await seedVideo(ctx);
    const { id } = (await (await create(ctx, ctx.member, { ...base, videoIds: [v] })).json()) as {
      id: string;
    };
    const json = { expiry: { kind: 'never' } };
    expect(
      (await call(ctx.app, 'POST', `/api/shares/${id}/revoke`, { cookie: ctx.other.cookie }))
        .status,
    ).toBe(404);
    expect(
      (await call(ctx.app, 'PATCH', `/api/shares/${id}`, { cookie: ctx.other.cookie, json }))
        .status,
    ).toBe(404);
    expect(
      (await env.DB.prepare('SELECT revoked_at FROM shares WHERE id = ?').bind(id).first())
        ?.revoked_at,
    ).toBeNull();
    expect(
      (await call(ctx.app, 'PATCH', `/api/shares/${id}`, { cookie: ctx.admin.cookie, json }))
        .status,
    ).toBe(200);
    expect(
      (await call(ctx.app, 'POST', `/api/shares/${id}/revoke`, { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(200);
    const audit = await env.DB.prepare(
      `SELECT actor_id FROM audit_log WHERE action = 'share.revoke'`,
    ).first();
    expect(audit).toEqual({ actor_id: ctx.admin.user.id });
  });
});

describe('notifications', () => {
  async function seed(ctx: Ctx) {
    const insert = await notifications.insertOnce(db, [
      { userId: ctx.member.user.id, kind: 'share.opened', payload: { shareId: 'a' }, at: START },
      {
        userId: ctx.member.user.id,
        kind: 'share.opened',
        payload: { shareId: 'b' },
        at: START + 1,
      },
      { userId: ctx.other.user.id, kind: 'share.opened', payload: { shareId: 'c' }, at: START + 2 },
    ]);
    await db.batch(insert as [(typeof insert)[number], ...(typeof insert)[number][]]);
  }
  const list = async (ctx: Ctx, as: { cookie: string }, qs = '') =>
    (await (
      await call(ctx.app, 'GET', `/api/notifications${qs}`, { cookie: as.cookie })
    ).json()) as {
      items: { id: string; payload: { shareId: string }; readAt: number | null }[];
      nextCursor: string | null;
    };

  it("lists only the caller's own, newest first, optionally unread only, with paging", async () => {
    const ctx = await setup();
    await seed(ctx);
    const mine = await list(ctx, ctx.member);
    expect(mine.items.map((n) => n.payload.shareId)).toEqual(['b', 'a']);
    expect((await list(ctx, ctx.other)).items.map((n) => n.payload.shareId)).toEqual(['c']);

    const first = mine.items[0];
    expect(
      (
        await call(ctx.app, 'POST', `/api/notifications/${first?.id}/read`, {
          cookie: ctx.member.cookie,
        })
      ).status,
    ).toBe(200);
    expect((await list(ctx, ctx.member, '?unread=1')).items.map((n) => n.payload.shareId)).toEqual([
      'a',
    ]);
    expect((await list(ctx, ctx.member)).items).toHaveLength(2);

    const page1 = await list(ctx, ctx.member, '?limit=1');
    expect(page1.items).toHaveLength(1);
    const page2 = await list(ctx, ctx.member, `?limit=1&cursor=${page1.nextCursor}`);
    expect(page2.items.map((n) => n.payload.shareId)).toEqual(['a']);
    expect(page2.nextCursor).toBeNull();
  });

  it("marks read once (first read time kept) and answers 404 for another user's or an unknown one", async () => {
    const ctx = await setup();
    await seed(ctx);
    const target = (await list(ctx, ctx.member)).items[0];
    const read = () =>
      call(ctx.app, 'POST', `/api/notifications/${target?.id}/read`, { cookie: ctx.member.cookie });
    clock.t = START + 100;
    expect(await (await read()).json()).toEqual({ id: target?.id, readAt: START + 100 });
    clock.t = START + 200;
    expect(await (await read()).json()).toEqual({ id: target?.id, readAt: START + 100 });

    const foreign = (await list(ctx, ctx.other)).items[0];
    const res = await call(ctx.app, 'POST', `/api/notifications/${foreign?.id}/read`, {
      cookie: ctx.member.cookie,
    });
    expect(res.status).toBe(404);
    expect((await list(ctx, ctx.other, '?unread=1')).items).toHaveLength(1);
    expect(
      (
        await call(ctx.app, 'POST', `/api/notifications/${newId(START)}/read`, {
          cookie: ctx.member.cookie,
        })
      ).status,
    ).toBe(404);
    expect((await call(ctx.app, 'GET', '/api/notifications')).status).toBe(401);
  });
});

describe('GET /api/shares/:id/link', () => {
  async function made(ctx: Ctx, as = ctx.member) {
    const v = await seedVideo(ctx);
    const res = await create(ctx, as, { ...base, videoIds: [v] });
    return (await res.json()) as { id: string; url: string };
  }
  const link = (ctx: Ctx, id: string, as: { cookie: string }) =>
    call(ctx.app, 'GET', `/api/shares/${id}/link`, { cookie: as.cookie });

  it('gives the creator the same link, uncached, and audits the view by share id', async () => {
    const ctx = await setup();
    const { id, url } = await made(ctx);
    const res = await link(ctx, id, ctx.member);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ url });
    const rows = await env.DB.prepare(
      `SELECT actor_id, target_type, target_id, metadata FROM audit_log WHERE action = 'share.link_view'`,
    ).all();
    expect(rows.results).toEqual([
      { actor_id: ctx.member.user.id, target_type: 'share', target_id: id, metadata: null },
    ]);
  });

  it('lets an admin see any link, and other members get a plain 404 with no audit row', async () => {
    const ctx = await setup();
    const { id, url } = await made(ctx);
    expect(await (await link(ctx, id, ctx.admin)).json()).toEqual({ url });
    const refused = await link(ctx, id, ctx.other);
    expect(refused.status).toBe(404);
    expect(await refused.text()).not.toContain('/s/');
    expect(
      (
        await env.DB.prepare(
          `SELECT count(*) AS n FROM audit_log WHERE action = 'share.link_view'`,
        ).first()
      )?.n,
    ).toBe(1);
    expect((await call(ctx.app, 'GET', `/api/shares/${id}/link`)).status).toBe(401);
  });

  it('answers 410 for a revoked screening, still 200 for an expired one', async () => {
    const ctx = await setup();
    const { id } = await made(ctx);
    clock.t = START + 8 * DAY;
    const member = await reSignIn(ctx, ctx.member);
    expect((await link(ctx, id, member)).status).toBe(200);
    await call(ctx.app, 'POST', `/api/shares/${id}/revoke`, { cookie: member.cookie });
    expect((await link(ctx, id, member)).status).toBe(410);
  });

  it('answers 404 link_unavailable for a screening created before links were kept', async () => {
    const ctx = await setup();
    const { id } = await made(ctx);
    await env.DB.prepare('UPDATE shares SET token_enc = NULL WHERE id = ?').bind(id).run();
    const res = await link(ctx, id, ctx.member);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'link_unavailable' } });
  });

  it('stores only ciphertext: the token is nowhere in the row, the audit log or the console', async () => {
    const ctx = await setup();
    const logs: string[] = [];
    const spies = (['log', 'info', 'warn', 'error'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.join(' '))),
    );
    try {
      const { id, url } = await made(ctx);
      const token = url.split('/s/')[1] ?? '';
      await link(ctx, id, ctx.member);
      const row = await env.DB.prepare('SELECT token_hash, token_enc FROM shares WHERE id = ?')
        .bind(id)
        .first<{ token_hash: string; token_enc: string }>();
      expect(row?.token_enc).toMatch(/^[\w-]{16}\.[\w-]+$/);
      expect(row?.token_enc).not.toContain(token);
      expect(row?.token_hash).toBe(await sha256Hex(token));
      const audit = await env.DB.prepare('SELECT * FROM audit_log').all();
      expect(JSON.stringify(audit.results)).not.toContain(token);
      expect(logs.join('\n')).not.toContain(token);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });
});

describe('GET /api/shares/delivery', () => {
  it('reports the mailer the invitation form should describe', async () => {
    const ctx = await setup({ config: testConfig({ MAILER: 'disabled' }) });
    const res = await call(ctx.app, 'GET', '/api/shares/delivery', { cookie: ctx.member.cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mailer: 'disabled' });
  });
});
