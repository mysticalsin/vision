import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId, SESSION_IDLE_MS } from '@vision/core';
import { createDb, videos } from '@vision/db';
import { call, signedIn, testApp, testDeps } from './helpers.js';

const NOW = 1_700_000_000_000;
const VIEWER_EMAIL = 'ada@example.com';
const db = createDb(env.DB);

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'audit_log',
      'view_events',
      'view_stats',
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
  const other = await signedIn(deps, 'member');
  return { app, deps, admin, member, other };
}

async function publishedVideo(createdBy: string) {
  const videoId = newId(NOW);
  const versionId = newId(NOW);
  await videos.createWithFirstVersion(db, {
    videoId,
    versionId,
    title: 'Synthetic video',
    sourceKey: `videos/${videoId}/source.mp4`,
    sourceSize: 1,
    sourceName: 'a.mp4',
    createdBy,
    at: NOW,
  });
  await env.DB.prepare(`UPDATE videos SET status = 'published' WHERE id = ?`).bind(videoId).run();
  return videoId;
}

const bodyOf = (res: Response) => res.json() as Promise<Record<string, unknown>>;

describe('screening and global analytics access', () => {
  it('allows the owner and an admin, hides the screening from another member, and keeps the aggregate', async () => {
    const ctx = await setup();
    const videoId = await publishedVideo(ctx.member.user.id);
    const created = await call(ctx.app, 'POST', '/api/shares', {
      cookie: ctx.member.cookie,
      json: {
        videoIds: [videoId],
        recipients: [],
        title: 'Synthetic screening',
        expiry: { kind: 'days', days: 7 },
        watermark: true,
      },
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    await env.DB.prepare(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
       VALUES (?, ?, ?, 'example.com', 'forward', ?, ?)`,
    )
      .bind(newId(NOW), id, VIEWER_EMAIL, NOW, NOW)
      .run();

    const ownRes = await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.member.cookie });
    expect(ownRes.status).toBe(200);
    const own = (await ownRes.json()) as {
      share: { title: string };
      viewers: { email: string }[];
      totals: { viewers: number; averageCompletion: number | null };
      videoCompletion: { videoId: string; average: number | null; started: number }[];
    };
    expect(own.share.title).toBe('Synthetic screening');
    expect(own.viewers.map((viewer) => viewer.email)).toEqual([VIEWER_EMAIL]);
    expect(own.totals.viewers).toBe(1);
    expect(own.totals.averageCompletion).toBeNull();
    expect(own.videoCompletion).toEqual([{ videoId, average: null, started: 0 }]);

    const adminShare = await call(ctx.app, 'GET', `/api/shares/${id}`, {
      cookie: ctx.admin.cookie,
    });
    expect(adminShare.status).toBe(200);

    const otherRes = await call(ctx.app, 'GET', `/api/shares/${id}`, { cookie: ctx.other.cookie });
    expect(otherRes.status).toBe(404);
    const otherBody = await bodyOf(otherRes);
    expect(otherBody).toEqual({ error: { code: 'not_found', message: 'Screening not found' } });
    const hidden = JSON.stringify(otherBody);
    expect(hidden).not.toContain(VIEWER_EMAIL);
    expect(hidden).not.toContain('ada@');
    expect(hidden).not.toContain('Synthetic screening');

    const unknown = await call(ctx.app, 'GET', `/api/shares/${newId(NOW)}`, {
      cookie: ctx.other.cookie,
    });
    expect(unknown.status).toBe(404);
    expect(await bodyOf(unknown)).toEqual(otherBody);

    const analyticsRes = await call(ctx.app, 'GET', '/api/admin/analytics', {
      cookie: ctx.admin.cookie,
    });
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.headers.get('cache-control')).toBe('private, no-store');
    const analytics = (await analyticsRes.json()) as {
      totals: { viewers: number; screeningsCreated: number; forwards: number };
      recentForwards: { domain?: string }[];
      topSharers: { userId: string; screenings: number }[];
    };
    expect(analytics.totals.viewers).toBe(1);
    expect(analytics.totals.forwards).toBe(1);
    expect(analytics.totals.screeningsCreated).toBe(1);
    expect(analytics.recentForwards).toEqual([
      expect.objectContaining({
        domain: 'example.com',
        shareId: id,
        shareTitle: 'Synthetic screening',
      }),
    ]);
    const published = JSON.stringify(analytics);
    expect(published).not.toContain('ada@');
    expect(published).not.toContain(VIEWER_EMAIL);
    expect(analytics.topSharers).toEqual([
      expect.objectContaining({ userId: ctx.member.user.id, screenings: 1 }),
    ]);

    const memberGlobal = await call(ctx.app, 'GET', '/api/admin/analytics', {
      cookie: ctx.member.cookie,
    });
    expect(memberGlobal.status).toBe(403);
    const memberBody = await bodyOf(memberGlobal);
    expect(memberBody).toEqual({
      error: { code: 'forbidden', message: 'Admin access required' },
    });
    expect(JSON.stringify(memberBody)).not.toContain('ada@');
  });

  it('denies anonymous and expired sessions on the screening and on global analytics', async () => {
    const ctx = await setup();
    const videoId = await publishedVideo(ctx.member.user.id);
    const created = await call(ctx.app, 'POST', '/api/shares', {
      cookie: ctx.member.cookie,
      json: {
        videoIds: [videoId],
        recipients: [],
        title: 'Synthetic screening',
        expiry: { kind: 'days', days: 7 },
        watermark: true,
      },
    });
    const { id } = (await created.json()) as { id: string };
    await env.DB.prepare(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
       VALUES (?, ?, ?, 'example.com', 'invited', ?, ?)`,
    )
      .bind(newId(NOW), id, VIEWER_EMAIL, NOW, NOW)
      .run();

    const anonymousShare = await call(ctx.app, 'GET', `/api/shares/${id}`);
    const anonymousGlobal = await call(ctx.app, 'GET', '/api/admin/analytics');
    expect(anonymousShare.status).toBe(401);
    expect(anonymousGlobal.status).toBe(401);
    expect(await bodyOf(anonymousShare)).toEqual({
      error: { code: 'unauthenticated', message: 'Sign in required' },
    });
    expect(await bodyOf(anonymousGlobal)).toEqual({
      error: { code: 'unauthenticated', message: 'Sign in required' },
    });

    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE user_id = ?')
      .bind(NOW - 1, ctx.admin.user.id)
      .run();
    const absoluteShare = await call(ctx.app, 'GET', `/api/shares/${id}`, {
      cookie: ctx.admin.cookie,
    });
    const absoluteGlobal = await call(ctx.app, 'GET', '/api/admin/analytics', {
      cookie: ctx.admin.cookie,
    });
    expect(absoluteShare.status).toBe(401);
    expect(absoluteGlobal.status).toBe(401);
    for (const res of [absoluteShare, absoluteGlobal]) {
      const denied = JSON.stringify(await bodyOf(res));
      expect(denied).not.toContain('Synthetic screening');
      expect(denied).not.toContain('ada@');
      expect(denied).toContain('unauthenticated');
    }

    await env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE user_id = ?')
      .bind(NOW - SESSION_IDLE_MS, ctx.member.user.id)
      .run();
    const idleShare = await call(ctx.app, 'GET', `/api/shares/${id}`, {
      cookie: ctx.member.cookie,
    });
    const idleGlobal = await call(ctx.app, 'GET', '/api/admin/analytics', {
      cookie: ctx.member.cookie,
    });
    expect(idleShare.status).toBe(401);
    expect(idleGlobal.status).toBe(401);
    expect(JSON.stringify(await bodyOf(idleShare))).not.toContain(VIEWER_EMAIL);
    expect(JSON.stringify(await bodyOf(idleGlobal))).not.toContain(VIEWER_EMAIL);
  });
});
