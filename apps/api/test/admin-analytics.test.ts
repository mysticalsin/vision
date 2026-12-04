import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { CONSENT_POLICY_VERSION, newId } from '@vision/core';
import { createDb, videos } from '@vision/db';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;
const db = createDb(env.DB);

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'audit_log',
      'view_events',
      'view_stats',
      'viewer_consents',
      'assumption_entries',
      'calculator_opens',
      'champion_briefs',
      'buyer_content_clock',
      'proof_bindings',
      'problem_templates',
      'share_questions',
      'viewers',
      'share_items',
      'shares',
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  ]);
});

async function setup() {
  const deps = testDeps();
  const app = testApp(deps);
  const admin = await signedIn(deps, 'admin');
  const member = await signedIn(deps, 'member');
  return { app, admin, member };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

async function video(ctx: Ctx, title: string) {
  const videoId = newId(NOW);
  const versionId = newId(NOW);
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title,
    sourceKey: `videos/${videoId}/source.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy: ctx.admin.user.id,
    at: NOW,
  });
  await env.DB.prepare(`UPDATE videos SET status = 'published' WHERE id = ?`).bind(videoId).run();
  return videoId;
}

async function share(by: string, title: string, videoIds: string[], at: number) {
  const id = newId(at);
  await env.DB.prepare(
    `INSERT INTO shares (id, token_hash, created_by, title, created_at) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, `hash-${id}`, by, title, at)
    .run();
  for (const [i, videoId] of videoIds.entries()) {
    await env.DB.prepare(`INSERT INTO share_items (share_id, video_id, position) VALUES (?, ?, ?)`)
      .bind(id, videoId, i)
      .run();
  }
  return id;
}

async function viewer(shareId: string, email: string, origin: 'invited' | 'forward', at: number) {
  const id = newId(at);
  await env.DB.prepare(
    `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, shareId, email, email.split('@')[1], origin, at, at)
    .run();
  return id;
}

async function event(
  shareId: string,
  viewerId: string,
  videoId: string,
  type: string,
  watchedMs: number,
  at: number,
) {
  await env.DB.prepare(
    `INSERT INTO view_events (id, share_id, viewer_id, video_id, type, position_ms, watched_ms, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
  )
    .bind(newId(at), shareId, viewerId, videoId, type, watchedMs, at)
    .run();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper
const json = (res: Response) => res.json() as Promise<Record<string, any>>;

/** What analytics shows when a staff member has no display name. Never the email. */
const unnamedMember = (userId: string) => `Unnamed member ${userId.slice(-8)}`;

describe('GET /api/admin/analytics', () => {
  it('is admin only', async () => {
    const ctx = await setup();
    expect((await call(ctx.app, 'GET', '/api/admin/analytics')).status).toBe(401);
    expect(
      (await call(ctx.app, 'GET', '/api/admin/analytics', { cookie: ctx.member.cookie })).status,
    ).toBe(403);
  });

  it('rejects a period other than 30, 90 or 365 days', async () => {
    const ctx = await setup();
    const res = await call(ctx.app, 'GET', '/api/admin/analytics?days=7', {
      cookie: ctx.admin.cookie,
    });
    expect(res.status).toBe(400);
  });

  it('is empty on a fresh database', async () => {
    const ctx = await setup();
    const res = await call(ctx.app, 'GET', '/api/admin/analytics', { cookie: ctx.admin.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = await json(res);
    expect(body.days).toBe(30);
    expect(body.since).toBe(NOW - 30 * DAY);
    expect(body.now).toBe(NOW);
    expect(body.totals).toEqual({
      publishedVideos: 0,
      screeningsCreated: 0,
      activeScreenings: 0,
      viewers: 0,
      opens: 0,
      plays: 0,
      watchedMs: 0,
      forwards: 0,
    });
    expect(body.topByPlays).toEqual([]);
    expect(body.recentForwards).toEqual([]);
  });

  it('totals the period, ranks videos and sharers, and lists forwards by domain only', async () => {
    const ctx = await setup();
    const a = await video(ctx, 'Alpha');
    const b = await video(ctx, 'Beta');
    const recent = NOW - 2 * DAY;
    const old = NOW - 60 * DAY;

    const s1 = await share(ctx.admin.user.id, 'For Acme', [a, b], recent);
    const s2 = await share(ctx.member.user.id, 'For Globex', [a], recent + 1000);
    const s3 = await share(ctx.member.user.id, 'Old one', [b], old);

    const v1 = await viewer(s1, 'ann@acme.com', 'invited', recent);
    const v2 = await viewer(s1, 'bob@elsewhere.org', 'forward', recent + 5000);
    const v3 = await viewer(s3, 'cy@old.com', 'forward', old);

    await event(s1, v1, a, 'open', 0, recent);
    await event(s1, v1, a, 'play', 0, recent);
    await event(s1, v1, a, 'progress', 30_000, recent);
    await event(s1, v2, a, 'open', 0, recent + 5000);
    await event(s1, v2, a, 'play', 0, recent + 5000);
    await event(s1, v2, b, 'play', 0, recent + 6000);
    await event(s1, v2, b, 'progress', 10_000, recent + 6000);
    await event(s3, v3, b, 'play', 90_000, old);
    void s2;

    const res = await call(ctx.app, 'GET', '/api/admin/analytics?days=30', {
      cookie: ctx.admin.cookie,
    });
    const body = await json(res);
    expect(body.totals).toEqual({
      publishedVideos: 2,
      screeningsCreated: 2,
      activeScreenings: 3,
      viewers: 2,
      opens: 2,
      plays: 3,
      watchedMs: 40_000,
      forwards: 1,
    });
    expect(body.topByPlays).toEqual([
      { videoId: a, title: 'Alpha', plays: 2, watchedMs: 30_000 },
      { videoId: b, title: 'Beta', plays: 1, watchedMs: 10_000 },
    ]);
    expect(body.topByShares[0]).toEqual({ videoId: a, title: 'Alpha', shares: 2 });
    expect(body.topByShares[1]).toEqual({ videoId: b, title: 'Beta', shares: 1 });
    // One screening each: a tie, ordered by user id, so compare without the order.
    expect(body.topSharers).toHaveLength(2);
    expect(body.topSharers).toEqual(
      expect.arrayContaining([
        { userId: ctx.admin.user.id, name: unnamedMember(ctx.admin.user.id), screenings: 1 },
        { userId: ctx.member.user.id, name: unnamedMember(ctx.member.user.id), screenings: 1 },
      ]),
    );
    expect(JSON.stringify(body)).not.toContain(ctx.admin.user.email);
    expect(JSON.stringify(body)).not.toContain(ctx.member.user.email);
    expect(body.recentForwards).toEqual([
      {
        viewerId: expect.any(String),
        domain: 'elsewhere.org',
        shareId: s1,
        shareTitle: 'For Acme',
        at: recent + 5000,
      },
    ]);
    expect(JSON.stringify(body)).not.toContain('bob@');
    expect(JSON.stringify(body)).not.toContain('ann@');

    const wide = await json(
      await call(ctx.app, 'GET', '/api/admin/analytics?days=365', { cookie: ctx.admin.cookie }),
    );
    expect(wide.since).toBe(NOW - 365 * DAY);
    expect(wide.now).toBe(NOW);
    expect(wide.totals.screeningsCreated).toBe(3);
    expect(wide.totals.forwards).toBe(2);
    expect(wide.totals.plays).toBe(4);
  });

  it('leaves a denied or withdrawn forward out of the count and the recent list', async () => {
    const ctx = await setup();
    const a = await video(ctx, 'Alpha');
    const recent = NOW - DAY;
    const shareId = await share(ctx.admin.user.id, 'For Acme', [a], recent);
    await viewer(shareId, 'kept@elsewhere.org', 'forward', recent);
    const denied = await viewer(shareId, 'no@secret.example', 'forward', recent + 1000);
    const withdrawn = await viewer(shareId, 'later@secret.example', 'forward', recent + 2000);
    await env.DB.prepare(
      `INSERT INTO viewer_consents (id, viewer_id, analytics, policy_version, decided_at)
       VALUES (?, ?, 0, ?, ?)`,
    )
      .bind(newId(recent + 1000), denied, CONSENT_POLICY_VERSION, recent + 1000)
      .run();
    await env.DB.prepare(
      `INSERT INTO viewer_consents (id, viewer_id, analytics, policy_version, decided_at)
       VALUES (?, ?, 1, ?, ?), (?, ?, 0, ?, ?)`,
    )
      .bind(
        newId(recent + 2000),
        withdrawn,
        CONSENT_POLICY_VERSION,
        recent + 2000,
        newId(recent + 3000),
        withdrawn,
        CONSENT_POLICY_VERSION,
        recent + 3000,
      )
      .run();

    const body = await json(
      await call(ctx.app, 'GET', '/api/admin/analytics?days=30', { cookie: ctx.admin.cookie }),
    );
    expect(body.totals.forwards).toBe(1);
    expect(body.recentForwards).toEqual([
      expect.objectContaining({ domain: 'elsewhere.org', shareId }),
    ]);
    expect(JSON.stringify(body)).not.toContain('secret.example');
  });

  it('counts the returned window from since to now, both ends included', async () => {
    const ctx = await setup();
    const a = await video(ctx, 'Alpha');
    // One screening, forwarded viewer, open and play (1 s watched) at each moment.
    const at = async (when: number) => {
      const s = await share(ctx.admin.user.id, `At ${when}`, [a], when);
      const v = await viewer(s, `p${when}@acme.com`, 'forward', when);
      await event(s, v, a, 'open', 0, when);
      await event(s, v, a, 'play', 1000, when);
    };
    for (const days of [30, 90, 365]) {
      await at(NOW - days * DAY);
      await at(NOW - days * DAY - 1);
    }
    await at(NOW);
    await at(NOW + 1);

    // Inside: every since at or after the period's since, and NOW. Outside: NOW + 1, and anything before since.
    for (const [days, inside] of [
      [30, 2],
      [90, 4],
      [365, 6],
    ] as const) {
      const body = await json(
        await call(ctx.app, 'GET', `/api/admin/analytics?days=${days}`, {
          cookie: ctx.admin.cookie,
        }),
      );
      expect(body.since).toBe(NOW - days * DAY);
      expect(body.now).toBe(NOW);
      expect(body.totals, `${days} days`).toEqual({
        publishedVideos: 1,
        screeningsCreated: inside,
        // A snapshot at the request, not the window.
        activeScreenings: 8,
        viewers: inside,
        opens: inside,
        plays: inside,
        watchedMs: inside * 1000,
        forwards: inside,
      });
      expect(body.topByPlays).toEqual([
        { videoId: a, title: 'Alpha', plays: inside, watchedMs: inside * 1000 },
      ]);
      expect(body.topByShares).toEqual([{ videoId: a, title: 'Alpha', shares: inside }]);
      expect(body.topSharers).toEqual([
        { userId: ctx.admin.user.id, name: unnamedMember(ctx.admin.user.id), screenings: inside },
      ]);
      expect(JSON.stringify(body)).not.toContain(ctx.admin.user.email);
      const forwarded = (body.recentForwards as { at: number }[]).map((f) => f.at);
      expect(forwarded).toHaveLength(inside);
      expect(Math.max(...forwarded)).toBe(NOW);
      expect(Math.min(...forwarded)).toBe(NOW - days * DAY);
    }
  });
});

describe('GET /api/admin/audit filters', () => {
  async function entry(actorId: string | null, action: string, at: number) {
    await env.DB.prepare(
      `INSERT INTO audit_log (id, actor_type, actor_id, action, created_at) VALUES (?, 'user', ?, ?, ?)`,
    )
      .bind(newId(at), actorId, action, at)
      .run();
  }

  it('filters by action group, actor and time, and names the actor', async () => {
    const ctx = await setup();
    await entry(ctx.admin.user.id, 'share.create', NOW);
    await entry(ctx.admin.user.id, 'share.revoke', NOW + 1000);
    await entry(ctx.member.user.id, 'share.create', NOW + 2000);
    await entry(ctx.admin.user.id, 'settings.update', NOW + 3000);
    await entry(ctx.admin.user.id, 'ignored_org.create', NOW + 4000);
    await entry(ctx.admin.user.id, 'ignoredXorg.x', NOW + 5000);
    const get = async (query: string) =>
      (
        await json(
          await call(ctx.app, 'GET', `/api/admin/audit?${query}`, { cookie: ctx.admin.cookie }),
        )
      ).items as { action: string; actorName: string | null }[];

    expect((await get('prefix=share.')).map((i) => i.action)).toEqual(
      ['share.create', 'share.revoke', 'share.create'].reverse(),
    );
    // `_` is a literal: the decoy `ignoredXorg.x` is not an `ignored_org.` entry.
    expect((await get('prefix=ignored_org.')).map((i) => i.action)).toEqual(['ignored_org.create']);
    expect(await get(`actorId=${ctx.member.user.id}`)).toHaveLength(1);
    expect((await get(`actorId=${ctx.member.user.id}`))[0]?.actorName).toBe(ctx.member.user.email);
    expect((await get(`from=${NOW + 1000}&to=${NOW + 3000}`)).map((i) => i.action)).toEqual([
      'settings.update',
      'share.create',
      'share.revoke',
    ]);
    expect(await get('prefix=share.&actorId=' + ctx.admin.user.id)).toHaveLength(2);
    expect(
      (await call(ctx.app, 'GET', '/api/admin/audit?prefix=share%25', { cookie: ctx.admin.cookie }))
        .status,
    ).toBe(400);
  });
});

describe('GET /api/shares?scope=all&createdBy=', () => {
  it('limits the organisation list to one creator', async () => {
    const ctx = await setup();
    const a = await video(ctx, 'Alpha');
    await share(ctx.admin.user.id, 'Admin share', [a], NOW);
    await share(ctx.member.user.id, 'Member share', [a], NOW + 1);
    const list = async (query: string) =>
      (await json(await call(ctx.app, 'GET', `/api/shares?${query}`, { cookie: ctx.admin.cookie })))
        .items as { title: string }[];
    expect(await list('scope=all')).toHaveLength(2);
    expect((await list(`scope=all&createdBy=${ctx.member.user.id}`)).map((s) => s.title)).toEqual([
      'Member share',
    ]);
    // A member's own list ignores the filter: they cannot read anyone else's.
    const mine = await json(
      await call(ctx.app, 'GET', `/api/shares?createdBy=${ctx.admin.user.id}`, {
        cookie: ctx.member.cookie,
      }),
    );
    expect(mine.items.map((s: { title: string }) => s.title)).toEqual(['Member share']);
  });
});
